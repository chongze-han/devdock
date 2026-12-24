import { render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMermaidDiagrams } from '@client/hooks/use-mermaid-diagrams';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock('mermaid', () => ({ default: mermaidMock }));

function Harness({ html, theme = 'light' }: { html: string; theme?: 'light' | 'dark' }) {
  const ref = useRef<HTMLDivElement>(null);
  useMermaidDiagrams(ref, html, theme);
  return <div ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
}

describe('useMermaidDiagrams', () => {
  beforeEach(() => {
    mermaidMock.initialize.mockClear();
    mermaidMock.render.mockReset();
  });

  it('renders pre.mermaid blocks with strict security and the active theme', async () => {
    mermaidMock.render.mockImplementation((_id: string, source: string) =>
      Promise.resolve({ svg: `<svg data-mock="true">${source}</svg>` }),
    );
    const html = '<pre class="mermaid" data-language="mermaid">mindmap\n  root((中心))</pre>';
    const { container } = render(<Harness html={html} theme="dark" />);

    await waitFor(() => {
      expect(container.querySelector('pre.mermaid')?.getAttribute('data-processed')).toBe('true');
    });
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'dark',
        suppressErrorRendering: true,
      }),
    );
    expect(mermaidMock.render).toHaveBeenCalledWith(expect.any(String), 'mindmap\n  root((中心))');
    expect(container.querySelector('pre.mermaid svg')?.getAttribute('data-mock')).toBe('true');
  });

  it('falls back to escaped source when a diagram fails to render', async () => {
    mermaidMock.render.mockRejectedValue(new Error('bad diagram'));
    const html = '<pre class="mermaid" data-language="mindmap">mindmap\n  broken(</pre>';
    const { container } = render(<Harness html={html} />);

    await waitFor(() => {
      expect(container.querySelector('pre.mermaid')?.getAttribute('data-mermaid-error')).toBe(
        'true',
      );
    });
    expect(container.querySelector('pre.mermaid')?.textContent).toBe('mindmap\n  broken(');
  });
});
