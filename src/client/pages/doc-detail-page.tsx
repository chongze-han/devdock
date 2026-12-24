import { useEffect, useRef, type MouseEvent } from 'react';
import type { TocItem } from '@shared/index.js';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useDocDetail } from '../api/docs';
import { Icon } from '../components/icon';
import { ErrorState, Skeleton } from '../components/ui';
import { TOC_ID_SEPARATOR, useActiveHeading } from '../hooks/use-active-heading';
import { useAuthorizedImages } from '../hooks/use-authorized-images';
import { useDocumentTitle } from '../hooks/use-document-title';
import { useMermaidDiagrams } from '../hooks/use-mermaid-diagrams';
import { useStoredApiToken } from '../hooks/use-stored-api-token';
import { useTheme } from '../hooks/use-theme';
import { stripBasePath } from '../lib/base-path';
import { cx } from '../lib/class-names';
import { docIdFromPathname } from '../lib/doc-id';
import { ApiError } from '../lib/errors';
import {
  countContent,
  formatBytes,
  formatDateLabel,
  formatDateTime,
  formatNumber,
} from '../lib/format';
import { repoLocationFromDoc, repoPath } from '../lib/repos';

function decodeHash(hash: string): string {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Open collapsed ancestor `<details>` (e.g. Markdown callouts) before scrolling to a target. */
function revealTargetDetails(target: Element): void {
  let ancestor = target.parentElement;
  while (ancestor !== null) {
    if (ancestor.tagName === 'DETAILS' && ancestor instanceof HTMLElement) {
      ancestor.setAttribute('open', '');
    }
    ancestor = ancestor.parentElement;
  }
}

interface TocLinksProps {
  toc: TocItem[];
  activeId: string | null;
  onSelect: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
}

function TocLinks({ toc, activeId, onSelect }: TocLinksProps) {
  const minLevel = toc.reduce((min, item) => Math.min(min, item.level), 6);
  return (
    <ol className="toc-list">
      {toc.map((item) => {
        const depth = Math.max(0, item.level - minLevel);
        return (
          <li key={item.id}>
            <a
              href={`#${encodeURIComponent(item.id)}`}
              className={cx('toc-link', activeId === item.id && 'active')}
              style={{ paddingLeft: 12 + depth * 12 }}
              onClick={(event) => {
                onSelect(event, item.id);
              }}
            >
              {item.text}
            </a>
          </li>
        );
      })}
    </ol>
  );
}

function DocDetailSkeleton() {
  return (
    <div className="doc-detail">
      <div className="doc-crumb-row">
        <span className="back-link back-link--muted">
          <Icon name="arrow-left" size={16} /> 返回文档库
        </span>
      </div>
      <div className="doc-layout">
        <article className="doc-article card" aria-busy="true" aria-label="正在加载文档">
          <div className="skeleton-card-top">
            <Skeleton width={86} height={24} radius={999} />
            <Skeleton width={110} height={14} />
          </div>
          <Skeleton width="64%" height={34} />
          <div className="skeleton-card-lines">
            <Skeleton width="96%" height={14} />
            <Skeleton width="88%" height={14} />
          </div>
          <Skeleton width={180} height={14} />
          <div className="doc-skeleton-body">
            <Skeleton width="42%" height={22} />
            <Skeleton width="100%" height={14} />
            <Skeleton width="96%" height={14} />
            <Skeleton width="90%" height={14} />
            <Skeleton width="34%" height={22} />
            <Skeleton width="100%" height={14} />
            <Skeleton width="82%" height={14} />
          </div>
        </article>
        <aside className="doc-aside">
          <div className="toc-card card">
            <Skeleton width="38%" height={16} />
            <div className="skeleton-card-lines">
              <Skeleton width="86%" height={14} />
              <Skeleton width="70%" height={14} />
              <Skeleton width="78%" height={14} />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

/**
 * `/docs/*` — document reader. The raw pathname is parsed segment by segment
 * with the same encoding rules the server used when rewriting `.md` links, so
 * ids containing Chinese characters and `/` separators round-trip correctly.
 */
export function DocDetailPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const docId = docIdFromPathname(location.pathname);
  const docQuery = useDocDetail(docId);
  const doc = docQuery.data;
  const loadedDoc = doc && doc.id === docId ? doc : undefined;
  const loadedId = loadedDoc?.id ?? null;
  const notFound = docQuery.error instanceof ApiError && docQuery.error.status === 404;
  const invalidLink = docId === null;
  const articleRef = useRef<HTMLDivElement | null>(null);
  const apiToken = useStoredApiToken();
  const { resolvedTheme } = useTheme();

  useDocumentTitle(
    loadedDoc?.title ?? (invalidLink ? '文档不存在' : notFound ? '文档未找到' : '文档详情'),
  );

  const tocIdsKey = loadedDoc ? loadedDoc.toc.map((item) => item.id).join(TOC_ID_SEPARATOR) : '';
  const activeHeadingRaw = useActiveHeading(tocIdsKey);
  const activeHeading =
    loadedDoc && activeHeadingRaw && loadedDoc.toc.some((item) => item.id === activeHeadingRaw)
      ? activeHeadingRaw
      : null;

  // Local document images are protected by the optional API token; fetch them
  // with the header and swap to blob URLs only when a token is configured.
  // The key includes the document id so switching between two docs with
  // identical HTML still re-runs the effect.
  const imageContentKey = loadedDoc ? `${loadedDoc.id}${TOC_ID_SEPARATOR}${loadedDoc.html}` : null;
  useAuthorizedImages(articleRef, imageContentKey, apiToken);
  useMermaidDiagrams(articleRef, imageContentKey, resolvedTheme);

  // Scroll to the hash target once the document HTML is in the DOM; plain
  // document navigation without a hash starts at the top.
  useEffect(() => {
    if (!loadedId) {
      return;
    }
    const targetId = decodeHash(location.hash);
    if (!targetId) {
      window.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    const target = document.getElementById(targetId);
    if (target) {
      revealTargetDetails(target);
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [loadedId, location.hash]);

  function handleTocClick(event: MouseEvent<HTMLAnchorElement>, id: string): void {
    event.preventDefault();
    const target = document.getElementById(id);
    if (target) {
      revealTargetDetails(target);
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (decodeHash(location.hash) !== id) {
      void navigate(
        {
          pathname: location.pathname,
          search: location.search,
          hash: `#${encodeURIComponent(id)}`,
        },
        { replace: true },
      );
    }
  }

  /**
   * Intercept internal document/app links inside server-rendered Markdown so
   * React Router handles them without a full page reload.
   *
   * Behind the gateway the server prefixes both `/docs/...` links and asset
   * URLs with the workbench path (`/sciwork/docs/...`); direct connections keep
   * the root form. Both are normalized with `stripBasePath` before navigating
   * so React Router's basename adds the prefix exactly once. Hash-only links,
   * external links, new-window/download links and modifier/middle clicks keep
   * their native browser behavior.
   */
  function handleContentClick(event: MouseEvent<HTMLDivElement>): void {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const anchor = target.closest('a');
    if (!anchor) {
      return;
    }
    const href = anchor.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('//')) {
      return;
    }
    if (
      (anchor.target && anchor.target.toLowerCase() !== '_self') ||
      anchor.hasAttribute('download')
    ) {
      return;
    }
    // Keep pre-existing behavior: only root-relative/app-absolute links are
    // intercepted; relative Markdown links are left to the browser.
    if (!href.startsWith('/') && !/^https?:/i.test(href)) {
      return;
    }
    let url: URL;
    let documentUrl: URL;
    try {
      documentUrl = new URL(document.baseURI);
      url = new URL(href, document.baseURI);
    } catch {
      return;
    }
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.origin !== documentUrl.origin
    ) {
      return;
    }
    const pathname = stripBasePath(url.pathname);
    const isNonPageAsset =
      pathname.startsWith('/api/') ||
      pathname.startsWith('/assets/') ||
      pathname === '/theme-boot.js';
    const internal =
      pathname.startsWith('/docs/') ||
      (pathname.startsWith('/') && !pathname.startsWith('//') && !isNonPageAsset);
    if (internal) {
      event.preventDefault();
      void navigate(`${pathname}${url.search}${url.hash}`);
    }
  }

  if (docId === null) {
    return (
      <div className="doc-detail">
        <div className="doc-crumb-row">
          <Link to="/" className="back-link">
            <Icon name="arrow-left" size={16} /> 返回文档库
          </Link>
        </div>
        <div className="state-page-card card">
          <div className="state-icon state-icon--amber">
            <Icon name="link" size={28} />
          </div>
          <div className="eyebrow">INVALID LINK</div>
          <h1 className="state-page-title">文档链接无效</h1>
          <p className="state-page-text">
            无法从当前地址解析出有效的文档 ID。链接可能不完整，或包含未被正确编码的路径片段。
          </p>
          <div className="state-actions">
            <Link to="/" className="btn btn-primary">
              <Icon name="docs" size={16} /> 返回文档库
            </Link>
            <Link to="/index" className="btn btn-secondary">
              <Icon name="database" size={16} /> 前往索引管理
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (docQuery.isPending && !loadedDoc) {
    return <DocDetailSkeleton />;
  }

  if (docQuery.isError && !loadedDoc) {
    if (notFound) {
      return (
        <div className="doc-detail">
          <div className="doc-crumb-row">
            <Link to="/" className="back-link">
              <Icon name="arrow-left" size={16} /> 返回文档库
            </Link>
          </div>
          <div className="state-page-card card">
            <div className="state-icon state-icon--amber">
              <Icon name="search" size={28} />
            </div>
            <div className="eyebrow">404 · DOCUMENT NOT FOUND</div>
            <h1 className="state-page-title">没有找到这篇文档</h1>
            <p className="state-page-text">
              文档可能已被移动、删除，或者还没有建立索引。你可以返回文档库重新查找，或到索引页重建索引后再试。
            </p>
            <div className="notfound-id">
              <span>请求的文档 ID</span>
              <code>{docId}</code>
            </div>
            <div className="state-actions">
              <Link to="/" className="btn btn-primary">
                <Icon name="docs" size={16} /> 返回文档库
              </Link>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  void docQuery.refetch();
                }}
              >
                <Icon name="refresh" size={15} /> 重新加载
              </button>
              <Link to="/index" className="btn btn-ghost">
                <Icon name="database" size={15} /> 前往索引管理
              </Link>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="doc-detail">
        <div className="doc-crumb-row">
          <Link to="/" className="back-link">
            <Icon name="arrow-left" size={16} /> 返回文档库
          </Link>
        </div>
        <ErrorState
          error={docQuery.error}
          title="文档加载失败"
          onRetry={() => {
            void docQuery.refetch();
          }}
        />
      </div>
    );
  }

  if (!loadedDoc) {
    return <DocDetailSkeleton />;
  }

  const contentCount = countContent(loadedDoc.html);
  const dateLabel = formatDateLabel(loadedDoc.date);
  const repoLocation = repoLocationFromDoc(loadedDoc);

  return (
    <div className="doc-detail">
      <div className="doc-crumb-row">
        <div className="doc-crumb-links">
          <Link to="/" className="back-link">
            <Icon name="arrow-left" size={16} /> 返回文档库
          </Link>
          <Link
            to={repoPath(repoLocation.repoName, repoLocation.folder)}
            className="back-link back-link--repo"
          >
            <Icon name="git" size={16} /> 返回仓库
          </Link>
        </div>
        <span className="doc-crumb-dir">
          <Icon name="folder" size={14} /> {loadedDoc.root} / {loadedDoc.directory}
        </span>
      </div>

      <div className="doc-layout">
        <article className="doc-article card">
          <header className="doc-header">
            {dateLabel ? (
              <div className="doc-badge-row">
                <span className="doc-date">
                  <Icon name="calendar" size={14} /> {dateLabel}
                </span>
              </div>
            ) : null}
            <h1 className="doc-title">{loadedDoc.title}</h1>
            {loadedDoc.description ? <p className="doc-lead">{loadedDoc.description}</p> : null}
            <div className="doc-meta">
              <span className="doc-meta-item">
                <Icon name="file-text" size={14} />
                <span>
                  约 {formatNumber(contentCount.chars)} 字 · 阅读约 {contentCount.readingMinutes}{' '}
                  分钟
                </span>
              </span>
              <span className="doc-meta-item">
                <Icon name="clock" size={14} />
                <span>更新于 {formatDateTime(loadedDoc.mtimeMs)}</span>
              </span>
              <span className="doc-meta-item">
                <Icon name="database" size={14} />
                <span>索引于 {formatDateTime(loadedDoc.indexedAt)}</span>
              </span>
              <span className="doc-meta-item">
                <Icon name="folder" size={14} />
                <span className="mono">
                  {loadedDoc.root}/{loadedDoc.path}
                </span>
              </span>
            </div>
            {loadedDoc.tags.length > 0 ? (
              <div className="doc-tags doc-tags--detail">
                {loadedDoc.tags.map((tag) => (
                  <span className="tag" key={tag}>
                    #{tag}
                  </span>
                ))}
              </div>
            ) : null}
          </header>

          {loadedDoc.toc.length > 0 ? (
            <details className="toc-mobile card">
              <summary>
                <span className="toc-mobile-label">
                  <Icon name="file-text" size={15} /> 目录 · {loadedDoc.toc.length} 节
                </span>
                <Icon name="chevron-down" size={16} className="toc-mobile-chevron" />
              </summary>
              <nav aria-label="移动端文章目录">
                <TocLinks toc={loadedDoc.toc} activeId={activeHeading} onSelect={handleTocClick} />
              </nav>
            </details>
          ) : null}

          <div
            ref={articleRef}
            className="markdown-body"
            onClick={handleContentClick}
            dangerouslySetInnerHTML={{ __html: loadedDoc.html }}
          />

          <footer className="doc-footer">
            <Link to="/" className="back-link">
              <Icon name="arrow-left" size={16} /> 返回文档库
            </Link>
            <span className="doc-footer-meta">最后更新 {formatDateTime(loadedDoc.mtimeMs)}</span>
          </footer>
        </article>

        <aside className="doc-aside">
          {loadedDoc.toc.length > 0 ? (
            <nav className="toc-card card" aria-label="文章目录">
              <div className="toc-heading">
                <Icon name="file-text" size={15} /> 目录
              </div>
              <TocLinks toc={loadedDoc.toc} activeId={activeHeading} onSelect={handleTocClick} />
            </nav>
          ) : null}
          <div className="doc-info-card card">
            <div className="toc-heading">
              <Icon name="info" size={15} /> 文档信息
            </div>
            <dl className="doc-info-list">
              <div>
                <dt>根目录</dt>
                <dd className="mono">{loadedDoc.root}</dd>
              </div>
              <div>
                <dt>相对路径</dt>
                <dd className="mono">{loadedDoc.path}</dd>
              </div>
              <div>
                <dt>文件大小</dt>
                <dd>{formatBytes(loadedDoc.size)}</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
    </div>
  );
}
