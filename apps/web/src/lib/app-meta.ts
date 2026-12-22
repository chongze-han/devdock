/**
 * Client-side app metadata. Kept in sync with APP_NAME / APP_VERSION in
 * `@devdock/shared` (asserted by `tests/shared-parity.test.ts`); importing the
 * shared barrel at runtime would pull zod into the SPA bundle.
 */
export const APP_NAME = 'devdock';
export const APP_VERSION = '0.3.0';
