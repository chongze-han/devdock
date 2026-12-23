import type { DocRepoView } from '@shared/index.js';
import { Link } from 'react-router-dom';
import { formatCommit, repoPath } from '../lib/repos';
import { buildRepoFolderTree } from '../lib/repo-tree';
import { formatDateTime, formatNumber } from '../lib/format';
import { Icon } from './icon';
import { ProviderBadge } from './repo-badge';
import { RepoCategoryBadge } from './repo-category-badge';
import { Badge, Spinner } from './ui';

const TOP_FOLDER_PREVIEW_LIMIT = 6;

export interface RepoCardProps {
  repo: DocRepoView;
  syncing?: boolean;
  onSync: (repo: DocRepoView) => void;
  onRemove: (repo: DocRepoView) => void;
}

function RepoStatusBadge({ repo }: { repo: DocRepoView }) {
  if (repo.syncError) {
    return (
      <Badge tone="red" dot>
        同步失败
      </Badge>
    );
  }
  if (repo.lastSyncedAt) {
    return (
      <Badge tone="green" dot>
        已同步
      </Badge>
    );
  }
  return (
    <Badge tone="slate" dot>
      未同步
    </Badge>
  );
}

/**
 * One card per documentation repository (provider repo + selected folder).
 * Sync / remove are delegated to the library page so it can drive the
 * confirm dialog, mutation state and cache invalidation.
 */
export function RepoCard({ repo, syncing = false, onSync, onRemove }: RepoCardProps) {
  const allTopFolders = buildRepoFolderTree(repo.folders).map((node) => node.folder);
  const topFolders = allTopFolders.slice(0, TOP_FOLDER_PREVIEW_LIMIT);
  const remainingFolders = allTopFolders.length - topFolders.length;
  const refLabel = repo.ref ?? '默认分支';
  const commitLabel = formatCommit(repo.lastCommit);
  const detailPath = repoPath(repo.name);

  return (
    <article className="repo-card card" aria-label={`仓库 ${repo.title}`}>
      <header className="repo-card-head">
        <span className="repo-card-icon" aria-hidden="true">
          <Icon name="git" size={21} />
        </span>
        <div className="repo-card-heading">
          <div className="repo-card-badges">
            <ProviderBadge provider={repo.provider} />
            <RepoCategoryBadge category={repo.category} showUncategorized />
            <RepoStatusBadge repo={repo} />
          </div>
          <h2 className="repo-card-title">
            <Link to={detailPath}>{repo.title}</Link>
          </h2>
          <p className="repo-card-source" title={repo.sourceUrl}>
            <Icon name="globe" size={13} />
            <span className="repo-card-host">{repo.host}</span>
            <span className="repo-card-sep" aria-hidden="true">
              /
            </span>
            <code className="repo-card-slug">
              {repo.owner}/{repo.repo}
            </code>
          </p>
        </div>
      </header>

      <p className="repo-card-folder">
        <Icon name="folder" size={14} />
        <span className="repo-card-folder-label">文档目录</span>
        <code>{repo.folder}</code>
      </p>
      {repo.description ? <p className="repo-card-desc">{repo.description}</p> : null}

      <div className="repo-card-stats">
        <span className="repo-card-stat">
          <strong>{formatNumber(repo.counts.docs)}</strong> 篇文档
        </span>
        <span className="repo-card-stat">
          <strong>{formatNumber(repo.counts.folders)}</strong> 个文件夹
        </span>
        <span className="repo-card-stat">
          <strong>{formatNumber(repo.counts.tags)}</strong> 个标签
        </span>
      </div>

      {repo.syncError ? (
        <p className="repo-card-sync-error">
          <Icon name="alert" size={14} />
          <span>同步失败：{repo.syncError}</span>
        </p>
      ) : null}

      {topFolders.length > 0 || repo.rootDocs > 0 ? (
        <div className="repo-card-folders">
          <span className="repo-card-folders-label">文件夹预览</span>
          <div className="repo-card-chips">
            {repo.rootDocs > 0 ? (
              <Link className="chip repo-folder-chip" to={detailPath} title="根目录">
                <Icon name="folder" size={13} />
                <span className="chip-text">根目录</span>
                <span className="chip-count">{repo.rootDocs}</span>
              </Link>
            ) : null}
            {topFolders.map((folder) => (
              <Link
                key={folder.path}
                className="chip repo-folder-chip"
                to={repoPath(repo.name, folder.path)}
                title={folder.path}
              >
                <Icon name="folder" size={13} />
                <span className="chip-text">{folder.name}</span>
                <span className="chip-count">{folder.docCount}</span>
              </Link>
            ))}
            {remainingFolders > 0 ? (
              <span className="repo-card-more-folders">+{remainingFolders} 个顶层文件夹</span>
            ) : null}
          </div>
        </div>
      ) : null}

      <footer className="repo-card-foot">
        <div className="repo-card-meta">
          <span className="repo-card-meta-item">
            <Icon name="clock" size={13} />
            {repo.lastSyncedAt ? `最近同步 ${formatDateTime(repo.lastSyncedAt)}` : '尚未同步'}
          </span>
          <span className="repo-card-meta-item">
            <Icon name="git" size={13} /> {refLabel}
          </span>
          {commitLabel ? (
            <span className="repo-card-meta-item" title={repo.lastCommit ?? undefined}>
              <Icon name="check-circle" size={13} /> {commitLabel}
            </span>
          ) : null}
        </div>
        <div className="repo-card-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onSync(repo)}
            disabled={syncing}
            aria-label={`同步仓库 ${repo.title}`}
            title={`同步仓库 ${repo.title}`}
          >
            {syncing ? (
              <Spinner size="sm" label="正在同步仓库" />
            ) : (
              <Icon name="refresh" size={15} />
            )}
            {syncing ? '同步中…' : '同步'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm repo-remove-btn"
            onClick={() => onRemove(repo)}
            disabled={syncing}
            aria-label={`移除仓库 ${repo.title}`}
            title={`移除仓库 ${repo.title}`}
          >
            <Icon name="trash" size={15} />
            移除
          </button>
          <Link
            to={detailPath}
            className="btn btn-primary btn-sm"
            aria-label={`打开仓库 ${repo.title}`}
          >
            打开仓库 <Icon name="arrow-right" size={15} />
          </Link>
        </div>
      </footer>
    </article>
  );
}
