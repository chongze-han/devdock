import { useEffect, type RefObject } from 'react';
import type { Mermaid } from 'mermaid';

const sourceCache = new WeakMap<HTMLElement, string>();
let renderCounter = 0;

function sourceOf(element: HTMLElement): string {
  const cached = sourceCache.get(element);
  if (cached !== undefined) {
    return cached;
  }
  const source = element.textContent ?? '';
  sourceCache.set(element, source);
  return source;
}

function markFailed(element: HTMLElement, source: string): void {
  element.removeAttribute('data-processed');
  element.setAttribute('data-mermaid-error', 'true');
  element.textContent = source;
}

/**
 * Render `<pre class="mermaid">` code fences produced by the Markdown renderer.
 * Mermaid is loaded on demand (only documents containing diagrams pull in the
 * chunk), runs with strict security, uses the current light/dark theme and
 * falls back to the escaped source when parsing or rendering fails. Cleanup
 * cancels in-flight renders when the document or theme changes.
 */
export function useMermaidDiagrams(
  containerRef: RefObject<HTMLDivElement | null>,
  contentKey: string | null,
  theme: 'light' | 'dark',
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !contentKey) {
      return;
    }
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('pre.mermaid'));
    if (nodes.length === 0) {
      return;
    }
    const entries = nodes.map((node) => ({ node, source: sourceOf(node) }));
    let cancelled = false;

    async function renderDiagrams(): Promise<void> {
      let mermaid: Mermaid;
      try {
        const module = await import('mermaid');
        mermaid = module.default;
      } catch {
        if (!cancelled) {
          for (const { node, source } of entries) {
            markFailed(node, source);
          }
        }
        return;
      }
      if (cancelled) {
        return;
      }
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme === 'dark' ? 'dark' : 'default',
        suppressErrorRendering: true,
      });
      for (const { node, source } of entries) {
        if (cancelled) {
          return;
        }
        try {
          const result = await mermaid.render(`sciwork-mermaid-${renderCounter++}`, source);
          if (cancelled) {
            return;
          }
          node.innerHTML = result.svg;
          node.setAttribute('data-processed', 'true');
          node.removeAttribute('data-mermaid-error');
          result.bindFunctions?.(node);
        } catch {
          if (!cancelled) {
            markFailed(node, source);
          }
        }
      }
    }

    void renderDiagrams();
    return () => {
      cancelled = true;
    };
  }, [containerRef, contentKey, theme]);
}
