// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  cleanLogText,
  countContent,
  formatBytes,
  formatClock,
  formatDateLabel,
  formatDateTime,
  formatDuration,
  formatIsoDateTime,
  formatLatency,
  formatNumber,
  formatPercent,
  stripAnsi,
  stripHtmlToText,
} from '../src/lib/format';

describe('number and byte formatting', () => {
  it('formats integers with thousands separators', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(1234)).toBe('1,234');
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatNumber(-9876)).toBe('-9,876');
    expect(formatNumber(Number.NaN)).toBe('—');
  });

  it('formats byte sizes with binary units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024)).toBe('10.0 KB');
    expect(formatBytes(100 * 1024)).toBe('100 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB');
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });

  it('formats durations and latencies', () => {
    expect(formatDuration(0)).toBe('0 ms');
    expect(formatDuration(250)).toBe('250 ms');
    expect(formatDuration(1500)).toBe('1.50 s');
    expect(formatDuration(12500)).toBe('12.5 s');
    expect(formatDuration(65000)).toBe('1 分 5 秒');
    expect(formatDuration(-5)).toBe('—');
    expect(formatDuration(null)).toBe('—');
    expect(formatLatency(null)).toBe('—');
    expect(formatLatency(12.6)).toBe('13 ms');
  });

  it('computes clamped percentages', () => {
    expect(formatPercent(1, 4)).toBe(25);
    expect(formatPercent(1, 3)).toBe(33);
    expect(formatPercent(0, 5)).toBe(0);
    expect(formatPercent(5, 0)).toBe(0);
    expect(formatPercent(9, 2)).toBe(100);
  });
});

describe('date and time formatting', () => {
  it('formats local date-time and clock values deterministically', () => {
    const timestamp = new Date(2026, 11, 22, 9, 5, 42).getTime();
    expect(formatDateTime(timestamp)).toBe('2026-12-22 09:05');
    expect(formatClock(timestamp)).toBe('09:05:42');
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatClock(Number.NaN)).toBe('—');
  });

  it('formats ISO strings and frontmatter date labels without timezone shifts', () => {
    const iso = new Date(2026, 11, 22, 9, 5).toISOString();
    expect(formatIsoDateTime(iso)).toBe('2026-12-22 09:05');
    expect(formatIsoDateTime('not-a-date')).toBe('not-a-date');
    expect(formatIsoDateTime(null)).toBe('—');
    expect(formatDateLabel('2026-12-22')).toBe('2026-12-22');
    expect(formatDateLabel('2026-12-22T08:00:00.000Z')).toBe('2026-12-22');
    expect(formatDateLabel('2026年12月')).toBe('2026年12月');
    expect(formatDateLabel('  ')).toBe('');
    expect(formatDateLabel(null)).toBe('');
  });
});

describe('log cleaning', () => {
  it('strips CSI and OSC escape sequences', () => {
    expect(stripAnsi('\u001b[31merror\u001b[0m ok')).toBe('error ok');
    expect(stripAnsi('\u001b[1;32mready\u001b[0m')).toBe('ready');
    expect(stripAnsi('\u001b]0;window title\u0007hello')).toBe('hello');
    expect(stripAnsi('plain text')).toBe('plain text');
  });

  it('normalises newlines and trailing blank lines for display', () => {
    expect(cleanLogText('\u001b[32mhello\u001b[0m\r\nworld\r\n\r\n')).toBe('hello\nworld');
    expect(cleanLogText('a\rb')).toBe('a\nb');
    expect(cleanLogText('')).toBe('');
  });
});

describe('HTML to text and content counts', () => {
  it('extracts collapsed plain text and ignores script/style content', () => {
    expect(stripHtmlToText('<h1>你好</h1><p>Hello <strong>world</strong> &amp; friends</p>')).toBe(
      '你好 Hello world & friends',
    );
    expect(stripHtmlToText('<p>a</p><script>alert("x")</script><style>.x{}</style><p>b</p>')).toBe(
      'a b',
    );
    expect(stripHtmlToText('')).toBe('');
  });

  it('counts non-whitespace characters and estimates reading minutes', () => {
    const short = countContent('<p>你好 <strong>世界</strong></p>');
    expect(short.chars).toBe(4);
    expect(short.readingMinutes).toBe(1);

    const empty = countContent('<p> </p>');
    expect(empty).toEqual({ chars: 0, readingMinutes: 0 });

    const long = countContent(`<p>${'字'.repeat(900)}</p>`);
    expect(long.chars).toBe(900);
    expect(long.readingMinutes).toBe(3);
  });
});
