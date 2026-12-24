import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import type {
  DocListResponse,
  DocRepoListResponse,
  DocRepoView,
  DocStats,
  DocSummary,
  HealthResponse,
  RepoCategoryListResponse,
  RepoCategoryView,
  RepoTagListResponse,
  RepoTagView,
  SearchResponse,
  TaxonomyHistoryResponse,
} from '@shared/index.js';
import { createQueryClient } from '@client/api/query-client';
import { App } from '@client/app';
import { getBasePath } from '@client/lib/base-path';

export interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface MockResult {
  status?: number;
  body: unknown;
}

export function jsonResponse(body: unknown, status: number): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(text),
    blob: () => Promise.resolve(new Blob([text], { type: 'application/json' })),
  } as unknown as Response;
}

/**
 * Stub global fetch with a tiny in-memory API. Requests are recorded so tests
 * can assert the exact URLs/headers/bodies the console sends.
 */
export function installApi(responder: (request: CapturedRequest) => MockResult): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const rawBody = init?.body;
    let body: unknown;
    if (typeof rawBody === 'string') {
      try {
        body = JSON.parse(rawBody) as unknown;
      } catch {
        body = rawBody;
      }
    }
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const request: CapturedRequest = { url, method, headers, body };
    requests.push(request);
    const result = responder(request);
    return Promise.resolve(jsonResponse(result.body, result.status ?? 200));
  });
  vi.stubGlobal('fetch', fetchMock);
  return requests;
}

/** Install (or clear, with `null`) a `<base href>` for the current test. */
export function setDocumentBase(baseHref: string | null): void {
  document.head.querySelectorAll('base').forEach((element) => element.remove());
  if (baseHref === null) {
    return;
  }
  const element = document.createElement('base');
  element.setAttribute('href', baseHref);
  document.head.prepend(element);
}

export function clearDocumentBase(): void {
  setDocumentBase(null);
}

export interface RenderAppOptions {
  /**
   * Runtime base to install before rendering, e.g. `/sciwork` or a full base
   * URL `https://example.com/sciwork/`. Omit to keep the current DOM base
   * (normally none → root). Pass `''` or `'/'` to explicitly clear it.
   */
  base?: string;
}

export function renderApp(initialPath: string, options: RenderAppOptions = {}) {
  if (options.base !== undefined) {
    const trimmed = options.base.replace(/\/+$/, '');
    setDocumentBase(trimmed ? `${trimmed}/` : null);
  }
  const basename = getBasePath() || '/';
  let entry = initialPath;
  // MemoryRouter feeds `initialEntries` through the same `stripBasename` as
  // BrowserRouter, so entries must be full browser paths (`/sciwork/repos/foo`).
  // Accept app-relative entries too and add the base for them.
  if (basename !== '/') {
    const alreadyPrefixed =
      entry === basename ||
      entry.startsWith(`${basename}/`) ||
      entry.startsWith(`${basename}?`) ||
      entry.startsWith(`${basename}#`);
    if (!alreadyPrefixed) {
      entry = `${basename}${entry.startsWith('/') ? entry : `/${entry}`}`;
    }
  }
  const queryClient = createQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter basename={basename} initialEntries={[entry]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

export function queryParam(url: string, key: string): string | null {
  return new URL(url, 'http://localhost').searchParams.get(key);
}

export function errorBody(code: string, message: string, details?: unknown, requestId?: string) {
  return {
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
      ...(requestId === undefined ? {} : { requestId }),
    },
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export const T0 = new Date(2026, 11, 22, 9, 0, 0).getTime();

export const healthFixture: HealthResponse = {
  status: 'ok',
  name: 'sciwork',
  version: '0.10.0',
  uptimeSeconds: 125,
  timestamp: T0,
};

export const docAlphaRoot: DocSummary = {
  id: 'alpha/README.md',
  root: 'alpha',
  path: 'README.md',
  directory: 'alpha',
  title: 'Alpha 导览',
  tags: ['导览'],
  date: '2026-12-21',
  description: 'Alpha 仓库的入口文档。',
  excerpt: 'Alpha 仓库的入口文档。',
  size: 800,
  mtimeMs: T0,
  indexedAt: T0,
};

export const docAlphaResearch: DocSummary = {
  id: 'alpha/research/project-alpha.md',
  root: 'alpha',
  path: 'research/project-alpha.md',
  directory: 'alpha/research',
  title: '机器学习实验记录',
  tags: ['机器学习', '实验'],
  date: '2026-12-20',
  description: '记录实验过程与结论。',
  excerpt: '记录实验过程与结论。',
  size: 2048,
  mtimeMs: T0,
  indexedAt: T0,
};

export const docAlphaNotes: DocSummary = {
  id: 'alpha/research/notes/reading.md',
  root: 'alpha',
  path: 'research/notes/reading.md',
  directory: 'alpha/research/notes',
  title: '论文阅读笔记',
  tags: ['论文', '阅读'],
  date: '2026-12-19',
  description: '文献阅读记录。',
  excerpt: '文献阅读记录。',
  size: 1300,
  mtimeMs: T0 - 60_000,
  indexedAt: T0 - 60_000,
};

export const docAlphaCourse: DocSummary = {
  id: 'alpha/course/linear-algebra.md',
  root: 'alpha',
  path: 'course/linear-algebra.md',
  directory: 'alpha/course',
  title: '线性代数课程笔记',
  tags: ['线代'],
  date: '2026-12-18',
  description: null,
  excerpt: '矩阵与向量空间。',
  size: 1200,
  mtimeMs: T0 - 120_000,
  indexedAt: T0 - 120_000,
};

export const docBetaRoot: DocSummary = {
  id: 'beta/intro.md',
  root: 'beta',
  path: 'intro.md',
  directory: 'beta',
  title: 'Beta 使用指南',
  tags: ['指南'],
  date: '2026-12-17',
  description: 'Beta 仓库的使用说明。',
  excerpt: 'Beta 仓库的使用说明。',
  size: 700,
  mtimeMs: T0 - 180_000,
  indexedAt: T0 - 180_000,
};

export const categoryResearch: RepoCategoryView = {
  id: 'cat-research',
  slug: '科研仓库',
  name: '科研仓库',
  color: '#4078f2',
  sortOrder: 0,
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
  deletedAt: null,
  repoCount: 1,
};

export const categorySoftware: RepoCategoryView = {
  id: 'cat-software',
  slug: '软件仓库',
  name: '软件仓库',
  color: '#0184bc',
  sortOrder: 1,
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
  deletedAt: null,
  repoCount: 0,
};

export const categoryCourse: RepoCategoryView = {
  id: 'cat-course',
  slug: '课程笔记仓库',
  name: '课程笔记仓库',
  color: '#c18401',
  sortOrder: 2,
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
  deletedAt: null,
  repoCount: 0,
};

export const repoCategoriesResponse: RepoCategoryListResponse = {
  items: [categoryResearch, categorySoftware, categoryCourse],
};

export const repoAlpha: DocRepoView = {
  name: 'alpha',
  title: 'Alpha 知识库',
  description: '个人科研与课程笔记。',
  provider: 'github',
  host: 'github.com',
  owner: 'acme',
  repo: 'alpha-docs',
  folder: 'docs',
  sourceUrl: 'https://github.com/acme/alpha-docs',
  ref: 'main',
  addedAt: T0 - 86_400_000,
  updatedAt: T0,
  lastSyncedAt: T0,
  lastCommit: 'a1b2c3d4e5f6a7b8',
  syncError: null,
  category: categoryResearch,
  autoRegisterTags: true,
  counts: {
    docs: 4,
    folders: 3,
    tags: 5,
  },
  folders: [
    { path: 'research', name: 'research', parent: null, docCount: 2, directDocs: 1 },
    { path: 'research/notes', name: 'notes', parent: 'research', docCount: 1, directDocs: 1 },
    { path: 'course', name: 'course', parent: null, docCount: 1, directDocs: 1 },
  ],
  rootDocs: 1,
  files: [
    { id: docAlphaRoot.id, path: docAlphaRoot.path, title: docAlphaRoot.title },
    { id: docAlphaResearch.id, path: docAlphaResearch.path, title: docAlphaResearch.title },
    { id: docAlphaNotes.id, path: docAlphaNotes.path, title: docAlphaNotes.title },
    { id: docAlphaCourse.id, path: docAlphaCourse.path, title: docAlphaCourse.title },
  ],
};

export const repoBeta: DocRepoView = {
  name: 'beta',
  title: 'Beta 学习笔记',
  description: '',
  provider: 'gitea',
  host: 'gitea.example.com',
  owner: 'study',
  repo: 'notes',
  folder: 'docs',
  sourceUrl: 'http://gitea.example.com/study/notes',
  ref: null,
  addedAt: T0 - 43_200_000,
  updatedAt: T0 - 3_600_000,
  lastSyncedAt: T0 - 3_600_000,
  lastCommit: null,
  syncError: null,
  category: null,
  autoRegisterTags: false,
  counts: {
    docs: 1,
    folders: 0,
    tags: 1,
  },
  folders: [],
  rootDocs: 1,
  files: [{ id: docBetaRoot.id, path: docBetaRoot.path, title: docBetaRoot.title }],
};

export const reposResponse: DocRepoListResponse = { items: [repoAlpha, repoBeta] };

export const tagMachineLearning: RepoTagView = {
  id: 'tag-ml',
  repoName: 'alpha',
  slug: '机器学习',
  name: '机器学习',
  color: '#4078f2',
  createdAt: T0 - 3_600_000,
  updatedAt: T0,
  deletedAt: null,
  docCount: 1,
};

export const tagExperiment: RepoTagView = {
  id: 'tag-exp',
  repoName: 'alpha',
  slug: '实验',
  name: '实验',
  color: '#c18401',
  createdAt: T0 - 3_600_000,
  updatedAt: T0,
  deletedAt: null,
  docCount: 1,
};

export const tagPaper: RepoTagView = {
  id: 'tag-paper',
  repoName: 'alpha',
  slug: '论文',
  name: '论文',
  color: null,
  createdAt: T0 - 3_600_000,
  updatedAt: T0,
  deletedAt: null,
  docCount: 1,
};

export const repoAlphaTags: RepoTagView[] = [tagMachineLearning, tagExperiment, tagPaper];

export const repoAlphaTagsResponse: RepoTagListResponse = { items: repoAlphaTags };

export const taxonomyHistoryFixture: TaxonomyHistoryResponse = {
  items: [
    {
      id: 'evt-tag-created',
      repoName: 'alpha',
      entityType: 'repo_tag',
      entityId: tagMachineLearning.id,
      action: 'repo_tag_created',
      summary: '创建标签「机器学习」',
      details: { name: '机器学习' },
      createdAt: T0,
    },
    {
      id: 'evt-category-assigned',
      repoName: 'alpha',
      entityType: 'repo',
      entityId: 'alpha',
      action: 'repo_category_assigned',
      summary: '仓库「Alpha 知识库」归入分类「科研仓库」',
      details: { categoryId: categoryResearch.id },
      createdAt: T0 - 60_000,
    },
  ],
};

export function makeListResponse(
  items: DocSummary[],
  options: { total?: number; page?: number; pageSize?: number; totalPages?: number } = {},
): DocListResponse {
  const total = options.total ?? items.length;
  const pageSize = options.pageSize ?? 20;
  return {
    items,
    total,
    page: options.page ?? 1,
    pageSize,
    totalPages: options.totalPages ?? Math.max(1, Math.ceil(total / pageSize)),
  };
}

export const searchFixture: SearchResponse = {
  query: '机器学习',
  mode: 'fts',
  items: [
    {
      id: docAlphaResearch.id,
      title: docAlphaResearch.title,
      tags: ['机器学习', '实验'],
      date: '2026-12-20',
      directory: 'alpha/research',
      snippet: '关于 <mark>机器学习</mark> 的实验记录与总结。',
      score: 1.25,
    },
  ],
  total: 1,
  page: 1,
  pageSize: 20,
  totalPages: 1,
  tookMs: 3,
};

export const statsFixture: DocStats = {
  totalDocs: 5,
  totalTags: 6,
  byDirectory: [
    { value: 'alpha', count: 1 },
    { value: 'alpha/course', count: 1 },
    { value: 'alpha/research', count: 1 },
    { value: 'alpha/research/notes', count: 1 },
    { value: 'beta', count: 1 },
  ],
  tags: [
    { value: '机器学习', count: 1 },
    { value: '线代', count: 1 },
    { value: '论文', count: 1 },
    { value: '实验', count: 1 },
    { value: '导览', count: 1 },
    { value: '指南', count: 1 },
  ],
  lastIndexedAt: T0,
  indexing: false,
  errors: [],
  repos: [
    { name: 'alpha', title: 'Alpha 知识库', docCount: 4 },
    { name: 'beta', title: 'Beta 学习笔记', docCount: 1 },
  ],
  dbSizeBytes: 45_568,
  fts: { tokenizer: 'trigram', minMatchLength: 3, fallback: 'like' },
};

export const indexStats: DocStats = {
  ...statsFixture,
  errors: [{ id: 'alpha/broken.md', error: 'frontmatter 解析失败：缺少闭合分隔符', failedAt: T0 }],
  byDirectory: statsFixture.byDirectory,
};
