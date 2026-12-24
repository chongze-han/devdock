import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type {
  DocDetail,
  DocSummary,
  ProxyRouteView,
  ProxyRoutesResponse,
  ReindexResponse,
} from '@shared/index.js';
import { THEME_META_COLORS, THEME_STORAGE_KEY } from '@client/lib/theme';
import {
  docAlphaCourse,
  errorBody,
  healthFixture,
  indexStats,
  installApi,
  queryParam,
  renderApp,
  repoCategoriesResponse,
  reposResponse,
  searchFixture,
  statsFixture,
  T0,
  type CapturedRequest,
} from './test-utils';

function makeDetail(base: DocSummary, html: string, toc: DocDetail['toc']): DocDetail {
  return {
    ...base,
    html,
    toc,
    frontmatter: {
      title: base.title,
      tags: base.tags,
      date: base.date,
      description: base.description,
    },
  };
}

const docChinesePath: DocSummary = {
  id: 'alpha/研究/笔记.md',
  root: 'alpha',
  path: '研究/笔记.md',
  directory: 'alpha/研究',
  title: '科研笔记：中文路径',
  tags: ['机器学习', '实验'],
  date: '2026-12-20',
  description: '记录实验过程与结论。',
  excerpt: '记录实验过程与结论。',
  size: 900,
  mtimeMs: T0 - 120_000,
  indexedAt: T0 - 120_000,
};

const detailStudy = makeDetail(
  docChinesePath,
  [
    '<h1 id="intro">入门</h1>',
    '<p>正文内容，包含<strong>重点</strong>。</p>',
    '<h2 id="sec">实验章节</h2>',
    '<p>详见 <a href="/docs/alpha/course/linear-algebra.md">线性代数课程笔记</a>。</p>',
    '<h2 id="结论">结论</h2>',
    '<p><img src="/api/v1/assets/alpha/arch.png" alt="架构图"></p>',
  ].join(''),
  [
    { id: 'intro', text: '入门', level: 1 },
    { id: 'sec', text: '实验章节', level: 2 },
    { id: '结论', text: '结论', level: 2 },
  ],
);

const detailCourse = makeDetail(
  docAlphaCourse,
  '<h1 id="matrix">矩阵</h1><p>目标文档内容。</p><p><img src="/api/v1/assets/alpha/other.png" alt="其它图"></p>',
  [{ id: 'matrix', text: '矩阵', level: 1 }],
);

const detailStudyPath = `/docs/alpha/${encodeURIComponent('研究')}/${encodeURIComponent('笔记')}.md`;
const detailStudyApiPath = `/api/v1/docs/alpha/${encodeURIComponent('研究')}/${encodeURIComponent('笔记')}.md`;

const routeHealthy: ProxyRouteView = {
  id: 'route-1',
  name: 'dashboard',
  host: 'dashboard.localhost',
  prefix: '/dashboard',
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

const reindexResult: ReindexResponse = {
  indexed: 3,
  unchanged: 1,
  removed: 0,
  errors: [],
  total: 4,
  durationMs: 42,
  completedAt: T0,
};

describe('文档库 `/`（仓库卡片 + 搜索结果）', () => {
  it('shows repository cards by default, switches to highlighted document rows for search, and restores cards when cleared', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      if (request.url.startsWith('/api/v1/search?')) return { body: searchFixture };
      if (request.url.startsWith('/api/v1/docs?')) {
        return { body: { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 } };
      }
      return { status: 404, body: errorBody('NOT_FOUND', `unexpected ${request.url}`) };
    });

    renderApp('/');

    expect(await screen.findByRole('heading', { level: 1, name: '文档库' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Beta 学习笔记' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: '添加仓库' })).toBeTruthy();

    // Default view = one card per repository, never per-document cards or /docs list calls.
    expect(document.querySelectorAll('.repo-card')).toHaveLength(2);
    expect(document.querySelectorAll('.doc-row')).toHaveLength(0);
    expect(screen.queryByText('机器学习实验记录')).toBeNull();
    expect(requestCount(requests, '/api/v1/docs?')).toBe(0);
    expect(requests.some((request) => request.url.startsWith('/api/v1/search'))).toBe(false);
    expect(screen.getAllByText('GitHub').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Gitea').length).toBeGreaterThan(0);
    expect(document.querySelector('.repo-card .repo-category-badge')?.textContent).toContain(
      '科研仓库',
    );
    expect(
      document.querySelectorAll('.repo-card .repo-category-badge--none').length,
    ).toBeGreaterThan(0);
    expect(screen.getByText('acme/alpha-docs')).toBeTruthy();
    expect(screen.getByText('study/notes')).toBeTruthy();
    expect(screen.getAllByText('docs').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/最近同步/).length).toBeGreaterThanOrEqual(2);
    // Top-level folder preview chips deep-link into the repository folder workspace.
    const researchChip = document.querySelector<HTMLAnchorElement>(
      '.repo-folder-chip[href="/repos/alpha?folder=research"]',
    );
    expect(researchChip).not.toBeNull();
    expect(researchChip?.textContent).toContain('research');
    expect(researchChip?.textContent).toContain('2');
    expect(
      document.querySelector<HTMLAnchorElement>('.repo-folder-chip[href="/repos/alpha"]'),
    ).not.toBeNull();
    expect(document.querySelectorAll('.repo-card .repo-folder-chip')).toHaveLength(4);

    // Typing triggers a debounced document-level search with server-highlighted snippets.
    fireEvent.change(screen.getByLabelText('搜索文档'), { target: { value: '机器学习' } });
    await waitFor(
      () => {
        expect(requests.some((request) => request.url.startsWith('/api/v1/search?'))).toBe(true);
      },
      { timeout: 3000 },
    );
    const searchRequest = requests.find((request) => request.url.startsWith('/api/v1/search?'));
    expect(queryParam(searchRequest?.url ?? '', 'q')).toBe('机器学习');
    expect(queryParam(searchRequest?.url ?? '', 'page')).toBe('1');
    expect(queryParam(searchRequest?.url ?? '', 'pageSize')).toBe('20');
    expect(queryParam(searchRequest?.url ?? '', 'repo')).toBeNull();

    await waitFor(() => {
      expect(document.querySelectorAll('.doc-row')).toHaveLength(1);
    });
    expect(document.querySelectorAll('.repo-card')).toHaveLength(0);
    const snippet = document.querySelector<HTMLElement>('.doc-row-snippet');
    expect(snippet?.innerHTML).toContain('<mark>机器学习</mark>');
    expect(screen.getByText(/FTS5 · trigram/)).toBeTruthy();
    expect(screen.getByText('Alpha 知识库')).toBeTruthy();
    expect(screen.getByRole('link', { name: /机器学习实验记录/ }).getAttribute('href')).toBe(
      '/docs/alpha/research/project-alpha.md',
    );
    // Old document-level category labels are gone; document tags remain.
    expect(screen.queryByText('科研项目')).toBeNull();
    expect(screen.queryByText('文献库')).toBeNull();
    expect(screen.getByText('#机器学习')).toBeTruthy();

    // Clearing the search restores the repository cards without another /search request.
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    await waitFor(
      () => {
        expect(document.querySelectorAll('.repo-card')).toHaveLength(2);
      },
      { timeout: 3000 },
    );
    expect(document.querySelectorAll('.doc-row')).toHaveLength(0);
    expect(requests.filter((request) => request.url.startsWith('/api/v1/search?')).length).toBe(1);
  });
});

describe('文档详情 `/docs/*`', () => {
  it('decodes + re-encodes Chinese doc ids, renders sanitized HTML/TOC, links back to the repo folder and intercepts internal /docs links via React Router', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === detailStudyApiPath) return { body: detailStudy };
      if (request.url === '/api/v1/docs/alpha/course/linear-algebra.md') {
        return { body: detailCourse };
      }
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
    });

    renderApp(detailStudyPath);

    expect(
      await screen.findByRole('heading', { level: 1, name: '科研笔记：中文路径' }),
    ).toBeTruthy();
    const detailRequest = requests.find((request) => request.url.startsWith('/api/v1/docs/alpha/'));
    expect(detailRequest?.url).toBe(detailStudyApiPath);
    expect(document.querySelector('.markdown-body h2#sec')?.textContent).toBe('实验章节');
    expect(document.querySelector('.markdown-body strong')?.textContent).toBe('重点');
    // Retired document categories are not shown in the reader header/footer/info card.
    expect(screen.queryByText('分类')).toBeNull();
    expect(screen.queryByText('科研项目')).toBeNull();
    expect(document.querySelector('.doc-info-list')?.textContent).not.toContain('分类');

    const tocLinks = screen.getAllByRole('link', { name: '实验章节' });
    expect(tocLinks.length).toBeGreaterThan(0);
    expect(tocLinks[0]?.getAttribute('href')).toBe('#sec');
    expect(screen.getAllByRole('link', { name: '结论' })[0]?.getAttribute('href')).toBe(
      '#%E7%BB%93%E8%AE%BA',
    );

    // The reader keeps the existing back-to-library link and adds a repo/folder-aware link.
    expect(screen.getAllByRole('link', { name: /返回文档库/ })[0]?.getAttribute('href')).toBe('/');
    const repoBackLinks = screen.getAllByRole('link', { name: /返回仓库/ });
    expect(repoBackLinks[0]?.getAttribute('href')).toBe(
      `/repos/alpha?folder=${encodeURIComponent('研究')}`,
    );

    // Without an API token local images keep their original src and no asset fetch occurs.
    const image = document.querySelector<HTMLImageElement>('.markdown-body img');
    expect(image?.getAttribute('src')).toBe('/api/v1/assets/alpha/arch.png');
    expect(requests.some((request) => request.url.includes('/api/v1/assets/'))).toBe(false);

    // Markdown links rewritten by the server to /docs/... are handled by the SPA router.
    const internalLink = screen.getByRole('link', { name: '线性代数课程笔记' });
    fireEvent.click(internalLink);
    expect(await screen.findByRole('heading', { level: 1, name: '线性代数课程笔记' })).toBeTruthy();
    await waitFor(() => {
      expect(
        requests.some((request) => request.url === '/api/v1/docs/alpha/course/linear-algebra.md'),
      ).toBe(true);
    });
    expect(document.querySelector('.markdown-body h1#matrix')?.textContent).toBe('矩阵');
  });

  it('opens collapsed callout details when jumping to a heading from the TOC', async () => {
    installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/alpha/folded.md') {
        return {
          body: makeDetail(
            {
              ...docChinesePath,
              id: 'alpha/folded.md',
              path: 'folded.md',
              directory: 'alpha',
              title: '折叠测试',
            },
            '<h1 id="folded-doc">折叠文档</h1><details class="callout callout-note"><summary>提示</summary><h2 id="folded-heading">折叠内标题</h2><p>隐藏内容</p></details>',
            [
              { id: 'folded-doc', text: '折叠文档', level: 1 },
              { id: 'folded-heading', text: '折叠内标题', level: 2 },
            ],
          ),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
    });

    renderApp('/docs/alpha/folded.md');

    expect(await screen.findByRole('heading', { level: 1, name: '折叠测试' })).toBeTruthy();
    expect(document.querySelector('details.callout')?.hasAttribute('open')).toBe(false);
    const tocLink = screen.getAllByRole('link', { name: '折叠内标题' })[0];
    expect(tocLink).toBeDefined();
    if (tocLink) {
      fireEvent.click(tocLink);
    }
    await waitFor(() => {
      expect(document.querySelector('details.callout')?.hasAttribute('open')).toBe(true);
    });
  });

  it('loads local document images with x-api-token and swaps them to object URLs when a token is configured', async () => {
    window.localStorage.setItem('sciwork.apiToken', 'test-token');
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === detailStudyApiPath) return { body: detailStudy };
      if (request.url === '/api/v1/assets/alpha/arch.png') return { body: { asset: 'png-bytes' } };
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
    });

    renderApp(detailStudyPath);
    expect(
      await screen.findByRole('heading', { level: 1, name: '科研笔记：中文路径' }),
    ).toBeTruthy();

    await waitFor(() => {
      const image = document.querySelector<HTMLImageElement>('.markdown-body img');
      expect(image?.getAttribute('src')).toBe('blob:mock-url');
    });
    const assetRequest = requests.find(
      (request) => request.url === '/api/v1/assets/alpha/arch.png',
    );
    expect(assetRequest).toBeDefined();
    expect(assetRequest?.headers['x-api-token']).toBe('test-token');
    const image = document.querySelector<HTMLImageElement>('.markdown-body img');
    expect(image?.classList.contains('doc-image--loading')).toBe(false);
  });

  it('shows a friendly 404 state for missing documents without retrying', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/alpha/missing.md') {
        return {
          status: 404,
          body: errorBody('DOC_NOT_FOUND', '文档不存在', undefined),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
    });

    renderApp('/docs/alpha/missing.md');

    expect(await screen.findByRole('heading', { name: '没有找到这篇文档' })).toBeTruthy();
    expect(screen.getByText('alpha/missing.md')).toBeTruthy();
    expect(screen.getByText(/404 · DOCUMENT NOT FOUND/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /返回文档库/ }).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(
        requests.filter((request) => request.url === '/api/v1/docs/alpha/missing.md'),
      ).toHaveLength(1);
    });
    expect(screen.getByRole('link', { name: /前往索引管理/ })).toBeTruthy();
  });

  it('renders inline KaTeX and display math-block HTML from the API without stripping it', async () => {
    const mathDoc: DocSummary = {
      ...docChinesePath,
      id: 'alpha/math/formula.md',
      path: 'math/formula.md',
      directory: 'alpha/math',
      title: '公式渲染',
      excerpt: '质能方程 E = mc^2',
    };
    const mathHtml = [
      '<h1 id="math">公式渲染</h1>',
      '<p>质能方程 <span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mi>E</mi><mo>=</mo><mi>m</mi></mrow><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="mord mathnormal">E</span></span></span> 结束。</p>',
      '<span class="math-block"><span class="katex-display"><span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics><mrow><mi>a</mi></mrow></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="mord mathnormal">a</span></span></span></span></span>',
    ].join('');
    installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.url === '/api/v1/docs/alpha/math/formula.md') {
        return {
          body: makeDetail(mathDoc, mathHtml, [{ id: 'math', text: '公式渲染', level: 1 }]),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
    });

    renderApp('/docs/alpha/math/formula.md');

    expect(
      (await screen.findAllByRole('heading', { level: 1, name: '公式渲染' })).length,
    ).toBeGreaterThan(0);
    expect(document.querySelectorAll('.markdown-body .katex').length).toBe(2);
    expect(document.querySelector('.markdown-body .math-block .katex-display')).toBeTruthy();
    expect(
      document.querySelector('.markdown-body math[display="block"]')?.getAttribute('display'),
    ).toBe('block');
    expect(document.querySelector('.markdown-body annotation')?.textContent).toBe('E = mc^2');
    expect(document.querySelector('.markdown-body')?.textContent).not.toContain('sciworkmath');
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
        body: errorBody('NOT_FOUND', `unexpected ${request.method} ${request.url}`),
      };
    });

    renderApp('/routes');

    expect(await screen.findByRole('heading', { level: 1, name: '代理路由' })).toBeTruthy();
    expect(await screen.findByText('http://127.0.0.1:8080')).toBeTruthy();
    expect(await screen.findByText('dashboard')).toBeTruthy();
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
          body: errorBody(
            'ROUTE_NAME_CONFLICT',
            '路由名称「dashboard」已存在',
            { fields: { name: '名称重复' } },
            'req-409',
          ),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
    });

    renderApp('/routes');
    expect(await screen.findByText('还没有代理路由')).toBeTruthy();

    const newButtons = screen.getAllByRole('button', { name: /新建路由/ });
    const newButton = newButtons[0];
    if (newButton) {
      fireEvent.click(newButton);
    }
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/路由名称/), { target: { value: 'dashboard' } });
    fireEvent.change(within(dialog).getByLabelText('上游地址 1'), {
      target: { value: 'http://127.0.0.1:3000' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /创建路由/ }));

    expect(await within(dialog).findByText('路由名称「dashboard」已存在')).toBeTruthy();
    expect(await within(dialog).findByText('名称重复')).toBeTruthy();
    expect(within(dialog).getByText('路由名称冲突')).toBeTruthy();
    expect(within(dialog).getByText(/req-409/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('已移除的 `/services` 与导航', () => {
  it('shows only 文档库/代理路由/索引 in navigation and renders the friendly 404 page at /services without any service API calls', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      return {
        status: 500,
        body: errorBody('UNEXPECTED', `unexpected ${request.method} ${request.url}`),
      };
    });

    renderApp('/services');

    expect(await screen.findByRole('heading', { name: '页面走丢了' })).toBeTruthy();
    expect(screen.getByText('404 · PAGE NOT FOUND')).toBeTruthy();
    expect(screen.getByRole('link', { name: /返回文档库/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /返回上一页/ })).toBeTruthy();
    expect(screen.getByText('页面未找到', { selector: '.topbar-context-current' })).toBeTruthy();

    const sidebarItems = Array.from(document.querySelectorAll('.sidebar-nav .nav-item')).map(
      (item) => (item.textContent ?? '').trim(),
    );
    expect(sidebarItems).toEqual(['文档库', '代理路由', '索引']);
    const mobileItems = Array.from(document.querySelectorAll('.mobile-nav-item')).map((item) =>
      (item.textContent ?? '').trim(),
    );
    expect(mobileItems).toEqual(['文档库', '代理路由', '索引']);
    expect(screen.queryByRole('link', { name: '服务' })).toBeNull();

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/health')).toBe(true);
    });
    expect(requests.every((request) => request.url === '/api/v1/health')).toBe(true);
  });
});

describe('索引 `/index`', () => {
  it('renders stats, repository sources and errors, rebuilds the index and invalidates stats', async () => {
    const requests = installApi((request) => {
      if (request.url === '/api/v1/health') return { body: healthFixture };
      if (request.method === 'GET' && request.url === '/api/v1/docs/stats')
        return { body: indexStats };
      if (request.method === 'POST' && request.url === '/api/v1/docs/reindex') {
        return { body: reindexResult };
      }
      return {
        status: 404,
        body: errorBody('NOT_FOUND', `unexpected ${request.method} ${request.url}`),
      };
    });

    renderApp('/index');

    expect(await screen.findByRole('heading', { level: 1, name: '索引与检索' })).toBeTruthy();
    expect(await screen.findByText('frontmatter 解析失败：缺少闭合分隔符')).toBeTruthy();
    expect(screen.getByText('alpha/broken.md')).toBeTruthy();
    expect(screen.getByText('1 个错误')).toBeTruthy();
    expect(screen.getByText('仓库来源')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Alpha 知识库/ }).getAttribute('href')).toBe(
      '/repos/alpha',
    );
    expect(screen.getByRole('link', { name: /Beta 学习笔记/ }).getAttribute('href')).toBe(
      '/repos/beta',
    );
    expect(screen.getByText('4 篇')).toBeTruthy();
    // Old local-filesystem model is gone: no watcher card and no local root paths.
    expect(screen.queryByText(/文件监听/)).toBeNull();
    expect(screen.queryByText(/文档根目录/)).toBeNull();
    expect(screen.queryByText('/home/dev/docs/sample')).toBeNull();
    expect(screen.getAllByText(/FTS5/).length).toBeGreaterThan(0);
    expect(screen.getByText(/LIKE 回退扫描/)).toBeTruthy();
    // The retired fixed document-category panel is gone; tag distribution replaced it.
    expect(screen.queryByText('分类分布')).toBeNull();
    expect(screen.queryByText('科研项目')).toBeNull();
    expect(screen.getByText('标签分布')).toBeTruthy();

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
          body: errorBody('INDEX_FAILED', '索引器内部错误', undefined),
        };
      }
      return { status: 404, body: errorBody('NOT_FOUND', 'not found') };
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
      if (request.url === '/api/v1/docs/repos') return { body: reposResponse };
      if (request.url === '/api/v1/docs/repo-categories') {
        return { body: repoCategoriesResponse };
      }
      if (request.url === '/api/v1/docs/stats') return { body: statsFixture };
      return {
        status: 404,
        body: errorBody('NOT_FOUND', `unexpected ${request.method} ${request.url}`),
      };
    });

    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: '文档库' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();

    const groups = screen.getAllByRole('group', { name: '主题模式' });
    expect(groups).toHaveLength(1);
    const group = groups[0];
    if (!group) {
      throw new Error('theme switch group missing');
    }
    // The visible “主题” label was removed; the accessible group name stays.
    expect(group.textContent).not.toContain('主题');
    expect(screen.queryByText('主题')).toBeNull();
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
    // The repository cards remain rendered under the dark theme (no reload / crash).
    expect(screen.getByRole('heading', { level: 2, name: 'Alpha 知识库' })).toBeTruthy();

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

function requestCount(requests: CapturedRequest[], urlPrefix: string): number {
  return requests.filter((request) => request.url.startsWith(urlPrefix)).length;
}
