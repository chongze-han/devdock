import { createColors } from 'picocolors';
import type { ErrorDescription } from '../lib/errors.js';
import type { CliIO } from './io.js';
import { displayWidth, formatTable, padEndDisplay, type TableOptions } from './table.js';

export type { CliIO, MemoryIO } from './io.js';
export { createMemoryIO, createProcessIO, detectColor } from './io.js';
export { displayWidth, formatTable, stripAnsi, truncateDisplay } from './table.js';
export type { ColumnAlign, TableOptions } from './table.js';

export type Palette = ReturnType<typeof createColors>;

/**
 * Presentation facade used by every command. Regular output goes to stdout,
 * warnings/errors to stderr, so `--json` payloads (stdout) stay machine
 * readable even when the CLI had to fall back to the local database.
 */
export interface Ui {
  readonly io: CliIO;
  readonly colors: Palette;
  readonly color: boolean;
  info(message: string): void;
  success(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  step(message: string): void;
  dim(message: string): void;
  line(text?: string): void;
  blank(): void;
  section(title: string): void;
  bullet(message: string): void;
  table(options: TableOptions): void;
  keyValue(rows: ReadonlyArray<readonly [string, string]>): void;
  json(value: unknown): void;
  errorBlock(description: ErrorDescription): void;
}

export function createUi(io: CliIO): Ui {
  const colors = createColors(io.color);
  const out = (text: string): void => {
    io.writeOut(text.endsWith('\n') ? text : `${text}\n`);
  };
  const err = (text: string): void => {
    io.writeErr(text.endsWith('\n') ? text : `${text}\n`);
  };
  return {
    io,
    colors,
    color: io.color,
    info(message: string): void {
      out(`${colors.cyan('ℹ')} ${message}`);
    },
    success(message: string): void {
      out(`${colors.green('✓')} ${message}`);
    },
    warn(message: string): void {
      err(`${colors.yellow('!')} ${colors.yellow(message)}`);
    },
    error(message: string): void {
      err(`${colors.red('✗')} ${colors.red(message)}`);
    },
    step(message: string): void {
      out(`${colors.cyan('▸')} ${message}`);
    },
    dim(message: string): void {
      out(colors.dim(message));
    },
    line(text = ''): void {
      out(text);
    },
    blank(): void {
      io.writeOut('\n');
    },
    section(title: string): void {
      io.writeOut(`\n${colors.bold(colors.cyan(title))}\n`);
    },
    bullet(message: string): void {
      out(`  ${colors.dim('•')} ${message}`);
    },
    table(options: TableOptions): void {
      const rendered = formatTable(options);
      if (rendered.length > 0) {
        out(rendered);
      }
    },
    keyValue(rows: ReadonlyArray<readonly [string, string]>): void {
      let width = 0;
      for (const [key] of rows) {
        width = Math.max(width, displayWidth(key));
      }
      for (const [key, value] of rows) {
        out(`  ${colors.dim(padEndDisplay(key, width))}  ${value}`);
      }
    },
    json(value: unknown): void {
      out(JSON.stringify(value ?? null, null, 2));
    },
    errorBlock(description: ErrorDescription): void {
      const lines: string[] = [];
      if (description.message.length > 0) {
        const [first = '', ...rest] = description.message.split('\n');
        lines.push(`${colors.red('✗')} ${colors.red(first)}`);
        for (const line of rest) {
          lines.push(`  ${colors.red(line)}`);
        }
      }
      if (description.hint !== undefined && description.hint.trim().length > 0) {
        const hintLines = description.hint.split('\n');
        hintLines.forEach((line, index) => {
          const prefix = index === 0 ? `  ${colors.yellow('→')} ` : '    ';
          lines.push(`${prefix}${colors.yellow(line)}`);
        });
      }
      if (description.stack !== undefined) {
        lines.push(colors.dim(description.stack));
      }
      if (lines.length > 0) {
        err(lines.join('\n'));
      }
    },
  };
}
