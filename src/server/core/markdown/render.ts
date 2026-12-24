import { dirname, join, posix } from 'node:path';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { encodeDocId, type DocFrontmatter, type TocItem } from '@shared/index.js';
import hljs from 'highlight.js';
import katex from 'katex';
import MarkdownIt from 'markdown-it';
import anchor from 'markdown-it-anchor';
import sanitizeHtml from 'sanitize-html';
import type {
  Env,
  MarkdownIt as MarkdownItInstance,
  StateBlock,
  StateCore,
  StateInline,
  Token,
} from 'markdown-it';
import { parseFrontmatter } from './frontmatter.js';
import { rewriteAssetUrl, rewriteDocUrl } from './rewrite.js';
import { slugifyHeading } from './slugify.js';
import type { DocUrlContext, RenderMarkdownInput, RenderMarkdownResult } from './types.js';

interface TaskListsOptions {
  enabled?: boolean;
  label?: boolean;
  labelAfter?: boolean;
}

type TaskListsPlugin = (md: MarkdownItInstance, options?: TaskListsOptions) => void;

/**
 * markdown-it-task-lists is CommonJS only. A static default import works in
 * Vitest and Node's native ESM loader, but tsx's loader does not synthesize the
 * default export for it. Resolve the real package via its `package.json`
 * subpath first: a tsconfig `paths` alias for the bare specifier (a type shim
 * from earlier) can otherwise make tsx resolve the bare name to a `.d.ts`.
 */
function loadTaskListsPlugin(): TaskListsPlugin {
  const loadCjs = createRequire(import.meta.url);
  const candidates: unknown[] = [];
  try {
    const packageJsonPath = loadCjs.resolve('markdown-it-task-lists/package.json');
    const packageJson: unknown = loadCjs(packageJsonPath);
    const mainValue =
      packageJson !== null && typeof packageJson === 'object'
        ? (packageJson as { main?: unknown }).main
        : undefined;
    const main = typeof mainValue === 'string' && mainValue !== '' ? mainValue : 'index.js';
    candidates.push(loadCjs(join(dirname(packageJsonPath), main)));
  } catch {
    // Fall through to the bare specifier below.
  }
  try {
    candidates.push(loadCjs('markdown-it-task-lists'));
  } catch {
    // Handled by the candidate check below.
  }
  for (const loaded of candidates) {
    if (typeof loaded === 'function') {
      return loaded as TaskListsPlugin;
    }
    if (loaded !== null && typeof loaded === 'object') {
      const fallback = (loaded as { default?: unknown }).default;
      if (typeof fallback === 'function') {
        return fallback as TaskListsPlugin;
      }
    }
  }
  throw new Error('markdown-it-task-lists 插件加载失败');
}

const taskLists = loadTaskListsPlugin();

const DISPLAY_MATH_ENV_PATTERN =
  /\\begin\{(?:align|aligned|alignedat|alignat|equation|gather|gathered|cd|multline|split)\}/iu;
const MATH_TOKEN_TYPES = ['math_inline', 'math_inline_block', 'math_block'] as const;

interface MathRenderPart {
  placeholder: string;
  tex: string;
  html: string;
}

/**
 * KaTeX output is generated from untrusted TeX, so it must not be passed
 * through the user-HTML sanitizer (which intentionally strips MathML, SVG and
 * inline styles). Instead, math tokens render to unguessable text
 * placeholders, the surrounding Markdown HTML is sanitized, and only then are
 * the placeholders replaced with KaTeX output. KaTeX runs with `trust: false`
 * (no \href/\url/\htmlStyle commands), and any unexpected renderer exception
 * falls back to escaped plain TeX.
 */
class MathRenderRegistry {
  private readonly nonce = randomBytes(8).toString('hex');
  private readonly parts: MathRenderPart[] = [];

  add(tex: string, displayMode: boolean): string {
    const index = this.parts.length;
    const placeholder = `sciworkmath${this.nonce}n${index}z`;
    let html: string;
    try {
      html = katex.renderToString(tex, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        output: 'htmlAndMathml',
        maxExpand: 1000,
        maxSize: 20,
        errorColor: '#cc0000',
      });
    } catch {
      html = `<code class="math-error">${escapeHtml(tex)}</code>`;
    }
    this.parts.push({ placeholder, tex, html });
    return placeholder;
  }

  /** Substitute trusted KaTeX HTML into the already-sanitized document. */
  toHtml(html: string): string {
    let result = html;
    for (const part of this.parts) {
      result = result.replaceAll(part.placeholder, part.html);
    }
    return result;
  }

  /**
   * For plain-text extraction (excerpt/search/bodyText) use the original TeX
   * source, not KaTeX's duplicated visual + MathML output.
   */
  toPlainTextHtml(html: string): string {
    let result = html;
    for (const part of this.parts) {
      result = result.replaceAll(part.placeholder, escapeHtml(part.tex));
    }
    return result;
  }
}

function renderMathToken(registry: MathRenderRegistry, token: Token | undefined): string {
  if (token === undefined) {
    return '';
  }
  const tex = token.content;
  const isBlock = token.type === 'math_block';
  const displayMode =
    isBlock || token.type === 'math_inline_block' || DISPLAY_MATH_ENV_PATTERN.test(tex);
  const placeholder = registry.add(tex, displayMode);
  // A span keeps inline `$$...$$` valid inside paragraphs; `.math-block` is
  // styled as a block in the Web console. Top-level math blocks render the
  // same wrapper directly without an extra paragraph.
  return isBlock ? `<span class="math-block">${placeholder}</span>` : placeholder;
}

function countPrecedingBackslashes(source: string, index: number): number {
  let count = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) {
    count += 1;
  }
  return count;
}

/**
 * Inline math rules:
 * - `$...$`: opening `$` must be followed by a non-space char; closing `$` must
 *   be preceded by a non-space char and not followed by a digit. Escaped `\$`
 *   and code spans are handled by earlier markdown-it rules.
 * - `$$...$$` appearing inside a paragraph: a display-mode token (single-line).
 *   Block-level `$$` at the start of a line is handled by `strictBlockMath`.
 */
function inlineMath(state: StateInline, silent: boolean): boolean {
  const { src } = state;
  const start = state.pos;
  if (src[start] !== '$' || countPrecedingBackslashes(src, start) % 2 === 1) {
    return false;
  }

  if (src[start + 1] === '$') {
    let match = -1;
    for (let cursor = start + 2; cursor + 1 < state.posMax; cursor += 1) {
      if (
        src[cursor] === '$' &&
        src[cursor + 1] === '$' &&
        countPrecedingBackslashes(src, cursor) % 2 === 0
      ) {
        match = cursor;
        break;
      }
    }
    if (match < 0) {
      return false;
    }
    const content = src.slice(start + 2, match);
    if (content.trim() === '' || content.includes('\n')) {
      return false;
    }
    if (!silent) {
      const token = state.push('math_inline_block', 'math', 0);
      token.markup = '$$';
      token.content = content;
    }
    state.pos = match + 2;
    return true;
  }

  const next = src[start + 1];
  if (next === undefined || next === '$' || /\s/u.test(next)) {
    return false;
  }
  let match = -1;
  for (let cursor = start + 1; cursor < state.posMax; cursor += 1) {
    if (src[cursor] !== '$' || countPrecedingBackslashes(src, cursor) % 2 === 1) {
      continue;
    }
    const previous = src[cursor - 1];
    const following = src[cursor + 1];
    if (previous === undefined || /\s/u.test(previous)) {
      continue;
    }
    if (following === '$') {
      cursor += 1;
      continue;
    }
    if (following !== undefined && /\d/u.test(following)) {
      continue;
    }
    match = cursor;
    break;
  }
  if (match < 0) {
    return false;
  }
  const content = src.slice(start + 1, match);
  if (content.trim() === '' || content.includes('\n')) {
    return false;
  }
  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = content;
  }
  state.pos = match + 1;
  return true;
}

/**
 * Strict `$$` block rule. The upstream plugin treats an unclosed `$$` at the
 * start of a line as math until the end of the document; we only accept a
 * block when a matching closing `$$` exists (same line or a later line ending
 * with `$$`). Unclosed delimiters therefore stay ordinary text.
 */
function strictBlockMath(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const startShift = state.tShift[startLine] ?? 0;
  const startPos = (state.bMarks[startLine] ?? 0) + startShift;
  const firstLineEnd = state.eMarks[startLine] ?? startPos;
  if (startPos + 2 > firstLineEnd || state.src.slice(startPos, startPos + 2) !== '$$') {
    return false;
  }

  const firstContent = state.src.slice(startPos + 2, firstLineEnd);
  let firstLineBody = '';
  let closingLine = -1;
  let closingLineBody = '';

  if (firstContent.trim().endsWith('$$')) {
    const body = firstContent.trim().slice(0, -2).trim();
    if (body === '') {
      return false;
    }
    firstLineBody = body;
    closingLine = startLine;
  } else {
    for (let next = startLine + 1; next < endLine; next += 1) {
      const nextShift = state.tShift[next] ?? 0;
      const pos = (state.bMarks[next] ?? 0) + nextShift;
      const max = state.eMarks[next] ?? pos;
      if (pos < max && nextShift < state.blkIndent) {
        break;
      }
      const trimmed = state.src.slice(pos, max).trim();
      if (trimmed.endsWith('$$')) {
        closingLine = next;
        closingLineBody = trimmed.slice(0, -2).trim();
        break;
      }
    }
  }

  if (closingLine === -1) {
    return false;
  }
  if (silent) {
    return true;
  }

  state.line = closingLine + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  if (closingLine === startLine) {
    token.content = firstLineBody;
  } else {
    const middle = state.getLines(startLine + 1, closingLine, startShift, true);
    token.content = [firstContent.trim(), middle.trim(), closingLineBody]
      .filter((part) => part !== '')
      .join('\n');
  }
  token.map = [startLine, state.line];
  token.markup = '$$';
  return true;
}

const CALLOUT_FIRST_LINE_PATTERN = /^\s*\[!([A-Za-z][A-Za-z0-9_-]{0,31})\]([+-])?(?:\s+(.*))?$/u;
const CALLOUT_TYPE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
const DEFAULT_CALLOUT_TITLES: Record<string, string> = {
  note: 'Note',
  abstract: 'Abstract',
  summary: 'Summary',
  tldr: 'TL;DR',
  info: 'Info',
  todo: 'Todo',
  tip: 'Tip',
  hint: 'Hint',
  important: 'Important',
  success: 'Success',
  check: 'Check',
  done: 'Done',
  question: 'Question',
  help: 'Help',
  faq: 'FAQ',
  warning: 'Warning',
  caution: 'Caution',
  attention: 'Attention',
  failure: 'Failure',
  fail: 'Fail',
  missing: 'Missing',
  danger: 'Danger',
  error: 'Error',
  bug: 'Bug',
  example: 'Example',
  quote: 'Quote',
  cite: 'Cite',
};

interface CalloutMeta {
  type: string;
  open: boolean;
}

/** Bump when rendering output changes so unchanged files are re-rendered on next index pass. */
export const MARKDOWN_RENDER_VERSION = '2026-12-24.1';

const MAX_TITLE_LENGTH = 200;
const MAX_TOC_TEXT_LENGTH = 500;
const MAX_TOC_ID_LENGTH = 300;
const MAX_TOC_ITEMS = 500;
const EXCERPT_LENGTH = 200;
const FALLBACK_TITLE = '未命名文档';
const EMPTY_SANITIZE_OPTIONS: sanitizeHtml.IOptions = { allowedTags: [], allowedAttributes: {} };

const LANGUAGE_PATTERN = /^[a-z0-9][a-z0-9_+#.-]{0,39}$/u;
const MERMAID_FENCE_LANGUAGES = new Set(['mermaid', 'mindmap', 'mindmp']);
const ALLOWED_TAGS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'span',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
  'br',
  'strong',
  'em',
  'del',
  's',
  'input',
  'img',
  'a',
  'details',
  'summary',
  'sup',
  'sub',
  'kbd',
  'figure',
  'figcaption',
];

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function truncateUnits(value: string, max: number): string {
  return value.length > max ? value.slice(0, max).trim() : value;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
};

/**
 * sanitize-html always re-encodes text nodes, so one decoding pass is needed
 * after stripping tags to obtain plain text (e.g. `&amp;` -> `&`).
 */
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/gu, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const codePoint = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return whole;
        }
      }
      return whole;
    }
    if (body.startsWith('#')) {
      const codePoint = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return whole;
        }
      }
      return whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

function htmlToPlainText(html: string): string {
  return decodeEntities(sanitizeHtml(html, EMPTY_SANITIZE_OPTIONS));
}

function inlineChildrenText(tokens: readonly Token[] | null | undefined): string {
  if (!tokens) {
    return '';
  }
  let out = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'code_inline':
      case 'emoji':
      case 'image':
        out += token.content;
        break;
      case 'softbreak':
      case 'hardbreak':
        out += ' ';
        break;
      case 'math_inline':
      case 'math_inline_block':
      case 'math_block':
        out += token.content;
        break;
      case 'html_inline':
        out += htmlToPlainText(token.content);
        break;
      default:
        if (token.children && token.children.length > 0) {
          out += inlineChildrenText(token.children);
        }
        break;
    }
  }
  return out;
}

function inlineTokenText(token: Token | undefined): string {
  if (token === undefined) {
    return '';
  }
  if (token.children && token.children.length > 0) {
    return inlineChildrenText(token.children);
  }
  return token.content;
}

function extractH1FromTokens(tokens: readonly Token[]): string {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) {
      continue;
    }
    if (token.type === 'heading_open' && token.tag === 'h1') {
      const text = collapseWhitespace(inlineTokenText(tokens[index + 1]));
      if (text !== '') {
        return text;
      }
    } else if (token.type === 'html_block' || token.type === 'html_inline') {
      const match = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/iu.exec(token.content);
      const inner = match?.[1];
      if (inner !== undefined) {
        const text = collapseWhitespace(htmlToPlainText(inner));
        if (text !== '') {
          return text;
        }
      }
    }
  }
  return '';
}

function extractToc(tokens: readonly Token[]): TocItem[] {
  const toc: TocItem[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.type !== 'heading_open') {
      continue;
    }
    const level = Number.parseInt(token.tag.slice(1), 10);
    if (!Number.isInteger(level) || level < 1 || level > 6) {
      continue;
    }
    const rawId = token.attrGet('id');
    const id = rawId === null ? '' : String(rawId);
    if (id === '') {
      continue;
    }
    const text = truncateUnits(
      collapseWhitespace(inlineTokenText(tokens[index + 1])),
      MAX_TOC_TEXT_LENGTH,
    );
    if (text === '') {
      continue;
    }
    toc.push({ id: truncateUnits(id, MAX_TOC_ID_LENGTH), text, level });
    if (toc.length >= MAX_TOC_ITEMS) {
      break;
    }
  }
  return toc;
}

function defaultCalloutTitle(type: string): string {
  return DEFAULT_CALLOUT_TITLES[type] ?? `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
}

function findBlockquoteClose(tokens: readonly Token[], openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.type === 'blockquote_open') {
      depth += 1;
    } else if (token?.type === 'blockquote_close') {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return -1;
}

function buildCalloutTokens(
  state: StateCore,
  blockquoteOpen: Token,
  inner: readonly Token[],
): Token[] | null {
  const paragraphOpen = inner[0];
  const inlineToken = inner[1];
  const paragraphClose = inner[2];
  if (
    paragraphOpen?.type !== 'paragraph_open' ||
    inlineToken?.type !== 'inline' ||
    paragraphClose?.type !== 'paragraph_close'
  ) {
    return null;
  }

  const content = inlineToken.content;
  const newlineIndex = content.indexOf('\n');
  const firstLine = newlineIndex === -1 ? content : content.slice(0, newlineIndex);
  const match = CALLOUT_FIRST_LINE_PATTERN.exec(firstLine);
  if (match === null) {
    return null;
  }
  const rawType = match[1];
  if (rawType === undefined) {
    return null;
  }
  const type = rawType.toLowerCase();
  if (!CALLOUT_TYPE_PATTERN.test(type)) {
    return null;
  }

  const titleSource = (match[3] ?? '').trim();
  const title = titleSource === '' ? defaultCalloutTitle(type) : titleSource;
  const open = match[2] !== '-';
  const bodySource = newlineIndex === -1 ? '' : content.slice(newlineIndex + 1).trim();
  const level = blockquoteOpen.level;

  const output: Token[] = [];
  const detailsOpen = new state.Token('callout_open', '', 1);
  detailsOpen.block = true;
  detailsOpen.level = level;
  detailsOpen.meta = { type, open } satisfies CalloutMeta;
  output.push(detailsOpen);

  const titleInline = new state.Token('inline', '', 0);
  titleInline.content = title;
  titleInline.children = [];
  titleInline.level = level + 1;
  titleInline.block = false;
  output.push(titleInline);

  const summaryClose = new state.Token('callout_summary_close', '', -1);
  summaryClose.level = level;
  output.push(summaryClose);

  if (bodySource !== '') {
    const bodyOpen = new state.Token('paragraph_open', 'p', 1);
    bodyOpen.block = true;
    bodyOpen.level = level + 1;
    const bodyInline = new state.Token('inline', '', 0);
    bodyInline.content = bodySource;
    bodyInline.children = [];
    bodyInline.level = level + 2;
    bodyInline.block = false;
    const bodyClose = new state.Token('paragraph_close', 'p', -1);
    bodyClose.block = true;
    bodyClose.level = level + 1;
    output.push(bodyOpen, bodyInline, bodyClose);
  }

  output.push(...transformCalloutTokens(state, inner.slice(3)));

  const detailsClose = new state.Token('callout_close', '', -1);
  detailsClose.level = level;
  output.push(detailsClose);
  return output;
}

function transformCalloutTokens(state: StateCore, tokens: readonly Token[]): Token[] {
  const output: Token[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) {
      index += 1;
      continue;
    }
    if (token.type !== 'blockquote_open') {
      output.push(token);
      index += 1;
      continue;
    }
    const closeIndex = findBlockquoteClose(tokens, index);
    if (closeIndex === -1) {
      output.push(token);
      index += 1;
      continue;
    }
    const inner = tokens.slice(index + 1, closeIndex);
    const calloutTokens = buildCalloutTokens(state, token, inner);
    if (calloutTokens !== null) {
      output.push(...calloutTokens);
    } else {
      output.push(token, ...transformCalloutTokens(state, inner));
      const closeToken = tokens[closeIndex];
      if (closeToken !== undefined) {
        output.push(closeToken);
      }
    }
    index = closeIndex + 1;
  }
  return output;
}

function renderCalloutOpen(tokens: readonly Token[], index: number): string {
  const meta = tokens[index]?.meta;
  const rawType = meta?.type;
  const type = typeof rawType === 'string' && CALLOUT_TYPE_PATTERN.test(rawType) ? rawType : 'note';
  const open = meta?.open !== false;
  return `<details class="callout callout-${type}"${open ? ' open' : ''}><summary>`;
}

function normalizeLanguage(info: string): string {
  const first = (info.trim().split(/\s+/u)[0] ?? '').toLowerCase();
  return LANGUAGE_PATTERN.test(first) ? first : '';
}

/**
 * highlight.js output wrapped in the contract's structure. Unknown languages
 * (or invalid info strings) fall back to escaped plain text.
 */
function highlightCode(code: string, languageInfo: string): string {
  const language = normalizeLanguage(languageInfo);
  let body = escapeHtml(code);
  if (language !== '' && hljs.getLanguage(language) !== undefined) {
    try {
      body = hljs.highlight(code, { language, ignoreIllegals: true }).value;
    } catch {
      body = escapeHtml(code);
    }
  }
  const codeClass = language === '' ? 'hljs' : `hljs language-${language}`;
  const dataAttribute = language === '' ? '' : ` data-language="${language}"`;
  return `<pre class="hljs"${dataAttribute}><code class="${codeClass}">${body}</code></pre>`;
}

function renderMermaidFence(code: string, language: string): string {
  const source = code.replace(/\r\n?/gu, '\n');
  const normalized =
    language === 'mermaid' || /^\s*mindmap\b/iu.test(source) ? source : `mindmap\n${source}`;
  return `<pre class="mermaid" data-language="${language}">${escapeHtml(normalized)}</pre>\n`;
}

function createMarkdownEngine(
  math: MathRenderRegistry = new MathRenderRegistry(),
): MarkdownItInstance {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    breaks: false,
    typographer: false,
    highlight: highlightCode,
  });
  const defaultFenceRenderer = md.renderer.rules.fence;
  md.block.ruler.after('blockquote', 'math_block', strictBlockMath, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.inline.ruler.after('escape', 'math_inline', inlineMath);
  md.core.ruler.after('block', 'callout', (state) => {
    state.tokens = transformCalloutTokens(state, state.tokens);
  });
  md.use(anchor, {
    level: [1, 2, 3, 4, 5, 6],
    slugify: slugifyHeading,
    getTokensText: (tokens) => inlineChildrenText(tokens),
    uniqueSlugStartIndex: 1,
    tabIndex: false,
  });
  md.use(taskLists, { enabled: false, label: false });
  for (const rule of MATH_TOKEN_TYPES) {
    md.renderer.rules[rule] = (tokens, index) => renderMathToken(math, tokens[index]);
  }
  md.renderer.rules.code_block = (tokens, index) => {
    const token = tokens[index];
    return `${highlightCode(token?.content ?? '', '')}\n`;
  };
  md.renderer.rules.callout_open = (tokens, index) => renderCalloutOpen(tokens, index);
  md.renderer.rules.callout_summary_close = () => '</summary>';
  md.renderer.rules.callout_close = () => '</details>';
  md.renderer.rules.fence = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const language = normalizeLanguage(token?.info ?? '');
    if (token !== undefined && MERMAID_FENCE_LANGUAGES.has(language)) {
      return renderMermaidFence(token.content, language);
    }
    return defaultFenceRenderer?.(tokens, index, options, env, self) ?? '';
  };
  return md;
}

function createSanitizeOptions(context: DocUrlContext): sanitizeHtml.IOptions {
  const alignCell = (tagName: string, attribs: sanitizeHtml.Attributes): sanitizeHtml.Tag => {
    const next: Record<string, string> = { ...attribs };
    const style = next.style;
    if (style !== undefined) {
      const match = /text-align\s*:\s*(left|center|right|justify)/iu.exec(style);
      const align = match?.[1]?.toLowerCase();
      if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') {
        next.align = align;
      }
      delete next.style;
    }
    return { tagName, attribs: next };
  };

  return {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: {
      '*': ['align'],
      h1: ['id'],
      h2: ['id'],
      h3: ['id'],
      h4: ['id'],
      h5: ['id'],
      h6: ['id'],
      a: ['href', 'title', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'loading'],
      pre: ['class', 'data-language'],
      code: ['class'],
      span: ['class'],
      ul: ['class'],
      ol: ['class'],
      li: ['class'],
      input: ['type', 'checked', 'disabled', 'class'],
      details: ['open', 'class'],
      th: ['colspan', 'rowspan'],
      td: ['colspan', 'rowspan'],
    },
    allowedClasses: {
      pre: [/^hljs$/u, /^mermaid$/u],
      code: [/^hljs$/u, /^language-[a-z0-9_+#.-]{1,40}$/u],
      span: [/^hljs(?:-[a-z0-9_]+)?$/u, /^[a-z][a-z0-9]*_$/u, /^math-block$/u],
      ul: [/^contains-task-list$/u],
      ol: [/^contains-task-list$/u],
      li: [/^task-list-item(?:-enabled)?$/u],
      input: [/^task-list-item-checkbox$/u],
      details: [/^callout$/u, /^callout-[a-z0-9][a-z0-9_-]{0,31}$/u],
    },
    allowedSchemes: ['http', 'https'],
    allowedSchemesByTag: {
      a: ['http', 'https', 'mailto', 'tel', 'ftp'],
      img: ['http', 'https'],
    },
    allowProtocolRelative: false,
    nonTextTags: [
      'script',
      'style',
      'textarea',
      'option',
      'noscript',
      'template',
      'iframe',
      'object',
      'embed',
      'svg',
      'math',
      'form',
      'title',
      'link',
      'meta',
      'base',
    ],
    transformTags: {
      a: (tagName, attribs) => {
        const next: Record<string, string> = { ...attribs };
        delete next.target;
        const rawHref = next.href;
        if (rawHref !== undefined) {
          const rewritten = rewriteDocUrl(rawHref, context);
          next.href = rewritten;
          if (/^https?:\/\//iu.test(rewritten)) {
            next.target = '_blank';
          }
        }
        next.rel = 'noopener noreferrer';
        return { tagName, attribs: next };
      },
      img: (tagName, attribs) => {
        const next: Record<string, string> = { ...attribs };
        const rawSrc = next.src;
        if (rawSrc !== undefined) {
          const rewritten = rewriteAssetUrl(rawSrc, context);
          if (rewritten === '') {
            delete next.src;
          } else {
            next.src = rewritten;
          }
        }
        const loading = next.loading;
        if (loading !== undefined) {
          const lower = loading.toLowerCase();
          if (lower === 'lazy' || lower === 'eager') {
            next.loading = lower;
          } else {
            delete next.loading;
          }
        }
        return { tagName, attribs: next };
      },
      th: alignCell,
      td: alignCell,
    },
    exclusiveFilter: (frame) =>
      frame.tag === 'input' && (frame.attribs.type ?? '').toLowerCase() !== 'checkbox',
  };
}

function resolveTitle(frontmatter: DocFrontmatter, h1: string, relPath: string): string {
  if (frontmatter.title !== undefined && frontmatter.title.trim() !== '') {
    return truncateUnits(frontmatter.title.trim(), MAX_TITLE_LENGTH);
  }
  if (h1 !== '') {
    return truncateUnits(h1, MAX_TITLE_LENGTH);
  }
  const fileName = posix.basename(relPath);
  const withoutExtension = fileName.replace(/\.(?:md|markdown)$/iu, '').trim();
  if (withoutExtension !== '') {
    return truncateUnits(withoutExtension, MAX_TITLE_LENGTH);
  }
  return FALLBACK_TITLE;
}

function extractBodyText(html: string): string {
  return (
    htmlToPlainText(html)
      // eslint-disable-next-line no-control-regex -- strip C0 controls so bodyText can never collide with FTS snippet markers
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
  );
}

function createExcerpt(bodyText: string): string {
  if (bodyText === '') {
    return '';
  }
  const chars = Array.from(bodyText);
  if (chars.length <= EXCERPT_LENGTH) {
    return bodyText;
  }
  return `${chars
    .slice(0, EXCERPT_LENGTH - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * Parse one Markdown document: frontmatter + markdown-it (GFM, anchors, task
 * lists, highlight.js) followed by a strict sanitize-html allowlist pass.
 */
export function renderMarkdown(input: RenderMarkdownInput): RenderMarkdownResult {
  const content = typeof input.content === 'string' ? input.content : '';
  const relPath = input.relPath.replace(/\\/gu, '/');
  const rootName = input.rootName;
  const parsed = parseFrontmatter(content, relPath);
  const math = new MathRenderRegistry();
  const md = createMarkdownEngine(math);
  const env: Env = {};
  const tokens = md.parse(parsed.content, env);
  const rendered = md.renderer.render(tokens, md.options, env);
  const sanitized = sanitizeHtml(rendered, createSanitizeOptions({ rootName, relPath }));
  const html = math.toHtml(sanitized);
  const toc = extractToc(tokens);
  const h1 = extractH1FromTokens(tokens);
  const frontmatter = parsed.frontmatter;
  const title = resolveTitle(frontmatter, h1, relPath);
  const bodyText = extractBodyText(math.toPlainTextHtml(sanitized));
  const excerpt = createExcerpt(bodyText);

  return {
    html,
    toc,
    title,
    description: frontmatter.description ?? null,
    excerpt,
    bodyText,
    frontmatter,
  };
}

/**
 * Fallback title extraction: first level-1 heading plain text (or '' when the
 * document has none). Frontmatter is stripped first. Does not evaluate `---js`.
 */
export function extractTitleFromMarkdown(content: string): string {
  if (typeof content !== 'string' || content.trim() === '') {
    return '';
  }
  let body = content;
  try {
    body = parseFrontmatter(content, '').content;
  } catch {
    body = content;
  }
  let tokens: Token[];
  try {
    const md = createMarkdownEngine();
    const env: Env = {};
    tokens = md.parse(body, env);
  } catch {
    return '';
  }
  return extractH1FromTokens(tokens);
}

/** Encode a public document id for URLs (re-exported for convenience). */
export { encodeDocId };
