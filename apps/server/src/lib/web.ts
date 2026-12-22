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
 * Locate `apps/web/dist` without relying on one fixed cwd. Both the tsx entry
 * (`apps/server/src/server.ts`) and the bundled entry (`apps/server/dist/server.js`)
 * are two levels below `apps/server`, so `../../web/dist` resolves to the same
 * place; cwd-relative candidates cover direct invocation from the repo root.
 */
export function defaultWebDistDir(): string {
  const candidates: string[] = [];
  const entry = process.argv[1];
  if (entry) {
    const entryDir = dirname(resolve(entry));
    candidates.push(resolve(entryDir, '../../web/dist'));
  }
  candidates.push(resolve(process.cwd(), 'apps/web/dist'));
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0] ?? resolve(process.cwd(), 'apps/web/dist');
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
