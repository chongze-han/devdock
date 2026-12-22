import { afterEach, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { devdockConfigSchema, type DevdockConfig } from '@devdock/shared';
import {
  createDefaultConfig,
  getDefaultConfigPath,
  loadConfig,
  parseConfig,
  resolveConfigPath,
  saveConfig,
  serializeConfig,
} from '../src/config/index.js';
import { ConfigError } from '../src/errors/index.js';

const dirs: string[] = [];

function makeTempDir(prefix = 'devdock-config-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function minimalRaw(): Record<string, unknown> {
  return {
    dataDir: './data',
    docs: { roots: [{ name: 'notes', path: './docs' }] },
  };
}

function fullConfig(): DevdockConfig {
  return parseConfig(
    {
      version: 1,
      dataDir: './var/data',
      docs: {
        roots: [
          { name: 'notes', path: './notes' },
          { name: 'handbook', path: './handbook' },
        ],
        watch: false,
        ignore: ['.git', 'node_modules', 'tmp'],
        maxFileBytes: 4096,
      },
      server: {
        host: '127.0.0.1',
        port: 3101,
        gatewayHost: '0.0.0.0',
        gatewayPort: 8180,
        corsOrigins: ['http://localhost:5173', 'https://docs.example.test'],
        apiToken: 'config-api-token-0123456789',
        tls: { certFile: './certs/cert.pem', keyFile: './certs/key.pem' },
        logLevel: 'debug',
      },
      gateway: { upstreamTimeoutMs: 12345, maxBodyBytes: 2048 },
      security: { allowedUpstreamHosts: ['api.example.test', '*.internal.test', '10.0.0.0/8'] },
      gitea: {
        deploy: true,
        image: 'gitea/gitea:1.26',
        webPort: 3100,
        sshPort: 2222,
        bindHost: '127.0.0.1',
        domain: 'localhost',
        admin: { username: 'root', email: 'root@example.test', password: 'SuperSecret-Passw0rd!' },
        exposure: { mode: 'subdomain', pathPrefix: '/gitea' },
      },
      runner: {
        deploy: true,
        image: 'gitea/act_runner:latest',
        name: 'ci-runner',
        labels: ['ubuntu-latest:docker://node:20', 'local:host'],
        dockerJobs: false,
        registrationToken: 'runner-registration-token-abcdef',
        autoGenerateToken: false,
      },
    },
    { baseDir: '/tmp/devdock-config-base' },
  );
}

function expectConfigError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error('expected a ConfigError to be thrown');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('config path resolution', () => {
  it('uses ~/.config/devdock/config.yaml as the default path', () => {
    expect(getDefaultConfigPath({ HOME: '/home/tester' })).toBe(
      '/home/tester/.config/devdock/config.yaml',
    );
    expect(
      getDefaultConfigPath({ HOME: '/home/tester', DEVDOCK_CONFIG: '/elsewhere/x.yaml' }),
    ).toBe('/home/tester/.config/devdock/config.yaml');
    const withoutHome = getDefaultConfigPath({ HOME: '', USERPROFILE: '' });
    expect(withoutHome.endsWith('.config/devdock/config.yaml')).toBe(true);
    expect(withoutHome.startsWith('/')).toBe(true);
  });

  it('prefers explicit path, then DEVDOCK_CONFIG, then the default', () => {
    const env = { HOME: '/home/tester', DEVDOCK_CONFIG: '~/.config/custom.yaml' };
    expect(resolveConfigPath(undefined, env)).toBe('/home/tester/.config/custom.yaml');
    expect(resolveConfigPath('/explicit/config.yaml', env)).toBe('/explicit/config.yaml');
    expect(resolveConfigPath('~/explicit.yaml', { HOME: '/home/tester' })).toBe(
      '/home/tester/explicit.yaml',
    );
    expect(resolveConfigPath(undefined, { HOME: '/home/tester' })).toBe(
      '/home/tester/.config/devdock/config.yaml',
    );
    expect(resolveConfigPath('relative/config.yaml', { HOME: '/home/tester' })).toBe(
      join(process.cwd(), 'relative/config.yaml'),
    );
    // Empty values fall through to the next source.
    expect(resolveConfigPath('   ', { HOME: '/home/tester', DEVDOCK_CONFIG: '' })).toBe(
      '/home/tester/.config/devdock/config.yaml',
    );
  });
});

describe('createDefaultConfig', () => {
  it('uses ~/.devdock and prefers <cwd>/docs/sample when it exists', () => {
    const root = makeTempDir();
    const cwd = join(root, 'project');
    mkdirSync(join(cwd, 'docs', 'sample'), { recursive: true });
    const home = join(root, 'home');
    const config = createDefaultConfig({ cwd, homeDir: home });
    expect(config.version).toBe(1);
    expect(config.dataDir).toBe(join(home, '.devdock'));
    expect(config.docs.roots).toEqual([{ name: 'sample', path: join(cwd, 'docs', 'sample') }]);
    expect(config.docs.watch).toBe(true);
    expect(config.docs.ignore).toEqual(expect.arrayContaining(['.git', 'node_modules']));
    expect(config.gitea.deploy).toBe(false);
    expect(config.runner.deploy).toBe(false);
    expect(config.gitea.exposure).toEqual({ mode: 'path', pathPrefix: '/gitea' });
    expect(config.server.port).toBe(3001);
    expect(config.server.gatewayPort).toBe(8080);
    expect(config.gitea.webPort).toBe(3000);
    expect(config.gitea.sshPort).toBe(2222);
    expect(config.security.allowedUpstreamHosts).toEqual([]);
    expect(devdockConfigSchema.parse(config)).toEqual(config);
  });

  it('falls back to <cwd>/docs when docs/sample does not exist', () => {
    const root = makeTempDir();
    const cwd = join(root, 'empty-project');
    mkdirSync(cwd, { recursive: true });
    const config = createDefaultConfig({ cwd, homeDir: join(root, 'home') });
    expect(config.docs.roots).toEqual([{ name: 'docs', path: join(cwd, 'docs') }]);
    expect(existsSync(join(cwd, 'docs'))).toBe(false);
  });
});

describe('parseConfig', () => {
  it('applies schema defaults and resolves relative paths against baseDir', () => {
    const baseDir = makeTempDir();
    const config = parseConfig(
      {
        dataDir: './data',
        docs: { roots: [{ name: 'notes', path: '../shared-notes' }] },
        server: {
          port: 3101,
          gatewayPort: 8180,
          apiToken: 'config-api-token-0123456789',
          tls: { certFile: './certs/cert.pem', keyFile: './certs/key.pem' },
        },
      },
      { baseDir },
    );
    expect(config.dataDir).toBe(join(baseDir, 'data'));
    expect(config.docs.roots[0]?.path).toBe(join(dirname(baseDir), 'shared-notes'));
    expect(config.server.tls?.certFile).toBe(join(baseDir, 'certs/cert.pem'));
    expect(config.server.tls?.keyFile).toBe(join(baseDir, 'certs/key.pem'));
    expect(config.docs.watch).toBe(true);
    expect(config.docs.maxFileBytes).toBe(2 * 1024 * 1024);
    expect(config.gateway.upstreamTimeoutMs).toBe(30000);
    expect(config.server.logLevel).toBe('info');
    expect(config.gitea.deploy).toBe(false);
    expect(config.runner.dockerJobs).toBe(true);
  });

  it('expands a leading ~ to the home directory and keeps absolute paths', () => {
    const config = parseConfig(
      {
        dataDir: '~/devdock-data',
        docs: {
          roots: [
            { name: 'notes', path: '~/notes' },
            { name: 'abs', path: '/srv/abs-notes' },
          ],
        },
      },
      { baseDir: '/tmp/ignored-base' },
    );
    expect(config.dataDir).toBe(join(homedir(), 'devdock-data'));
    expect(config.docs.roots[0]?.path).toBe(join(homedir(), 'notes'));
    expect(config.docs.roots[1]?.path).toBe('/srv/abs-notes');
  });

  it('rejects invalid input with a sanitized ConfigError that never echoes secret values', () => {
    const secret = 'THIS-IS-A-VERY-SECRET-TOKEN-12345';
    const password = 'THIS-IS-A-VERY-SECRET-PASSWORD-12345';
    const error = expectConfigError(() =>
      parseConfig({
        dataDir: './data',
        docs: { roots: [{ name: 'notes', path: './docs' }] },
        server: { port: 0, gatewayPort: 70000, apiToken: secret },
        gitea: {
          deploy: true,
          admin: { username: 'root', email: 'root@example.test', password },
        },
      }),
    );
    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.status).toBe(500);
    expect(error.expose).toBe(true);
    const serialized = `${error.message} ${JSON.stringify(error.details)}`;
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(password);
    const details = error.details as { issues: Array<{ path: string; message: string }> };
    expect(details.issues.length).toBeGreaterThanOrEqual(2);
    expect(details.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['server.port', 'server.gatewayPort']),
    );
    for (const issue of details.issues) {
      expect(typeof issue.message).toBe('string');
      expect(issue.message.length).toBeGreaterThan(0);
    }
  });

  it('rejects non-object input and unknown keys', () => {
    expect(expectConfigError(() => parseConfig('not-an-object')).code).toBe('CONFIG_INVALID');
    const error = expectConfigError(() => parseConfig({ ...minimalRaw(), unknownKey: true }));
    expect(error.code).toBe('CONFIG_INVALID');
    expect((error.details as { issues: Array<{ path: string }> }).issues[0]?.path).toBe('');
  });
});

describe('serializeConfig / YAML round-trip', () => {
  it('round-trips every field of a fully populated config', () => {
    const config = fullConfig();
    const text = serializeConfig(config);
    expect(typeof text).toBe('string');
    expect(text.length).toBeGreaterThan(100);
    const raw = parseYaml(text) as unknown;
    const back = parseConfig(raw, { baseDir: '/tmp/somewhere-else' });
    expect(back).toEqual(config);
    // Spot-check that optional/secret fields survived and remain typed correctly.
    expect(back.server.apiToken).toBe('config-api-token-0123456789');
    expect(back.server.tls?.keyFile).toBe('/tmp/devdock-config-base/certs/key.pem');
    expect(back.gitea.admin?.password).toBe('SuperSecret-Passw0rd!');
    expect(back.runner.registrationToken).toBe('runner-registration-token-abcdef');
    expect(back.docs.roots).toHaveLength(2);
    expect(back.security.allowedUpstreamHosts).toEqual([
      'api.example.test',
      '*.internal.test',
      '10.0.0.0/8',
    ]);
    expect(back.runner.labels).toEqual(['ubuntu-latest:docker://node:20', 'local:host']);
  });

  it('round-trips a minimal config without inventing optional fields', () => {
    const config = parseConfig(minimalRaw(), { baseDir: '/tmp/minimal-base' });
    const back = parseConfig(parseYaml(serializeConfig(config)) as unknown, {
      baseDir: '/tmp/elsewhere',
    });
    expect(back).toEqual(config);
    expect(back.server.apiToken).toBeUndefined();
    expect(back.server.tls).toBeUndefined();
    expect(back.gitea.admin).toBeUndefined();
    expect(back.runner.registrationToken).toBeUndefined();
  });
});

describe('loadConfig', () => {
  it('throws ConfigError(CONFIG_NOT_FOUND) when the file does not exist', () => {
    const dir = makeTempDir();
    const missing = join(dir, 'nested', 'config.yaml');
    const error = expectConfigError(() => loadConfig({ configPath: missing }));
    expect(error.code).toBe('CONFIG_NOT_FOUND');
    expect(error.status).toBe(500);
    expect(error.message).toContain(missing);
  });

  it('loads YAML and resolves relative paths against the config file directory', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'conf', 'config.yaml');
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(
      configPath,
      [
        'dataDir: ../data',
        'docs:',
        '  roots:',
        '    - name: notes',
        '      path: ./notes',
        '  watch: false',
        'server:',
        '  port: 3101',
        '  gatewayPort: 8180',
        'security:',
        '  allowedUpstreamHosts:',
        '    - api.example.test',
      ].join('\n'),
      'utf8',
    );
    const config = loadConfig({ configPath });
    expect(config.dataDir).toBe(join(dir, 'data'));
    expect(config.docs.roots).toEqual([{ name: 'notes', path: join(dir, 'conf', 'notes') }]);
    expect(config.docs.watch).toBe(false);
    expect(config.server.port).toBe(3101);
    expect(config.security.allowedUpstreamHosts).toEqual(['api.example.test']);
    expect(config.gitea.deploy).toBe(false);
  });

  it('honors DEVDOCK_CONFIG when configPath is omitted and lets explicit win', () => {
    const dir = makeTempDir();
    const envPath = join(dir, 'env.yaml');
    const explicitPath = join(dir, 'explicit.yaml');
    const yaml = `dataDir: ${join(dir, 'data')}\ndocs:\n  roots:\n    - name: notes\n      path: ${join(dir, 'notes')}\n`;
    writeFileSync(envPath, yaml, 'utf8');
    writeFileSync(explicitPath, yaml.replace(`${dir}/data`, `${dir}/explicit-data`), 'utf8');
    const env = { HOME: join(dir, 'home'), DEVDOCK_CONFIG: envPath };
    expect(loadConfig({ env }).dataDir).toBe(join(dir, 'data'));
    expect(loadConfig({ env, configPath: explicitPath }).dataDir).toBe(join(dir, 'explicit-data'));
  });

  it('expands ~ using the supplied env when loading', () => {
    const dir = makeTempDir();
    const home = join(dir, 'custom-home');
    const configPath = join(dir, 'config.yaml');
    writeFileSync(
      configPath,
      [
        'dataDir: ~/data',
        'docs:',
        '  roots:',
        '    - name: notes',
        '      path: ~/notes',
        'server:',
        '  port: 3101',
        '  gatewayPort: 8180',
      ].join('\n'),
      'utf8',
    );
    const config = loadConfig({ configPath, env: { HOME: home } });
    expect(config.dataDir).toBe(join(home, 'data'));
    expect(config.docs.roots[0]?.path).toBe(join(home, 'notes'));
  });

  it('sanitizes YAML syntax errors so secrets are never echoed', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'broken.yaml');
    const secret = 'ULTRA-SECRET-YAML-TOKEN-987654';
    writeFileSync(
      configPath,
      ['dataDir: /tmp/data', 'server:', `  apiToken: ${secret}`, '  port: [unterminated'].join(
        '\n',
      ),
      'utf8',
    );
    const error = expectConfigError(() => loadConfig({ configPath }));
    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.message).toContain(configPath);
    expect(error.message).not.toContain(secret);
    expect(JSON.stringify(error.details)).not.toContain(secret);
    expect(error.details).toMatchObject({ configPath });
    expect(typeof (error.details as { line?: number }).line).toBe('number');
  });

  it('reports schema-invalid YAML as CONFIG_INVALID without leaking secrets', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'invalid.yaml');
    const secret = 'ULTRA-SECRET-VALIDATION-TOKEN-987654';
    const password = 'ULTRA-SECRET-VALIDATION-PASSWORD-987654';
    writeFileSync(
      configPath,
      [
        'dataDir: /tmp/data',
        'docs:',
        '  roots:',
        '    - name: notes',
        '      path: /tmp/notes',
        'server:',
        '  port: 0',
        `  apiToken: ${secret}`,
        'gitea:',
        '  deploy: true',
        '  admin:',
        '    username: root',
        '    email: root@example.test',
        `    password: ${password}`,
      ].join('\n'),
      'utf8',
    );
    const error = expectConfigError(() => loadConfig({ configPath }));
    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.message).toContain(configPath);
    expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain(password);
    const serialized = JSON.stringify(error.details);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(password);
    expect(error.details).toMatchObject({ configPath });
    expect((error.details as { issues: unknown[] }).issues.length).toBeGreaterThan(0);
  });

  it('reports empty and non-mapping files as CONFIG_INVALID', () => {
    const dir = makeTempDir();
    const emptyPath = join(dir, 'empty.yaml');
    const listPath = join(dir, 'list.yaml');
    writeFileSync(emptyPath, '   \n', 'utf8');
    writeFileSync(listPath, '- one\n- two\n', 'utf8');
    expect(expectConfigError(() => loadConfig({ configPath: emptyPath })).code).toBe(
      'CONFIG_INVALID',
    );
    expect(expectConfigError(() => loadConfig({ configPath: listPath })).code).toBe(
      'CONFIG_INVALID',
    );
  });
});

describe('saveConfig', () => {
  it('creates parent directories, writes 0600 atomically and returns an absolute path', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'deep', 'nested', 'config.yaml');
    const config = fullConfig();
    const written = saveConfig(config, configPath);
    expect(written).toBe(configPath);
    expect(statSync(configPath).isFile()).toBe(true);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(configPath))).toEqual(['config.yaml']);
    expect(existsSync(join(dirname(configPath), '.config.yaml.tmp'))).toBe(false);
    expect(loadConfig({ configPath })).toEqual(config);
  });

  it('writes absolute paths for relative paths in the supplied config', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'etc', 'config.yaml');
    const config = devdockConfigSchema.parse({
      dataDir: './data',
      docs: { roots: [{ name: 'notes', path: './notes' }] },
    });
    saveConfig(config, configPath);
    const text = readFileSync(configPath, 'utf8');
    const raw = parseYaml(text) as { dataDir: string; docs: { roots: Array<{ path: string }> } };
    expect(raw.dataDir).toBe(join(dir, 'etc', 'data'));
    expect(raw.docs.roots[0]?.path).toBe(join(dir, 'etc', 'notes'));
    const loaded = loadConfig({ configPath });
    expect(loaded.dataDir).toBe(join(dir, 'etc', 'data'));
    expect(loaded.docs.roots[0]?.path).toBe(join(dir, 'etc', 'notes'));
    expect(loaded).toEqual(parseConfig(config, { baseDir: join(dir, 'etc') }));
  });

  it('replaces an existing file with 0600 permissions and leaves no temp files', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'config.yaml');
    writeFileSync(configPath, 'old: content\n', 'utf8');
    chmodSync(configPath, 0o644);
    const config = parseConfig(minimalRaw(), { baseDir: dir });
    saveConfig(config, configPath);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(configPath, 'utf8')).not.toContain('old: content');
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(loadConfig({ configPath })).toEqual(config);
  });

  it('uses DEVDOCK_CONFIG when no explicit path is given, with the env present', () => {
    const dir = makeTempDir();
    const envPath = join(dir, 'env-config.yaml');
    const explicitPath = join(dir, 'explicit-config.yaml');
    const config = parseConfig(minimalRaw(), { baseDir: dir });
    const env = { HOME: join(dir, 'home'), DEVDOCK_CONFIG: envPath };
    expect(saveConfig(config, undefined, { env })).toBe(envPath);
    expect(existsSync(envPath)).toBe(true);
    expect(existsSync(explicitPath)).toBe(false);
    expect(saveConfig(config, explicitPath, { env })).toBe(explicitPath);
    expect(existsSync(explicitPath)).toBe(true);
  });

  it('expands ~ using the supplied env when saving', () => {
    const dir = makeTempDir();
    const home = join(dir, 'custom-home');
    const configPath = join(dir, 'etc', 'config.yaml');
    const config = devdockConfigSchema.parse({
      dataDir: '~/data',
      docs: { roots: [{ name: 'notes', path: '~/notes' }] },
    });
    saveConfig(config, configPath, { env: { HOME: home } });
    const raw = parseYaml(readFileSync(configPath, 'utf8')) as {
      dataDir: string;
      docs: { roots: Array<{ path: string }> };
    };
    expect(raw.dataDir).toBe(join(home, 'data'));
    expect(raw.docs.roots[0]?.path).toBe(join(home, 'notes'));
    expect(loadConfig({ configPath, env: { HOME: home } })).toEqual(
      parseConfig(config, { baseDir: join(dir, 'etc'), env: { HOME: home } }),
    );
  });

  it('rejects invalid configs without creating the target file', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'invalid-target.yaml');
    const invalid = {
      dataDir: './data',
      docs: { roots: [{ name: 'notes', path: './notes' }] },
      server: { port: 0 },
    } as unknown as DevdockConfig;
    const error = expectConfigError(() => saveConfig(invalid, configPath));
    expect(error.status).toBe(500);
    expect(existsSync(configPath)).toBe(false);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
