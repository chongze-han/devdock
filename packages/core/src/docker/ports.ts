import { createServer } from 'node:net';
import { DockerError } from '../errors/index.js';

export interface PortConflictResolution {
  /** The originally configured port. */
  port: number;
  /** A free alternative when the original port is unavailable. */
  suggestion?: number;
  available: boolean;
}

const MAX_PORT_SCAN = 1000;

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Check whether a TCP port can be bound on `host` (default 127.0.0.1). Returns
 * false for invalid ports, addresses in use, or permission errors; never throws.
 */
export async function checkPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  if (!isValidPort(port)) {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    let settled = false;
    const finish = (available: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (server.listening) {
        server.close(() => resolve(available));
      } else {
        resolve(available);
      }
    };
    server.once('error', () => finish(false));
    server.once('listening', () => finish(true));
    try {
      server.listen({ port, host, exclusive: true });
    } catch {
      finish(false);
    }
  });
}

async function scanForFreePort(
  startPort: number,
  host: string,
  reserved: ReadonlySet<number>,
): Promise<number | undefined> {
  if (!isValidPort(startPort)) {
    return undefined;
  }
  const limit = Math.min(65535, startPort + MAX_PORT_SCAN - 1);
  for (let candidate = startPort; candidate <= limit; candidate += 1) {
    if (reserved.has(candidate)) {
      continue;
    }
    if (await checkPortAvailable(candidate, host)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Find the first free TCP port at or after `startPort` (host defaults to
 * 127.0.0.1). Scans up to 1000 ports and throws `DockerError(NO_FREE_PORT)`.
 */
export async function findFreePort(startPort: number, host = '127.0.0.1'): Promise<number> {
  const start = Number.isFinite(startPort)
    ? Math.min(65535, Math.max(1, Math.trunc(startPort)))
    : 1;
  const found = await scanForFreePort(start, host, new Set<number>());
  if (found === undefined) {
    throw new DockerError(`从端口 ${start} 起未找到可用端口`, {
      code: 'NO_FREE_PORT',
      hint: `请手动指定一个空闲端口（已检查 ${host} 上 ${start}–${Math.min(65535, start + MAX_PORT_SCAN - 1)} 范围）。`,
      details: { startPort: start, host },
    });
  }
  return found;
}

/**
 * Check a group of named ports and suggest conflict-free alternatives.
 *
 * Each entry keeps its original `port`; `available` reports whether it could
 * be bound on `host`. For unavailable ports `suggestion` is the first free
 * port after the original that is not one of the other requested ports and not
 * already suggested for an earlier conflict in this call.
 */
export async function resolvePortConflicts(
  ports: Record<string, number>,
  host = '127.0.0.1',
): Promise<Record<string, PortConflictResolution>> {
  const entries = Object.entries(ports);
  const reserved = new Set<number>();
  for (const [, port] of entries) {
    if (isValidPort(port)) {
      reserved.add(port);
    }
  }
  const result: Record<string, PortConflictResolution> = {};
  for (const [name, port] of entries) {
    const available = isValidPort(port) ? await checkPortAvailable(port, host) : false;
    if (available) {
      result[name] = { port, available: true };
      continue;
    }
    let suggestion: number | undefined;
    if (isValidPort(port)) {
      const start = Math.min(65535, port + 1);
      suggestion = await scanForFreePort(start, host, reserved);
      if (suggestion !== undefined) {
        reserved.add(suggestion);
      }
    }
    result[name] =
      suggestion === undefined
        ? { port, available: false }
        : { port, available: false, suggestion };
  }
  return result;
}
