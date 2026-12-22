import { describe, expect, it } from 'vitest';
import { extractTitleFromMarkdown, renderMarkdown } from '@server/core/markdown/index.js';

function render(content: string): ReturnType<typeof renderMarkdown> {
  return renderMarkdown({
    content,
    docId: 'sample/notes/math.md',
    rootName: 'sample',
    relPath: 'notes/math.md',
  });
}

describe('renderMarkdown: inline and block math', () => {
  it('renders `$...$` as inline KaTeX with MathML and TeX in plain text', () => {
    const result = render('质能方程 $E = mc^2$ 结束。');

    expect(result.html).toContain('<span class="katex">');
    expect(result.html).toContain('class="katex-mathml"');
    expect(result.html).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML">');
    expect(result.html).toContain('<annotation encoding="application/x-tex">E = mc^2</annotation>');
    expect(result.html).toContain('class="katex-html"');
    expect(result.html).not.toContain('math-block');
    expect(result.html).not.toMatch(/sciworkmath[0-9a-f]+n\d+z/u);
    expect(result.bodyText).toContain('质能方程 E = mc^2 结束。');
    expect(result.excerpt).toContain('E = mc^2');
  });

  it('renders multiline `$$...$$` as a display math block', () => {
    const result = render(
      ['前文', '', '$$', '\\int_0^1 x^2 dx = \\frac{1}{3}', '$$', '', '后文'].join('\n'),
    );

    expect(result.html).toContain('<span class="math-block">');
    expect(result.html).toContain('class="katex-display"');
    expect(result.html).toContain(
      '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">',
    );
    expect(result.html).toContain('<annotation encoding="application/x-tex">');
    expect(result.html).toContain('<p>前文</p>');
    expect(result.html).toContain('<p>后文</p>');
    expect(result.html).not.toContain('<p class="katex-block">');
    expect(result.bodyText).toContain('\\int_0^1 x^2 dx = \\frac{1}{3}');
  });

  it('accepts single-line and spaced display delimiters', () => {
    for (const source of ['$$a^2 + b^2 = c^2$$', '$$ x + y $$']) {
      const result = render(source);
      expect(result.html).toMatch(/^<span class="math-block"><span class="katex-display">/u);
      expect(result.html).toContain('display="block"');
      expect(result.html).not.toContain('$$');
    }
  });

  it('supports aligned environments and inline display environments', () => {
    const aligned = render(
      ['$$', '\\begin{aligned}', 'a &= b \\\\', 'c &= d', '\\end{aligned}', '$$'].join('\n'),
    );
    expect(aligned.html).toContain('class="math-block"');
    expect(aligned.html).toContain('<mtable');
    expect(aligned.bodyText).toContain('\\begin{aligned}');

    const inlineEnv = render('行内 $\\begin{aligned}a &= b\\\\c &= d\\end{aligned}$ 结束');
    expect(inlineEnv.html).toContain('class="katex-display"');
    expect(inlineEnv.html).not.toContain('math-block');
  });

  it('renders multiple formulas and leaves placeholders out of HTML/text', () => {
    const result = render('先 $a$，再 $b^2$，最后 $\\frac{1}{2}$。');
    expect(result.html.match(/class="katex"/gu)?.length).toBe(3);
    expect(result.html).not.toMatch(/sciworkmath/u);
    expect(result.bodyText).toContain('先 a，再 b^2，最后 \\frac{1}{2}。');
  });

  it('renders math in headings and includes TeX in the title/TOC slug text', () => {
    const result = render('# 公式 $E = mc^2$ 与 $\\alpha$');
    expect(result.title).toBe('公式 E = mc^2 与 \\alpha');
    expect(result.toc[0]).toMatchObject({ level: 1, text: '公式 E = mc^2 与 \\alpha' });
    expect(result.toc[0]?.id).toContain('公式-e-mc-2-与');
    expect(result.html).toContain('<h1 id="');
    expect(result.html).toContain('class="katex"');
    expect(extractTitleFromMarkdown('# 公式 $\\alpha + \\beta$')).toBe('公式 \\alpha + \\beta');
  });
});

describe('renderMarkdown: math delimiters that should stay literal', () => {
  it('does not treat currency amounts as inline math', () => {
    const result = render('价格 $5 和 $10，总计 $15。');
    expect(result.html).not.toContain('katex');
    expect(result.html).toContain('价格 $5 和 $10，总计 $15。');
  });

  it('keeps `$...$` inside code spans and code fences untouched', () => {
    const inline = render('`$x^2$` 与 $y^2$');
    expect(inline.html).toContain('<code>$x^2$</code>');
    expect(inline.html.match(/class="katex"/gu)?.length).toBe(1);

    const fenced = render('```tex\n$$x^2$$\n$y^2$\n```');
    expect(fenced.html).not.toContain('katex');
    expect(fenced.bodyText).toContain('$$x^2$$');
    expect(fenced.bodyText).toContain('$y^2$');
  });

  it('honours backslash-escaped dollar signs and leaves unclosed delimiters as text', () => {
    const escaped = render('\\$x\\$ 与 $y$');
    expect(escaped.html).toContain('$x$');
    expect(escaped.html.match(/class="katex"/gu)?.length).toBe(1);

    for (const source of ['价格 $5', '一个 $x 没有闭合', '$$\nx^2\n', '$$x^2 没有闭合']) {
      const result = render(source);
      expect(result.html).not.toContain('class="katex"');
      expect(result.html).toContain('$');
    }
  });
});

describe('renderMarkdown: math safety', () => {
  it('escapes HTML in TeX text and never emits script/img/event handlers from formulas', () => {
    const result = render(
      '$\\text{<script>alert(1)</script>}$ 与 $\\text{<img src=x onerror=alert(2)>}$',
    );
    expect(result.html).toContain('class="katex"');
    expect(result.html).not.toContain('<script');
    expect(result.html).not.toContain('<img');
    expect(result.html).not.toMatch(/<[^>]*\sonerror\s*=/iu);
    expect(result.html).toContain('&lt;script&gt;');
    expect(result.html).toContain('&lt;img');
  });

  it('keeps KaTeX trust disabled: href/htmlStyle/htmlId commands do not create links or user styles', () => {
    const result = render(
      '$\\href{javascript:alert(1)}{click}$ 与 $\\htmlStyle{position:fixed;color:red}{x}$ 与 $\\htmlId{evil}{y}$',
    );
    expect(result.html).toContain('class="katex"');
    expect(result.html).not.toMatch(/<a\b/iu);
    expect(result.html).not.toMatch(/href\s*=\s*["']?\s*javascript/iu);
    expect(result.html).not.toMatch(/style="[^"]*position\s*:\s*fixed/iu);
    expect(result.html).not.toContain('id="evil"');
  });

  it('still strips raw HTML math/script while rendering trusted KaTeX math in the same document', () => {
    const result = render(
      [
        '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
        '<script>alert(2)</script>',
        '',
        '合法公式 $\\frac{a}{b}$',
      ].join('\n'),
    );
    expect(result.html).toContain('class="katex"');
    // The raw `<math>` payload is still a non-text tag and disappears; only the
    // post-sanitizer trusted KaTeX output may contain MathML.
    expect(result.html).not.toContain('onerror');
    expect(result.html).not.toContain('<script');
    expect(result.html).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML">');
    expect(result.html).not.toContain('alert(1)');
  });

  it('renders unsupported TeX as an error without throwing or failing the document', () => {
    const result = render('前 $\\notacommand{x}$ 后');
    expect(result.html).toContain('class="katex"');
    expect(result.html).toContain('katex-mathml');
    expect(result.bodyText).toContain('\\notacommand');
    expect(result.html).not.toContain('<script');
  });
});
