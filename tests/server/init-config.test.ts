import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { devdockConfigSchema } from '@shared/index.js';

const SCRIPT = fileURLToPath(new URL('../../scripts/init-config.mjs', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sciwork-init-config-'));
  dirs.push(dir);
  return dir;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(
  args: string[],
  options: { cwd?: string; homeDir?: string; env?: Record<string, string | undefined> } = {},
): RunResult {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DEVDOCK_CONFIG;
  delete env.DEVDOCK_DATA_DIR;
  delete env.DEVDOCK_API_TOKEN;
  delete env.DEVDOCK_HOST;
  delete env.DEVDOCK_PORT;
  delete env.DEVDOCK_GATEWAY_HOST;
  delete env.DEVDOCK_GATEWAY_PORT;
  delete env.DEVDOCK_WORKBENCH_PATH;
  env.HOME = options.homeDir ?? makeTempDir();
  env.USERPROFILE = env.HOME;
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: options.cwd ?? makeTempDir(),
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function loadConfigFile(configPath: string): ReturnType<typeof devdockConfigSchema.parse> {
  const raw: unknown = parseYaml(readFileSync(configPath, 'utf8'));
  return devdockConfigSchema.parse(raw);
}

describe('scripts/init-config.mjs', () => {
  it('prints help without creating files', () => {
    const home = makeTempDir();
    const result = run(['--help'], { homeDir: home });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('node scripts/init-config.mjs');
    expect(result.stdout).toContain('--force');
    expect(existsSync(join(home, '.config/devdock/config.yaml'))).toBe(false);
  });

  it('creates a complete 0600 config with defaults and a 32-char token printed once', () => {
    const home = makeTempDir();
    const result = run([], { homeDir: home });
    expect(result.status, result.stderr).toBe(0);
    const configPath = join(home, '.config/devdock/config.yaml');
    expect(existsSync(configPath)).toBe(true);

    const config = loadConfigFile(configPath);
    expect(config.dataDir).toBe(join(home, '.devdock'));
    expect(config.server.host).toBe('127.0.0.1');
    expect(config.server.port).toBe(3001);
    expect(config.server.gatewayHost).toBe('0.0.0.0');
    expect(config.server.gatewayPort).toBe(80);
    expect(config.server.workbenchPath).toBe('/devdock');
    expect(config.server.apiToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(config.docs.maxFileBytes).toBe(2 * 1024 * 1024);
    expect(config.gateway.upstreamTimeoutMs).toBe(30000);
    expect(config.security.allowedUpstreamHosts).toEqual([]);

    const token = config.server.apiToken!;
    expect(result.stdout).toContain(configPath);
    expect(result.stdout.split(token)).toHaveLength(2);
    expect(result.stderr).toBe('');
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it('is idempotent: existing token is never overwritten or printed again; --force regenerates it', () => {
    const home = makeTempDir();
    const first = run([], { homeDir: home });
    expect(first.status, first.stderr).toBe(0);
    const configPath = join(home, '.config/devdock/config.yaml');
    const before = readFileSync(configPath, 'utf8');
    const firstToken = loadConfigFile(configPath).server.apiToken!;

    const second = run([], { homeDir: home });
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    expect(second.stdout).toContain('--force');
    expect(second.stdout).not.toContain(firstToken);

    const forced = run(['--force'], { homeDir: home });
    expect(forced.status, forced.stderr).toBe(0);
    const forcedConfig = loadConfigFile(configPath);
    expect(forcedConfig.server.apiToken).not.toBe(firstToken);
    expect(forcedConfig.server.apiToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(forced.stdout.split(forcedConfig.server.apiToken!)).toHaveLength(2);
    expect(forced.stdout).not.toContain(firstToken);
  });

  it('supports explicit config/data/port options and DEVDOCK_CONFIG fallback', () => {
    const root = makeTempDir();
    const home = makeTempDir();
    const configPath = join(root, 'nested/custom.yaml');
    const dataDir = join(root, 'my-data');
    const result = run(
      [
        '--config',
        configPath,
        '--data-dir',
        dataDir,
        '--host',
        '0.0.0.0',
        '--port',
        '4101',
        '--gateway-host',
        '127.0.0.1',
        '--gateway-port',
        '4180',
        '--workbench-path',
        '/console',
      ],
      { homeDir: home },
    );
    expect(result.status, result.stderr).toBe(0);
    const config = loadConfigFile(configPath);
    expect(config.dataDir).toBe(dataDir);
    expect(config.server.host).toBe('0.0.0.0');
    expect(config.server.port).toBe(4101);
    expect(config.server.gatewayHost).toBe('127.0.0.1');
    expect(config.server.gatewayPort).toBe(4180);
    expect(config.server.workbenchPath).toBe('/console');
    expect(result.stdout).toContain(configPath);

    // DEVDOCK_CONFIG is used when --config is absent.
    const envConfig = join(root, 'env-config.yaml');
    const fromEnv = run(['--data-dir', join(root, 'relative-data')], {
      homeDir: home,
      env: { DEVDOCK_CONFIG: envConfig },
    });
    expect(fromEnv.status, fromEnv.stderr).toBe(0);
    expect(loadConfigFile(envConfig).dataDir).toBe(join(root, 'relative-data'));
    expect(loadConfigFile(envConfig).server.apiToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  });

  it('does not overwrite an existing config/token unless --force, even with other flags', () => {
    const root = makeTempDir();
    const home = makeTempDir();
    const configPath = join(root, 'config.yaml');
    const existingToken = 'existing-token-0123456789abcdef';
    writeFileSync(
      configPath,
      stringifyYaml({
        version: 1,
        dataDir: join(root, 'existing-data'),
        server: {
          host: '127.0.0.1',
          port: 3301,
          gatewayHost: '127.0.0.1',
          gatewayPort: 8380,
          workbenchPath: '/console',
          apiToken: existingToken,
        },
        security: { allowedUpstreamHosts: ['example.com'] },
      }),
      'utf8',
    );
    const before = readFileSync(configPath, 'utf8');
    const result = run(
      ['--config', configPath, '--data-dir', join(root, 'new-data'), '--port', '3999'],
      { homeDir: home },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(configPath, 'utf8')).toBe(before);
    expect(result.stdout).toContain('--force');
    expect(result.stdout).not.toContain(existingToken);

    const forced = run(['--config', configPath, '--force', '--port', '3999'], { homeDir: home });
    expect(forced.status, forced.stderr).toBe(0);
    const config = loadConfigFile(configPath);
    expect(config.server.port).toBe(3999);
    expect(config.dataDir).toBe(join(root, 'existing-data'));
    expect(config.server.gatewayPort).toBe(8380);
    expect(config.security.allowedUpstreamHosts).toEqual(['example.com']);
    expect(config.server.apiToken).not.toBe(existingToken);
    expect(forced.stdout).not.toContain(existingToken);
    expect(forced.stdout.split(config.server.apiToken!)).toHaveLength(2);
  });

  it('adds a token to an existing config that has none, preserving its settings', () => {
    const root = makeTempDir();
    const home = makeTempDir();
    const configPath = join(root, 'old.yaml');
    const dataDir = join(root, 'legacy-data');
    writeFileSync(
      configPath,
      stringifyYaml({
        version: 1,
        dataDir,
        docs: { ignore: ['node_modules'], maxFileBytes: 4096 },
        server: {
          host: '127.0.0.1',
          port: 3401,
          gatewayHost: '127.0.0.1',
          gatewayPort: 8480,
          workbenchPath: '/devdock',
        },
        gateway: { upstreamTimeoutMs: 12345, maxBodyBytes: 2048 },
        security: { allowedUpstreamHosts: ['trusted.example'] },
      }),
      'utf8',
    );
    const result = run(['--config', configPath], { homeDir: home });
    expect(result.status, result.stderr).toBe(0);
    const config = loadConfigFile(configPath);
    expect(config.dataDir).toBe(dataDir);
    expect(config.server.port).toBe(3401);
    expect(config.server.gatewayHost).toBe('127.0.0.1');
    expect(config.server.gatewayPort).toBe(8480);
    expect(config.docs.ignore).toEqual(['node_modules']);
    expect(config.docs.maxFileBytes).toBe(4096);
    expect(config.gateway.upstreamTimeoutMs).toBe(12345);
    expect(config.security.allowedUpstreamHosts).toEqual(['trusted.example']);
    expect(config.server.apiToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(result.stdout.split(config.server.apiToken!)).toHaveLength(2);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it('rejects invalid arguments without writing a partial config', () => {
    const root = makeTempDir();
    const home = makeTempDir();
    const configPath = join(root, 'bad.yaml');
    const cases: Array<[string[], RegExp]> = [
      [['--port', '0'], /--port/],
      [['--port', '70000'], /--port/],
      [['--port', '3001', '--gateway-port', '3001'], /不能相同/],
      [['--workbench-path', '/'], /workbenchPath/],
      [['--workbench-path', '/devdock/'], /workbenchPath/],
      [['--unknown-flag'], /未知参数/],
      [['--port'], /缺少值/],
      [['--config', configPath, '--port', 'abc'], /--port/],
    ];
    for (const [args, pattern] of cases) {
      const result = run(args, { homeDir: home });
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).not.toBe(0);
      expect(result.stderr).toMatch(pattern);
      expect(existsSync(configPath)).toBe(false);
    }
  });

  it('handles malformed existing YAML safely and refuses invalid non-object config', () => {
    const root = makeTempDir();
    const home = makeTempDir();
    const configPath = join(root, 'broken.yaml');
    writeFileSync(configPath, 'server: [unterminated\n', 'utf8');
    const result = run(['--config', configPath], { homeDir: home });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('YAML');
    expect(readFileSync(configPath, 'utf8')).toBe('server: [unterminated\n');

    writeFileSync(configPath, '- just\n- a list\n', 'utf8');
    const listResult = run(['--config', configPath], { homeDir: home });
    expect(listResult.status).not.toBe(0);
    expect(listResult.stderr).toContain('映射');
  });
});
