import { homedir } from 'node:os';

/** Home directory from env (HOME / USERPROFILE) with os.homedir() fallback. */
export function homeDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.HOME ?? env.USERPROFILE;
  return typeof fromEnv === 'string' && fromEnv.trim().length > 0 ? fromEnv : homedir();
}
