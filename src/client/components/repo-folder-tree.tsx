import { useState } from 'react';
import type { DocRepoFolder } from '@shared/index.js';
import { cx } from '../lib/class-names';
import { buildRepoFolderTree, getFolderAncestors, type RepoFolderNode } from '../lib/repo-tree';
import { Icon } from './icon';

export interface RepoFolderTreeProps {
  rootDocs: number;
  folders: DocRepoFolder[];
  currentFolder: string;
  onSelect: (folder: string) => void;
}

interface RepoTreeNodeProps {
  node: RepoFolderNode;
  depth: number;
  currentFolder: string;
  ancestors: string[];
  overrides: Record<string, boolean>;
  onToggle: (path: string, next: boolean) => void;
  onSelect: (folder: string) => void;
}

function RepoTreeNode({
  node,
  depth,
  currentFolder,
  ancestors,
  overrides,
  onToggle,
  onSelect,
}: RepoTreeNodeProps) {
  const { folder, children } = node;
  const hasChildren = children.length > 0;
  const active = folder.path === currentFolder;
  // Top-level nodes and ancestors of the current folder default to open;
  // deeper nodes default to collapsed. Explicit toggles always win so every
  // level can be collapsed/expanded, even the branch holding the current folder.
  const expanded = overrides[folder.path] ?? (ancestors.includes(folder.path) || depth === 0);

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
              overrides={overrides}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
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
  currentFolder,
  onSelect,
}: RepoFolderTreeProps) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const roots = buildRepoFolderTree(folders);
  const ancestors = getFolderAncestors(currentFolder);

  function handleToggle(path: string, next: boolean): void {
    setOverrides((prev) => ({ ...prev, [path]: next }));
  }

  return (
    <nav className="folder-tree" id="repo-folder-tree" aria-label="文件夹树">
      <ul className="tree-root-list">
        <li className="tree-root-item">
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
              overrides={overrides}
              onToggle={handleToggle}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : (
        <p className="tree-empty">这个仓库还没有子文件夹。</p>
      )}
    </nav>
  );
}
