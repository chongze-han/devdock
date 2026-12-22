import type { FastifyInstance } from 'fastify';
import { routeSchema } from '../../lib/openapi.js';
import { DockerController } from './docker.controller.js';
import type { DockerService } from './docker.service.js';
import {
  dockerDownBodyJsonSchema,
  dockerLogsQueryJsonSchema,
  dockerRestartBodyJsonSchema,
  dockerUpBodyJsonSchema,
} from './docker.schema.js';

export interface DockerRoutesOptions {
  service: DockerService;
}

export function registerDockerRoutes(app: FastifyInstance, options: DockerRoutesOptions): void {
  const controller = new DockerController({ service: options.service });
  const tags = ['docker'];

  app.get(
    '/docker/status',
    {
      schema: routeSchema({
        tags,
        summary: 'Docker 环境与服务状态',
        description: 'Docker 不可用时仍返回 200：environment 标记可用性，容器状态为 missing。',
      }),
    },
    controller.status,
  );

  app.post(
    '/docker/up',
    {
      schema: routeSchema({
        tags,
        summary: '启动 Gitea / runner（幂等）',
        description: 'body 可选 `{}`；实际调用 DockerService.up()，可能耗时。',
        body: dockerUpBodyJsonSchema,
      }),
    },
    controller.up,
  );

  app.post(
    '/docker/down',
    {
      schema: routeSchema({
        tags,
        summary: '停止并移除 devdock 容器',
        description: 'body 可选 `{ removeVolumes?: boolean }`，默认保留数据卷。',
        body: dockerDownBodyJsonSchema,
      }),
    },
    controller.down,
  );

  app.post(
    '/docker/restart',
    {
      schema: routeSchema({
        tags,
        summary: '重启 Gitea / runner',
        description: 'body 可选 `{ services?: ("gitea"|"runner")[] }`，缺省重启全部。',
        body: dockerRestartBodyJsonSchema,
      }),
    },
    controller.restart,
  );

  app.get(
    '/docker/logs',
    {
      schema: routeSchema({
        tags,
        summary: '读取容器日志',
        querystring: dockerLogsQueryJsonSchema,
      }),
    },
    controller.logs,
  );
}
