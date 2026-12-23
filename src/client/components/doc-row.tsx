import type { DocRepoProvider } from '@shared/index.js';
import { Link } from 'react-router-dom';
import { cx } from '../lib/class-names';
import { docPath } from '../lib/doc-id';
import { formatDateLabel } from '../lib/format';
import { Icon } from './icon';
import { RepoBadge } from './repo-badge';

export interface DocRowModel {
  id: string;
  title: string;
  tags: string[];
  date: string | null;
  directory: string;
  /** Repository-relative path (repo detail docs); falls back to `directory`. */
  path?: string | null;
  description?: string | null;
  excerpt?: string;
  /** Server-sanitised search snippet containing only escaped text and `<mark>` tags. */
  snippet?: string | null;
  repo?: { name: string; title: string; provider?: DocRepoProvider } | null;
}

const MAX_VISIBLE_TAGS = 4;

/**
 * Compact document row used by search results on `/` and by the direct-document
 * list on `/repos/:name`. Search rows additionally show the owning repository
 * badge and a highlighted snippet. Document categories were retired in favour
 * of repository categories, so rows only show document tags from the source.
 */
export function DocRow({ doc }: { doc: DocRowModel }) {
  const dateLabel = formatDateLabel(doc.date);
  const fallbackSummary =
    doc.description?.trim() || doc.excerpt?.trim() || '这篇文档还没有摘要，点击阅读全文。';
  const visibleTags = doc.tags.slice(0, MAX_VISIBLE_TAGS);
  const remainingTags = doc.tags.length - visibleTags.length;
  const location = doc.path?.trim() || doc.directory;
  const showTopRow = Boolean(doc.repo) || Boolean(dateLabel);

  return (
    <article className={cx('doc-row', doc.snippet ? 'doc-row--search' : undefined)}>
      <Link to={docPath(doc.id)} className="doc-row-link">
        {showTopRow ? (
          <div className="doc-row-top">
            <span className="doc-row-badges">
              {doc.repo ? (
                <RepoBadge
                  title={doc.repo.title}
                  provider={doc.repo.provider}
                  name={doc.repo.name}
                />
              ) : null}
            </span>
            {dateLabel ? (
              <span className="doc-row-date">
                <Icon name="calendar" size={13} />
                {dateLabel}
              </span>
            ) : null}
          </div>
        ) : null}
        <h3 className="doc-row-title">{doc.title}</h3>
        {doc.snippet ? (
          <p className="doc-row-snippet" dangerouslySetInnerHTML={{ __html: doc.snippet }} />
        ) : (
          <p className="doc-row-excerpt">{fallbackSummary}</p>
        )}
        <div className="doc-row-foot">
          <span className="doc-row-path" title={location}>
            <Icon name="folder" size={13} />
            <span>{location}</span>
          </span>
          <span className={doc.tags.length > 0 ? 'doc-tags' : 'doc-tags doc-tags--empty'}>
            {visibleTags.map((tag) => (
              <span className="tag" key={tag}>
                #{tag}
              </span>
            ))}
            {remainingTags > 0 ? <span className="tag tag--more">+{remainingTags}</span> : null}
          </span>
          <span className="doc-row-read">
            阅读全文 <Icon name="arrow-right" size={14} />
          </span>
        </div>
      </Link>
    </article>
  );
}
