import type {
  DockerDownRequest,
  DockerLogsQuery,
  DockerOperationResponse,
  DockerRestartRequest,
  DockerStatus,
} from '@devdock/shared';
import type { DockerLogsResponse } from './docker.schema.js';
import type { DockerRepository } from './docker.repository.js';

export interface DockerFeatureServiceOptions {
  repository: DockerRepository;
}

/**
 * Docker orchestration use cases. All heavy lifting (compose files, image
 * pulls, readiness polling, token handling) stays in the core DockerService;
 * this class only shapes the operation responses. Core DockerErrors propagate
 * untouched so the shared error boundary can map them (503 + Chinese hint).
 */
export class DockerService {
  private readonly repository: DockerRepository;

  constructor(options: DockerFeatureServiceOptions) {
    this.repository = options.repository;
  }

  status(): Promise<DockerStatus> {
    return this.repository.status();
  }

  async up(): Promise<DockerOperationResponse> {
    const result = await this.repository.up();
    const status = result.status ?? (await this.repository.status());
    const message = result.notes.length > 0 ? result.notes.join('；') : 'Docker 服务已启动';
    return { ok: true, action: 'up', message, status };
  }

  async down(input: DockerDownRequest): Promise<DockerOperationResponse> {
    await this.repository.down({ removeVolumes: input.removeVolumes });
    const status = await this.repository.status();
    return {
      ok: true,
      action: 'down',
      message: input.removeVolumes
        ? 'Docker 服务已停止并移除数据卷'
        : 'Docker 服务已停止（保留数据卷）',
      status,
    };
  }

  async restart(input: DockerRestartRequest): Promise<DockerOperationResponse> {
    await this.repository.restart(input.services);
    const status = await this.repository.status();
    const target =
      input.services !== undefined && input.services.length > 0
        ? input.services.join('、')
        : '全部服务';
    return {
      ok: true,
      action: 'restart',
      message: `Docker 服务已重启（${target}）`,
      status,
    };
  }

  async logs(query: DockerLogsQuery): Promise<DockerLogsResponse> {
    const logs = await this.repository.logs(query.service, query.tail);
    return { service: query.service, logs, tail: query.tail };
  }
}
