import { dirname, join, posix } from 'node:path';
import { createRequire } from 'node:module';
import { encodeDocId, type DocFrontmatter, type TocItem } from '@devdock/shared';
import hljs from 'highlight.js';
import MarkdownIt from 'markdown-it';
import anchor from 'markdown-it-anchor';
import sanitizeHtml from 'sanitize-html';
import type { Env, MarkdownIt as MarkdownItInstance, Token } from 'markdown-it';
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

const MAX_TITLE_LENGTH = 200;
const MAX_TOC_TEXT_LENGTH = 500;
const MAX_TOC_ID_LENGTH = 300;
const MAX_TOC_ITEMS = 500;
const EXCERPT_LENGTH = 200;
const FALLBACK_TITLE = '未命名文档';
const EMPTY_SANITIZE_OPTIONS: sanitizeHtml.IOptions = { allowedTags: [], allowedAttributes: {} };

const LANGUAGE_PATTERN = /^[a-z0-9][a-z0-9_+#.-]{0,39}$/u;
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

function createMarkdownEngine(): MarkdownItInstance {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    breaks: false,
    typographer: false,
    highlight: highlightCode,
  });
  md.use(anchor, {
    level: [1, 2, 3, 4, 5, 6],
    slugify: slugifyHeading,
    getTokensText: (tokens) => inlineChildrenText(tokens),
    uniqueSlugStartIndex: 1,
    tabIndex: false,
  });
  md.use(taskLists, { enabled: false, label: false });
  md.renderer.rules.code_block = (tokens, index) => {
    const token = tokens[index];
    return `${highlightCode(token?.content ?? '', '')}\n`;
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
      details: ['open'],
      th: ['colspan', 'rowspan'],
      td: ['colspan', 'rowspan'],
    },
    allowedClasses: {
      pre: [/^hljs$/u],
      code: [/^hljs$/u, /^language-[a-z0-9_+#.-]{1,40}$/u],
      span: [/^hljs(?:-[a-z0-9_]+)?$/u, /^[a-z][a-z0-9]*_$/u],
      ul: [/^contains-task-list$/u],
      ol: [/^contains-task-list$/u],
      li: [/^task-list-item(?:-enabled)?$/u],
      input: [/^task-list-item-checkbox$/u],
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
  const md = createMarkdownEngine();
  const env: Env = {};
  const tokens = md.parse(parsed.content, env);
  const rendered = md.renderer.render(tokens, md.options, env);
  const html = sanitizeHtml(rendered, createSanitizeOptions({ rootName, relPath }));
  const toc = extractToc(tokens);
  const h1 = extractH1FromTokens(tokens);
  const frontmatter = parsed.frontmatter;
  const title = resolveTitle(frontmatter, h1, relPath);
  const bodyText = extractBodyText(html);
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
