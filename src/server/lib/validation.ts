import type { z } from 'zod';
import { ValidationError } from '@server/core/errors/index.js';

export interface ZodIssueSummary {
  path: string;
  message: string;
  code: string;
}

export interface ZodErrorSummary {
  fields: string[];
  issues: ZodIssueSummary[];
}

/** Build a safe, serialisable summary of a Zod error (never includes raw input values). */
export function summarizeZodError(error: z.ZodError): ZodErrorSummary {
  const issues = error.issues.slice(0, 50).map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
    code: String(issue.code),
  }));
  const fields = [...new Set(issues.map((issue) => issue.path).filter((path) => path.length > 0))];
  return { fields, issues };
}

/**
 * Validate untrusted HTTP input with a zod schema and throw the unified
 * ValidationError (400, VALIDATION_ERROR, safe issue summary) on failure.
 */
export function parseInput<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ValidationError('输入校验失败', { details: summarizeZodError(result.error) });
  }
  return result.data;
}
