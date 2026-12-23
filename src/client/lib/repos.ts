import type { DocRepoAddRequest, DocRepoFolderCandidate, DocRepoProvider } from '@shared/index.js';

export const REPO_PROVIDER_LABELS: Record<DocRepoProvider, string> = {
  github: 'GitHub',
  gitea: 'Gitea',
};

export function providerLabel(provider: DocRepoProvider): string {
  return REPO_PROVIDER_LABELS[provider];
}

/** Client-side route for a repository, optionally opening a specific folder. */
export function repoPath(name: string, folder?: string | null): string {
  const base = `/repos/${encodeURIComponent(name)}`;
  return folder ? `${base}?folder=${encodeURIComponent(folder)}` : base;
}

/** Public doc ids are `<repoName>/<relative/path.md>`; the first segment is the repo. */
export function repoNameFromDocId(docId: string): string {
  return docId.split('/')[0] ?? '';
}

/** Derive repository name + folder path from a document summary/detail. */
export function repoLocationFromDoc(doc: { id: string; root: string; directory: string }): {
  repoName: string;
  folder: string;
} {
  const repoName = repoNameFromDocId(doc.id) || doc.root;
  let folder = '';
  if (doc.directory === repoName) {
    folder = '';
  } else if (doc.directory.startsWith(`${repoName}/`)) {
    folder = doc.directory.slice(repoName.length + 1);
  } else {
    // Be tolerant of servers that return a repo-relative directory directly.
    folder = doc.directory;
  }
  return { repoName, folder };
}

export function formatCommit(commit: string | null | undefined, length = 7): string | null {
  if (!commit) {
    return null;
  }
  const trimmed = commit.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.length > length ? trimmed.slice(0, length) : trimmed;
}

/** Client-side URL check for the add-repository form. Returns a message or null. */
export function validateRepoUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return '请填写仓库 URL';
  }
  if (trimmed.length > 2048) {
    return '仓库 URL 不能超过 2048 个字符';
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '仓库 URL 需以 http:// 或 https:// 开头';
    }
    if (!url.hostname) {
      return '请输入有效的 GitHub/Gitea 仓库 URL';
    }
  } catch {
    return '请输入有效的 GitHub/Gitea 仓库 URL，例如 https://github.com/owner/repo';
  }
  return null;
}

function candidateFromUnknown(value: unknown): DocRepoFolderCandidate | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const path = typeof record.path === 'string' ? record.path.trim() : '';
  if (!path) {
    return null;
  }
  const fallbackTitle = path.split('/').filter(Boolean).pop() ?? path;
  const title =
    typeof record.title === 'string' && record.title.trim() ? record.title.trim() : fallbackTitle;
  const rawCount = record.markdownCount;
  const markdownCount =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0
      ? Math.floor(rawCount)
      : 0;
  return {
    path,
    title,
    markdownCount,
    recommended: record.recommended === true,
  };
}

/**
 * `REPO_FOLDER_REQUIRED` errors carry `details.candidates`; surface them in the
 * add-repository modal as selectable folder options. Unknown shapes yield [].
 */
export function extractRepoCandidates(details: unknown): DocRepoFolderCandidate[] {
  if (!details || typeof details !== 'object') {
    return [];
  }
  const candidates = (details as Record<string, unknown>).candidates;
  if (!Array.isArray(candidates)) {
    return [];
  }
  return candidates
    .map(candidateFromUnknown)
    .filter((candidate): candidate is DocRepoFolderCandidate => candidate !== null);
}

/** Prefer the server-recommended candidate, otherwise the first one. */
export function pickDefaultCandidate(
  candidates: readonly DocRepoFolderCandidate[],
): DocRepoFolderCandidate | null {
  return candidates.find((candidate) => candidate.recommended) ?? candidates[0] ?? null;
}

export interface AddRepoRequestValues {
  url: string;
  ref?: string;
  title?: string;
  description?: string;
  folder?: string;
  /** `null` or empty string means unclassified; `undefined` omits the field. */
  categoryId?: string | null;
  autoRegisterTags?: boolean;
}

/** Build the POST /docs/repos body; empty optional fields are omitted. */
export function buildAddRepoRequest(values: AddRepoRequestValues): DocRepoAddRequest {
  const request: DocRepoAddRequest = { url: values.url.trim() };
  const ref = values.ref?.trim();
  const title = values.title?.trim();
  const description = values.description?.trim();
  const folder = values.folder?.trim();
  if (ref) request.ref = ref;
  if (title) request.title = title;
  if (description) request.description = description;
  if (folder) request.folder = folder;
  if (values.categoryId !== undefined) {
    const categoryId = values.categoryId?.trim();
    request.categoryId = categoryId ? categoryId : null;
  }
  if (values.autoRegisterTags !== undefined) {
    request.autoRegisterTags = values.autoRegisterTags;
  }
  return request;
}

/**
 * URL query for a repository detail page: folder only when non-empty, page
 * only when > 1, and comma-separated tags only when at least one is selected.
 */
export function repoQueryParams(
  folder: string,
  page: number,
  tags: readonly string[] = [],
): Record<string, string> {
  const params: Record<string, string> = {};
  const normalizedFolder = folder.trim();
  if (normalizedFolder) {
    params.folder = normalizedFolder;
  }
  if (Number.isInteger(page) && page > 1) {
    params.page = String(page);
  }
  const normalizedTags = tags.map((tag) => tag.trim()).filter(Boolean);
  if (normalizedTags.length > 0) {
    params.tags = normalizedTags.join(',');
  }
  return params;
}

/** Parse `?page=` from a repository deep link; invalid values fall back to page 1. */
export function parseRepoPage(value: string | null | undefined): number {
  if (value === null || value === undefined || value.trim() === '') {
    return 1;
  }
  const page = Number(value);
  return Number.isInteger(page) && page > 0 ? page : 1;
}
