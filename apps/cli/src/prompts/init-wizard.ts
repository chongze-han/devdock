import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { confirm, intro, isCancel, log, note, outro, password, select, text } from '@clack/prompts';
import type { CANCEL_SYMBOL } from '@clack/prompts';
import type { DevdockConfig, DockerEnvironment } from '@devdock/shared';
import type { CliRuntime } from '../lib/context.js';
import { CancelledError, CliError } from '../lib/errors.js';
import { checkPortAvailableLocal, resolvePortPlan, type ResolvedPortPlan } from '../lib/ports.js';
import { formatTable } from '../ui/table.js';
import { dockerEnvironmentIssueLines, dockerEnvironmentReady } from '../ui/views.js';
import {
  DOCKER_JOBS_WARNING,
  PORT_KEYS,
  PORT_LABELS,
  activePortKeys,
  applyPorts,
  defaultDocsRoot,
  generatePassword,
  labelsForDockerJobs,
  normalizePathPrefix,
  portHosts,
  resolveUserPath,
  slugifyRootName,
  validateAdminEmail,
  validateAdminPassword,
  validateAdminUsername,
  validateDomain,
  validatePathPrefix,
  validatePortNumber,
  validateRegistrationToken,
  validateRootName,
  validateRunnerName,
  type DocsRootAnswer,
  type GiteaExposureMode,
  type PasswordMode,
  type RandomSource,
  type TokenMode,
  type WizardAnswers,
} from './wizard.js';

export interface InitWizardOptions {
  ctx: CliRuntime;
  defaults: WizardAnswers;
  existing: DevdockConfig | null;
  dockerEnv: DockerEnvironment;
  configPath: string;
  /** Probe/reuse/resolve ports; defaults to resolvePortPlan() against the real machine. */
  planPorts?: (answers: WizardAnswers) => Promise<ResolvedPortPlan>;
  randomSource?: RandomSource;
}

function unwrap<T>(value: T | typeof CANCEL_SYMBOL): T {
  if (isCancel(value)) {
    throw new CancelledError('已取消初始化，未写入任何配置。');
  }
  return value;
}

/**
 * Interactive @clack/prompts wizard. All decisions are stored in plain
 * WizardAnswers; config generation stays in the pure `wizard.ts` functions.
 */
export async function runInitWizard(options: InitWizardOptions): Promise<WizardAnswers> {
  const { ctx, defaults, existing, dockerEnv, configPath } = options;
  const dockerReady = dockerEnvironmentReady(dockerEnv);
  const randomSource = options.randomSource ?? ctx.deps.randomSource;

  let answers: WizardAnswers = {
    ...defaults,
    docsRoots: defaults.docsRoots.map((root) => ({ ...root })),
    server: { ...defaults.server },
    gitea: { ...defaults.gitea, admin: { ...defaults.gitea.admin } },
    runner: { ...defaults.runner, labels: [...defaults.runner.labels] },
  };

  intro('devdock 初始化向导');
  if (dockerReady) {
    note(
      [
        `Node.js ${process.version}`,
        `Docker ${dockerEnv.dockerVersion ?? '可用'}`,
        `Docker Compose ${dockerEnv.composeVersion ?? '可用'}`,
        `配置文件：${configPath}`,
        '回车接受默认值；Ctrl+C 可随时取消（取消不会写入任何文件）。',
      ].join('\n'),
      '环境检查通过',
    );
  } else {
    note(
      [
        ...dockerEnvironmentIssueLines(dockerEnv),
        '可以跳过 Docker 部署，仅启动文档服务（控制台 / 网关 / 文档索引）。',
        '之后修复 Docker 并重新运行 `devdock init` 即可启用 Gitea / runner。',
        `配置文件：${configPath}`,
      ].join('\n'),
      'Docker 环境不可用',
    );
    const skip = unwrap(
      await confirm({
        message: '是否跳过 Docker 部署，仅启动文档服务？',
        initialValue: true,
      }),
    );
    if (!skip) {
      throw new CliError('Docker 环境不可用，已取消初始化（未写入任何文件）。', {
        hint: `${dockerEnvironmentIssueLines(dockerEnv).join('\n')}\n修复 Docker 后重新运行 \`devdock init\`；或再次运行并选择“仅文档模式”。`,
      });
    }
    answers.skipDocker = true;
    answers.gitea.deploy = false;
    answers.runner.deploy = false;
  }

  if (existing !== null) {
    log.info(
      '检测到已有配置：默认沿用现有数据目录、端口、管理员密码与部署选项；确认后会覆盖配置文件（数据目录与数据库保留）。',
    );
  }

  /* ----------------------------- 数据目录 ----------------------------- */
  const dataDirInput = unwrap(
    await text({
      message: '数据目录（配置中的数据库、日志、compose 文件存放位置）',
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
          // does not exist yet — will be created on demand
        }
        return undefined;
      },
    }),
  );
  answers.dataDir = resolveUserPath(dataDirInput, answers.cwd, answers.homeDir);

  /* ----------------------------- 文档目录 ----------------------------- */
  const selectedRoots: DocsRootAnswer[] = [];
  const initialRoot = defaults.docsRoots[0] ?? defaultDocsRoot(answers.cwd);
  let addingRoots = true;
  while (addingRoots) {
    const index = selectedRoots.length;
    const fallbackPath = index === 0 ? initialRoot.path : join(answers.cwd, 'docs');
    let docsPath = '';
    for (;;) {
      const rawPath = unwrap(
        await text({
          message: index === 0 ? '文档目录（Markdown 文档根目录）' : `第 ${index + 1} 个文档目录`,
          initialValue: fallbackPath,
          validate: (value) => ((value ?? '').trim().length === 0 ? '文档目录不能为空' : undefined),
        }),
      );
      const resolved = resolveUserPath(rawPath, answers.cwd, answers.homeDir);
      let exists = false;
      let isDirectory = false;
      try {
        const stat = statSync(resolved);
        exists = true;
        isDirectory = stat.isDirectory();
      } catch {
        exists = false;
      }
      if (exists && !isDirectory) {
        log.error(`不是目录：${resolved}，请重新输入。`);
        continue;
      }
      if (!exists) {
        const shouldCreate = unwrap(
          await confirm({
            message: `目录不存在：${resolved}\n是否创建？`,
            initialValue: true,
          }),
        );
        if (!shouldCreate) {
          log.warn('请重新输入一个已存在的目录。');
          continue;
        }
        try {
          const { mkdirSync } = await import('node:fs');
          mkdirSync(resolved, { recursive: true });
        } catch (error) {
          log.error(`创建目录失败：${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
      }
      docsPath = resolved;
      break;
    }
    const defaultName =
      index === 0 && initialRoot.path === docsPath
        ? initialRoot.name
        : slugifyRootName(basename(docsPath));
    let rootName = '';
    for (;;) {
      const rawName = unwrap(
        await text({
          message: '文档根名称（用于文档 ID 前缀，例如 sample/notes/foo.md）',
          initialValue: defaultName,
          validate: (value) => validateRootName(value ?? ''),
        }),
      );
      const nameError = validateRootName(rawName);
      if (nameError !== undefined) {
        log.error(nameError);
        continue;
      }
      if (selectedRoots.some((root) => root.name.toLowerCase() === rawName.trim().toLowerCase())) {
        log.error(`文档根名称重复：${rawName.trim()}`);
        continue;
      }
      rootName = rawName.trim();
      break;
    }
    selectedRoots.push({ name: rootName, path: docsPath });
    addingRoots = unwrap(
      await confirm({
        message: '是否再添加一个文档目录？',
        initialValue: false,
      }),
    );
  }
  answers.docsRoots = selectedRoots;

  /* ----------------------------- Docker 部署选项 ----------------------------- */
  if (answers.skipDocker) {
    answers.gitea.deploy = false;
    answers.runner.deploy = false;
  } else {
    answers.gitea.deploy = unwrap(
      await confirm({
        message: '是否部署 Gitea（代码托管 / CI，Docker 容器）？',
        initialValue: defaults.gitea.deploy,
      }),
    );
    if (answers.gitea.deploy) {
      answers.runner.deploy = unwrap(
        await confirm({
          message: '是否部署 Gitea Actions runner？',
          initialValue: defaults.runner.deploy,
        }),
      );
      if (answers.runner.deploy) {
        const dockerJobs = unwrap(
          await confirm({
            message: `是否允许 runner 执行 Docker 作业（挂载 /var/run/docker.sock）？\n${DOCKER_JOBS_WARNING}`,
            initialValue: defaults.runner.dockerJobs,
          }),
        );
        answers.runner.dockerJobs = dockerJobs;
        answers.runner.labels = labelsForDockerJobs(dockerJobs, answers.runner.labels);
        const runnerName = unwrap(
          await text({
            message: 'runner 名称',
            initialValue: defaults.runner.name,
            validate: (value) => validateRunnerName(value ?? ''),
          }),
        );
        answers.runner.name = runnerName.trim();
      } else {
        answers.runner.deploy = false;
      }

      /* ----------------------------- 管理员 ----------------------------- */
      const username = unwrap(
        await text({
          message: 'Gitea 管理员用户名',
          initialValue: defaults.gitea.admin.username,
          validate: (value) => validateAdminUsername(value ?? ''),
        }),
      );
      const email = unwrap(
        await text({
          message: 'Gitea 管理员邮箱',
          initialValue: defaults.gitea.admin.email,
          validate: (value) => validateAdminEmail(value ?? ''),
        }),
      );
      const existingAdmin = existing?.gitea.admin;
      const passwordOptions: Array<{ value: PasswordMode; label: string; hint?: string }> = [
        ...(existingAdmin !== undefined
          ? [
              {
                value: 'existing' as const,
                label: '保持现有密码（推荐）',
                hint: '沿用配置文件中的管理员密码，不重新显示',
              },
            ]
          : []),
        {
          value: 'random' as const,
          label: '随机生成强密码（推荐）',
          hint: '24 位含大小写、数字、符号；只在初始化成功摘要中显示一次，并写入 0600 配置',
        },
        { value: 'manual' as const, label: '手动输入密码', hint: '输入隐藏；至少 8 个字符' },
      ];
      const passwordMode = unwrap(
        await select<PasswordMode>({
          message: 'Gitea 管理员密码方式',
          options: passwordOptions,
          initialValue: existingAdmin !== undefined ? 'existing' : 'random',
        }),
      );
      let adminPassword: string;
      if (passwordMode === 'existing') {
        adminPassword = existingAdmin?.password ?? defaults.gitea.admin.password;
      } else if (passwordMode === 'random') {
        adminPassword = generatePassword(24, randomSource);
      } else {
        const first = unwrap(
          await password({
            message: '输入管理员密码（至少 8 个字符，输入隐藏，不会写入日志）',
            validate: (value) => validateAdminPassword(value ?? ''),
          }),
        );
        unwrap(
          await password({
            message: '再次输入管理员密码',
            validate: (value) =>
              (value ?? '') === first ? undefined : '两次输入的密码不一致，请重新输入',
          }),
        );
        adminPassword = first;
      }
      answers.gitea.admin = {
        username: username.trim(),
        email: email.trim(),
        password: adminPassword,
        passwordMode,
      };

      /* ----------------------------- Runner token ----------------------------- */
      if (answers.runner.deploy) {
        const tokenMode = unwrap(
          await select<TokenMode>({
            message: 'runner registration token 获取方式',
            options: [
              {
                value: 'auto',
                label: '自动生成（推荐）',
                hint: '初始化时由 devdock 通过 Gitea 管理员 API 自动获取并写入 compose（不落盘到配置）',
              },
              {
                value: 'paste',
                label: '粘贴已有 token',
                hint: '已有 Gitea registration token 时使用；保存在 0600 配置中，不显示、不写日志',
              },
            ],
            initialValue: defaults.runner.tokenMode,
          }),
        );
        answers.runner.tokenMode = tokenMode;
        if (tokenMode === 'paste') {
          const token = unwrap(
            await password({
              message: '粘贴 runner registration token（输入隐藏，不会显示或写入日志）',
              validate: (value) => validateRegistrationToken(value ?? ''),
            }),
          );
          answers.runner.registrationToken = token.trim();
        } else {
          delete answers.runner.registrationToken;
        }
      }

      /* ----------------------------- Gitea 访问方式 ----------------------------- */
      const exposureMode = unwrap(
        await select<GiteaExposureMode>({
          message: 'Gitea 访问方式（经网关代理，自动创建/更新 gitea 路由）',
          options: [
            {
              value: 'path',
              label: '路径代理 /gitea（推荐）',
              hint: '通过 http://localhost:8080/gitea/ 访问；自动创建 stripPrefix 路由，无需改 hosts',
            },
            {
              value: 'subdomain',
              label: '子域 gitea.<domain>',
              hint: '通过 http://gitea.localhost:8080/ 访问；需要 hosts 或通配域名解析',
            },
            {
              value: 'direct',
              label: '直连 Gitea 端口（不创建代理路由）',
              hint: '直接访问 http://localhost:3000/；不做网关代理',
            },
          ],
          initialValue: defaults.gitea.exposureMode,
        }),
      );
      answers.gitea.exposureMode = exposureMode;
      if (exposureMode === 'path') {
        const prefix = unwrap(
          await text({
            message: 'Gitea 路径前缀（以 / 开头，例如 /gitea）',
            initialValue: defaults.gitea.pathPrefix === '/' ? '/gitea' : defaults.gitea.pathPrefix,
            validate: (value) => validatePathPrefix(value ?? ''),
          }),
        );
        answers.gitea.pathPrefix = normalizePathPrefix(prefix);
      } else if (exposureMode === 'subdomain') {
        const domain = unwrap(
          await text({
            message: '基础域名（子域路由将为 gitea.<域名>）',
            initialValue: defaults.gitea.domain,
            validate: (value) => validateDomain(value ?? ''),
          }),
        );
        answers.gitea.domain = domain.trim().toLowerCase();
      }
    } else {
      answers.runner.deploy = false;
    }
  }

  /* ----------------------------- 端口 ----------------------------- */
  const planPorts =
    options.planPorts ??
    ((current: WizardAnswers): Promise<ResolvedPortPlan> =>
      resolvePortPlan({
        answers: current,
        existing,
        fetch: ctx.fetch,
      }));
  const plan = await planPorts(answers);
  for (const notice of plan.notices) {
    log.info(notice);
  }
  const activeKeys = activePortKeys(answers);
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
      await confirm({
        message: '是否自动使用建议的空闲端口？',
        initialValue: true,
      }),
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
  const startsDocker = answers.gitea.deploy && !answers.skipDocker;
  const startMessage = startsDocker
    ? '现在启动服务？（写入配置 → 启动 Docker 容器 → 创建代理路由 → 启动控制台/网关 → 连通性验证）'
    : '现在启动文档服务？（写入配置 → 初始化数据库 → 启动控制台/网关）';
  answers.start = unwrap(
    await confirm({
      message: startMessage,
      initialValue: defaults.start,
    }),
  );

  outro(answers.start ? '答案收集完成，开始应用配置并启动服务…' : '答案收集完成，开始写入配置…');
  return answers;
}
