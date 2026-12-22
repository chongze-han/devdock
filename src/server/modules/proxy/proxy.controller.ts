import type { FastifyReply, FastifyRequest } from 'fastify';
import { parseInput } from '../../lib/validation.js';
import type { ProxyService } from './proxy.service.js';
import {
  proxyRouteCreateSchema,
  proxyRouteIdParamsSchema,
  proxyRouteUpdateSchema,
} from './proxy.schema.js';

export interface ProxyControllerOptions {
  service: ProxyService;
}

export class ProxyController {
  private readonly service: ProxyService;

  constructor(options: ProxyControllerOptions) {
    this.service = options.service;
  }

  list = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.code(200).send(this.service.list());
  };

  get = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const { id } = parseInput(proxyRouteIdParamsSchema, request.params);
    reply.code(200).send(this.service.get(id));
  };

  create = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const input = parseInput(proxyRouteCreateSchema, request.body);
    const view = await this.service.create(input);
    reply.code(201).send(view);
  };

  update = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const { id } = parseInput(proxyRouteIdParamsSchema, request.params);
    const input = parseInput(proxyRouteUpdateSchema, request.body);
    reply.code(200).send(await this.service.update(id, input));
  };

  remove = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const { id } = parseInput(proxyRouteIdParamsSchema, request.params);
    reply.code(200).send(this.service.remove(id));
  };

  whitelist = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.code(200).send(this.service.whitelist());
  };
}
