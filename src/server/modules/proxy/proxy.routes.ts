import type { FastifyInstance } from 'fastify';
import { routeSchema } from '../../lib/openapi.js';
import { ProxyController } from './proxy.controller.js';
import type { ProxyService } from './proxy.service.js';
import {
  proxyCreateBodyJsonSchema,
  proxyRouteIdParamsJsonSchema,
  proxyUpdateBodyJsonSchema,
} from './proxy.schema.js';

export interface ProxyRoutesOptions {
  service: ProxyService;
}

export function registerProxyRoutes(app: FastifyInstance, options: ProxyRoutesOptions): void {
  const controller = new ProxyController({ service: options.service });
  const tags = ['proxy'];

  app.get(
    '/proxy/routes',
    {
      schema: routeSchema({
        tags,
        summary: '列出代理路由与网关地址',
        description: '包含每条路由各 upstream 的运行时健康状态（unknown/healthy/unhealthy）。',
      }),
    },
    controller.list,
  );

  app.post(
    '/proxy/routes',
    {
      schema: routeSchema({
        tags,
        summary: '创建代理路由（立即热生效）',
        description:
          '创建前对全部 upstream 做 SSRF 策略校验（失败 403 UPSTREAM_NOT_ALLOWED）；重名 409；写入后立即 registry.refresh()。',
        body: proxyCreateBodyJsonSchema,
      }),
    },
    controller.create,
  );

  app.get(
    '/proxy/routes/:id',
    {
      schema: routeSchema({
        tags,
        summary: '获取单条代理路由（含健康状态）',
        params: proxyRouteIdParamsJsonSchema,
      }),
    },
    controller.get,
  );

  app.put(
    '/proxy/routes/:id',
    {
      schema: routeSchema({
        tags,
        summary: '更新代理路由（立即热生效）',
        description: '同样校验 upstream SSRF 策略；不存在 404；重名 409。',
        params: proxyRouteIdParamsJsonSchema,
        body: proxyUpdateBodyJsonSchema,
      }),
    },
    controller.update,
  );

  app.delete(
    '/proxy/routes/:id',
    {
      schema: routeSchema({
        tags,
        summary: '删除代理路由（立即热生效）',
        params: proxyRouteIdParamsJsonSchema,
      }),
    },
    controller.remove,
  );

  app.get(
    '/proxy/whitelist',
    {
      schema: routeSchema({
        tags,
        summary: '查看 SSRF 上游白名单与默认允许范围',
      }),
    },
    controller.whitelist,
  );
}
