import { describe, expect, it } from 'vitest';
import type { ProxyRouteView, UpstreamHealth, UpstreamHealthStatus } from '@shared/index.js';
import {
  PORTAL_CSP,
  portalRouteHref,
  portalVisibleRoutes,
  renderPortalHtml,
  summarizeUpstreamHealth,
} from '@server/gateway/portal.js';

function upstream(status: UpstreamHealthStatus, index = 0): UpstreamHealth {
  return {
    upstream: `http://127.0.0.1:${4100 + index}`,
    status,
    consecutiveFailures: status === 'unhealthy' ? 2 : 0,
    consecutiveSuccesses: status === 'healthy' ? 3 : 0,
    lastCheckedAt: 1700000000000,
    lastLatencyMs: 4,
    lastError: status === 'unhealthy' ? 'connect ECONNREFUSED 127.0.0.1:4100' : null,
  };
}

function route(overrides: Partial<ProxyRouteView> & { name: string }): ProxyRouteView {
  const name = overrides.name;
  return {
    id: `id-${name}`,
    host: null,
    prefix: `/${name}`,
    upstreams: ['http://127.0.0.1:4100'],
    stripPrefix: false,
    headers: {},
    healthCheck: {
      enabled: true,
      path: '/',
      intervalMs: 15000,
      timeoutMs: 3000,
      failThreshold: 3,
      recoverThreshold: 2,
      removeUnhealthy: true,
    },
    enabled: true,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    health: { upstreams: [upstream('unknown')] },
    ...overrides,
  };
}

describe('portal health summary', () => {
  it('collapses upstream statuses into healthy / 部分异常 / 全部异常 / 待检查 without exposing addresses', () => {
    expect(summarizeUpstreamHealth([])).toEqual({
      kind: 'unknown',
      label: '待检查',
      detail: '暂无上游节点',
    });
    expect(summarizeUpstreamHealth([upstream('healthy', 1), upstream('healthy', 2)])).toEqual({
      kind: 'healthy',
      label: '运行正常',
      detail: '2 个节点健康',
    });
    expect(summarizeUpstreamHealth([upstream('healthy', 1), upstream('unhealthy', 2)])).toEqual({
      kind: 'degraded',
      label: '部分异常',
      detail: '1/2 节点健康，1 个异常',
    });
    expect(summarizeUpstreamHealth([upstream('unhealthy', 1)])).toEqual({
      kind: 'unhealthy',
      label: '全部异常',
      detail: '1 个节点均异常',
    });
    expect(summarizeUpstreamHealth([upstream('unknown', 1)])).toEqual({
      kind: 'unknown',
      label: '待检查',
      detail: '1 个节点待检查',
    });
    expect(summarizeUpstreamHealth([upstream('healthy', 1), upstream('unknown', 2)])).toEqual({
      kind: 'unknown',
      label: '待检查',
      detail: '1/2 节点健康，1 个待检查',
    });
    for (const summary of [
      summarizeUpstreamHealth([upstream('healthy', 1)]),
      summarizeUpstreamHealth([upstream('unhealthy', 1)]),
    ]) {
      expect(JSON.stringify(summary)).not.toContain('127.0.0.1');
    }
  });
});

describe('portal route links', () => {
  it('builds trailing-slash same-origin links for hostless routes and protocol-relative links for host routes', () => {
    expect(portalRouteHref({ host: null, prefix: '/gitea' })).toBe('/gitea/');
    expect(portalRouteHref({ host: null, prefix: '/gitea/' })).toBe('/gitea/');
    expect(portalRouteHref({ host: null, prefix: '/nested/path' })).toBe('/nested/path/');
    expect(portalRouteHref({ host: null, prefix: '/' })).toBe('/');
    expect(portalRouteHref({ host: 'gitea.localhost', prefix: '/gitea' }, ':8080')).toBe(
      '//gitea.localhost:8080/gitea/',
    );
    expect(portalRouteHref({ host: 'gitea.localhost', prefix: '/' }, ':8080')).toBe(
      '//gitea.localhost:8080/',
    );
    expect(portalRouteHref({ host: 'gitea.localhost', prefix: '/gitea' })).toBe(
      '//gitea.localhost/gitea/',
    );
  });

  it('lists enabled reachable routes only (disabled, workbench- and /mcp-conflicting legacy routes are hidden)', () => {
    const routes = [
      route({ name: 'visible' }),
      route({ name: 'disabled', enabled: false }),
      route({ name: 'reserved', prefix: '/sciwork' }),
      route({ name: 'reserved-child', prefix: '/sciwork/admin' }),
      route({ name: 'reserved-mcp', prefix: '/mcp' }),
      route({ name: 'reserved-mcp-child', prefix: '/mcp/tools' }),
      route({ name: 'allowed-similar', prefix: '/sciwork-extra' }),
      route({ name: 'allowed-mcp-similar', prefix: '/mcp-extra' }),
    ];
    expect(portalVisibleRoutes(routes, '/sciwork').map((item) => item.name)).toEqual([
      'visible',
      'allowed-similar',
      'allowed-mcp-similar',
    ]);
    // `/mcp` stays reserved regardless of the configured workbench path; only
    // workbench-conflicting routes change when the workbench path changes.
    expect(portalVisibleRoutes(routes, '/workbench').map((item) => item.name)).toEqual([
      'visible',
      'reserved',
      'reserved-child',
      'allowed-similar',
      'allowed-mcp-similar',
    ]);
  });
});

describe('renderPortalHtml', () => {
  it('renders an accessible static portal with One Light / One Dark tokens, workbench card and a friendly empty state', () => {
    const html = renderPortalHtml({ workbenchPath: '/sciwork', routes: [] });

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('<title>sciwork · 服务导航</title>');
    expect(html).toContain('id="portal-title"');
    expect(html).toContain('aria-labelledby="portal-title"');

    // One Light tokens.
    for (const token of ['#fafafa', '#ffffff', '#383a42', '#4078f2', '#e5e5e6', '#50a14f']) {
      expect(html, token).toContain(token);
    }
    // One Dark tokens + system preference switch.
    expect(html).toContain('@media (prefers-color-scheme: dark)');
    for (const token of ['#21252b', '#282c34', '#abb2bf', '#61afef', '#3e4451', '#98c379']) {
      expect(html, token).toContain(token);
    }

    // Workbench card (always present, marked as built-in).
    expect(html).toContain('href="/sciwork/"');
    expect(html).toContain('>工作台<');
    expect(html).toContain('内置');
    expect(html).toContain('文档库');
    expect(html).toContain('全文搜索');
    expect(html).toContain('代理路由');
    expect(html).toContain('索引管理');
    expect(html).toContain('href="/sciwork/routes"');

    // No user routes → friendly empty state.
    expect(html).toContain('还没有手动添加的代理服务');
    expect(html).toContain('HTTP API / MCP');
    expect(html).toContain('前往添加服务');
    expect(html).toContain('href="/sciwork/routes"');

    // Script-free, self-contained: no <script>, no external fonts/icons/images/CDN.
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toMatch(/<link\b[^>]*href=["']https?:/i);
    expect(html).not.toMatch(/@import\s+url/i);
    expect(PORTAL_CSP).toContain("default-src 'none'");
    expect(PORTAL_CSP).toContain("style-src 'unsafe-inline'");
    expect(PORTAL_CSP).not.toContain('script-src');
  });

  it('renders enabled user route cards with links, host/prefix chips, health summaries and hidden disabled entries', () => {
    const routes = [
      route({
        name: 'myapp',
        prefix: '/gitea',
        upstreams: ['http://127.0.0.1:4100', 'http://127.0.0.1:4101'],
        health: { upstreams: [upstream('healthy', 0), upstream('healthy', 1)] },
      }),
      route({
        name: 'docs-host',
        host: 'docs.localhost',
        prefix: '/docs-site',
        upstreams: ['http://127.0.0.1:4200', 'http://127.0.0.1:4201'],
        health: { upstreams: [upstream('healthy', 0), upstream('unhealthy', 1)] },
      }),
      route({
        name: 'down-service',
        prefix: '/down',
        health: { upstreams: [upstream('unhealthy', 0)] },
      }),
      route({
        name: 'unknown-service',
        prefix: '/pending',
        health: { upstreams: [upstream('unknown', 0)] },
      }),
      route({ name: 'hidden-service', prefix: '/hidden', enabled: false }),
      route({ name: 'legacy-workbench', prefix: '/sciwork/x' }),
    ];
    const html = renderPortalHtml({
      workbenchPath: '/sciwork',
      routes,
      portSuffix: ':8080',
    });

    // Hostless prefix link + title + path chip.
    expect(html).toContain('myapp');
    expect(html).toContain('href="/gitea/"');
    expect(html).toContain('<code class="chip">/gitea/</code>');
    expect(html).toContain('运行正常');
    expect(html).toContain('2 个节点健康');

    // Host-limited route: protocol-relative link on the same gateway port + host badge.
    expect(html).toContain('href="//docs.localhost:8080/docs-site/"');
    expect(html).toContain('docs.localhost');
    expect(html).toContain('部分异常');
    expect(html).toContain('1/2 节点健康，1 个异常');

    expect(html).toContain('全部异常');
    expect(html).toContain('待检查');
    expect(html).toContain('unknown-service');

    // Disabled + workbench-conflicting routes are hidden.
    expect(html).not.toContain('hidden-service');
    expect(html).not.toContain('href="/hidden/"');
    expect(html).not.toContain('legacy-workbench');
    expect(html).not.toContain('href="/sciwork/x');

    // No upstream addresses / error details leak into the portal.
    for (const address of ['127.0.0.1:4100', '127.0.0.1:4101', '127.0.0.1:4200', 'ECONNREFUSED']) {
      expect(html, address).not.toContain(address);
    }

    // With user routes present, the empty state is not rendered.
    expect(html).not.toContain('还没有手动添加的代理服务');
    // Counts in the hero/section reflect visible routes (4).
    expect(html).toContain('<strong>4</strong><span>个代理服务</span>');
    expect(html).toContain('<span class="section-count">4 个</span>');
    // Still no scripts.
    expect(html).not.toMatch(/<script\b/i);
  });

  it('supports a custom workbenchPath everywhere (workbench card, empty state, conflict filter, footer)', () => {
    const routes = [
      route({ name: 'sciwork', prefix: '/sciwork' }),
      route({ name: 'console-user', prefix: '/console', enabled: true }),
      route({ name: 'admin', prefix: '/workbench/admin' }),
      route({ name: 'ok', prefix: '/gitea' }),
    ];
    const html = renderPortalHtml({ workbenchPath: '/workbench', routes });
    // The built-in workbench card points at the configured path (a user route
    // literally named `sciwork` may of course still link to `/sciwork/`).
    expect(html).toContain('class="card card-featured" href="/workbench/"');
    expect(html).toContain('href="/workbench/routes"');
    expect(html).not.toContain('href="/sciwork/routes"');
    // `/sciwork` is a normal user route now; `/console` is fine too; only `/workbench/*` is hidden.
    expect(html).toContain('href="/sciwork/"');
    expect(html).toContain('href="/console/"');
    expect(html).not.toContain('href="/workbench/admin/"');
    expect(html).not.toContain('>admin<');
    expect(html).toContain('href="/gitea/"');

    const empty = renderPortalHtml({ workbenchPath: '/console', routes: [] });
    expect(empty).toContain('href="/console/"');
    expect(empty).toContain('href="/console/routes"');
    expect(empty).toContain('/console 的代理路由');
  });

  it('HTML-escapes every dynamic field (route name/prefix/host and workbenchPath) — no injection', () => {
    const hostileRoute = route({
      name: 'evil"><img src=x onerror=alert(1)><script>alert("name")</script>',
      host: 'evil.local"><svg onload=alert(1)>',
      prefix: '/x"><script>alert("prefix")</script><a href="',
    });
    const html = renderPortalHtml({
      workbenchPath: '/wb"><script>alert("wb")</script>',
      routes: [hostileRoute],
      portSuffix: ':8080',
    });

    // No raw injected markup survives.
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('onerror=alert(1)>');
    // The offending text appears only HTML-escaped.
    expect(html).toContain('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;svg onload=alert(1)&gt;');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
    // Everything dangerous is contained inside quoted attributes: the only
    // `<script` occurrences would be escaped, never a real tag.
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b[^>]*onerror/i);
    expect(html).not.toMatch(/<svg\b[^>]*onload/i);
  });
});
