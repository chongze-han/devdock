import { useEffect, useRef, useState } from 'react';
import type { DocRepoView, SearchResult } from '@shared/index.js';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  useDocRepos,
  useDocStats,
  useRemoveRepo,
  useRepoCategories,
  useSearchDocs,
  useSyncRepo,
} from '../api/docs';
import { AddRepoModal } from '../components/add-repo-modal';
import { ApiErrorBanner, Banner } from '../components/banner';
import { CategoryManagerModal } from '../components/category-manager-modal';
import { ConfirmDialog } from '../components/confirm-dialog';
import { DocRow, type DocRowModel } from '../components/doc-row';
import { Icon } from '../components/icon';
import { Pagination } from '../components/pagination';
import { RepoCard } from '../components/repo-card';
import { EmptyState, ErrorState, Skeleton, Spinner } from '../components/ui';
import { useDebouncedValue } from '../hooks/use-debounced-value';
import { useDocumentTitle } from '../hooks/use-document-title';
import { DEFAULT_PAGE_SIZE } from '../lib/api-url';
import { cx } from '../lib/class-names';
import { getErrorMessage } from '../lib/errors';
import { formatDateTime, formatNumber } from '../lib/format';
import { repoNameFromDocId, repoPath } from '../lib/repos';
import { categoryColorStyle, type RepoCategoryFilter } from '../lib/taxonomy';

export const SEARCH_DEBOUNCE_MS = 250;
const REPO_SKELETON_COUNT = 4;

function noticeFromLocationState(state: unknown): string | null {
  if (state && typeof state === 'object' && 'notice' in state) {
    const value = (state as { notice?: unknown }).notice;
    return typeof value === 'string' && value.trim() ? value : null;
  }
  return null;
}

function toSearchDocRow(result: SearchResult, repos: Map<string, DocRepoView>): DocRowModel {
  const repoName = repoNameFromDocId(result.id);
  const repo = repos.get(repoName);
  return {
    id: result.id,
    title: result.title,
    tags: result.tags,
    date: result.date,
    directory: result.directory,
    snippet: result.snippet,
    repo: {
      name: repoName,
      title: repo?.title ?? repoName,
      provider: repo?.provider,
    },
  };
}

function RepoCardSkeleton() {
  return (
    <div className="repo-card card repo-card--skeleton" aria-hidden="true">
      <div className="repo-card-head">
        <Skeleton width={42} height={42} radius={12} />
        <div className="repo-card-heading">
          <Skeleton width={124} height={20} radius={999} />
          <Skeleton width="62%" height={22} />
          <Skeleton width="48%" height={13} />
        </div>
      </div>
      <div className="skeleton-card-lines">
        <Skeleton width="94%" height={14} />
        <Skeleton width="72%" height={14} />
      </div>
      <div className="repo-card-stats">
        <Skeleton width={76} height={16} />
        <Skeleton width={92} height={16} />
        <Skeleton width={70} height={16} />
      </div>
      <div className="skeleton-card-lines">
        <Skeleton width="100%" height={28} radius={999} />
      </div>
      <div className="repo-card-foot">
        <Skeleton width={180} height={14} />
        <Skeleton width={200} height={32} radius={10} />
      </div>
    </div>
  );
}

function SearchRowSkeleton() {
  return (
    <div className="doc-row card" aria-hidden="true">
      <div className="skeleton-card-lines">
        <Skeleton width={160} height={18} radius={999} />
        <Skeleton width="48%" height={22} />
        <Skeleton width="92%" height={14} />
        <Skeleton width="66%" height={14} />
      </div>
    </div>
  );
}

/**
 * `/` — repository-first document library.
 *
 * Empty search input shows one card per configured GitHub/Gitea repository and
 * never calls `/search`. A non-empty trimmed query (after a 250ms debounce)
 * switches to server-highlighted, document-level search result rows; clearing
 * the query restores the repository cards.
 */
export function DocsPage() {
  useDocumentTitle('文档库');
  const navigate = useNavigate();
  const location = useLocation();
  const [searchInput, setSearchInput] = useState('');
  const debouncedValue = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS);
  const trimmedQuery = debouncedValue.trim();
  const isSearching = trimmedQuery.length > 0;
  const [searchPage, setSearchPage] = useState(1);
  const [addOpen, setAddOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<RepoCategoryFilter>('all');
  const [removeTarget, setRemoveTarget] = useState<DocRepoView | null>(null);
  const [notice, setNotice] = useState<string | null>(() =>
    noticeFromLocationState(location.state),
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const reposQuery = useDocRepos();
  const categoriesQuery = useRepoCategories();
  const statsQuery = useDocStats();
  const searchQuery = useSearchDocs(debouncedValue, {
    page: searchPage,
    pageSize: DEFAULT_PAGE_SIZE,
  });
  const syncRepo = useSyncRepo();
  const removeRepo = useRemoveRepo();

  const repos = reposQuery.data?.items ?? [];
  const categories = (categoriesQuery.data?.items ?? []).filter(
    (category) => category.deletedAt === null,
  );
  // If the selected category was deleted/renamed away, fall back to “全部”
  // without an effect-driven cascading render.
  const effectiveCategoryFilter: RepoCategoryFilter =
    categoryFilter === 'all' ||
    categoryFilter === 'uncategorized' ||
    !categoriesQuery.data ||
    categories.some((category) => category.id === categoryFilter)
      ? categoryFilter
      : 'all';
  // The library loads the full repo list once and filters client-side so the
  // 全部 / 未分类 / 各分类 counts (including the uncategorized bucket, which the
  // server `category=<slug>` query cannot express) always stay in sync.
  const uncategorizedCount = repos.filter((repo) => repo.category === null).length;
  const selectedCategory =
    effectiveCategoryFilter !== 'all' && effectiveCategoryFilter !== 'uncategorized'
      ? (categories.find((category) => category.id === effectiveCategoryFilter) ?? null)
      : null;
  const filteredRepos = repos.filter((repo) => {
    if (effectiveCategoryFilter === 'all') {
      return true;
    }
    if (effectiveCategoryFilter === 'uncategorized') {
      return repo.category === null;
    }
    return repo.category?.id === effectiveCategoryFilter;
  });
  const repoBySlug = new Map(repos.map((repo) => [repo.name, repo]));
  const stats = statsQuery.data;
  const searchData = searchQuery.data;
  const syncingName = syncRepo.isPending ? syncRepo.variables : null;
  const typingNotSettled = searchInput.trim() !== trimmedQuery;
  const showSearchSpinner = isSearching && (searchQuery.isFetching || typingNotSettled);
  const searchRows = (searchData?.items ?? []).map((result) => toSearchDocRow(result, repoBySlug));
  const libraryRefreshing =
    reposQuery.isFetching || statsQuery.isFetching || categoriesQuery.isFetching;

  function refreshLibrary(): void {
    // Refresh cards, summary numbers and category filters; nothing polls in the
    // background, so this button is the only refresh path while staying on `/`.
    void Promise.all([reposQuery.refetch(), statsQuery.refetch(), categoriesQuery.refetch()]);
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tagName = target.tagName;
        if (
          tagName === 'INPUT' ||
          tagName === 'TEXTAREA' ||
          tagName === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  function handleSearchChange(value: string): void {
    setSearchInput(value);
    setSearchPage(1);
  }

  function clearSearch(): void {
    setSearchInput('');
    setSearchPage(1);
    searchInputRef.current?.focus();
  }

  function changeSearchPage(nextPage: number): void {
    setSearchPage(nextPage);
    window.requestAnimationFrame?.(() => {
      document.getElementById('docs-results')?.scrollIntoView({ block: 'start' });
    });
  }

  function openAddModal(): void {
    setNotice(null);
    setAddOpen(true);
  }

  function handleAdded(repo: DocRepoView): void {
    setAddOpen(false);
    void navigate(repoPath(repo.name));
  }

  async function handleSync(repo: DocRepoView): Promise<void> {
    if (syncingName) {
      return;
    }
    setNotice(null);
    try {
      const result = await syncRepo.mutateAsync(repo.name);
      const { reindex } = result;
      const errors = reindex.errors.length > 0 ? `，${reindex.errors.length} 篇存在解析错误` : '';
      setNotice(
        `仓库「${result.repo.title || repo.title}」同步完成：新增/更新 ${formatNumber(reindex.indexed)} 篇，未变化 ${formatNumber(reindex.unchanged)} 篇，移除 ${formatNumber(reindex.removed)} 篇${errors}。`,
      );
    } catch {
      // `syncRepo.error` is rendered by the ApiErrorBanner above; the card also
      // shows the server-side `syncError` after the repos query is invalidated.
    }
  }

  async function handleRemoveConfirm(): Promise<void> {
    if (!removeTarget) {
      return;
    }
    const target = removeTarget;
    await removeRepo.mutateAsync(target.name);
    setRemoveTarget(null);
    setNotice(`仓库「${target.title}」已移除。`);
  }

  const reposSummary = stats
    ? `共 ${formatNumber(stats.repos.length)} 个仓库 · ${formatNumber(stats.totalDocs)} 篇文档`
    : `共 ${formatNumber(repos.length)} 个仓库`;

  return (
    <div className="docs-page">
      <section className="docs-hero">
        <div className="docs-hero-glow docs-hero-glow--a" aria-hidden="true" />
        <div className="docs-hero-glow docs-hero-glow--b" aria-hidden="true" />
        <div className="docs-hero-content">
          <div className="docs-hero-top">
            <div>
              <div className="eyebrow">
                <span className="eyebrow-dot" aria-hidden="true" />
                REPOSITORY LIBRARY
              </div>
              <h1 className="docs-hero-title">文档库</h1>
              <p className="docs-hero-sub">
                按 GitHub / Gitea
                仓库浏览文档：进入仓库查看文件夹与文档，或输入关键词在全部文档中即时检索。
              </p>
            </div>
            <div className="hero-actions">
              <button type="button" className="btn btn-primary docs-add-btn" onClick={openAddModal}>
                <Icon name="plus" size={16} /> 添加仓库
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setCategoryManagerOpen(true);
                }}
              >
                <Icon name="layers" size={16} /> 分类管理
              </button>
              <Link to="/index" className="hero-index-link">
                <Icon name="database" size={16} /> 索引管理 <Icon name="arrow-right" size={14} />
              </Link>
            </div>
          </div>

          <form
            role="search"
            className="search-bar"
            onSubmit={(event) => {
              event.preventDefault();
            }}
          >
            <span className="search-icon">
              <Icon name="search" size={19} />
            </span>
            <label htmlFor="doc-search" className="sr-only">
              搜索文档
            </label>
            <input
              ref={searchInputRef}
              id="doc-search"
              className="search-input"
              type="text"
              value={searchInput}
              onChange={(event) => {
                handleSearchChange(event.target.value);
              }}
              placeholder="搜索文档标题、正文、标签… 试试「机器学习」或「实验」"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              aria-describedby="search-hint"
            />
            <span className="search-tail">
              {showSearchSpinner ? <Spinner size="sm" label="搜索中" /> : null}
              {searchInput ? (
                <button
                  type="button"
                  className="search-clear"
                  aria-label="清除搜索"
                  onClick={clearSearch}
                >
                  <Icon name="x" size={16} />
                </button>
              ) : (
                <kbd className="search-kbd" title="按 / 聚焦搜索框">
                  /
                </kbd>
              )}
            </span>
          </form>
          <p id="search-hint" className="search-hint">
            <Icon name="info" size={13} /> 输入即搜（250ms
            防抖）：空查询不请求搜索，仅显示仓库卡片； 非空查询进入文档级搜索结果，全部词 ≥ 3
            个字符走 FTS5 trigram 索引，短词自动回退 LIKE 扫描。
          </p>

          <div className="hero-meta">
            {reposQuery.data ? (
              <span className="hero-meta-item">
                <Icon name="git" size={14} />
                <strong>{formatNumber(repos.length)}</strong> 个仓库
              </span>
            ) : null}
            {stats ? (
              <>
                <span className="hero-meta-item">
                  <Icon name="file-text" size={14} />
                  <strong>{formatNumber(stats.totalDocs)}</strong> 篇文档
                </span>
                <span className="hero-meta-item">
                  <Icon name="tag" size={14} />
                  <strong>{formatNumber(stats.totalTags)}</strong> 个标签
                </span>
                <span className="hero-meta-item">
                  <Icon name="clock" size={14} />
                  {stats.lastIndexedAt
                    ? `上次索引 ${formatDateTime(stats.lastIndexedAt)}`
                    : '尚未建立索引'}
                </span>
              </>
            ) : statsQuery.isError ? (
              <span className="hero-meta-item hero-meta-warn">
                <Icon name="alert" size={14} /> 统计信息暂不可用（不影响仓库列表）
              </span>
            ) : null}
          </div>
        </div>
      </section>

      <div id="docs-results" className="docs-results">
        {notice ? (
          <Banner
            tone="success"
            title="操作完成"
            onClose={() => {
              setNotice(null);
            }}
          >
            <p>{notice}</p>
          </Banner>
        ) : null}
        {syncRepo.isError ? (
          <ApiErrorBanner
            error={syncRepo.error}
            title="同步仓库失败"
            onClose={() => {
              syncRepo.reset();
            }}
          />
        ) : null}

        {isSearching ? (
          <>
            <div className="results-head">
              <div className="results-summary">
                {searchData ? (
                  <>
                    <span className="results-count">
                      找到 <strong>{formatNumber(searchData.total)}</strong> 条与{' '}
                      <span className="search-query">「{searchData.query}」</span> 相关的结果
                    </span>
                    <span
                      className={cx('mode-pill', `mode-pill--${searchData.mode}`)}
                      title={
                        searchData.mode === 'fts'
                          ? '全部查询词均 ≥ 3 个字符：使用 FTS5 trigram 索引与 BM25 权重排序'
                          : '查询词包含少于 3 个字符的片段：回退 LIKE 扫描（最多 5000 行）'
                      }
                    >
                      <Icon name={searchData.mode === 'fts' ? 'database' : 'search'} size={12} />
                      {searchData.mode === 'fts'
                        ? 'FTS5 · trigram'
                        : searchData.mode === 'like'
                          ? 'LIKE 回退'
                          : '空查询'}
                    </span>
                    <span className="results-took">耗时 {searchData.tookMs} ms</span>
                  </>
                ) : (
                  <span className="results-count">正在搜索文档…</span>
                )}
                {searchQuery.isFetching && searchData ? (
                  <span className="fetching-hint">
                    <Spinner size="sm" label="更新中" /> 更新中…
                  </span>
                ) : null}
              </div>
              <div className="results-actions">
                <button type="button" className="link-btn" onClick={clearSearch}>
                  <Icon name="x" size={13} /> 清空搜索，返回仓库
                </button>
              </div>
            </div>

            {searchQuery.isError && searchData ? (
              <div className="results-inline-error" role="alert">
                <Icon name="alert" size={15} /> 搜索刷新失败：{getErrorMessage(searchQuery.error)}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    void searchQuery.refetch();
                  }}
                >
                  重试
                </button>
              </div>
            ) : null}

            {searchQuery.isPending ? (
              <div className="doc-list" aria-busy="true" aria-label="正在搜索文档">
                {Array.from({ length: 3 }, (_, index) => (
                  <SearchRowSkeleton key={index} />
                ))}
              </div>
            ) : searchQuery.isError && !searchData ? (
              <ErrorState
                error={searchQuery.error}
                title="搜索失败"
                onRetry={() => {
                  void searchQuery.refetch();
                }}
              />
            ) : searchRows.length > 0 ? (
              <>
                <div className="doc-list" aria-busy={searchQuery.isFetching}>
                  {searchRows.map((row) => (
                    <DocRow key={row.id} doc={row} />
                  ))}
                </div>
                <Pagination
                  page={searchData?.page ?? searchPage}
                  totalPages={searchData?.totalPages ?? 0}
                  total={searchData?.total ?? 0}
                  unit="条结果"
                  onPageChange={changeSearchPage}
                />
              </>
            ) : (
              <div className="card repo-empty">
                <EmptyState
                  icon="search"
                  title="没有找到相关文档"
                  description={
                    <>
                      没有与「{trimmedQuery}」匹配的文档。可以换一个关键词，或清空搜索返回仓库卡片。
                    </>
                  }
                  action={
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={clearSearch}
                    >
                      <Icon name="x" size={15} /> 清空搜索
                    </button>
                  }
                />
              </div>
            )}
          </>
        ) : reposQuery.isPending ? (
          <>
            <div className="results-head">
              <div className="results-summary">
                <span className="results-count">正在加载文档仓库…</span>
              </div>
            </div>
            <div className="repo-grid" aria-busy="true" aria-label="正在加载文档仓库">
              {Array.from({ length: REPO_SKELETON_COUNT }, (_, index) => (
                <RepoCardSkeleton key={index} />
              ))}
            </div>
          </>
        ) : reposQuery.isError && repos.length === 0 ? (
          <ErrorState
            error={reposQuery.error}
            title="仓库列表加载失败"
            onRetry={() => {
              void reposQuery.refetch();
            }}
          />
        ) : repos.length === 0 ? (
          <div className="card repo-empty">
            <EmptyState
              icon="git"
              title="还没有文档仓库"
              description={
                <>
                  文档库现在只支持 GitHub / Gitea 仓库来源：添加一个仓库后，sciwork 会自动发现其中的
                  docs 目录并建立索引。
                </>
              }
              action={
                <button type="button" className="btn btn-primary" onClick={openAddModal}>
                  <Icon name="plus" size={16} /> 添加第一个仓库
                </button>
              }
            />
            <div className="repo-empty-cli">
              <span>添加方式：点击上方「添加仓库」，或通过 MCP 工具 </span>
              <code>add_doc_repo</code>
            </div>
          </div>
        ) : (
          <>
            <div className="results-head">
              <div className="results-summary">
                <span className="results-count">{reposSummary}</span>
                {libraryRefreshing ? (
                  <span className="fetching-hint">
                    <Spinner size="sm" label="刷新中" /> 更新中…
                  </span>
                ) : null}
              </div>
              <div className="results-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    refreshLibrary();
                  }}
                >
                  <Icon name="refresh" size={14} /> 刷新仓库
                </button>
              </div>
            </div>

            {reposQuery.isError ? (
              <div className="results-inline-error" role="alert">
                <Icon name="alert" size={15} /> 仓库刷新失败：{getErrorMessage(reposQuery.error)}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    void reposQuery.refetch();
                  }}
                >
                  重试
                </button>
              </div>
            ) : null}

            <div className="library-category-filter" role="group" aria-label="按仓库分类筛选">
              <button
                type="button"
                className={cx(
                  'chip',
                  'library-category-chip',
                  effectiveCategoryFilter === 'all' && 'active',
                )}
                aria-pressed={effectiveCategoryFilter === 'all'}
                onClick={() => {
                  setCategoryFilter('all');
                }}
              >
                <span className="chip-text">全部</span>
                <span className="chip-count">{formatNumber(repos.length)}</span>
              </button>
              <button
                type="button"
                className={cx(
                  'chip',
                  'library-category-chip',
                  effectiveCategoryFilter === 'uncategorized' && 'active',
                )}
                aria-pressed={effectiveCategoryFilter === 'uncategorized'}
                onClick={() => {
                  setCategoryFilter('uncategorized');
                }}
              >
                <span className="taxonomy-color-dot taxonomy-color-dot--muted" aria-hidden="true" />
                <span className="chip-text">未分类</span>
                <span className="chip-count">{formatNumber(uncategorizedCount)}</span>
              </button>
              {categories.map((category) => {
                const count = repos.filter((repo) => repo.category?.id === category.id).length;
                const active = effectiveCategoryFilter === category.id;
                return (
                  <button
                    key={category.id}
                    type="button"
                    className={cx('chip', 'library-category-chip', active && 'active')}
                    aria-pressed={active}
                    onClick={() => {
                      setCategoryFilter(category.id);
                    }}
                  >
                    <span
                      className="taxonomy-color-dot"
                      style={categoryColorStyle(category.color)}
                      aria-hidden="true"
                    />
                    <span className="chip-text">{category.name}</span>
                    <span className="chip-count">{formatNumber(count)}</span>
                  </button>
                );
              })}
              {categoriesQuery.isError ? (
                <span className="library-category-error" role="status">
                  <Icon name="alert" size={13} /> 分类列表暂不可用
                </span>
              ) : null}
            </div>

            {filteredRepos.length === 0 ? (
              <div className="card repo-empty">
                <EmptyState
                  icon="layers"
                  title={
                    effectiveCategoryFilter === 'uncategorized'
                      ? '没有未分类的仓库'
                      : `分类「${selectedCategory?.name ?? '未知'}」下还没有仓库`
                  }
                  description={
                    effectiveCategoryFilter === 'uncategorized'
                      ? '所有仓库都已归入分类；可以切换筛选查看全部仓库。'
                      : '可以到仓库详情页修改仓库分类，或切换筛选查看全部仓库。'
                  }
                  action={
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setCategoryFilter('all');
                      }}
                    >
                      查看全部仓库
                    </button>
                  }
                />
              </div>
            ) : (
              <div className="repo-grid" aria-busy={reposQuery.isFetching}>
                {filteredRepos.map((repo) => (
                  <RepoCard
                    key={repo.name}
                    repo={repo}
                    syncing={syncingName === repo.name}
                    onSync={(target) => {
                      void handleSync(target);
                    }}
                    onRemove={(target) => {
                      setNotice(null);
                      setRemoveTarget(target);
                    }}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {addOpen ? (
        <AddRepoModal
          onClose={() => {
            setAddOpen(false);
          }}
          onAdded={handleAdded}
        />
      ) : null}

      {categoryManagerOpen ? (
        <CategoryManagerModal
          onClose={() => {
            setCategoryManagerOpen(false);
          }}
        />
      ) : null}

      {removeTarget ? (
        <ConfirmDialog
          title={`移除仓库「${removeTarget.title}」？`}
          description={
            <>
              <p>
                将从文档库移除该仓库及其 {formatNumber(removeTarget.counts.docs)} 篇文档索引；
                GitHub/Gitea 上的源仓库不会被删除，之后仍可重新添加。
              </p>
              <p>该仓库的文件夹与文档链接将失效。</p>
            </>
          }
          confirmLabel="确认移除"
          tone="danger"
          icon="trash"
          onClose={() => {
            setRemoveTarget(null);
          }}
          onConfirm={handleRemoveConfirm}
        />
      ) : null}
    </div>
  );
}
