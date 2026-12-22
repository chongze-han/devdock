import { z } from 'zod';
import { DOCKER_SERVICES, LIMITS } from './constants.js';

export const dockerServiceSchema = z.enum(DOCKER_SERVICES);
export type DockerService = z.infer<typeof dockerServiceSchema>;

export const dockerEnvironmentSchema = z.object({
  dockerInstalled: z.boolean(),
  daemonRunning: z.boolean(),
  composeAvailable: z.boolean(),
  permissionDenied: z.boolean(),
  dockerVersion: z.string().nullable(),
  composeVersion: z.string().nullable(),
  message: z.string().nullable(),
});

export type DockerEnvironment = z.infer<typeof dockerEnvironmentSchema>;

export const containerStateSchema = z.enum([
  'running',
  'exited',
  'paused',
  'restarting',
  'created',
  'removing',
  'dead',
  'missing',
  'unknown',
]);
export type ContainerState = z.infer<typeof containerStateSchema>;

export const containerHealthSchema = z.enum([
  'healthy',
  'unhealthy',
  'starting',
  'none',
  'unknown',
]);
export type ContainerHealth = z.infer<typeof containerHealthSchema>;

export const containerStatusSchema = z.object({
  service: dockerServiceSchema,
  state: containerStateSchema,
  health: containerHealthSchema,
  statusText: z.string(),
  image: z.string().nullable(),
  containerId: z.string().nullable(),
  startedAt: z.string().nullable(),
  exitCode: z.number().int().nullable(),
});

export type ContainerStatus = z.infer<typeof containerStatusSchema>;

export const giteaExposureModeSchema = z.enum(['direct', 'path', 'subdomain']);

export const dockerEndpointsSchema = z.object({
  controlUrl: z.string(),
  gatewayUrl: z.string(),
  giteaUrl: z.string().nullable(),
  giteaSsh: z.object({ host: z.string(), port: z.number().int() }).nullable(),
  proxyMode: giteaExposureModeSchema,
});

export const dockerStatusSchema = z.object({
  environment: dockerEnvironmentSchema,
  projectName: z.string(),
  gitea: containerStatusSchema,
  runner: containerStatusSchema,
  endpoints: dockerEndpointsSchema,
  dockerJobs: z.boolean(),
});

export type DockerStatus = z.infer<typeof dockerStatusSchema>;

export const dockerLogsQuerySchema = z
  .object({
    service: dockerServiceSchema,
    tail: z.coerce.number().int().min(1).max(LIMITS.logTailMax).default(LIMITS.logTailDefault),
  })
  .strict();

export type DockerLogsQuery = z.infer<typeof dockerLogsQuerySchema>;

export const dockerLogsResponseSchema = z.object({
  service: dockerServiceSchema,
  logs: z.string(),
  tail: z.number().int(),
});

export type DockerLogsResponse = z.infer<typeof dockerLogsResponseSchema>;

export const dockerUpRequestSchema = z.object({}).strict();
export const dockerRestartRequestSchema = z
  .object({
    services: z.array(dockerServiceSchema).min(1).max(2).optional(),
  })
  .strict();
export const dockerDownRequestSchema = z
  .object({
    removeVolumes: z.boolean().default(false),
  })
  .strict();

export type DockerDownRequest = z.infer<typeof dockerDownRequestSchema>;
export type DockerRestartRequest = z.infer<typeof dockerRestartRequestSchema>;

export const dockerOperationResponseSchema = z.object({
  ok: z.literal(true),
  action: z.enum(['up', 'down', 'restart']),
  message: z.string(),
  status: dockerStatusSchema,
});

export type DockerOperationResponse = z.infer<typeof dockerOperationResponseSchema>;
