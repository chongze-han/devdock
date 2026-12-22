import type {
  DocRepoAddRequest,
  DocRepoDeleteResponse,
  DocRepoDiscoverRequest,
  DocRepoDiscoverResponse,
  DocRepoView,
  DocRepoSyncResponse,
} from '@devdock/shared';
import type { RepoManagerLike, RepoSourceRoot } from '../../types/app.js';

/**
 * Port over the core DocRepoManager. All git / filesystem / database work for
 * repository document sources stays in core; this adapter keeps the HTTP
 * feature testable with an in-memory manager fake.
 */
export class RepoRepository {
  private readonly manager: RepoManagerLike;

  constructor(manager: RepoManagerLike) {
    this.manager = manager;
  }

  async list(): Promise<DocRepoView[]> {
    return Promise.resolve(this.manager.list());
  }

  async discover(input: DocRepoDiscoverRequest): Promise<DocRepoDiscoverResponse> {
    return this.manager.discover(input);
  }

  async add(input: DocRepoAddRequest): Promise<DocRepoView> {
    return this.manager.add(input);
  }

  async get(name: string): Promise<DocRepoView | undefined> {
    return Promise.resolve(this.manager.get(name));
  }

  async sync(name: string): Promise<DocRepoSyncResponse> {
    return this.manager.sync(name);
  }

  async remove(name: string): Promise<DocRepoDeleteResponse> {
    return this.manager.remove(name);
  }

  async listSourceRoots(): Promise<RepoSourceRoot[]> {
    return Promise.resolve(this.manager.listSourceRoots());
  }
}
