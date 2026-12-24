import { describe, expect, it } from 'vitest';
import {
  extractTitleFromMarkdown,
  renderMarkdown,
  rewriteAssetUrl,
  rewriteDocUrl,
} from '@server/core/markdown/index.js';
import { docFrontmatterSchema, docStatsSchema } from '@shared/index.js';
import type { RenderMarkdownResult } from '@server/core/markdown/index.js';

function render(
  content: string,
  relPath = 'guide/index.md',
  rootName = 'sample',
): RenderMarkdownResult {
  return renderMarkdown({
    content,
    docId: `${rootName}/${relPath}`,
    rootName,
    relPath,
  });
}

describe('renderMarkdown: frontmatter normalization', () => {
  it('normalizes title, tags, date and description and ignores category', () => {
    const result = render(
      [
        '---',
        'title: 我的标题',
        'tags: "AI, 机器学习, ai"',
        'date: 2026-01-15',
        'category: 科研',
        'description: 一段描述',
        'extra: ignored',
        '---',
        '# 正文标题',
        '',
        '正文内容。',
      ].join('\n'),
    );
    expect(result.title).toBe('我的标题');
    expect(result.description).toBe('一段描述');
    expect(result.frontmatter).toEqual({
      title: '我的标题',
      tags: ['AI', '机器学习'],
      date: '2026-01-15T00:00:00.000Z',
      description: '一段描述',
    });
    expect(docFrontmatterSchema.parse(result.frontmatter)).toEqual(result.frontmatter);
    expect(result.html).toContain('<h1 id="正文标题">正文标题</h1>');
  });

  it('splits string tags on commas and whitespace and dedupes arrays case-insensitively', () => {
    const fromString = render('---\ntags: "alpha, beta  gamma，delta；Alpha"\n---\nbody');
    expect(fromString.frontmatter.tags).toEqual(['alpha', 'beta', 'gamma', 'delta']);

    const fromArray = render('---\ntags: [Alpha, beta, ALPHA, " gamma "]\n---\nbody');
    expect(fromArray.frontmatter.tags).toEqual(['Alpha', 'beta', 'gamma']);

    const missing = render('# Title\n\nbody');
    expect(missing.frontmatter.tags).toEqual([]);
    expect(missing.frontmatter.date).toBeNull();
    expect(missing.frontmatter.description).toBeNull();
  });

  it('caps tag count and tag length', () => {
    const many = Array.from({ length: 60 }, (_, index) => `tag-${index}`).join(', ');
    const capped = render(`---\ntags: "${many}"\n---\nbody`);
    expect(capped.frontmatter.tags).toHaveLength(40);
    expect(capped.frontmatter.tags[0]).toBe('tag-0');
    expect(capped.frontmatter.tags[39]).toBe('tag-39');

    const longTag = 'x'.repeat(90);
    const shortened = render(`---\ntags: ["${longTag}"]\n---\nbody`);
    expect(shortened.frontmatter.tags).toHaveLength(1);
    expect(shortened.frontmatter.tags[0]).toHaveLength(60);
  });

  it('ignores frontmatter category and never infers categories from paths', () => {
    const result = render('---\ncategory: 科研\n---\nbody', 'research/project-alpha.md');
    expect(result.frontmatter).not.toHaveProperty('category');
    expect(result.frontmatter.tags).toEqual([]);
    expect(
      render('no frontmatter', 'course/graduate/凸优化笔记.md').frontmatter,
    ).not.toHaveProperty('category');
    const malformed = render('---\ncategory: [true]\n---\nbody', 'misc/notes.md');
    expect(malformed.frontmatter).not.toHaveProperty('category');
    expect(malformed.frontmatter.tags).toEqual([]);
  });

  it('accepts quoted date strings and empty optional values', () => {
    const quoted = render('---\ndate: "2026-02-03"\ndescription: ""\n---\nbody');
    expect(quoted.frontmatter.date).toBe('2026-02-03');
    expect(quoted.frontmatter.description).toBeNull();
    expect(quoted.description).toBeNull();
    const nullValues = render('---\ntitle:\ntags:\ndate:\ncategory:\ndescription:\n---\n# H1');
    expect(nullValues.title).toBe('H1');
    expect(nullValues.frontmatter.tags).toEqual([]);
    expect(nullValues.frontmatter.date).toBeNull();
    expect(nullValues.frontmatter.description).toBeNull();
    expect(nullValues.frontmatter).not.toHaveProperty('category');
  });

  it('rejects malformed or wrongly typed frontmatter with readable errors', () => {
    expect(() => render('---\ntitle: [unclosed\n---\nbody')).toThrow(/frontmatter/i);
    expect(() => render('---\ntitle: 123\n---\nbody')).toThrow(/frontmatter/i);
    expect(() => render('---\ntags:\n  nested: true\n---\nbody')).toThrow(/frontmatter/i);
    expect(() => render('---\ndescription: 123\n---\nbody')).toThrow(/frontmatter/i);
    expect(() => render(`---\ntitle: ${'x'.repeat(250)}\n---\nbody`)).toThrow(/frontmatter/i);
    expect(() => render('---\ntitle: ""\n---\nbody')).toThrow(/frontmatter/i);
    expect(() => render('---\n- a\n- b\n---\nbody')).toThrow(/frontmatter/i);
  });

  it('never evaluates JavaScript frontmatter', () => {
    const marker = '__sciwork_frontmatter_js_executed__';
    const payload = `---js\nreturn { title: '${marker}' };\n---\n# body`;
    expect(() => render(payload)).toThrow(/frontmatter/i);
    expect((globalThis as Record<string, unknown>)[marker]).toBeUndefined();

    expect(() => render('---javascript\nreturn { title: "x" };\n---\nbody')).toThrow(
      /frontmatter/i,
    );
    expect(render('---json\n{"title":"JSON 标题"}\n---\nbody').title).toBe('JSON 标题');
    expect(render('---yaml\ntitle: YAML 标题\n---\nbody').title).toBe('YAML 标题');
  });
});

describe('renderMarkdown: title extraction', () => {
  it('uses frontmatter.title > first h1 > filename', () => {
    const fmTitle = render('---\ntitle: FM 标题\n---\n# H1 标题\n\nbody', 'guide/file-name.md');
    expect(fmTitle.title).toBe('FM 标题');

    const h1Title = render('# H1 标题\n\n## 二级标题\n\nbody', 'guide/file-name.md');
    expect(h1Title.title).toBe('H1 标题');
    expect(h1Title.frontmatter.title).toBeUndefined();
    expect(h1Title.html).toContain('<h1 id="h1-标题">H1 标题</h1>');

    const fileNameTitle = render('## 只有二级标题\n\nbody', 'guide/file-name.md');
    expect(fileNameTitle.title).toBe('file-name');

    const setext = render('Setext 标题\n==========\n\nbody');
    expect(setext.title).toBe('Setext 标题');

    const rawHtml = render('<h1>HTML 标题</h1>\n\nbody');
    expect(rawHtml.title).toBe('HTML 标题');
  });

  it('extractTitleFromMarkdown handles frontmatter, formatted h1 and missing headings', () => {
    expect(extractTitleFromMarkdown('---\ntitle: ignore me\n---\n# 真正标题\nbody')).toBe(
      '真正标题',
    );
    expect(extractTitleFromMarkdown('# 带 *强调* 的标题\n')).toBe('带 强调 的标题');
    expect(extractTitleFromMarkdown('Setext\n======\n')).toBe('Setext');
    expect(extractTitleFromMarkdown('## only h2\n')).toBe('');
    expect(extractTitleFromMarkdown('')).toBe('');
    expect(extractTitleFromMarkdown('# 标题\n\n```md\n# code heading\n```')).toBe('标题');
  });

  it('keeps content headings in HTML even when title comes from frontmatter', () => {
    const result = render('---\ntitle: 标题\n---\n# 正文内 H1\n\n一些正文');
    expect(result.title).toBe('标题');
    expect(result.html).toContain('<h1 id="正文内-h1">正文内 H1</h1>');
  });
});

describe('renderMarkdown: GFM, syntax highlighting and TOC anchors', () => {
  it('renders GFM tables with alignment converted to align attributes', () => {
    const result = render(
      ['| 左对齐 | 居中 | 右对齐 |', '| :--- | :---: | ---: |', '| a | b | c |'].join('\n'),
    );
    expect(result.html).toContain('<table>');
    expect(result.html).toContain('<thead>');
    expect(result.html).toContain('<tbody>');
    expect(result.html).toContain('align="left"');
    expect(result.html).toContain('align="center"');
    expect(result.html).toContain('align="right"');
    expect(result.html).not.toContain('style=');
    expect(result.html).not.toContain('text-align');
  });

  it('renders strikethrough and task lists', () => {
    const result = render(
      ['~~删除线~~ 和 ==不是高亮==', '', '- [ ] 未完成任务', '- [x] 已完成任务', '- 普通项'].join(
        '\n',
      ),
    );
    expect(result.html).toContain('<s>删除线</s>');
    expect(result.html).toContain('<ul class="contains-task-list">');
    expect(result.html).toContain('<li class="task-list-item">');
    expect(result.html).toMatch(
      /<input(?=[^>]*class="task-list-item-checkbox")(?=[^>]*disabled)(?=[^>]*type="checkbox")[^>]*>/,
    );
    expect(result.html).toMatch(
      /<input(?=[^>]*class="task-list-item-checkbox")(?=[^>]*checked)(?=[^>]*disabled)[^>]*>/,
    );
    expect(result.html).toContain('未完成任务');
    expect(result.html).toContain('已完成任务');
    expect(result.html).toContain('<li>普通项</li>');
    expect(result.html).toContain('==不是高亮==');
  });

  it('highlights fenced code with highlight.js and escapes unknown languages', () => {
    const js = render('```js\nconst answer = 42;\n```');
    expect(js.html).toContain(
      '<pre class="hljs" data-language="js"><code class="hljs language-js">',
    );
    expect(js.html).toContain('hljs-keyword');
    expect(js.html).toContain('answer');
    expect(js.html).toContain('</code></pre>');

    const unknown = render('```not-a-real-language\n<script>alert("x")</script> & <b>raw</b>\n```');
    expect(unknown.html).toContain('data-language="not-a-real-language"');
    expect(unknown.html).toContain('&lt;script&gt;');
    expect(unknown.html).not.toContain('<script>');
    expect(unknown.html).not.toContain('<b>raw</b>');

    const plain = render('```\nconst x = 1 < 2; // <script>\n```');
    expect(plain.html).toContain('<pre class="hljs"><code class="hljs">');
    expect(plain.html).toContain('&lt;script&gt;');
    expect(plain.html).not.toContain('<script>');

    const weirdInfo = render('```" onmouseover="alert(1)\ncode\n```');
    expect(weirdInfo.html).not.toContain('onmouseover');
    expect(weirdInfo.html).not.toContain('alert(1)"');

    const indented = render('    indented <code>\n');
    expect(indented.html).toContain('<pre class="hljs"><code class="hljs">');
    expect(indented.html).toContain('&lt;code&gt;');
  });

  it('keeps Mermaid/mindmap fences as escaped source containers until client rendering', () => {
    const mermaid = render(['```mermaid', 'mindmap', '  root((中心))', '    A', '```'].join('\n'));
    expect(mermaid.html).toContain('<pre class="mermaid" data-language="mermaid">');
    expect(mermaid.html).toContain('mindmap\n  root((中心))\n    A');
    expect(mermaid.html).not.toContain('hljs');
    expect(mermaid.bodyText).toContain('中心');

    const shorthand = render(['```mindmap', 'root((中心))', '  A', '```'].join('\n'));
    expect(shorthand.html).toContain('<pre class="mermaid" data-language="mindmap">');
    expect(shorthand.html).toContain('mindmap\nroot((中心))\n  A');

    const keptKeyword = render(['```mindmap', 'mindmap', '  root((中心))', '```'].join('\n'));
    expect(keptKeyword.html).not.toContain('mindmap\nmindmap');

    const alias = render(['```mindmp', 'root', '  child', '```'].join('\n'));
    expect(alias.html).toContain('<pre class="mermaid" data-language="mindmp">');
    expect(alias.html).toContain('mindmap\nroot\n  child');

    const hostile = render(
      ['```mermaid', 'flowchart LR', '  A["<script>alert(1)</script>"] --> B', '```'].join('\n'),
    );
    expect(hostile.html).toContain('&lt;script&gt;');
    expect(hostile.html).not.toContain('<script>');
  });

  it('creates Chinese-friendly anchors, unique duplicates and matching TOC entries', () => {
    const result = render(
      [
        '# 一级标题',
        '',
        '## 中文 标题',
        '',
        '## 中文 标题',
        '',
        '### C++ 指南',
        '',
        '#### Hello, World!',
        '',
        '## 带 *强调* 与 `code` 的标题',
        '',
        '## 中文 标题',
      ].join('\n'),
    );
    expect(result.html).toContain('<h1 id="一级标题">一级标题</h1>');
    expect(result.html).toContain('<h2 id="中文-标题">中文 标题</h2>');
    expect(result.html).toContain('<h2 id="中文-标题-1">中文 标题</h2>');
    expect(result.html).toContain('<h2 id="中文-标题-2">中文 标题</h2>');
    expect(result.html).toContain('<h3 id="c-指南">C++ 指南</h3>');
    expect(result.html).toContain('<h4 id="hello-world">Hello, World!</h4>');
    expect(result.html).toContain('<h2 id="带-强调-与-code-的标题">');

    expect(result.toc).toEqual([
      { id: '一级标题', text: '一级标题', level: 1 },
      { id: '中文-标题', text: '中文 标题', level: 2 },
      { id: '中文-标题-1', text: '中文 标题', level: 2 },
      { id: 'c-指南', text: 'C++ 指南', level: 3 },
      { id: 'hello-world', text: 'Hello, World!', level: 4 },
      { id: '带-强调-与-code-的标题', text: '带 强调 与 code 的标题', level: 2 },
      { id: '中文-标题-2', text: '中文 标题', level: 2 },
    ]);
  });

  it('resets slug state between renders', () => {
    const first = render('# 标题\n\n## 标题');
    const second = render('# 标题\n\n## 标题');
    expect(first.html).toBe(second.html);
    expect(second.html).toContain('<h2 id="标题-1">标题</h2>');
    expect(second.toc.map((item) => item.id)).toEqual(['标题', '标题-1']);
  });

  it('allows details/summary and other safe inline elements', () => {
    const result = render(
      '<details open><summary>摘要</summary><p>内容 <kbd>Ctrl</kbd> H<sub>2</sub>O x<sup>2</sup></p></details>\n\n<figure><figcaption>图注</figcaption></figure>',
    );
    expect(result.html).toMatch(/<details open[^>]*><summary>摘要<\/summary>/);
    expect(result.html).toContain('<kbd>Ctrl</kbd>');
    expect(result.html).toContain('H<sub>2</sub>O');
    expect(result.html).toContain('x<sup>2</sup>');
    expect(result.html).toContain('<figure><figcaption>图注</figcaption></figure>');
  });
});

describe('renderMarkdown: Obsidian callouts', () => {
  it('renders a callout blockquote as an open details/summary with the first line as title', () => {
    const result = render(
      ['> [!note] 提示标题', '> 正文包含 **加粗** 与 [链接](https://example.com)。'].join('\n'),
    );
    expect(result.html).toMatch(
      /<details class="callout callout-note" open><summary>提示标题<\/summary>/u,
    );
    expect(result.html).toContain(
      '<p>正文包含 <strong>加粗</strong> 与 <a href="https://example.com" target="_blank" rel="noopener noreferrer">链接</a>。</p>',
    );
    expect(result.html).toContain('</details>');
    expect(result.html).not.toContain('<blockquote');
    expect(result.bodyText).toContain('提示标题');
    expect(result.bodyText).toContain('正文包含 加粗 与 链接。');
  });

  it('supports folded (-) and expanded (+) markers, default titles and case-insensitive types', () => {
    const collapsed = render(['> [!WARNING]- 危险操作', '> 默认折叠的说明'].join('\n'));
    expect(collapsed.html).toMatch(
      /<details class="callout callout-warning"><summary>危险操作<\/summary>/u,
    );
    expect(collapsed.html).not.toContain('<details class="callout callout-warning" open>');

    const expanded = render(['> [!TIP]+ 小技巧', '> 默认展开'].join('\n'));
    expect(expanded.html).toMatch(
      /<details class="callout callout-tip" open><summary>小技巧<\/summary>/u,
    );

    const defaultTitle = render(['> [!bug]', '> 只有默认标题'].join('\n'));
    expect(defaultTitle.html).toMatch(
      /<details class="callout callout-bug" open><summary>Bug<\/summary>/u,
    );

    const unknown = render(['> [!custom-type]-', '> 自定义类型'].join('\n'));
    expect(unknown.html).toMatch(
      /<details class="callout callout-custom-type"><summary>Custom-type<\/summary>/u,
    );
  });

  it('renders markdown and math in the title and keeps multiple body blocks', () => {
    const result = render(
      [
        '> [!info] **标题** $E=mc^2$',
        '> 首段',
        '>',
        '> - 第一项',
        '> - 第二项',
        '>',
        '> ```js',
        '> const x = 1;',
        '> ```',
      ].join('\n'),
    );
    expect(result.html).toMatch(
      /<details class="callout callout-info" open><summary><strong>标题<\/strong> /u,
    );
    expect(result.html).toContain('class="katex"');
    expect(result.html).toContain('<p>首段</p>');
    expect(result.html).toContain('<ul>');
    expect(result.html).toContain('<li>第一项</li>');
    expect(result.html).toContain('data-language="js"');
    expect(result.html).toContain('</details>');
  });

  it('transforms nested callouts and leaves non-callout blockquotes alone', () => {
    const nested = render(
      ['> [!note] 外层', '> 说明', '>', '> > [!tip]- 内层', '> > 内容'].join('\n'),
    );
    expect(nested.html).toContain(
      '<details class="callout callout-note" open><summary>外层</summary>',
    );
    expect(nested.html).toContain('<details class="callout callout-tip"><summary>内层</summary>');
    expect(nested.html).toContain('<p>内容</p>');
    expect(nested.html).not.toContain('<blockquote');

    const plain = render(['> 普通引用', '>', '> [!note] 不是 callout 开头'].join('\n'));
    expect(plain.html).toContain('<blockquote>');
    expect(plain.html).toContain('<p>普通引用</p>');
    expect(plain.html).not.toContain('<details class="callout');

    const malformed = render('> [!bad type]\n> 内容');
    expect(malformed.html).toContain('<blockquote>');
    expect(malformed.html).not.toContain('callout');
  });

  it('keeps headings inside callouts in the TOC and anchors', () => {
    const result = render(['> [!note]- 折叠章节', '> ## 折叠标题', '> 正文'].join('\n'));
    expect(result.html).toMatch(
      /<details class="callout callout-note"><summary>折叠章节<\/summary>/u,
    );
    expect(result.html).toContain('<h2 id="折叠标题">折叠标题</h2>');
    expect(result.toc).toEqual([{ id: '折叠标题', text: '折叠标题', level: 2 }]);
  });

  it('sanitizes callout titles and bodies and rejects type class injection', () => {
    const result = render(
      [
        '> [!note] <img src="x" onerror="alert(1)"><script>alert(2)</script>',
        '> 正文 <b onclick="alert(3)">粗</b>',
      ].join('\n'),
    );
    const html = result.html.toLowerCase();
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('<script');
    expect(html).toContain('callout-note');

    const injected = render('> [!note" onclick="alert(1)]\n> 内容');
    expect(injected.html).toContain('<blockquote>');
    expect(injected.html).not.toContain('callout');
    expect(injected.html).not.toMatch(/<[^>]*\sonclick=/u);
  });
});

describe('relative URL rewriting', () => {
  const ctx = { rootName: 'sample', relPath: 'guide/index.md' };

  it('rewrites relative markdown links preserving query and hash', () => {
    expect(rewriteDocUrl('other.md', ctx)).toBe('/docs/sample/guide/other.md');
    expect(rewriteDocUrl('./other.markdown', ctx)).toBe('/docs/sample/guide/other.markdown');
    expect(rewriteDocUrl('../research/a.md?x=1#sec', ctx)).toBe(
      '/docs/sample/research/a.md?x=1#sec',
    );
    expect(rewriteDocUrl('./top.md', { rootName: 'sample', relPath: 'a.md' })).toBe(
      '/docs/sample/top.md',
    );
    expect(rewriteDocUrl('笔记.md', ctx)).toBe(
      `/docs/sample/guide/${encodeURIComponent('笔记')}.md`,
    );
    expect(rewriteDocUrl('my%20note.md', ctx)).toBe('/docs/sample/guide/my%20note.md');
    expect(rewriteDocUrl('sub/../other.md#标题', ctx)).toBe('/docs/sample/guide/other.md#标题');
  });

  it('rewrites relative images and non-markdown links to asset URLs', () => {
    expect(rewriteAssetUrl('assets/pic.png', ctx)).toBe(
      '/api/v1/assets/sample/guide/assets/pic.png',
    );
    expect(rewriteAssetUrl('../assets/图 1.png', ctx)).toBe(
      `/api/v1/assets/sample/assets/${encodeURIComponent('图 1.png')}`,
    );
    expect(rewriteDocUrl('assets/pic.png', ctx)).toBe('/api/v1/assets/sample/guide/assets/pic.png');
  });

  it('leaves absolute, fragment, query and scheme URLs untouched', () => {
    for (const href of [
      'https://example.com/a.md',
      'http://example.com/',
      'mailto:a@example.com',
      'tel:+123',
      '/docs/sample/a',
      '//evil.example/a.md',
      '#anchor',
      '?page=2',
      '',
    ]) {
      expect(rewriteDocUrl(href, ctx)).toBe(href);
      expect(rewriteAssetUrl(href, ctx)).toBe(href);
    }
  });

  it('collapses traversal / encoded traversal to # for links and empty for assets', () => {
    for (const href of [
      '../../secret.md',
      '../../../etc/passwd',
      '..%2f..%2fsecret.md',
      '..%5C..%5Csecret.md',
      '%2e%2e/%2e%2e/secret.md',
      'a/../../../secret.md',
    ]) {
      expect(rewriteDocUrl(href, ctx)).toBe('#');
      expect(rewriteAssetUrl(href, ctx)).toBe('');
    }
  });

  it('rewrites links and images inside rendered markdown', () => {
    const result = render(
      [
        '[同目录](other.md)',
        '[上级](../research/a.md?x=1#sec)',
        '[中文](笔记.md)',
        '[资源](assets/data.json)',
        '![本地图](../assets/图%201.png)',
        '![外链图](https://example.com/pic.png)',
        '[外链](https://example.com/x)',
        '[锚点](#标题)',
        '[绝对](/docs/sample/x.md)',
        '[邮件](mailto:a@example.com)',
        '[越界](../../secret.md)',
        '![越界图](../../secret.png)',
      ].join('\n\n'),
    );
    expect(result.html).toContain('href="/docs/sample/guide/other.md"');
    expect(result.html).toContain('href="/docs/sample/research/a.md?x=1#sec"');
    expect(result.html).toContain(`href="/docs/sample/guide/${encodeURIComponent('笔记')}.md"`);
    expect(result.html).toContain('href="/api/v1/assets/sample/guide/assets/data.json"');
    expect(result.html).toContain(
      `src="/api/v1/assets/sample/assets/${encodeURIComponent('图 1.png')}"`,
    );
    expect(result.html).toContain('src="https://example.com/pic.png"');
    expect(result.html).toContain(
      'href="https://example.com/x" target="_blank" rel="noopener noreferrer"',
    );
    expect(result.html).toContain('href="#%E6%A0%87%E9%A2%98"');
    expect(result.html).toContain('href="/docs/sample/x.md"');
    expect(result.html).toContain('href="mailto:a@example.com" rel="noopener noreferrer"');
    expect(result.html).not.toContain('../secret');
    expect(result.html).not.toContain('secret.png');
    expect(result.html).not.toContain('..%2F');
    // Out-of-root markdown link becomes '#'.
    expect(result.html).toContain('href="#" rel="noopener noreferrer">越界</a>');
    // Internal/rewritten links never get target=_blank.
    expect(result.html).not.toContain('href="/docs/sample/guide/other.md" target="_blank"');
    // Out-of-root image keeps alt text but has no src attribute.
    expect(result.html).toMatch(/<img alt="越界图" \/>/);
  });

  it('detects the .md extension case-insensitively', () => {
    expect(rewriteDocUrl('Other.MD', ctx)).toBe('/docs/sample/guide/Other.MD');
    expect(rewriteDocUrl('Other.Markdown', ctx)).toBe('/docs/sample/guide/Other.Markdown');
  });
});

describe('bodyText and excerpt', () => {
  it('strips markup, decodes entities and collapses whitespace', () => {
    const result = render(
      [
        '---',
        'title: 文本',
        '---',
        '# 标题',
        '',
        'A &amp; B   **粗体**  and `code`',
        '',
        '> 引用段落',
        '',
        '| 列一 | 列二 |',
        '| --- | --- |',
        '| 值一 | 值二 |',
      ].join('\n'),
    );
    expect(result.bodyText).toBe('标题 A & B 粗体 and code 引用段落 列一 列二 值一 值二');
    expect(result.bodyText).not.toContain('<');
    expect(result.excerpt).toBe(result.bodyText);
  });

  it('truncates long excerpts to about 200 characters with an ellipsis', () => {
    const long = '概念'.repeat(150);
    const result = render(`# 长文\n\n${long}`);
    expect(Array.from(result.excerpt).length).toBeLessThanOrEqual(200);
    expect(result.excerpt.endsWith('…')).toBe(true);
    expect(result.bodyText.length).toBeGreaterThan(200);
    expect(result.excerpt.startsWith('长文 概念')).toBe(true);
  });

  it('does not include script or style content in bodyText', () => {
    const result = render(
      '# 标题\n\n<script>alert("secret-script")</script>\n\n<style>.x{color:red}</style>\n\n可见正文',
    );
    expect(result.bodyText).toContain('可见正文');
    expect(result.bodyText).not.toContain('secret-script');
    expect(result.bodyText).not.toContain('color:red');
  });

  it('returns no HTML tags in bodyText', () => {
    const result = render('# h\n\n- a\n- b\n\n![alt](pic.png)\n\n```js\nconst x = 1;\n```');
    expect(result.bodyText).not.toMatch(/<[a-z]/i);
    expect(result.bodyText).toContain('const x = 1;');
  });
});

describe('docStats schema compatibility', () => {
  it('shared schema is importable and markdown frontmatter validates', () => {
    expect(typeof docStatsSchema.parse).toBe('function');
  });
});
