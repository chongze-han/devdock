import { z } from 'zod';
import {
  CONFIG_VERSION,
  DEFAULT_CORS_ORIGINS,
  DEFAULT_DOCKER_IMAGES,
  DEFAULT_IGNORED_DIRS,
  DEFAULT_PORTS,
  DEFAULT_RUNNER_LABELS,
} from './constants.js';

const rootNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const hostPattern =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const prefixPattern = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;

const portSchema = z.number().int().min(1).max(65535);

export const configTlsSchema = z
  .object({
    certFile: z.string().trim().min(1).max(4096),
    keyFile: z.string().trim().min(1).max(4096),
  })
  .strict();

export const configDocsRootSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(rootNamePattern, '文档根名称只能包含字母、数字、点、下划线和连字符'),
    path: z.string().trim().min(1).max(4096),
  })
  .strict();

export const configDocsSchema = z
  .object({
    roots: z.array(configDocsRootSchema).min(1).max(32),
    watch: z.boolean().default(true),
    ignore: z
      .array(z.string().trim().min(1).max(100))
      .max(100)
      .default([...DEFAULT_IGNORED_DIRS]),
    maxFileBytes: z
      .number()
      .int()
      .min(1024)
      .max(50 * 1024 * 1024)
      .default(2 * 1024 * 1024),
  })
  .strict()
  .superRefine((docs, ctx) => {
    const seen = new Set<string>();
    for (const [index, root] of docs.roots.entries()) {
      const key = root.name.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['roots', index, 'name'],
          message: `文档根名称重复: ${root.name}`,
        });
      }
      seen.add(key);
    }
  });

export const configServerSchema = z
  .object({
    host: z.string().trim().min(1).max(255).default('127.0.0.1'),
    port: portSchema.default(DEFAULT_PORTS.control),
    gatewayHost: z.string().trim().min(1).max(255).default('127.0.0.1'),
    gatewayPort: portSchema.default(DEFAULT_PORTS.gateway),
    corsOrigins: z
      .array(z.string().url())
      .max(50)
      .default([...DEFAULT_CORS_ORIGINS]),
    apiToken: z.string().min(16).max(256).optional(),
    tls: configTlsSchema.optional(),
    logLevel: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .strict()
  .superRefine((server, ctx) => {
    if (server.port === server.gatewayPort) {
      ctx.addIssue({
        code: 'custom',
        path: ['gatewayPort'],
        message: '控制 API 端口与网关端口不能相同',
      });
    }
    if (
      server.host !== '127.0.0.1' &&
      server.host !== 'localhost' &&
      server.host !== '::1' &&
      !server.apiToken
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['apiToken'],
        message: '绑定非本机地址时必须配置 server.apiToken',
      });
    }
  });

export const configGatewaySchema = z
  .object({
    upstreamTimeoutMs: z.number().int().min(100).max(600000).default(30000),
    maxBodyBytes: z
      .number()
      .int()
      .min(1024)
      .max(1024 * 1024 * 1024)
      .default(10 * 1024 * 1024),
  })
  .strict();

export const configSecuritySchema = z
  .object({
    allowedUpstreamHosts: z.array(z.string().trim().min(1).max(253)).max(100).default([]),
  })
  .strict();

export const configGiteaExposureSchema = z
  .object({
    mode: z.enum(['direct', 'path', 'subdomain']).default('path'),
    pathPrefix: z
      .string()
      .trim()
      .max(200)
      .regex(prefixPattern, 'Gitea 路径前缀格式非法')
      .transform((v) => (v.length > 1 ? v.replace(/\/+$/, '') : v))
      .default('/gitea'),
  })
  .strict();

export const configGiteaAdminSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(1)
      .max(39)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, '管理员用户名格式非法'),
    email: z.string().trim().email().max(254),
    password: z.string().min(8).max(128),
  })
  .strict();

const postgresIdentifierPattern = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/**
 * Gitea's backing database. SQLite is the zero-configuration default; Postgres
 * adds a private `postgres` service to the generated Compose project (no host
 * port is published). The password is stored in the 0600 config and compose
 * file and is never logged.
 */
export const configGiteaDatabaseSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('sqlite') }).strict(),
    z
      .object({
        type: z.literal('postgres'),
        image: z.string().trim().min(1).max(255).default('postgres:16-alpine'),
        database: z
          .string()
          .trim()
          .max(63)
          .regex(postgresIdentifierPattern, 'Postgres 数据库名格式非法')
          .default('gitea'),
        username: z
          .string()
          .trim()
          .max(63)
          .regex(postgresIdentifierPattern, 'Postgres 用户名格式非法')
          .default('gitea'),
        password: z.string().min(8).max(128),
      })
      .strict(),
  ])
  .default({ type: 'sqlite' });

export type GiteaDatabaseConfig = z.infer<typeof configGiteaDatabaseSchema>;

export const configGiteaSchema = z
  .object({
    deploy: z.boolean().default(false),
    image: z.string().trim().min(1).max(255).default(DEFAULT_DOCKER_IMAGES.gitea),
    webPort: portSchema.default(DEFAULT_PORTS.giteaWeb),
    sshPort: portSchema.default(DEFAULT_PORTS.giteaSsh),
    bindHost: z.string().trim().min(1).max(255).default('127.0.0.1'),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .max(253)
      .default('localhost')
      .refine((v) => hostPattern.test(v), 'domain 必须是合法主机名'),
    admin: configGiteaAdminSchema.optional(),
    exposure: configGiteaExposureSchema.default({ mode: 'path', pathPrefix: '/gitea' }),
    database: configGiteaDatabaseSchema,
  })
  .strict()
  .superRefine((gitea, ctx) => {
    if (gitea.deploy && !gitea.admin) {
      ctx.addIssue({
        code: 'custom',
        path: ['admin'],
        message: '启用 Gitea 部署时必须配置管理员账号',
      });
    }
  });

export const configRunnerSchema = z
  .object({
    deploy: z.boolean().default(false),
    image: z.string().trim().min(1).max(255).default(DEFAULT_DOCKER_IMAGES.runner),
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'runner 名称格式非法')
      .default('devdock-runner'),
    labels: z
      .array(z.string().trim().min(1).max(200))
      .max(30)
      .default([...DEFAULT_RUNNER_LABELS]),
    dockerJobs: z.boolean().default(true),
    registrationToken: z.string().trim().min(8).max(500).optional(),
    autoGenerateToken: z.boolean().default(true),
  })
  .strict();

export const devdockConfigSchema = z
  .object({
    version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
    dataDir: z.string().trim().min(1).max(4096),
    docs: configDocsSchema,
    server: configServerSchema.default({
      host: '127.0.0.1',
      port: DEFAULT_PORTS.control,
      gatewayHost: '127.0.0.1',
      gatewayPort: DEFAULT_PORTS.gateway,
      corsOrigins: [...DEFAULT_CORS_ORIGINS],
      logLevel: 'info',
    }),
    gateway: configGatewaySchema.default({
      upstreamTimeoutMs: 30000,
      maxBodyBytes: 10 * 1024 * 1024,
    }),
    security: configSecuritySchema.default({ allowedUpstreamHosts: [] }),
    gitea: configGiteaSchema.default({
      deploy: false,
      image: DEFAULT_DOCKER_IMAGES.gitea,
      webPort: DEFAULT_PORTS.giteaWeb,
      sshPort: DEFAULT_PORTS.giteaSsh,
      bindHost: '127.0.0.1',
      domain: 'localhost',
      exposure: { mode: 'path', pathPrefix: '/gitea' },
      database: { type: 'sqlite' },
    }),
    runner: configRunnerSchema.default({
      deploy: false,
      image: DEFAULT_DOCKER_IMAGES.runner,
      name: 'devdock-runner',
      labels: [...DEFAULT_RUNNER_LABELS],
      dockerJobs: true,
      autoGenerateToken: true,
    }),
  })
  .strict()
  .superRefine((config, ctx) => {
    if (config.runner.deploy && !config.gitea.deploy) {
      ctx.addIssue({
        code: 'custom',
        path: ['runner', 'deploy'],
        message: '启用 runner 前必须启用 Gitea 部署',
      });
    }
    if (
      config.runner.deploy &&
      !config.runner.autoGenerateToken &&
      !config.runner.registrationToken
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['runner', 'registrationToken'],
        message: '关闭自动生成 token 时必须提供 runner.registrationToken',
      });
    }
    if (config.gitea.deploy) {
      const ports: Array<[string, number, string]> = [
        ['server.port', config.server.port, 'server.port'],
        ['server.gatewayPort', config.server.gatewayPort, 'server.gatewayPort'],
        ['gitea.webPort', config.gitea.webPort, 'gitea.webPort'],
        ['gitea.sshPort', config.gitea.sshPort, 'gitea.sshPort'],
      ];
      const seen = new Map<number, string>();
      for (const [, port, field] of ports) {
        const previous = seen.get(port);
        if (previous) {
          ctx.addIssue({
            code: 'custom',
            path: field.split('.'),
            message: `端口 ${port} 与 ${previous} 冲突`,
          });
        }
        seen.set(port, field);
      }
    }
  });

export type DevdockConfig = z.output<typeof devdockConfigSchema>;
export type DevdockConfigInput = z.input<typeof devdockConfigSchema>;
export type DocsRootConfig = z.infer<typeof configDocsRootSchema>;
export type GiteaConfig = z.infer<typeof configGiteaSchema>;
export type RunnerConfig = z.infer<typeof configRunnerSchema>;
