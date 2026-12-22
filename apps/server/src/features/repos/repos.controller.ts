import type { FastifyReply, FastifyRequest } from 'fastify';
import { reindexRequestSchema } from '@devdock/shared';
import { parseInput } from '../../lib/validation.js';
import type { ReposService } from './repos.service.js';
import {
  docRepoAddRequestSchema,
  docRepoDiscoverRequestSchema,
  docRepoNameParamsSchema,
} from './repos.schema.js';

export interface ReposControllerOptions {
  service: ReposService;
}

export class ReposController {
  private readonly service: ReposService;

  constructor(options: ReposControllerOptions) {
    this.service = options.service;
  }

  list = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.code(200).send(await this.service.list());
  };

  discover = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const input = parseInput(docRepoDiscoverRequestSchema, request.body);
    reply.code(200).send(await this.service.discover(input));
  };

  add = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const input = parseInput(docRepoAddRequestSchema, request.body);
    reply.code(201).send(await this.service.add(input));
  };

  get = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const { name } = parseInput(docRepoNameParamsSchema, request.params);
    reply.code(200).send(await this.service.get(name));
  };

  sync = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const { name } = parseInput(docRepoNameParamsSchema, request.params);
    // Body is optional `{}`; an absent body is treated as an empty object.
    parseInput(reindexRequestSchema, request.body ?? {});
    reply.code(200).send(await this.service.sync(name));
  };

  remove = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const { name } = parseInput(docRepoNameParamsSchema, request.params);
    reply.code(200).send(await this.service.remove(name));
  };
}
