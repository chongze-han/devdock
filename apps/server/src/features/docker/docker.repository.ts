import type { DockerService as DockerServiceName, DockerStatus } from '@devdock/shared';
import type { DockerServiceLike } from '../../types/app.js';

/**
 * Port over the core DockerService (dockerode + docker compose CLI wrapper).
 * The HTTP tests inject a fake implementation; no real Docker daemon is needed.
 */
export class DockerRepository {
  private readonly docker: DockerServiceLike;

  constructor(docker: DockerServiceLike) {
    this.docker = docker;
  }

  status(): Promise<DockerStatus> {
    return this.docker.status();
  }

  up(): Promise<{ status: DockerStatus; notes: string[] }> {
    return this.docker.up();
  }

  down(options: { removeVolumes?: boolean }): Promise<void> {
    return this.docker.down(options);
  }

  restart(services?: DockerServiceName[]): Promise<void> {
    return this.docker.restart(services);
  }

  logs(service: DockerServiceName, tail?: number): Promise<string> {
    return this.docker.logs(service, tail);
  }
}
