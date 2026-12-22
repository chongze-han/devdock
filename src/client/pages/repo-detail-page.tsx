import { Fragment, useState } from 'react';
import type { DocSummary } from '@shared/index.js';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useDocRepo, useRemoveRepo, useRepoDocs, useSyncRepo } from '../api/docs';
import { ApiErrorBanner, Banner } from '../components/banner';
import { ConfirmDialog } from '../components/confirm-dialog';
import { DocRow, type DocRowModel } from '../components/doc-row';
import { Icon } from '../components/icon';
import { Pagination } from '../components/pagination';
import { ProviderBadge } from '../components/repo-badge';
import { RepoFolderTree } from '../components/repo-folder-tree';
import { Badge, EmptyState, ErrorState, Skeleton, Spinner } from '../components/ui';
import { useDocumentTitle } from '../hooks/use-document-title';
import { cx } from '../lib/class-names';
import { ApiError } from '../lib/errors';
import { formatDateTime, formatNumber } from '../lib/format';
import { formatCommit, parseRepoPage, repoQueryParams } from '../lib/repos';
import { findRepoFolder, getChildFolders, getFolderBreadcrumb } from '../lib/repo-tree';

function toRepoDocRow(doc: DocSummary): DocRowModel {
  return {
    id: doc.id,
    title: doc.title,
    category: doc.category,
    tags: doc.tags,
    date: doc.date,
    directory: doc.directory,
    path: doc.path,
    description: doc.description,
    excerpt: doc.excerpt,
  };
}

function RepoDetailSkeleton() {
  return (
    <div className="repo-detail" aria-busy="true" aria-label="正在加载仓库">
      <div className="repo-hero card">
        <div className="repo-hero-main">
          <Skeleton width={92} height={22} radius={999} />
          <Skeleton width="48%" height={32} />
          <Skeleton width="62%" height={14} />
          <div className="skeleton-card-lines">
            <Skeleton width="92%" height={14} />
            <Skeleton width="70%" height={14} />
          </div>
        </div>
      </div>
      <div className="repo-layout">
        <div className="repo-sidebar card">
          <Skeleton width="46%" height={18} />
          <div className="skeleton-card-lines">
            <Skeleton width="90%" height={16} />
            <Skeleton width="76%" height={16} />
            <Skeleton width="84%" height={16} />
            <Skeleton width="64%" height={16} />
          </div>
        </div>
        <div className="repo-content">
          <div className="repo-section card">
            <Skeleton width="32%" height={22} />
            <div className="skeleton-card-lines">
              <Skeleton width="100%" height={18} />
              <Skeleton width="88%" height={18} />
            </div>
          </div>
          <div className="repo-section card">
            <Skeleton width="24%" height={22} />
            <div className="skeleton-card-lines">
              <Skeleton width="100%" height={64} radius={12} />
              <Skeleton width="100%" height={64} radius={12} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * `/repos/:name` — repository workspace.
 *
 * Left: collapsible folder tree built from the flat `repo.folders` metadata.
 * Right: breadcrumb, direct subfolder tiles and the direct documents of the
 * current folder (server-side non-recursive `/docs?repo=&folder=`). The folder
 * and page live in the URL query so refresh and deep links work.
 */
export function RepoDetailPage() {
  const params = useParams<{ name: string }>();
  const repoName = params.name ?? '';
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const folder = searchParams.get('folder') ?? '';
  const page = parseRepoPage(searchParams.get('page'));
  const repoQuery = useDocRepo(repoName || null);
  const repo = repoQuery.data;
  useDocumentTitle(repo?.title ? `${repo.title} · 仓库` : '仓库详情');

  const notFound = repoQuery.error instanceof ApiError && repoQuery.error.isNotFound;
  const folderExists = !repo || folder === '' || repo.folders.some((item) => item.path === folder);
  const docsQuery = useRepoDocs(repoName || null, folder, page, {
    enabled: repoQuery.isSuccess && folderExists,
  });
  const syncRepo = useSyncRepo();
  const removeRepo = useRemoveRepo();
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const syncing = syncRepo.isPending;

  function selectFolder(nextFolder: string): void {
    setSearchParams(repoQueryParams(nextFolder, 1), { replace: false });
    setTreeOpen(false);
  }

  function changePage(nextPage: number): void {
    setSearchParams(repoQueryParams(folder, nextPage), { replace: false });
    window.requestAnimationFrame(() => {
      document.getElementById('repo-docs')?.scrollIntoView({ block: 'start' });
    });
  }

  async function handleSync(): Promise<void> {
    if (!repo || syncing) {
      return;
    }
    setSyncNotice(null);
    try {
      const result = await syncRepo.mutateAsync(repo.name);
      const { reindex } = result;
      const detail = result.repo.title || repo.title;
      const errors = reindex.errors.length > 0 ? `，${reindex.errors.length} 篇存在解析错误` : '';
      setSyncNotice(
        `仓库「${detail}」同步完成：新增/更新 ${formatNumber(reindex.indexed)} 篇，未变化 ${formatNumber(reindex.unchanged)} 篇，移除 ${formatNumber(reindex.removed)} 篇${errors}。`,
      );
    } catch {
      // The mutation error is rendered by the ApiErrorBanner below; the repo
      // detail refetch keeps any server-side `syncError` visible as well.
    }
  }

  if (repoQuery.isPending) {
    return <RepoDetailSkeleton />;
  }

  if (notFound) {
    return (
      <div className="repo-detail">
        <div className="doc-crumb-row">
          <Link to="/" className="back-link">
            <Icon name="arrow-left" size={16} /> 返回文档库
          </Link>
        </div>
        <div className="state-page-card card">
          <EmptyState
            icon="git"
            title="没有找到这个仓库"
            description={
              <>
                仓库「{repoName || '未知'}
                」可能已被移除，或者从未添加到文档库。可以返回文档库重新查看已添加的仓库。
              </>
            }
            action={
              <Link to="/" className="btn btn-primary">
                <Icon name="docs" size={16} /> 返回文档库
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (repoQuery.isError && !repo) {
    return (
      <div className="repo-detail">
        <div className="doc-crumb-row">
          <Link to="/" className="back-link">
            <Icon name="arrow-left" size={16} /> 返回文档库
          </Link>
        </div>
        <ErrorState
          error={repoQuery.error}
          title="仓库加载失败"
          onRetry={() => {
            void repoQuery.refetch();
          }}
        />
      </div>
    );
  }

  if (!repo) {
    return null;
  }

  const childFolders = folderExists ? getChildFolders(repo.folders, folder || null) : [];
  const breadcrumb = getFolderBreadcrumb(repo.folders, folder);
  const currentFolderMeta = folder ? findRepoFolder(repo.folders, folder) : undefined;
  const currentDirectCount = folder === '' ? repo.rootDocs : (currentFolderMeta?.directDocs ?? 0);
  const docs = docsQuery.data?.items ?? [];
  const docsTotal = docsQuery.data?.total ?? currentDirectCount;
  const commitLabel = formatCommit(repo.lastCommit);

  return (
    <div className="repo-detail">
      <div className="doc-crumb-row">
        <Link to="/" className="back-link">
          <Icon name="arrow-left" size={16} /> 返回文档库
        </Link>
        <span className="doc-crumb-dir">
          <Icon name="git" size={14} /> {repo.owner}/{repo.repo}
        </span>
      </div>

      {syncNotice ? (
        <Banner
          tone="success"
          title="同步完成"
          onClose={() => {
            setSyncNotice(null);
          }}
        >
          <p>{syncNotice}</p>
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

      <header className="repo-hero card">
        <div className="repo-hero-main">
          <div className="repo-hero-top">
            <span className="repo-hero-icon" aria-hidden="true">
              <Icon name="git" size={24} />
            </span>
            <div className="repo-hero-heading">
              <div className="repo-hero-badges">
                <ProviderBadge provider={repo.provider} />
                {repo.syncError ? (
                  <Badge tone="red" dot>
                    同步失败
                  </Badge>
                ) : repo.lastSyncedAt ? (
                  <Badge tone="green" dot>
                    已同步
                  </Badge>
                ) : (
                  <Badge tone="slate" dot>
                    未同步
                  </Badge>
                )}
              </div>
              <h1 className="repo-hero-title">{repo.title}</h1>
              <p className="repo-hero-source" title={repo.sourceUrl}>
                <Icon name="globe" size={14} />
                <span>{repo.host}</span>
                <span className="repo-card-sep" aria-hidden="true">
                  /
                </span>
                <code>
                  {repo.owner}/{repo.repo}
                </code>
              </p>
            </div>
          </div>
          {repo.description ? <p className="repo-hero-desc">{repo.description}</p> : null}
          <div className="repo-hero-meta">
            <span className="repo-meta-item">
              <Icon name="folder" size={14} /> 文档目录 <code>{repo.folder}</code>
            </span>
            <span className="repo-meta-item">
              <Icon name="git" size={14} /> {repo.ref ?? '默认分支'}
            </span>
            {commitLabel ? (
              <span className="repo-meta-item" title={repo.lastCommit ?? undefined}>
                <Icon name="check-circle" size={14} /> 提交 {commitLabel}
              </span>
            ) : null}
            <span className="repo-meta-item">
              <Icon name="clock" size={14} />{' '}
              {repo.lastSyncedAt ? `最近同步 ${formatDateTime(repo.lastSyncedAt)}` : '尚未同步'}
            </span>
          </div>
          {repo.syncError ? (
            <p className="repo-hero-sync-error" role="alert">
              <Icon name="alert" size={14} />
              <span>上次同步失败：{repo.syncError}</span>
            </p>
          ) : null}
        </div>
        <div className="repo-hero-actions">
          <a
            className="btn btn-secondary"
            href={repo.sourceUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            <Icon name="external" size={16} /> 打开源仓库
          </a>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              void handleSync();
            }}
            disabled={syncing}
            aria-label={`同步仓库 ${repo.title}`}
          >
            {syncing ? (
              <Spinner size="sm" label="正在同步仓库" />
            ) : (
              <Icon name="refresh" size={16} />
            )}
            {syncing ? '同步中…' : '同步仓库'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-danger-ghost"
            onClick={() => {
              setConfirmRemoveOpen(true);
            }}
            disabled={syncing}
            aria-label={`移除仓库 ${repo.title}`}
          >
            <Icon name="trash" size={16} /> 移除仓库
          </button>
        </div>
      </header>

      <div className="repo-layout">
        <div className="repo-tree-mobile-toggle-wrap">
          <button
            type="button"
            className="btn btn-secondary btn-sm repo-tree-toggle"
            aria-expanded={treeOpen}
            aria-controls="repo-folder-tree"
            onClick={() => {
              setTreeOpen((prev) => !prev);
            }}
          >
            <Icon name="folder" size={15} /> 文件夹树
            <span className="repo-tree-toggle-count">{repo.counts.folders}</span>
            <Icon name={treeOpen ? 'chevron-down' : 'chevron-right'} size={14} />
          </button>
        </div>

        <div className="repo-content">
          <nav className="repo-breadcrumb" aria-label="当前位置">
            {folder === '' ? (
              <span className="crumb-current" aria-current="page">
                <Icon name="layers" size={14} /> {repo.title}
              </span>
            ) : (
              <button
                type="button"
                className="crumb-link"
                onClick={() => {
                  selectFolder('');
                }}
              >
                <Icon name="layers" size={14} /> {repo.title}
              </button>
            )}
            {breadcrumb.map((crumb, index) => {
              const isLast = index === breadcrumb.length - 1;
              return (
                <Fragment key={crumb.path}>
                  <span className="crumb-sep" aria-hidden="true">
                    /
                  </span>
                  {isLast ? (
                    <span
                      className={cx('crumb-current', !crumb.exists && 'crumb-muted')}
                      aria-current={crumb.exists ? 'page' : undefined}
                    >
                      <Icon name="folder" size={13} /> {crumb.name}
                    </span>
                  ) : crumb.exists ? (
                    <button
                      type="button"
                      className="crumb-link"
                      onClick={() => {
                        selectFolder(crumb.path);
                      }}
                    >
                      <Icon name="folder" size={13} /> {crumb.name}
                    </button>
                  ) : (
                    <span className="crumb-muted">
                      <Icon name="folder" size={13} /> {crumb.name}
                    </span>
                  )}
                </Fragment>
              );
            })}
          </nav>

          {!folderExists ? (
            <div className="repo-section card repo-folder-missing">
              <EmptyState
                icon="folder"
                title="未找到该文件夹"
                description={
                  <>
                    仓库「{repo.title}」中没有文件夹 <code>{folder}</code>
                    。它可能已被移动或删除，可以返回根目录重新选择。
                  </>
                }
                action={
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      selectFolder('');
                    }}
                  >
                    <Icon name="layers" size={16} /> 返回根目录
                  </button>
                }
              />
            </div>
          ) : (
            <>
              {childFolders.length > 0 ? (
                <section className="repo-section" aria-label="子文件夹">
                  <div className="repo-section-head">
                    <h2 className="repo-section-title">
                      <Icon name="folder" size={15} /> 子文件夹
                    </h2>
                    <span className="repo-section-count">{childFolders.length} 个</span>
                  </div>
                  <div className="folder-tiles">
                    {childFolders.map((child) => (
                      <button
                        key={child.path}
                        type="button"
                        className="folder-tile card"
                        onClick={() => {
                          selectFolder(child.path);
                        }}
                      >
                        <span className="folder-tile-icon" aria-hidden="true">
                          <Icon name="folder" size={20} />
                        </span>
                        <span className="folder-tile-body">
                          <span className="folder-tile-name">{child.name}</span>
                          <span className="folder-tile-meta">
                            {formatNumber(child.docCount)} 篇文档 · {formatNumber(child.directDocs)}{' '}
                            篇直接文档
                          </span>
                        </span>
                        <Icon name="chevron-right" size={16} className="folder-tile-arrow" />
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              <section className="repo-section" id="repo-docs" aria-label="文件夹文档">
                <div className="repo-section-head">
                  <h2 className="repo-section-title">
                    <Icon name="file-text" size={15} /> 文档
                  </h2>
                  <span className="repo-section-count">
                    {docsQuery.isFetching && docs.length > 0 ? (
                      <Spinner size="sm" label="正在刷新文档" />
                    ) : null}
                    {formatNumber(docsTotal)} 篇
                  </span>
                </div>
                {docsQuery.isPending ? (
                  <div className="doc-list doc-list--skeleton" aria-busy="true">
                    {Array.from({ length: 3 }, (_, index) => (
                      <div className="doc-row card" key={index}>
                        <div className="skeleton-card-lines">
                          <Skeleton width="42%" height={20} />
                          <Skeleton width="92%" height={14} />
                          <Skeleton width="64%" height={14} />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : docsQuery.isError ? (
                  <ErrorState
                    error={docsQuery.error}
                    title="文档列表加载失败"
                    onRetry={() => {
                      void docsQuery.refetch();
                    }}
                  />
                ) : docs.length === 0 ? (
                  <div className="repo-empty card">
                    <EmptyState
                      icon="file-text"
                      title="这个文件夹暂无文档"
                      description={
                        folder
                          ? '该文件夹下没有直接收录的 Markdown 文档；可以进入上方的子文件夹，或从文件夹树切换位置。'
                          : '当前仓库的文档根目录里没有直接收录的 Markdown 文档；可以查看子文件夹，或点击「同步仓库」重新拉取。'
                      }
                    />
                  </div>
                ) : (
                  <>
                    <div className="doc-list">
                      {docs.map((doc) => (
                        <DocRow key={doc.id} doc={toRepoDocRow(doc)} />
                      ))}
                    </div>
                    <Pagination
                      page={docsQuery.data?.page ?? page}
                      totalPages={docsQuery.data?.totalPages ?? 1}
                      total={docsTotal}
                      onPageChange={changePage}
                    />
                  </>
                )}
              </section>
            </>
          )}
        </div>

        <aside
          className={cx('repo-sidebar', 'card', treeOpen && 'repo-sidebar--open')}
          aria-label="仓库文件夹"
        >
          <div className="repo-sidebar-head">
            <h2 className="repo-sidebar-title">
              <Icon name="folder" size={16} /> 文件夹
            </h2>
            <span className="repo-sidebar-count">{formatNumber(repo.counts.folders)} 个</span>
          </div>
          <RepoFolderTree
            rootDocs={repo.rootDocs}
            folders={repo.folders}
            currentFolder={folderExists ? folder : ''}
            onSelect={selectFolder}
          />
        </aside>
      </div>

      {confirmRemoveOpen ? (
        <ConfirmDialog
          title={`移除仓库「${repo.title}」？`}
          description={
            <>
              <p>
                将从文档库移除该仓库及其 {formatNumber(repo.counts.docs)} 篇文档索引；GitHub/Gitea
                上的源仓库不会被删除，之后仍可重新添加。
              </p>
              <p>移除后，当前的文件夹与文档链接将失效。</p>
            </>
          }
          confirmLabel="确认移除"
          tone="danger"
          icon="trash"
          onClose={() => {
            setConfirmRemoveOpen(false);
          }}
          onConfirm={async () => {
            await removeRepo.mutateAsync(repo.name);
            void navigate('/', {
              replace: true,
              state: { notice: `仓库「${repo.title}」已移除。` },
            });
          }}
        />
      ) : null}
    </div>
  );
}
