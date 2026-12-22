import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { injectIndexBase } from './workbench.js';

export interface WebHost {
  distDir: string;
  indexFile: string;
  available: boolean;
}

export function resolveWebHost(webDistDir: string): WebHost {
  const distDir = resolve(webDistDir);
  const indexFile = resolve(distDir, 'index.html');
  return { distDir, indexFile, available: existsSync(indexFile) };
}

/**
 * Locate the built Web bundle without relying on one fixed cwd.
 *
 * Production entry `dist/server/index.js` → `dist/public/` (`../public`).
 * Development source `src/server/index.ts` → repo `dist/public/`
 * (`../../dist/public`; `../public` is checked first for the bundled layout).
 * A cwd-relative `dist/public` candidate covers direct invocation from the root.
 */
export function defaultWebDistDir(): string {
  const candidates: string[] = [];
  const entry = process.argv[1];
  if (entry) {
    const entryDir = dirname(resolve(entry));
    candidates.push(resolve(entryDir, '../public'));
    candidates.push(resolve(entryDir, '../../dist/public'));
  }
  candidates.push(resolve(process.cwd(), 'dist/public'));
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0] ?? resolve(process.cwd(), 'dist/public');
}

/**
 * Render `index.html` with a `<base href>` injected as the first child of
 * `<head>`. The Web build uses a relative base (`base: './'`), so the same
 * bundle works at `/` (direct control port) and `${workbenchPath}/` (gateway).
 */
export function renderWebIndex(web: WebHost, baseHref: string): string {
  return injectIndexBase(readFileSync(web.indexFile, 'utf8'), baseHref);
}

/**
 * Register static hosting for the built Web SPA. `index` is disabled and
 * `allowedPath` excludes `/` + `/index.html`, so index documents are always
 * served by our own handler (SPA fallback / root) where the `<base>` tag can be
 * injected per request. Assets, theme-boot.js etc. stay on fast static routes.
 * When `index.html` is missing nothing is registered; the not-found handler
 * then answers with a JSON hint.
 */
export async function registerWebHost(app: FastifyInstance, webDistDir: string): Promise<WebHost> {
  const web = resolveWebHost(webDistDir);
  if (!web.available) {
    return web;
  }
  await app.register(fastifyStatic, {
    root: web.distDir,
    prefix: '/',
    wildcard: true,
    index: false,
    dotfiles: 'deny',
    serveDotFiles: false,
    cacheControl: false,
    allowedPath: (pathName: string) => pathName !== '/' && pathName !== '/index.html',
  });
  return web;
}
