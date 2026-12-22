import type { DocCategory } from '@devdock/shared';
import { Link } from 'react-router-dom';
import { docPath } from '../lib/doc-id';
import { formatDateLabel } from '../lib/format';
import { Icon } from './icon';
import { CategoryBadge } from './ui';

export interface DocCardModel {
  id: string;
  title: string;
  category: DocCategory;
  tags: string[];
  date: string | null;
  directory: string;
  description: string | null;
  excerpt: string;
  /** Server-sanitised snippet containing only escaped text and `<mark>` tags. */
  snippet: string | null;
}

const MAX_VISIBLE_TAGS = 4;

export function DocCard({ doc }: { doc: DocCardModel }) {
  const dateLabel = formatDateLabel(doc.date);
  const fallbackSummary =
    doc.description?.trim() || doc.excerpt.trim() || '这篇文档还没有摘要，点击阅读全文。';
  const visibleTags = doc.tags.slice(0, MAX_VISIBLE_TAGS);
  const remainingTags = doc.tags.length - visibleTags.length;

  return (
    <article className="doc-card">
      <Link to={docPath(doc.id)} className="doc-card-link">
        <div className="doc-card-top">
          <CategoryBadge category={doc.category} />
          {dateLabel ? (
            <span className="doc-card-date">
              <Icon name="calendar" size={13} />
              {dateLabel}
            </span>
          ) : null}
        </div>
        <h2 className="doc-card-title">{doc.title}</h2>
        {doc.snippet !== null ? (
          <p className="doc-card-snippet" dangerouslySetInnerHTML={{ __html: doc.snippet }} />
        ) : (
          <p className="doc-card-excerpt">{fallbackSummary}</p>
        )}
        <div className={doc.tags.length > 0 ? 'doc-tags' : 'doc-tags doc-tags--empty'}>
          {visibleTags.map((tag) => (
            <span className="tag" key={tag}>
              #{tag}
            </span>
          ))}
          {remainingTags > 0 ? <span className="tag tag--more">+{remainingTags}</span> : null}
        </div>
        <div className="doc-card-foot">
          <span className="doc-card-dir">
            <Icon name="folder" size={14} />
            <span>{doc.directory}</span>
          </span>
          <span className="doc-card-read">
            阅读全文 <Icon name="arrow-right" size={15} />
          </span>
        </div>
      </Link>
    </article>
  );
}
