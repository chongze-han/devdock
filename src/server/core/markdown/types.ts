import type { DocFrontmatter, TocItem } from '@shared/index.js';

export interface RenderMarkdownInput {
  content: string;
  docId: string;
  rootName: string;
  relPath: string;
}

export interface RenderMarkdownResult {
  html: string;
  toc: TocItem[];
  title: string;
  description: string | null;
  excerpt: string;
  bodyText: string;
  frontmatter: DocFrontmatter;
}

/** Context required to resolve a relative documentation URL. */
export interface DocUrlContext {
  rootName: string;
  relPath: string;
}

export interface ResolveDocAssetInput {
  roots: ReadonlyArray<{ name: string; path: string }>;
  docId: string;
}

export interface ResolvedDocAsset {
  /** Canonical absolute path (after realpath), safe to stream. */
  absPath: string;
  rootName: string;
  relPath: string;
  ext: string;
  size: number;
}
