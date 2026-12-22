import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import {
  defaultProxyHealthCheck,
  proxyRouteCreateSchema,
  type ProxyRoute,
  type ProxyRouteCreate,
} from '@shared/index.js';
import { proxyRoutes, type DevdockDb, type ProxyRouteRow } from '../db/index.js';
import { ConflictError, NotFoundError } from '../errors/index.js';

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
      code === 'SQLITE_CONSTRAINT')
  );
}

function toRoute(row: ProxyRouteRow): ProxyRoute {
  return {
    id: row.id,
    name: row.name,
    host: row.host ?? null,
    prefix: row.prefix,
    upstreams: [...row.upstreams],
    stripPrefix: row.stripPrefix,
    headers: { ...row.headers },
    healthCheck: { ...defaultProxyHealthCheck, ...row.healthCheck },
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeHost(host: string | null | undefined): string | null {
  if (host === undefined || host === null) {
    return null;
  }
  const trimmed = host.trim().toLowerCase();
  return trimmed.length === 0 ? null : trimmed;
}

function nameConflict(name: string, existingId?: string): ConflictError {
  return new ConflictError(`代理路由名称已存在：${name}`, {
    details: existingId === undefined ? { name } : { name, existingId },
  });
}

/**
 * Stores proxy routes in SQLite. Inputs are validated with the shared schema
 * so defaults (health check, headers, prefix, enabled) are always applied.
 * Route names are unique; conflicts raise `ConflictError` and a missing route
 * on update raises `NotFoundError`.
 */
export class ProxyRouteRepository {
  private readonly db: DevdockDb;

  constructor(db: DevdockDb) {
    this.db = db;
  }

  list(): ProxyRoute[] {
    const rows = this.db
      .select()
      .from(proxyRoutes)
      .orderBy(asc(proxyRoutes.createdAt), asc(proxyRoutes.id))
      .all();
    return rows.map(toRoute);
  }

  get(id: string): ProxyRoute | undefined {
    const row = this.db.select().from(proxyRoutes).where(eq(proxyRoutes.id, id)).get();
    return row === undefined ? undefined : toRoute(row);
  }

  getByName(name: string): ProxyRoute | undefined {
    const row = this.db.select().from(proxyRoutes).where(eq(proxyRoutes.name, name)).get();
    return row === undefined ? undefined : toRoute(row);
  }

  create(input: ProxyRouteCreate, now: number = Date.now()): ProxyRoute {
    const data = proxyRouteCreateSchema.parse(input);
    const existing = this.getByName(data.name);
    if (existing !== undefined) {
      throw nameConflict(data.name, existing.id);
    }
    const timestamp = Math.max(0, Math.trunc(now));
    const route: ProxyRoute = {
      id: randomUUID(),
      name: data.name,
      host: normalizeHost(data.host),
      prefix: data.prefix,
      upstreams: [...data.upstreams],
      stripPrefix: data.stripPrefix,
      headers: { ...data.headers },
      healthCheck: data.healthCheck ?? { ...defaultProxyHealthCheck },
      enabled: data.enabled,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    try {
      this.db.insert(proxyRoutes).values(route).run();
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw nameConflict(data.name, this.getByName(data.name)?.id);
      }
      throw error;
    }
    return this.get(route.id) ?? route;
  }

  update(id: string, input: ProxyRouteCreate, now: number = Date.now()): ProxyRoute {
    const existing = this.get(id);
    if (existing === undefined) {
      throw new NotFoundError(`代理路由不存在：${id}`, { details: { id } });
    }
    const data = proxyRouteCreateSchema.parse(input);
    const sameName = this.getByName(data.name);
    if (sameName !== undefined && sameName.id !== id) {
      throw nameConflict(data.name, sameName.id);
    }
    const timestamp = Math.max(existing.createdAt, Math.trunc(now));
    const values = {
      name: data.name,
      host: normalizeHost(data.host),
      prefix: data.prefix,
      upstreams: [...data.upstreams],
      stripPrefix: data.stripPrefix,
      headers: { ...data.headers },
      healthCheck: data.healthCheck ?? { ...defaultProxyHealthCheck },
      enabled: data.enabled,
      updatedAt: timestamp,
    };
    try {
      this.db.update(proxyRoutes).set(values).where(eq(proxyRoutes.id, id)).run();
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw nameConflict(data.name, this.getByName(data.name)?.id);
      }
      throw error;
    }
    const updated = this.get(id);
    if (updated === undefined) {
      throw new NotFoundError(`代理路由不存在：${id}`, { details: { id } });
    }
    return updated;
  }

  remove(id: string): boolean {
    const result = this.db.delete(proxyRoutes).where(eq(proxyRoutes.id, id)).run();
    return result.changes > 0;
  }
}
