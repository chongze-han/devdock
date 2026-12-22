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
import { DEFAULT_IGNORED_DIRS, sciworkConfigSchema, type SciworkConfig } from '@shared/index.js';
import {
  createDefaultConfig,
  getDefaultConfigPath,
  loadConfig,
  parseConfig,
  resolveConfigPath,
  saveConfig,
  serializeConfig,
} from '@server/core/config/index.js';
import { ConfigError } from '@server/core/errors/index.js';

const dirs: string[] = [];

const TOP_LEVEL_KEYS = ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'];
const DOCS_KEYS = ['ignore', 'maxFileBytes'];
const DEFAULT_DOCS = {
  ignore: [...DEFAULT_IGNORED_DIRS],
  maxFileBytes: 2 * 1024 * 1024,
};

function makeTempDir(prefix = 'sciwork-config-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function minimalRaw(): Record<string, unknown> {
  return { dataDir: './data' };
}

function fullConfig(): SciworkConfig {
  return parseConfig(
    {
      version: 1,
      dataDir: './var/data',
      docs: {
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
    { baseDir: '/tmp/sciwork-config-base' },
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
  it('uses ~/.config/sciwork/config.yaml as the default path', () => {
    expect(getDefaultConfigPath({ HOME: '/home/tester' })).toBe(
      '/home/tester/.config/sciwork/config.yaml',
    );
    expect(
      getDefaultConfigPath({ HOME: '/home/tester', SCIWORK_CONFIG: '/elsewhere/x.yaml' }),
    ).toBe('/home/tester/.config/sciwork/config.yaml');
    const withoutHome = getDefaultConfigPath({ HOME: '', USERPROFILE: '' });
    expect(withoutHome.endsWith('.config/sciwork/config.yaml')).toBe(true);
    expect(withoutHome.startsWith('/')).toBe(true);
  });

  it('prefers explicit path, then SCIWORK_CONFIG, then the default', () => {
    const env = { HOME: '/home/tester', SCIWORK_CONFIG: '~/.config/custom.yaml' };
    expect(resolveConfigPath(undefined, env)).toBe('/home/tester/.config/custom.yaml');
    expect(resolveConfigPath('/explicit/config.yaml', env)).toBe('/explicit/config.yaml');
    expect(resolveConfigPath('~/explicit.yaml', { HOME: '/home/tester' })).toBe(
      '/home/tester/explicit.yaml',
    );
    expect(resolveConfigPath(undefined, { HOME: '/home/tester' })).toBe(
      '/home/tester/.config/sciwork/config.yaml',
    );
    expect(resolveConfigPath('relative/config.yaml', { HOME: '/home/tester' })).toBe(
      join(process.cwd(), 'relative/config.yaml'),
    );
    // Empty values fall through to the next source.
    expect(resolveConfigPath('   ', { HOME: '/home/tester', SCIWORK_CONFIG: '' })).toBe(
      '/home/tester/.config/sciwork/config.yaml',
    );
  });
});

describe('createDefaultConfig', () => {
  it('uses ~/.sciwork with only the v0.4 config shape (no roots/watch/gitea/runner)', () => {
    const root = makeTempDir();
    const cwd = join(root, 'project');
    mkdirSync(join(cwd, 'docs', 'sample'), { recursive: true });
    const home = join(root, 'home');
    const config = createDefaultConfig({ cwd, homeDir: home });
    expect(config.version).toBe(1);
    expect(config.dataDir).toBe(join(home, '.sciwork'));
    expect(config.docs).toEqual(DEFAULT_DOCS);
    expect(Object.keys(config.docs).sort()).toEqual(DOCS_KEYS);
    expect(config.server).toEqual({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '0.0.0.0',
      gatewayPort: 80,
      workbenchPath: '/sciwork',
      corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
      logLevel: 'info',
    });
    expect(config.gateway).toEqual({
      upstreamTimeoutMs: 30000,
      maxBodyBytes: 10 * 1024 * 1024,
    });
    expect(config.security.allowedUpstreamHosts).toEqual([]);
    // v0.4 config has no local roots/watch and no deployment sections.
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('roots' in config.docs).toBe(false);
    expect('watch' in config.docs).toBe(false);
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    expect(JSON.stringify(config)).not.toMatch(/gitea|runner|docker|compose|"roots"|"watch"/i);
    expect(sciworkConfigSchema.parse(config)).toEqual(config);
  });

  it('always returns the repository-based docs defaults regardless of local docs folders', () => {
    const root = makeTempDir();
    const cwd = join(root, 'empty-project');
    mkdirSync(cwd, { recursive: true });
    const config = createDefaultConfig({ cwd, homeDir: join(root, 'home') });
    expect(config.docs).toEqual(DEFAULT_DOCS);
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(existsSync(join(cwd, 'docs'))).toBe(false);
  });
});

describe('parseConfig', () => {
  it('applies schema defaults and resolves relative paths against baseDir', () => {
    const baseDir = makeTempDir();
    const config = parseConfig(
      {
        dataDir: './data',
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
    expect(config.server.tls?.certFile).toBe(join(baseDir, 'certs/cert.pem'));
    expect(config.server.tls?.keyFile).toBe(join(baseDir, 'certs/key.pem'));
    // docs is optional and now only carries indexing preferences.
    expect(config.docs).toEqual(DEFAULT_DOCS);
    expect(Object.keys(config.docs).sort()).toEqual(DOCS_KEYS);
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

  it('keeps explicit docs.ignore and docs.maxFileBytes', () => {
    const config = parseConfig(
      {
        dataDir: './data',
        docs: { ignore: ['.git', 'custom-ignore'], maxFileBytes: 4096 },
      },
      { baseDir: '/tmp/sciwork-docs-base' },
    );
    expect(config.docs).toEqual({ ignore: ['.git', 'custom-ignore'], maxFileBytes: 4096 });
  });

  it('expands a leading ~ to the home directory and keeps absolute paths', () => {
    const config = parseConfig(
      {
        dataDir: '~/sciwork-data',
        server: {
          port: 3101,
          gatewayPort: 8180,
          tls: { certFile: '~/certs/cert.pem', keyFile: '/etc/ssl/key.pem' },
        },
      },
      { baseDir: '/tmp/ignored-base' },
    );
    expect(config.dataDir).toBe(join(homedir(), 'sciwork-data'));
    expect(config.server.tls?.certFile).toBe(join(homedir(), 'certs/cert.pem'));
    expect(config.server.tls?.keyFile).toBe('/etc/ssl/key.pem');
  });

  it('rejects invalid input with a sanitized ConfigError that never echoes secret values', () => {
    const secret = 'THIS-IS-A-VERY-SECRET-TOKEN-12345';
    const error = expectConfigError(() =>
      parseConfig({
        dataDir: './data',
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

  it('rejects non-object input and unknown top-level/docs keys', () => {
    expect(expectConfigError(() => parseConfig('not-an-object')).code).toBe('CONFIG_INVALID');
    const topLevel = expectConfigError(() => parseConfig({ ...minimalRaw(), unknownKey: true }));
    expect(topLevel.code).toBe('CONFIG_INVALID');
    expect(issuePaths(topLevel)).toContain('');

    const docsUnknown = expectConfigError(() =>
      parseConfig({ dataDir: './data', docs: { ignore: ['tmp'], unknownDocsKey: true } }),
    );
    expect(docsUnknown.code).toBe('CONFIG_INVALID');
    const msgText = (docsUnknown.details as { issues: Array<{ message: string }> }).issues
      .map((issue) => issue.message)
      .join(' ');
    expect(msgText).toContain('unknownDocsKey');
  });

  it('enforces the remaining limits: remote bind needs apiToken, distinct ports and valid docs limits', () => {
    const remote = expectConfigError(() =>
      parseConfig({ dataDir: './data', server: { host: '0.0.0.0' } }),
    );
    expect(issuePaths(remote)).toContain('server.apiToken');
    const remoteWithToken = parseConfig({
      dataDir: './data',
      server: { host: '0.0.0.0', apiToken: 'remote-api-token-0123456789' },
    });
    expect(remoteWithToken.server.host).toBe('0.0.0.0');
    // IPv6 loopback is local and does not need a token.
    expect(parseConfig({ dataDir: './data', server: { host: '::1' } }).server.host).toBe('::1');

    const samePort = expectConfigError(() =>
      parseConfig({ dataDir: './data', server: { port: 4000, gatewayPort: 4000 } }),
    );
    expect(issuePaths(samePort)).toContain('server.gatewayPort');

    const tooSmall = expectConfigError(() =>
      parseConfig({ dataDir: './data', docs: { maxFileBytes: 10 } }),
    );
    expect(issuePaths(tooSmall)).toContain('docs.maxFileBytes');
    const badIgnore = expectConfigError(() =>
      parseConfig({ dataDir: './data', docs: { ignore: [''] } }),
    );
    expect(issuePaths(badIgnore)).toContain('docs.ignore.0');
  });
});

describe('legacy config migration', () => {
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

  it('ignores legacy top-level keys regardless of their value shape', () => {
    for (const legacy of [
      { gitea: 'broken', runner: [1, 2, 3] },
      { gitea: null, runner: null },
      { gitea: false, runner: 0 },
    ]) {
      const config = parseConfig({ ...minimalRaw(), ...legacy }, { baseDir: '/tmp/legacy-shape' });
      expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    }
  });

  it('strips v0.3 docs.roots/docs.watch while preserving docs.ignore/maxFileBytes and caller data', () => {
    const raw: Record<string, unknown> = {
      dataDir: './data',
      docs: {
        roots: [
          { name: 'notes', path: './notes' },
          { name: 'sample', path: './docs/sample' },
        ],
        watch: false,
      },
    };
    const snapshot = JSON.parse(JSON.stringify(raw)) as unknown;
    const config = parseConfig(raw, { baseDir: '/tmp/v03-base' });
    expect(config.docs).toEqual(DEFAULT_DOCS);
    expect(Object.keys(config.docs).sort()).toEqual(DOCS_KEYS);
    expect('roots' in config.docs).toBe(false);
    expect('watch' in config.docs).toBe(false);
    // Caller object is untouched (including the legacy docs keys/array).
    expect(raw).toEqual(snapshot);
    expect((raw['docs'] as { roots: unknown[] }).roots).toHaveLength(2);
    expect((raw['docs'] as { watch: boolean }).watch).toBe(false);

    const custom = parseConfig(
      {
        dataDir: '/tmp/data',
        docs: {
          roots: [{ name: 'notes', path: './notes' }],
          watch: true,
          ignore: ['custom-ignore'],
          maxFileBytes: 4096,
        },
      },
      { baseDir: '/tmp/v03-base' },
    );
    expect(custom.docs).toEqual({ ignore: ['custom-ignore'], maxFileBytes: 4096 });
    expect(Object.keys(custom.docs).sort()).toEqual(DOCS_KEYS);
  });

  it('loads a combined v0.2/v0.3 YAML file and saving drops legacy sections naturally', () => {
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
        '  watch: false',
        '  ignore:',
        '    - custom-ignore',
        '  maxFileBytes: 4096',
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
    expect(loaded.docs).toEqual({ ignore: ['custom-ignore'], maxFileBytes: 4096 });
    expect(Object.keys(loaded.docs).sort()).toEqual(DOCS_KEYS);
    expect('roots' in loaded.docs).toBe(false);
    expect('watch' in loaded.docs).toBe(false);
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
    expect(savedText).not.toMatch(/^\s*roots:/m);
    expect(savedText).not.toMatch(/^\s*watch:/m);
    const savedRaw = parseYaml(savedText) as Record<string, unknown>;
    expect(Object.keys(savedRaw).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(Object.keys(savedRaw['docs'] as Record<string, unknown>).sort()).toEqual(DOCS_KEYS);
    expect(savedRaw).not.toHaveProperty('gitea');
    expect(savedRaw).not.toHaveProperty('runner');
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(loadConfig({ configPath })).toEqual(loaded);
  });

  it('saveConfig strips legacy keys passed on an in-memory config object', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'config.yaml');
    const base = fullConfig();
    const legacy = {
      ...base,
      gitea: { deploy: true, admin: { password: 'Legacy-Admin-Password-123!' } },
      runner: { deploy: true, dockerJobs: true },
      docs: {
        ...base.docs,
        roots: [{ name: 'notes', path: './notes' }],
        watch: true,
      },
    } as unknown as SciworkConfig;
    saveConfig(legacy, configPath);
    const text = readFileSync(configPath, 'utf8');
    expect(text).not.toMatch(/^gitea:/m);
    expect(text).not.toMatch(/^runner:/m);
    expect(text).not.toMatch(/^\s*roots:/m);
    expect(text).not.toMatch(/^\s*watch:/m);
    expect(text).not.toContain('Legacy-Admin-Password-123!');
    const raw = parseYaml(text) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(TOP_LEVEL_KEYS);
    expect(Object.keys(raw['docs'] as Record<string, unknown>).sort()).toEqual(DOCS_KEYS);
    expect(loadConfig({ configPath })).toEqual(base);
  });

  it('still strictly rejects other unknown keys and the shared schema has no legacy keys', () => {
    const error = expectConfigError(() =>
      parseConfig({ ...minimalRaw(), gitea: {}, runner: {}, unknownKey: true }),
    );
    expect(error.code).toBe('CONFIG_INVALID');
    const details = error.details as { issues: Array<{ path: string; message: string }> };
    expect(details.issues.some((issue) => issue.message.includes('unknownKey'))).toBe(true);

    // Only docs.roots/docs.watch are ignored; other unknown docs keys still fail.
    const docsUnknown = expectConfigError(() =>
      parseConfig({
        dataDir: './data',
        docs: {
          roots: [{ name: 'notes', path: './notes' }],
          watch: false,
          extraDocsKey: true,
        },
      }),
    );
    expect(docsUnknown.code).toBe('CONFIG_INVALID');
    const docsMessages = (docsUnknown.details as { issues: Array<{ message: string }> }).issues
      .map((issue) => issue.message)
      .join(' ');
    expect(docsMessages).toContain('extraDocsKey');

    // Non-object docs are not migrated and remain validation errors.
    expect(expectConfigError(() => parseConfig({ dataDir: './data', docs: 'bad' })).code).toBe(
      'CONFIG_INVALID',
    );
    expect(expectConfigError(() => parseConfig({ dataDir: './data', docs: [] })).code).toBe(
      'CONFIG_INVALID',
    );

    // The shared schema itself remains strict for legacy keys.
    expect(() =>
      sciworkConfigSchema.parse({
        dataDir: './data',
        docs: { roots: [], watch: false },
        gitea: {},
        runner: {},
      }),
    ).toThrow();
    // Stripping legacy keys does not fabricate the required dataDir.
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
    expect(text).not.toMatch(/^\s*roots:/m);
    expect(text).not.toMatch(/^\s*watch:/m);
    const raw = parseYaml(text) as unknown;
    const back = parseConfig(raw, { baseDir: '/tmp/somewhere-else' });
    expect(back).toEqual(config);
    expect(Object.keys(back).sort()).toEqual(TOP_LEVEL_KEYS);
    // Spot-check that optional fields survived and remain typed correctly.
    expect(back.server.apiToken).toBe('config-api-token-0123456789');
    expect(back.server.tls?.keyFile).toBe('/tmp/sciwork-config-base/certs/key.pem');
    expect(back.server.tls?.certFile).toBe('/tmp/sciwork-config-base/certs/cert.pem');
    expect(back.docs).toEqual({ ignore: ['.git', 'node_modules', 'tmp'], maxFileBytes: 4096 });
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
    expect(Object.keys(back.docs).sort()).toEqual(DOCS_KEYS);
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
        '  ignore:',
        '    - custom-ignore',
        '  maxFileBytes: 4096',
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
    expect(config.docs).toEqual({ ignore: ['custom-ignore'], maxFileBytes: 4096 });
    expect(Object.keys(config.docs).sort()).toEqual(DOCS_KEYS);
    expect(config.server.port).toBe(3101);
    expect(config.security.allowedUpstreamHosts).toEqual(['api.example.test']);
    expect(Object.keys(config).sort()).toEqual(TOP_LEVEL_KEYS);
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
  });

  it('honors SCIWORK_CONFIG when configPath is omitted and lets explicit win', () => {
    const dir = makeTempDir();
    const envPath = join(dir, 'env.yaml');
    const explicitPath = join(dir, 'explicit.yaml');
    const yaml = `dataDir: ${join(dir, 'data')}\n`;
    writeFileSync(envPath, yaml, 'utf8');
    writeFileSync(explicitPath, yaml.replace(`${dir}/data`, `${dir}/explicit-data`), 'utf8');
    const env = { HOME: join(dir, 'home'), SCIWORK_CONFIG: envPath };
    expect(loadConfig({ env }).dataDir).toBe(join(dir, 'data'));
    expect(loadConfig({ env, configPath: explicitPath }).dataDir).toBe(join(dir, 'explicit-data'));
  });

  it('expands ~ using the supplied env when loading', () => {
    const dir = makeTempDir();
    const home = join(dir, 'custom-home');
    const configPath = join(dir, 'config.yaml');
    writeFileSync(configPath, 'dataDir: ~/data\n', 'utf8');
    const config = loadConfig({ configPath, env: { HOME: home } });
    expect(config.dataDir).toBe(join(home, 'data'));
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
      ['dataDir: /tmp/data', 'server:', '  port: 0', `  apiToken: ${secret}`].join('\n'),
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
    const config = sciworkConfigSchema.parse({
      dataDir: './data',
      server: {
        port: 3101,
        gatewayPort: 8180,
        tls: { certFile: './certs/cert.pem', keyFile: './certs/key.pem' },
      },
    });
    saveConfig(config, configPath);
    const text = readFileSync(configPath, 'utf8');
    const raw = parseYaml(text) as {
      dataDir: string;
      server: { tls: { certFile: string; keyFile: string } };
    };
    expect(raw.dataDir).toBe(join(dir, 'etc', 'data'));
    expect(raw.server.tls.certFile).toBe(join(dir, 'etc', 'certs/cert.pem'));
    expect(raw.server.tls.keyFile).toBe(join(dir, 'etc', 'certs/key.pem'));
    const loaded = loadConfig({ configPath });
    expect(loaded.dataDir).toBe(join(dir, 'etc', 'data'));
    expect(loaded.server.tls?.certFile).toBe(join(dir, 'etc', 'certs/cert.pem'));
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

  it('uses SCIWORK_CONFIG when no explicit path is given, with the env present', () => {
    const dir = makeTempDir();
    const envPath = join(dir, 'env-config.yaml');
    const explicitPath = join(dir, 'explicit-config.yaml');
    const config = parseConfig(minimalRaw(), { baseDir: dir });
    const env = { HOME: join(dir, 'home'), SCIWORK_CONFIG: envPath };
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
    const config = sciworkConfigSchema.parse({ dataDir: '~/data' });
    saveConfig(config, configPath, { env: { HOME: home } });
    const raw = parseYaml(readFileSync(configPath, 'utf8')) as { dataDir: string };
    expect(raw.dataDir).toBe(join(home, 'data'));
    expect(loadConfig({ configPath, env: { HOME: home } })).toEqual(
      parseConfig(config, { baseDir: join(dir, 'etc'), env: { HOME: home } }),
    );
  });

  it('rejects invalid configs without creating the target file', () => {
    const dir = makeTempDir();
    const configPath = join(dir, 'invalid-target.yaml');
    const invalid = {
      dataDir: './data',
      server: { port: 0 },
    } as unknown as SciworkConfig;
    const error = expectConfigError(() => saveConfig(invalid, configPath));
    expect(error.status).toBe(500);
    expect(existsSync(configPath)).toBe(false);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
