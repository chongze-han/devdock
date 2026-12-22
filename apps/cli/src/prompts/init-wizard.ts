import { statSync } from 'node:fs';
import { confirm, intro, isCancel, log, note, outro, text } from '@clack/prompts';
import type { CANCEL_SYMBOL } from '@clack/prompts';
import type { DevdockConfig } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { CancelledError } from '../lib/errors.js';
import { checkPortAvailableLocal, type ResolvedPortPlan } from '../lib/ports.js';
import { formatTable } from '../ui/table.js';
import {
  PORT_KEYS,
  PORT_LABELS,
  activePortKeys,
  applyPorts,
  portHosts,
  resolveUserPath,
  validatePortNumber,
  type WizardAnswers,
} from './wizard.js';

export interface InitWizardOptions {
  ctx: CliRuntime;
  defaults: WizardAnswers;
  existing: DevdockConfig | null;
  configPath: string;
  /** Informational environment lines (Node / git); git absence never blocks. */
  environmentLines?: readonly string[];
  /** Legacy keys (gitea/runner, docs.roots/docs.watch) that the config loader ignores; shown as a notice. */
  legacyKeys?: readonly string[];
  /** Probe/reuse/resolve the control & gateway ports. */
  planPorts: (answers: WizardAnswers) => Promise<ResolvedPortPlan>;
}

function unwrap<T>(value: T | typeof CANCEL_SYMBOL): T {
  if (isCancel(value)) {
    throw new CancelledError('已取消初始化，未写入任何配置。');
  }
  return value;
}

/**
 * Interactive clack wizard (v0.4.0): data dir → control/gateway ports → start?
 * There is no Docker/Gitea/runner step and no local docs-directory question:
 * document sources are GitHub/Gitea repositories added after startup through
 * the Web console or `devdock docs add <url>`.
 */
export async function runInitWizard(options: InitWizardOptions): Promise<WizardAnswers> {
  const { defaults, existing, configPath } = options;

  let answers: WizardAnswers = {
    ...defaults,
    server: { ...defaults.server },
  };

  intro('devdock 初始化向导');
  note(
    [
      ...(options.environmentLines ?? [`Node.js ${process.version}`]),
      `配置文件：${configPath}`,
      '文档来源：仅支持 GitHub / Gitea 仓库；启动后用 `devdock docs add <url>` 或 Web「添加仓库」添加。',
      '回车接受默认值；Ctrl+C 可随时取消（取消不会写入任何文件）。',
    ].join('\n'),
    '环境检查',
  );
  if (options.legacyKeys !== undefined && options.legacyKeys.length > 0) {
    log.warn(
      `检测到旧版配置中的 ${options.legacyKeys.join('、')} 配置：v0.4.0 已移除 Gitea/runner 部署与本地 docs.roots/watch 文档来源；保存新配置时会自动移除这些键（其余配置与数据保留）。本地文档不再作为来源，请用仓库导入。`,
    );
  }
  if (existing !== null) {
    log.info(
      '检测到已有配置：默认沿用现有数据目录与端口；确认后会覆盖配置文件（数据库与已导入的仓库保留）。',
    );
  }

  /* ----------------------------- 数据目录 ----------------------------- */
  const dataDirInput = unwrap(
    await text({
      message: '数据目录（数据库、日志与已导入仓库检出目录存放位置）',
      initialValue: answers.dataDir,
      placeholder: '~/.devdock',
      validate: (value) => {
        const raw = value ?? '';
        if (raw.trim().length === 0) {
          return '数据目录不能为空';
        }
        try {
          const resolved = resolveUserPath(raw, answers.cwd, answers.homeDir);
          const stat = statSync(resolved);
          if (!stat.isDirectory()) {
            return `路径已存在但不是目录：${resolved}`;
          }
        } catch {
          // does not exist yet — created on demand
        }
        return undefined;
      },
    }),
  );
  answers.dataDir = resolveUserPath(dataDirInput, answers.cwd, answers.homeDir);

  /* ----------------------------- 端口 ----------------------------- */
  const plan = await options.planPorts(answers);
  for (const notice of plan.notices) {
    log.info(notice);
  }
  const activeKeys = activePortKeys();
  if (plan.conflicts.length > 0) {
    note(
      formatTable({
        head: ['服务', '当前端口', '建议端口', '原因'],
        rows: plan.conflicts.map((conflict) => [
          conflict.label,
          String(conflict.from),
          String(conflict.to),
          conflict.reason === 'in-use' ? '已被占用' : '与其他端口重复',
        ]),
        maxColumnWidth: 44,
      }),
      '检测到端口冲突',
    );
    const useSuggested = unwrap(
      await confirm({ message: '是否自动使用建议的空闲端口？', initialValue: true }),
    );
    if (useSuggested) {
      answers = applyPorts(answers, plan.ports);
      for (const conflict of plan.conflicts) {
        log.success(`${conflict.label} 端口：${conflict.from} → ${conflict.to}`);
      }
    } else {
      const hosts = portHosts(answers);
      const chosen = { ...plan.ports };
      for (const conflict of plan.conflicts) {
        for (;;) {
          const rawPort = unwrap(
            await text({
              message: `${conflict.label} 端口（原 ${conflict.from} 不可用，建议 ${conflict.to}）`,
              initialValue: String(conflict.to),
              validate: (value) => validatePortNumber(value ?? ''),
            }),
          );
          const value = Number.parseInt(rawPort.trim(), 10);
          const collides = PORT_KEYS.some(
            (key) => key !== conflict.key && activeKeys.includes(key) && chosen[key] === value,
          );
          if (collides) {
            log.error(`端口 ${value} 已被其他服务使用，请换一个。`);
            continue;
          }
          let free = false;
          try {
            free = await checkPortAvailableLocal(value, hosts[conflict.key]);
          } catch {
            free = false;
          }
          if (!free) {
            log.error(`端口 ${value} 仍被占用，请换一个。`);
            continue;
          }
          chosen[conflict.key] = value;
          break;
        }
      }
      answers = applyPorts(answers, chosen);
    }
  } else {
    const ports = plan.ports;
    log.success(
      `端口可用：${activeKeys.map((key) => `${PORT_LABELS[key]} ${ports[key]}`).join('，')}`,
    );
  }

  /* ----------------------------- 是否启动 ----------------------------- */
  answers.start = unwrap(
    await confirm({
      message: '现在启动服务？（写入配置 → 初始化数据库 → 构建 Web → 启动控制台 / 网关）',
      initialValue: defaults.start,
    }),
  );

  outro(answers.start ? '答案收集完成，开始应用配置并启动服务…' : '答案收集完成，开始写入配置…');
  return answers;
}
