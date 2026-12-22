import { z } from 'zod';
import { APP_NAME, APP_VERSION } from '@shared/index.js';
import { defineTool, type McpToolDefinition } from '../transport.js';

const emptyArgsSchema = z.object({}).strict();

/**
 * System-module MCP tools (1): `get_status` combines health identity, uptime,
 * docs statistics and a proxy summary from the shared services.
 */
export const SYSTEM_TOOLS: McpToolDefinition[] = [
  defineTool(
    'get_status',
    '获取 sciwork 运行状态：status/name/version/uptime/timestamp、文档索引统计（docs）以及代理路由摘要（proxy.gateway + routeCount）。',
    emptyArgsSchema,
    async (_input, context) => {
      const now = Date.now();
      const [docs, proxy] = await Promise.all([
        context.services.docs.stats(),
        Promise.resolve(context.services.proxy.list()),
      ]);
      return {
        status: 'ok' as const,
        name: APP_NAME,
        version: APP_VERSION,
        uptimeSeconds: Math.max(0, Math.floor((now - context.startedAt) / 1000)),
        timestamp: now,
        docs,
        proxy: {
          gateway: proxy.gateway,
          routeCount: proxy.items.length,
        },
      };
    },
  ),
];
