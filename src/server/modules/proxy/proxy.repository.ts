import type { ProxyRoute, ProxyRouteCreate } from '@shared/index.js';
import type { ProxyRepositoryLike } from '../../types/app.js';

/**
 * Port over the core SQLite-backed ProxyRouteRepository. All persistence and
 * conflict/not-found semantics live in core; this adapter keeps the HTTP
 * feature testable with an in-memory store as well.
 */
export class ProxyRepository {
  private readonly store: ProxyRepositoryLike;

  constructor(store: ProxyRepositoryLike) {
    this.store = store;
  }

  list(): ProxyRoute[] {
    return this.store.list();
  }

  get(id: string): ProxyRoute | undefined {
    return this.store.get(id);
  }

  getByName(name: string): ProxyRoute | undefined {
    return this.store.getByName(name);
  }

  create(input: ProxyRouteCreate): ProxyRoute {
    return this.store.create(input);
  }

  update(id: string, input: ProxyRouteCreate): ProxyRoute {
    return this.store.update(id, input);
  }

  remove(id: string): boolean {
    return this.store.remove(id);
  }
}
