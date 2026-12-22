import { describe, expect, it } from 'vitest';
import { createDefaultConfig } from '@server/core/config/index.js';
import { ConfigError } from '@server/core/errors/index.js';
import {
  applyEnvOverrides,
  loadEnv,
  resolveLogFile,
  resolveWebDistDir,
} from '@server/config/env.js';
import { isLoopbackAddress } from '@server/middlewares/local-only-guard.js';
import { isValidRequestId, resolveRequestId } from '@server/lib/request-id.js';
import { createWorkspace, makeConfig } from './helpers.js';

const TOKEN = 'test-token-0123456789abcdef';

describe('environment validation (src/config/env.ts)', () => {
  it('parses and coerces supported SCIWORK_* variables, ignoring empty and unknown ones', () => {
    const env = loadEnv({
      SCIWORK_CONFIG: '/tmp/sciwork/config.yaml',
      SCIWORK_HOST: '127.0.0.1',
      SCIWORK_PORT: '4100',
      SCIWORK_GATEWAY_HOST: '0.0.0.0',
      SCIWORK_GATEWAY_PORT: '4101',
      SCIWORK_WORKBENCH_PATH: '/console',
      SCIWORK_LOG_LEVEL: 'debug',
      SCIWORK_API_TOKEN: TOKEN,
      SCIWORK_WEB_DIST_DIR: '/tmp/web/dist',
      SCIWORK_LOG_FILE: '/tmp/logs/server.log',
      NODE_ENV: 'test',
      SCIWORK_PORT_EMPTY: '',
      PATH: '/usr/bin',
      UNRELATED: 'ignored',
    });
    expect(env).toEqual({
      SCIWORK_CONFIG: '/tmp/sciwork/config.yaml',
      SCIWORK_HOST: '127.0.0.1',
      SCIWORK_PORT: 4100,
      SCIWORK_GATEWAY_HOST: '0.0.0.0',
      SCIWORK_GATEWAY_PORT: 4101,
      SCIWORK_WORKBENCH_PATH: '/console',
      SCIWORK_LOG_LEVEL: 'debug',
      SCIWORK_API_TOKEN: TOKEN,
      SCIWORK_WEB_DIST_DIR: '/tmp/web/dist',
      SCIWORK_LOG_FILE: '/tmp/logs/server.log',
      NODE_ENV: 'test',
    });
    expect('PATH' in env).toBe(false);
    expect('UNRELATED' in env).toBe(false);
  });

  it('treats empty strings as unset (e.g. empty optional token)', () => {
    const env = loadEnv({ SCIWORK_API_TOKEN: '', SCIWORK_PORT: '', SCIWORK_LOG_LEVEL: '' });
    expect(env.SCIWORK_API_TOKEN).toBeUndefined();
    expect(env.SCIWORK_PORT).toBeUndefined();
    expect(env.SCIWORK_LOG_LEVEL).toBeUndefined();
  });

  it('throws ConfigError (validated, no secret leak) for invalid values', () => {
    expect(() => loadEnv({ SCIWORK_PORT: '70000' })).toThrow(ConfigError);
    expect(() => loadEnv({ SCIWORK_PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadEnv({ SCIWORK_GATEWAY_PORT: '0' })).toThrow(ConfigError);
    expect(() => loadEnv({ SCIWORK_LOG_LEVEL: 'loud' })).toThrow(ConfigError);
    expect(() => loadEnv({ SCIWORK_API_TOKEN: 'short-token' })).toThrow(ConfigError);

    try {
      loadEnv({ SCIWORK_API_TOKEN: 'short-token', SCIWORK_PORT: 'abc' });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const configError = error as ConfigError;
      expect(configError.code).toBe('CONFIG_INVALID');
      expect(configError.status).toBe(500);
      const serialised = JSON.stringify(configError.details);
      expect(serialised).toContain('SCIWORK_API_TOKEN');
      expect(serialised).not.toContain('short-token');
      expect(configError.message).not.toContain('short-token');
    }
  });
});

describe('env overrides on top of config.yaml', () => {
  it('uses the v0.7 shared defaults: control 127.0.0.1:3001, gateway 0.0.0.0:80, workbench /sciwork', () => {
    const ws = createWorkspace();
    try {
      const config = createDefaultConfig({ cwd: ws.dir, homeDir: ws.homeDir });
      expect(config.server).toMatchObject({
        host: '127.0.0.1',
        port: 3001,
        gatewayHost: '0.0.0.0',
        gatewayPort: 80,
        workbenchPath: '/sciwork',
      });
      // The workspace helper pins test-friendly hosts/ports but keeps the
      // shared workbench default.
      const testConfig = makeConfig(ws);
      expect(testConfig.server.workbenchPath).toBe('/sciwork');
    } finally {
      ws.cleanup();
    }
  });

  it('overrides host, ports, workbench path, log level and token, then re-validates the shared schema', () => {
    const ws = createWorkspace();
    try {
      const base = makeConfig(ws);
      const overridden = applyEnvOverrides(base, {
        SCIWORK_HOST: '127.0.0.2',
        SCIWORK_PORT: 4301,
        SCIWORK_GATEWAY_HOST: '127.0.0.3',
        SCIWORK_GATEWAY_PORT: 4302,
        SCIWORK_WORKBENCH_PATH: '/console',
        SCIWORK_LOG_LEVEL: 'trace',
        SCIWORK_API_TOKEN: TOKEN,
      });
      expect(overridden.server.host).toBe('127.0.0.2');
      expect(overridden.server.port).toBe(4301);
      expect(overridden.server.gatewayHost).toBe('127.0.0.3');
      expect(overridden.server.gatewayPort).toBe(4302);
      expect(overridden.server.workbenchPath).toBe('/console');
      expect(overridden.server.logLevel).toBe('trace');
      expect(overridden.server.apiToken).toBe(TOKEN);
      // Deep config is preserved untouched.
      expect(overridden.docs).toEqual(base.docs);
      expect(overridden.dataDir).toBe(base.dataDir);
      // Does not mutate the input config.
      expect(base.server.port).not.toBe(4301);
      expect(base.server.workbenchPath).toBe('/sciwork');
    } finally {
      ws.cleanup();
    }
  });

  it('rejects invalid SCIWORK_WORKBENCH_PATH overrides (root, trailing slash, dot segments, spaces, query)', () => {
    const ws = createWorkspace();
    try {
      const base = makeConfig(ws);
      for (const bad of [
        '/',
        '/sciwork/',
        '/a/../b',
        '/a/./b',
        '/bad path',
        'sciwork',
        '/sciwork?x=1',
        '/sciwork#x',
      ]) {
        expect(() => applyEnvOverrides(base, { SCIWORK_WORKBENCH_PATH: bad }), bad).toThrow(
          ConfigError,
        );
      }
      for (const good of ['/sciwork', '/console', '/workbench/admin', '/a-b_c.d~e']) {
        const overridden = applyEnvOverrides(base, { SCIWORK_WORKBENCH_PATH: good });
        expect(overridden.server.workbenchPath, good).toBe(good);
      }
      // The shared config schema still applies when the env value collides with
      // the control port, etc.
      expect(() =>
        applyEnvOverrides(base, {
          SCIWORK_WORKBENCH_PATH: '/console',
          SCIWORK_GATEWAY_PORT: base.server.port,
        }),
      ).toThrow(ConfigError);
    } finally {
      ws.cleanup();
    }
  });

  it('rejects a control/gateway port collision introduced by env', () => {
    const ws = createWorkspace();
    try {
      const base = makeConfig(ws);
      const invalid = () =>
        applyEnvOverrides(base, { SCIWORK_PORT: 4500, SCIWORK_GATEWAY_PORT: 4500 });
      expect(invalid).toThrow(ConfigError);
      try {
        invalid();
      } catch (error) {
        expect((error as ConfigError).message).toContain('配置无效');
        expect(JSON.stringify((error as ConfigError).details)).toContain('gatewayPort');
      }
    } finally {
      ws.cleanup();
    }
  });

  it('requires apiToken when an env override binds a non-loopback address', () => {
    const ws = createWorkspace();
    try {
      const base = makeConfig(ws);
      expect(() => applyEnvOverrides(base, { SCIWORK_HOST: '0.0.0.0' })).toThrow(ConfigError);
      const withToken = applyEnvOverrides(base, {
        SCIWORK_HOST: '0.0.0.0',
        SCIWORK_API_TOKEN: TOKEN,
      });
      expect(withToken.server.host).toBe('0.0.0.0');
      expect(withToken.server.apiToken).toBe(TOKEN);
    } finally {
      ws.cleanup();
    }
  });
});

describe('path env helpers', () => {
  it('resolves SCIWORK_WEB_DIST_DIR and SCIWORK_LOG_FILE to absolute paths', () => {
    expect(resolveWebDistDir({})).toBeUndefined();
    expect(resolveLogFile({})).toBeUndefined();
    expect(resolveWebDistDir({ SCIWORK_WEB_DIST_DIR: 'relative/web' })).toMatch(
      /[\\/]relative[\\/]web$/,
    );
    expect(resolveLogFile({ SCIWORK_LOG_FILE: 'logs/server.log' })).toMatch(
      /[\\/]logs[\\/]server\.log$/,
    );
  });
});

describe('request ids and loopback detection', () => {
  it('accepts valid inbound request ids and generates UUIDs otherwise', () => {
    expect(isValidRequestId('abc-123_X.Y:z')).toBe(true);
    expect(isValidRequestId('bad value')).toBe(false);
    expect(isValidRequestId('x'.repeat(129))).toBe(false);
    expect(resolveRequestId('req-42')).toBe('req-42');
    expect(resolveRequestId(['req-43', 'ignored'])).toBe('req-43');
    const generated = resolveRequestId(undefined);
    expect(generated).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(resolveRequestId('invalid id with spaces')).not.toBe('invalid id with spaces');
    expect(resolveRequestId('x'.repeat(200))).not.toBe('x'.repeat(200));
  });

  it('recognises only IPv4/IPv6 loopback forms', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('10.0.0.5')).toBe(false);
    expect(isLoopbackAddress('192.168.1.4')).toBe(false);
    expect(isLoopbackAddress('::ffff:10.0.0.5')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});
