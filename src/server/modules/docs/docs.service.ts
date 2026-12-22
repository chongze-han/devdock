import { BadRequestError, NotFoundError } from '@server/core/errors/index.js';
import { resolveDocAsset, type ResolvedDocAsset } from '@server/core/markdown/index.js';
import {
  docIdSchema,
  type DocDetail,
  type DocListQuery,
  type DocListResponse,
  type DocStats,
  type ReindexResponse,
} from '@shared/index.js';
import type { IndexerLike, RepoManagerLike } from '../../types/app.js';
import type { DocsRepository } from './docs.repository.js';

export interface DocsServiceOptions {
  repository: DocsRepository;
  indexer: IndexerLike;
  /** Dynamic document source roots come from imported repositories (doc_repos). */
  repoManager: Pick<RepoManagerLike, 'listSourceRoots'>;
}

/**
 * Document-library use cases. Reads the already-indexed DB rows (never a
 * user-supplied filesystem path); the only filesystem read is the asset
 * endpoint, which delegates realpath/symlink/extension checks to the core
 * `resolveDocAsset` helper. Both doc details and assets validate the root
 * against the repositories currently imported in `doc_repos` (via
 * `repoManager.listSourceRoots()`), so local paths outside imported repo
 * checkouts are never reachable.
 */
export class DocsService {
  private readonly repository: DocsRepository;
  private readonly indexer: IndexerLike;
  private readonly repoManager: Pick<RepoManagerLike, 'listSourceRoots'>;

  constructor(options: DocsServiceOptions) {
    this.repository = options.repository;
    this.indexer = options.indexer;
    this.repoManager = options.repoManager;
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

  private async sourceRoots(): Promise<Array<{ name: string; path: string }>> {
    const roots = await Promise.resolve(this.repoManager.listSourceRoots());
    return roots.map((root) => ({ name: root.name, path: root.path }));
  }

  /**
   * Decoded doc id -> detail. The id must pass the shared docId schema and its
   * first segment must be an imported repository name; anything else is a
   * 400/404 without touching the filesystem or revealing outside files.
   */
  async get(id: string): Promise<DocDetail> {
    const parsed = docIdSchema.safeParse(id);
    if (!parsed.success) {
      throw new BadRequestError('文档 ID 非法', { code: 'INVALID_DOC_ID' });
    }
    const rootName = parsed.data.split('/')[0] ?? '';
    const roots = await this.sourceRoots();
    if (!roots.some((root) => root.name === rootName)) {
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

  /** Resolve a decoded `<repo>/<rel>` asset id inside the imported repo roots. */
  async resolveAsset(decodedId: string): Promise<ResolvedDocAsset> {
    if (decodedId.length === 0) {
      throw new BadRequestError('资源路径非法', { code: 'INVALID_ASSET_PATH' });
    }
    const roots = await this.sourceRoots();
    return resolveDocAsset({ roots, docId: decodedId });
  }
}
