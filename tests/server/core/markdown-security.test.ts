import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '@server/core/markdown/index.js';

function render(content: string): ReturnType<typeof renderMarkdown> {
  return renderMarkdown({
    content,
    docId: 'sample/guide/security.md',
    rootName: 'sample',
    relPath: 'guide/security.md',
  });
}

describe('markdown XSS sanitization', () => {
  it('removes script, style, iframe, svg, math, form and other dangerous elements', () => {
    const payloads = [
      '<script>alert("script-1")</script>',
      '<SCRIPT SRC="https://evil.example/x.js"></SCRIPT>',
      '<style>body { background: url("javascript:alert(1)") }</style>',
      '<iframe src="https://evil.example/" srcdoc="<script>alert(1)</script>"></iframe>',
      '<object data="javascript:alert(1)"><param name="x" value="y"></object>',
      '<embed src="https://evil.example/x.swf">',
      '<svg onload="alert(1)"><script>alert(2)</script><circle r="10"></circle></svg>',
      '<math><mtext><img src=x onerror="alert(1)"></mtext></math>',
      '<form action="https://evil.example/"><input type="text" name="q"><button>go</button></form>',
      '<link rel="stylesheet" href="https://evil.example/x.css">',
      '<meta http-equiv="refresh" content="0;url=https://evil.example/">',
      '<base href="https://evil.example/">',
      '<template><script>alert("template")</script></template>',
      '<noscript><img src="x" onerror="alert(1)"></noscript>',
      '<div onclick="alert(1)">div text</div>',
      '<marquee onstart="alert(1)">marquee</marquee>',
      '<font color="red" onmouseover="alert(1)">font</font>',
      '<!-- <script>alert("comment")</script> -->',
    ];
    const html = render(payloads.join('\n\n')).html.toLowerCase();
    for (const forbidden of [
      '<script',
      '<style',
      '<iframe',
      '<object',
      '<embed',
      '<svg',
      '<math',
      '<form',
      '<link',
      '<meta',
      '<base',
      '<template',
      '<noscript',
      'onclick=',
      'onerror=',
      'onload=',
      'onmouseover=',
      'onstart=',
      'javascript:',
      'vbscript:',
      'data:',
      'alert(',
      'evil.example',
      '<marquee',
      '<font',
      '<div',
      '<!--',
    ]) {
      expect(html, `forbidden fragment: ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('removes event handlers and style attributes from allowed elements', () => {
    const html = render(
      [
        '<p onclick="alert(1)" onmouseover="alert(2)" style="color:red;background:url(javascript:alert(3))">paragraph</p>',
        '<img src="https://example.com/pic.png" alt="pic" onerror="alert(4)" style="width:999px">',
        '<a href="https://example.com" title="ok" onclick="alert(5)" style="color:red">link</a>',
        '<h2 id="safe" onmouseover="alert(6)" style="position:fixed">heading</h2>',
        '<details open ontoggle="alert(7)" style="display:none"><summary onclick="alert(8)">summary</summary>body</details>',
        '<table onmouseover="alert(9)"><tr><td colspan="2" onclick="alert(10)">cell</td></tr></table>',
      ].join('\n\n'),
    ).html.toLowerCase();
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onmouseover');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('ontoggle');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<p>paragraph</p>');
    expect(html).toContain('id="safe"');
    expect(html).toContain('colspan="2"');
  });

  it('strips dangerous URL protocols from links and images', () => {
    const html = render(
      [
        '<a href="javascript:alert(1)">js1</a>',
        '<a href="JaVaScRiPt:alert(2)">js2</a>',
        '<a href="&#106;avascript:alert(3)">js3</a>',
        '<a href="java&#x0A;script:alert(4)">js4</a>',
        '<a href="javascript&#58;alert(5)">js5</a>',
        '<a href="vbscript:msgbox(1)">vb</a>',
        '<a href="data:text/html,<script>alert(6)</script>">data</a>',
        '<a href="//evil.example/path">protocol-relative</a>',
        '<a href="file:///etc/passwd">file</a>',
        '<img src="javascript:alert(7)" alt="img1">',
        '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+" alt="img2">',
        '<img src="//evil.example/x.png" alt="img3">',
        '<img src="file:///etc/passwd" alt="img4">',
      ].join('\n\n'),
    ).html;
    const lower = html.toLowerCase();
    for (const forbidden of [
      'javascript:',
      'vbscript:',
      'data:',
      'file:',
      'evil.example',
      'onerror',
      'onload',
    ]) {
      expect(lower, `forbidden fragment: ${forbidden}`).not.toContain(forbidden);
    }
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain('src="javascript');
    expect(html).toContain('js1');
    expect(html).toContain('img1');
    expect(html).not.toContain('<script');
  });

  it('filters dangerous markdown-it generated URLs too', () => {
    const html = render(
      [
        '[md-js](javascript:alert(1))',
        '[md-data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
        '![md-img](javascript:alert(2))',
        '![md-data-img](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+)',
        '[md-protocol-relative](//evil.example/x)',
        '[md-external](https://example.com/ok)',
        '![md-external-img](https://example.com/ok.png)',
      ].join('\n\n'),
    ).html;
    const lower = html.toLowerCase();
    // markdown-it refuses unsafe link destinations, so they may remain as
    // inert literal text; what matters is that no href/src carries them.
    expect(lower).not.toMatch(/(?:href|src)="[^"]*javascript:/);
    expect(lower).not.toMatch(/(?:href|src)="[^"]*data:/);
    expect(lower).not.toMatch(/(?:href|src)="[^"]*evil\.example/);
    expect(html).toContain(
      'href="https://example.com/ok" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).toContain('src="https://example.com/ok.png"');
  });

  it('forces target and rel on every anchor', () => {
    const html = render(
      [
        '<a href="https://example.com" target="_self" rel="opener">external</a>',
        '<a href="http://example.com/x" target="_top">external-http</a>',
        '<a href="/docs/sample/a" target="_blank" rel="opener noreferrer">internal-abs</a>',
        '<a href="other.md" target="_blank" rel="opener">internal-md</a>',
        '<a href="#frag" target="_blank">fragment</a>',
      ].join('\n\n'),
    ).html;
    const anchors = html.match(/<a\b[^>]*>/g) ?? [];
    expect(anchors.length).toBe(5);
    for (const anchor of anchors) {
      expect(anchor).toContain('rel="noopener noreferrer"');
      expect(anchor).not.toContain('rel="opener"');
    }
    expect(anchors[0]).toContain('target="_blank"');
    expect(anchors[1]).toContain('target="_blank"');
    expect(anchors[2]).not.toContain('target=');
    expect(anchors[3]).not.toContain('target=');
    expect(anchors[4]).not.toContain('target=');
    expect(html).toContain('href="/docs/sample/guide/other.md"');
  });

  it('only allows checkbox inputs and keeps task list attributes', () => {
    const html = render(
      [
        '<input type="text" value="x" name="q">',
        '<input type="password" name="p">',
        '<input type="hidden" name="h">',
        '<input type="submit" value="go">',
        '<input type="checkbox" checked disabled onchange="alert(1)" class="task-list-item-checkbox evil">',
        '<input type="checkbox" onfocus="alert(2)">',
        '',
        '- [ ] task one',
        '- [x] task two',
      ].join('\n'),
    ).html;
    const inputs = html.match(/<input\b[^>]*>/g) ?? [];
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    for (const input of inputs) {
      expect(input).toContain('type="checkbox"');
      expect(input).not.toContain('onchange');
      expect(input).not.toContain('onfocus');
    }
    expect(html).not.toContain('type="text"');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('type="hidden"');
    expect(html).not.toContain('type="submit"');
    expect(html).toContain('class="task-list-item-checkbox"');
    expect(html).toContain('class="contains-task-list"');
    expect(html).toContain('class="task-list-item"');
  });

  it('restricts id attributes to headings', () => {
    const html = render(
      [
        '<h2 id="custom-heading">heading</h2>',
        '<p id="para-id">p</p>',
        '<span id="span-id">span</span>',
        '<a id="anchor-id" href="https://example.com">a</a>',
        '<img id="img-id" src="https://example.com/x.png" alt="x">',
        '<div id="div-id">div</div>',
      ].join('\n\n'),
    ).html;
    expect(html).toContain('id="custom-heading"');
    expect(html).not.toContain('id="para-id"');
    expect(html).not.toContain('id="span-id"');
    expect(html).not.toContain('id="anchor-id"');
    expect(html).not.toContain('id="img-id"');
    expect(html).not.toContain('id="div-id"');
  });

  it('escapes script-like payloads inside code spans, fences and unknown languages', () => {
    const result = render(
      [
        'Use `<script>alert(1)</script>` inline.',
        '',
        '```html',
        '<script>alert(2)</script><img src=x onerror=alert(3)>',
        '```',
        '',
        '```weird"><img src=x onerror=alert(4)>',
        '<script>alert(5)</script>',
        '```',
      ].join('\n'),
    );
    expect(result.html).not.toContain('<script');
    expect(result.html).not.toContain('onerror=');
    // highlight.js wraps tokens in spans, so only the escaped brackets are contiguous.
    expect(result.html).toContain('&lt;');
    expect(result.html).toContain('alert');
    expect(result.html).not.toMatch(/<script\b/i);
    expect(result.bodyText).toContain('<script>alert(2)</script>');
    expect(result.bodyText).not.toContain('onerror=alert(4)>');
  });

  it('only allows safe class names on spans and code', () => {
    const html = render(
      [
        '<span class="hljs-keyword evil">kw</span>',
        '<span class="evil">plain</span>',
        '<code class="language-js evil">code</code>',
        '<pre class="hljs evil" data-language="js">x</pre>',
        '<p class="evil">p</p>',
      ].join('\n\n'),
    ).html;
    expect(html).not.toContain('evil');
    expect(html).toContain('class="hljs-keyword"');
    expect(html).toContain('class="language-js"');
    expect(html).toContain('data-language="js"');
  });

  it('drops raw HTML <mark> and other tags outside the allowlist', () => {
    const html = render(
      '<mark>raw</mark> <b>bold</b> <i>italic</i> <u>under</u> <section>sec</section>',
    ).html;
    expect(html).not.toContain('<mark');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
    expect(html).not.toContain('<u>');
    expect(html).not.toContain('<section');
    expect(html).toContain('raw');
    expect(html).toContain('bold');
    expect(html).toContain('sec');
  });

  it('produces markup containing only allowlisted tags', () => {
    const html = render(
      [
        '# h1',
        '## h2',
        '### h3',
        '#### h4',
        '##### h5',
        '###### h6',
        '',
        '> quote **strong** *em* ~~del~~ `code`',
        '',
        '- [ ] task',
        '- item',
        '1. ordered',
        '',
        '| a | b |',
        '| --- | --- |',
        '| 1 | 2 |',
        '',
        '---',
        '',
        'line1  ',
        'line2',
        '',
        '<details open><summary>s</summary>d</details>',
        '<figure><figcaption>c</figcaption></figure>',
        '<p><kbd>k</kbd><sub>1</sub><sup>2</sup></p>',
        '```js\nconst a = 1;\n```',
        '[link](https://example.com) ![img](https://example.com/a.png)',
      ].join('\n'),
    ).html;
    const allowed = new Set([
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
    ]);
    const tags = [...html.matchAll(/<\/?([a-zA-Z0-9]+)\b[^>]*>/g)].map((match) =>
      (match[1] ?? '').toLowerCase(),
    );
    expect(tags.length).toBeGreaterThan(20);
    for (const tag of tags) {
      expect(allowed.has(tag), `unexpected tag: ${tag}`).toBe(true);
    }
    const attributes = [...html.matchAll(/\s([a-zA-Z0-9:-]+)=/g)].map((match) =>
      (match[1] ?? '').toLowerCase(),
    );
    const allowedAttributes = new Set([
      'id',
      'href',
      'title',
      'target',
      'rel',
      'src',
      'alt',
      'loading',
      'class',
      'data-language',
      'align',
      'colspan',
      'rowspan',
      'type',
      'checked',
      'disabled',
      'open',
    ]);
    for (const attribute of attributes) {
      expect(allowedAttributes.has(attribute), `unexpected attribute: ${attribute}`).toBe(true);
      expect(attribute.startsWith('on')).toBe(false);
    }
  });
});
