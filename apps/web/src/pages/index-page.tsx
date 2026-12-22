import { useState } from 'react';
import type { ReindexResponse } from '@devdock/shared';
import { Link } from 'react-router-dom';
import { useDocStats, useReindex } from '../api/docs';
import { ApiErrorBanner, Banner } from '../components/banner';
import { Icon, type IconName } from '../components/icon';
import { Badge, ErrorState, Skeleton, Spinner } from '../components/ui';
import { useDocumentTitle } from '../hooks/use-document-title';
import { CATEGORY_LABELS, CATEGORY_ORDER } from '../lib/categories';
import { cx } from '../lib/class-names';
import {
  formatBytes,
  formatClock,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatPercent,
} from '../lib/format';
import { repoPath } from '../lib/repos';

type StatTone = 'teal' | 'blue' | 'amber' | 'purple' | 'green' | 'slate';

interface StatCardProps {
  icon: IconName;
  tone: StatTone;
  label: string;
  value: string;
  note: string;
  small?: boolean;
}

function StatCard({ icon, tone, label, value, note, small = false }: StatCardProps) {
  return (
    <div className="stat-card">
      <div className="stat-card-top">
        <span className={cx('stat-icon', `stat-icon--${tone}`)}>
          <Icon name={icon} size={18} />
        </span>
        <span className="stat-label">{label}</span>
      </div>
      <div className={cx('stat-value', small && 'stat-value--small')}>{value}</div>
      <div className="stat-note">{note}</div>
    </div>
  );
}

function IndexSkeleton() {
  return (
    <div className="index-skeleton" aria-busy="true" aria-label="正在加载索引统计">
      <div className="stat-grid">
        {Array.from({ length: 6 }, (_, index) => (
          <div className="stat-card" key={index}>
            <Skeleton width="52%" height={16} />
            <Skeleton width="44%" height={30} />
            <Skeleton width="86%" height={12} />
          </div>
        ))}
      </div>
      <div className="index-grid">
        <div className="card">
          <Skeleton width="36%" height={20} />
          <div className="skeleton-card-lines">
            <Skeleton width="100%" height={16} />
            <Skeleton width="88%" height={16} />
            <Skeleton width="72%" height={16} />
          </div>
        </div>
        <div className="card">
          <Skeleton width="36%" height={20} />
          <div className="skeleton-card-lines">
            <Skeleton width="100%" height={16} />
            <Skeleton width="88%" height={16} />
            <Skeleton width="72%" height={16} />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * `/index` — index statistics, repository sources, indexing errors, the
 * FTS5 trigram + LIKE fallback explainer and the rebuild action. A successful
 * rebuild invalidates repository cards, document lists, search results and stats.
 */
export function IndexPage() {
  useDocumentTitle('索引与检索');
  const statsQuery = useDocStats({ refetchInterval: 5_000 });
  const reindex = useReindex();
  const [lastResult, setLastResult] = useState<ReindexResponse | null>(null);
  const stats = statsQuery.data;
  const reindexing = reindex.isPending;
  const indexingNow = stats?.indexing ?? false;
  const reindexDisabled = reindexing || indexingNow;
  const errorCount = stats?.errors.length ?? 0;
  const activeCategories = stats
    ? CATEGORY_ORDER.filter((category) => stats.byCategory[category] > 0).length
    : 0;

  async function handleReindex(): Promise<void> {
    if (reindexDisabled) {
      return;
    }
    setLastResult(null);
    const result = await reindex.mutateAsync().catch(() => null);
    if (result) {
      setLastResult(result);
    }
  }

  return (
    <div className="index-page">
      <header className="page-head">
        <div className="page-head-main">
          <div className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            INDEX &amp; SEARCH
          </div>
          <h1 className="page-title">索引与检索</h1>
          <p className="page-sub">
            查看文档索引统计、仓库来源与错误，并随时触发增量重建；重建完成后仓库卡片、文档库与搜索结果会自动刷新。
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void statsQuery.refetch();
            }}
          >
            <Icon name="refresh" size={16} className={statsQuery.isFetching ? 'spin' : undefined} />
            {statsQuery.isFetching ? '刷新中…' : '刷新统计'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              void handleReindex();
            }}
            disabled={reindexDisabled}
          >
            {reindexing ? (
              <Spinner size="sm" label="正在重建索引" />
            ) : (
              <Icon name="sparkles" size={16} />
            )}
            {reindexing ? '正在重建索引…' : indexingNow ? '索引进行中…' : '重建索引'}
          </button>
        </div>
      </header>

      {stats ? (
        <div className="sync-bar">
          <span className="sync-item">
            <span className="status-dot status-dot--ok" /> 统计每 5 秒自动刷新（页面不可见时暂停）
          </span>
          {statsQuery.dataUpdatedAt > 0 ? (
            <span className="sync-item">
              <Icon name="clock" size={13} /> 最近更新 {formatClock(statsQuery.dataUpdatedAt)}
            </span>
          ) : null}
          {statsQuery.isFetching ? (
            <span className="fetching-hint">
              <Spinner size="sm" label="刷新统计" /> 刷新中…
            </span>
          ) : null}
        </div>
      ) : null}

      <p className="reindex-note">
        <Icon name="info" size={14} /> 重建为增量扫描：mtime / size
        未变化的文件会跳过；内容变化、新增或删除的文件会被同步到索引，
        并刷新仓库卡片、文档库、搜索结果与统计。重建期间仍可正常浏览文档。
      </p>

      {reindex.isError ? (
        <ApiErrorBanner
          error={reindex.error}
          title="重建索引失败"
          onClose={() => {
            reindex.reset();
          }}
        />
      ) : null}

      {statsQuery.isPending ? (
        <IndexSkeleton />
      ) : statsQuery.isError && !stats ? (
        <ErrorState
          error={statsQuery.error}
          title="索引统计加载失败"
          onRetry={() => {
            void statsQuery.refetch();
          }}
        />
      ) : stats ? (
        <>
          {statsQuery.isError ? (
            <Banner
              tone="warning"
              title="统计刷新失败"
              action={
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    void statsQuery.refetch();
                  }}
                >
                  重试
                </button>
              }
            >
              当前显示的是最近一次成功获取的数据：
              {statsQuery.error instanceof Error ? statsQuery.error.message : '未知错误'}
            </Banner>
          ) : null}

          {lastResult ? (
            <section className="card result-card" aria-label="索引重建结果">
              <div className="result-head">
                <div className="result-title-wrap">
                  <span className="state-icon state-icon--success">
                    <Icon name="check-circle" size={22} />
                  </span>
                  <div>
                    <h2 className="panel-title">索引重建完成</h2>
                    <p className="panel-desc">
                      完成于 {formatDateTime(lastResult.completedAt)} · 耗时{' '}
                      {formatDuration(lastResult.durationMs)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭重建结果"
                  onClick={() => {
                    setLastResult(null);
                  }}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
              <div className="result-stats">
                <div className="result-stat">
                  <span className="result-stat-value">{formatNumber(lastResult.indexed)}</span>
                  <span className="result-stat-label">新增 / 更新</span>
                </div>
                <div className="result-stat">
                  <span className="result-stat-value">{formatNumber(lastResult.unchanged)}</span>
                  <span className="result-stat-label">未变化（跳过）</span>
                </div>
                <div className="result-stat">
                  <span className="result-stat-value">{formatNumber(lastResult.removed)}</span>
                  <span className="result-stat-label">已移除</span>
                </div>
                <div
                  className={cx(
                    'result-stat',
                    lastResult.errors.length > 0 && 'result-stat--error',
                  )}
                >
                  <span className="result-stat-value">
                    {formatNumber(lastResult.errors.length)}
                  </span>
                  <span className="result-stat-label">处理失败</span>
                </div>
                <div className="result-stat">
                  <span className="result-stat-value">{formatNumber(lastResult.total)}</span>
                  <span className="result-stat-label">文档总数</span>
                </div>
              </div>
              {lastResult.errors.length > 0 ? (
                <div className="result-errors">
                  <strong>
                    <Icon name="alert" size={14} /> 以下文件未能索引：
                  </strong>
                  <ul>
                    {lastResult.errors.map((error) => (
                      <li key={`${error.id}-${error.failedAt}`}>
                        <code>{error.id}</code>
                        <span>{error.error}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="result-ok">
                  <Icon name="check-circle" size={15} /> 所有文档均已成功处理，没有新增索引错误。
                </p>
              )}
            </section>
          ) : null}

          <div className="stat-grid">
            <StatCard
              icon="file-text"
              tone="teal"
              label="文档总数"
              value={formatNumber(stats.totalDocs)}
              note="已成功索引的 Markdown 文档"
            />
            <StatCard
              icon="tag"
              tone="blue"
              label="标签"
              value={formatNumber(stats.totalTags)}
              note="全部文档去重后的标签数"
            />
            <StatCard
              icon="folder"
              tone="amber"
              label="目录"
              value={formatNumber(stats.byDirectory.length)}
              note="按文档所在目录聚合"
            />
            <StatCard
              icon="layers"
              tone="purple"
              label="分类"
              value={`${activeCategories} / ${CATEGORY_ORDER.length}`}
              note="有文档的类别 / 全部类别"
            />
            <StatCard
              icon="database"
              tone="green"
              label="数据库大小"
              value={formatBytes(stats.dbSizeBytes)}
              note="SQLite 主库 + WAL 文件"
            />
            <StatCard
              icon="clock"
              tone="slate"
              label="上次索引"
              value={stats.lastIndexedAt ? formatDateTime(stats.lastIndexedAt) : '尚未索引'}
              note={stats.indexing ? '索引任务进行中…' : '索引器最近一次完成时间'}
              small={Boolean(stats.lastIndexedAt)}
            />
          </div>

          <div className="index-grid">
            <section className="card repo-sources-card">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    <span className="panel-icon">
                      <Icon name="git" size={17} />
                    </span>
                    仓库来源
                  </h2>
                  <p className="panel-desc">
                    文档库由已添加的 GitHub / Gitea 仓库提供；重建索引会同步这些仓库的全部文档。
                  </p>
                </div>
                <Badge tone={stats.repos.length > 0 ? 'green' : 'slate'} dot>
                  {stats.repos.length} 个仓库
                </Badge>
              </div>
              <div className="repo-source-status">
                <span className="repo-source-status-label">索引任务</span>
                <span className="repo-source-status-value">
                  <span
                    className={cx(
                      'status-dot',
                      stats.indexing ? 'status-dot--checking' : 'status-dot--ok',
                    )}
                  />
                  {stats.indexing ? '正在索引…' : '空闲'}
                </span>
              </div>
              {stats.repos.length > 0 ? (
                <ul className="repo-source-list">
                  {stats.repos.map((repo) => (
                    <li key={repo.name}>
                      <Link to={repoPath(repo.name)} className="repo-source-link">
                        <span className="repo-source-icon" aria-hidden="true">
                          <Icon name="git" size={16} />
                        </span>
                        <span className="repo-source-main">
                          <span className="repo-source-title">{repo.title}</span>
                          <code className="repo-source-name">{repo.name}</code>
                        </span>
                        <span className="repo-source-count">{formatNumber(repo.docCount)} 篇</span>
                        <Icon name="arrow-right" size={15} />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="errors-empty repo-sources-empty">
                  <span className="state-icon state-icon--success">
                    <Icon name="git" size={22} />
                  </span>
                  <div>
                    <strong>还没有文档仓库</strong>
                    <p>到文档库添加一个 GitHub / Gitea 仓库后，这里会显示仓库来源与文档数量。</p>
                  </div>
                </div>
              )}
              <div className="repo-source-foot">
                <Link to="/" className="link-btn">
                  <Icon name="plus" size={14} /> 管理仓库
                </Link>
                <span className="muted">在文档库中添加、同步或移除仓库。</span>
              </div>
            </section>

            <section className="card fts-card">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    <span className="panel-icon">
                      <Icon name="search" size={17} />
                    </span>
                    检索方案
                  </h2>
                  <p className="panel-desc">
                    SQLite FTS5 trigram 分词 + 短查询 LIKE 回退，兼顾中文搜索与结果完整性。
                  </p>
                </div>
                <span className="badge badge--purple">
                  <Icon name="database" size={12} /> FTS5 · {stats.fts.tokenizer}
                </span>
              </div>
              <div className="fts-flow" aria-label="检索路径">
                <div className="fts-node">
                  <span className="fts-node-title">用户查询</span>
                  <span className="fts-node-sub">按空白拆分为多个词</span>
                </div>
                <span className="fts-arrow" aria-hidden="true">
                  <Icon name="arrow-right" size={16} />
                </span>
                <div className="fts-branch">
                  <div className="fts-branch-row">
                    <span className="fts-branch-tag fts-branch-tag--yes">是</span>
                    <div className="fts-node fts-node--fts">
                      <span className="fts-node-title">FTS5 trigram 索引</span>
                      <span className="fts-node-sub">
                        每个词 ≥ {stats.fts.minMatchLength} 字符 · 多词 AND · BM25 排序
                      </span>
                    </div>
                  </div>
                  <div className="fts-branch-row">
                    <span className="fts-branch-tag fts-branch-tag--no">否</span>
                    <div className="fts-node fts-node--like">
                      <span className="fts-node-title">LIKE 回退扫描</span>
                      <span className="fts-node-sub">
                        含短词时触发 · 最多扫描 5000 行，在内存中过滤并高亮
                      </span>
                    </div>
                  </div>
                </div>
              </div>
              <ul className="fts-notes">
                <li>
                  <strong>权重：</strong>FTS5 路径按 BM25 排序，标题权重最高，其次标签、路径、正文。
                </li>
                <li>
                  <strong>短词限制：</strong>trigram 至少需要 {stats.fts.minMatchLength}{' '}
                  个字符；「机器学习」可走索引， 两字中文或一两个字母会回退 LIKE（受 5000
                  行扫描上限影响）。
                </li>
                <li>
                  <strong>结果高亮：</strong>服务端先转义纯文本再插入 &lt;mark&gt;，前端仅渲染该安全
                  snippet。
                </li>
              </ul>
              <div className="fts-config-row">
                <span>
                  tokenizer <code>{stats.fts.tokenizer}</code>
                </span>
                <span>
                  minMatchLength <code>{stats.fts.minMatchLength}</code>
                </span>
                <span>
                  fallback <code>{stats.fts.fallback}</code>
                </span>
              </div>
            </section>
          </div>

          <div className="index-grid">
            <section className="card categories-card">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    <span className="panel-icon">
                      <Icon name="layers" size={17} />
                    </span>
                    分类分布
                  </h2>
                  <p className="panel-desc">
                    按文档分类统计，共 {formatNumber(stats.totalDocs)} 篇。
                  </p>
                </div>
              </div>
              <div className="category-bars">
                {CATEGORY_ORDER.map((category) => {
                  const count = stats.byCategory[category];
                  const percent = formatPercent(count, stats.totalDocs);
                  return (
                    <div className="category-bar-row" key={category}>
                      <span className="category-bar-label">
                        <span className={cx('category-dot', `category-dot--${category}`)} />
                        {CATEGORY_LABELS[category]}
                      </span>
                      <div className="category-bar-track">
                        <div
                          className={cx('category-bar-fill', `category-bar-fill--${category}`)}
                          style={{ width: count > 0 ? `${Math.max(percent, 3)}%` : '0%' }}
                        />
                      </div>
                      <span className="category-bar-count">
                        {formatNumber(count)}
                        <span className="category-bar-pct">{percent}%</span>
                      </span>
                    </div>
                  );
                })}
              </div>
              {stats.totalDocs === 0 ? (
                <p className="muted">暂无文档，重建索引后会显示分类分布。</p>
              ) : null}
            </section>

            <section className="card errors-card">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">
                    <span className="panel-icon">
                      <Icon name="alert" size={17} />
                    </span>
                    索引错误
                  </h2>
                  <p className="panel-desc">
                    解析失败、frontmatter 无效或读取失败的文件会记录在这里，不影响其他文档。
                  </p>
                </div>
                <Badge tone={errorCount > 0 ? 'red' : 'green'} dot>
                  {errorCount > 0 ? `${errorCount} 个错误` : '无错误'}
                </Badge>
              </div>
              {stats.errors.length > 0 ? (
                <ul className="errors-list">
                  {stats.errors.map((error, index) => (
                    <li key={`${error.id}-${index}`} className="error-item">
                      <span className="error-icon">
                        <Icon name="alert" size={16} />
                      </span>
                      <div className="error-body">
                        <div className="error-head">
                          <code className="error-id">{error.id}</code>
                          <span className="error-time">{formatDateTime(error.failedAt)}</span>
                        </div>
                        <p className="error-msg">{error.error}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="errors-empty">
                  <span className="state-icon state-icon--success">
                    <Icon name="check-circle" size={22} />
                  </span>
                  <div>
                    <strong>没有索引错误</strong>
                    <p>所有扫描到的文档都已成功处理。若刚修复了源文件，可重建索引后再次确认。</p>
                  </div>
                </div>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
