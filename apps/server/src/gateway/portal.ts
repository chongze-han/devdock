import {
  routePrefixConflictsWithWorkbench,
  type ProxyRouteView,
  type UpstreamHealth,
} from '@devdock/shared';
import { escapeHtml } from '../lib/workbench.js';

/**
 * Gateway root landing portal ("服务导航"). Pure server-side render: no
 * scripts, no external fonts/icons/images, light/dark via prefers-color-scheme.
 * Every dynamic value (route name/prefix/host, workbench path) is HTML-escaped.
 */

/** Strict, script-free CSP for the server-rendered portal page. */
export const PORTAL_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export type PortalHealthKind = 'healthy' | 'degraded' | 'unhealthy' | 'unknown';

export interface PortalHealthSummary {
  kind: PortalHealthKind;
  label: string;
  detail: string;
}

/** Collapse per-upstream health into a card-sized summary without exposing addresses. */
export function summarizeUpstreamHealth(upstreams: readonly UpstreamHealth[]): PortalHealthSummary {
  const total = upstreams.length;
  let healthy = 0;
  let unhealthy = 0;
  for (const upstream of upstreams) {
    if (upstream.status === 'healthy') {
      healthy += 1;
    } else if (upstream.status === 'unhealthy') {
      unhealthy += 1;
    }
  }
  const unknown = total - healthy - unhealthy;

  if (total === 0) {
    return { kind: 'unknown', label: '待检查', detail: '暂无上游节点' };
  }
  if (unhealthy === total) {
    return { kind: 'unhealthy', label: '全部异常', detail: `${total} 个节点均异常` };
  }
  if (unhealthy > 0) {
    return {
      kind: 'degraded',
      label: '部分异常',
      detail: `${healthy}/${total} 节点健康，${unhealthy} 个异常`,
    };
  }
  if (healthy === total) {
    return { kind: 'healthy', label: '运行正常', detail: `${total} 个节点健康` };
  }
  if (healthy > 0) {
    return {
      kind: 'unknown',
      label: '待检查',
      detail: `${healthy}/${total} 节点健康，${unknown} 个待检查`,
    };
  }
  return { kind: 'unknown', label: '待检查', detail: `${total} 个节点待检查` };
}

/**
 * Destination for a route card. Hostless routes live on the same origin under
 * their prefix; host-limited routes use a protocol-relative URL on the same
 * gateway port. Prefixes always get a trailing slash so directory-style links
 * (e.g. `/gitea/`) hit the proxy route.
 */
export function portalRouteHref(
  route: Pick<ProxyRouteView, 'host' | 'prefix'>,
  portSuffix = '',
): string {
  const prefix = route.prefix === '/' ? '/' : `${route.prefix.replace(/\/+$/u, '')}/`;
  if (route.host !== null && route.host !== undefined && route.host !== '') {
    return `//${route.host}${portSuffix}${prefix}`;
  }
  return prefix;
}

export interface PortalRenderInput {
  /** Configured workbench path (e.g. `/devdock`). */
  workbenchPath: string;
  /** Current route views from `registry.listViews()` (may include disabled routes). */
  routes: readonly ProxyRouteView[];
  /** `:port` suffix from the request Host header, for host-limited route links. */
  portSuffix?: string;
}

/** Enabled user routes that are actually reachable through the gateway. */
export function portalVisibleRoutes(
  routes: readonly ProxyRouteView[],
  workbenchPath: string,
): ProxyRouteView[] {
  return routes.filter(
    (route) => route.enabled && !routePrefixConflictsWithWorkbench(route.prefix, workbenchPath),
  );
}

function routeDisplayPrefix(prefix: string): string {
  return prefix === '/' ? '/' : `${prefix.replace(/\/+$/u, '')}/`;
}

const BRAND_MARK = `<svg class="brand-mark" viewBox="0 0 40 40" width="34" height="34" aria-hidden="true" focusable="false">
  <rect class="mark-bg" width="40" height="40" rx="10"/>
  <path class="mark-fg" d="M12 10.5h8.2c5.6 0 9.8 3.9 9.8 9.5s-4.2 9.5-9.8 9.5H12V10.5Zm4.4 4.1v10.8h3.6c3.2 0 5.4-2.1 5.4-5.4s-2.2-5.4-5.4-5.4h-3.6Z"/>
  <circle class="mark-dot" cx="29.2" cy="11.2" r="3.1"/>
</svg>`;

const ICON_BOOK = `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5V5.5Z"/>
  <path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20"/>
  <path d="M8.5 7.5h6.5M8.5 11h4.5"/>
</svg>`;

const ICON_SERVER = `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <rect x="3" y="4" width="18" height="7" rx="2"/>
  <rect x="3" y="13" width="18" height="7" rx="2"/>
  <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>
</svg>`;

const ICON_ARROW = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="M5 12h14M13 6l6 6-6 6"/>
</svg>`;

const ICON_PLUG = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8ZM12 17v5"/>
</svg>`;

const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #fafafa;
  --surface: #ffffff;
  --surface-2: #f6f7f9;
  --text: #383a42;
  --muted: #696c77;
  --accent: #4078f2;
  --accent-hover: #2f63d9;
  --accent-soft: rgba(64, 120, 242, 0.09);
  --accent-border: rgba(64, 120, 242, 0.34);
  --border: #e5e5e6;
  --border-strong: #d2d4d8;
  --chip-bg: #f1f2f4;
  --success: #50a14f;
  --success-soft: rgba(80, 161, 79, 0.16);
  --warn: #c18401;
  --warn-soft: rgba(193, 132, 1, 0.16);
  --danger: #e45649;
  --danger-soft: rgba(228, 86, 73, 0.15);
  --shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 10px 26px -18px rgba(16, 24, 40, 0.2);
  --shadow-hover: 0 2px 5px rgba(16, 24, 40, 0.06), 0 18px 36px -20px rgba(16, 24, 40, 0.3);
  --glow: rgba(64, 120, 242, 0.09);
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #21252b;
    --surface: #282c34;
    --surface-2: #2d323b;
    --text: #abb2bf;
    --muted: #8b93a1;
    --accent: #61afef;
    --accent-hover: #82c2f5;
    --accent-soft: rgba(97, 175, 239, 0.12);
    --accent-border: rgba(97, 175, 239, 0.38);
    --border: #3e4451;
    --border-strong: #4c5364;
    --chip-bg: #2f343d;
    --success: #98c379;
    --success-soft: rgba(152, 195, 121, 0.17);
    --warn: #e5c07b;
    --warn-soft: rgba(229, 192, 123, 0.17);
    --danger: #e06c75;
    --danger-soft: rgba(224, 108, 117, 0.17);
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.25), 0 14px 30px -20px rgba(0, 0, 0, 0.62);
    --shadow-hover: 0 2px 4px rgba(0, 0, 0, 0.32), 0 22px 44px -22px rgba(0, 0, 0, 0.75);
    --glow: rgba(97, 175, 239, 0.11);
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  min-height: 100vh;
  font-family: var(--sans);
  font-size: 15px;
  line-height: 1.55;
  color: var(--text);
  background-color: var(--bg);
  background-image: radial-gradient(1000px 480px at 12% -10%, var(--glow), transparent 70%);
  background-repeat: no-repeat;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
a { color: inherit; }
.skip-link {
  position: absolute;
  left: -9999px;
  top: 0;
  z-index: 10;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--accent);
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
}
.skip-link:focus { position: fixed; left: 16px; top: 12px; }
.page { width: 100%; max-width: 1060px; margin: 0 auto; padding: 26px 26px 46px; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.brand { display: inline-flex; align-items: center; gap: 10px; min-width: 0; }
.brand-mark { flex: none; display: block; }
.brand-mark .mark-bg { fill: var(--accent); }
.brand-mark .mark-fg { fill: #ffffff; opacity: 0.96; }
.brand-mark .mark-dot { fill: var(--success); }
.brand-name { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; }
.brand-sep { color: var(--border-strong); font-weight: 400; }
.brand-page { color: var(--muted); font-size: 13px; font-weight: 500; }
.topbar-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.hero { padding: 46px 0 30px; }
.eyebrow {
  margin: 0 0 10px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.17em;
  text-transform: uppercase;
}
.hero h1 {
  margin: 0 0 12px;
  font-size: clamp(32px, 5.4vw, 48px);
  font-weight: 750;
  line-height: 1.08;
  letter-spacing: -0.035em;
}
.lede { max-width: 600px; margin: 0; color: var(--muted); font-size: 15.5px; line-height: 1.7; }
.hero-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 20px;
  margin: 22px 0 0;
  padding: 0;
  list-style: none;
  color: var(--muted);
  font-size: 12.5px;
}
.hero-stats li { display: inline-flex; align-items: baseline; gap: 6px; }
.hero-stats strong { color: var(--text); font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
.hero-stats .status { font-weight: 600; }
.section { margin-top: 28px; }
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 12px;
}
.section-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--muted);
}
.section-count { color: var(--muted); font-size: 12px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
.card {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 13px;
  min-width: 0;
  padding: 17px 16px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--text);
  text-decoration: none;
  box-shadow: var(--shadow);
  transition: border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
}
.card:hover { border-color: var(--accent-border); transform: translateY(-1px); box-shadow: var(--shadow-hover); }
.card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.card-featured {
  border-color: var(--accent-border);
  background-color: var(--surface);
  background-image: linear-gradient(150deg, var(--accent-soft), transparent 62%);
}
.card-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--chip-bg);
  color: var(--accent);
}
.card-featured .card-icon { border-color: transparent; background: var(--accent); color: #ffffff; }
.card-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.card-title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
.card-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 680;
  letter-spacing: -0.012em;
  overflow-wrap: anywhere;
}
.card-desc { margin: 0; color: var(--muted); font-size: 12.8px; line-height: 1.6; overflow-wrap: anywhere; }
.card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  margin-top: 5px;
  color: var(--muted);
  font-size: 11.8px;
}
.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.03em;
  white-space: nowrap;
}
.badge-accent { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); }
.badge-host { font-family: var(--mono); font-weight: 600; letter-spacing: 0; }
.chip {
  display: inline-block;
  max-width: 100%;
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--chip-bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 11.3px;
  overflow-wrap: anywhere;
}
.pills { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
.pill {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-size: 10.8px;
  font-weight: 500;
  white-space: nowrap;
}
.status { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; white-space: nowrap; }
.dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
.dot-healthy { background: var(--success); box-shadow: 0 0 0 3px var(--success-soft); }
.dot-degraded { background: var(--warn); box-shadow: 0 0 0 3px var(--warn-soft); }
.dot-unhealthy { background: var(--danger); box-shadow: 0 0 0 3px var(--danger-soft); }
.dot-unknown { background: var(--muted); box-shadow: 0 0 0 3px var(--chip-bg); }
.status-healthy { color: var(--success); }
.status-degraded { color: var(--warn); }
.status-unhealthy { color: var(--danger); }
.status-unknown { color: var(--muted); }
.status-detail { color: var(--muted); font-weight: 400; }
.arrow {
  flex: none;
  align-self: center;
  display: grid;
  place-items: center;
  color: var(--muted);
  transition: color 0.16s ease, transform 0.16s ease;
}
.card:hover .arrow { color: var(--accent); transform: translateX(3px); }
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 32px 22px 30px;
  border: 1px dashed var(--border-strong);
  border-radius: 14px;
  background: var(--surface);
  text-align: center;
}
.empty-icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  margin-bottom: 2px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--chip-bg);
  color: var(--muted);
}
.empty h3 { margin: 0; font-size: 15.5px; font-weight: 650; letter-spacing: -0.01em; }
.empty p { max-width: 520px; margin: 0; color: var(--muted); font-size: 12.8px; line-height: 1.7; }
.empty code, .footer code {
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--chip-bg);
  font-family: var(--mono);
  font-size: 11.3px;
  color: var(--text);
}
.empty-cta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--accent);
  color: #ffffff;
  font-size: 12.8px;
  font-weight: 650;
  text-decoration: none;
  transition: background-color 0.16s ease;
}
.empty-cta:hover { background: var(--accent-hover); }
.empty-cta:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 18px;
  margin-top: 42px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 11.8px;
}
.footer a { color: var(--accent); text-decoration: none; font-weight: 600; }
.footer a:hover { text-decoration: underline; }
@media (max-width: 640px) {
  .page { padding: 18px 16px 34px; }
  .hero { padding: 30px 0 20px; }
  .lede { font-size: 14.5px; }
  .grid { grid-template-columns: 1fr; }
  .card { padding: 15px 14px; gap: 11px; }
  .card-icon { width: 38px; height: 38px; border-radius: 10px; }
  .topbar-chip { padding: 3px 8px; font-size: 10.5px; }
  .brand-page { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; }
}
`;

function renderWorkbenchCard(workbenchPath: string): string {
  const wb = workbenchPath.replace(/\/+$/u, '');
  const href = `${wb}/`;
  return `<a class="card card-featured" href="${escapeHtml(href)}" aria-label="打开内置工作台">
  <span class="card-icon">${ICON_BOOK}</span>
  <span class="card-main">
    <span class="card-title-row">
      <span class="card-title">工作台</span>
      <span class="badge badge-accent">内置</span>
    </span>
    <span class="card-desc">文档库、全文搜索、代理路由与索引管理，一个页面全部搞定。</span>
    <span class="pills"><span class="pill">文档库</span><span class="pill">全文搜索</span><span class="pill">代理路由</span><span class="pill">索引管理</span></span>
    <span class="card-meta">
      <code class="chip">${escapeHtml(href)}</code>
      <span class="status status-healthy"><span class="dot dot-healthy"></span>可用<span class="status-detail">· 随网关内置</span></span>
    </span>
  </span>
  <span class="arrow">${ICON_ARROW}</span>
</a>`;
}

function renderRouteCard(route: ProxyRouteView, portSuffix: string): string {
  const href = portalRouteHref(route, portSuffix);
  const health = summarizeUpstreamHealth(route.health.upstreams);
  const displayPrefix = routeDisplayPrefix(route.prefix);
  const host = route.host;
  const parts: string[] = [];
  parts.push(`<a class="card" href="${escapeHtml(href)}">`);
  parts.push(`<span class="card-icon">${ICON_SERVER}</span>`);
  parts.push('<span class="card-main">');
  parts.push('<span class="card-title-row">');
  parts.push(`<span class="card-title">${escapeHtml(route.name)}</span>`);
  if (host !== null) {
    parts.push(`<span class="badge badge-host">${escapeHtml(host)}</span>`);
  }
  parts.push('</span>');
  const description =
    host !== null
      ? `专用主机 ${host} 的路径代理，通过网关直接访问该服务。`
      : '通过网关前缀转发到上游服务的同源路径代理。';
  parts.push(`<span class="card-desc">${escapeHtml(description)}</span>`);
  parts.push('<span class="card-meta">');
  parts.push(`<code class="chip">${escapeHtml(displayPrefix)}</code>`);
  parts.push(
    `<span class="status status-${health.kind}"><span class="dot dot-${health.kind}"></span>${escapeHtml(health.label)}<span class="status-detail">· ${escapeHtml(health.detail)}</span></span>`,
  );
  parts.push('</span>');
  parts.push('</span>');
  parts.push(`<span class="arrow">${ICON_ARROW}</span>`);
  parts.push('</a>');
  return parts.join('');
}

function renderEmptyState(workbenchPath: string): string {
  const wb = workbenchPath.replace(/\/+$/u, '');
  const routesHref = `${wb}/routes`;
  return `<div class="empty">
  <span class="empty-icon">${ICON_PLUG}</span>
  <h3>还没有手动添加的代理服务</h3>
  <p>网关只内置了工作台，除它以外的服务都需要你手动添加。可以在 <a href="${escapeHtml(routesHref)}">${escapeHtml(wb)} 的代理路由</a> 中添加，或运行 <code>sciwork routes add</code>。</p>
  <a class="empty-cta" href="${escapeHtml(routesHref)}">前往添加服务 ${ICON_ARROW}</a>
</div>`;
}

export function renderPortalHtml(input: PortalRenderInput): string {
  const workbenchPath =
    input.workbenchPath === '/' ? '/devdock' : input.workbenchPath.replace(/\/+$/u, '');
  const portSuffix = input.portSuffix ?? '';
  const routes = portalVisibleRoutes(input.routes, workbenchPath);
  const routeCards = routes.map((route) => renderRouteCard(route, portSuffix)).join('\n');
  const routesSection =
    routes.length > 0
      ? `<div class="grid">\n${routeCards}\n</div>`
      : renderEmptyState(workbenchPath);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fafafa" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#21252b" media="(prefers-color-scheme: dark)">
<meta name="description" content="sciwork 服务导航：内置工作台与本地代理服务入口。">
<title>sciwork · 服务导航</title>
<style>${STYLES}</style>
</head>
<body>
<a class="skip-link" href="#services">跳到服务列表</a>
<main class="page">
  <header class="topbar">
    <div class="brand">
      ${BRAND_MARK}
      <span class="brand-name">sciwork</span>
      <span class="brand-sep" aria-hidden="true">/</span>
      <span class="brand-page">服务导航</span>
    </div>
    <span class="topbar-chip"><span class="dot dot-healthy"></span>本机网关</span>
  </header>
  <section class="hero" aria-labelledby="portal-title">
    <p class="eyebrow">Local Developer Dock</p>
    <h1 id="portal-title">服务导航</h1>
    <p class="lede">一个入口，直达你的文档库与本地服务。内置工作台与所有手动添加的代理服务，都汇聚在这一页。</p>
    <ul class="hero-stats">
      <li><strong>${routes.length}</strong><span>个代理服务</span></li>
      <li><strong>1</strong><span>个内置工作台</span></li>
      <li><span class="status status-healthy"><span class="dot dot-healthy"></span>网关运行中</span></li>
    </ul>
  </section>
  <section class="section" id="services" aria-labelledby="builtin-title">
    <div class="section-head"><h2 id="builtin-title">内置</h2></div>
    <div class="grid">${renderWorkbenchCard(workbenchPath)}</div>
  </section>
  <section class="section" aria-labelledby="routes-title">
    <div class="section-head"><h2 id="routes-title">代理服务</h2><span class="section-count">${routes.length} 个</span></div>
    ${routesSection}
  </section>
  <footer class="footer">
    <span>sciwork · 本地开发坞 · 服务导航</span>
    <span>代理服务需手动添加：在 <a href="${escapeHtml(`${workbenchPath}/routes`)}">工作台 → 代理路由</a> 或终端运行 <code>sciwork routes add</code>。</span>
  </footer>
</main>
</body>
</html>
`;
}
