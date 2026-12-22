/* eslint-disable @typescript-eslint/require-await -- injected check/running fakes are synchronous by design */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_RUNNER_LABELS,
  FALLBACK_RUNNER_HOST_LABELS,
  devdockConfigSchema,
} from '@devdock/shared';
import {
  applyPorts,
  buildConfigFromAnswers,
  createDefaultAnswers,
  defaultDocsRoot,
  deriveEndpoints,
  deriveGiteaRoute,
  generatePassword,
  labelsForDockerJobs,
  normalizePathPrefix,
  parseTokenChoice,
  resolveUserPath,
  serverEnvOverrides,
  slugifyRootName,
  suggestPorts,
  validateAdminEmail,
  validateAdminPassword,
  validateAdminUsername,
  validateDomain,
  validatePathPrefix,
  validatePortNumber,
  validateRegistrationToken,
  validateRootName,
  validateRunnerName,
  type PortMap,
  type WizardAnswers,
} from '../src/prompts/wizard.js';
import { resolvePortPlan } from '../src/lib/ports.js';
import { cleanupDir, makeTempDir, makeTestConfig, makeDockerStatus } from './helpers.js';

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

describe('default answers', () => {
  it('picks docs/sample when it exists, otherwise docs', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs', 'sample'), { recursive: true });
    const withSample = defaultAnswers(dir);
    expect(withSample.docsRoots).toEqual([{ name: 'sample', path: join(dir, 'docs', 'sample') }]);

    const dir2 = newDir();
    mkdirSync(join(dir2, 'docs'), { recursive: true });
    expect(defaultDocsRoot(dir2)).toEqual({ name: 'docs', path: join(dir2, 'docs') });
    const withoutSample = defaultAnswers(dir2);
    expect(withoutSample.docsRoots).toEqual([{ name: 'docs', path: join(dir2, 'docs') }]);
  });

  it('uses ~/.devdock for dataDir and the documented defaults', () => {
    const dir = newDir();
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env: {} });
    expect(answers.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(answers.server).toEqual({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 8080,
    });
    expect(answers.gitea.deploy).toBe(true);
    expect(answers.gitea.webPort).toBe(3000);
    expect(answers.gitea.sshPort).toBe(2222);
    expect(answers.gitea.exposureMode).toBe('path');
    expect(answers.gitea.pathPrefix).toBe('/gitea');
    expect(answers.gitea.database).toEqual({ type: 'sqlite' });
    expect(answers.gitea.admin).toMatchObject({
      username: 'devdock',
      email: 'devdock@devdock.local',
      passwordMode: 'random',
    });
    expect(answers.gitea.admin.password).toHaveLength(24);
    expect(answers.runner).toMatchObject({
      deploy: true,
      name: 'devdock-runner',
      dockerJobs: false,
      tokenMode: 'auto',
      labels: [...FALLBACK_RUNNER_HOST_LABELS],
    });
    expect(answers.runner.registrationToken).toBeUndefined();
    expect(answers.start).toBe(true);
    expect(answers.skipDocker).toBe(false);
    expect(answers.existingConfig).toBe(false);
  });

  it('applies server env overrides as defaults', () => {
    const dir = newDir();
    const env = {
      DEVDOCK_HOST: '0.0.0.0',
      DEVDOCK_PORT: '13001',
      DEVDOCK_GATEWAY_HOST: '127.0.0.1',
      DEVDOCK_GATEWAY_PORT: '18080',
    };
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env });
    expect(answers.server).toEqual({
      host: '0.0.0.0',
      port: 13001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 18080,
    });
    expect(serverEnvOverrides({})).toEqual({});
    expect(serverEnvOverrides({ DEVDOCK_PORT: '1234' })).toEqual({ port: 1234 });
    expect(() => serverEnvOverrides({ DEVDOCK_PORT: 'abc' })).toThrow(/DEVDOCK_PORT/);
    expect(() => serverEnvOverrides({ DEVDOCK_GATEWAY_PORT: '70000' })).toThrow(
      /DEVDOCK_GATEWAY_PORT/,
    );

    const giteaPorts = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: { DEVDOCK_GITEA_WEB_PORT: '13000', DEVDOCK_GITEA_SSH_PORT: '12222' },
    });
    expect(giteaPorts.gitea.webPort).toBe(13000);
    expect(giteaPorts.gitea.sshPort).toBe(12222);
    expect(() =>
      createDefaultAnswers({
        cwd: dir,
        homeDir: join(dir, 'home'),
        env: { DEVDOCK_GITEA_WEB_PORT: 'abc' },
      }),
    ).toThrow(/DEVDOCK_GITEA_WEB_PORT/);
  });

  it('reuses existing config values (password, ports, deployment choices) and marks passwordMode existing', () => {
    const dir = newDir();
    const database = {
      type: 'postgres' as const,
      image: 'postgres:16-alpine',
      database: 'gitea_ci',
      username: 'gitea_ci_user',
      password: 'Pg-SuperSecret-Passw0rd!',
    };
    const existing = makeTestConfig({
      dir,
      server: { port: 43001, gatewayPort: 48080 },
      gitea: { webPort: 43000, sshPort: 42222, database },
      runner: { deploy: false },
    });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    expect(answers.dataDir).toBe(existing.dataDir);
    expect(answers.server.port).toBe(43001);
    expect(answers.server.gatewayPort).toBe(48080);
    expect(answers.gitea.webPort).toBe(43000);
    expect(answers.gitea.sshPort).toBe(42222);
    expect(answers.gitea.database).toEqual(database);
    expect(answers.runner.deploy).toBe(false);
    expect(answers.gitea.admin.password).toBe(existing.gitea.admin?.password);
    expect(answers.gitea.admin.passwordMode).toBe('existing');
    expect(answers.existingConfig).toBe(true);
  });
});

describe('generatePassword', () => {
  it('produces a strong password with all character classes', () => {
    const password = generatePassword(24, { int: (max) => Math.floor(max / 2) });
    expect(password).toHaveLength(24);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).toMatch(/[!@#$%^&*\-_=+?]/);
    expect(password).not.toMatch(/[0O1lI]/);
  });

  it('is deterministic for a given random source and varies across real calls', () => {
    const rng = () => ({ int: (max: number) => (max > 1 ? 1 : 0) });
    expect(generatePassword(24, rng())).toBe(generatePassword(24, rng()));
    const a = generatePassword();
    const b = generatePassword();
    expect(a).toHaveLength(24);
    expect(a).not.toBe(b);
    expect(new Set(a).size).toBeGreaterThan(10);
  });

  it('clamps lengths to 12..128', () => {
    expect(generatePassword(1)).toHaveLength(12);
    expect(generatePassword(500)).toHaveLength(128);
  });
});

describe('validators and slugging', () => {
  it('slugs root names', () => {
    expect(slugifyRootName('sample')).toBe('sample');
    expect(slugifyRootName('My Docs')).toBe('my-docs');
    expect(slugifyRootName('笔记')).toBe('docs');
    expect(slugifyRootName('...foo')).toBe('foo');
    expect(slugifyRootName('A_B.c')).toBe('a_b.c');
  });

  it('validates names, emails, passwords and ports', () => {
    expect(validateRootName('sample')).toBeUndefined();
    expect(validateRootName('my-notes_1.2')).toBeUndefined();
    expect(validateRootName('中文')).toBeDefined();
    expect(validateRootName('-bad')).toBeDefined();
    expect(validateRootName('a'.repeat(41))).toBeDefined();
    expect(validateAdminUsername('devdock')).toBeUndefined();
    expect(validateAdminUsername('bad name')).toBeDefined();
    expect(validateAdminEmail('devdock@devdock.local')).toBeUndefined();
    expect(validateAdminEmail('not-an-email')).toBeDefined();
    expect(validateAdminPassword('1234567')).toBeDefined();
    expect(validateAdminPassword('12345678')).toBeUndefined();
    expect(validateAdminPassword('x'.repeat(129))).toBeDefined();
    expect(validateRunnerName('devdock-runner')).toBeUndefined();
    expect(validateRunnerName('bad runner')).toBeDefined();
    expect(validateDomain('localhost')).toBeUndefined();
    expect(validateDomain('http://localhost')).toBeDefined();
    expect(validatePortNumber('3001')).toBeUndefined();
    expect(validatePortNumber('0')).toBeDefined();
    expect(validatePortNumber('65536')).toBeDefined();
    expect(validatePortNumber('abc')).toBeDefined();
    expect(validatePathPrefix('/gitea')).toBeUndefined();
    expect(validatePathPrefix('/gitea/')).toBeUndefined();
    expect(normalizePathPrefix('/gitea/')).toBe('/gitea');
    expect(normalizePathPrefix('/')).toBe('/');
    expect(validatePathPrefix('gitea')).toBeDefined();
    expect(validatePathPrefix('/')).toBeDefined();
    expect(validatePathPrefix('/a//b')).toBeDefined();
    expect(validatePathPrefix('/a/../b')).toBeDefined();
    expect(validatePathPrefix('/a?b')).toBeDefined();
    expect(validateRegistrationToken('abcdefgh')).toBeUndefined();
    expect(validateRegistrationToken('short')).toBeDefined();
    expect(validateRegistrationToken('line1\nline2')).toBeDefined();
  });

  it('resolves user paths with ~ and relative paths', () => {
    expect(resolveUserPath('~/data', '/work', '/home/u')).toBe('/home/u/data');
    expect(resolveUserPath('rel/dir', '/work', '/home/u')).toBe('/work/rel/dir');
    expect(resolveUserPath('/abs/dir', '/work', '/home/u')).toBe('/abs/dir');
  });
});

describe('token choice', () => {
  it('auto mode leaves registrationToken unset', () => {
    expect(parseTokenChoice('auto')).toEqual({ autoGenerateToken: true });
    expect(parseTokenChoice({ mode: 'auto', token: 'ignored-token-123' })).toEqual({
      autoGenerateToken: true,
    });
    expect(parseTokenChoice(undefined)).toEqual({ autoGenerateToken: true });
  });

  it('paste mode trims and validates the token', () => {
    expect(parseTokenChoice('paste', '  abcdefgh12345678  ')).toEqual({
      autoGenerateToken: false,
      registrationToken: 'abcdefgh12345678',
    });
    expect(parseTokenChoice({ mode: 'paste', token: 'tok-12345678' })).toEqual({
      autoGenerateToken: false,
      registrationToken: 'tok-12345678',
    });
    expect(() => parseTokenChoice('paste', '')).toThrow(/token/);
    expect(() => parseTokenChoice('paste', 'short')).toThrow(/token/);
    expect(() => parseTokenChoice('bad')).toThrow(/token/);
    expect(() => parseTokenChoice({ mode: 'weird-mode' })).toThrow(/token/);
  });

  it('accepts a bare token string', () => {
    expect(parseTokenChoice('abcdefgh12345678')).toEqual({
      autoGenerateToken: false,
      registrationToken: 'abcdefgh12345678',
    });
  });
});

describe('answers -> config', () => {
  it('builds the --yes default config (path exposure, runner without docker jobs)', () => {
    const dir = newDir();
    mkdirSync(join(dir, 'docs', 'sample'), { recursive: true });
    const answers = defaultAnswers(dir);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(() => devdockConfigSchema.parse(config)).not.toThrow();
    expect(config.dataDir).toBe(join(dir, 'home', '.devdock'));
    expect(config.docs.roots).toEqual([{ name: 'sample', path: join(dir, 'docs', 'sample') }]);
    expect(config.server).toMatchObject({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '127.0.0.1',
      gatewayPort: 8080,
    });
    expect(config.gitea).toMatchObject({
      deploy: true,
      webPort: 3000,
      sshPort: 2222,
      bindHost: '127.0.0.1',
      domain: 'localhost',
      exposure: { mode: 'path', pathPrefix: '/gitea' },
    });
    expect(config.gitea.admin).toEqual({
      username: 'devdock',
      email: 'devdock@devdock.local',
      password: answers.gitea.admin.password,
    });
    expect(config.runner).toMatchObject({
      deploy: true,
      name: 'devdock-runner',
      dockerJobs: false,
      labels: [...FALLBACK_RUNNER_HOST_LABELS],
      autoGenerateToken: true,
    });
    expect(config.runner.registrationToken).toBeUndefined();
  });

  it('switches runner labels when Docker jobs are enabled', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    answers.runner.dockerJobs = true;
    answers.runner.labels = labelsForDockerJobs(true, answers.runner.labels);
    expect(answers.runner.labels).toEqual([...DEFAULT_RUNNER_LABELS]);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.runner.dockerJobs).toBe(true);
    expect(config.runner.labels).toEqual([...DEFAULT_RUNNER_LABELS]);
    expect(labelsForDockerJobs(false, answers.runner.labels)).toEqual([
      ...FALLBACK_RUNNER_HOST_LABELS,
    ]);
    expect(labelsForDockerJobs(true, ['custom:label'])).toEqual(['custom:label']);
  });

  it('handles pasted runner tokens and rejects invalid ones', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    answers.runner.tokenMode = 'paste';
    answers.runner.registrationToken = '  token-12345678  ';
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.runner.autoGenerateToken).toBe(false);
    expect(config.runner.registrationToken).toBe('token-12345678');

    const invalid = defaultAnswers(dir);
    invalid.runner.tokenMode = 'paste';
    invalid.runner.registrationToken = 'short';
    expect(() => buildConfigFromAnswers(invalid, { homeDir: join(dir, 'home') })).toThrow(
      /token|长度/,
    );
  });

  it('rejects runner enabled without gitea and omits admin when gitea is disabled', () => {
    const dir = newDir();
    const bad = defaultAnswers(dir);
    bad.gitea.deploy = false;
    expect(() => buildConfigFromAnswers(bad, { homeDir: join(dir, 'home') })).toThrow(/Gitea/);

    const docsOnly = defaultAnswers(dir);
    docsOnly.gitea.deploy = false;
    docsOnly.runner.deploy = false;
    docsOnly.skipDocker = true;
    const config = buildConfigFromAnswers(docsOnly, { homeDir: join(dir, 'home') });
    expect(config.gitea.deploy).toBe(false);
    expect(config.runner.deploy).toBe(false);
    expect(config.gitea.admin).toBeUndefined();
    expect(config.runner.registrationToken).toBeUndefined();
  });

  it('normalizes path prefix, subdomain and direct exposure', () => {
    const dir = newDir();
    const pathAnswers = defaultAnswers(dir);
    pathAnswers.gitea.exposureMode = 'path';
    pathAnswers.gitea.pathPrefix = '/tools/gitea/';
    const pathConfig = buildConfigFromAnswers(pathAnswers, { homeDir: join(dir, 'home') });
    expect(pathConfig.gitea.exposure).toEqual({ mode: 'path', pathPrefix: '/tools/gitea' });

    const sub = defaultAnswers(dir);
    sub.gitea.exposureMode = 'subdomain';
    sub.gitea.domain = 'Dev.Example.COM';
    const subConfig = buildConfigFromAnswers(sub, { homeDir: join(dir, 'home') });
    expect(subConfig.gitea.exposure.mode).toBe('subdomain');
    expect(subConfig.gitea.domain).toBe('dev.example.com');

    const direct = defaultAnswers(dir);
    direct.gitea.exposureMode = 'direct';
    expect(buildConfigFromAnswers(direct, { homeDir: join(dir, 'home') }).gitea.exposure.mode).toBe(
      'direct',
    );
  });

  it('preserves advanced fields from the existing config when rebuilding', () => {
    const dir = newDir();
    const base = makeTestConfig({
      dir,
      apiToken: '0123456789abcdef0123456789abcdef',
      server: { port: 44001, gatewayPort: 44808 },
      gitea: { webPort: 44000, sshPort: 44222 },
    });
    base.gateway.upstreamTimeoutMs = 12345;
    base.security.allowedUpstreamHosts = ['internal.example'];
    base.docs.maxFileBytes = 4096;
    base.runner.image = 'custom/runner:test';
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing: base,
    });
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base });
    expect(config.gateway.upstreamTimeoutMs).toBe(12345);
    expect(config.security.allowedUpstreamHosts).toEqual(['internal.example']);
    expect(config.server.apiToken).toBe('0123456789abcdef0123456789abcdef');
    expect(config.docs.maxFileBytes).toBe(4096);
    expect(config.runner.image).toBe('custom/runner:test');
    expect(config.server.port).toBe(44001);
  });

  it('defaults new configs to sqlite and preserves an existing postgres database when rebuilding', () => {
    const dir = newDir();
    const fresh = buildConfigFromAnswers(defaultAnswers(dir), { homeDir: join(dir, 'home') });
    expect(fresh.gitea.database).toEqual({ type: 'sqlite' });

    // Legacy answers without a `database` field also fall back to sqlite.
    const legacy = defaultAnswers(dir);
    delete legacy.gitea.database;
    const legacyConfig = buildConfigFromAnswers(legacy, { homeDir: join(dir, 'home') });
    expect(legacyConfig.gitea.database).toEqual({ type: 'sqlite' });

    const postgres = {
      type: 'postgres' as const,
      image: 'registry.local/postgres:16.4',
      database: 'gitea_ci',
      username: 'gitea_ci_user',
      password: 'Pg-SuperSecret-Passw0rd!',
    };
    const base = makeTestConfig({ dir, gitea: { database: postgres } });
    expect(base.gitea.database).toEqual(postgres);

    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing: base,
    });
    expect(answers.gitea.database).toEqual(postgres);

    // The existing database wins when rebuilding from a base config (init re-run).
    const rebuilt = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base });
    expect(rebuilt.gitea.database).toEqual(postgres);
    expect(rebuilt.gitea.admin).toEqual({
      username: base.gitea.admin?.username,
      email: base.gitea.admin?.email,
      password: base.gitea.admin?.password,
    });

    // Answers alone also carry the existing database (no interactive prompt).
    const fromAnswers = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(fromAnswers.gitea.database).toEqual(postgres);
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

describe('deriveGiteaRoute', () => {
  it('path mode: prefix /gitea, stripPrefix true, local upstream + health path', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    const route = deriveGiteaRoute(answers);
    expect(route).not.toBeNull();
    expect(route).toMatchObject({
      name: 'gitea',
      host: null,
      prefix: '/gitea',
      upstreams: ['http://127.0.0.1:3000'],
      stripPrefix: true,
      enabled: true,
    });
    expect(route?.healthCheck?.path).toBe('/api/healthz');
    expect(route?.healthCheck?.enabled).toBe(true);
  });

  it('keeps a custom path prefix and handles trailing slashes; 0.0.0.0 upstream becomes loopback', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    answers.gitea.pathPrefix = '/tools/gitea/';
    answers.gitea.webPort = 33000;
    answers.gitea.bindHost = '0.0.0.0';
    const route = deriveGiteaRoute(answers);
    expect(route).toMatchObject({
      prefix: '/tools/gitea',
      upstreams: ['http://127.0.0.1:33000'],
      stripPrefix: true,
    });
  });

  it('subdomain mode: host gitea.<domain>, prefix /, stripPrefix false', () => {
    const dir = newDir();
    const answers = defaultAnswers(dir);
    answers.gitea.exposureMode = 'subdomain';
    answers.gitea.domain = 'localhost';
    const route = deriveGiteaRoute(answers);
    expect(route).toMatchObject({
      name: 'gitea',
      host: 'gitea.localhost',
      prefix: '/',
      upstreams: ['http://127.0.0.1:3000'],
      stripPrefix: false,
    });
    expect(route?.healthCheck?.path).toBe('/api/healthz');
  });

  it('returns null for direct exposure or when Gitea is not deployed', () => {
    const dir = newDir();
    const direct = defaultAnswers(dir);
    direct.gitea.exposureMode = 'direct';
    expect(deriveGiteaRoute(direct)).toBeNull();
    const disabled = defaultAnswers(dir);
    disabled.gitea.deploy = false;
    expect(deriveGiteaRoute(disabled)).toBeNull();
  });
});

describe('deriveEndpoints', () => {
  it('derives control/gateway/gitea URLs for path, subdomain and direct modes', () => {
    const dir = newDir();
    const pathConfig = makeTestConfig({ dir, gitea: { exposureMode: 'path' } });
    expect(deriveEndpoints(pathConfig)).toMatchObject({
      controlUrl: 'http://127.0.0.1:3001/',
      gatewayUrl: 'http://127.0.0.1:8080/',
      giteaUrl: 'http://localhost:8080/gitea/',
      giteaSsh: { host: 'localhost', port: 2222 },
      proxyMode: 'path',
    });

    const subConfig = makeTestConfig({
      dir: newDir(),
      server: { gatewayPort: 18080 },
      gitea: { exposureMode: 'subdomain', domain: 'dev.local' },
    });
    expect(deriveEndpoints(subConfig).giteaUrl).toBe('http://gitea.dev.local:18080/');

    const directConfig = makeTestConfig({
      dir: newDir(),
      gitea: { exposureMode: 'direct', webPort: 13000, bindHost: '0.0.0.0' },
    });
    const direct = deriveEndpoints(directConfig);
    expect(direct.giteaUrl).toBe('http://localhost:13000/');
    expect(direct.giteaHealthUrl).toBe('http://127.0.0.1:13000/api/healthz');

    const disabled = makeTestConfig({ dir: newDir(), gitea: { deploy: false } });
    expect(deriveEndpoints(disabled).giteaUrl).toBeNull();
    expect(deriveEndpoints(disabled).giteaSsh).toBeNull();
  });

  it('uses custom prefixes and gateway ports for path mode', () => {
    const dir = newDir();
    const config = makeTestConfig({
      dir,
      server: { gatewayPort: 18081 },
      gitea: { exposureMode: 'path' },
    });
    // pathPrefix is not part of makeTestConfig's simple overrides; rebuild via answers.
    const answers = createDefaultAnswers({ cwd: dir, homeDir: join(dir, 'home'), env: {} });
    answers.gitea.pathPrefix = '/tools/gitea/';
    answers.server.gatewayPort = 18081;
    answers.dataDir = config.dataDir;
    const custom = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(deriveEndpoints(custom).giteaUrl).toBe('http://localhost:18081/tools/gitea/');
    expect(deriveEndpoints(custom).giteaHealthUrl).toBe('http://127.0.0.1:3000/api/healthz');
  });
});

describe('suggestPorts', () => {
  const base: PortMap = { control: 3001, gateway: 8080, giteaWeb: 3000, giteaSsh: 2222 };

  it('keeps free ports and only moves the busy ones', () => {
    const plan = suggestPorts(base, [2222]);
    expect(plan.ports).toEqual({ control: 3001, gateway: 8080, giteaWeb: 3000, giteaSsh: 2223 });
    expect(plan.conflicts).toEqual([
      { key: 'giteaSsh', label: 'Gitea SSH', from: 2222, to: 2223, reason: 'in-use' },
    ]);
  });

  it('skips ports reserved by other desired services', () => {
    const desired: PortMap = { control: 3001, gateway: 3002, giteaWeb: 3003, giteaSsh: 3004 };
    const plan = suggestPorts(desired, [3001]);
    expect(plan.ports.control).toBe(3005);
    expect(plan.ports.gateway).toBe(3002);
    expect(plan.conflicts.map((item) => [item.key, item.from, item.to])).toEqual([
      ['control', 3001, 3005],
    ]);
  });

  it('resolves duplicate desired ports deterministically', () => {
    const desired: PortMap = { control: 8080, gateway: 8080, giteaWeb: 3000, giteaSsh: 2222 };
    const plan = suggestPorts(desired, []);
    expect(plan.ports.control).toBe(8080);
    expect(plan.ports.gateway).toBe(8081);
    expect(plan.conflicts[0]).toMatchObject({
      key: 'gateway',
      reason: 'duplicate',
      from: 8080,
      to: 8081,
    });
  });

  it('ignores busy ports for inactive keys and remaps all when all are busy', () => {
    const inactive = suggestPorts(base, [3000], { keys: ['control', 'gateway'] });
    expect(inactive.ports).toEqual(base);
    expect(inactive.conflicts).toEqual([]);

    const desired: PortMap = { control: 3001, gateway: 3002, giteaWeb: 3003, giteaSsh: 3004 };
    const all = suggestPorts(desired, [3001, 3002, 3003, 3004]);
    expect(all.ports).toEqual({ control: 3005, gateway: 3006, giteaWeb: 3007, giteaSsh: 3008 });
    expect(all.conflicts).toHaveLength(4);
  });

  it('throws when no free port is left', () => {
    expect(() =>
      suggestPorts({ control: 65534, gateway: 65533, giteaWeb: 65532, giteaSsh: 65535 }, [65535], {
        maxPort: 65535,
      }),
    ).toThrow(/找不到|空闲端口/);
  });

  it('applyPorts updates the answered ports immutably', () => {
    const answers = {
      server: { host: '127.0.0.1', port: 1, gatewayHost: '127.0.0.1', gatewayPort: 2 },
      gitea: { webPort: 3, sshPort: 4 },
    } as unknown as WizardAnswers;
    const updated = applyPorts(answers, { control: 11, gateway: 12, giteaWeb: 13, giteaSsh: 14 });
    expect(updated.server).toMatchObject({ port: 11, gatewayPort: 12 });
    expect(updated.gitea).toMatchObject({ webPort: 13, sshPort: 14 });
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
    const answers = answersWithPorts(dir, {
      control: 43101,
      gateway: 43102,
      giteaWeb: 43103,
      giteaSsh: 43104,
    });
    const busy = new Set([43101, 43103]);
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
    expect(plan.ports).toEqual({
      control: 43105,
      gateway: 43102,
      giteaWeb: 43106,
      giteaSsh: 43104,
    });
    expect(plan.conflicts.map((item) => [item.key, item.from, item.to])).toEqual([
      ['control', 43101, 43105],
      ['giteaWeb', 43103, 43106],
    ]);
    expect(plan.reused).toEqual([]);
  });

  it('shifts suggestions that are actually occupied and avoids collisions with other suggested ports', async () => {
    const dir = newDir();
    const answers = answersWithPorts(dir, {
      control: 43101,
      gateway: 43102,
      giteaWeb: 43103,
      giteaSsh: 43104,
    });
    // 43105 is not a desired port, so it is not in the probed busy set, but it
    // is occupied in reality. 43106 becomes the first suggestion for giteaWeb.
    const busy = new Set([43101, 43103, 43105]);
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
    // control's initial suggestion 43105 is occupied, then 43106 is taken by
    // giteaWeb's suggestion, so control shifts to 43107 and giteaWeb keeps 43106.
    expect(plan.conflicts.find((item) => item.key === 'control')).toMatchObject({
      from: 43101,
      to: 43107,
    });
    expect(plan.conflicts.find((item) => item.key === 'giteaWeb')).toMatchObject({
      from: 43103,
      to: 43106,
    });
    expect(plan.ports).toEqual({
      control: 43107,
      gateway: 43102,
      giteaWeb: 43106,
      giteaSsh: 43104,
    });
  });

  it('reuses control/gateway/gitea ports when the existing installation is running', async () => {
    const dir = newDir();
    const existing = makeTestConfig({
      dir,
      server: { port: 43101, gatewayPort: 43102 },
      gitea: { webPort: 43103, sshPort: 43104 },
    });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    const busy = new Set([43101, 43102, 43103, 43104]);
    const plan = await resolvePortPlan({
      answers,
      existing,
      dockerStatus: makeDockerStatus(existing),
      check: async (port) => !busy.has(port),
      running: async (_host, port) => port === 43101,
    });
    expect(plan.ports).toEqual({
      control: 43101,
      gateway: 43102,
      giteaWeb: 43103,
      giteaSsh: 43104,
    });
    expect(plan.conflicts).toEqual([]);
    expect(plan.reused).toEqual(['control', 'gateway', 'giteaWeb', 'giteaSsh']);
    expect(plan.notices).toHaveLength(4);
    expect(plan.notices.join('\n')).toMatch(/43101/);
  });

  it('does not reuse a busy control port when there is no matching existing config', async () => {
    const dir = newDir();
    const answers = answersWithPorts(dir, {
      control: 43101,
      gateway: 43102,
      giteaWeb: 43103,
      giteaSsh: 43104,
    });
    const plan = await resolvePortPlan({
      answers,
      existing: null,
      check: async (port) => port !== 43101,
      running: async (_host, port) => port === 43101,
    });
    expect(plan.reused).toEqual([]);
    expect(plan.ports.control).toBe(43105);
    expect(plan.conflicts.map((item) => item.key)).toEqual(['control']);
  });

  it('does not reuse gitea ports when the container is not running', async () => {
    const dir = newDir();
    const existing = makeTestConfig({
      dir,
      server: { port: 43101, gatewayPort: 43102 },
      gitea: { webPort: 43103, sshPort: 43104 },
    });
    const answers = createDefaultAnswers({
      cwd: dir,
      homeDir: join(dir, 'home'),
      env: {},
      existing,
    });
    const status = makeDockerStatus(existing);
    status.gitea = { ...status.gitea, state: 'exited', health: 'none' };
    const busy = new Set([43103, 43104]);
    const plan = await resolvePortPlan({
      answers,
      existing,
      dockerStatus: status,
      check: async (port) => !busy.has(port),
      running: async () => false,
    });
    expect(plan.reused).toEqual([]);
    expect(plan.ports.control).toBe(43101);
    expect(plan.ports.giteaWeb).toBe(43105);
    expect(plan.ports.giteaSsh).toBe(43106);
  });
});
