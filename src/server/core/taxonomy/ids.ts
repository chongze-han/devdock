import { randomBytes } from 'node:crypto';

export type TaxonomyIdPrefix = 'repo-cat' | 'repo-tag' | 'tax-event';

/** Generate a random, prefixed identifier for taxonomy records/events. */
export function createTaxonomyId(prefix: TaxonomyIdPrefix): string {
  return `${prefix}-${randomBytes(8).toString('hex')}`;
}
