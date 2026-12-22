// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  APP_NAME as SHARED_APP_NAME,
  APP_VERSION as SHARED_APP_VERSION,
  decodeDocId as sharedDecodeDocId,
  docDirectoryFromId as sharedDocDirectoryFromId,
  encodeDocId as sharedEncodeDocId,
} from '@shared/index.js';
import { APP_NAME, APP_VERSION } from '@client/lib/app-meta';
import { decodeDocId, docDirectoryFromId, encodeDocId } from '@client/lib/doc-id';

const IDS = [
  'sample/research/project-alpha.md',
  'sample/课程笔记/第 1 章：引言.md',
  'sample/文献库/[综述] Attention & Memory (2026).md',
  'sample/other/🚀 发布计划 #1?.md',
  'sample/a/b#c?d%e&f+g.md',
  'sample/研究/笔记.md',
];

describe('local doc-id helpers stay in lockstep with @shared/index.js', () => {
  it('encodes ids identically', () => {
    for (const id of IDS) {
      expect(encodeDocId(id), id).toBe(sharedEncodeDocId(id));
    }
  });

  it('decodes ids identically', () => {
    for (const id of IDS) {
      const encoded = sharedEncodeDocId(id);
      expect(decodeDocId(encoded), id).toBe(sharedDecodeDocId(encoded));
    }
  });

  it('derives directories identically', () => {
    for (const id of [...IDS, 'sample/a.md', 'single.md']) {
      expect(docDirectoryFromId(id), id).toBe(sharedDocDirectoryFromId(id));
    }
  });

  it('keeps app metadata in sync', () => {
    expect(APP_NAME).toBe(SHARED_APP_NAME);
    expect(APP_VERSION).toBe(SHARED_APP_VERSION);
  });
});
