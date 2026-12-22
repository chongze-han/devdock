import { z } from 'zod';
import {
  CONFIG_VERSION,
  DEFAULT_CORS_ORIGINS,
  DEFAULT_IGNORED_DIRS,
  DEFAULT_PORTS,
} from './constants.js';

const portSchema = z.number().int().min(1).max(65535);

export const configTlsSchema = z
  .object({
    certFile: z.string().trim().min(1).max(4096),
    keyFile: z.string().trim().min(1).max(4096),
  })
  .strict();

export const configDocsSchema = z
  .object({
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
  .strict();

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

export const devdockConfigSchema = z
  .object({
    version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
    dataDir: z.string().trim().min(1).max(4096),
    docs: configDocsSchema.default({
      ignore: [...DEFAULT_IGNORED_DIRS],
      maxFileBytes: 2 * 1024 * 1024,
    }),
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
  })
  .strict();

export type DevdockConfig = z.output<typeof devdockConfigSchema>;
export type DevdockConfigInput = z.input<typeof devdockConfigSchema>;
