export type PaginationItem = number | 'ellipsis';

/**
 * Compact pagination model: first/last page, current ±1 and ellipses for the
 * gaps. Small page counts (≤7) are rendered in full.
 */
export function getPaginationItems(page: number, totalPages: number): PaginationItem[] {
  const total = Math.max(0, Math.floor(totalPages));
  if (total <= 0) {
    return [];
  }
  if (total === 1) {
    return [1];
  }
  const current = Math.min(Math.max(1, Math.floor(page)), total);
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const items: PaginationItem[] = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) {
    items.push('ellipsis');
  }
  for (let value = start; value <= end; value += 1) {
    items.push(value);
  }
  if (end < total - 1) {
    items.push('ellipsis');
  }
  items.push(total);
  return items;
}
