import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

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
 * Register static hosting for the built Web SPA. When `index.html` is missing
 * nothing is registered; the not-found handler then answers with a JSON hint.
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
    index: ['index.html'],
    dotfiles: 'deny',
    serveDotFiles: false,
    cacheControl: false,
  });
  return web;
}
