import { cx } from '../lib/class-names';
import { formatNumber } from '../lib/format';
import { getPaginationItems } from '../lib/pagination';
import { Icon } from './icon';

export interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  unit?: string;
  onPageChange: (page: number) => void;
}

export function Pagination({
  page,
  totalPages,
  total,
  unit = '篇文档',
  onPageChange,
}: PaginationProps) {
  if (totalPages <= 1) {
    return null;
  }
  const items = getPaginationItems(page, totalPages);
  return (
    <nav className="pagination" aria-label="分页">
      <div className="pagination-info">
        第 <strong>{page}</strong> / {totalPages} 页 · 共 {formatNumber(total)} {unit}
      </div>
      <div className="pagination-controls">
        <button
          type="button"
          className="page-btn page-nav page-nav--prev"
          disabled={page <= 1}
          onClick={() => {
            onPageChange(page - 1);
          }}
        >
          <Icon name="chevron-right" size={15} />
          上一页
        </button>
        <div className="page-numbers">
          {items.map((item, index) =>
            item === 'ellipsis' ? (
              <span className="page-ellipsis" key={`ellipsis-${index}`} aria-hidden="true">
                …
              </span>
            ) : (
              <button
                type="button"
                key={item}
                className={cx('page-btn', 'page-number', item === page && 'active')}
                aria-current={item === page ? 'page' : undefined}
                aria-label={`第 ${item} 页`}
                onClick={() => {
                  onPageChange(item);
                }}
              >
                {item}
              </button>
            ),
          )}
        </div>
        <button
          type="button"
          className="page-btn page-nav"
          disabled={page >= totalPages}
          onClick={() => {
            onPageChange(page + 1);
          }}
        >
          下一页
          <Icon name="chevron-right" size={15} />
        </button>
      </div>
    </nav>
  );
}
