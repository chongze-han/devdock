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

const TOP_LEVEL_KEYS = ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'];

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

function issuePaths(error: ConfigError): string[] {
  return (error.details as { issues: Array<{ path: string }> }).issues.map((issue) => issue.path);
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
  it('uses ~/.devdock and prefers <cwd>/docs/sample when it exists, without deployment sections', () => {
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
    expect(config.docs.maxFileBytes).toBe(2 * 1024 * 1024);
    expect(config.server).toEqual({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 8080,
      corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
      logLevel: 'info',
    });
    expect(config.gateway).toEqual({
      upstreamTimeoutMs: 30000,
      maxBodyBytes: 10 * 1024 * 1024,
    });
    expect(config.security.allowedUpstreamHosts).toEqual([]);
    // v0.3.0 config has no deployment sections at all.
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    expect(JSON.stringify(config)).not.toMatch(/gitea|runner|docker|compose/i);
    expect(devdockConfigSchema.parse(config)).toEqual(config);
  });

  it('falls back to <cwd>/docs when docs/sample does not exist', () => {
    const root = makeTempDir();
    const cwd = join(root, 'empty-project');
    mkdirSync(cwd, { recursive: true });
    const config = createDefaultConfig({ cwd, homeDir: join(root, 'home') });
    expect(config.docs.roots).toEqual([{ name: 'docs', path: join(cwd, 'docs') }]);
    expect(existsSync(join(cwd, 'docs'))).toBe(false);
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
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
    expect(config.gateway).toEqual({
      upstreamTimeoutMs: 30000,
      maxBodyBytes: 10 * 1024 * 1024,
    });
    expect(config.server.logLevel).toBe('info');
    expect(config.security.allowedUpstreamHosts).toEqual([]);
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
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
    const error = expectConfigError(() =>
      parseConfig({
        dataDir: './data',
        docs: { roots: [{ name: 'notes', path: './docs' }] },
        server: { port: 0, gatewayPort: 70000, apiToken: secret },
      }),
    );
    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.status).toBe(500);
    expect(error.expose).toBe(true);
    const serialized = `${error.message} ${JSON.stringify(error.details)}`;
    expect(serialized).not.toContain(secret);
    const paths = issuePaths(error);
    expect(paths).toEqual(expect.arrayContaining(['server.port', 'server.gatewayPort']));
    const issues = (error.details as { issues: Array<{ path: string; message: string }> }).issues;
    for (const issue of issues) {
      expect(typeof issue.message).toBe('string');
      expect(issue.message.length).toBeGreaterThan(0);
    }
  });

  it('rejects non-object input and unknown keys', () => {
    expect(expectConfigError(() => parseConfig('not-an-object')).code).toBe('CONFIG_INVALID');
    const error = expectConfigError(() => parseConfig({ ...minimalRaw(), unknownKey: true }));
    expect(error.code).toBe('CONFIG_INVALID');
    expect(issuePaths(error)).toContain('');
  });

  it('enforces the remaining limits: remote bind needs apiToken, distinct ports and unique roots', () => {
    const remote = expectConfigError(() =>
      parseConfig({ ...minimalRaw(), server: { host: '0.0.0.0' } }),
    );
    expect(issuePaths(remote)).toContain('server.apiToken');
    const remoteWithToken = parseConfig({
      ...minimalRaw(),
      server: { host: '0.0.0.0', apiToken: 'remote-api-token-0123456789' },
    });
    expect(remoteWithToken.server.host).toBe('0.0.0.0');
    // IPv6 loopback is local and does not need a token.
    expect(parseConfig({ ...minimalRaw(), server: { host: '::1' } }).server.host).toBe('::1');

    const samePort = expectConfigError(() =>
      parseConfig({ ...minimalRaw(), server: { port: 4000, gatewayPort: 4000 } }),
    );
    expect(issuePaths(samePort)).toContain('server.gatewayPort');

    const duplicateRoots = expectConfigError(() =>
      parseConfig({
        dataDir: './data',
        docs: {
          roots: [
            { name: 'notes', path: './a' },
            { name: 'NOTES', path: './b' },
          ],
        },
      }),
    );
    expect(issuePaths(duplicateRoots)).toContain('docs.roots.1.name');
  });
});

describe('v0.2.x legacy migration', () => {
  it('strips legacy top-level gitea/runner keys from plain objects without mutating the caller', () => {
    const raw: Record<string, unknown> = {
      ...minimalRaw(),
      gitea: {
        deploy: true,
        admin: {
          username: 'root',
          email: 'root@example.test',
          password: 'Legacy-Admin-Password-123!',
        },
      },
      runner: {
        deploy: true,
        dockerJobs: true,
        registrationToken: 'legacy-runner-registration-token',
      },
    };
    const snapshot = JSON.parse(JSON.stringify(raw)) as unknown;
    const config = parseConfig(raw, { baseDir: '/tmp/legacy-base' });
    const expected = parseConfig(minimalRaw(), { baseDir: '/tmp/legacy-base' });
    expect(config).toEqual(expected);
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    // The caller's object (and its nested legacy sections) is untouched.
    expect(raw).toEqual(snapshot);
    expect(raw['gitea']).toMatchObject({ deploy: true });
    expect(raw['runner']).toMatchObject({ deploy: true });
    // New fields alongside the legacy keys are still validated and kept.
    const withFields = parseConfig(
      {
        ...raw,
        server: { port: 3101, gatewayPort: 8180 },
        gateway: { upstreamTimeoutMs: 5000 },
        security: { allowedUpstreamHosts: ['api.example.test'] },
      },
      { baseDir: '/tmp/legacy-base' },
    );
    expect(withFields.server.port).toBe(3101);
    expect(withFields.gateway.upstreamTimeoutMs).toBe(5000);
    expect(withFields.security.allowedUpstreamHosts).toEqual(['api.example.test']);
    expect('gitea' in withFields).toBe(false);
    expect('runner' in withFields).toBe(false);
  });

  it('ignores legacy keys regardless of their value shape', () => {
    for (const legacy of [
      { gitea: 'broken', runner: [1, 2, 3] },
      { gitea: null, runner: null },
      { gitea: false, runner: 0 },
    ]) {
      const config = parseConfig({ ...minimalRaw(), ...legacy }, { baseDir: '/tmp/legacy-shape' });
      expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    }
  });

  it('loads a v0.2.x YAML file and saving drops the legacy sections naturally', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'conf', 'config.yaml');
    mkdirSync(dirname(configPath), { recursive: true });
    const legacyAdminPassword = 'Legacy-Admin-Password-123!';
    const legacyRunnerToken = 'legacy-runner-registration-token';
    writeFileSync(
      configPath,
      [
        'version: 1',
        'dataDir: ../data',
        'docs:',
        '  roots:',
        '    - name: notes',
        '      path: ./notes',
        'server:',
        '  port: 3101',
        '  gatewayPort: 8180',
        '  apiToken: legacy-api-token-0123456789',
        'gitea:',
        '  deploy: true',
        '  image: gitea/gitea:1.26',
        '  admin:',
        '    username: root',
        '    email: root@example.test',
        `    password: "${legacyAdminPassword}"`,
        'runner:',
        '  deploy: true',
        '  dockerJobs: true',
        `  registrationToken: ${legacyRunnerToken}`,
      ].join('\n'),
      'utf8',
    );

    const loaded = loadConfig({ configPath });
    expect(loaded.dataDir).toBe(join(dir, 'data'));
    expect(loaded.docs.roots).toEqual([{ name: 'notes', path: join(dir, 'conf', 'notes') }]);
    expect(loaded.server.apiToken).toBe('legacy-api-token-0123456789');
    expect(loaded.server.port).toBe(3101);
    expect(Object.keys(loaded).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('gitea' in loaded).toBe(false);
    expect('runner' in loaded).toBe(false);

    // Saving the migrated config writes only the new structure.
    saveConfig(loaded, configPath);
    const savedText = readFileSync(configPath, 'utf8');
    expect(savedText).not.toContain(legacyAdminPassword);
    expect(savedText).not.toContain(legacyRunnerToken);
    expect(savedText).not.toMatch(/^gitea:/m);
    expect(savedText).not.toMatch(/^runner:/m);
    const savedRaw = parseYaml(savedText) as Record<string, unknown>;
    expect(Object.keys(savedRaw).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(savedRaw).not.toHaveProperty('gitea');
    expect(savedRaw).not.toHaveProperty('runner');
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(loadConfig({ configPath })).toEqual(loaded);
  });

  it('saveConfig strips legacy keys passed on an in-memory config object', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'config.yaml');
    const legacy = {
      ...fullConfig(),
      gitea: { deploy: true, admin: { password: 'Legacy-Admin-Password-123!' } },
      runner: { deploy: true, dockerJobs: true },
    } as unknown as DevdockConfig;
    saveConfig(legacy, configPath);
    const text = readFileSync(configPath, 'utf8');
    expect(text).not.toMatch(/^gitea:/m);
    expect(text).not.toMatch(/^runner:/m);
    expect(text).not.toContain('Legacy-Admin-Password-123!');
    expect(Object.keys(parseYaml(text) as Record<string, unknown>).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(loadConfig({ configPath })).toEqual(fullConfig());
  });

  it('still strictly rejects other unknown keys and the shared schema has no legacy sections', () => {
    const error = expectConfigError(() =>
      parseConfig({ ...minimalRaw(), gitea: {}, runner: {}, unknownKey: true }),
    );
    expect(error.code).toBe('CONFIG_INVALID');
    const details = error.details as { issues: Array<{ path: string; message: string }> };
    expect(details.issues.some((issue) => issue.message.includes('unknownKey'))).toBe(true);
    // Nested unknown keys are not removed by the top-level migration.
    const nested = expectConfigError(() =>
      parseConfig({
        ...minimalRaw(),
        docs: {
          roots: [{ name: 'notes', path: './docs' }],
          gitea: { deploy: true },
        },
      }),
    );
    expect(nested.code).toBe('CONFIG_INVALID');
    // Only gitea/runner are ignored by parseConfig; the shared schema itself is strict.
    expect(() => devdockConfigSchema.parse({ ...minimalRaw(), gitea: {}, runner: {} })).toThrow();
    // Stripping legacy keys does not fabricate missing required sections.
    expect(expectConfigError(() => parseConfig({ gitea: {}, runner: {} })).code).toBe(
      'CONFIG_INVALID',
    );
  });
});

describe('serializeConfig / YAML round-trip', () => {
  it('round-trips every field of a fully populated config', () => {
    const config = fullConfig();
    const text = serializeConfig(config);
    expect(typeof text).toBe('string');
    expect(text.length).toBeGreaterThan(100);
    expect(text).not.toMatch(/^gitea:/m);
    expect(text).not.toMatch(/^runner:/m);
    const raw = parseYaml(text) as unknown;
    const back = parseConfig(raw, { baseDir: '/tmp/somewhere-else' });
    expect(back).toEqual(config);
    expect(Object.keys(back).sort()).toEqual(TOP_LEVEL_KEYS);
    // Spot-check that optional fields survived and remain typed correctly.
    expect(back.server.apiToken).toBe('config-api-token-0123456789');
    expect(back.server.tls?.keyFile).toBe('/tmp/devdock-config-base/certs/key.pem');
    expect(back.server.tls?.certFile).toBe('/tmp/devdock-config-base/certs/cert.pem');
    expect(back.docs.roots).toHaveLength(2);
    expect(back.docs.watch).toBe(false);
    expect(back.docs.maxFileBytes).toBe(4096);
    expect(back.gateway).toEqual({ upstreamTimeoutMs: 12345, maxBodyBytes: 2048 });
    expect(back.security.allowedUpstreamHosts).toEqual([
      'api.example.test',
      '*.internal.test',
      '10.0.0.0/8',
    ]);
  });

  it('round-trips a minimal config without inventing optional fields', () => {
    const config = parseConfig(minimalRaw(), { baseDir: '/tmp/minimal-base' });
    const back = parseConfig(parseYaml(serializeConfig(config)) as unknown, {
      baseDir: '/tmp/elsewhere',
    });
    expect(back).toEqual(config);
    expect(Object.keys(back).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(back.server.apiToken).toBeUndefined();
    expect(back.server.tls).toBeUndefined();
    expect('gitea' in back).toBe(false);
    expect('runner' in back).toBe(false);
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
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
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
      ].join('\n'),
      'utf8',
    );
    const error = expectConfigError(() => loadConfig({ configPath }));
    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.message).toContain(configPath);
    expect(error.message).not.toContain(secret);
    const serialized = JSON.stringify(error.details);
    expect(serialized).not.toContain(secret);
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
