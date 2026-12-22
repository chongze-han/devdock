import type { DevdockConfig } from '@devdock/shared';
import { createProcessIO, createUi, type CliIO, type Ui } from '../ui/index.js';
import { homeDirFromEnv } from './home.js';
import type { RandomSource } from '../prompts/wizard.js';
import type { GiteaConnectivityResult } from './gateway.js';
import type {
  BackgroundServerOptions,
  BackgroundServerResult,
  ForegroundServerOptions,
  ForegroundServerResult,
  StopServerOptions,
  StopServerResult,
} from './server-control.js';
import type { DockerFactory } from './docker-ops.js';
import type { IndexerFactory } from './indexer-ops.js';
import type { GitExec } from './docs-import.js';

export type Opener = (url: string, platform: NodeJS.Platform) => Promise<void>;

/**
 * Injectable dependencies. Every field is optional; production uses the
 * defaults (real process IO, real fetch, real DockerService, real spawn...).
 */
export interface CliDeps {
  io?: CliIO;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  randomSource?: RandomSource;
  debug?: boolean;
  configPath?: string;
  dockerFactory?: DockerFactory;
  indexerFactory?: IndexerFactory;
  /** Replace the system `git` runner used by `docs add/sync` (tests/tooling). */
  git?: GitExec;
  open?: Opener;
  daemon?: (options: BackgroundServerOptions) => Promise<BackgroundServerResult>;
  foreground?: (options: ForegroundServerOptions) => Promise<ForegroundServerResult>;
  stop?: (options: StopServerOptions) => Promise<StopServerResult>;
  verifyGateway?: (config: DevdockConfig) => Promise<GiteaConnectivityResult>;
  onExitCode?: (code: number) => void;
}

export interface CliRuntime {
  readonly io: CliIO;
  readonly ui: Ui;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
  readonly configPath: string | undefined;
  readonly debug: boolean;
  readonly interactive: boolean;
  readonly fetch: typeof fetch;
  readonly deps: CliDeps;
  setExitCode(code: number): void;
  readonly exitCode: number;
}

/** Build a runtime from (possibly partial) injected dependencies. */
export function createRuntime(deps: CliDeps = {}): CliRuntime {
  const env = deps.env ?? process.env;
  const io = deps.io ?? createProcessIO(env);
  const ui = createUi(io);
  const debug = deps.debug ?? (env.DEVDOCK_DEBUG === '1' || env.DEVDOCK_DEBUG === 'true');
  let exitCode = 0;
  return {
    io,
    ui,
    env,
    cwd: deps.cwd ?? process.cwd(),
    homeDir: deps.homeDir ?? homeDirFromEnv(env),
    platform: deps.platform ?? process.platform,
    configPath: deps.configPath,
    debug: debug === true,
    interactive: io.stdinIsTTY && io.stdoutIsTTY,
    fetch: deps.fetch ?? globalThis.fetch,
    deps,
    setExitCode(code: number): void {
      exitCode = code;
      deps.onExitCode?.(code);
    },
    get exitCode(): number {
      return exitCode;
    },
  };
}

/** Return a copy of the runtime with a different raw `--config` value. */
export function withConfigPath(ctx: CliRuntime, configPath: string | undefined): CliRuntime {
  return { ...ctx, configPath };
}
