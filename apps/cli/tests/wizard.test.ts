/* eslint-disable @typescript-eslint/require-await -- injected check/running fakes are synchronous by design */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import { loadConfig } from '@devdock/core/config';
import { ConfigError } from '@devdock/core/errors';
import { devdockConfigSchema } from '@devdock/shared';
import {
  PORT_KEYS,
  activePortKeys,
  applyPorts,
  buildConfigFromAnswers,
  createDefaultAnswers,
  defaultDocsRoot,
  deriveEndpoints,
  formatHostForUrl,
  buildHttpUrl,
  connectHost,
  publicHost,
  resolveUserPath,
  serverEnvOverrides,
  slugifyRootName,
  suggestPorts,
  validatePortNumber,
  validateRootName,
  type PortMap,
  type WizardAnswers,
} from '../src/prompts/wizard.js';
import { resolvePortPlan } from '../src/lib/ports.js';
import { detectLegacyConfigKeys } from '../src/lib/config.js';
import { cleanupDir, makeTempDir, makeTestConfig } from './helpers.js';

const tempDirs: string[] = [];
function newDir(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    cleanupDir(dir);
  }
});

function defaultAnswers(dir: string): WizardAnswers {
  return createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env: {} });
}

describe('default answers (v0.3.0: no Docker / Gitea / runner)', () => {
  it('picks docs/sample when it exists, otherwise docs', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs', 'sample'), { recursive: true });
    const withSample = defaultAnswers(dir);
    expect(withSample.docsRoots).toEqual([{ name: 'sample', path: join(dir, 'docs', 'sample') }]);

    const dir2 = newDir();
    mkdirSync(join(dir2, 'docs'), { recursive: true });
    expect(defaultDocsRoot(dir2)).toEqual({ name: 'docs', path: join(dir2, 'docs') });
    expect(defaultAnswers(dir2).docsRoots).toEqual([{ name: 'docs', path: join(dir2, 'docs') }]);
  });

  it('uses ~/.devdock, two ports and no deployment sections', () => {
    const dir = newDir();
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env: {} });
    expect(answers.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(answers.server).toEqual({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 8080,
    });
    expect(answers.docsWatch).toBe(true);
    expect(answers.start).toBe(true);
    expect(answers.existingConfig).toBe(false);
    expect(Object.keys(answers).sort()).toEqual(
      [
        'cwd',
        'dataDir',
        'docsRoots',
        'docsWatch',
        'existingConfig',
        'homeDir',
        'server',
        'start',
      ].sort(),
    );
    expect('gitea' in answers).toBe(false);
    expect('runner' in answers).toBe(false);
    expect('admin' in answers).toBe(false);
  });

  it('applies data-dir and server env overrides; ignores removed Gitea env vars', () => {
    const dir = newDir();
    const env = {
      DEVDOCK_DATA_DIR: join(dir, 'custom-data'),
      DEVDOCK_HOST: '127.0.0.1',
      DEVDOCK_PORT: '13001',
      DEVDOCK_GATEWAY_PORT: '18080',
      // removed in v0.3.0 — must be ignored (not throw, no gitea section)
      DEVDOCK_GITEA_WEB_PORT: '13000',
      DEVDOCK_GITEA_SSH_PORT: '12222',
      DEVDOCK_COMPOSE_PROJECT: 'devdock-e2e',
    };
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env });
    expect(answers.dataDir).toBe(join(dir, 'custom-data'));
    expect(answers.server).toMatchObject({ host: '127.0.0.1', port: 13001, gatewayPort: 18080 });
    expect(serverEnvOverrides({})).toEqual({});
    expect(serverEnvOverrides({ DEVDOCK_PORT: '1234' })).toEqual({ port: 1234 });
    expect(serverEnvOverrides({ DEVDOCK_GITEA_WEB_PORT: '13000' })).toEqual({});
    expect(() => serverEnvOverrides({ DEVDOCK_PORT: 'abc' })).toThrow(/DEVDOCK_PORT/);
    expect(() => serverEnvOverrides({ DEVDOCK_GATEWAY_PORT: '70000' })).toThrow(
      /DEVDOCK_GATEWAY_PORT/,
    );
  });

  it('reuses existing config values (dataDir, ports, docs roots/watch)', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'notes'), { recursive: true });
    const existing = makeTestConfig({
      dir,
      dataDir: join(dir, 'existing-data'),
      docs: [{ name: 'notes', path: join(dir, 'notes') }],
      docsWatch: false,
      server: { port: 43001, gatewayPort: 48080 },
    });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    expect(answers.dataDir).toBe(join(dir, 'existing-data'));
    expect(answers.server.port).toBe(43001);
    expect(answers.server.gatewayPort).toBe(48080);
    expect(answers.docsRoots).toEqual([{ name: 'notes', path: join(dir, 'notes') }]);
    expect(answers.docsWatch).toBe(false);
    expect(answers.existingConfig).toBe(true);
  });
});

describe('names, ports and paths', () => {
  it('slugs root names and validates names/ports', () => {
    expect(slugifyRootName('sample')).toBe('sample');
    expect(slugifyRootName('My Docs')).toBe('my-docs');
    expect(slugifyRootName('笔记')).toBe('docs');
    expect(slugifyRootName('...foo')).toBe('foo');
    expect(slugifyRootName('A_B.c')).toBe('a_b.c');
    expect(validateRootName('sample')).toBeUndefined();
    expect(validateRootName('my-notes_1.2')).toBeUndefined();
    expect(validateRootName('中文')).toBeDefined();
    expect(validateRootName('-bad')).toBeDefined();
    expect(validateRootName('a'.repeat(41))).toBeDefined();
    expect(validatePortNumber('3001')).toBeUndefined();
    expect(validatePortNumber('0')).toBeDefined();
    expect(validatePortNumber('65536')).toBeDefined();
    expect(validatePortNumber('abc')).toBeDefined();
  });

  it('resolves user paths with ~ and relative paths', () => {
    expect(resolveUserPath('~/data', '/work', '/home/u')).toBe('/home/u/data');
    expect(resolveUserPath('rel/dir', '/work', '/home/u')).toBe('/work/rel/dir');
    expect(resolveUserPath('/abs/dir', '/work', '/home/u')).toBe('/abs/dir');
  });

  it('has exactly the control and gateway port keys', () => {
    expect(PORT_KEYS).toEqual(['control', 'gateway']);
    expect(activePortKeys()).toEqual(['control', 'gateway']);
  });
});

describe('answers -> config', () => {
  it('builds a valid config without gitea/runner/admin/token fields', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs', 'sample'), { recursive: true });
    const answers = defaultAnswers(dir);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(() => devdockConfigSchema.parse(config)).not.toThrow();
    expect(Object.keys(config).sort()).toEqual(
      ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'].sort(),
    );
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    expect(config.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(config.docs.roots).toEqual([{ name: 'sample', path: join(dir, 'docs', 'sample') }]);
    expect(config.docs.watch).toBe(true);
    expect(config.server).toMatchObject({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 8080,
    });
    expect(config.server.apiToken).toBeUndefined();
    expect(config.server.tls).toBeUndefined();
    expect(config.gateway).toEqual({ upstreamTimeoutMs: 30000, maxBodyBytes: 10 * 1024 * 1024 });
    expect(config.security).toEqual({ allowedUpstreamHosts: [] });
  });

  it('respects docsWatch=false and custom docs roots', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    answers.docsWatch = false;
    answers.docsRoots = [{ name: 'notes', path: join(dir, 'notes') }];
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.docs.watch).toBe(false);
    expect(config.docs.roots).toEqual([{ name: 'notes', path: join(dir, 'notes') }]);
  });

  it('preserves advanced fields from the base config (apiToken, tls, gateway limits, security, ignore, cors)', () => {
    const dir = newDir();
    const base = makeTestConfig({
      dir,
      apiToken: '0123456789abcdef0123456789abcdef',
      server: { port: 44001, gatewayPort: 44808 },
    });
    base.gateway.upstreamTimeoutMs = 12345;
    base.gateway.maxBodyBytes = 4096;
    base.security.allowedUpstreamHosts = ['internal.example'];
    base.docs.maxFileBytes = 4096;
    base.docs.ignore = ['.git', 'custom-dir'];
    base.server.corsOrigins = ['http://localhost:9999'];
    base.server.logLevel = 'debug';
    base.server.tls = { certFile: '/tmp/cert.pem', keyFile: '/tmp/key.pem' };

    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing: base,
    });
    answers.server.port = 45001;
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base });
    expect(config.gateway).toEqual({ upstreamTimeoutMs: 12345, maxBodyBytes: 4096 });
    expect(config.security.allowedUpstreamHosts).toEqual(['internal.example']);
    expect(config.server.apiToken).toBe('0123456789abcdef0123456789abcdef');
    expect(config.server.tls).toEqual({ certFile: '/tmp/cert.pem', keyFile: '/tmp/key.pem' });
    expect(config.docs.maxFileBytes).toBe(4096);
    expect(config.docs.ignore).toEqual(['.git', 'custom-dir']);
    expect(config.server.corsOrigins).toEqual(['http://localhost:9999']);
    expect(config.server.logLevel).toBe('debug');
    expect(config.server.port).toBe(45001);
    expect(config.server.gatewayPort).toBe(44808);
    expect(config.docs.watch).toBe(true);
  });

  it('rejects invalid answers (duplicate roots, non-loopback without token)', () => {
    const dir = newDir();
    const duplicate = defaultAnswers(dir);
    duplicate.docsRoots = [
      { name: 'docs', path: join(dir, 'a') },
      { name: 'Docs', path: join(dir, 'b') },
    ];
    expect(() => buildConfigFromAnswers(duplicate, { homeDir: join(dir, 'home') })).toThrow();

    const exposed = defaultAnswers(dir);
    exposed.server.host = '0.0.0.0';
    expect(() => buildConfigFromAnswers(exposed, { homeDir: join(dir, 'home') })).toThrow(
      /apiToken|非本机|绑定/,
    );

    const withToken = defaultAnswers(dir);
    withToken.server.host = '0.0.0.0';
    const base = makeTestConfig({ dir });
    base.server.apiToken = '0123456789abcdef0123456789abcdef';
    expect(() =>
      buildConfigFromAnswers(withToken, { homeDir: join(dir, 'home'), base }),
    ).not.toThrow();
  });

  it('resolves relative docs paths and ~ dataDir against cwd/home', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    answers.dataDir = '~/dock-data';
    answers.docsRoots = [{ name: 'notes', path: './notes' }];
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.dataDir).toBe(join(dir, 'home', 'dock-data'));
    expect(config.docs.roots[0]?.path).toBe(join(dir, 'notes'));
  });
});

describe('derived endpoints', () => {
  it('derives control and gateway URLs only', () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45001, gatewayPort: 45002 } });
    const endpoints = deriveEndpoints(config);
    expect(endpoints).toEqual({
      controlUrl: 'http://127.0.0.1:45001/',
      gatewayUrl: 'http://127.0.0.1:45002/',
    });
    expect(Object.keys(endpoints).sort()).toEqual(['controlUrl', 'gatewayUrl']);
    expect(JSON.stringify(endpoints)).not.toMatch(/gitea|runner/i);
  });

  it('maps wildcard hosts for display and URL formatting', () => {
    expect(publicHost('0.0.0.0')).toBe('localhost');
    expect(publicHost('::')).toBe('localhost');
    expect(publicHost('127.0.0.1')).toBe('127.0.0.1');
    expect(connectHost('0.0.0.0')).toBe('127.0.0.1');
    expect(connectHost('::')).toBe('::1');
    expect(connectHost('localhost')).toBe('localhost');
    expect(formatHostForUrl('::1')).toBe('[::1]');
    expect(formatHostForUrl('127.0.0.1')).toBe('127.0.0.1');
    expect(buildHttpUrl('0.0.0.0', 3001)).toBe('http://localhost:3001/');
    expect(buildHttpUrl('::1', 3001, '/x')).toBe('http://[::1]:3001/x');
  });
});

describe('suggestPorts (control + gateway only)', () => {
  const base: PortMap = { control: 3001, gateway: 8080 };

  it('keeps free ports and only moves the busy ones', () => {
    const plan = suggestPorts(base, [3001]);
    expect(plan.ports).toEqual({ control: 3002, gateway: 8080 });
    expect(plan.conflicts).toEqual([
      { key: 'control', label: '控制台 / API', from: 3001, to: 3002, reason: 'in-use' },
    ]);

    const gw = suggestPorts(base, [8080]);
    expect(gw.ports).toEqual({ control: 3001, gateway: 8081 });
    expect(gw.conflicts[0]).toMatchObject({
      key: 'gateway',
      from: 8080,
      to: 8081,
      reason: 'in-use',
    });
  });

  it('skips ports reserved by the other desired port', () => {
    const desired: PortMap = { control: 3001, gateway: 3002 };
    const plan = suggestPorts(desired, [3001]);
    expect(plan.ports).toEqual({ control: 3003, gateway: 3002 });
    expect(plan.conflicts.map((item) => [item.key, item.from, item.to])).toEqual([
      ['control', 3001, 3003],
    ]);
  });

  it('resolves duplicate desired ports deterministically', () => {
    const desired: PortMap = { control: 8080, gateway: 8080 };
    const plan = suggestPorts(desired, []);
    expect(plan.ports).toEqual({ control: 8080, gateway: 8081 });
    expect(plan.conflicts[0]).toMatchObject({
      key: 'gateway',
      reason: 'duplicate',
      from: 8080,
      to: 8081,
    });
  });

  it('remaps all busy ports, honours active keys and throws when exhausted', () => {
    const desired: PortMap = { control: 3001, gateway: 3002 };
    expect(suggestPorts(desired, [3001, 3002]).ports).toEqual({ control: 3003, gateway: 3004 });
    const inactive = suggestPorts({ control: 3001, gateway: 3002 }, [3002], { keys: ['control'] });
    expect(inactive.ports).toEqual({ control: 3001, gateway: 3002 });
    expect(inactive.conflicts).toEqual([]);
    expect(() =>
      suggestPorts({ control: 65534, gateway: 65535 }, [65535], { maxPort: 65535 }),
    ).toThrow(/找不到|空闲端口/);
  });

  it('applyPorts updates the answers immutably', () => {
    const answers = {
      server: { host: '127.0.0.1', port: 1, gatewayHost: '127.0.0.1', gatewayPort: 2 },
    } as unknown as WizardAnswers;
    const updated = applyPorts(answers, { control: 11, gateway: 12 });
    expect(updated.server).toMatchObject({ port: 11, gatewayPort: 12 });
    expect(answers.server.port).toBe(1);
  });
});

describe('resolvePortPlan (probe + reuse + refinement)', () => {
  function answersWithPorts(dir: string, ports: PortMap): WizardAnswers {
    const answers = defaultAnswers(dir);
    return applyPorts(answers, ports);
  }

  it('suggests free ports for busy desired ports', async () => {
    const dir = newDir();
    const answers = answersWithPorts(dir, { control: 43101, gateway: 43102 });
    const busy = new Set([43101]);
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
    expect(plan.ports).toEqual({ control: 43103, gateway: 43102 });
    expect(plan.conflicts.map((item) => [item.key, item.from, item.to])).toEqual([
      ['control', 43101, 43103],
    ]);
    expect(plan.reused).toEqual([]);
  });

  it('shifts suggestions that are actually occupied', async () => {
    const dir = newDir();
    const answers = answersWithPorts(dir, { control: 43101, gateway: 43102 });
    // 43103 is not a desired port so it is not in the probed busy set, but it is
    // occupied in reality; the refinement step must shift the suggestion.
    const busy = new Set([43101, 43103, 43104]);
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
    // gateway was free and stays 43102; control shifts 43103 → 43105
    expect(plan.ports).toEqual({ control: 43105, gateway: 43102 });
    expect(plan.conflicts.find((item) => item.key === 'control')).toMatchObject({
      from: 43101,
      to: 43105,
    });
  });

  it('resolves two simultaneous conflicts without colliding', async () => {
    const dir = newDir();
    const answers = answersWithPorts(dir, { control: 43101, gateway: 43102 });
    const busy = new Set([43101, 43102, 43104]);
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
    expect(plan.ports).toEqual({ control: 43103, gateway: 43105 });
    expect(plan.conflicts.map((item) => [item.key, item.to])).toEqual([
      ['control', 43103],
      ['gateway', 43105],
    ]);
  });

  it('reuses control/gateway ports when the existing installation is running', async () => {
    const dir = newDir();
    const existing = makeTestConfig({ dir, server: { port: 43101, gatewayPort: 43102 } });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    const busy = new Set([43101, 43102]);
    const plan = await resolvePortPlan({
      answers,
      existing,
      check: async (port) => !busy.has(port),
      running: async (_host, port) => port === 43101,
    });
    expect(plan.ports).toEqual({ control: 43101, gateway: 43102 });
    expect(plan.conflicts).toEqual([]);
    expect(plan.reused).toEqual(['control', 'gateway']);
    expect(plan.notices).toHaveLength(2);
    expect(plan.notices.join('\n')).toMatch(/43101/);
  });

  it('does not reuse busy ports without a matching running installation', async () => {
    const dir = newDir();
    const answers = answersWithPorts(dir, { control: 43101, gateway: 43102 });
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => port !== 43101,
      running: async (_host, port) => port === 43101,
    });
    expect(plan.reused).toEqual([]);
    expect(plan.ports).toEqual({ control: 43103, gateway: 43102 });
    expect(plan.conflicts.map((item) => item.key)).toEqual(['control']);
  });

  it('does not reuse when the desired port differs from the existing config', async () => {
    const dir = newDir();
    const existing = makeTestConfig({ dir, server: { port: 43101, gatewayPort: 43102 } });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    answers.server.port = 43105;
    const plan = await resolvePortPlan({
      answers,
      existing,
      check: async (port) => port !== 43105 && port !== 43101,
      running: async () => true,
    });
    expect(plan.reused).toEqual([]);
    expect(plan.ports.control).toBe(43106);
  });
});

describe('legacy v0.2 config migration (gitea/runner stripped by core loader)', () => {
  function legacyObject(dir: string): Record<string, unknown> {
    return {
      version: 1,
      dataDir: join(dir, 'legacy-data'),
      docs: {
        roots: [{ name: 'docs', path: join(dir, 'docs') }],
        watch: false,
        ignore: ['.git', 'custom-ignore'],
        maxFileBytes: 8192,
      },
      server: {
        host: '127.0.0.1',
        port: 43111,
        gatewayHost: '127.0.0.1',
        gatewayPort: 43112,
        corsOrigins: ['http://localhost:5173'],
        apiToken: '0123456789abcdef0123456789abcdef',
        logLevel: 'debug',
      },
      gateway: { upstreamTimeoutMs: 12345, maxBodyBytes: 4096 },
      security: { allowedUpstreamHosts: ['internal.example'] },
      gitea: {
        deploy: true,
        image: 'gitea/gitea:1.26',
        webPort: 3000,
        sshPort: 2222,
        bindHost: '127.0.0.1',
        domain: 'localhost',
        admin: {
          username: 'devdock',
          email: 'devdock@devdock.local',
          password: 'legacy-password-123',
        },
        exposure: { mode: 'path', pathPrefix: '/gitea' },
      },
      runner: {
        deploy: true,
        image: 'gitea/act_runner:latest',
        name: 'devdock-runner',
        labels: ['ubuntu-latest:host'],
        dockerJobs: false,
        registrationToken: 'legacy-runner-token-123',
        autoGenerateToken: false,
      },
    };
  }

  it('loads a legacy config without throwing, strips only gitea/runner, and keeps every other field', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const configPath = join(dir, 'legacy.yaml');
    writeFileSync(configPath, stringifyYaml(legacyObject(dir)));
    expect(detectLegacyConfigKeys(configPath)).toEqual(['gitea', 'runner']);

    const loaded = loadConfig({ configPath });
    expect('gitea' in loaded).toBe(false);
    expect('runner' in loaded).toBe(false);
    expect(Object.keys(loaded).sort()).toEqual(
      ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'].sort(),
    );
    expect(loaded.dataDir).toBe(join(dir, 'legacy-data'));
    expect(loaded.docs.watch).toBe(false);
    expect(loaded.docs.ignore).toEqual(['.git', 'custom-ignore']);
    expect(loaded.docs.maxFileBytes).toBe(8192);
    expect(loaded.server).toMatchObject({
      port: 43111,
      gatewayPort: 43112,
      apiToken: '0123456789abcdef0123456789abcdef',
      logLevel: 'debug',
    });
    expect(loaded.gateway).toEqual({ upstreamTimeoutMs: 12345, maxBodyBytes: 4096 });
    expect(loaded.security.allowedUpstreamHosts).toEqual(['internal.example']);
    // secrets from removed deployment sections never survive into the loaded config
    expect(JSON.stringify(loaded)).not.toContain('legacy-password-123');
    expect(JSON.stringify(loaded)).not.toContain('legacy-runner-token-123');
  });

  it('re-running init on a legacy config writes a new config without gitea/runner and preserves the rest', async () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const configPath = join(dir, 'legacy.yaml');
    writeFileSync(configPath, stringifyYaml(legacyObject(dir)));

    const loaded = loadConfig({ configPath });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing: loaded,
    });
    expect(answers.dataDir).toBe(join(dir, 'legacy-data'));
    expect(answers.server.port).toBe(43111);
    expect(answers.server.gatewayPort).toBe(43112);
    expect(answers.docsWatch).toBe(false);

    const rebuilt = buildConfigFromAnswers(answers, {
      homeDir: join(dir, 'home'),
      base: loaded,
    });
    const text = stringifyYaml(rebuilt);
    expect(text).not.toMatch(/^gitea:/m);
    expect(text).not.toMatch(/^runner:/m);
    expect(text).not.toContain('legacy-password-123');
    expect(text).not.toContain('legacy-runner-token-123');
    expect(rebuilt).toEqual(loaded);
    expect(detectLegacyConfigKeys(configPath)).toEqual(['gitea', 'runner']);
  });

  it('still rejects other unknown top-level keys (only gitea/runner are stripped)', () => {
    const dir = newDir();
    const configPath = join(dir, 'bad.yaml');
    writeFileSync(
      configPath,
      stringifyYaml({
        dataDir: join(dir, 'data'),
        docs: { roots: [{ name: 'docs', path: join(dir, 'docs') }] },
        unexpectedSection: { enabled: true },
      }),
    );
    expect(() => loadConfig({ configPath })).toThrow(ConfigError);
    expect(detectLegacyConfigKeys(configPath)).toEqual([]);
  });
});
