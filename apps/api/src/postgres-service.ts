import type { PostgresExecutionStore } from './postgres-execution.js';
import type { PostgresWorker } from './postgres-worker.js';

/** One in-flight job per service process; multiple processes coordinate in PG.
 * Graceful stop finishes its current job before closing database connections.
 */
export function startPostgresService(store: PostgresExecutionStore, worker: PostgresWorker,
  onError: (error: unknown) => void, idleMs = 500) {
  let stopping = false;
  let healthy = false;
  let wake: (() => void) | undefined;
  const finished = (async () => {
    while (!stopping) {
      let worked = false;
      try {
        await store.recoverExpired();
        healthy = true;
        if (stopping) break;
        worked = Boolean(await worker.runOne());
      } catch (error) { healthy = false; onError(error); }
      if (!stopping && !worked) await new Promise<void>(resolve => {
        const timer = setTimeout(() => { wake = undefined; resolve(); }, idleMs);
        wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
      });
    }
  })();
  return { isReady: () => healthy && !stopping, stop: async () => { stopping = true; wake?.(); await finished; } };
}
