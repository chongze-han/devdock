#!/usr/bin/env node
/**
 * devdock 文档自检脚本（零第三方依赖，直接 `node scripts/check-docs.mjs` 运行）。
 *
 * 检查内容：
 *  1. docs/sample 下的 Markdown 数量、四类目录覆盖、frontmatter 字段与取值；
 *  2. 示例文档之间的相对 `.md` 链接、本地图片引用是否指向存在的文件；
 *  3. 示例文档是否使用了 GFM 表格 / 任务列表 / 代码块 / 引用；
 *  4. README.md 与 docs/guide/*.md 中的本地相对链接是否存在。
 *
 * 注意：这里使用轻量 frontmatter 解析（仅覆盖示例里用到的单行 YAML 写法）。
 * 真正的 YAML 合法性、渲染与 XSS 清洗由 @devdock/core 的单测和真实索引验证。
 * 使用 `--verbose` 可以查看每个文件的检查详情。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sampleRoot = join(root, 'docs', 'sample');
const verbose = process.argv.includes('--verbose');

/** 与 packages/shared/src/constants.ts 的 DOC_CATEGORY_ALIASES 保持一致。 */
const CATEGORY_ALIASES = {
  research: 'research',
  科研: 'research',
  科研项目: 'research',
  项目: 'research',
  project: 'research',
  course: 'course',
  courses: 'course',
  课程: 'course',
  课程笔记: 'course',
  本科: 'course',
  研究生: 'course',
  lecture: 'course',
  notes: 'course',
  literature: 'literature',
  文献: 'literature',
  文献库: 'literature',
  paper: 'literature',
  papers: 'literature',
  references: 'literature',
  book: 'book',
  books: 'book',
  图书: 'book',
  书籍: 'book',
  reading: 'book',
  other: 'other',
  其他: 'other',
};

const CATEGORY_MATCHERS = [
  ['文献', 'literature'],
  ['literature', 'literature'],
  ['科研', 'research'],
  ['research', 'research'],
  ['课程', 'course'],
  ['course', 'course'],
  ['本科', 'course'],
  ['研究生', 'course'],
  ['图书', 'book'],
  ['书籍', 'book'],
  ['book', 'book'],
];

const REQUIRED_CATEGORIES = ['research', 'course', 'literature', 'book'];
const SAMPLE_FIELDS = ['title', 'tags', 'date', 'category', 'description'];
const ASSET_EXTENSIONS = new Set([
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.bmp',
  '.ico',
  '.pdf',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.txt',
  '.csv',
  '.json',
]);

const errors = [];
const warnings = [];
const notes = [];

function error(message) {
  errors.push(message);
}

function warn(message) {
  warnings.push(message);
}

function relFromRoot(file) {
  return relative(root, file).split(sep).join('/');
}

function listFiles(dir, predicate) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out.sort();
}

/** 去掉围栏代码块与行内代码，避免把模板里的示例链接当成真实链接。 */
function stripCode(markdown) {
  let text = markdown.replace(/\r\n/g, '\n');
  text = text.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '');
  text = text.replace(/^~~~[^\n]*\n[\s\S]*?^~~~[ \t]*$/gm, '');
  text = text.replace(/`[^`\n]*`/g, '');
  return text;
}

/** 只支持示例里出现的单行 YAML：引号字符串、内联数组、未加引号的标量。 */
function parseScalar(raw) {
  const value = raw.trim();
  if (value === '') return '';
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error(`双引号字符串无法解析: ${value}`);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  return value;
}

function splitTopLevel(value) {
  const parts = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (quote) {
      current += char;
      if (char === quote && value[i - 1] !== '\\') quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ',') {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim() !== '' || parts.length > 0) parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function parseFrontmatter(markdown, file) {
  const text = markdown.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) {
    error(`${relFromRoot(file)}: 缺少 YAML frontmatter（文件必须以 --- 开头）`);
    return null;
  }
  const end = text.indexOf('\n---', 4);
  if (end === -1) {
    error(`${relFromRoot(file)}: frontmatter 没有结束标记 ---`);
    return null;
  }
  const raw = text.slice(4, end);
  const data = {};
  for (const [index, line] of raw.split('\n').entries()) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) {
      error(`${relFromRoot(file)}: frontmatter 第 ${index + 2} 行无法解析: ${line}`);
      continue;
    }
    const [, key, rest] = match;
    try {
      if (rest.trim().startsWith('[')) {
        if (!rest.trim().endsWith(']')) throw new Error('内联数组缺少 ]');
        const inner = rest.trim().slice(1, -1);
        data[key] = inner.trim() === '' ? [] : splitTopLevel(inner).map(parseScalar);
      } else if (rest.trim() === '|' || rest.trim() === '>') {
        throw new Error('check-docs 只支持单行标量/内联数组');
      } else {
        data[key] = parseScalar(rest);
      }
    } catch (err) {
      error(`${relFromRoot(file)}: frontmatter 字段 ${key} 解析失败: ${err.message}`);
    }
  }
  const body = text.slice(end + 4).replace(/^\n/, '');
  return { data, body };
}

function categoryFromPath(relPath) {
  const segments = relPath.split('/').slice(0, -1);
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (CATEGORY_ALIASES[lower]) return CATEGORY_ALIASES[lower];
    for (const [keyword, category] of CATEGORY_MATCHERS) {
      if (lower.includes(keyword)) return category;
    }
  }
  return 'other';
}

function normalizeCategory(value) {
  if (typeof value !== 'string') return undefined;
  return CATEGORY_ALIASES[value.trim().toLowerCase()];
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** 收集 Markdown 中的相对链接与图片；跳过外链、锚点、绝对路径。 */
function collectLinks(markdown) {
  const text = stripCode(markdown);
  const links = [];
  const pattern = /(!?)\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    links.push({ image: match[1] === '!', label: match[2], href: match[3] });
  }
  return links;
}

function resolveLocalLink(file, rawHref, allowedRoot) {
  let href = rawHref.trim();
  if (href.startsWith('<') && href.endsWith('>')) href = href.slice(1, -1);
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    error(`${relFromRoot(file)}: 链接不是合法的百分号编码: ${href}`);
    return null;
  }
  if (!decoded || decoded.startsWith('#') || decoded.startsWith('/')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) return null;
  const withoutFragment = decoded.split('#')[0].split('?')[0];
  if (!withoutFragment) return null;
  if (withoutFragment.includes('{') || withoutFragment.includes('<')) return null;
  const target = resolve(dirname(file), withoutFragment);
  const rootWithSep = allowedRoot.endsWith(sep) ? allowedRoot : allowedRoot + sep;
  if (target !== allowedRoot && !target.startsWith(rootWithSep)) {
    error(`${relFromRoot(file)}: 相对链接越出允许的文档根: ${href}`);
    return null;
  }
  return { target, withoutFragment };
}

function checkSampleDoc(file) {
  const markdown = readFileSync(file, 'utf8');
  const parsed = parseFrontmatter(markdown, file);
  const result = {
    file,
    category: null,
    mdLinks: 0,
    imageLinks: 0,
    hasTable: false,
    hasTasks: false,
    hasCode: false,
    hasQuote: false,
  };
  if (!parsed) return result;
  const { data, body } = parsed;
  const relPath = relative(sampleRoot, file).split(sep).join('/');
  const inferred = categoryFromPath(relPath);

  for (const field of SAMPLE_FIELDS) {
    if (!(field in data)) {
      error(`${relFromRoot(file)}: frontmatter 缺少字段 ${field}`);
    }
  }
  if ('title' in data) {
    if (typeof data.title !== 'string' || data.title.trim().length === 0) {
      error(`${relFromRoot(file)}: title 必须是非空字符串`);
    } else if (data.title.length > 200) {
      error(`${relFromRoot(file)}: title 超过 200 字符`);
    }
  }
  if ('tags' in data) {
    if (!Array.isArray(data.tags) || data.tags.length === 0) {
      error(`${relFromRoot(file)}: tags 应为非空字符串数组`);
    } else {
      const seen = new Set();
      if (data.tags.length > 40) error(`${relFromRoot(file)}: tags 超过 40 个`);
      for (const tag of data.tags) {
        if (typeof tag !== 'string' || tag.trim().length === 0) {
          error(`${relFromRoot(file)}: tags 中存在空标签或非字符串`);
          continue;
        }
        if (tag.length > 60) error(`${relFromRoot(file)}: 标签过长: ${tag}`);
        const key = tag.trim().toLowerCase();
        if (seen.has(key)) error(`${relFromRoot(file)}: 标签重复（不区分大小写）: ${tag}`);
        seen.add(key);
      }
    }
  }
  if ('date' in data) {
    if (typeof data.date !== 'string' || !isValidDate(data.date)) {
      error(`${relFromRoot(file)}: date 必须是 YYYY-MM-DD 格式的有效日期（示例使用 2026 年）`);
    } else if (!data.date.startsWith('2026-')) {
      warn(`${relFromRoot(file)}: 示例日期不是 2026 年: ${data.date}`);
    }
  }
  if ('description' in data) {
    if (typeof data.description !== 'string' || data.description.trim().length === 0) {
      error(`${relFromRoot(file)}: description 必须是非空字符串`);
    } else if (data.description.length > 4000) {
      error(`${relFromRoot(file)}: description 超过 4000 字符`);
    }
  }
  if ('category' in data) {
    const normalized = normalizeCategory(data.category);
    if (!normalized) {
      error(`${relFromRoot(file)}: category 无法识别: ${String(data.category)}`);
    } else {
      result.category = normalized;
      if (normalized !== inferred) {
        warn(
          `${relFromRoot(file)}: category=${normalized} 与路径推断 ${inferred} 不一致（以 frontmatter 为准）`,
        );
      }
    }
  }

  result.hasTable = /^\s*\|.+\|\s*$/m.test(body) && /^\s*\|[\s:|-]+\|\s*$/m.test(body);
  result.hasTasks = /^\s*[-*] \[[ xX]\] /m.test(body);
  result.hasCode = /^```[^\n]*\n[\s\S]*?^```/m.test(body);
  result.hasQuote = /^\s*>\s?/m.test(body);

  for (const link of collectLinks(markdown)) {
    const resolved = resolveLocalLink(file, link.href, sampleRoot);
    if (!resolved) continue;
    const { target, withoutFragment } = resolved;
    if (link.image) {
      result.imageLinks += 1;
      if (!existsSync(target) || !statSync(target).isFile()) {
        error(`${relFromRoot(file)}: 图片不存在: ${link.href}`);
      } else if (!ASSET_EXTENSIONS.has(extname(target).toLowerCase())) {
        error(`${relFromRoot(file)}: 图片扩展名不在资源白名单内: ${link.href}`);
      }
    } else if (/\.(md|markdown)$/i.test(withoutFragment)) {
      result.mdLinks += 1;
      if (!existsSync(target) || !statSync(target).isFile()) {
        error(`${relFromRoot(file)}: 相对 .md 链接目标不存在: ${link.href}`);
      }
    } else if (!existsSync(target)) {
      error(`${relFromRoot(file)}: 相对链接目标不存在: ${link.href}`);
    }
  }

  if (verbose) {
    notes.push(
      `  ${relPath}  [${result.category ?? '?'}] md→${result.mdLinks} img→${result.imageLinks}` +
        ` table=${result.hasTable ? 'Y' : '-'} tasks=${result.hasTasks ? 'Y' : '-'} code=${result.hasCode ? 'Y' : '-'}`,
    );
  }
  return result;
}

function checkDocLinks(file, allowedRoot) {
  const markdown = readFileSync(file, 'utf8');
  let count = 0;
  for (const link of collectLinks(markdown)) {
    const resolved = resolveLocalLink(file, link.href, allowedRoot);
    if (!resolved) continue;
    count += 1;
    const { target, withoutFragment } = resolved;
    if (!existsSync(target)) {
      error(`${relFromRoot(file)}: 本地链接目标不存在: ${link.href}`);
    } else if (withoutFragment.endsWith('/')) {
      if (!statSync(target).isDirectory()) {
        error(`${relFromRoot(file)}: 链接目标应为目录: ${link.href}`);
      }
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// 开始检查
// ---------------------------------------------------------------------------

if (!existsSync(sampleRoot)) {
  error('docs/sample 目录不存在');
}

const sampleFiles = listFiles(sampleRoot, (file) => /\.(md|markdown)$/i.test(file));
const results = sampleFiles.map(checkSampleDoc);

const counts = Object.fromEntries(REQUIRED_CATEGORIES.map((category) => [category, 0]));
let otherCount = 0;
for (const result of results) {
  if (result.category && REQUIRED_CATEGORIES.includes(result.category))
    counts[result.category] += 1;
  else otherCount += 1;
}

if (sampleFiles.length < 10) {
  error(`示例文档不足 10 篇（当前 ${sampleFiles.length} 篇）`);
}
for (const category of REQUIRED_CATEGORIES) {
  if (counts[category] === 0)
    error(`示例文档未覆盖分类 ${category}/（目录名需为 research/course/literature/book）`);
}

const totalMdLinks = results.reduce((sum, item) => sum + item.mdLinks, 0);
const docsWithMdLinks = results.filter((item) => item.mdLinks > 0).length;
const totalImages = results.reduce((sum, item) => sum + item.imageLinks, 0);
if (totalMdLinks < 2 || docsWithMdLinks < 2)
  error('至少需要 2 篇示例文档通过相对 .md 链接互相引用');
if (totalImages < 1) error('示例文档至少需要引用 1 张本地图片');
if (!results.some((item) => item.hasTable)) error('示例文档中未发现 GFM 表格');
if (!results.some((item) => item.hasTasks)) error('示例文档中未发现 GFM 任务列表');
if (!results.some((item) => item.hasCode)) error('示例文档中未发现围栏代码块');
if (!results.some((item) => item.hasQuote)) error('示例文档中未发现引用块');

const assetDir = join(sampleRoot, 'assets');
const assets = existsSync(assetDir)
  ? readdirSync(assetDir)
      .filter((name) => statSync(join(assetDir, name)).isFile())
      .sort()
  : [];
if (!assets.some((name) => /\.(svg|png)$/i.test(name)))
  error('docs/sample/assets 下缺少安全 SVG 或 PNG 小图');
if (!assets.some((name) => /[^\x00-\x7F]/.test(name))) {
  warn('assets 下没有中文文件名，中文路径编码处理未被示例覆盖');
}

// README 与指南的本地链接
const guideDir = join(root, 'docs', 'guide');
const guideFiles = listFiles(guideDir, (file) => /\.md$/i.test(file));
const readmePath = join(root, 'README.md');
let readmeLinkCount = 0;
let guideLinkCount = 0;
if (!existsSync(readmePath)) {
  error('README.md 不存在');
} else {
  readmeLinkCount = checkDocLinks(readmePath, root);
  const readmeText = readFileSync(readmePath, 'utf8');
  for (const result of results) {
    const rel = relative(root, result.file).split(sep).join('/');
    if (
      /\.md$/.test(rel) &&
      !readmeText.includes(rel) &&
      !readmeText.includes(rel.replace(/^docs\//, ''))
    ) {
      warn(`README.md 未引用示例文档 ${rel}`);
    }
  }
  if (guideFiles.length < 3) error(`docs/guide 下指南不足 3 篇（当前 ${guideFiles.length} 篇）`);
  for (const file of guideFiles) {
    guideLinkCount += checkDocLinks(file, root);
  }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

process.stdout.write('devdock 文档自检\n');
process.stdout.write(`  docs/sample: ${sampleFiles.length} 篇 Markdown\n`);
process.stdout.write(
  `    research ${counts.research} | course ${counts.course} | literature ${counts.literature} | book ${counts.book} | other ${otherCount}\n`,
);
process.stdout.write(`  相对 .md 链接 ${totalMdLinks} 条（${docsWithMdLinks} 篇文档有出链）\n`);
process.stdout.write(
  `  本地图片引用 ${totalImages} 条；assets: ${assets.join(', ') || '（无）'}\n`,
);
process.stdout.write(
  `  docs/guide: ${guideFiles.length} 篇；README/指南本地相对链接 ${readmeLinkCount + guideLinkCount} 条\n`,
);
if (notes.length > 0) {
  process.stdout.write('逐文件：\n');
  process.stdout.write(notes.join('\n') + '\n');
}
for (const message of warnings) process.stdout.write(`  [warn] ${message}\n`);
for (const message of errors) process.stdout.write(`  [error] ${message}\n`);
if (errors.length > 0) {
  process.stdout.write(`\n✗ 检查失败：${errors.length} 个错误，${warnings.length} 个警告\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`\n✓ 检查通过：0 个错误，${warnings.length} 个警告\n`);
}
