/** Await a termination signal (SIGINT/SIGTERM) and clean up listeners afterwards. */
export function waitForTerminationSignal(
  signals: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'],
): Promise<NodeJS.Signals> {
  return new Promise((resolvePromise) => {
    const handlers = new Map<NodeJS.Signals, () => void>();
    const cleanup = (): void => {
      for (const [signal, handler] of handlers) {
        process.off(signal, handler);
      }
      handlers.clear();
    };
    for (const signal of signals) {
      const handler = (): void => {
        cleanup();
        resolvePromise(signal);
      };
      handlers.set(signal, handler);
      process.on(signal, handler);
    }
  });
}
