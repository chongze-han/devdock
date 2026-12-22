/**
 * Client-side app metadata. Kept in sync with APP_NAME / APP_VERSION in
 * `@shared/index.js` (asserted by `tests/shared-parity.test.ts`); importing the
 * shared barrel at runtime would pull zod into the SPA bundle.
 */
export const APP_NAME = 'sciwork';
export const APP_VERSION = '0.10.0';
