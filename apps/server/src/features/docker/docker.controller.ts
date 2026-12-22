import type { FastifyReply, FastifyRequest } from 'fastify';
import { parseInput } from '../../lib/validation.js';
import type { DockerService } from './docker.service.js';
import {
  dockerDownRequestSchema,
  dockerLogsQuerySchema,
  dockerRestartRequestSchema,
  dockerUpRequestSchema,
} from './docker.schema.js';

export interface DockerControllerOptions {
  service: DockerService;
}

export class DockerController {
  private readonly service: DockerService;

  constructor(options: DockerControllerOptions) {
    this.service = options.service;
  }

  status = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.code(200).send(await this.service.status());
  };

  up = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // Body is optional `{}`; absent body is treated as an empty object.
    parseInput(dockerUpRequestSchema, request.body ?? {});
    reply.code(200).send(await this.service.up());
  };

  down = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const input = parseInput(dockerDownRequestSchema, request.body ?? {});
    reply.code(200).send(await this.service.down(input));
  };

  restart = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const input = parseInput(dockerRestartRequestSchema, request.body ?? {});
    reply.code(200).send(await this.service.restart(input));
  };

  logs = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = parseInput(dockerLogsQuerySchema, request.query);
    reply.code(200).send(await this.service.logs(query));
  };
}
