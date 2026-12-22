import { useEffect, type RefObject } from 'react';
import { fetchAuthorizedAsset } from '../lib/api';
import { getBasePath } from '../lib/base-path';
import { ApiError, getErrorMessage } from '../lib/errors';

/**
 * Protected image sources may arrive either base-prefixed (`/devdock/api/v1/
 * assets/...` via the gateway) or root-form (`/api/v1/assets/...` on a direct
 * connection / older payloads). Both refer to the same control-API asset.
 */
function isProtectedAssetSrc(src: string, base: string): boolean {
  if (!src) {
    return false;
  }
  const prefixes = ['/api/v1/assets/'];
  if (base) {
    prefixes.push(`${base}/api/v1/assets/`);
  }
  if (prefixes.some((prefix) => src.startsWith(prefix))) {
    return true;
  }
  try {
    if (typeof document === 'undefined') {
      return false;
    }
    const resolved = new URL(src, document.baseURI);
    const documentUrl = new URL(document.baseURI);
    if (resolved.origin !== documentUrl.origin) {
      return false;
    }
    return prefixes.some((prefix) => resolved.pathname.startsWith(prefix));
  } catch {
    return false;
  }
}

/**
 * When an API token is configured, protected `<img src=".../api/v1/assets/...">`
 * tags inside server-sanitised document HTML cannot authenticate on their own
 * (browsers do not attach custom headers to image requests). This effect
 * fetches those same-origin assets with `x-api-token` (resolving the runtime
 * base when the HTML contains root-form paths), replaces `src` with an object
 * URL and revokes object URLs on cleanup / document change. External images
 * and non-asset paths are untouched; without a token the original src is kept.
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
    const base = getBasePath();
    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img[src]')).filter(
      (image) => isProtectedAssetSrc(image.getAttribute('src') ?? '', base),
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
