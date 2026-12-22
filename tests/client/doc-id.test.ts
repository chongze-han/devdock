// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  decodeDocId,
  docApiPath,
  docDirectoryFromId,
  docIdFromPathname,
  docPath,
  encodeDocId,
  isValidDocId,
} from '@client/lib/doc-id';

describe('encodeDocId / decodeDocId / doc paths', () => {
  it('encodes every slash-separated segment with encodeURIComponent', () => {
    expect(encodeDocId('sample/科研 项目/机器学习 笔记.md')).toBe(
      'sample/%E7%A7%91%E7%A0%94%20%E9%A1%B9%E7%9B%AE/%E6%9C%BA%E5%99%A8%E5%AD%A6%E4%B9%A0%20%E7%AC%94%E8%AE%B0.md',
    );
  });

  it('keeps separators as literal slashes and encodes reserved characters inside segments', () => {
    const encoded = encodeDocId('sample/a/b#c?d%e&f+g.md');
    expect(encoded).toBe('sample/a/b%23c%3Fd%25e%26f%2Bg.md');
    expect(encoded.split('/')).toHaveLength(3);
  });

  it('round-trips ids containing Chinese, spaces, punctuation and emoji', () => {
    const ids = [
      'sample/research/project-alpha.md',
      'sample/课程笔记/第 1 章：引言.md',
      'sample/文献库/[综述] Attention & Memory (2026).md',
      'sample/other/🚀 发布计划 #1?.md',
    ];
    for (const id of ids) {
      expect(decodeDocId(encodeDocId(id))).toBe(id);
    }
  });

  it('builds app and API paths from the same encoded id', () => {
    const id = 'sample/科研/机器学习 笔记.md';
    const encoded = encodeDocId(id);
    expect(docPath(id)).toBe(`/docs/${encoded}`);
    expect(docApiPath(id)).toBe(`/docs/${encoded}`);
    expect(docApiPath(id)).not.toContain(' ');
    expect(docApiPath(id)).not.toContain('科研');
  });

  it('derives the directory from the public id', () => {
    expect(docDirectoryFromId('sample/research/a.md')).toBe('sample/research');
    expect(docDirectoryFromId('sample/a.md')).toBe('sample');
    expect(docDirectoryFromId('a.md')).toBe('a.md');
  });
});

describe('docIdFromPathname', () => {
  it('extracts plain and percent-encoded ids from /docs/* pathnames', () => {
    expect(docIdFromPathname('/docs/sample/research/project-alpha.md')).toBe(
      'sample/research/project-alpha.md',
    );
    expect(docIdFromPathname('/docs/sample/%E7%A7%91%E7%A0%94/%E7%AC%94%E8%AE%B0.md')).toBe(
      'sample/科研/笔记.md',
    );
    expect(docIdFromPathname('/docs/sample/科研/笔记.md')).toBe('sample/科研/笔记.md');
    expect(docIdFromPathname('/docs/sample/a%20b/c%23d.md')).toBe('sample/a b/c#d.md');
  });

  it('rejects malformed escape sequences, traversal, encoded slashes and unrelated paths', () => {
    const rejected = [
      '/docs/',
      '/docs',
      '/docs/sample',
      '/docs/sample/',
      '/docs/sample//a.md',
      '/docs/sample/../secret.md',
      '/docs/sample/%2e%2e/secret.md',
      '/docs/sample/./a.md',
      '/docs/sample/a%2Fb.md',
      '/docs/sample/a%5Cb.md',
      '/docs/sample/a%00b.md',
      '/docs/sample/%E0%A4%A.md',
      '/routes/sample/a.md',
      '/docsx/sample/a.md',
    ];
    for (const pathname of rejected) {
      expect(docIdFromPathname(pathname), pathname).toBeNull();
    }
  });

  it('supports a custom prefix', () => {
    expect(docIdFromPathname('/kb/sample/a.md', '/kb/')).toBe('sample/a.md');
  });
});

describe('isValidDocId', () => {
  it('mirrors the shared docId schema', () => {
    expect(isValidDocId('sample/a.md')).toBe(true);
    expect(isValidDocId('sample/研究/a.md')).toBe(true);
    expect(isValidDocId('a/b')).toBe(true);
    expect(isValidDocId('ab')).toBe(false);
    expect(isValidDocId('/sample/a.md')).toBe(false);
    expect(isValidDocId('sample/')).toBe(false);
    expect(isValidDocId('sample//a.md')).toBe(false);
    expect(isValidDocId('sample/../a.md')).toBe(false);
    expect(isValidDocId('sample/a\\b.md')).toBe(false);
    expect(isValidDocId('sample/a\0b.md')).toBe(false);
    expect(isValidDocId(`sample/${'x'.repeat(1025)}.md`)).toBe(false);
  });
});
