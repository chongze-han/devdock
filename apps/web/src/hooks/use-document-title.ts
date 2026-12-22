import { useEffect } from 'react';

export const DEFAULT_DOCUMENT_TITLE = 'devdock · 本地开发坞';

/** Keep the browser tab title in sync with the current view. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · devdock` : DEFAULT_DOCUMENT_TITLE;
  }, [title]);
}
