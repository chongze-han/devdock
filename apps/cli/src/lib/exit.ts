/**
 * Exit after stdout/stderr have been flushed. Some commands can leave an
 * undici socket behind (e.g. the short reachability probe timing out against a
 * dropped loopback connection); without an explicit exit Node may keep the
 * process alive for ~30s after all output is already written. The fallback
 * timer guarantees termination even if a stream callback never fires.
 */
export function exitWhenFlushed(code: number, fallbackMs = 500): void {
  let finished = false;
  const finish = (): void => {
    if (finished) {
      return;
    }
    finished = true;
    process.exit(code);
  };
  const timer = setTimeout(finish, fallbackMs);
  timer.unref?.();
  let pending = 2;
  const done = (): void => {
    pending -= 1;
    if (pending <= 0) {
      clearTimeout(timer);
      finish();
    }
  };
  try {
    process.stdout.write('', done);
  } catch {
    done();
  }
  try {
    process.stderr.write('', done);
  } catch {
    done();
  }
}
