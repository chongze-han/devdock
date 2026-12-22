import { useEffect, useState } from 'react';

export const TOC_ID_SEPARATOR = '\u0000';

/**
 * Scroll-spy for the document table of contents. `idsKey` is a
 * `TOC_ID_SEPARATOR`-joined string of heading ids (stable across renders).
 * Environments without IntersectionObserver (e.g. jsdom) simply return null.
 */
export function useActiveHeading(idsKey: string): string | null {
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    if (!idsKey || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const ids = idsKey.split(TOC_ID_SEPARATOR).filter(Boolean);
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((element): element is HTMLElement => element !== null);
    if (elements.length === 0) {
      return;
    }
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visible.add(entry.target.id);
          } else {
            visible.delete(entry.target.id);
          }
        }
        const next = elements.find((element) => visible.has(element.id));
        if (next) {
          setActiveId(next.id);
        }
      },
      { rootMargin: '-96px 0px -62% 0px', threshold: 0 },
    );
    for (const element of elements) {
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
    };
  }, [idsKey]);

  return activeId;
}
