import type { DocCategory } from '@shared/index.js';

export const CATEGORY_ORDER: readonly DocCategory[] = [
  'research',
  'course',
  'literature',
  'book',
  'other',
];

export const CATEGORY_LABELS: Record<DocCategory, string> = {
  research: '科研项目',
  course: '课程笔记',
  literature: '文献库',
  book: '图书',
  other: '其他',
};

export const CATEGORY_SHORT_LABELS: Record<DocCategory, string> = {
  research: '科研',
  course: '课程',
  literature: '文献',
  book: '图书',
  other: '其他',
};

export function categoryLabel(category: DocCategory): string {
  return CATEGORY_LABELS[category];
}

export function isDocCategory(value: string): value is DocCategory {
  return (CATEGORY_ORDER as readonly string[]).includes(value);
}

export function emptyCategoryCounts(): Record<DocCategory, number> {
  return { research: 0, course: 0, literature: 0, book: 0, other: 0 };
}
