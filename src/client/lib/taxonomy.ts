import type { CSSProperties } from 'react';
import type { RepoCategoryView, RepoTagView } from '@shared/index.js';

export const UNCATEGORIZED_LABEL = '未分类';
export const DEFAULT_TAXONOMY_COLOR = '#4078f2';
export const TAXONOMY_NAME_FORBIDDEN_PATTERN = /[,;，；]/u;
export const TAXONOMY_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/u;

/** Special filter keys for the repository library category filter chips. */
export type RepoCategoryFilter = 'all' | 'uncategorized' | (string & {});

export interface TaxonomyLists {
  active: RepoCategoryView[];
  deleted: RepoCategoryView[];
}

/** Split an includeDeleted list into active rows and restorable tombstones. */
export function splitCategories(categories: readonly RepoCategoryView[]): TaxonomyLists {
  const active: RepoCategoryView[] = [];
  const deleted: RepoCategoryView[] = [];
  for (const category of categories) {
    if (category.deletedAt === null) {
      active.push(category);
    } else {
      deleted.push(category);
    }
  }
  return { active, deleted };
}

export function splitTags(tags: readonly RepoTagView[]): {
  active: RepoTagView[];
  deleted: RepoTagView[];
} {
  const active: RepoTagView[] = [];
  const deleted: RepoTagView[] = [];
  for (const tag of tags) {
    if (tag.deletedAt === null) {
      active.push(tag);
    } else {
      deleted.push(tag);
    }
  }
  return { active, deleted };
}

/** Mirrors the shared taxonomy name validation so forms fail fast client-side. */
export function validateTaxonomyName(
  value: string,
  maxLength: number,
  label = '名称',
): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return `${label}不能为空`;
  }
  if (trimmed.length > maxLength) {
    return `${label}不能超过 ${maxLength} 个字符`;
  }
  if (TAXONOMY_NAME_FORBIDDEN_PATTERN.test(trimmed)) {
    return `${label}不能包含逗号或分号`;
  }
  return null;
}

export function isValidTaxonomyColor(value: string): boolean {
  return TAXONOMY_COLOR_PATTERN.test(value.trim());
}

export function categoryColorStyle(color: string | null | undefined): CSSProperties | undefined {
  if (!color || !isValidTaxonomyColor(color)) {
    return undefined;
  }
  return { '--taxonomy-color': color } as CSSProperties;
}

/**
 * Parse the URL `?tags=a,b` query value (or repeated values) into a
 * case-insensitively de-duplicated list of tag names.
 */
export function parseTagList(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const piece of value.split(',')) {
    const trimmed = piece.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(trimmed);
  }
  return tags;
}

/** Add/remove one tag from a selected-tags list (case-insensitive match). */
export function toggleTagSelection(selected: readonly string[], tagName: string): string[] {
  const key = tagName.trim().toLowerCase();
  if (!key) {
    return [...selected];
  }
  const exists = selected.some((tag) => tag.toLowerCase() === key);
  if (exists) {
    return selected.filter((tag) => tag.toLowerCase() !== key);
  }
  return [...selected, tagName.trim()];
}

export function hasSelectedTag(selected: readonly string[], tagName: string): boolean {
  const key = tagName.trim().toLowerCase();
  return selected.some((tag) => tag.toLowerCase() === key);
}
