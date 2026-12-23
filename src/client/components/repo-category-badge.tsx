import type { RepoCategoryView } from '@shared/index.js';
import { cx } from '../lib/class-names';
import { categoryColorStyle, UNCATEGORIZED_LABEL } from '../lib/taxonomy';

export interface RepoCategoryBadgeProps {
  category: RepoCategoryView | null | undefined;
  /** Show a neutral “未分类” badge when the repository has no category. */
  showUncategorized?: boolean;
  className?: string;
}

/**
 * Repository category badge using the user-defined category name and colour.
 * Categories are a global dictionary; when absent the callers choose between
 * hiding the badge or rendering the neutral “未分类” state.
 */
export function RepoCategoryBadge({
  category,
  showUncategorized = false,
  className,
}: RepoCategoryBadgeProps) {
  if (!category) {
    if (!showUncategorized) {
      return null;
    }
    return (
      <span className={cx('repo-category-badge', 'repo-category-badge--none', className)}>
        <span className="repo-category-badge-dot" aria-hidden="true" />
        {UNCATEGORIZED_LABEL}
      </span>
    );
  }
  const style = categoryColorStyle(category.color);
  return (
    <span
      className={cx(
        'repo-category-badge',
        category.color && 'repo-category-badge--colored',
        className,
      )}
      style={style}
    >
      <span className="repo-category-badge-dot" aria-hidden="true" />
      {category.name}
    </span>
  );
}
