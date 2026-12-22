import { runCli } from './lib/run-cli.js';
import { exitWhenFlushed } from './lib/exit.js';

// Exit codes: 0 success; 1 runtime failure; 2 usage/argument error (incl.
// non-TTY init without --yes); 130 user cancellation (Ctrl+C).
const exitCode = await runCli(process.argv);
process.exitCode = exitCode;
// Flush output, then exit explicitly so a timed-out network probe cannot keep
// the process alive for ~30s after the command has finished.
exitWhenFlushed(exitCode);
