// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getPaginationItems } from '@client/lib/pagination';

describe('getPaginationItems', () => {
  it('handles zero and one page', () => {
    expect(getPaginationItems(1, 0)).toEqual([]);
    expect(getPaginationItems(1, 1)).toEqual([1]);
  });

  it('lists every page when there are at most seven', () => {
    expect(getPaginationItems(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(getPaginationItems(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('shows first/last, current ±1 and ellipses without adjacent gaps', () => {
    expect(getPaginationItems(1, 10)).toEqual([1, 2, 'ellipsis', 10]);
    expect(getPaginationItems(2, 10)).toEqual([1, 2, 3, 'ellipsis', 10]);
    expect(getPaginationItems(5, 10)).toEqual([1, 'ellipsis', 4, 5, 6, 'ellipsis', 10]);
    expect(getPaginationItems(9, 10)).toEqual([1, 'ellipsis', 8, 9, 10]);
    expect(getPaginationItems(10, 10)).toEqual([1, 'ellipsis', 9, 10]);
  });

  it('clamps out-of-range input and never returns adjacent ellipses', () => {
    expect(getPaginationItems(99, 10)).toEqual([1, 'ellipsis', 9, 10]);
    expect(getPaginationItems(0, 10)).toEqual([1, 2, 'ellipsis', 10]);
    for (let page = 1; page <= 20; page += 1) {
      const items = getPaginationItems(page, 20);
      expect(items[0]).toBe(1);
      expect(items[items.length - 1]).toBe(20);
      expect(items).toContain(page);
      for (let index = 1; index < items.length; index += 1) {
        expect(items[index] === 'ellipsis' && items[index - 1] === 'ellipsis').toBe(false);
      }
    }
  });
});
