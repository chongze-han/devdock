import { useEffect, type RefObject } from 'react';
import { fetchAuthorizedAsset } from '../lib/api';
import { ApiError, getErrorMessage } from '../lib/errors';

const ASSET_SRC_PREFIX = '/api/v1/assets/';

/**
 * When an API token is configured, `<img src="/api/v1/assets/...">` tags inside
 * server-sanitised document HTML cannot authenticate on their own (browsers do
 * not attach custom headers to image requests). This effect fetches those
 * same-origin assets with `x-api-token`, replaces `src` with an object URL and
 * revokes object URLs on cleanup / document change. External images and
 * non-asset paths are untouched; without a token the original src is kept.
 */
export function useAuthorizedImages(
  containerRef: RefObject<HTMLDivElement | null>,
  contentHtml: string | null,
  apiToken: string,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !contentHtml || !apiToken) {
      return;
    }
    const controller = new AbortController();
    const createdUrls: string[] = [];
    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img[src]')).filter(
      (image) => (image.getAttribute('src') ?? '').startsWith(ASSET_SRC_PREFIX),
    );

    for (const image of images) {
      const originalSrc = image.getAttribute('src') ?? '';
      if (!originalSrc) {
        continue;
      }
      image.dataset.originalSrc = originalSrc;
      image.dataset.originalAlt = image.alt;
      image.classList.add('doc-image--loading');
      image.setAttribute('aria-busy', 'true');
      fetchAuthorizedAsset(originalSrc, apiToken, controller.signal)
        .then((blob) => {
          if (controller.signal.aborted) {
            return;
          }
          const objectUrl = URL.createObjectURL(blob);
          createdUrls.push(objectUrl);
          image.classList.remove('doc-image--loading');
          image.removeAttribute('aria-busy');
          image.src = objectUrl;
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          image.classList.remove('doc-image--loading');
          image.classList.add('doc-image--failed');
          image.removeAttribute('aria-busy');
          image.alt = `图片加载失败：${image.dataset.originalAlt || '无描述'}`;
          image.title = getErrorMessage(error);
          if (error instanceof ApiError && error.status === 401) {
            image.dataset.authError = '401';
          }
        });
    }

    return () => {
      controller.abort();
      for (const image of images) {
        const originalSrc = image.dataset.originalSrc;
        if (originalSrc) {
          image.src = originalSrc;
          image.alt = image.dataset.originalAlt ?? image.alt;
        }
        image.classList.remove('doc-image--loading', 'doc-image--failed');
        image.removeAttribute('aria-busy');
        delete image.dataset.originalSrc;
        delete image.dataset.originalAlt;
        delete image.dataset.authError;
        image.removeAttribute('title');
      }
      for (const objectUrl of createdUrls) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [containerRef, contentHtml, apiToken]);
}
