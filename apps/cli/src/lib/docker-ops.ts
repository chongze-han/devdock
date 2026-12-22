import { createDockerService } from '@devdock/core/docker';
import type { DevdockConfig, DockerEnvironment, DockerStatus } from '@devdock/shared';
import type { CliRuntime } from './context.js';

/**
 * Structural subset of the core DockerService used by the CLI. Commands depend
 * on this interface so tests can inject fakes without touching Docker.
 */
export interface DockerLike {
  environment(): Promise<DockerEnvironment>;
  status(): Promise<DockerStatus>;
  up(): Promise<{ status: DockerStatus; notes: string[] }>;
  down(options?: { removeVolumes?: boolean }): Promise<void>;
  restart(services?: Array<'gitea' | 'runner'>): Promise<void>;
  logs(service: 'gitea' | 'runner', tail?: number): Promise<string>;
}

export type DockerFactory = (config: DevdockConfig, env: NodeJS.ProcessEnv) => DockerLike;

export function defaultDockerFactory(config: DevdockConfig, env: NodeJS.ProcessEnv): DockerLike {
  return createDockerService({ config, env });
}

export function createDockerFor(ctx: CliRuntime, config: DevdockConfig): DockerLike {
  return ctx.deps.dockerFactory !== undefined
    ? ctx.deps.dockerFactory(config, ctx.env)
    : defaultDockerFactory(config, ctx.env);
}
