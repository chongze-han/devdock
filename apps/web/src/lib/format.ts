function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}${String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

function isValidTimestamp(timestamp: number | null | undefined): timestamp is number {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp >= 0;
}

/** Local datetime, e.g. `2026-12-22 09:05`. */
export function formatDateTime(timestamp: number | null | undefined): string {
  if (!isValidTimestamp(timestamp)) {
    return '—';
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Local clock with seconds, e.g. `09:05:42`. */
export function formatClock(timestamp: number | null | undefined): string {
  if (!isValidTimestamp(timestamp)) {
    return '—';
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** Format ISO-ish strings returned by Docker (e.g. `2026-12-22T08:00:00Z`). */
export function formatIsoDateTime(value: string | null | undefined): string {
  if (!value) {
    return '—';
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return value;
  }
  return formatDateTime(timestamp);
}

/**
 * Frontmatter dates are free-form strings; keep the date part of ISO values and
 * return other strings untouched. Never shifts date-only values across timezones.
 */
export function formatDateLabel(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  const trimmed = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = -1;
  do {
    value /= 1024;
    unitIndex += 1;
  } while (value >= 1024 && unitIndex < units.length - 1);
  const digits = value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unitIndex] ?? 'B'}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  }
  const totalSeconds = Math.round(ms / 1000);
  return `${Math.floor(totalSeconds / 60)} 分 ${totalSeconds % 60} 秒`;
}

export function formatLatency(latencyMs: number | null | undefined): string {
  if (
    latencyMs === null ||
    latencyMs === undefined ||
    !Number.isFinite(latencyMs) ||
    latencyMs < 0
  ) {
    return '—';
  }
  return `${Math.round(latencyMs)} ms`;
}

export function formatPercent(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return 0;
  }
  return Math.min(100, Math.round((part / total) * 100));
}

// Control characters are built at runtime so the regex literals stay free of
// raw control bytes (and eslint's no-control-regex stays satisfied).
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_CSI_PATTERN = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g');
const ANSI_OSC_PATTERN = new RegExp(`${ESC}\\][^${BEL}]*(?:${BEL}|${ESC}\\\\)`, 'g');

/** Remove ANSI CSI / OSC escape sequences from container logs. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_CSI_PATTERN, '').replace(ANSI_OSC_PATTERN, '');
}

/** Make raw container logs safe and tidy for plain-text display. */
export function cleanLogText(text: string): string {
  return stripAnsi(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
};

/** Convert server-sanitized HTML into collapsed plain text (for word counts only). */
export function stripHtmlToText(html: string): string {
  const withoutBlocks = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  const decoded = withoutBlocks.replace(
    /&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi,
    (match, name: string) => {
      return HTML_ENTITIES[name.toLowerCase()] ?? match;
    },
  );
  return decoded.replace(/\s+/g, ' ').trim();
}

export interface ContentCount {
  chars: number;
  readingMinutes: number;
}

/** Rough Chinese-friendly word count and reading estimate from rendered HTML. */
export function countContent(html: string): ContentCount {
  const plain = stripHtmlToText(html);
  const chars = Array.from(plain.replace(/\s+/g, '')).length;
  return {
    chars,
    readingMinutes: chars === 0 ? 0 : Math.max(1, Math.ceil(chars / 400)),
  };
}
