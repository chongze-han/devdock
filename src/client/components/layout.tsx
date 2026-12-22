import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useHealth } from '../api/health';
import { AUTH_REQUIRED_EVENT, OPEN_TOKEN_DIALOG_EVENT, getStoredApiToken } from '../lib/api';
import { APP_NAME, APP_VERSION } from '../lib/app-meta';
import { cx } from '../lib/class-names';
import { ApiError } from '../lib/errors';
import { Icon, type IconName } from './icon';
import { ThemeToggle } from './theme-toggle';
import { TokenDialog } from './token-dialog';
import { Spinner } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
}

const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', label: '文档库', icon: 'docs' },
  { to: '/routes', label: '代理路由', icon: 'route' },
  { to: '/index', label: '索引', icon: 'database' },
];

/** `/repos/:name` belongs to the 文档库 section, so its nav item stays active. */
function isNavActive(item: NavItem, pathname: string): boolean {
  if (item.to === '/') {
    return pathname === '/' || pathname === '/repos' || pathname.startsWith('/repos/');
  }
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

function sectionTitle(pathname: string): string {
  if (pathname === '/') {
    return '文档库';
  }
  if (pathname === '/repos' || pathname.startsWith('/repos/')) {
    return '仓库详情';
  }
  if (pathname.startsWith('/docs')) {
    return '文档详情';
  }
  if (pathname.startsWith('/routes')) {
    return '代理路由';
  }
  if (pathname.startsWith('/index')) {
    return '索引与检索';
  }
  return '页面未找到';
}

type HealthState = 'checking' | 'online' | 'auth' | 'offline';

const HEALTH_LABELS: Record<HealthState, string> = {
  checking: '检测中…',
  online: 'API 正常',
  auth: '需要令牌',
  offline: 'API 离线',
};

const SIDEBAR_STATUS_SUB: Record<HealthState, string> = {
  checking: '正在检测控制 API 状态…',
  online: '本地控制 API 运行正常',
  auth: '服务可达，但需要访问令牌',
  offline: '无法连接控制 API，请确认服务已启动',
};

export function Layout() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const healthQuery = useHealth();
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [authRequired, setAuthRequired] = useState(false);

  useEffect(() => {
    function handleAuthRequired(): void {
      setAuthRequired(true);
    }
    function handleOpenToken(): void {
      setTokenDraft(getStoredApiToken());
      setTokenOpen(true);
    }
    window.addEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired);
    window.addEventListener(OPEN_TOKEN_DIALOG_EVENT, handleOpenToken);
    return () => {
      window.removeEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired);
      window.removeEventListener(OPEN_TOKEN_DIALOG_EVENT, handleOpenToken);
    };
  }, []);

  // The document detail page owns its own scroll/hash handling; every other
  // route starts at the top when navigated to.
  useEffect(() => {
    if (location.pathname.startsWith('/docs/')) {
      return;
    }
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const healthError = healthQuery.error;
  const healthAuth = healthError instanceof ApiError && healthError.isAuth;
  const healthState: HealthState = healthQuery.isPending
    ? 'checking'
    : healthQuery.isError
      ? healthAuth
        ? 'auth'
        : 'offline'
      : 'online';
  const showAuthBanner = authRequired || healthAuth;

  function openTokenDialog(): void {
    setTokenDraft(getStoredApiToken());
    setTokenOpen(true);
  }

  function handleTokenSaved(): void {
    setTokenOpen(false);
    setAuthRequired(false);
    void queryClient.invalidateQueries();
  }

  return (
    <>
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <div className="app-shell">
        <aside className="sidebar" aria-label="主导航">
          <div className="sidebar-glow" aria-hidden="true" />
          <NavLink to="/" className="sidebar-brand" aria-label="sciwork 首页">
            <span className="brand-mark">
              <Icon name="layers" size={22} />
            </span>
            <span className="brand-text">
              <span className="brand-name">sciwork</span>
              <span className="brand-tagline">本地开发坞</span>
            </span>
          </NavLink>
          <div className="sidebar-section-label">工作台</div>
          <nav className="sidebar-nav">
            {NAV_ITEMS.map((item) => {
              const active = isNavActive(item, location.pathname);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cx('nav-item', active && 'active')}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon name={item.icon} size={18} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
          <div className="sidebar-spacer" />
          <div className="sidebar-status">
            <div className="sidebar-status-head">
              <span
                className={cx(
                  'status-dot',
                  healthState === 'online'
                    ? 'status-dot--ok'
                    : healthState === 'checking'
                      ? 'status-dot--checking'
                      : 'status-dot--err',
                )}
              />
              <span className="sidebar-status-title">API 连接</span>
              <span className="sidebar-status-state">{HEALTH_LABELS[healthState]}</span>
            </div>
            <p className="sidebar-status-sub">{SIDEBAR_STATUS_SUB[healthState]}</p>
            <button type="button" className="sidebar-token-btn" onClick={openTokenDialog}>
              <Icon name="key" size={15} /> API 令牌设置
            </button>
          </div>
          <div className="sidebar-foot">
            {APP_NAME} v{APP_VERSION} · 仅本机使用
          </div>
        </aside>

        <div className="app-main">
          <header className="topbar">
            <div className="topbar-inner">
              <div className="topbar-left">
                <NavLink to="/" className="topbar-brand" aria-label="sciwork 首页">
                  <span className="brand-mark brand-mark--sm">
                    <Icon name="layers" size={18} />
                  </span>
                  <span className="brand-name">sciwork</span>
                </NavLink>
                <div className="topbar-context" aria-hidden="true">
                  <span className="topbar-context-root">sciwork</span>
                  <span className="topbar-context-sep">/</span>
                  <span className="topbar-context-current">{sectionTitle(location.pathname)}</span>
                </div>
              </div>
              <div className="topbar-right">
                <ThemeToggle />
                <button
                  type="button"
                  className={cx('api-pill', `api-pill--${healthState}`)}
                  title={
                    healthState === 'online'
                      ? '控制 API 健康检查正常；点击刷新 API 状态（不会自动轮询）'
                      : healthState === 'auth'
                        ? '控制 API 可达，但需要访问令牌；点击刷新 API 状态'
                        : healthState === 'checking'
                          ? '正在检测控制 API；点击刷新 API 状态'
                          : '无法连接控制 API，请确认服务已启动；点击刷新 API 状态'
                  }
                  onClick={() => {
                    void healthQuery.refetch();
                  }}
                >
                  {healthState === 'checking' ? (
                    <Spinner size="sm" label="检测 API 状态" />
                  ) : (
                    <span
                      className={cx(
                        'status-dot',
                        healthState === 'online' ? 'status-dot--ok' : 'status-dot--err',
                      )}
                    />
                  )}
                  <span className="api-pill-label">{HEALTH_LABELS[healthState]}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm token-btn"
                  onClick={openTokenDialog}
                >
                  <Icon name="key" size={15} />
                  <span className="token-btn-label">API 令牌</span>
                </button>
              </div>
            </div>
          </header>

          {showAuthBanner ? (
            <div className="auth-banner-wrap">
              <div className="auth-banner" role="alert">
                <span className="auth-banner-icon">
                  <Icon name="key" size={17} />
                </span>
                <div className="auth-banner-text">
                  <strong>API 需要访问令牌</strong>
                  <span>
                    请在右上角「API 令牌」中填写与服务端 <code>apiToken</code> 一致的令牌。
                  </span>
                </div>
                <button type="button" className="btn btn-primary btn-sm" onClick={openTokenDialog}>
                  配置令牌
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭提示"
                  onClick={() => {
                    setAuthRequired(false);
                  }}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
            </div>
          ) : null}

          <main id="main-content" className="page" tabIndex={-1}>
            <Outlet />
          </main>

          <nav className="mobile-nav" aria-label="移动端导航">
            {NAV_ITEMS.map((item) => {
              const active = isNavActive(item, location.pathname);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cx('mobile-nav-item', active && 'active')}
                  aria-current={active ? 'page' : undefined}
                >
                  <span className="mobile-nav-icon">
                    <Icon name={item.icon} size={20} />
                  </span>
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </div>

      {tokenOpen ? (
        <TokenDialog
          initialToken={tokenDraft}
          onClose={() => {
            setTokenOpen(false);
          }}
          onSaved={handleTokenSaved}
        />
      ) : null}
    </>
  );
}
