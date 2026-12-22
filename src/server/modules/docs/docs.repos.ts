import { NotFoundError } from '@server/core/errors/index.js';
import type {
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoListResponse,
  DocRepoView,
  DocRepoSyncResponse,
} from '@shared/index.js';
import type { RepoRepository } from './docs.repository.js';

export interface ReposServiceOptions {
  repository: RepoRepository;
}

/**
 * Repository document-source use cases. The core manager validates URLs,
 * performs sparse clones, writes `doc_repos` and triggers per-repo indexing;
 * this service only shapes list responses and turns "not found" reads into the
 * feature's stable 404 code.
 */
export class ReposService {
  private readonly repository: RepoRepository;

  constructor(options: ReposServiceOptions) {
    this.repository = options.repository;
  }

  async list(): Promise<DocRepoListResponse> {
    return { items: await this.repository.list() };
  }

  async discover(input: DocRepoDiscoverRequest): Promise<DocRepoDiscoverResponse> {
    return this.repository.discover(input);
  }

  async add(input: DocRepoAddRequest): Promise<DocRepoView> {
    return this.repository.add(input);
  }

  async get(name: string): Promise<DocRepoView> {
    const view = await this.repository.get(name);
    if (view === undefined) {
      // Same code as the core manager's requireView()/sync()/remove() so API
      // clients (Web/API/MCP) can branch on one "repository not found" code.
      throw new NotFoundError('文档仓库不存在', { code: 'REPO_NOT_FOUND' });
    }
    return view;
  }

  async sync(name: string): Promise<DocRepoSyncResponse> {
    return this.repository.sync(name);
  }

  async remove(name: string): Promise<DocRepoDeleteResponse> {
    return this.repository.remove(name);
  }
}
