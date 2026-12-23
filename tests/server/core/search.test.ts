import { afterEach, describe, expect, it } from 'vitest';
import { searchResponseSchema, type SearchQuery, type SearchResponse } from '@shared/index.js';
import { AppError, ValidationError } from '@server/core/errors/index.js';
import { openDatabase, type DatabaseHandle } from '@server/core/db/index.js';
import {
  SearchService,
  analyzeSearchQuery,
  buildLikePattern,
  buildTextSnippet,
  createSearchService,
  escapeLikeToken,
  highlightText,
  quoteFtsToken,
  sanitizeFtsSnippet,
} from '@server/core/search/index.js';

interface TestDoc {
  id: string;
  title: string;
  tags?: string[];
  body?: string;
  date?: string | null;
  description?: string | null;
  indexedAt?: number;
}

const handles: DatabaseHandle[] = [];

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.close();
  }
});

function createHarness(now?: () => number): {
  handle: DatabaseHandle;
  insert: (doc: TestDoc) => void;
  service: SearchService;
} {
  const handle = openDatabase(':memory:');
  handles.push(handle);
  let tick = 1000;
  const insert = (doc: TestDoc): void => {
    const slash = doc.id.indexOf('/');
    if (slash < 0) {
      throw new Error(`test doc id must contain a root: ${doc.id}`);
    }
    const rootName = doc.id.slice(0, slash);
    const relPath = doc.id.slice(slash + 1);
    const directory = doc.id.slice(0, doc.id.lastIndexOf('/'));
    const tags = doc.tags ?? [];
    const date = doc.date ?? null;
    const description = doc.description ?? null;
    const body = doc.body ?? '';
    const indexedAt = doc.indexedAt ?? tick++;
    const frontmatter = { tags, date, description };
    handle.sqlite
      .prepare(
        `INSERT INTO docs
          (id, root_name, rel_path, directory, title, tags, raw_tags, date, description, frontmatter,
           html, toc, excerpt, body_text, content_hash, mtime_ms, size, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        doc.id,
        rootName,
        relPath,
        directory,
        doc.title,
        JSON.stringify(tags),
        JSON.stringify(tags),
        date,
        description,
        JSON.stringify(frontmatter),
        `<p>${body}</p>`,
        '[]',
        body.slice(0, 200),
        body,
        `hash-${doc.id}`,
        0,
        body.length,
        indexedAt,
      );
  };
  const service = createSearchService({ db: handle.db, ...(now ? { now } : {}) });
  return { handle, insert, service };
}

function query(q: string, extra: Partial<SearchQuery> = {}): SearchQuery {
  return { q, page: 1, pageSize: 10, ...extra };
}

function assertValidResponse(response: SearchResponse): SearchResponse {
  return searchResponseSchema.parse(response);
}

describe('search query analysis', () => {
  it('uses FTS only when every token has at least 3 Unicode characters', () => {
    expect(analyzeSearchQuery('   ')).toMatchObject({ mode: 'empty', tokens: [], query: '' });
    expect(analyzeSearchQuery('中文')).toMatchObject({ mode: 'like', tokens: ['中文'] });
    expect(analyzeSearchQuery('中文标')).toMatchObject({ mode: 'fts', tokens: ['中文标'] });
    expect(analyzeSearchQuery('ab cde')).toMatchObject({ mode: 'like', tokens: ['ab', 'cde'] });
    expect(analyzeSearchQuery('abc def')).toMatchObject({ mode: 'fts', tokens: ['abc', 'def'] });
    expect(analyzeSearchQuery('😀😀')).toMatchObject({ mode: 'like' });
    expect(analyzeSearchQuery('😀😀😀')).toMatchObject({ mode: 'fts' });
    expect(analyzeSearchQuery('  多个   空白\t分隔  ')).toMatchObject({
      mode: 'like',
      tokens: ['多个', '空白', '分隔'],
      query: '多个 空白 分隔',
    });
  });

  it('quotes FTS tokens and escapes embedded double quotes', () => {
    expect(quoteFtsToken('abc')).toBe('"abc"');
    expect(quoteFtsToken('a"b')).toBe('"a""b"');
    const analysis = analyzeSearchQuery('a"b cde');
    expect(analysis.mode).toBe('fts');
    expect(analysis.ftsQuery).toBe('"a""b" "cde"');
  });

  it('escapes LIKE wildcards and backslashes', () => {
    expect(escapeLikeToken('100%_a\\b')).toBe('100\\%\\_a\\\\b');
    expect(buildLikePattern('100%_a\\b')).toBe('%100\\%\\_a\\\\b%');
  });
});

describe('SearchService: FTS5 trigram path', () => {
  it('finds Chinese terms of at least 3 characters and returns safe highlighted snippets', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/research/deep-learning.md',
      title: '深度学习指南',
      tags: ['AI', '机器学习'],
      date: '2026-01-01',
      body: '这是一篇关于深度学习的教程，介绍神经网络与反向传播。',
    });
    insert({
      id: 'sample/course/math.md',
      title: '线性代数笔记',
      tags: ['数学'],
      body: '矩阵、特征值与奇异值分解。',
    });

    const response = assertValidResponse(service.search(query('深度学习')));
    expect(response.mode).toBe('fts');
    expect(response.query).toBe('深度学习');
    expect(response.total).toBe(1);
    expect(response.totalPages).toBe(1);
    expect(response.page).toBe(1);
    expect(response.pageSize).toBe(10);
    expect(response.items).toHaveLength(1);
    const item = response.items[0]!;
    expect(item.id).toBe('sample/research/deep-learning.md');
    expect(item.title).toBe('深度学习指南');
    expect(item).not.toHaveProperty('category');
    expect(item.tags).toEqual(['AI', '机器学习']);
    expect(item.date).toBe('2026-01-01');
    expect(item.directory).toBe('sample/research');
    expect(item.snippet).toContain('<mark>深度学习</mark>');
    expect(item.snippet).not.toContain('<script');
    expect(typeof item.score).toBe('number');
    expect(item.score).toBeGreaterThan(0);
    expect(Number.isInteger(response.tookMs)).toBe(true);
    expect(response.tookMs).toBeGreaterThanOrEqual(0);
  });

  it('requires all query tokens (implicit AND) on the FTS path', () => {
    const { insert, service } = createHarness();
    const both = 'sample/a/both.md';
    insert({ id: both, title: '两者都有', body: '深度学习 与 神经网络 都出现的内容' });
    insert({ id: 'sample/a/only-deep.md', title: '只有深度', body: '深度学习 单独出现的内容' });
    insert({
      id: 'sample/a/only-network.md',
      title: '只有网络',
      body: '神经网络 单独出现的内容',
    });

    const response = assertValidResponse(service.search(query('深度学习 神经网络')));
    expect(response.mode).toBe('fts');
    expect(response.total).toBe(1);
    expect(response.items[0]!.id).toBe(both);
    expect(response.items[0]!.snippet).toContain('<mark>深度学习</mark>');
    expect(response.items[0]!.snippet).toContain('<mark>神经网络</mark>');
  });

  it('weights title > tags > path > body and sorts by bm25 ascending', () => {
    const { insert, service } = createHarness();
    const filler = '零一二三四五六七八九十'.repeat(12);
    insert({
      id: 'sample/title-hit.md',
      title: '权重关键词标题',
      tags: ['其他'],
      body: filler,
      indexedAt: 1003,
    });
    insert({
      id: 'sample/tag-hit.md',
      title: '普通标签标题',
      tags: ['权重关键词'],
      body: filler,
      indexedAt: 1002,
    });
    insert({
      id: 'sample/body-hit.md',
      title: '普通正文标题',
      tags: ['其他'],
      body: `权重关键词${filler}`,
      indexedAt: 1001,
    });

    const response = assertValidResponse(service.search(query('权重关键词')));
    expect(response.mode).toBe('fts');
    expect(response.total).toBe(3);
    expect(response.items.map((item) => item.id)).toEqual([
      'sample/title-hit.md',
      'sample/tag-hit.md',
      'sample/body-hit.md',
    ]);
    const scores = response.items.map((item) => item.score);
    expect(scores[0]!).toBeGreaterThan(scores[1]!);
    expect(scores[1]!).toBeGreaterThan(scores[2]!);
    expect(scores.every((score) => score > 0)).toBe(true);
  });

  it('matches tags and document path (id), with fallback snippets when the body has no hit', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/tag-only.md',
      title: '标签命中',
      tags: ['独特标签'],
      body: '正文没有那个词。',
    });
    insert({
      id: 'sample/literature/attention.md',
      title: 'Attention Is All You Need',
      tags: ['论文', 'Transformer'],
      body: 'Transformer 架构基于自注意力机制。',
    });
    insert({ id: 'sample/guide/search-guide.md', title: '搜索指南', body: '普通正文内容。' });

    const tagHit = assertValidResponse(service.search(query('独特标签')));
    expect(tagHit.mode).toBe('fts');
    expect(tagHit.total).toBe(1);
    expect(tagHit.items[0]!.id).toBe('sample/tag-only.md');
    expect(tagHit.items[0]!.snippet).not.toContain('<mark>');
    expect(tagHit.items[0]!.snippet).toContain('正文没有那个词');

    const pathHit = assertValidResponse(service.search(query('guide')));
    expect(pathHit.mode).toBe('fts');
    expect(pathHit.items.map((item) => item.id)).toContain('sample/guide/search-guide.md');

    const literaturePath = assertValidResponse(service.search(query('literature')));
    expect(literaturePath.items.map((item) => item.id)).toEqual(['sample/literature/attention.md']);
    expect(literaturePath.items[0]!.snippet).toBe('Transformer 架构基于自注意力机制。');
  });

  it('paginates FTS results with stable ordering and totalPages', () => {
    const { insert, service } = createHarness();
    for (let index = 0; index < 25; index += 1) {
      const suffix = String(index).padStart(2, '0');
      insert({
        id: `sample/pages/doc-${suffix}.md`,
        title: `分页关键词 文档 ${suffix}`,
        body: `分页关键词 正文 ${suffix}`,
        indexedAt: 2000 + index,
      });
    }
    const page1 = assertValidResponse(
      service.search(query('分页关键词', { page: 1, pageSize: 10 })),
    );
    expect(page1.mode).toBe('fts');
    expect(page1.total).toBe(25);
    expect(page1.totalPages).toBe(3);
    expect(page1.items).toHaveLength(10);
    const page2 = assertValidResponse(
      service.search(query('分页关键词', { page: 2, pageSize: 10 })),
    );
    const page3 = assertValidResponse(
      service.search(query('分页关键词', { page: 3, pageSize: 10 })),
    );
    const page4 = assertValidResponse(
      service.search(query('分页关键词', { page: 4, pageSize: 10 })),
    );
    expect(page2.items).toHaveLength(10);
    expect(page3.items).toHaveLength(5);
    expect(page4.items).toHaveLength(0);
    expect(page4.total).toBe(25);
    expect(page4.totalPages).toBe(3);
    const ids = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(25);
    expect(ids).toEqual([...ids].sort());
  });

  it('applies single tag, multi-tag AND and directory filters on the FTS path', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/research/a.md',
      title: '机器学习导论',
      tags: ['AI', '研究'],
      body: '机器学习 基础 内容',
    });
    insert({
      id: 'sample/research/sub/b.md',
      title: '机器学习进阶',
      tags: ['AI', 'deep'],
      body: '机器学习 进阶 内容',
    });
    insert({
      id: 'sample/course/c.md',
      title: '机器学习课程',
      tags: ['课程', 'AI'],
      body: '机器学习 课程 内容',
    });
    insert({
      id: 'sample/literature/d.md',
      title: '机器学习论文',
      tags: ['论文'],
      body: '机器学习 论文 内容',
    });
    insert({
      id: 'sample/research/extra.md',
      title: '只命中标签',
      tags: ['AI'],
      body: '这里没有那个词',
    });

    const ids = (response: SearchResponse): string[] => response.items.map((item) => item.id);

    expect(ids(assertValidResponse(service.search(query('机器学习')))).sort()).toEqual([
      'sample/course/c.md',
      'sample/literature/d.md',
      'sample/research/a.md',
      'sample/research/sub/b.md',
    ]);
    expect(
      ids(assertValidResponse(service.search(query('机器学习', { tag: 'AI' })))).sort(),
    ).toEqual(['sample/course/c.md', 'sample/research/a.md', 'sample/research/sub/b.md']);
    expect(ids(assertValidResponse(service.search(query('机器学习', { tag: '课程' }))))).toEqual([
      'sample/course/c.md',
    ]);
    expect(
      ids(assertValidResponse(service.search(query('机器学习', { tag: 'ai' })))).sort(),
    ).toEqual(['sample/course/c.md', 'sample/research/a.md', 'sample/research/sub/b.md']);
    expect(
      ids(assertValidResponse(service.search(query('机器学习', { tags: ['AI', 'deep'] })))),
    ).toEqual(['sample/research/sub/b.md']);
    expect(
      ids(assertValidResponse(service.search(query('机器学习', { tags: ['AI', '课程'] })))),
    ).toEqual(['sample/course/c.md']);
    expect(
      assertValidResponse(service.search(query('机器学习', { tags: ['AI', 'missing'] }))).total,
    ).toBe(0);
    expect(
      ids(
        assertValidResponse(
          service.search(query('机器学习', { tags: ['AI', 'deep'], directory: 'sample/research' })),
        ),
      ),
    ).toEqual(['sample/research/sub/b.md']);
    expect(
      ids(
        assertValidResponse(service.search(query('机器学习', { directory: 'sample/research' }))),
      ).sort(),
    ).toEqual(['sample/research/a.md', 'sample/research/sub/b.md']);
    expect(
      ids(
        assertValidResponse(
          service.search(query('机器学习', { directory: 'sample/research/sub' })),
        ),
      ),
    ).toEqual(['sample/research/sub/b.md']);
    expect(
      ids(assertValidResponse(service.search(query('机器学习', { directory: 'sample' })))).sort(),
    ).toEqual([
      'sample/course/c.md',
      'sample/literature/d.md',
      'sample/research/a.md',
      'sample/research/sub/b.md',
    ]);
    expect(
      assertValidResponse(
        service.search(
          query('机器学习', { tag: 'AI', tags: ['deep'], directory: 'sample/research' }),
        ),
      ).total,
    ).toBe(1);
    const combined = assertValidResponse(
      service.search(query('机器学习', { tag: '课程', tags: ['deep'] })),
    );
    expect(combined.total).toBe(0);
    expect(combined.items).toEqual([]);
  });

  it('applies single tag and multi-tag AND filters on the LIKE fallback path', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/a/one.md', title: 'One', tags: ['AI', 'deep'], body: 'short ab content' });
    insert({ id: 'sample/a/two.md', title: 'Two', tags: ['AI'], body: 'short ab content' });
    insert({ id: 'sample/a/three.md', title: 'Three', tags: ['课程'], body: 'short ab content' });
    const likeOne = assertValidResponse(service.search(query('ab', { tag: 'AI' })));
    expect(likeOne.mode).toBe('like');
    expect(likeOne.items.map((item) => item.id).sort()).toEqual([
      'sample/a/one.md',
      'sample/a/two.md',
    ]);
    const likeBoth = assertValidResponse(service.search(query('ab', { tags: ['AI', 'deep'] })));
    expect(likeBoth.mode).toBe('like');
    expect(likeBoth.items.map((item) => item.id)).toEqual(['sample/a/one.md']);
    expect(
      assertValidResponse(service.search(query('ab', { tags: ['AI', 'missing'] }))).total,
    ).toBe(0);
  });

  it('does not treat FTS operators or wildcards as syntax', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/op/and.md', title: 'and doc', body: 'cats and dogs' });
    insert({ id: 'sample/op/or.md', title: 'or doc', body: 'cats or birds' });
    insert({ id: 'sample/op/near.md', title: 'near doc', body: 'NEAR 运算 符号' });
    insert({ id: 'sample/op/star.md', title: 'star doc', body: 'glob foo* pattern' });
    insert({ id: 'sample/op/plain.md', title: 'plain doc', body: 'foobar pattern' });
    insert({ id: 'sample/op/quote.md', title: 'quote doc', body: 'say foo"bar now' });
    insert({ id: 'sample/op/paren.md', title: 'paren doc', body: 'call foo(bar) now' });
    insert({ id: 'sample/op/percent.md', title: 'percent doc', body: '完成度 100% 很高' });
    insert({ id: 'sample/op/underscore.md', title: 'underscore doc', body: '变量 a_b 命名' });

    const andResult = assertValidResponse(service.search(query('AND')));
    expect(andResult.mode).toBe('fts');
    expect(andResult.items.map((item) => item.id)).toEqual(['sample/op/and.md']);
    expect(andResult.total).toBe(1);

    const orResult = assertValidResponse(service.search(query('OR')));
    expect(orResult.mode).toBe('like');
    expect(orResult.items.map((item) => item.id)).toContain('sample/op/or.md');
    expect(orResult.items.map((item) => item.id)).not.toContain('sample/op/and.md');

    const nearResult = assertValidResponse(service.search(query('NEAR')));
    expect(nearResult.mode).toBe('fts');
    expect(nearResult.items.map((item) => item.id)).toEqual(['sample/op/near.md']);

    const starResult = assertValidResponse(service.search(query('foo*')));
    expect(starResult.mode).toBe('fts');
    expect(starResult.items.map((item) => item.id)).toEqual(['sample/op/star.md']);

    const quoteResult = assertValidResponse(service.search(query('foo"bar')));
    expect(quoteResult.mode).toBe('fts');
    expect(quoteResult.items.map((item) => item.id)).toEqual(['sample/op/quote.md']);

    const parenResult = assertValidResponse(service.search(query('foo(bar)')));
    expect(parenResult.mode).toBe('fts');
    expect(parenResult.items.map((item) => item.id)).toEqual(['sample/op/paren.md']);

    const percentResult = assertValidResponse(service.search(query('100%')));
    expect(percentResult.mode).toBe('fts');
    expect(percentResult.items.map((item) => item.id)).toEqual(['sample/op/percent.md']);

    const underscoreResult = assertValidResponse(service.search(query('a_b')));
    expect(underscoreResult.mode).toBe('fts');
    expect(underscoreResult.items.map((item) => item.id)).toEqual(['sample/op/underscore.md']);
  });

  it('never throws SQLite syntax errors for hostile special characters', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/special/doc.md',
      title: '特殊字符 文档',
      body: '内容 包含 "引号" 与 \'单引号\' 与 * 星号 与 (括号) 与 : 冒号 与 \\ 反斜杠 与 % 与 _ 与 🚀🚀🚀 与 ＡＢＣ。',
    });
    const queries = [
      '"',
      "'",
      '*',
      '-',
      '(',
      ')',
      ':',
      'OR',
      'NEAR',
      '\\',
      '%',
      '_',
      '" OR "1',
      'foo"bar',
      '--',
      '***',
      '100%',
      'a_b',
      'a\\b',
      '<script>',
      '😀😀😀',
      '中文😀',
      'ＡＢＣ',
      '（）（）',
      'NEAR(a b)',
      'AND OR NOT',
      'a OR b',
      'col:name',
      '^foo',
      'a-b-c',
      'x""y',
      '"; DROP TABLE docs; --',
      "'; SELECT 1; --",
      '\\%_\\',
      '🚀🚀🚀',
      '“中文引号”',
    ];
    for (const q of queries) {
      const response = service.search(query(q));
      expect(() => assertValidResponse(response)).not.toThrow();
      expect(['fts', 'like', 'empty']).toContain(response.mode);
      expect(response.total).toBeGreaterThanOrEqual(0);
      expect(Array.isArray(response.items)).toBe(true);
    }
    // SQL injection attempts must not drop the table or change the row count.
    const after = service.search(query('特殊字符'));
    expect(after.total).toBe(1);
  });

  it('matches emoji and full-width terms through the trigram tokenizer when applicable', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/emoji/doc.md', title: '表情', body: '火箭 🚀🚀🚀 发射 全角 ＡＢＣ 字符' });
    const emoji = service.search(query('🚀🚀🚀'));
    expect(() => assertValidResponse(emoji)).not.toThrow();
    expect(emoji.mode).toBe('fts');
    const fullWidth = service.search(query('ＡＢＣ'));
    expect(fullWidth.mode).toBe('fts');
    expect(fullWidth.total).toBeGreaterThanOrEqual(1);
  });
});

describe('SearchService: short-token LIKE fallback', () => {
  it('finds 2-char Chinese and 1-2 char English tokens with JS case-insensitive matching and marks', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/guide/ml.md',
      title: '机器学习笔记',
      tags: ['AI'],
      body: '机器学习是人工智能的一个分支，AI 助手 与 ai 小写 也会用到这些方法。',
    });
    insert({
      id: 'sample/guide/other.md',
      title: '其他笔记',
      body: '完全无关的内容，只有一点点数字 123。',
    });

    const chinese = assertValidResponse(service.search(query('机器')));
    expect(chinese.mode).toBe('like');
    expect(chinese.total).toBe(1);
    expect(chinese.items[0]!.id).toBe('sample/guide/ml.md');
    expect(chinese.items[0]!.snippet).toContain('<mark>机器</mark>');
    expect(chinese.items[0]!.snippet).not.toContain('<script');
    expect(Number.isInteger(chinese.items[0]!.score)).toBe(true);
    expect(chinese.items[0]!.score).toBeGreaterThan(0);

    const english = assertValidResponse(service.search(query('AI')));
    expect(english.mode).toBe('like');
    expect(english.total).toBe(1);
    expect(english.items[0]!.id).toBe('sample/guide/ml.md');
    expect(english.items[0]!.snippet).toContain('<mark>AI</mark>');
    expect(english.items[0]!.snippet).toContain('<mark>ai</mark>');

    const lowerCase = assertValidResponse(service.search(query('al')));
    expect(lowerCase.mode).toBe('like');
    expect(lowerCase.total).toBe(0);

    const upper = assertValidResponse(service.search(query('AL')));
    expect(upper.mode).toBe('like');
    expect(upper.total).toBe(0);
  });

  it('uses LIKE when any token is short and still requires all tokens', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/a/both.md', title: '都有', body: '深度学习 与 AI 助手 都在这里' });
    insert({ id: 'sample/a/deep.md', title: '只有深度', body: '深度学习 单独出现' });
    insert({ id: 'sample/a/ai.md', title: '只有 AI', body: 'AI 助手 单独出现' });

    const response = assertValidResponse(service.search(query('深度学习 AI')));
    expect(response.mode).toBe('like');
    expect(response.total).toBe(1);
    expect(response.items[0]!.id).toBe('sample/a/both.md');
    expect(response.items[0]!.snippet).toContain('<mark>深度学习</mark>');
    expect(response.items[0]!.snippet).toContain('<mark>AI</mark>');

    const caseInsensitive = assertValidResponse(service.search(query('深度学习 ai')));
    expect(caseInsensitive.mode).toBe('like');
    expect(caseInsensitive.total).toBe(1);
    expect(caseInsensitive.items[0]!.id).toBe('sample/a/both.md');

    const chineseAnd = assertValidResponse(service.search(query('深度 学习')));
    expect(chineseAnd.mode).toBe('like');
    expect(chineseAnd.total).toBe(2);
    expect(chineseAnd.items.map((item) => item.id).sort()).toEqual([
      'sample/a/both.md',
      'sample/a/deep.md',
    ]);
  });

  it('escapes LIKE wildcards % and _ so they match literally', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/pct/one.md', title: '百分比', body: '完成度 100% 很高' });
    insert({ id: 'sample/pct/two.md', title: '普通', body: '完成度 1000 很高' });
    insert({ id: 'sample/pct/three.md', title: '下划线', body: '变量 a_b 命名' });
    insert({ id: 'sample/pct/four.md', title: '无下划线', body: '变量 axb 命名' });
    insert({ id: 'sample/pct/five.md', title: '反斜杠', body: '路径 C:\\docs\\a 与 end' });

    const percent = assertValidResponse(service.search(query('%')));
    expect(percent.mode).toBe('like');
    expect(percent.items.map((item) => item.id)).toEqual(['sample/pct/one.md']);
    expect(percent.items[0]!.snippet).toContain('<mark>%</mark>');

    const underscore = assertValidResponse(service.search(query('_')));
    expect(underscore.mode).toBe('like');
    expect(underscore.items.map((item) => item.id)).toEqual(['sample/pct/three.md']);
    expect(underscore.items[0]!.snippet).toContain('<mark>_</mark>');

    const aUnderscore = assertValidResponse(service.search(query('a_')));
    expect(aUnderscore.items.map((item) => item.id)).toEqual(['sample/pct/three.md']);

    const zeroPercent = assertValidResponse(service.search(query('0%')));
    expect(zeroPercent.items.map((item) => item.id)).toEqual(['sample/pct/one.md']);

    const backslash = assertValidResponse(service.search(query('\\')));
    expect(backslash.items.map((item) => item.id)).toEqual(['sample/pct/five.md']);
    expect(backslash.items[0]!.snippet).toContain('<mark>\\</mark>');
  });

  it('matches short tokens in tags and path as well as title/body', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/tagged/doc.md',
      title: '标签短词命中',
      tags: ['ai'],
      body: '正文没有短词。',
    });
    insert({
      id: 'sample/cv/notes.md',
      title: '路径短词命中',
      tags: ['x'],
      body: '正文没有短词。',
    });
    insert({
      id: 'sample/other/doc.md',
      title: '普通文档',
      tags: ['misc'],
      body: '正文没有短词。',
    });

    const tag = assertValidResponse(service.search(query('ai')));
    expect(tag.mode).toBe('like');
    expect(tag.items.map((item) => item.id)).toEqual(['sample/tagged/doc.md']);
    expect(tag.items[0]!.tags).toEqual(['ai']);
    expect(tag.items[0]!.snippet).toBe('正文没有短词。');

    const path = assertValidResponse(service.search(query('cv')));
    expect(path.mode).toBe('like');
    expect(path.items.map((item) => item.id)).toEqual(['sample/cv/notes.md']);
  });

  it('applies SQL filters before the JS scan on the LIKE path', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/research/a.md',
      title: '机器学习导论',
      tags: ['AI', '研究'],
      body: '机器学习 基础',
    });
    insert({
      id: 'sample/course/b.md',
      title: '机器学习课程',
      tags: ['AI', '课程'],
      body: '机器学习 课程',
    });
    insert({
      id: 'sample/research/c.md',
      title: '无关',
      tags: ['AI'],
      body: '这里没有词',
    });
    const ids = (response: SearchResponse): string[] => response.items.map((item) => item.id);

    expect(ids(assertValidResponse(service.search(query('机器')))).sort()).toEqual([
      'sample/course/b.md',
      'sample/research/a.md',
    ]);
    expect(
      ids(assertValidResponse(service.search(query('机器', { tags: ['AI', '课程'] })))),
    ).toEqual(['sample/course/b.md']);
    expect(
      ids(assertValidResponse(service.search(query('机器', { tags: ['AI', '研究'] })))),
    ).toEqual(['sample/research/a.md']);
    expect(ids(assertValidResponse(service.search(query('机器', { tag: '课程' }))))).toEqual([
      'sample/course/b.md',
    ]);
    expect(
      ids(assertValidResponse(service.search(query('机器', { directory: 'sample/research' })))),
    ).toEqual(['sample/research/a.md']);
    expect(
      assertValidResponse(
        service.search(query('机器', { tags: ['AI', '课程'], directory: 'sample/research' })),
      ).total,
    ).toBe(0);
  });

  it('orders LIKE results by indexed_at DESC, id ASC and paginates in JS', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/order/b.md', title: '短词 文档 B', body: '短词 正文', indexedAt: 100 });
    insert({ id: 'sample/order/a.md', title: '短词 文档 A', body: '短词 正文', indexedAt: 100 });
    insert({ id: 'sample/order/c.md', title: '短词 文档 C', body: '短词 正文', indexedAt: 300 });
    const all = assertValidResponse(service.search(query('短词', { pageSize: 20 })));
    expect(all.mode).toBe('like');
    expect(all.total).toBe(3);
    expect(all.items.map((item) => item.id)).toEqual([
      'sample/order/c.md',
      'sample/order/a.md',
      'sample/order/b.md',
    ]);

    const first = assertValidResponse(service.search(query('短词', { page: 1, pageSize: 2 })));
    const second = assertValidResponse(service.search(query('短词', { page: 2, pageSize: 2 })));
    const third = assertValidResponse(service.search(query('短词', { page: 3, pageSize: 2 })));
    expect(first.total).toBe(3);
    expect(first.totalPages).toBe(2);
    expect(first.items.map((item) => item.id)).toEqual(['sample/order/c.md', 'sample/order/a.md']);
    expect(second.items.map((item) => item.id)).toEqual(['sample/order/b.md']);
    expect(third.items).toEqual([]);
    expect(third.total).toBe(3);
    expect(third.totalPages).toBe(2);
  });

  it('escapes HTML in snippets before inserting <mark> tags', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/xss/doc.md',
      title: '危险 <img src=x onerror=alert(1)> 标题',
      body: '前言 <script>alert("xss")</script> 机器 学习 <b>粗体</b> 结尾',
    });
    const response = assertValidResponse(service.search(query('机器')));
    expect(response.mode).toBe('like');
    const snippet = response.items[0]!.snippet;
    expect(snippet).toContain('<mark>机器</mark>');
    expect(snippet).toContain('&lt;script&gt;');
    expect(snippet).not.toContain('<script');
    expect(snippet).not.toContain('<b>');
    expect(snippet).not.toContain('<img');
    // Only <mark>/</mark> may remain as real tags.
    const withoutMarks = snippet.replace(/<\/?mark>/gu, '');
    expect(withoutMarks).not.toContain('<');
    expect(withoutMarks).not.toContain('>');
    // Title is returned as plain text, untouched by the snippet HTML.
    expect(response.items[0]!.title).toContain('<img src=x onerror=alert(1)>');
  });

  it('falls back gracefully on the LIKE path for tokens containing HTML-like characters', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'sample/html/doc.md',
      title: 'HTML',
      body: '这是 <i>斜体</i> 与 <b>粗体</b> 的正文',
    });
    const response = assertValidResponse(service.search(query('<i')));
    expect(response.mode).toBe('like');
    expect(response.total).toBe(1);
    const snippet = response.items[0]!.snippet;
    expect(snippet).toContain('<mark>&lt;i</mark>');
    expect(snippet).not.toContain('<i>');
    expect(snippet).not.toContain('<b>');
    const withoutMarks = snippet.replace(/<\/?mark>/gu, '');
    expect(withoutMarks).not.toContain('<');
  });
});

describe('SearchService: repository filter (repo)', () => {
  it('filters FTS results by repo and combines with tag/multi-tag/directory filters', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'alpha/research/a.md',
      title: '共享词 深度学习',
      tags: ['AI'],
      body: '共享词 深度学习 正文 alpha',
    });
    insert({
      id: 'alpha/course/b.md',
      title: '共享词 课程',
      tags: ['AI', '课程'],
      body: '共享词 深度学习 正文 alpha course',
    });
    insert({
      id: 'beta/research/c.md',
      title: '共享词 深度学习',
      tags: ['AI'],
      body: '共享词 深度学习 正文 beta',
    });
    insert({
      id: 'beta/literature/d.md',
      title: '共享词 论文',
      tags: ['论文'],
      body: '共享词 深度学习 正文 beta paper',
    });
    const ids = (response: SearchResponse): string[] =>
      response.items.map((item) => item.id).sort();

    const all = assertValidResponse(service.search(query('深度学习')));
    expect(all.mode).toBe('fts');
    expect(all.total).toBe(4);

    const alpha = assertValidResponse(service.search(query('深度学习', { repo: 'alpha' })));
    expect(alpha.mode).toBe('fts');
    expect(alpha.total).toBe(2);
    expect(ids(alpha)).toEqual(['alpha/course/b.md', 'alpha/research/a.md']);

    const beta = assertValidResponse(service.search(query('深度学习', { repo: 'beta' })));
    expect(beta.mode).toBe('fts');
    expect(beta.total).toBe(2);
    expect(ids(beta)).toEqual(['beta/literature/d.md', 'beta/research/c.md']);

    expect(
      ids(
        assertValidResponse(
          service.search(query('深度学习', { repo: 'alpha', tags: ['AI', '课程'] })),
        ),
      ),
    ).toEqual(['alpha/course/b.md']);
    expect(
      ids(assertValidResponse(service.search(query('深度学习', { repo: 'beta', tag: 'AI' })))),
    ).toEqual(['beta/research/c.md']);
    expect(
      ids(
        assertValidResponse(
          service.search(query('深度学习', { repo: 'alpha', directory: 'alpha/research' })),
        ),
      ),
    ).toEqual(['alpha/research/a.md']);
    expect(
      assertValidResponse(service.search(query('深度学习', { repo: 'alpha', tag: '论文' }))).total,
    ).toBe(0);
    expect(assertValidResponse(service.search(query('深度学习', { repo: 'gamma' }))).total).toBe(0);
  });

  it('filters LIKE fallback results by repo and combines with other filters', () => {
    const { insert, service } = createHarness();
    insert({
      id: 'alpha/research/a.md',
      title: '共享短词 深度学习',
      tags: ['AI'],
      body: '共享短词 深度学习 正文 alpha',
    });
    insert({
      id: 'alpha/course/b.md',
      title: '共享短词 课程',
      tags: ['AI', '课程'],
      body: '共享短词 深度学习 正文 alpha course',
    });
    insert({
      id: 'beta/research/c.md',
      title: '共享短词 深度学习',
      tags: ['AI'],
      body: '共享短词 深度学习 正文 beta',
    });
    const ids = (response: SearchResponse): string[] =>
      response.items.map((item) => item.id).sort();

    // '共享' is a 2-char token, so the whole query takes the LIKE path.
    const all = assertValidResponse(service.search(query('共享')));
    expect(all.mode).toBe('like');
    expect(all.total).toBe(3);

    const alpha = assertValidResponse(service.search(query('共享', { repo: 'alpha' })));
    expect(alpha.mode).toBe('like');
    expect(alpha.total).toBe(2);
    expect(ids(alpha)).toEqual(['alpha/course/b.md', 'alpha/research/a.md']);

    const beta = assertValidResponse(service.search(query('共享', { repo: 'beta' })));
    expect(beta.mode).toBe('like');
    expect(beta.total).toBe(1);
    expect(ids(beta)).toEqual(['beta/research/c.md']);

    expect(
      ids(assertValidResponse(service.search(query('共享', { repo: 'alpha', tag: '课程' })))),
    ).toEqual(['alpha/course/b.md']);
    expect(
      ids(
        assertValidResponse(service.search(query('共享', { repo: 'alpha', tags: ['AI', '课程'] }))),
      ),
    ).toEqual(['alpha/course/b.md']);
    expect(
      ids(
        assertValidResponse(
          service.search(query('共享', { repo: 'beta', directory: 'beta/research' })),
        ),
      ),
    ).toEqual(['beta/research/c.md']);
    expect(assertValidResponse(service.search(query('共享', { repo: 'gamma' }))).total).toBe(0);
    expect(
      assertValidResponse(service.search(query('共享', { repo: 'beta', tag: '课程' }))).total,
    ).toBe(0);
  });

  it('validates repo names and trims them through the shared schema', () => {
    const { insert, service } = createHarness();
    insert({ id: 'alpha/doc.md', title: '文档', body: '深度学习 测试内容' });
    insert({ id: 'beta/doc.md', title: '文档', body: '深度学习 测试内容' });

    const trimmed = assertValidResponse(service.search(query('深度学习', { repo: ' alpha ' })));
    expect(trimmed.mode).toBe('fts');
    expect(trimmed.total).toBe(1);
    expect(trimmed.items[0]!.id).toBe('alpha/doc.md');

    for (const repo of ['../alpha', 'alpha/beta', 'bad repo', '', 'a'.repeat(41)]) {
      let caught: unknown;
      try {
        service.search(query('深度学习', { repo }));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as AppError).status).toBe(400);
    }
  });
});

describe('SearchService: validation, empty queries, timing and edge cases', () => {
  it('returns an empty response for blank/missing queries without touching the index', () => {
    const { service } = createHarness();
    for (const q of ['', '   ', '\t\n  ']) {
      const response = assertValidResponse(service.search(query(q)));
      expect(response.mode).toBe('empty');
      expect(response.query).toBe('');
      expect(response.items).toEqual([]);
      expect(response.total).toBe(0);
      expect(response.totalPages).toBe(0);
      expect(response.page).toBe(1);
      expect(response.pageSize).toBe(10);
      expect(Number.isInteger(response.tookMs)).toBe(true);
    }
    const defaults = assertValidResponse(service.search({} as SearchQuery));
    expect(defaults.mode).toBe('empty');
    expect(defaults.page).toBe(1);
    expect(defaults.pageSize).toBe(20);
  });

  it('trims the echoed query and preserves explicit paging values', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/a/doc.md', title: '标题', body: '包含 测试关键词 的正文' });
    const response = assertValidResponse(
      service.search(query('   测试关键词   ', { page: 2, pageSize: 5 })),
    );
    expect(response.query).toBe('测试关键词');
    expect(response.mode).toBe('fts');
    expect(response.page).toBe(2);
    expect(response.pageSize).toBe(5);
    expect(response.total).toBe(1);
    expect(response.totalPages).toBe(1);
    expect(response.items).toEqual([]);
  });

  it('rejects invalid or oversized queries with a ValidationError', () => {
    const { service } = createHarness();
    const invalidInputs: unknown[] = [
      { q: 'x'.repeat(201), page: 1, pageSize: 10 },
      { q: 'ok', page: 0, pageSize: 10 },
      { q: 'ok', page: 1, pageSize: 101 },
      { q: 'ok', page: 1, pageSize: 10, category: 'nope' },
      { q: 'ok', page: 1, pageSize: 10, directory: '../etc' },
      { q: 'ok', page: 1, pageSize: 10, repo: '../etc' },
      { q: 'ok', page: 1, pageSize: 10, repo: 'bad/name' },
      { q: 'ok', page: 1, pageSize: 10, unknown: true },
    ];
    for (const input of invalidInputs) {
      let caught: unknown;
      try {
        service.search(input as SearchQuery);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).status).toBe(400);
      expect((caught as AppError).code).toBe('VALIDATION_ERROR');
    }
  });

  it('accepts query objects with only q and fills defaults', () => {
    const { insert, service } = createHarness();
    insert({ id: 'sample/a/doc.md', title: '标题', body: '包含 测试关键词 的正文' });
    const response = assertValidResponse(service.search({ q: '测试关键词' } as SearchQuery));
    expect(response.total).toBe(1);
    expect(response.page).toBe(1);
    expect(response.pageSize).toBe(20);
  });

  it('computes integer tookMs from the injected clock and defaults to performance.now', () => {
    const timestamps = [100, 107];
    let index = 0;
    const { insert, service } = createHarness(() => timestamps[index++] ?? 107);
    insert({ id: 'sample/a/doc.md', title: '标题', body: '包含 测试关键词 的正文' });
    const response = assertValidResponse(service.search(query('测试关键词')));
    expect(response.tookMs).toBe(7);

    const timestamps2 = [50.4, 50.9];
    let index2 = 0;
    const second = createHarness(() => timestamps2[index2++] ?? 50.9);
    second.insert({ id: 'sample/a/doc.md', title: '标题', body: '包含 测试关键词 的正文' });
    const rounded = assertValidResponse(second.service.search(query('')));
    expect(rounded.tookMs).toBe(1);
    expect(Number.isInteger(rounded.tookMs)).toBe(true);

    const { insert: insertDefault, service: defaultService } = createHarness();
    insertDefault({ id: 'sample/a/doc.md', title: '标题', body: '包含 测试关键词 的正文' });
    const defaultTiming = assertValidResponse(defaultService.search(query('测试关键词')));
    expect(Number.isInteger(defaultTiming.tookMs)).toBe(true);
    expect(defaultTiming.tookMs).toBeGreaterThanOrEqual(0);
  });

  it('createSearchService returns a SearchService using the provided db', () => {
    const { handle } = createHarness();
    const service = createSearchService({ db: handle.db });
    expect(service).toBeInstanceOf(SearchService);
    const response = assertValidResponse(service.search(query('不存在词语')));
    expect(response.total).toBe(0);
    expect(response.mode).toBe('fts');
  });
});

describe('snippet helpers', () => {
  it('highlights all tokens, escapes HTML first and only emits <mark>', () => {
    const highlighted = highlightText('alpha <b>beta</b> ALPHA', ['alpha', '<b>']);
    expect(highlighted).toBe(
      '<mark>alpha</mark> <mark>&lt;b&gt;</mark>beta&lt;/b&gt; <mark>ALPHA</mark>',
    );
    expect(highlighted.replace(/<\/?mark>/gu, '')).not.toContain('<');
  });

  it('builds windowed snippets around the first match and adds ellipses', () => {
    const text = `${'前'.repeat(120)}关键词${'后'.repeat(160)}`;
    const snippet = buildTextSnippet(text, ['关键词'], 80);
    expect(snippet).toContain('<mark>关键词</mark>');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(Array.from(snippet).length).toBeLessThanOrEqual(100);

    const short = buildTextSnippet('短文本 关键词', ['关键词'], 80);
    expect(short).toBe('短文本 <mark>关键词</mark>');
    expect(buildTextSnippet('', ['x'])).toBe('');
  });

  it('converts balanced FTS markers to marks, escapes other HTML and falls back on missing markers', () => {
    const raw = `前置 <script>alert(1)</script> \u0001关键词\u0002 后置 & "quoted"`;
    const snippet = sanitizeFtsSnippet(raw, ['关键词'], 'fallback body');
    expect(snippet).toContain('<mark>关键词</mark>');
    expect(snippet).not.toContain('<script');
    expect(snippet).toContain('&lt;script&gt;');
    expect(snippet).toContain('&amp;');
    expect(snippet).toContain('&quot;quoted&quot;');
    expect(snippet.replace(/<\/?mark>/gu, '')).not.toContain('<');

    const noMarkers = sanitizeFtsSnippet('没有标记的正文', ['关键词'], '正文里有关键词哦');
    expect(noMarkers).toBe('正文里有<mark>关键词</mark>哦');

    const unbalanced = sanitizeFtsSnippet('\u0001只有开始标记', ['关键词'], '正文');
    expect(unbalanced).toBe('正文');

    expect(sanitizeFtsSnippet(null, ['关键词'], '正文里有关键词')).toBe(
      '正文里有<mark>关键词</mark>',
    );
    expect(sanitizeFtsSnippet('', ['关键词'], '正文里有关键词')).toBe(
      '正文里有<mark>关键词</mark>',
    );
  });
});
