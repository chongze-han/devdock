import { useState } from 'react';
import type { DocRepoFile, DocRepoFolder } from '@shared/index.js';
import { Link } from 'react-router-dom';
import { cx } from '../lib/class-names';
import { docPath } from '../lib/doc-id';
import {
  buildRepoFolderTree,
  getFolderAncestors,
  groupRepoFilesByFolder,
  type RepoFileEntry,
  type RepoFolderNode,
} from '../lib/repo-tree';
import { Icon } from './icon';

export interface RepoFolderTreeProps {
  rootDocs: number;
  folders: DocRepoFolder[];
  /** Indexed Markdown files rendered under their containing folders. */
  files?: readonly DocRepoFile[];
  currentFolder: string;
  onSelect: (folder: string) => void;
}

interface RepoTreeNodeProps {
  node: RepoFolderNode;
  depth: number;
  currentFolder: string;
  ancestors: string[];
  filesByFolder: ReadonlyMap<string, readonly RepoFileEntry[]>;
  overrides: Record<string, boolean>;
  onToggle: (path: string, next: boolean) => void;
  onSelect: (folder: string) => void;
}

function RepoFileItems({ files }: { files: readonly RepoFileEntry[] }) {
  return (
    <>
      {files.map((file) => (
        <li className="tree-item tree-item--file" key={file.id}>
          <Link className="tree-file" to={docPath(file.id)} title={`${file.title} · ${file.path}`}>
            <Icon name="file-text" size={13} />
            <span className="tree-name">{file.name}</span>
          </Link>
        </li>
      ))}
    </>
  );
}

function RepoTreeNode({
  node,
  depth,
  currentFolder,
  ancestors,
  filesByFolder,
  overrides,
  onToggle,
  onSelect,
}: RepoTreeNodeProps) {
  const { folder, children } = node;
  const files = filesByFolder.get(folder.path) ?? [];
  const hasChildren = children.length > 0 || files.length > 0;
  const active = folder.path === currentFolder;
  // Top-level nodes, ancestors and the current folder default to open; deeper
  // nodes default to collapsed. Explicit toggles always win so every level can
  // be collapsed/expanded, even the branch holding the current folder.
  const expanded =
    overrides[folder.path] ??
    (ancestors.includes(folder.path) || depth === 0 || folder.path === currentFolder);

  return (
    <li className="tree-item">
      <div className="tree-row">
        {hasChildren ? (
          <button
            type="button"
            className="tree-toggle"
            aria-label={`${expanded ? '折叠' : '展开'} ${folder.name}`}
            aria-expanded={expanded}
            onClick={() => {
              onToggle(folder.path, !expanded);
            }}
          >
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
          </button>
        ) : (
          <span className="tree-toggle tree-toggle--empty" aria-hidden="true" />
        )}
        <button
          type="button"
          className={cx('tree-select', active && 'active')}
          aria-current={active ? 'true' : undefined}
          title={folder.path}
          onClick={() => {
            onSelect(folder.path);
          }}
        >
          <Icon name="folder" size={15} />
          <span className="tree-name">{folder.name}</span>
          <span className="tree-count">{folder.docCount}</span>
        </button>
      </div>
      {hasChildren && expanded ? (
        <ul className="tree-children">
          {children.map((child) => (
            <RepoTreeNode
              key={child.folder.path}
              node={child}
              depth={depth + 1}
              currentFolder={currentFolder}
              ancestors={ancestors}
              filesByFolder={filesByFolder}
              overrides={overrides}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
          <RepoFileItems files={files} />
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Folder tree built from the server's flat `repo.folders` array. The root row
 * represents direct documents at the selected docs root; nested folders keep
 * their arbitrary depth. Clicking a node selects that folder (URL query is
 * managed by the page).
 */
export function RepoFolderTree({
  rootDocs,
  folders,
  files = [],
  currentFolder,
  onSelect,
}: RepoFolderTreeProps) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const roots = buildRepoFolderTree(folders);
  const ancestors = getFolderAncestors(currentFolder);
  const filesByFolder = groupRepoFilesByFolder(files);
  const rootFiles = filesByFolder.get('') ?? [];
  const rootExpanded = overrides[''] ?? true;

  function handleToggle(path: string, next: boolean): void {
    setOverrides((prev) => ({ ...prev, [path]: next }));
  }

  return (
    <nav className="folder-tree" id="repo-folder-tree" aria-label="目录与文件树">
      <ul className="tree-root-list">
        <li className="tree-root-item">
          <div className="tree-row">
            {rootFiles.length > 0 ? (
              <button
                type="button"
                className="tree-toggle"
                aria-label={`${rootExpanded ? '折叠' : '展开'} 根目录文件`}
                aria-expanded={rootExpanded}
                onClick={() => {
                  handleToggle('', !rootExpanded);
                }}
              >
                <Icon name={rootExpanded ? 'chevron-down' : 'chevron-right'} size={14} />
              </button>
            ) : (
              <span className="tree-toggle tree-toggle--empty" aria-hidden="true" />
            )}
            <button
              type="button"
              className={cx('tree-select', 'tree-select--root', currentFolder === '' && 'active')}
              aria-current={currentFolder === '' ? 'true' : undefined}
              onClick={() => {
                onSelect('');
              }}
            >
              <Icon name="layers" size={15} />
              <span className="tree-name">根目录</span>
              <span className="tree-count">{rootDocs}</span>
            </button>
          </div>
          {rootExpanded && rootFiles.length > 0 ? (
            <ul className="tree-children tree-files">
              <RepoFileItems files={rootFiles} />
            </ul>
          ) : null}
        </li>
      </ul>
      {roots.length > 0 ? (
        <ul className="tree-list">
          {roots.map((node) => (
            <RepoTreeNode
              key={node.folder.path}
              node={node}
              depth={0}
              currentFolder={currentFolder}
              ancestors={ancestors}
              filesByFolder={filesByFolder}
              overrides={overrides}
              onToggle={handleToggle}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : filesByFolder.size === 0 ? (
        <p className="tree-empty">这个仓库还没有文档或子文件夹。</p>
      ) : null}
    </nav>
  );
}
