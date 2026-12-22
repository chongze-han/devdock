import type { ZodError } from 'zod';
import { ValidationError } from '../errors/index.js';

export interface RepoRequestSchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: ZodError };
}

/** Validate an API request with its shared schema, mapping Zod issues to ValidationError. */
export function parseRepoRequest<T>(schema: RepoRequestSchema<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  const issues = result.error.issues.map((issue) => ({
    path: issue.path
      .map((part) => (typeof part === 'symbol' ? part.toString() : String(part)))
      .join('.'),
    message: issue.message,
  }));
  throw new ValidationError(`仓库请求参数无效（${issues.length} 项不符合要求）`, {
    details: { issues },
  });
}
