/**
 * Output abstraction for the CLI. All command code talks to `CliIO`/`Ui`
 * instead of `console`, which keeps `--json` output clean and makes tests
 * deterministic. `console.log` is forbidden by ESLint.
 */
export interface CliIO {
  writeOut(text: string): void;
  writeErr(text: string): void;
  readonly stdinIsTTY: boolean;
  readonly stdoutIsTTY: boolean;
  readonly columns: number;
  readonly color: boolean;
}

export interface MemoryIO extends CliIO {
  readonly outText: string;
  readonly errText: string;
  clear(): void;
}

function truthyColorEnv(value: string | undefined): boolean | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  if (value === '0' || value.toLowerCase() === 'false') {
    return false;
  }
  return true;
}

export function detectColor(env: NodeJS.ProcessEnv, stdoutIsTTY: boolean): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    return false;
  }
  const forced = truthyColorEnv(env.FORCE_COLOR);
  if (forced !== undefined) {
    return forced;
  }
  if ((env.TERM ?? '') === 'dumb') {
    return false;
  }
  return stdoutIsTTY;
}

/** Production IO backed by process.stdout / process.stderr. */
export function createProcessIO(env: NodeJS.ProcessEnv = process.env): CliIO {
  const stdoutIsTTY = Boolean(process.stdout.isTTY);
  const stdinIsTTY = Boolean(process.stdin.isTTY);
  const columns =
    typeof process.stdout.columns === 'number' && process.stdout.columns >= 20
      ? process.stdout.columns
      : 80;
  return {
    writeOut: (text: string): void => {
      process.stdout.write(text);
    },
    writeErr: (text: string): void => {
      process.stderr.write(text);
    },
    stdinIsTTY,
    stdoutIsTTY,
    columns,
    color: detectColor(env, stdoutIsTTY),
  };
}

export interface MemoryIOOptions {
  interactive?: boolean;
  stdoutIsTTY?: boolean;
  stdinIsTTY?: boolean;
  color?: boolean;
  columns?: number;
}

/** In-memory IO used by tests (and by embedded invocations). */
export function createMemoryIO(options: MemoryIOOptions = {}): MemoryIO {
  let out = '';
  let err = '';
  const interactive = options.interactive ?? false;
  return {
    writeOut: (text: string): void => {
      out += text;
    },
    writeErr: (text: string): void => {
      err += text;
    },
    get outText(): string {
      return out;
    },
    get errText(): string {
      return err;
    },
    stdinIsTTY: options.stdinIsTTY ?? interactive,
    stdoutIsTTY: options.stdoutIsTTY ?? interactive,
    columns: options.columns ?? 100,
    color: options.color ?? false,
    clear: (): void => {
      out = '';
      err = '';
    },
  };
}
