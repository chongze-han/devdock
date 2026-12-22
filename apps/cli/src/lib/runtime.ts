import { existsSync as fsExistsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DevdockConfig } from '@devdock/shared';
import { CliError, UsageError } from './errors.js';

export type ServerMode = 'auto' | 'source' | 'dist';
export type ServerLaunchMode = 'source' | 'dist';

/** Directories resolved at runtime from the persisted config. */
export interface DevdockPaths {
  dataDir: string;
  dbPath: string;
  logsDir: string;
  serverLogFile: string;
  pidFile: string;
}

export function getDevdockPaths(config: Pick<DevdockConfig, 'dataDir'>): DevdockPaths {
  return {
    dataDir: config.dataDir,
    dbPath: join(config.dataDir, 'devdock.db'),
    logsDir: join(config.dataDir, 'logs'),
    serverLogFile: join(config.dataDir, 'logs', 'server.log'),
    pidFile: join(config.dataDir, 'devdock.pid'),
  };
}

export interface FindRepoRootOptions {
  exists?: (path: string) => boolean;
}

/**
 * Walk up from each candidate directory looking for the workspace root
 * (`pnpm-workspace.yaml` + `apps/server`). Works for both `apps/cli/src` and
 * the bundled `apps/cli/dist` because the workspace root is an ancestor.
 */
export function findRepoRoot(
  candidates: readonly string[],
  options: FindRepoRootOptions = {},
): string | null {
  const exists = options.exists ?? fsExistsSync;
  for (const candidate of candidates) {
    let dir = resolve(candidate);
    for (let depth = 0; depth < 15; depth += 1) {
      if (exists(join(dir, 'pnpm-workspace.yaml')) && exists(join(dir, 'apps', 'server'))) {
        return dir;
      }
      const parent = dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  return null;
}

export interface LocateRepoRootOptions extends FindRepoRootOptions {
  moduleUrl?: string;
  cwd?: string;
}

export function locateRepoRoot(options: LocateRepoRootOptions = {}): string | null {
  let moduleDir: string;
  try {
    moduleDir = dirname(fileURLToPath(options.moduleUrl ?? import.meta.url));
  } catch {
    moduleDir = options.cwd ?? process.cwd();
  }
  return findRepoRoot([moduleDir, options.cwd ?? process.cwd()], {
    ...(options.exists !== undefined ? { exists: options.exists } : {}),
  });
}

/** True when the CLI is executing from TypeScript source (tsx) rather than dist. */
export function isSourceRuntime(moduleUrl: string = import.meta.url): boolean {
  try {
    const file = fileURLToPath(moduleUrl);
    return file.endsWith('.ts') || file.endsWith('.mts') || file.endsWith('.cts');
  } catch {
    return true;
  }
}

/** Resolve the tsx CLI entry (`tsx/dist/cli.mjs`) so source mode can be spawned. */
export function resolveTsxCli(repoRoot?: string): string | null {
  const candidates: string[] = [];
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve('tsx/package.json');
    candidates.push(join(dirname(pkg), 'dist', 'cli.mjs'));
  } catch {
    // tsx not resolvable from the CLI package; try workspace locations below.
  }
  if (repoRoot !== undefined) {
    candidates.push(join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'));
  }
  candidates.push(join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'));
  for (const candidate of candidates) {
    if (fsExistsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Decide whether `serve` should prefer the built server or the TS source. */
export function serverModePreference(
  env: NodeJS.ProcessEnv,
  sourceRuntime: boolean = isSourceRuntime(),
): ServerLaunchMode {
  const raw = env.DEVDOCK_SERVER_MODE?.trim().toLowerCase();
  if (raw === 'source' || raw === 'dist') {
    return raw;
  }
  if (raw !== undefined && raw.length > 0 && raw !== 'auto') {
    throw new UsageError('DEVDOCK_SERVER_MODE 只能是 auto、source 或 dist', {
      hint: '源码模式：DEVDOCK_SERVER_MODE=source；构建产物模式：DEVDOCK_SERVER_MODE=dist；默认 auto。',
    });
  }
  return sourceRuntime ? 'source' : 'dist';
}

export interface ServerLaunch {
  mode: ServerLaunchMode;
  repoRoot: string;
  entry: string;
  command: string;
  args: string[];
}

export interface ResolveServerLaunchOptions {
  repoRoot: string | null;
  prefer: ServerLaunchMode;
  exists?: (path: string) => boolean;
  /** Explicit tsx CLI path; `null` means "not available"; undefined = auto-detect. */
  tsxCli?: string | null;
  execPath?: string;
}

/**
 * Locate the server entry (`apps/server/src/server.ts` via tsx, or the built
 * `apps/server/dist/server.js` via plain node) and build its spawn argv.
 */
export function resolveServerLaunch(options: ResolveServerLaunchOptions): ServerLaunch {
  const exists = options.exists ?? fsExistsSync;
  const repoRoot = options.repoRoot;
  if (repoRoot === null || repoRoot.length === 0) {
    throw new CliError('找不到 sciwork 仓库根目录（缺少 pnpm-workspace.yaml / apps/server）。', {
      hint: '请在 sciwork 仓库内运行（例如 `pnpm sciwork serve`），或确认 apps/server 已存在。',
    });
  }
  const serverDir = join(repoRoot, 'apps', 'server');
  const srcEntry = join(serverDir, 'src', 'server.ts');
  const distEntry = join(serverDir, 'dist', 'server.js');
  const execPath = options.execPath ?? process.execPath;
  const hasSource = exists(srcEntry);
  const hasDist = exists(distEntry);
  const tsxCli = options.tsxCli === undefined ? resolveTsxCli(repoRoot) : options.tsxCli;

  const sourceLaunch = (): ServerLaunch | null =>
    hasSource && tsxCli !== null && tsxCli !== undefined
      ? { mode: 'source', repoRoot, entry: srcEntry, command: execPath, args: [tsxCli, srcEntry] }
      : null;
  const distLaunch = (): ServerLaunch | null =>
    hasDist
      ? { mode: 'dist', repoRoot, entry: distEntry, command: execPath, args: [distEntry] }
      : null;

  const order =
    options.prefer === 'source' ? [sourceLaunch, distLaunch] : [distLaunch, sourceLaunch];
  for (const factory of order) {
    const launch = factory();
    if (launch !== null) {
      return launch;
    }
  }
  if (hasSource && (tsxCli === null || tsxCli === undefined)) {
    throw new CliError('找到 server 源码，但未找到 tsx，无法以源码模式启动。', {
      hint: '在仓库根运行 `pnpm install` 安装 tsx，或运行 `pnpm --filter @devdock/server build` 后使用 `DEVDOCK_SERVER_MODE=dist`。',
    });
  }
  throw new CliError(
    '找不到 server 入口（apps/server/src/server.ts 或 apps/server/dist/server.js）。',
    {
      hint: '请在仓库根运行 `pnpm install`，或运行 `pnpm --filter @devdock/server build` 构建服务端。',
    },
  );
}
