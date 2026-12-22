import type { FastifyReply, FastifyRequest } from 'fastify';
import { searchQuerySchema } from '@devdock/shared';
import { parseInput } from '../../lib/validation.js';
import type { SearchService } from './search.service.js';

export interface SearchControllerOptions {
  service: SearchService;
}

export class SearchController {
  private readonly service: SearchService;

  constructor(options: SearchControllerOptions) {
    this.service = options.service;
  }

  search = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = parseInput(searchQuerySchema, request.query);
    reply.code(200).send(this.service.search(query));
  };
}
