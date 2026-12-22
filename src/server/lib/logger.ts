import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import pino, { type Logger } from 'pino';

export interface ServerLoggerOptions {
  level?: string;
  /** When set, pino JSON lines are appended to this file instead of stdout. */
  logFile?: string;
}

export function createLogger(options: ServerLoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  const pinoOptions: pino.LoggerOptions = {
    level,
    base: { service: 'sciwork-server' },
    serializers: { err: pino.stdSerializers.err },
  };

  if (options.logFile) {
    const target = resolve(options.logFile);
    mkdirSync(dirname(target), { recursive: true });
    const destination = pino.destination({
      dest: target,
      sync: true,
      mkdir: true,
      append: true,
    });
    return pino(pinoOptions, destination);
  }

  return pino(pinoOptions);
}
