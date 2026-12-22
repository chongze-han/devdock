import { CommanderError } from 'commander';
import { buildProgram } from '../program.js';
import { createRuntime, type CliDeps } from './context.js';
import { describeError, isSilentError, type CliError } from './errors.js';

export interface RunCliOptions extends CliDeps {
  /** Override argv[0] display name (defaults to `devdock`). */
  programName?: string;
}

/**
 * Run the CLI against an argv array (like process.argv) and resolve the exit
 * code instead of calling process.exit. Commander's help/version and parse
 * errors are converted into exit codes here; runtime failures print a concise
 * Chinese error (stack only with DEVDOCK_DEBUG=1).
 */
export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  let exitCode = 0;
  const runtime = createRuntime({
    ...deps,
    onExitCode: (code: number): void => {
      exitCode = code;
    },
  });
  const program = buildProgram(runtime);
  try {
    await program.parseAsync(argv);
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      // Commander already wrote help / version / error + usage through our IO.
      return error.exitCode;
    }
    if (isSilentError(error)) {
      return error.exitCode;
    }
    runtime.ui.errorBlock(describeError(error, { debug: runtime.debug }));
    if (
      error instanceof Error &&
      'exitCode' in error &&
      typeof (error as CliError).exitCode === 'number'
    ) {
      return (error as CliError).exitCode;
    }
    return 1;
  }
}
