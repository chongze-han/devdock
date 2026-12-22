export const APP_NAME = 'devdock' as const;
export const APP_VERSION = '0.1.0' as const;
export const API_PREFIX = '/api/v1' as const;
export const CONFIG_VERSION = 1 as const;
export const CONFIG_FILE_NAME = 'config.yaml' as const;

export const DEFAULT_PORTS = {
  control: 3001,
  gateway: 8080,
  giteaWeb: 3000,
  giteaSsh: 2222,
} as const;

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

export const DOC_CATEGORIES = ['research', 'course', 'literature', 'book', 'other'] as const;

export type DocCategory = (typeof DOC_CATEGORIES)[number];

export const DOC_CATEGORY_LABELS: Record<DocCategory, string> = {
  research: '科研项目',
  course: '课程笔记',
  literature: '文献库',
  book: '图书',
  other: '其他',
};

export const DOC_CATEGORY_ALIASES: Record<string, DocCategory> = {
  research: 'research',
  科研: 'research',
  科研项目: 'research',
  项目: 'research',
  project: 'research',
  course: 'course',
  courses: 'course',
  课程: 'course',
  课程笔记: 'course',
  本科: 'course',
  研究生: 'course',
  lecture: 'course',
  notes: 'course',
  literature: 'literature',
  文献: 'literature',
  文献库: 'literature',
  paper: 'literature',
  papers: 'literature',
  references: 'literature',
  book: 'book',
  books: 'book',
  图书: 'book',
  书籍: 'book',
  reading: 'book',
  other: 'other',
  其他: 'other',
};

export const DOCKER_SERVICES = ['gitea', 'runner'] as const;
export type DockerServiceName = (typeof DOCKER_SERVICES)[number];

export const DEFAULT_DOCKER_IMAGES = {
  gitea: 'gitea/gitea:1.26',
  runner: 'gitea/act_runner:latest',
} as const;

export const DEFAULT_RUNNER_LABELS = [
  'ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest',
] as const;

export const FALLBACK_RUNNER_HOST_LABELS = ['ubuntu-latest:host'] as const;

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
