/**
 * Tiny dependency-free table formatter. Widths are computed with East Asian
 * wide characters counted as two cells so Chinese columns line up.
 */

const ESCAPE = String.fromCharCode(27);
const ANSI_PATTERN = new RegExp(`${ESCAPE}\\[[0-?]*[ -/]*[@-~]`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

function isCombining(codePoint: number): boolean {
  return (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f) ||
    codePoint === 0x200b ||
    codePoint === 0x200c ||
    codePoint === 0x200d ||
    codePoint === 0xfeff
  );
}

function isWide(codePoint: number): boolean {
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
      (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  );
}

/** Terminal cell width of a string (ANSI escapes ignored, CJK counted as 2). */
export function displayWidth(text: string): number {
  let width = 0;
  for (const character of stripAnsi(text)) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) {
      continue;
    }
    if (codePoint === 0 || codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) {
      continue;
    }
    if (isCombining(codePoint)) {
      continue;
    }
    width += isWide(codePoint) ? 2 : 1;
  }
  return width;
}

export function padEndDisplay(text: string, width: number): string {
  const pad = Math.max(0, width - displayWidth(text));
  return text + ' '.repeat(pad);
}

export function padStartDisplay(text: string, width: number): string {
  const pad = Math.max(0, width - displayWidth(text));
  return ' '.repeat(pad) + text;
}

export function truncateDisplay(text: string, maxWidth: number): string {
  if (maxWidth <= 0 || displayWidth(text) <= maxWidth) {
    return text;
  }
  const plain = stripAnsi(text).replace(/\r?\n/g, ' ');
  if (maxWidth === 1) {
    return '…';
  }
  let result = '';
  let used = 0;
  for (const character of plain) {
    const codePoint = character.codePointAt(0);
    const width = codePoint !== undefined && isWide(codePoint) ? 2 : 1;
    if (used + width > maxWidth - 1) {
      break;
    }
    result += character;
    used += width;
  }
  return `${result}…`;
}

export type ColumnAlign = 'left' | 'right';

export interface TableOptions {
  head?: readonly string[];
  rows: ReadonlyArray<ReadonlyArray<string>>;
  align?: readonly ColumnAlign[];
  /** Truncate each cell to this display width (default 60). Use 0 for no limit. */
  maxColumnWidth?: number;
}

function cleanCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\t/g, ' ');
}

/** Render a plain aligned table (no trailing newline). */
export function formatTable(options: TableOptions): string {
  const head = options.head?.map(cleanCell);
  const rows = options.rows.map((row) => row.map(cleanCell));
  const columnCount = Math.max(head?.length ?? 0, ...rows.map((row) => row.length), 0);
  if (columnCount === 0) {
    return '';
  }
  const maxColumnWidth = options.maxColumnWidth ?? 60;
  const limit = (cell: string): string =>
    maxColumnWidth > 0 ? truncateDisplay(cell, maxColumnWidth) : cell;
  const normalizedHead = head?.map(limit);
  const normalizedRows = rows.map((row) =>
    Array.from({ length: columnCount }, (_, index) => limit(row[index] ?? '')),
  );
  const widths: number[] = Array.from({ length: columnCount }, (_, index) => {
    let width =
      normalizedHead?.[index] !== undefined ? displayWidth(normalizedHead[index] ?? '') : 0;
    for (const row of normalizedRows) {
      width = Math.max(width, displayWidth(row[index] ?? ''));
    }
    return width;
  });
  const align: ColumnAlign[] = Array.from(
    { length: columnCount },
    (_, index) => options.align?.[index] ?? 'left',
  );
  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, index) => {
        const width = widths[index] ?? 0;
        return align[index] === 'right' ? padStartDisplay(cell, width) : padEndDisplay(cell, width);
      })
      .join('  ')
      .replace(/\s+$/, '');
  const lines: string[] = [];
  if (normalizedHead !== undefined) {
    lines.push(renderRow(normalizedHead));
    lines.push(widths.map((width) => '─'.repeat(Math.max(1, width))).join('  '));
  }
  for (const row of normalizedRows) {
    lines.push(renderRow(row));
  }
  return lines.join('\n');
}
