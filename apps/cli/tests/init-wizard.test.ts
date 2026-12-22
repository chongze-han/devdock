/* eslint-disable @typescript-eslint/require-await -- mocked clack prompts resolve synchronously */
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../src/lib/context.js';
import {
  buildConfigFromAnswers,
  createDefaultAnswers,
  type WizardAnswers,
} from '../src/prompts/wizard.js';
import { cleanupDir, makeTempDir, makeTestConfig } from './helpers.js';

const mocks = vi.hoisted(() => ({
  intros: [] as string[],
  outros: [] as string[],
  notes: [] as string[],
  logs: [] as Array<{ level: string; message: string }>,
  confirms: [] as Array<{ message: string; initialValue?: boolean }>,
  confirmValues: [] as Array<boolean | undefined>,
  texts: [] as Array<{ message: string; initialValue?: string }>,
  textValues: [] as string[],
}));

vi.mock('@clack/prompts', () => ({
  intro: (message?: string) => {
    mocks.intros.push(message ?? '');
  },
  outro: (message?: string) => {
    mocks.outros.push(message ?? '');
  },
  note: (message?: string) => {
    mocks.notes.push(message ?? '');
  },
  text: async (options: { message: string; initialValue?: string }) => {
    mocks.texts.push({ message: options.message, initialValue: options.initialValue });
    return mocks.textValues.shift() ?? options.initialValue ?? '';
  },
  confirm: async (options: { message: string; initialValue?: boolean }) => {
    mocks.confirms.push({ message: options.message, initialValue: options.initialValue });
    return mocks.confirmValues.shift();
  },
  isCancel: (value: unknown) => typeof value === 'symbol' || value === undefined,
  log: {
    info: (message?: string) => {
      mocks.logs.push({ level: 'info', message: message ?? '' });
    },
    warn: (message?: string) => {
      mocks.logs.push({ level: 'warn', message: message ?? '' });
    },
    success: (message?: string) => {
      mocks.logs.push({ level: 'success', message: message ?? '' });
    },
    error: (message?: string) => {
      mocks.logs.push({ level: 'error', message: message ?? '' });
    },
  },
  cancel: () => undefined,
}));

// Imported after vi.mock (hoisted) so runInitWizard receives the mocked clack.
const { runInitWizard } = await import('../src/prompts/init-wizard.js');

const tempDirs: string[] = [];
function newDir(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) {
    cleanupDir(dir);
  }
});

beforeEach(() => {
  mocks.intros.length = 0;
  mocks.outros.length = 0;
  mocks.notes.length = 0;
  mocks.logs.length = 0;
  mocks.confirms.length = 0;
  mocks.confirmValues.length = 0;
  mocks.texts.length = 0;
  mocks.textValues.length = 0;
});

interface RunOptions {
  env?: NodeJS.ProcessEnv;
  existing?: DevdockConfig | null;
  /** Answers for dataDir prompt(s); remaining prompts use their initialValue. */
  textValues?: string[];
  /** Answers for confirm prompts in order: [token?, start]. */
  confirmValues: Array<boolean | undefined>;
}

async function runWizard(
  dir: string,
  options: RunOptions,
): Promise<{ answers: WizardAnswers; defaults: WizardAnswers }> {
  const env = options.env ?? {};
  const homeDir = join(dir, 'home');
  const defaults = createDefaultAnswers({
    cwd: dir,
    homeDir,
    env,
    existing: options.existing ?? null,
  });
  mocks.textValues = [...(options.textValues ?? [])];
  mocks.confirmValues = [...options.confirmValues];
  const answers = await runInitWizard({
    ctx: { cwd: dir, homeDir, env } as unknown as CliRuntime,
    defaults,
    existing: options.existing ?? null,
    configPath: join(dir, 'config.yaml'),
    environmentLines: ['Node.js v22.0.0', 'git 2.45.0'],
    legacyKeys: [],
    planPorts: async (current) => ({
      ports: { control: current.server.port, gateway: current.server.gatewayPort },
      conflicts: [],
      reused: [],
      notices: [],
    }),
  });
  return { answers, defaults };
}

function logged(level: string): string {
  return mocks.logs
    .filter((entry) => entry.level === level)
    .map((entry) => entry.message)
    .join('\n');
}

describe('interactive init wizard (v0.7: gateway workbench + API token)', () => {
  it('shows gateway/workbench/portal notes and does not ask for a docs directory or gateway host', async () => {
    const dir = newDir();
    const { answers } = await runWizard(dir, { confirmValues: [true, true] });
    expect(mocks.intros).toEqual(['sciwork 初始化向导']);
    const notes = mocks.notes.join('\n');
    expect(notes).toContain('网关：监听 0.0.0.0:80');
    expect(notes).toContain('工作台 /devdock/');
    expect(notes).toContain('根路径 / 为网关导航门户');
    expect(notes).toContain('不会自动创建任何路由');
    expect(notes).toContain('docs add <url>');
    // No docs-root question; no gateway-host/workbench-path prompt.
    const promptMessages = [...mocks.texts, ...mocks.confirms]
      .map((prompt) => prompt.message)
      .join('\n');
    expect(promptMessages).not.toContain('文档目录');
    expect(promptMessages).not.toContain('文档根');
    expect(promptMessages).not.toContain('gatewayHost');
    expect(promptMessages).not.toContain('监听地址');
    expect(promptMessages).not.toContain('工作台路径');
    expect(mocks.texts.every((prompt) => prompt.message.includes('数据目录'))).toBe(true);
    expect(answers.server).toEqual({
      host: '127.0.0.1',
      port: 3001,
      gatewayHost: '0.0.0.0',
      gatewayPort: 80,
      workbenchPath: '/devdock',
    });
  });

  it('token confirm defaults to yes; choosing yes generates a 32-char token and writes it into the config', async () => {
    const dir = newDir();
    const { answers } = await runWizard(dir, { confirmValues: [true, true] });
    const tokenPrompt = mocks.confirms.find((prompt) => prompt.message.includes('API 令牌'));
    expect(tokenPrompt).toBeDefined();
    expect(tokenPrompt?.initialValue).toBe(true);
    expect(tokenPrompt?.message).toContain('/devdock');
    expect(tokenPrompt?.message).toContain('推荐生成');

    expect(answers.apiToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(answers.start).toBe(true);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.server.apiToken).toBe(answers.apiToken);
    expect(config.server.gatewayHost).toBe('0.0.0.0');
    expect(config.server.gatewayPort).toBe(80);
    expect(config.server.workbenchPath).toBe('/devdock');
    expect(JSON.stringify(config)).toContain(answers.apiToken ?? '\u0000');
    expect(logged('success')).toContain('将生成新的 API 令牌');
    expect(logged('success')).toContain('仅');
    expect(logged('warn')).not.toContain('未生成 API 令牌');
  });

  it('choosing no does not write a token and warns that gateway workbench API calls will be rejected', async () => {
    const dir = newDir();
    const { answers } = await runWizard(dir, { confirmValues: [false, true] });
    expect(answers.apiToken).toBeUndefined();
    expect(answers.start).toBe(true);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.server.apiToken).toBeUndefined();
    expect('apiToken' in config.server).toBe(false);
    expect(config.server.workbenchPath).toBe('/devdock');
    const warn = logged('warn');
    expect(warn).toContain('未生成 API 令牌');
    expect(warn).toContain('/devdock/');
    expect(warn).toContain('会被拒绝');
    expect(warn).toContain('仍可用');
    expect(warn).toContain('server.apiToken');
    expect(warn).toContain('DEVDOCK_API_TOKEN');
  });

  it('an env DEVDOCK_API_TOKEN is used without asking to generate; it is not printed and is written to config', async () => {
    const dir = newDir();
    const envToken = 'env-token-0123456789abcdef';
    const { answers } = await runWizard(dir, {
      env: { DEVDOCK_API_TOKEN: envToken, DEVDOCK_WORKBENCH_PATH: '/console' },
      confirmValues: [true],
    });
    // Only the start confirm remains (no token-generation prompt).
    expect(mocks.confirms).toHaveLength(1);
    expect(mocks.confirms[0]?.message).toContain('现在启动服务');
    expect(mocks.confirms.some((prompt) => prompt.message.includes('生成 API 令牌'))).toBe(false);
    expect(answers.apiToken).toBe(envToken);
    expect(answers.server.workbenchPath).toBe('/console');
    expect(mocks.notes.join('\n')).toContain('工作台 /console/');
    const info = logged('info');
    expect(info).toContain('已有 API 令牌');
    expect(info).toContain('DEVDOCK_API_TOKEN');
    expect(info).not.toContain(envToken);
    expect(logged('warn')).not.toContain('未生成 API 令牌');
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home') });
    expect(config.server.apiToken).toBe(envToken);
    expect(config.server.workbenchPath).toBe('/console');
  });

  it('an existing config token is preserved without a prompt and is not printed', async () => {
    const dir = newDir();
    const existingToken = 'existing-token-0123456789abcdef';
    const existing = makeTestConfig({
      dir,
      apiToken: existingToken,
      server: { port: 43101, gatewayPort: 43102 },
    });
    const { answers } = await runWizard(dir, { existing, confirmValues: [true] });
    expect(mocks.confirms).toHaveLength(1);
    expect(mocks.confirms[0]?.message).toContain('现在启动服务');
    expect(answers.apiToken).toBe(existingToken);
    expect(answers.server.port).toBe(43101);
    expect(answers.server.gatewayPort).toBe(43102);
    const info = logged('info');
    expect(info).toContain('已有 API 令牌');
    expect(info).not.toContain(existingToken);
    const config = buildConfigFromAnswers(answers, { homeDir: join(dir, 'home'), base: existing });
    expect(config.server.apiToken).toBe(existingToken);
    expect(config.server.workbenchPath).toBe('/devdock');
  });

  it('supports editing dataDir and choosing not to start the server', async () => {
    const dir = newDir();
    const customData = join(dir, 'custom-data');
    const { answers } = await runWizard(dir, {
      textValues: [customData],
      confirmValues: [true, false],
    });
    expect(answers.dataDir).toBe(customData);
    expect(answers.start).toBe(false);
    expect(answers.apiToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(mocks.texts[0]?.message).toContain('数据目录');
  });
});
