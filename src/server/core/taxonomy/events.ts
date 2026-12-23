import type { TaxonomyEvent, TaxonomyEventAction, TaxonomyEventEntityType } from '@shared/index.js';
import type BetterSqlite3 from 'better-sqlite3';
import { createTaxonomyId } from './ids.js';

export interface RecordTaxonomyEventInput {
  id?: string;
  repoName: string | null;
  entityType: TaxonomyEventEntityType;
  entityId: string | null;
  action: TaxonomyEventAction;
  summary: string;
  details?: Record<string, unknown>;
  createdAt?: number;
}

interface RawEventRow {
  id?: unknown;
  repo_name?: unknown;
  entity_type?: unknown;
  entity_id?: unknown;
  action?: unknown;
  summary?: unknown;
  details?: unknown;
  created_at?: unknown;
}

function mapEventRow(row: RawEventRow): TaxonomyEvent | undefined {
  if (
    typeof row.id !== 'string' ||
    typeof row.entity_type !== 'string' ||
    typeof row.action !== 'string' ||
    typeof row.summary !== 'string' ||
    typeof row.created_at !== 'number' ||
    !Number.isFinite(row.created_at)
  ) {
    return undefined;
  }
  let details: Record<string, unknown> = {};
  if (typeof row.details === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.details);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        details = parsed as Record<string, unknown>;
      }
    } catch {
      details = {};
    }
  }
  return {
    id: row.id,
    repoName: typeof row.repo_name === 'string' ? row.repo_name : null,
    entityType: row.entity_type as TaxonomyEvent['entityType'],
    entityId: typeof row.entity_id === 'string' ? row.entity_id : null,
    action: row.action as TaxonomyEvent['action'],
    summary: row.summary,
    details,
    createdAt: Math.max(0, Math.floor(row.created_at)),
  };
}

/** Append one audit event to `taxonomy_events`. */
export function recordTaxonomyEvent(
  sqlite: BetterSqlite3.Database,
  input: RecordTaxonomyEventInput,
): TaxonomyEvent {
  const id = input.id ?? createTaxonomyId('tax-event');
  const createdAt = Math.max(0, Math.trunc(input.createdAt ?? Date.now()));
  const details = input.details ?? {};
  sqlite
    .prepare(
      `INSERT INTO taxonomy_events
        (id, repo_name, entity_type, entity_id, action, summary, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.repoName,
      input.entityType,
      input.entityId,
      input.action,
      input.summary,
      JSON.stringify(details),
      createdAt,
    );
  return {
    id,
    repoName: input.repoName,
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    summary: input.summary,
    details,
    createdAt,
  };
}

export interface ListTaxonomyEventsOptions {
  repoName?: string | null;
  limit?: number;
}

/** List audit events newest-first, optionally scoped to one repository. */
export function listTaxonomyEvents(
  sqlite: BetterSqlite3.Database,
  options: ListTaxonomyEventsOptions = {},
): TaxonomyEvent[] {
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.min(200, Math.max(1, Math.trunc(options.limit)))
      : 50;
  const rows =
    typeof options.repoName === 'string'
      ? (sqlite
          .prepare(
            `SELECT id, repo_name, entity_type, entity_id, action, summary, details, created_at
             FROM taxonomy_events WHERE repo_name = ?
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(options.repoName, limit) as RawEventRow[])
      : (sqlite
          .prepare(
            `SELECT id, repo_name, entity_type, entity_id, action, summary, details, created_at
             FROM taxonomy_events
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(limit) as RawEventRow[]);
  const events: TaxonomyEvent[] = [];
  for (const row of rows) {
    const mapped = mapEventRow(row);
    if (mapped !== undefined) {
      events.push(mapped);
    }
  }
  return events;
}
