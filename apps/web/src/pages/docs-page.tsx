import { useEffect, useRef, useState } from 'react';
import type { DocCategory, DocSummary, SearchResult } from '@devdock/shared';
import { Link } from 'react-router-dom';
import { useDocList, useDocStats, useSearchDocs } from '../api/docs';
import { DocCard, type DocCardModel } from '../components/doc-card';
import { Icon } from '../components/icon';
import { Pagination } from '../components/pagination';
import { EmptyState, ErrorState, Skeleton, Spinner } from '../components/ui';
import { useDebouncedValue } from '../hooks/use-debounced-value';
import { useDocumentTitle } from '../hooks/use-document-title';
import { DEFAULT_PAGE_SIZE } from '../lib/api-url';
import { CATEGORY_LABELS, CATEGORY_ORDER } from '../lib/categories';
import { cx } from '../lib/class-names';
import { getErrorMessage } from '../lib/errors';
import { formatDateTime, formatNumber } from '../lib/format';

export const SEARCH_DEBOUNCE_MS = 250;
const DIRECTORY_PREVIEW_LIMIT = 8;
const TAG_PREVIEW_LIMIT = 14;
const SKELETON_COUNT = 6;

function toListCard(doc: DocSummary): DocCardModel {
  return {
    id: doc.id,
    title: doc.title,
    category: doc.category,
    tags: doc.tags,
    date: doc.date,
    directory: doc.directory,
    description: doc.description,
    excerpt: doc.excerpt,
    snippet: null,
  };
}

function toSearchCard(result: SearchResult): DocCardModel {
  return {
    id: result.id,
    title: result.title,
    category: result.category,
    tags: result.tags,
    date: result.date,
    directory: result.directory,
    description: null,
    excerpt: '',
    snippet: result.snippet,
  };
}

function DocCardSkeleton() {
  return (
    <div className="doc-card doc-card--skeleton" aria-hidden="true">
      <div className="skeleton-card-top">
        <Skeleton width={72} height={22} radius={999} />
        <Skeleton width={80} height={14} />
      </div>
      <Skeleton width="72%" height={22} />
      <div className="skeleton-card-lines">
        <Skeleton width="100%" height={14} />
        <Skeleton width="92%" height={14} />
        <Skeleton width="58%" height={14} />
      </div>
      <div className="skeleton-card-foot">
        <Skeleton width={118} height={14} />
        <Skeleton width={68} height={14} />
      </div>
    </div>
  );
}

/**
 * `/` — document library.
 *
 * Empty search input shows the paginated `/docs` list and never calls
 * `/search`; a non-empty (trimmed) query after a 250ms debounce switches to
 * `/search` with server-highlighted snippets and FTS/LIKE mode metadata.
 * Category / directory / tag filters are shared by both modes.
 */
export function DocsPage() {
  useDocumentTitle('文档库');
  const [searchInput, setSearchInput] = useState('');
  const debouncedValue = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS);
  const trimmedQuery = debouncedValue.trim();
  const isSearching = trimmedQuery.length > 0;
  const [category, setCategory] = useState<DocCategory | undefined>(undefined);
  const [directory, setDirectory] = useState<string | undefined>(undefined);
  const [tag, setTag] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [showAllDirectories, setShowAllDirectories] = useState(false);
  const [showAllTags, setShowAllTags] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const statsQuery = useDocStats({ refetchInterval: 30_000 });
  const stats = statsQuery.data;
  const params = { page, pageSize: DEFAULT_PAGE_SIZE, category, directory, tag };
  const listQuery = useDocList(params, { enabled: !isSearching });
  const searchQuery = useSearchDocs(debouncedValue, params);

  const listData = listQuery.data;
  const searchData = searchQuery.data;
  const resultsMeta = isSearching ? searchData : listData;
  const cards: DocCardModel[] = isSearching
    ? (searchData?.items ?? []).map(toSearchCard)
    : (listData?.items ?? []).map(toListCard);
  const loadingInitial = isSearching ? searchQuery.isPending : listQuery.isPending;
  const fetching = isSearching ? searchQuery.isFetching : listQuery.isFetching;
  const isError = isSearching ? searchQuery.isError : listQuery.isError;
  const error = isSearching ? searchQuery.error : listQuery.error;
  const typingNotSettled = searchInput.trim() !== trimmedQuery;
  const showSearchSpinner = isSearching && (fetching || typingNotSettled);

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

  const hasFilters = category !== undefined || directory !== undefined || tag !== undefined;

  function handleSearchChange(value: string): void {
    setSearchInput(value);
    setPage(1);
  }

  function clearSearch(): void {
    setSearchInput('');
    setPage(1);
    searchInputRef.current?.focus();
  }

  function selectCategory(next: DocCategory | undefined): void {
    setCategory(next);
    setPage(1);
  }

  function selectDirectory(next: string | undefined): void {
    setDirectory(next);
    setPage(1);
  }

  function selectTag(next: string | undefined): void {
    setTag(next);
    setPage(1);
  }

  function clearFilters(): void {
    setCategory(undefined);
    setDirectory(undefined);
    setTag(undefined);
    setPage(1);
  }

  function resetEverything(): void {
    setSearchInput('');
    setCategory(undefined);
    setDirectory(undefined);
    setTag(undefined);
    setPage(1);
  }

  function changePage(next: number): void {
    setPage(next);
    const anchor = document.getElementById('docs-results');
    if (anchor) {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function retryActive(): void {
    if (isSearching) {
      void searchQuery.refetch();
    } else {
      void listQuery.refetch();
    }
  }

  const directories = (stats?.byDirectory ?? [])
    .slice()
    .sort(
      (left, right) => right.count - left.count || left.value.localeCompare(right.value, 'zh-CN'),
    );
  const tags = (stats?.tags ?? [])
    .slice()
    .sort(
      (left, right) => right.count - left.count || left.value.localeCompare(right.value, 'zh-CN'),
    );
  const visibleDirectories = showAllDirectories
    ? directories
    : directories.filter(
        (entry, index) => index < DIRECTORY_PREVIEW_LIMIT || entry.value === directory,
      );
  const visibleTags = showAllTags
    ? tags
    : tags.filter((entry, index) => index < TAG_PREVIEW_LIMIT || entry.value === tag);
  const selectedTagOutsideList =
    tag !== undefined && !visibleTags.some((entry) => entry.value === tag);

  function renderEmptyState() {
    if (isSearching) {
      return (
        <EmptyState
          icon="search"
          title="没有找到匹配的文档"
          description={
            <>
              没有与「{searchData?.query ?? trimmedQuery}」匹配的文档
              {hasFilters ? '（已应用分类 / 目录 / 标签筛选）' : ''}
              。可以尝试更换关键词、缩短查询，或清空筛选后再试。
            </>
          }
          action={
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  resetEverything();
                }}
              >
                <Icon name="x" size={15} /> 清除搜索与筛选
              </button>
              {hasFilters ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>
                  仅清空过滤
                </button>
              ) : null}
            </>
          }
        />
      );
    }
    if (resultsMeta && resultsMeta.total > 0 && page > resultsMeta.totalPages) {
      return (
        <EmptyState
          icon="file-text"
          title="这一页没有内容"
          description="文档数量可能已发生变化，请回到第一页继续浏览。"
          action={
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                changePage(1);
              }}
            >
              回到第一页
            </button>
          }
        />
      );
    }
    if (hasFilters) {
      return (
        <EmptyState
          icon="folder"
          title="当前筛选下没有文档"
          description="试试调整分类、目录或标签，或清空筛选查看全部文档。"
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={clearFilters}>
              <Icon name="x" size={15} /> 清空过滤
            </button>
          }
        />
      );
    }
    return (
      <EmptyState
        icon="docs"
        title="文档库还是空的"
        description="把 Markdown 文档放入已配置的文档根目录，然后到「索引」页面重建索引，文档就会出现在这里。"
        action={
          <Link to="/index" className="btn btn-primary btn-sm">
            <Icon name="database" size={15} /> 前往索引管理
          </Link>
        }
      />
    );
  }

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
                本地知识库
              </div>
              <h1 className="docs-hero-title">文档库</h1>
              <p className="docs-hero-sub">
                浏览本地 Markdown 笔记，或输入关键词在标题、标签与正文中即时检索。
              </p>
            </div>
            <Link to="/index" className="hero-index-link">
              <Icon name="database" size={16} /> 索引管理 <Icon name="arrow-right" size={14} />
            </Link>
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
              placeholder="搜索标题、正文、标签… 试试「机器学习」或「实验」"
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
            <Icon name="info" size={13} /> 输入即搜（250ms 防抖）：全部词 ≥ 3 个字符走 FTS5 trigram
            索引，短词自动回退 LIKE 扫描；空查询不请求搜索。
          </p>

          <div className="hero-meta">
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
                <span
                  className={cx(
                    'hero-meta-item',
                    'hero-watch',
                    stats.watching ? 'is-on' : 'is-off',
                  )}
                >
                  <span
                    className={cx(
                      'status-dot',
                      stats.watching ? 'status-dot--ok' : 'status-dot--idle',
                    )}
                  />
                  {stats.watching ? '文件监听中' : '文件监听未启用'}
                </span>
              </>
            ) : statsQuery.isError ? (
              <span className="hero-meta-item hero-meta-warn">
                <Icon name="alert" size={14} /> 统计信息暂不可用（不影响文档列表）
              </span>
            ) : (
              <>
                <Skeleton width={112} height={14} />
                <Skeleton width={100} height={14} />
                <Skeleton width={170} height={14} />
              </>
            )}
          </div>
        </div>
      </section>

      <section className="filter-card" aria-label="筛选文档">
        <div className="filter-top">
          <div className="category-tabs" role="tablist" aria-label="文档分类">
            <button
              type="button"
              role="tab"
              aria-selected={category === undefined}
              className={cx('cat-tab', category === undefined && 'active')}
              onClick={() => {
                selectCategory(undefined);
              }}
            >
              全部
              {stats ? <span className="cat-count">{formatNumber(stats.totalDocs)}</span> : null}
            </button>
            {CATEGORY_ORDER.map((item) => (
              <button
                type="button"
                role="tab"
                key={item}
                aria-selected={category === item}
                className={cx('cat-tab', category === item && 'active')}
                onClick={() => {
                  selectCategory(category === item ? undefined : item);
                }}
              >
                {CATEGORY_LABELS[item]}
                {stats ? (
                  <span className="cat-count">{formatNumber(stats.byCategory[item])}</span>
                ) : null}
              </button>
            ))}
          </div>
          {hasFilters ? (
            <button type="button" className="filter-clear" onClick={clearFilters}>
              <Icon name="x" size={14} /> 清空过滤
            </button>
          ) : null}
        </div>

        <div className="filter-rows">
          <div className="filter-row">
            <span className="filter-label">
              <Icon name="folder" size={15} /> 目录
            </span>
            <div className="chips">
              <button
                type="button"
                className={cx('chip', directory === undefined && 'active')}
                onClick={() => {
                  selectDirectory(undefined);
                }}
              >
                全部目录
              </button>
              {visibleDirectories.map((entry) => (
                <button
                  type="button"
                  key={entry.value}
                  className={cx('chip', directory === entry.value && 'active')}
                  onClick={() => {
                    selectDirectory(directory === entry.value ? undefined : entry.value);
                  }}
                >
                  <span className="chip-text">{entry.value}</span>
                  <span className="chip-count">{entry.count}</span>
                </button>
              ))}
              {!stats && statsQuery.isPending ? (
                <>
                  <Skeleton width={88} height={26} radius={999} />
                  <Skeleton width={68} height={26} radius={999} />
                </>
              ) : null}
              {stats && stats.byDirectory.length === 0 ? (
                <span className="chips-empty">暂无目录</span>
              ) : null}
              {directories.length > DIRECTORY_PREVIEW_LIMIT ? (
                <button
                  type="button"
                  className="chip-toggle"
                  onClick={() => {
                    setShowAllDirectories((prev) => !prev);
                  }}
                >
                  {showAllDirectories ? '收起' : `展开全部 ${directories.length} 个`}
                  <Icon
                    name="chevron-down"
                    size={13}
                    className={showAllDirectories ? 'flip-y' : undefined}
                  />
                </button>
              ) : null}
            </div>
          </div>

          <div className="filter-row">
            <span className="filter-label">
              <Icon name="tag" size={15} /> 标签
            </span>
            <div className="chips">
              <button
                type="button"
                className={cx('chip', tag === undefined && 'active')}
                onClick={() => {
                  selectTag(undefined);
                }}
              >
                全部标签
              </button>
              {selectedTagOutsideList ? (
                <button
                  type="button"
                  className="chip active"
                  onClick={() => {
                    selectTag(undefined);
                  }}
                >
                  <span className="chip-text">#{tag}</span>
                  <span className="chip-count">
                    <Icon name="x" size={11} />
                  </span>
                </button>
              ) : null}
              {visibleTags.map((entry) => (
                <button
                  type="button"
                  key={entry.value}
                  className={cx('chip', 'chip--tag', tag === entry.value && 'active')}
                  onClick={() => {
                    selectTag(tag === entry.value ? undefined : entry.value);
                  }}
                >
                  <span className="chip-text">#{entry.value}</span>
                  <span className="chip-count">{entry.count}</span>
                </button>
              ))}
              {!stats && statsQuery.isPending ? (
                <>
                  <Skeleton width={62} height={26} radius={999} />
                  <Skeleton width={84} height={26} radius={999} />
                  <Skeleton width={72} height={26} radius={999} />
                </>
              ) : null}
              {stats && stats.tags.length === 0 ? (
                <span className="chips-empty">暂无标签</span>
              ) : null}
              {tags.length > TAG_PREVIEW_LIMIT ? (
                <button
                  type="button"
                  className="chip-toggle"
                  onClick={() => {
                    setShowAllTags((prev) => !prev);
                  }}
                >
                  {showAllTags ? '收起' : `展开全部 ${tags.length} 个`}
                  <Icon
                    name="chevron-down"
                    size={13}
                    className={showAllTags ? 'flip-y' : undefined}
                  />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {statsQuery.isError ? (
          <div className="filter-warning">
            <Icon name="alert" size={14} /> 分类计数与筛选项加载失败：
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                void statsQuery.refetch();
              }}
            >
              重试
            </button>
          </div>
        ) : null}
      </section>

      <div id="docs-results" className="docs-results">
        {loadingInitial ? (
          <div className="docs-grid" aria-busy="true" aria-label="正在加载文档">
            {Array.from({ length: SKELETON_COUNT }, (_, index) => (
              <DocCardSkeleton key={index} />
            ))}
          </div>
        ) : isError && !resultsMeta ? (
          <ErrorState
            error={error}
            onRetry={retryActive}
            title={isSearching ? '搜索失败' : '文档列表加载失败'}
          />
        ) : (
          <>
            <div className="results-head">
              <div className="results-summary">
                {isSearching && searchData ? (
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
                ) : resultsMeta ? (
                  <span className="results-count">
                    共 <strong>{formatNumber(resultsMeta.total)}</strong> 篇文档
                    {hasFilters ? '（已筛选）' : ''}
                  </span>
                ) : null}
                {fetching && resultsMeta ? (
                  <span className="fetching-hint">
                    <Spinner size="sm" label="更新中" /> 更新中…
                  </span>
                ) : null}
              </div>
              <div className="results-actions">
                {isSearching && searchData?.mode === 'like' ? (
                  <span className="results-note">
                    <Icon name="info" size={13} /> 查询含短词，已回退 LIKE 扫描
                  </span>
                ) : null}
                {hasFilters ? (
                  <button type="button" className="link-btn" onClick={clearFilters}>
                    <Icon name="x" size={13} /> 清空过滤
                  </button>
                ) : null}
              </div>
            </div>

            {isError && resultsMeta ? (
              <div className="results-inline-error" role="alert">
                <Icon name="alert" size={15} /> 刷新失败：{getErrorMessage(error)}
                <button type="button" className="link-btn" onClick={retryActive}>
                  重试
                </button>
              </div>
            ) : null}

            {cards.length > 0 ? (
              <>
                <div className="docs-grid" aria-busy={fetching}>
                  {cards.map((card) => (
                    <DocCard key={card.id} doc={card} />
                  ))}
                </div>
                <Pagination
                  page={resultsMeta?.page ?? page}
                  totalPages={resultsMeta?.totalPages ?? 0}
                  total={resultsMeta?.total ?? 0}
                  unit={isSearching ? '条结果' : '篇文档'}
                  onPageChange={changePage}
                />
              </>
            ) : (
              renderEmptyState()
            )}
          </>
        )}
      </div>
    </div>
  );
}
