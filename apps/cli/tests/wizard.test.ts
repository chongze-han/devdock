/* eslint-disable @typescript-eslint/require-await -- injected check/running fakes are synchronous by design */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import { loadConfig } from '@devdock/core/config';
import { ConfigError } from '@devdock/core/errors';
import { DEFAULT_IGNORED_DIRS, devdockConfigSchema } from '@devdock/shared';
import {
  PORT_KEYS,
  activePortKeys,
  applyPorts,
  buildConfigFromAnswers,
  buildHttpUrl,
  createDefaultAnswers,
  deriveEndpoints,
  formatHostForUrl,
  connectHost,
  generateApiToken,
  normalizeWorkbenchPath,
  publicHost,
  resolveInitApiToken,
  resolveUserPath,
  serverEnvOverrides,
  suggestPorts,
  validateApiToken,
  validatePortNumber,
  type PortMap,
  type WizardAnswers,
} from '../src/prompts/wizard.js';
import { resolvePortPlan } from '../src/lib/ports.js';
import { applyRuntimeOverrides, detectLegacyConfigKeys } from '../src/lib/config.js';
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

describe('default answers (v0.7.0: gateway 0.0.0.0:80, workbench /devdock, no docs roots/watch)', () => {
  it('uses ~/.devdock, 127.0.0.1:3001 control, 0.0.0.0:80 gateway, workbench /devdock, start=true', () => {
    const dir = newDir();
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env: {} });
    expect(answers.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(answers.server).toEqual({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '0.0.0.0',
      gatewayPort: 80,
      workbenchPath: '/devdock',
    });
    expect(answers.apiToken).toBeUndefined();
    expect(answers.start).toBe(true);
    expect(answers.existingConfig).toBe(false);
    expect(Object.keys(answers).sort()).toEqual(
      ['cwd', 'dataDir', 'existingConfig', 'homeDir', 'server', 'start'].sort(),
    );
    expect('docsRoots' in answers).toBe(false);
    expect('docsWatch' in answers).toBe(false);
    expect('gitea' in answers).toBe(false);
    expect('runner' in answers).toBe(false);
  });

  it('applies data-dir, gateway/workbench and token env overrides; ignores removed Gitea env vars', () => {
    const dir = newDir();
    const env = {
      DEVDOCK_DATA_DIR: join(dir, 'custom-data'),
      DEVDOCK_HOST: '127.0.0.1',
      DEVDOCK_PORT: '13001',
      DEVDOCK_GATEWAY_PORT: '18080',
      DEVDOCK_GATEWAY_HOST: '127.0.0.1',
      DEVDOCK_WORKBENCH_PATH: '/console',
      DEVDOCK_API_TOKEN: 'env-token-0123456789abcdef',
      DEVDOCK_GITEA_WEB_PORT: '13000',
      DEVDOCK_GITEA_SSH_PORT: '12222',
      DEVDOCK_COMPOSE_PROJECT: 'devdock-e2e',
    };
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env });
    expect(answers.dataDir).toBe(join(dir, 'custom-data'));
    expect(answers.server).toMatchObject({
      host: '127.0.0.1',
      port: 13001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 18080,
      workbenchPath: '/console',
    });
    expect(answers.apiToken).toBe('env-token-0123456789abcdef');
    expect(serverEnvOverrides({})).toEqual({});
    expect(serverEnvOverrides({ DEVDOCK_PORT: '1234' })).toEqual({ port: 1234 });
    expect(serverEnvOverrides({ DEVDOCK_WORKBENCH_PATH: '/console/panel' })).toEqual({
      workbenchPath: '/console/panel',
    });
    expect(serverEnvOverrides({ DEVDOCK_WORKBENCH_PATH: '   ' })).toEqual({});
    expect(serverEnvOverrides({ DEVDOCK_GITEA_WEB_PORT: '13000' })).toEqual({});
    expect(() => serverEnvOverrides({ DEVDOCK_PORT: 'abc' })).toThrow(/DEVDOCK_PORT/);
    expect(() => serverEnvOverrides({ DEVDOCK_GATEWAY_PORT: '70000' })).toThrow(
      /DEVDOCK_GATEWAY_PORT/,
    );
    for (const invalid of ['/', '/devdock/', 'sciwork', '/a/../b', '/dev dock', '/devdock?x']) {
      expect(() => serverEnvOverrides({ DEVDOCK_WORKBENCH_PATH: invalid }), invalid).toThrow(
        /DEVDOCK_WORKBENCH_PATH/,
      );
      expect(() => serverEnvOverrides({ DEVDOCK_WORKBENCH_PATH: invalid }), invalid).toThrow(
        /工作台路径/,
      );
    }
  });

  it('reuses existing config values (dataDir, ports, gateway host, workbench path, token)', () => {
    const dir = newDir();
    const existing = makeTestConfig({
      dir,
      dataDir: join(dir, 'existing-data'),
      server: {
        port: 43001,
        gatewayPort: 48080,
        gatewayHost: '127.0.0.1',
        workbenchPath: '/console',
      },
      apiToken: 'existing-token-0123456789abcdef',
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
    expect(answers.server.gatewayHost).toBe('127.0.0.1');
    expect(answers.server.workbenchPath).toBe('/console');
    expect(answers.apiToken).toBe('existing-token-0123456789abcdef');
    expect(answers.existingConfig).toBe(true);
    const rebuilt = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base: existing });
    expect(rebuilt.server.workbenchPath).toBe('/console');
    expect(rebuilt.server.apiToken).toBe('existing-token-0123456789abcdef');
    expect(rebuilt.server.gatewayHost).toBe('127.0.0.1');
    expect(rebuilt.server.gatewayPort).toBe(48080);
  });

  it('preserves an existing explicit legacy-looking gatewayPort 8080 instead of forcing the new default 80', () => {
    const dir = newDir();
    const existing = makeTestConfig({
      dir,
      server: { port: 43011, gatewayPort: 8080, gatewayHost: '127.0.0.1' },
    });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    expect(answers.server.gatewayPort).toBe(8080);
    expect(answers.server.gatewayHost).toBe('127.0.0.1');
    expect(answers.server.workbenchPath).toBe('/devdock');
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base: existing });
    expect(config.server.gatewayPort).toBe(8080);
    expect(config.server.gatewayHost).toBe('127.0.0.1');
    expect(config.server.workbenchPath).toBe('/devdock');
  });

  it('DEVDOCK_API_TOKEN wins over an existing config token; existing token wins over generation', () => {
    const dir = newDir();
    const existing = makeTestConfig({ dir, apiToken: 'existing-token-0123456789abcdef' });
    const envToken = 'env-token-0123456789abcdef';
    const fromEnv = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: { DEVDOCK_API_TOKEN: envToken },
      existing,
    });
    expect(fromEnv.apiToken).toBe(envToken);
    const fromExisting = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    expect(fromExisting.apiToken).toBe('existing-token-0123456789abcdef');
    expect(
      resolveInitApiToken({
        envToken,
        existingToken: 'existing-token-0123456789abcdef',
        generate: true,
        makeToken: () => 'generated-token-0123456789abcdef',
      }),
    ).toEqual({ token: envToken, source: 'env' });
  });
});

describe('ports and paths', () => {
  it('validates ports and resolves user paths', () => {
    expect(validatePortNumber('3001')).toBeUndefined();
    expect(validatePortNumber('0')).toBeDefined();
    expect(validatePortNumber('65536')).toBeDefined();
    expect(validatePortNumber('abc')).toBeDefined();
    expect(resolveUserPath('~/data', '/work', '/home/u')).toBe('/home/u/data');
    expect(resolveUserPath('rel/dir', '/work', '/home/u')).toBe('/work/rel/dir');
    expect(resolveUserPath('/abs/dir', '/work', '/home/u')).toBe('/abs/dir');
    expect(PORT_KEYS).toEqual(['control', 'gateway']);
    expect(activePortKeys()).toEqual(['control', 'gateway']);
  });
});

describe('answers -> config (v0.7.0 defaults: gateway 0.0.0.0:80, workbench /devdock, apiToken)', () => {
  it('builds a valid config with default docs/gateway/workbench settings and no roots/watch/gitea/runner', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(() => devdockConfigSchema.parse(config)).not.toThrow();
    expect(Object.keys(config).sort()).toEqual(
      ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'].sort(),
    );
    expect('gitea' in config).toBe(false);
    expect('runner' in config).toBe(false);
    expect(config.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(config.docs).toEqual({
      ignore: [...DEFAULT_IGNORED_DIRS],
      maxFileBytes: 2 * 1024 * 1024,
    });
    expect(Object.keys(config.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect('roots' in config.docs).toBe(false);
    expect('watch' in config.docs).toBe(false);
    expect(JSON.stringify(config.docs)).not.toMatch(/roots|watch/);
    expect(config.server).toMatchObject({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '0.0.0.0',
      gatewayPort: 80,
      workbenchPath: '/devdock',
    });
    expect(Object.keys(config.server).sort()).toEqual(
      [
        'corsOrigins',
        'gatewayHost',
        'gatewayPort',
        'host',
        'logLevel',
        'port',
        'workbenchPath',
      ].sort(),
    );
    expect(config.server.apiToken).toBeUndefined();
    expect(config.gateway).toEqual({ upstreamTimeoutMs: 30000, maxBodyBytes: 10 * 1024 * 1024 });
    expect(config.security).toEqual({ allowedUpstreamHosts: [] });
  });

  it('writes an API token supplied via answers (generated 32-char base64url), and falls back to the base token when answers omit it', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    const token = generateApiToken();
    answers.apiToken = token;
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.server.apiToken).toBe(token);
    expect(config.server.apiToken).toMatch(/^[A-Za-z0-9_-]{32}$/);

    const base = makeTestConfig({ dir, apiToken: 'base-token-0123456789abcdef' });
    const noTokenAnswers = defaultAnswers(dir);
    delete noTokenAnswers.apiToken;
    const preserved = buildConfigFromAnswers(noTokenAnswers, {
      homeDir: join(dir, 'home'),
      base,
    });
    expect(preserved.server.apiToken).toBe('base-token-0123456789abcdef');

    const overridden = buildConfigFromAnswers(
      { ...noTokenAnswers, apiToken: 'answer-token-0123456789abcdef' },
      { homeDir: join(dir, 'home'), base },
    );
    expect(overridden.server.apiToken).toBe('answer-token-0123456789abcdef');
  });

  it('preserves advanced fields from the base config (docs ignore/maxFileBytes, apiToken, tls, gateway, security, cors)', () => {
    const dir = newDir();
    const base = makeTestConfig({
      dir,
      apiToken: '0123456789abcdef0123456789abcdef',
      server: { port: 44001, gatewayPort: 44808 },
      docs: { ignore: ['.git', 'custom-dir'], maxFileBytes: 4096 },
    });
    base.gateway.upstreamTimeoutMs = 12345;
    base.gateway.maxBodyBytes = 4096;
    base.security.allowedUpstreamHosts = ['internal.example'];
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
    expect(config.docs).toEqual({ ignore: ['.git', 'custom-dir'], maxFileBytes: 4096 });
    expect(Object.keys(config.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect('roots' in config.docs).toBe(false);
    expect('watch' in config.docs).toBe(false);
    expect(config.server.corsOrigins).toEqual(['http://localhost:9999']);
    expect(config.server.logLevel).toBe('debug');
    expect(config.server.port).toBe(45001);
    expect(config.server.gatewayPort).toBe(44808);
    expect(config.server.workbenchPath).toBe(base.server.workbenchPath);
  });

  it('rejects non-loopback bindings without an apiToken and resolves ~ dataDir', () => {
    const dir = newDir();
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

    const tilde = defaultAnswers(dir);
    tilde.dataDir = '~/dock-data';
    const config = buildConfigFromAnswers(tilde, { homeDir: join(dir, 'home') });
    expect(config.dataDir).toBe(join(dir, 'home', 'dock-data'));
  });
});

describe('derived endpoints (control, portal, workbench)', () => {
  it('derives control, gateway/portal and workbench URLs; gateway 0.0.0.0 → localhost', () => {
    const dir = newDir();
    const config = makeTestConfig({ dir, server: { port: 45001, gatewayPort: 45002 } });
    const endpoints = deriveEndpoints(config);
    expect(endpoints).toEqual({
      controlUrl: 'http://127.0.0.1:45001/',
      gatewayUrl: 'http://localhost:45002/',
      portalUrl: 'http://localhost:45002/',
      workbenchUrl: 'http://localhost:45002/devdock/',
    });
    expect(Object.keys(endpoints).sort()).toEqual([
      'controlUrl',
      'gatewayUrl',
      'portalUrl',
      'workbenchUrl',
    ]);
    expect(JSON.stringify(endpoints)).not.toMatch(/gitea|runner/i);
  });

  it('new defaults omit :80: portal http://localhost/, workbench http://localhost/devdock/', () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    expect(config.server.gatewayHost).toBe('0.0.0.0');
    expect(config.server.gatewayPort).toBe(80);
    expect(config.server.workbenchPath).toBe('/devdock');
    expect(deriveEndpoints(config)).toEqual({
      controlUrl: 'http://127.0.0.1:3001/',
      gatewayUrl: 'http://localhost/',
      portalUrl: 'http://localhost/',
      workbenchUrl: 'http://localhost/devdock/',
    });
  });

  it('honours custom workbenchPath, gatewayHost and non-80 ports', () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { gatewayHost: '192.168.1.50', gatewayPort: 8080, workbenchPath: '/console/panel' },
    });
    const endpoints = deriveEndpoints(config);
    expect(endpoints.gatewayUrl).toBe('http://192.168.1.50:8080/');
    expect(endpoints.portalUrl).toBe('http://192.168.1.50:8080/');
    expect(endpoints.workbenchUrl).toBe('http://192.168.1.50:8080/console/panel/');
    expect(endpoints.controlUrl).toBe('http://127.0.0.1:3001/');

    const loopback = makeTestConfig({
      dir: newDir(),
      server: { gatewayHost: '127.0.0.1', gatewayPort: 80, workbenchPath: '/console' },
    });
    expect(deriveEndpoints(loopback).workbenchUrl).toBe('http://127.0.0.1/console/');
    expect(normalizeWorkbenchPath('/console/')).toBe('/console');
    expect(normalizeWorkbenchPath('console')).toBe('/console');
    expect(normalizeWorkbenchPath('/')).toBe('/');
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
    expect(buildHttpUrl('0.0.0.0', 80)).toBe('http://localhost/');
    expect(buildHttpUrl('0.0.0.0', 80, '/devdock/')).toBe('http://localhost/devdock/');
    expect(buildHttpUrl('example.com', 80, '/x')).toBe('http://example.com/x');
    expect(buildHttpUrl('::1', 80)).toBe('http://[::1]/');
    expect(buildHttpUrl('127.0.0.1', 8080)).toBe('http://127.0.0.1:8080/');
    expect(buildHttpUrl('0.0.0.0', 8080, '/devdock/')).toBe('http://localhost:8080/devdock/');
  });
});

describe('API token helpers', () => {
  it('generates 24 random bytes as a 32-char base64url token (192 bits, schema-compatible)', () => {
    const token = generateApiToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(token).toHaveLength(32);
    expect(Buffer.from(token, 'base64url')).toHaveLength(24);
    expect(generateApiToken()).not.toBe(token);
    expect(generateApiToken((size) => new Uint8Array(size).fill(0xff))).toBe('_'.repeat(32));
    expect(validateApiToken(token)).toBeUndefined();
    expect(validateApiToken('x'.repeat(16))).toBeUndefined();
    expect(validateApiToken('x'.repeat(256))).toBeUndefined();
    expect(validateApiToken('x'.repeat(15))).toMatch(/16-256/);
    expect(validateApiToken('x'.repeat(257))).toMatch(/16-256/);
  });

  it('resolveInitApiToken priority: env > existing > generated > none (never generates unless asked)', () => {
    const envToken = 'env-token-0123456789abcdef';
    const existingToken = 'existing-token-0123456789abcdef';
    const generated = 'generated-token-0123456789abcdef';
    const makeToken = (): string => generated;

    expect(resolveInitApiToken({ envToken, existingToken, generate: true, makeToken })).toEqual({
      token: envToken,
      source: 'env',
    });
    expect(
      resolveInitApiToken({ envToken: '  ', existingToken, generate: true, makeToken }),
    ).toEqual({ token: existingToken, source: 'existing' });
    expect(resolveInitApiToken({ existingToken: '', generate: true, makeToken })).toEqual({
      token: generated,
      source: 'generated',
    });
    expect(resolveInitApiToken({ generate: false, makeToken })).toEqual({
      token: null,
      source: 'none',
    });
    expect(resolveInitApiToken({})).toEqual({ token: null, source: 'none' });
  });
});

describe('runtime env overrides (DEVDOCK_WORKBENCH_PATH / gateway)', () => {
  it('applyRuntimeOverrides applies workbench path + gateway host/port and rejects invalid workbench paths', () => {
    const dir = newDir();
    const config = makeTestConfig({ dir });
    const effective = applyRuntimeOverrides(config, {
      DEVDOCK_WORKBENCH_PATH: '/console',
      DEVDOCK_GATEWAY_HOST: '127.0.0.1',
      DEVDOCK_GATEWAY_PORT: '8080',
    });
    expect(effective.server.workbenchPath).toBe('/console');
    expect(effective.server.gatewayHost).toBe('127.0.0.1');
    expect(effective.server.gatewayPort).toBe(8080);
    expect(effective.server.host).toBe('127.0.0.1');
    expect(effective.server.port).toBe(3001);
    expect(deriveEndpoints(effective)).toEqual({
      controlUrl: 'http://127.0.0.1:3001/',
      gatewayUrl: 'http://127.0.0.1:8080/',
      portalUrl: 'http://127.0.0.1:8080/',
      workbenchUrl: 'http://127.0.0.1:8080/console/',
    });
    // Original config is untouched.
    expect(config.server.workbenchPath).toBe('/devdock');
    expect(config.server.gatewayHost).toBe('0.0.0.0');
    expect(config.server.gatewayPort).toBe(80);

    expect(() => applyRuntimeOverrides(config, { DEVDOCK_WORKBENCH_PATH: '/devdock/' })).toThrow(
      /DEVDOCK_WORKBENCH_PATH/,
    );
    expect(() => applyRuntimeOverrides(config, { DEVDOCK_WORKBENCH_PATH: '/' })).toThrow(
      /工作台路径/,
    );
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
    const busy = new Set([43101, 43103, 43104]);
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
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

describe('legacy config migration (v0.2 gitea/runner + v0.3 docs.roots/watch stripped by core loader)', () => {
  function legacyObject(dir: string): Record<string, unknown> {
    return {
      version: 1,
      dataDir: join(dir, 'legacy-data'),
      docs: {
        roots: [
          { name: 'notes', path: join(dir, 'notes') },
          { name: 'sample', path: join(dir, 'sample') },
        ],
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
          username: 'sciwork',
          email: 'sciwork@devdock.local',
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

  it('loads a v0.2+v0.3 legacy config: drops gitea/runner and docs.roots/watch, keeps ignore/maxFileBytes and other fields', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'notes'), { recursive: true });
    const configPath = join(dir, 'legacy.yaml');
    writeFileSync(configPath, stringifyYaml(legacyObject(dir)));
    expect(detectLegacyConfigKeys(configPath)).toEqual([
      'gitea',
      'runner',
      'docs.roots',
      'docs.watch',
    ]);

    const loaded = loadConfig({ configPath });
    expect('gitea' in loaded).toBe(false);
    expect('runner' in loaded).toBe(false);
    expect(Object.keys(loaded).sort()).toEqual(
      ['dataDir', 'docs', 'gateway', 'security', 'server', 'version'].sort(),
    );
    expect(loaded.dataDir).toBe(join(dir, 'legacy-data'));
    expect(loaded.docs).toEqual({ ignore: ['.git', 'custom-ignore'], maxFileBytes: 8192 });
    expect(Object.keys(loaded.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect('roots' in loaded.docs).toBe(false);
    expect('watch' in loaded.docs).toBe(false);
    expect(loaded.server).toMatchObject({
      port: 43111,
      gatewayPort: 43112,
      apiToken: '0123456789abcdef0123456789abcdef',
      logLevel: 'debug',
    });
    expect(loaded.gateway).toEqual({ upstreamTimeoutMs: 12345, maxBodyBytes: 4096 });
    expect(loaded.security.allowedUpstreamHosts).toEqual(['internal.example']);
    expect(JSON.stringify(loaded)).not.toContain('legacy-password-123');
    expect(JSON.stringify(loaded)).not.toContain('legacy-runner-token-123');
    expect(JSON.stringify(loaded)).not.toContain('"roots"');
    expect(JSON.stringify(loaded)).not.toContain('"watch"');
  });

  it('re-running init logic (answers + buildConfigFromAnswers) drops legacy keys and preserves the rest', () => {
    const dir = newDir();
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
    expect('docsRoots' in answers).toBe(false);
    expect('docsWatch' in answers).toBe(false);

    const rebuilt = buildConfigFromAnswers(answers, {
      homeDir: join(dir, 'home'),
      base: loaded,
    });
    const text = stringifyYaml(rebuilt);
    expect(text).not.toMatch(/^gitea:/m);
    expect(text).not.toMatch(/^runner:/m);
    expect(text).not.toMatch(/^\s+roots:/m);
    expect(text).not.toMatch(/^\s+watch:/m);
    expect(text).not.toContain('legacy-password-123');
    expect(text).not.toContain('legacy-runner-token-123');
    expect(rebuilt).toEqual(loaded);
    expect(detectLegacyConfigKeys(configPath)).toEqual([
      'gitea',
      'runner',
      'docs.roots',
      'docs.watch',
    ]);
  });

  it('v0.3 docs with only roots/watch (no ignore/maxFileBytes) falls back to v0.4 docs defaults', () => {
    const dir = newDir();
    const configPath = join(dir, 'v03.yaml');
    writeFileSync(
      configPath,
      stringifyYaml({
        version: 1,
        dataDir: join(dir, 'data'),
        docs: {
          roots: [{ name: 'notes', path: join(dir, 'notes') }],
          watch: true,
        },
        server: { host: '127.0.0.1', port: 43201, gatewayHost: '127.0.0.1', gatewayPort: 43202 },
      }),
    );
    expect(detectLegacyConfigKeys(configPath)).toEqual(['docs.roots', 'docs.watch']);
    const loaded = loadConfig({ configPath });
    expect(loaded.docs).toEqual({
      ignore: [...DEFAULT_IGNORED_DIRS],
      maxFileBytes: 2 * 1024 * 1024,
    });
    expect(Object.keys(loaded.docs).sort()).toEqual(['ignore', 'maxFileBytes']);
    expect(loaded.server.port).toBe(43201);

    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing: loaded,
    });
    const rebuilt = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base: loaded });
    expect(rebuilt).toEqual(loaded);
    expect(rebuilt.docs).toEqual(loaded.docs);
  });

  it('still rejects other unknown top-level keys and unknown docs keys (only legacy keys are stripped)', () => {
    const dir = newDir();
    const badTop = join(dir, 'bad-top.yaml');
    writeFileSync(
      badTop,
      stringifyYaml({
        dataDir: join(dir, 'data'),
        docs: { ignore: ['.git'] },
        unexpectedSection: { enabled: true },
      }),
    );
    expect(() => loadConfig({ configPath: badTop })).toThrow(ConfigError);
    expect(detectLegacyConfigKeys(badTop)).toEqual([]);

    const badDocs = join(dir, 'bad-docs.yaml');
    writeFileSync(
      badDocs,
      stringifyYaml({
        dataDir: join(dir, 'data'),
        docs: { ignore: ['.git'], unexpectedDocsKey: true },
      }),
    );
    expect(() => loadConfig({ configPath: badDocs })).toThrow(ConfigError);
    expect(detectLegacyConfigKeys(badDocs)).toEqual([]);
  });
});
