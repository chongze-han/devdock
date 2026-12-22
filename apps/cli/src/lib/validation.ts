import type { ZodError } from 'zod';

export interface IssueLike {
  path?: ReadonlyArray<PropertyKey>;
  message?: string;
  code?: string;
}

/** Format zod issues (or zod-like issues) into one concise Chinese line. */
export function formatIssues(issues: ReadonlyArray<IssueLike>): string {
  const parts: string[] = [];
  for (const issue of issues) {
    const path = (issue.path ?? [])
      .map((segment) =>
        typeof segment === 'symbol' ? (segment.description ?? '') : String(segment),
      )
      .filter((segment) => segment.length > 0)
      .join('.');
    const message = issue.message ?? '取值无效';
    parts.push(path.length > 0 ? `${path}: ${message}` : message);
  }
  return parts.length > 0 ? parts.join('；') : '校验失败';
}

export function formatZodError(error: ZodError): string {
  return formatIssues(error.issues);
}
