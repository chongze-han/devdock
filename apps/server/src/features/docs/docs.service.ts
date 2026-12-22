import { BadRequestError, NotFoundError } from '@devdock/core/errors';
import { resolveDocAsset, type ResolvedDocAsset } from '@devdock/core/markdown';
import {
  docIdSchema,
  type DocDetail,
  type DocListQuery,
  type DocListResponse,
  type DocStats,
  type ReindexResponse,
} from '@devdock/shared';
import type { IndexerLike } from '../../types/app.js';
import type { DocsRepository } from './docs.repository.js';

export interface DocsRoot {
  name: string;
  path: string;
}

export interface DocsServiceOptions {
  repository: DocsRepository;
  indexer: IndexerLike;
  roots: ReadonlyArray<DocsRoot>;
}

/**
 * Document-library use cases. Reads the already-indexed DB rows (never a
 * user-supplied filesystem path); the only filesystem read is the asset
 * endpoint, which delegates realpath/symlink/extension checks to the core
 * `resolveDocAsset` helper. Reindexing is delegated to the core indexer.
 */
export class DocsService {
  private readonly repository: DocsRepository;
  private readonly indexer: IndexerLike;
  private readonly roots: ReadonlyArray<DocsRoot>;

  constructor(options: DocsServiceOptions) {
    this.repository = options.repository;
    this.indexer = options.indexer;
    this.roots = options.roots;
  }

  list(query: DocListQuery): DocListResponse {
    const { items, total } = this.repository.list(query);
    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }

  /**
   * Decoded doc id -> detail. The id must pass the shared docId schema and its
   * first segment must be one of the configured document roots; anything else
   * is a 400/404 without touching the filesystem or revealing outside files.
   */
  get(id: string): DocDetail {
    const parsed = docIdSchema.safeParse(id);
    if (!parsed.success) {
      throw new BadRequestError('文档 ID 非法', { code: 'INVALID_DOC_ID' });
    }
    const rootName = parsed.data.split('/')[0] ?? '';
    if (!this.roots.some((root) => root.name === rootName)) {
      throw new NotFoundError('文档不存在', { code: 'DOC_NOT_FOUND' });
    }
    const row = this.repository.getById(parsed.data);
    if (!row) {
      throw new NotFoundError('文档不存在', { code: 'DOC_NOT_FOUND' });
    }
    return row;
  }

  async reindex(): Promise<ReindexResponse> {
    return this.indexer.reindex();
  }

  async stats(): Promise<DocStats> {
    return this.indexer.getStats();
  }

  /** Resolve a decoded `<root>/<rel>` asset id inside the configured roots. */
  async resolveAsset(decodedId: string): Promise<ResolvedDocAsset> {
    if (decodedId.length === 0) {
      throw new BadRequestError('资源路径非法', { code: 'INVALID_ASSET_PATH' });
    }
    return resolveDocAsset({ roots: this.roots, docId: decodedId });
  }
}
