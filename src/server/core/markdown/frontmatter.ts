import {
  categoryFromPath,
  docFrontmatterInputSchema,
  docFrontmatterSchema,
  LIMITS,
  normalizeCategory,
  type DocCategory,
  type DocFrontmatter,
} from '@shared/index.js';
import matter from 'gray-matter';
import { ValidationError } from '../errors/index.js';

export interface ParsedFrontmatter {
  /** Markdown body with the frontmatter block removed. */
  content: string;
  frontmatter: DocFrontmatter;
}

interface IssueLike {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

interface IssueContainer {
  issues: ReadonlyArray<IssueLike>;
}

const ALLOWED_FRONTMATTER_LANGUAGES = new Set(['', 'yaml', 'yml', 'json']);
const OPTIONAL_KEYS = ['title', 'tags', 'date', 'category', 'description'] as const;

function formatIssues(error: IssueContainer): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.map((part) => String(part)).join('.');
    return `${path === '' ? 'frontmatter' : path}: ${issue.message}`;
  });
}

function invalidFrontmatter(detail: string, issues?: IssueContainer): ValidationError {
  const formatted = issues === undefined ? '' : `: ${formatIssues(issues).join('; ')}`;
  return new ValidationError(`frontmatter 校验失败: ${detail}${formatted}`, {
    code: 'FRONTMATTER_INVALID',
    details: issues === undefined ? undefined : { issues: formatIssues(issues) },
  });
}

/**
 * gray-matter ships a JavaScript engine that would `eval` `---js` frontmatter.
 * Markdown files are untrusted input, so only YAML/JSON frontmatter is allowed.
 */
function assertSafeFrontmatterLanguage(content: string): void {
  if (!content.startsWith('---') || content.charAt(3) === '-') {
    return;
  }
  const lineEnd = content.indexOf('\n');
  const firstLine = (lineEnd === -1 ? content : content.slice(0, lineEnd)).replace(/\r$/u, '');
  const language = firstLine.slice(3).trim().toLowerCase();
  if (!ALLOWED_FRONTMATTER_LANGUAGES.has(language)) {
    throw invalidFrontmatter(`不支持的 frontmatter 语言 "${language}"（仅支持 YAML/JSON）`);
  }
}

function normalizeTags(value: string | string[] | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  const rawParts = typeof value === 'string' ? value.split(/[,，;；\s]+/u) : value;
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of rawParts) {
    let tag = part.trim();
    if (tag === '') {
      continue;
    }
    if (tag.length > LIMITS.tagLengthMax) {
      tag = tag.slice(0, LIMITS.tagLengthMax).trim();
    }
    if (tag === '') {
      continue;
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(tag);
    if (tags.length >= LIMITS.tagsPerDocMax) {
      break;
    }
  }
  return tags;
}

function normalizeDate(value: string | Date | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw invalidFrontmatter('date 不是有效日期');
    }
    return value.toISOString();
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function resolveCategory(rawCategory: string | undefined, relPath: string): DocCategory {
  return normalizeCategory(rawCategory) ?? categoryFromPath(relPath);
}

/**
 * Parse + normalize YAML/JSON frontmatter. Validation problems are reported as
 * readable `ValidationError`s so the indexer can record them per document.
 */
export function parseFrontmatter(input: string, relPath: string): ParsedFrontmatter {
  let content = typeof input === 'string' ? input : '';
  if (content.startsWith('\uFEFF')) {
    content = content.slice(1);
  }
  assertSafeFrontmatterLanguage(content);

  let data: unknown;
  let body: string;
  try {
    // Passing an options object disables gray-matter's unbounded content cache.
    const file = matter(content, {});
    data = file.data;
    body = file.content;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ValidationError(`frontmatter 解析失败: ${detail}`, {
      code: 'FRONTMATTER_INVALID',
      cause: error,
    });
  }

  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw invalidFrontmatter('frontmatter 必须是 YAML 对象');
  }
  const raw = data as Record<string, unknown>;
  const candidate: Record<string, unknown> = {};
  for (const key of OPTIONAL_KEYS) {
    const value = raw[key];
    // Explicit YAML null / empty value is treated as "not provided".
    if (value !== undefined && value !== null) {
      candidate[key] = value;
    }
  }

  const inputResult = docFrontmatterInputSchema.safeParse(candidate);
  if (!inputResult.success) {
    throw invalidFrontmatter('字段类型或长度不符合要求', inputResult.error);
  }
  const parsed = inputResult.data;

  const title = parsed.title;
  const tags = normalizeTags(parsed.tags);
  const date = normalizeDate(parsed.date);
  const category = resolveCategory(parsed.category, relPath);
  const description =
    parsed.description === undefined || parsed.description === '' ? null : parsed.description;

  const normalizedResult = docFrontmatterSchema.safeParse({
    ...(title !== undefined ? { title } : {}),
    tags,
    date,
    category,
    description,
  });
  if (!normalizedResult.success) {
    throw invalidFrontmatter('规范化后的字段不合法', normalizedResult.error);
  }

  return { content: body, frontmatter: normalizedResult.data };
}
