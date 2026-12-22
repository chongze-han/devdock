import { createReadStream } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { BadRequestError } from '@devdock/core/errors';
import {
  ASSET_MIME_TYPES,
  decodeDocId,
  docListQuerySchema,
  reindexRequestSchema,
} from '@devdock/shared';
import { extractRawTail } from '../../lib/raw-url.js';
import { parseInput } from '../../lib/validation.js';
import {
  WORKBENCH_PATH_HEADER,
  resolveWorkbenchBase,
  rewriteDocHtmlForBase,
} from '../../lib/workbench.js';
import type { DocsService } from './docs.service.js';

const DOCS_PREFIX = '/api/v1/docs/';
const ASSETS_PREFIX = '/api/v1/assets/';
const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

function decodeWildcard(rawTail: string, code: string): string {
  try {
    return decodeDocId(rawTail);
  } catch {
    throw new BadRequestError('路径编码非法', { code });
  }
}

function normalizeExtension(ext: string): string {
  const lower = ext.toLowerCase();
  return lower.startsWith('.') ? lower : `.${lower}`;
}

export interface DocsControllerOptions {
  service: DocsService;
  /** Configured `server.workbenchPath`; only this exact header value prefixes in-doc links. */
  workbenchPath: string;
}

export class DocsController {
  private readonly service: DocsService;
  private readonly workbenchPath: string;

  constructor(options: DocsControllerOptions) {
    this.service = options.service;
    this.workbenchPath = options.workbenchPath;
  }

  list = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = parseInput(docListQuerySchema, request.query);
    reply.code(200).send(this.service.list(query));
  };

  stats = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.code(200).send(await this.service.stats());
  };

  reindex = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // The contract body is `{}`; an absent/empty body is accepted as `{}` too.
    parseInput(reindexRequestSchema, request.body ?? {});
    reply.code(200).send(await this.service.reindex());
  };

  detail = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const rawTail = extractRawTail(request.raw.url ?? request.url, DOCS_PREFIX);
    if (rawTail === undefined || rawTail.length === 0) {
      reply.callNotFound();
      return;
    }
    const id = decodeWildcard(rawTail, 'INVALID_DOC_ID');
    const doc = await this.service.get(id);
    // When requested through the gateway's built-in workbench, prefix site
    // links so `/devdock/docs/...` and `/devdock/api/v1/assets/...` resolve on
    // the gateway origin. The transformation is response-only (never written
    // back to the DB); direct control-port requests (no matching header) keep
    // the canonical `/docs/...` and `/api/v1/assets/...` links.
    const base = resolveWorkbenchBase(request.headers[WORKBENCH_PATH_HEADER], this.workbenchPath);
    const payload = base === null ? doc : { ...doc, html: rewriteDocHtmlForBase(doc.html, base) };
    reply.code(200).send(payload);
  };

  asset = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const rawTail = extractRawTail(request.raw.url ?? request.url, ASSETS_PREFIX);
    if (rawTail === undefined || rawTail.length === 0) {
      reply.callNotFound();
      return;
    }
    const id = decodeWildcard(rawTail, 'INVALID_ASSET_PATH');
    const asset = await this.service.resolveAsset(id);
    const ext = normalizeExtension(asset.ext);
    const contentType = ASSET_MIME_TYPES[ext] ?? 'application/octet-stream';

    reply
      .code(200)
      .header('content-type', contentType)
      .header('content-length', String(asset.size))
      .header('cache-control', 'private, max-age=60')
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'cross-origin');
    if (ext === '.svg') {
      // SVG can carry script: sandbox it even when opened directly in a tab.
      reply.header('content-security-policy', SVG_CSP);
    }
    // Await the reply (it is thenable and resolves when the stream ends) so the
    // async handler does not return while headers are still unsent; otherwise
    // Fastify would auto-send `undefined` a second time and clobber the stream.
    await reply.send(createReadStream(asset.absPath));
  };
}
