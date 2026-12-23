export const APP_NAME = 'sciwork' as const;
export const APP_VERSION = '0.10.0' as const;
export const API_PREFIX = '/api/v1' as const;
export const CONFIG_VERSION = 1 as const;
export const CONFIG_FILE_NAME = 'config.yaml' as const;

export const DEFAULT_PORTS = {
  control: 3001,
  gateway: 80,
} as const;

/** Default URL prefix where the gateway exposes the Web workbench. */
export const DEFAULT_WORKBENCH_PATH = '/sciwork' as const;

export const DEFAULT_IGNORED_DIRS = [
  '.git',
  '.obsidian',
  '.trash',
  'node_modules',
  'dist',
  'coverage',
] as const;

export const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'] as const;

export const LIMITS = {
  docIdMax: 1024,
  docTitleMax: 200,
  tagsPerDocMax: 40,
  tagLengthMax: 60,
  taxonomyNameMax: 60,
  repoTagsMax: 500,
  repoCategoriesMax: 100,
  queryMax: 200,
  pageSizeDefault: 20,
  pageSizeMax: 100,
  searchFallbackRowsMax: 5000,
  requestIdMax: 128,
  logTailDefault: 100,
  logTailMax: 2000,
} as const;

export const FTS_TOKENIZER = 'trigram' as const;
export const FTS_MIN_MATCH_LENGTH = 3 as const;
export const FTS_FALLBACK = 'like' as const;

export const PROXY_HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
] as const;

export const PROXY_RESERVED_REQUEST_HEADERS = [
  ...PROXY_HOP_BY_HOP_HEADERS,
  'host',
  'content-length',
  'expect',
] as const;

export const ALLOWED_ASSET_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.bmp',
  '.ico',
  '.svg',
  '.pdf',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.txt',
  '.csv',
  '.json',
] as const;

export const ASSET_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
