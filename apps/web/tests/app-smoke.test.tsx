import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type {
  DocDetail,
  DocListResponse,
  DocStats,
  DocSummary,
  DockerStatus,
  HealthResponse,
  ProxyRouteView,
  ProxyRoutesResponse,
  ReindexResponse,
  SearchResponse,
} from '@devdock/shared';
import { createQueryClient } from '../src/api/query-client';
import { App } from '../src/app';
import { THEME_META_COLORS, THEME_STORAGE_KEY } from '../src/lib/theme';

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

interface MockResult {
  status?: number;
  body: unknown;
}

function jsonResponse(body: unknown, status: number): Response {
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
 * can assert the exact URLs/headers/bodies the console sends, and all responses
 * (including asset fetches) are fulfilled through the same helper.
 */
function installApi(responder: (request: CapturedRequest) => MockResult): CapturedRequest[] {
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

function renderApp(initialPath: string) {
  const queryClient = createQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function queryParam(url: string, key: string): string | null {
  return new URL(url, 'http://localhost').searchParams.get(key);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const T0 = new Date(2026, 11, 22, 9, 0, 0).getTime();

const healthFixture: HealthResponse = {
  status: 'ok',
  name: 'devdock',
  version: '0.2.0',
  uptimeSeconds: 125,
  timestamp: T0,
};

const summaryA: DocSummary = {
  id: 'sample/research/project-alpha.md',
  root: 'sample',
  path: 'research/project-alpha.md',
  directory: 'sample/research',
  title: '机器学习实验记录',
  category: 'research',
  tags: ['机器学习', '实验'],
  date: '2026-12-20',
  description: '记录实验过程与结论。',
  excerpt: '记录实验过程与结论。',
  size: 2048,
  mtimeMs: T0,
  indexedAt: T0,
};

const summaryB: DocSummary = {
  id: 'sample/course/线性代数.md',
  root: 'sample',
  path: 'course/线性代数.md',
  directory: 'sample/course',
  title: '线性代数课程笔记',
  category: 'course',
  tags: ['线代'],
  date: '2026-12-18',
  description: null,
  excerpt: '矩阵与向量空间。',
  size: 1200,
  mtimeMs: T0 - 60_000,
  indexedAt: T0 - 60_000,
};

const summaryC: DocSummary = {
  id: 'sample/研究/笔记.md',
  root: 'sample',
  path: '研究/笔记.md',
  directory: 'sample/研究',
  title: '科研笔记：中文路径',
  category: 'research',
  tags: ['机器学习', '实验'],
  date: '2026-12-20',
  description: '记录实验过程与结论。',
  excerpt: '记录实验过程与结论。',
  size: 900,
  mtimeMs: T0 - 120_000,
  indexedAt: T0 - 120_000,
};

const listFixture: DocListResponse = {
  items: [summaryA, summaryB],
  total: 2,
  page: 1,
  pageSize: 20,
  totalPages: 1,
};

const docsStats: DocStats = {
  totalDocs: 2,
  totalTags: 3,
  byCategory: { research: 1, course: 1, literature: 0, book: 0, other: 0 },
  byDirectory: [
    { value: 'sample/research', count: 1 },
    { value: 'sample/course', count: 1 },
  ],
  tags: [
    { value: '机器学习', count: 1 },
    { value: '线代', count: 1 },
    { value: '实验', count: 1 },
  ],
  lastIndexedAt: T0,
  watching: true,
  indexing: false,
  errors: [],
  roots: [{ name: 'sample', path: '/home/dev/docs/sample' }],
  dbSizeBytes: 20_480,
  fts: { tokenizer: 'trigram', minMatchLength: 3, fallback: 'like' },
};

const searchFixture: SearchResponse = {
  query: '机器学习',
  mode: 'fts',
  items: [
    {
      id: summaryA.id,
      title: summaryA.title,
      category: 'research',
      tags: ['机器学习', '实验'],
      date: '2026-12-20',
      directory: 'sample/research',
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

function makeDetail(base: DocSummary, html: string, toc: DocDetail['toc']): DocDetail {
  return {
    ...base,
    html,
    toc,
    frontmatter: {
      title: base.title,
      tags: base.tags,
      date: base.date,
      category: base.category,
      description: base.description,
    },
  };
}

const detailCourse = makeDetail(
  summaryB,
  '<h1 id="matrix">矩阵</h1><p>目标文档内容。</p><p><img src="/api/v1/assets/sample/other.png" alt="其它图"></p>',
  [{ id: 'matrix', text: '矩阵', level: 1 }],
);

const detailStudy = makeDetail(
  summaryC,
  [
    '<h1 id="intro">入门</h1>',
    '<p>正文内容，包含<strong>重点</strong>。</p>',
    '<h2 id="sec">实验章节</h2>',
    '<p>详见 <a href="/docs/sample/course/%E7%BA%BF%E6%80%A7%E4%BB%A3%E6%95%B0.md">线性代数课程笔记</a>。</p>',
    '<h2 id="结论">结论</h2>',
    '<p><img src="/api/v1/assets/sample/arch.png" alt="架构图"></p>',
  ].join(''),
  [
    { id: 'intro', text: '入门', level: 1 },
    { id: 'sec', text: '实验章节', level: 2 },
    { id: '结论', text: '结论', level: 2 },
  ],
);

const routeHealthy: ProxyRouteView = {
  id: 'route-1',
  name: 'gitea',
  host: 'gitea.localhost',
  prefix: '/gitea',
  upstreams: ['http://127.0.0.1:3000', 'http://127.0.0.1:3001'],
  stripPrefix: false,
  headers: { 'x-forwarded-user': 'admin' },
  healthCheck: {
    enabled: true,
    path: '/api/healthz',
    intervalMs: 5000,
    timeoutMs: 1000,
    failThreshold: 2,
    recoverThreshold: 2,
    removeUnhealthy: true,
  },
  enabled: true,
  createdAt: T0,
  updatedAt: T0,
  health: {
    upstreams: [
      {
        upstream: 'http://127.0.0.1:3000',
        status: 'healthy',
        consecutiveFailures: 0,
        consecutiveSuccesses: 3,
        lastCheckedAt: T0,
        lastLatencyMs: 12.4,
        lastError: null,
      },
      {
        upstream: 'http://127.0.0.1:3001',
        status: 'unhealthy',
        consecutiveFailures: 3,
        consecutiveSuccesses: 0,
        lastCheckedAt: T0,
        lastLatencyMs: null,
        lastError: 'connect ECONNREFUSED 127.0.0.1:3001',
      },
    ],
  },
};

const routesFixture: ProxyRoutesResponse = {
  items: [routeHealthy],
  gateway: { host: '127.0.0.1', port: 8080, baseUrl: 'http://127.0.0.1:8080' },
};

const statusFixture: DockerStatus = {
  environment: {
    dockerInstalled: true,
    daemonRunning: true,
    composeAvailable: true,
    permissionDenied: false,
    dockerVersion: '29.10.2',
    composeVersion: '5.8.1',
    message: null,
  },
  projectName: 'devdock',
  gitea: {
    service: 'gitea',
    state: 'running',
    health: 'healthy',
    statusText: 'Up 3 minutes (healthy)',
    image: 'gitea/gitea:1.26',
    containerId: 'abcdef1234567890',
    startedAt: new Date(2026, 11, 22, 9, 0, 0).toISOString(),
    exitCode: null,
  },
  runner: {
    service: 'runner',
    state: 'running',
    health: 'none',
    statusText: 'Up 2 minutes',
    image: 'gitea/act_runner:latest',
    containerId: 'fedcba0987654321',
    startedAt: null,
    exitCode: null,
  },
  endpoints: {
    controlUrl: 'http://127.0.0.1:3001',
    gatewayUrl: 'http://127.0.0.1:8080',
    giteaUrl: 'http://gitea.localhost:8080',
    giteaSsh: { host: 'localhost', port: 2222 },
    proxyMode: 'subdomain',
  },
  dockerJobs: true,
};

const indexStats: DocStats = {
  ...docsStats,
  totalDocs: 3,
  totalTags: 5,
  byCategory: { research: 2, course: 1, literature: 0, book: 0, other: 0 },
  errors: [{ id: 'sample/broken.md', error: 'frontmatter 解析失败：缺少闭合分隔符', failedAt: T0 }],
  roots: [{ name: 'sample', path: '/home/dev/docs/sample' }],
  dbSizeBytes: 45_568,
};

const reindexResult: ReindexResponse = {
  indexed: 2,
  unchanged: 1,
  removed: 0,
  errors: [],
  total: 3,
  durationMs: 42,
  completedAt: T0 + 60_000,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('文档库 `/`', () => {
  it('shows the paginated list, debounces non-empty search into FTS results with safe highlight, and never searches empty input', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/stats') return { body: docsStats };
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?'))
        return { body: listFixture };
      if (request.method === 'GET' && request.url.startsWith('/api/v1/search?'))
        return { body: searchFixture };
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', message: `unexpected ${request.method} ${request.url}` },
        },
      };
    });

    renderApp('/');

    expect(await screen.findByRole('heading', { level: 1, name: '文档库' })).toBeTruthy();
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();
    expect(screen.getByText('线性代数课程笔记')).toBeTruthy();
    await waitFor(() => {
      const allTab = screen.getByRole('tab', { name: /全部/ });
      expect(within(allTab).getByText('2')).toBeTruthy();
    });

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/docs?page=1&pageSize=20')).toBe(
        true,
      );
    });
    // An empty query must never call the search endpoint.
    expect(requests.some((request) => request.url.startsWith('/api/v1/search'))).toBe(false);

    // Category tab filtering adds the category parameter and resets the page.
    fireEvent.click(screen.getByRole('tab', { name: /科研项目/ }));
    await waitFor(
      () => {
        expect(
          requests.some(
            (request) =>
              request.url.startsWith('/api/v1/docs?') &&
              queryParam(request.url, 'category') === 'research',
          ),
        ).toBe(true);
      },
      { timeout: 3000 },
    );

    // Typing triggers a debounced search request (250ms) and shows the server snippet.
    fireEvent.change(screen.getByLabelText('搜索文档'), { target: { value: '机器学习' } });
    await waitFor(
      () => {
        expect(requests.some((request) => request.url.startsWith('/api/v1/search?'))).toBe(true);
      },
      { timeout: 3000 },
    );
    const searchRequest = requests.find((request) => request.url.startsWith('/api/v1/search?'));
    expect(queryParam(searchRequest?.url ?? '', 'q')).toBe('机器学习');
    expect(queryParam(searchRequest?.url ?? '', 'category')).toBe('research');
    expect(queryParam(searchRequest?.url ?? '', 'page')).toBe('1');

    const snippet = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('.doc-card-snippet');
      expect(element).not.toBeNull();
      return element;
    });
    expect(snippet?.innerHTML).toContain('<mark>机器学习</mark>');
    expect(await screen.findByText(/FTS5 · trigram/)).toBeTruthy();
    await waitFor(() => {
      expect(document.querySelectorAll('.doc-card')).toHaveLength(1);
    });

    // Clearing the search box returns to the list and does not re-query /search.
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    await waitFor(
      () => {
        expect(document.querySelectorAll('.doc-card')).toHaveLength(2);
      },
      { timeout: 3000 },
    );
    expect(requests.filter((request) => request.url.startsWith('/api/v1/search?')).length).toBe(1);
  });
});

describe('文档详情 `/docs/*`', () => {
  it('decodes + re-encodes Chinese doc ids, renders sanitized HTML/TOC, and intercepts internal /docs links via React Router', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/sample/%E7%A0%94%E7%A9%B6/%E7%AC%94%E8%AE%B0.md') {
        return { body: detailStudy };
      }
      if (request.url === '/api/v1/docs/sample/course/%E7%BA%BF%E6%80%A7%E4%BB%A3%E6%95%B0.md') {
        return { body: detailCourse };
      }
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp(`/docs/sample/${encodeURIComponent('研究')}/${encodeURIComponent('笔记')}.md`);

    expect(
      await screen.findByRole('heading', { level: 1, name: '科研笔记：中文路径' }),
    ).toBeTruthy();
    const detailRequest = requests.find((request) =>
      request.url.startsWith('/api/v1/docs/sample/'),
    );
    expect(detailRequest?.url).toBe('/api/v1/docs/sample/%E7%A0%94%E7%A9%B6/%E7%AC%94%E8%AE%B0.md');
    expect(document.querySelector('.markdown-body h2#sec')?.textContent).toBe('实验章节');
    expect(document.querySelector('.markdown-body strong')?.textContent).toBe('重点');

    const tocLinks = screen.getAllByRole('link', { name: '实验章节' });
    expect(tocLinks.length).toBeGreaterThan(0);
    expect(tocLinks[0]?.getAttribute('href')).toBe('#sec');
    expect(screen.getAllByRole('link', { name: '结论' })[0]?.getAttribute('href')).toBe(
      '#%E7%BB%93%E8%AE%BA',
    );

    // Without an API token local images keep their original src and no asset fetch occurs.
    const image = document.querySelector<HTMLImageElement>('.markdown-body img');
    expect(image?.getAttribute('src')).toBe('/api/v1/assets/sample/arch.png');
    expect(requests.some((request) => request.url.includes('/api/v1/assets/'))).toBe(false);

    // Markdown links rewritten by the server to /docs/... are handled by the SPA router.
    const internalLink = screen.getByRole('link', { name: '线性代数课程笔记' });
    fireEvent.click(internalLink);
    expect(await screen.findByRole('heading', { level: 1, name: '线性代数课程笔记' })).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.url === '/api/v1/docs/sample/course/%E7%BA%BF%E6%80%A7%E4%BB%A3%E6%95%B0.md',
        ),
      ).toBe(true);
    });
    expect(document.querySelector('.markdown-body h1#matrix')?.textContent).toBe('矩阵');
  });

  it('loads local document images with x-api-token and swaps them to object URLs when a token is configured', async () => {
    window.localStorage.setItem('devdock.apiToken', 'test-token');
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/sample/%E7%A0%94%E7%A9%B6/%E7%AC%94%E8%AE%B0.md') {
        return { body: detailStudy };
      }
      if (request.url === '/api/v1/assets/sample/arch.png') return { body: { asset: 'png-bytes' } };
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp(`/docs/sample/${encodeURIComponent('研究')}/${encodeURIComponent('笔记')}.md`);
    expect(
      await screen.findByRole('heading', { level: 1, name: '科研笔记：中文路径' }),
    ).toBeTruthy();

    await waitFor(() => {
      const image = document.querySelector<HTMLImageElement>('.markdown-body img');
      expect(image?.getAttribute('src')).toBe('blob:mock-url');
    });
    const assetRequest = requests.find(
      (request) => request.url === '/api/v1/assets/sample/arch.png',
    );
    expect(assetRequest).toBeDefined();
    expect(assetRequest?.headers['x-api-token']).toBe('test-token');
    const image = document.querySelector<HTMLImageElement>('.markdown-body img');
    expect(image?.classList.contains('doc-image--loading')).toBe(false);
  });

  it('shows a friendly 404 state for missing documents without retrying', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/sample/missing.md') {
        return {
          status: 404,
          body: {
            error: { code: 'DOC_NOT_FOUND', message: '文档不存在', requestId: 'req-404' },
          },
        };
      }
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/docs/sample/missing.md');

    expect(await screen.findByRole('heading', { name: '没有找到这篇文档' })).toBeTruthy();
    expect(screen.getByText('sample/missing.md')).toBeTruthy();
    expect(screen.getByText(/404 · DOCUMENT NOT FOUND/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /返回文档库/ }).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(
        requests.filter((request) => request.url === '/api/v1/docs/sample/missing.md'),
      ).toHaveLength(1);
    });
    // The 404 view stays friendly and offers recovery actions.
    expect(screen.getByRole('link', { name: /前往索引管理/ })).toBeTruthy();
  });
});

describe('代理路由 `/routes`', () => {
  const defaultHealthCheck = {
    enabled: true,
    path: '/',
    intervalMs: 15000,
    timeoutMs: 3000,
    failThreshold: 3,
    recoverThreshold: 2,
    removeUnhealthy: true,
  };

  it('renders gateway + health states, validates the create form client-side, then creates a route and shows a notice', async () => {
    const createdRoute: ProxyRouteView = {
      ...routeHealthy,
      id: 'route-2',
      name: 'docs-api',
      host: 'docs.localhost',
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4000'],
      headers: {},
      healthCheck: defaultHealthCheck,
      health: {
        upstreams: [
          {
            upstream: 'http://127.0.0.1:4000',
            status: 'unknown',
            consecutiveFailures: 0,
            consecutiveSuccesses: 0,
            lastCheckedAt: null,
            lastLatencyMs: null,
            lastError: null,
          },
        ],
      },
    };
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/proxy/routes')
        return { body: routesFixture };
      if (request.method === 'POST' && request.url === '/api/v1/proxy/routes') {
        return { status: 201, body: createdRoute };
      }
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', message: `unexpected ${request.method} ${request.url}` },
        },
      };
    });

    renderApp('/routes');

    expect(await screen.findByRole('heading', { level: 1, name: '代理路由' })).toBeTruthy();
    expect(await screen.findByText('http://127.0.0.1:8080')).toBeTruthy();
    expect(await screen.findByText('gitea')).toBeTruthy();
    expect(screen.getByText('connect ECONNREFUSED 127.0.0.1:3001')).toBeTruthy();
    expect(screen.getByText(/12 ms/)).toBeTruthy();
    expect(screen.getAllByText('健康').length).toBeGreaterThan(0);
    expect(screen.getByText('异常')).toBeTruthy();
    expect(screen.getByText('x-forwarded-user')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /新建路由/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '新建代理路由' })).toBeTruthy();

    // Submitting the empty form surfaces client-side errors and never calls the API.
    fireEvent.click(within(dialog).getByRole('button', { name: /创建路由/ }));
    expect(await within(dialog).findByText('请填写路由名称')).toBeTruthy();
    expect(await within(dialog).findByText('至少填写一个 upstream 地址')).toBeTruthy();
    expect(requests.some((request) => request.method === 'POST')).toBe(false);

    fireEvent.change(within(dialog).getByLabelText(/路由名称/), { target: { value: 'docs-api' } });
    fireEvent.change(within(dialog).getByLabelText(/Host/), {
      target: { value: 'Docs.LocalHost' },
    });
    fireEvent.change(within(dialog).getByLabelText(/^路径前缀/), { target: { value: '/docs/' } });
    fireEvent.change(within(dialog).getByLabelText('上游地址 1'), {
      target: { value: 'http://127.0.0.1:4000/' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /创建路由/ }));

    await waitFor(() => {
      expect(requests.some((request) => request.method === 'POST')).toBe(true);
    });
    const postRequest = requests.find((request) => request.method === 'POST');
    expect(postRequest?.url).toBe('/api/v1/proxy/routes');
    expect(postRequest?.body).toEqual({
      name: 'docs-api',
      host: 'docs.localhost',
      prefix: '/docs',
      upstreams: ['http://127.0.0.1:4000'],
      stripPrefix: false,
      headers: {},
      healthCheck: defaultHealthCheck,
      enabled: true,
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(await screen.findByText(/已创建，网关已热生效/)).toBeTruthy();
  });

  it('maps a 409 conflict back to the name field and keeps the dialog open', async () => {
    installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/proxy/routes') {
        return { body: { items: [], gateway: routesFixture.gateway } };
      }
      if (request.method === 'POST' && request.url === '/api/v1/proxy/routes') {
        return {
          status: 409,
          body: {
            error: {
              code: 'ROUTE_NAME_CONFLICT',
              message: '路由名称「gitea」已存在',
              details: { fields: { name: '名称重复' } },
              requestId: 'req-409',
            },
          },
        };
      }
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/routes');
    expect(await screen.findByText('还没有代理路由')).toBeTruthy();

    const newButtons = screen.getAllByRole('button', { name: /新建路由/ });
    const newButton = newButtons[0];
    if (newButton) {
      fireEvent.click(newButton);
    }
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/路由名称/), { target: { value: 'gitea' } });
    fireEvent.change(within(dialog).getByLabelText('上游地址 1'), {
      target: { value: 'http://127.0.0.1:3000' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /创建路由/ }));

    expect(await within(dialog).findByText('路由名称「gitea」已存在')).toBeTruthy();
    expect(await within(dialog).findByText('名称重复')).toBeTruthy();
    expect(within(dialog).getByText('路由名称冲突')).toBeTruthy();
    expect(within(dialog).getByText(/req-409/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('服务 `/services`', () => {
  it('renders environment/containers/endpoints/logs, switches log service, and surfaces Docker action errors inside the confirm dialog', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docker/status')
        return { body: statusFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docker/logs?service=gitea&tail=60') {
        return {
          body: {
            service: 'gitea',
            logs: '\u001b[32mGitea ready\u001b[0m\r\nListening on :3000',
            tail: 60,
          },
        };
      }
      if (
        request.method === 'GET' &&
        request.url === '/api/v1/docker/logs?service=runner&tail=60'
      ) {
        return { body: { service: 'runner', logs: 'Runner registered', tail: 60 } };
      }
      if (request.method === 'POST' && request.url === '/api/v1/docker/up') {
        return {
          status: 503,
          body: {
            error: {
              code: 'DOCKER_UNAVAILABLE',
              message: 'Docker daemon 未运行',
              details: { hint: '请先启动 Docker' },
              requestId: 'req-docker',
            },
          },
        };
      }
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', message: `unexpected ${request.method} ${request.url}` },
        },
      };
    });

    renderApp('/services');

    expect(await screen.findByRole('heading', { level: 1, name: '服务' })).toBeTruthy();
    expect(await screen.findByText('环境就绪')).toBeTruthy();
    expect(screen.getByText('v29.10.2')).toBeTruthy();
    expect(screen.getByText('v5.8.1')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Gitea' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Runner' })).toBeTruthy();
    expect(screen.getByText('Up 3 minutes (healthy)')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /打开 Gitea/ }).length).toBeGreaterThan(0);
    for (const link of screen.getAllByRole('link', { name: /打开 Gitea/ })) {
      expect(link.getAttribute('href')).toBe('http://gitea.localhost:8080');
    }
    expect(screen.getByText('http://127.0.0.1:3001')).toBeTruthy();

    await waitFor(() => {
      const logs = document.querySelector('.logs-view');
      expect(logs?.textContent).toContain('Gitea ready');
    });
    const giteaLogs = document.querySelector('.logs-view')?.textContent ?? '';
    expect(giteaLogs).not.toContain('\u001b');
    expect(giteaLogs).toContain('Listening on :3000');

    fireEvent.click(screen.getByRole('tab', { name: 'Runner' }));
    await waitFor(() => {
      expect(document.querySelector('.logs-view')?.textContent).toContain('Runner registered');
    });
    expect(
      requests.some((request) => request.url === '/api/v1/docker/logs?service=runner&tail=60'),
    ).toBe(true);

    // Stop requires confirmation; cancelling closes the dialog without calling the API.
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '停止服务' })).toBeTruthy();
    expect(within(dialog).getByText(/数据卷会保留/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(requests.some((request) => request.url === '/api/v1/docker/down')).toBe(false);

    // Up failure keeps the dialog open and renders message + hint + request id.
    fireEvent.click(screen.getByRole('button', { name: '启动服务' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '启动服务' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '启动服务' }));
    expect(await within(dialog).findByText('操作失败')).toBeTruthy();
    expect(within(dialog).getByText('Docker daemon 未运行')).toBeTruthy();
    expect(within(dialog).getByText('请先启动 Docker')).toBeTruthy();
    expect(within(dialog).getByText(/DOCKER_UNAVAILABLE/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(
      requests.some((request) => request.method === 'POST' && request.url === '/api/v1/docker/up'),
    ).toBe(true);
  });
});

describe('索引 `/index`', () => {
  it('renders stats/errors/roots/FTS explainer and rebuilds the index, invalidating stats', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/stats')
        return { body: indexStats };
      if (request.method === 'POST' && request.url === '/api/v1/docs/reindex') {
        return { body: reindexResult };
      }
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', message: `unexpected ${request.method} ${request.url}` },
        },
      };
    });

    renderApp('/index');

    expect(await screen.findByRole('heading', { level: 1, name: '索引与检索' })).toBeTruthy();
    expect(await screen.findByText('frontmatter 解析失败：缺少闭合分隔符')).toBeTruthy();
    expect(screen.getByText('sample/broken.md')).toBeTruthy();
    expect(screen.getByText('1 个错误')).toBeTruthy();
    expect(screen.getByText('/home/dev/docs/sample')).toBeTruthy();
    expect(screen.getAllByText(/FTS5/).length).toBeGreaterThan(0);
    expect(screen.getByText(/LIKE 回退扫描/)).toBeTruthy();

    const statsBefore = requests.filter((request) => request.url === '/api/v1/docs/stats').length;
    fireEvent.click(screen.getByRole('button', { name: /重建索引/ }));
    await waitFor(() => {
      expect(
        requests.some(
          (request) => request.method === 'POST' && request.url === '/api/v1/docs/reindex',
        ),
      ).toBe(true);
    });
    const reindexRequest = requests.find(
      (request) => request.method === 'POST' && request.url === '/api/v1/docs/reindex',
    );
    expect(reindexRequest?.body).toEqual({});

    expect(await screen.findByRole('heading', { name: '索引重建完成' })).toBeTruthy();
    expect(screen.getByText(/耗时 42 ms/)).toBeTruthy();
    expect(screen.getByText('新增 / 更新')).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.filter((request) => request.url === '/api/v1/docs/stats').length,
      ).toBeGreaterThan(statsBefore);
    });
  });

  it('surfaces a reindex failure without showing a success result', async () => {
    installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/stats')
        return { body: indexStats };
      if (request.method === 'POST' && request.url === '/api/v1/docs/reindex') {
        return {
          status: 500,
          body: {
            error: { code: 'INDEX_FAILED', message: '索引器内部错误', requestId: 'req-500' },
          },
        };
      }
      return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'not found' } } };
    });

    renderApp('/index');
    expect(await screen.findByRole('heading', { level: 1, name: '索引与检索' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重建索引/ }));
    expect(await screen.findByText('重建索引失败')).toBeTruthy();
    expect(screen.getByText('索引器内部错误')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '索引重建完成' })).toBeNull();
  });
});

describe('主题切换（顶部栏集成）', () => {
  it('exposes one accessible theme switch in the topbar and applies dark/light choices to the document', async () => {
    installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/stats') return { body: docsStats };
      if (request.method === 'GET' && request.url.startsWith('/api/v1/docs?')) {
        return { body: listFixture };
      }
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', message: `unexpected ${request.method} ${request.url}` },
        },
      };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: '文档库' })).toBeTruthy();

    // Exactly one theme group (desktop + mobile share the same topbar control).
    const groups = screen.getAllByRole('group', { name: '主题模式' });
    expect(groups).toHaveLength(1);
    const group = groups[0];
    if (!group) {
      throw new Error('theme switch group missing');
    }
    expect(within(group).getAllByRole('button')).toHaveLength(3);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-theme-preference')).toBe('system');

    const darkButton = within(group).getByRole('button', { name: '深色模式' });
    fireEvent.click(darkButton);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme-preference')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(darkButton.getAttribute('aria-pressed')).toBe('true');
    expect(
      document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.getAttribute('content'),
    ).toBe(THEME_META_COLORS.dark);
    // The page content is still rendered under the dark theme (no reload / crash).
    expect(await screen.findByText('机器学习实验记录')).toBeTruthy();

    const lightButton = within(group).getByRole('button', { name: '浅色模式' });
    fireEvent.click(lightButton);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-theme-preference')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(lightButton.getAttribute('aria-pressed')).toBe('true');
    expect(
      document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.getAttribute('content'),
    ).toBe(THEME_META_COLORS.light);

    fireEvent.click(within(group).getByRole('button', { name: '跟随系统' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-theme-preference')).toBe('system');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
  });
});
