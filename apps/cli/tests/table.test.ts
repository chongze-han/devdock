import { describe, expect, it } from 'vitest';
import { createMemoryIO, createUi, detectColor } from '../src/ui/index.js';
import { displayWidth, formatTable, padEndDisplay, truncateDisplay } from '../src/ui/table.js';
import {
  formatBool,
  formatBytes,
  formatDuration,
  formatTimestamp,
  healthStateLabel,
  runtimeHealthState,
  shortId,
  summarizeRouteHealth,
  routeTableRow,
  ROUTE_TABLE_HEAD,
} from '../src/lib/format.js';
import {
  createFakeDocker,
  makeDockerEnvironment,
  makeDockerStatus,
  makeRouteView,
} from './helpers.js';

describe('display width & table formatting', () => {
  it('counts CJK/wide characters as two cells and ignores ANSI codes', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('中文')).toBe(4);
    expect(displayWidth('A中b')).toBe(4);
    expect(displayWidth('\u001b[31mred\u001b[0m')).toBe(3);
    expect(padEndDisplay('中', 4)).toBe('中  ');
    expect(truncateDisplay('abcdefghij', 5)).toBe('abcd…');
    expect(truncateDisplay('中文中文中文', 5)).toBe('中文…');
    expect(truncateDisplay('short', 10)).toBe('short');
  });

  it('renders an aligned table with CJK widths and no trailing whitespace', () => {
    const table = formatTable({
      head: ['名称', '值'],
      rows: [
        ['中文', '1'],
        ['a', '22'],
      ],
    });
    const lines = table.split('\n');
    expect(lines[0]).toBe('名称  值');
    expect(lines[1]).toBe('────  ──');
    expect(lines[2]).toBe('中文  1');
    expect(lines[3]).toBe('a     22');
    for (const line of lines) {
      expect(line).toBe(line.replace(/\s+$/, ''));
    }
  });

  it('supports right alignment, truncation and empty rows', () => {
    const table = formatTable({
      head: ['N', '名称'],
      align: ['right', 'left'],
      rows: [
        ['1', 'abcdefghij'],
        ['100', '中文中文中文'],
      ],
      maxColumnWidth: 6,
    });
    const lines = table.split('\n');
    expect(lines[0]).toBe('  N  名称');
    expect(lines[2]).toBe('  1  abcde…');
    expect(lines[3]).toBe('100  中文…');
    expect(formatTable({ rows: [] })).toBe('');
    expect(formatTable({ head: ['A'], rows: [] })).toBe('A\n─');
  });
});

describe('value formatting', () => {
  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.50 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB');
    expect(formatBytes(10 * 1024 * 1024 * 1024)).toBe('10.0 GB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });

  it('formats durations and timestamps', () => {
    expect(formatDuration(500)).toBe('500ms');
    expect(formatDuration(1500)).toBe('1.5s');
    expect(formatDuration(15000)).toBe('15s');
    expect(formatDuration(65000)).toBe('1m5s');
    expect(formatDuration(-1)).toBe('—');
    expect(formatTimestamp(null)).toBe('—');
    expect(formatTimestamp(0)).toBe('—');
    expect(formatTimestamp(Date.UTC(2026, 0, 2, 3, 4, 5))).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(shortId('1234567890abcdef', 8)).toBe('12345678…');
    expect(shortId('short', 8)).toBe('short');
    expect(formatBool(true)).toBe('是');
    expect(formatBool(false)).toBe('否');
  });

  it('summarizes runtime health', () => {
    const healthy = makeRouteView();
    expect(runtimeHealthState(healthy)).toBe('healthy');
    expect(healthStateLabel('healthy')).toBe('正常');
    expect(summarizeRouteHealth(healthy)).toContain('healthy 12ms');

    const unhealthy = makeRouteView();
    unhealthy.health.upstreams[0] = {
      ...unhealthy.health.upstreams[0]!,
      status: 'unhealthy',
      consecutiveFailures: 3,
      lastError: 'connect ECONNREFUSED',
      lastLatencyMs: null,
    };
    expect(runtimeHealthState(unhealthy)).toBe('unhealthy');
    expect(summarizeRouteHealth(unhealthy)).toContain('ECONNREFUSED');

    const unknown = makeRouteView();
    unknown.health.upstreams[0] = { ...unknown.health.upstreams[0]!, status: 'unknown' };
    expect(runtimeHealthState(unknown)).toBe('unknown');
    expect(healthStateLabel('unknown')).toBe('未知');
  });

  it('builds route table rows for API views and local fallback rows', () => {
    expect(ROUTE_TABLE_HEAD[0]).toBe('ID');
    const view = makeRouteView({ host: 'gitea.localhost', prefix: '/gitea', stripPrefix: false });
    const row = routeTableRow(view);
    expect(row[0]).toBe(view.id);
    expect(row[1]).toBe('gitea');
    expect(row[2]).toBe('gitea.localhost');
    expect(row[3]).toBe('/gitea');
    expect(row[4]).toBe('http://127.0.0.1:3000');
    expect(row[5]).toBe('否');
    expect(row[6]).toBe('启用');
    expect(row[7]).toContain('正常');
    expect(row[7]).toContain('healthy 12ms');

    const local = routeTableRow({
      id: 'abc',
      name: 'local',
      host: null,
      prefix: '/',
      upstreams: ['http://127.0.0.1:4000'],
      stripPrefix: true,
      healthCheck: { enabled: false },
      enabled: true,
    });
    expect(local[2]).toBe('（任意）');
    expect(local[5]).toBe('是');
    expect(local[6]).toBe('关闭');
    expect(local[7]).toBe('—（服务未运行）');
  });
});

describe('Ui facade', () => {
  it('routes regular output to stdout and warnings/errors to stderr', () => {
    const io = createMemoryIO({ color: false });
    const ui = createUi(io);
    ui.info('hello');
    ui.success('done');
    ui.step('step');
    ui.warn('careful');
    ui.error('boom');
    expect(io.outText).toContain('hello');
    expect(io.outText).toContain('done');
    expect(io.outText).toContain('step');
    expect(io.outText).not.toContain('careful');
    expect(io.outText).not.toContain('boom');
    expect(io.errText).toContain('careful');
    expect(io.errText).toContain('boom');
    expect(io.outText).not.toContain('\u001b[');
  });

  it('emits JSON to stdout only', () => {
    const io = createMemoryIO({ color: false });
    const ui = createUi(io);
    ui.warn('falling back');
    ui.json({ source: 'local', items: [] });
    expect(JSON.parse(io.outText)).toEqual({ source: 'local', items: [] });
    expect(io.errText).toContain('falling back');
  });

  it('prints key/value blocks, tables and error blocks', () => {
    const io = createMemoryIO({ color: false });
    const ui = createUi(io);
    ui.keyValue([
      ['控制台', 'http://localhost:3001/'],
      ['Value', 'x'],
    ]);
    expect(io.outText).toContain('控制台  http://localhost:3001/');
    io.clear();
    ui.table({ head: ['A', 'B'], rows: [['1', '2']] });
    expect(io.outText).toContain('A  B');
    io.clear();
    ui.errorBlock({ message: '出错了', hint: '请重试', stack: 'at foo' });
    expect(io.errText).toContain('出错了');
    expect(io.errText).toContain('请重试');
    expect(io.outText).toBe('');
    // errorBlock prints a stack only when the caller passes one (describeError gates it on DEVDOCK_DEBUG).
    expect(io.errText).toContain('at foo');
  });

  it('enables colors only when requested', () => {
    const colored = createMemoryIO({ color: true });
    createUi(colored).info('hello');
    expect(colored.outText).toContain('\u001b[');
    expect(detectColor({ NO_COLOR: '1' }, true)).toBe(false);
    expect(detectColor({ FORCE_COLOR: '1' }, false)).toBe(true);
    expect(detectColor({ TERM: 'dumb' }, true)).toBe(false);
    expect(detectColor({}, true)).toBe(true);
    expect(detectColor({}, false)).toBe(false);
  });
});

describe('fake helpers sanity', () => {
  it('createFakeDocker records calls', async () => {
    const { docker, calls } = createFakeDocker({
      environment: makeDockerEnvironment({ composeAvailable: false }),
    });
    expect((await docker.environment()).composeAvailable).toBe(false);
    expect((await docker.status()).projectName).toBe('devdock');
    expect((await docker.up()).notes).toEqual(['Gitea 已就绪']);
    await docker.restart(['gitea']);
    await docker.logs('runner', 5);
    expect(calls).toEqual(['environment', 'status', 'up', 'restart:gitea', 'logs:runner:5']);
    expect(makeDockerStatus().gitea.state).toBe('running');
  });
});
