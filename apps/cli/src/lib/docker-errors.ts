import { DockerError, isAppError } from '@devdock/core/errors';
import { CliError } from './errors.js';

function detailsHint(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null) {
    return undefined;
  }
  const hint = (details as { hint?: unknown }).hint;
  return typeof hint === 'string' && hint.trim().length > 0 ? hint : undefined;
}

/**
 * Wrap Docker/core failures in an actionable Chinese CliError. DockerError
 * messages already contain actionable text; the hint is preserved (never any
 * password or token — core is responsible for not putting secrets there).
 */
export function toDockerCliError(error: unknown, action: string, extraHint?: string): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (isAppError(error)) {
    const specific =
      (error instanceof DockerError ? error.hint : undefined) ?? detailsHint(error.details);
    const hintParts: string[] = [];
    if (specific !== undefined && specific.trim().length > 0) {
      hintParts.push(specific.trim());
    } else {
      hintParts.push('运行 `devdock status` 查看环境与容器状态，或 `devdock doctor` 自检。');
    }
    if (extraHint !== undefined && extraHint.trim().length > 0) {
      hintParts.push(extraHint.trim());
    }
    return new CliError(`${action}失败：${error.message}`, {
      hint: hintParts.join('\n'),
      cause: error,
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new CliError(`${action}失败：${message}`, {
    hint:
      extraHint ?? '运行 `devdock status` 查看环境与容器状态，或设置 DEVDOCK_DEBUG=1 查看详情。',
    cause: error,
  });
}
