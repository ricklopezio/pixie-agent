import { join } from 'node:path';
import { verifyExtraction } from '@gateway/definition';
import type { ExecutionJob, PostgresExecutionStore } from './postgres-execution.js';
import type { WorkerCommand, WorkerEvent, WorkerHandle, WorkerRunner } from './worker.js';

export interface ExecutionSession {
  connectionId?: string;
  cdpUrl?: string;
  secrets: Record<string, string>;
  /** Must fence/release the browser controller before another job can run. */
  release(): Promise<void>;
}

export class ExecutionAuthenticationRequired extends Error {
  constructor(readonly connectionId?: string) { super('account authentication required'); }
}

export interface PostgresWorkerOptions {
  store: PostgresExecutionStore;
  workerId: string;
  runner: WorkerRunner;
  scriptRunner?: WorkerRunner;
  evidenceRoot: string;
  leaseSeconds?: number;
  /** Resolves a trusted account, never credentials from an agent's request. */
  prepare(job: ExecutionJob, signal: AbortSignal): Promise<ExecutionSession>;
}

/** Executes one claimed immutable snapshot. The service loop and authenticated
 * gateway remain separate so a worker never needs public API credentials.
 */
export class PostgresWorker {
  constructor(private readonly options: PostgresWorkerOptions) {}

  async runOne(): Promise<{ jobId: string; persisted: boolean } | undefined> {
    const { store } = this.options;
    const seconds = this.options.leaseSeconds ?? 60;
    const job = await store.claim(this.options.workerId, seconds);
    if (!job) return;
    const token = job.lease_token!;
    const abort = new AbortController();
    let handle: WorkerHandle | undefined;
    let session: ExecutionSession | undefined;
    let lost = false;
    let cancelRequested = false;
    const requestCancel = () => { cancelRequested = true; abort.abort(); handle?.cancel(); };
    let heartbeat: Promise<void> | undefined;
    let eventWrites = Promise.resolve();
    const loseLease = () => { lost = true; abort.abort(); handle?.cancel(); };
    const pulse = setInterval(() => {
      if (heartbeat || lost) return;
      heartbeat = store.heartbeat(job.id, token, seconds).then(async (ok) => {
        if (!ok) loseLease();
        else if (await store.cancellationRequested(job.id, token)) requestCancel();
      }).catch(loseLease).finally(() => { heartbeat = undefined; });
    }, Math.max(100, Math.floor(seconds * 1000 / 3)));
    const deadline = setTimeout(() => { abort.abort(); handle?.cancel(); }, job.definition.limits.deadlineMs + 15_000);
    let state: 'completed' | 'needs_review' | 'awaiting_auth' | 'failed' | 'cancelled' = 'failed';
    let result: Record<string, unknown> | null = null;
    let failure: Record<string, unknown> | null = null;
    let extraction: Extract<WorkerEvent, { type: 'extraction' }> | undefined;
    let released = true;
    try {
      session = await this.options.prepare(job, abort.signal);
      if (abort.signal.aborted) throw new Error('execution aborted');
      if (!await store.heartbeat(job.id, token, seconds)) { loseLease(); return { jobId: job.id, persisted: false }; }
      if (await store.cancellationRequested(job.id, token)) { requestCancel(); throw new Error('cancelled before worker start'); }
      const command: WorkerCommand = {
        type: 'run', runId: job.id, accountId: job.account_id,
        ...job.selection, definition: job.definition,
        input: job.input as WorkerCommand['input'], secrets: session.secrets,
        evidenceDir: join(this.options.evidenceRoot, job.id),
        deadlineMs: job.definition.limits.deadlineMs, cancelOnStdinClose: true
      };
      const runner = job.selection.engine === 'script' ? this.options.scriptRunner : this.options.runner;
      if (!runner) throw new Error('requested runner unavailable');
      handle = runner.start(command, (event) => {
        if (event.type === 'extraction') extraction = event;
        // Persist structured diagnostics, not arbitrary page text, credentials,
        // CDP URLs, or unverified extraction payloads.
        const summary = eventSummary(event);
        if (summary) eventWrites = eventWrites.then(async () => {
          if (!lost && !await store.appendEvent(job.id, token, summary)) loseLease();
        }).catch(loseLease);
      }, session.cdpUrl);
      const finished = await handle.finished;
      await eventWrites;
      if (lost) return { jobId: job.id, persisted: false };
      if (await store.cancellationRequested(job.id, token)) requestCancel();
      if (abort.signal.aborted) throw new Error('execution deadline exceeded or cancelled');
      if (finished.outcome === 'extracted' && extraction) {
        if (!await store.beginVerification(job.id, token)) { loseLease(); return { jobId: job.id, persisted: false }; }
        const observed = extraction as Extract<WorkerEvent, { type: 'extraction' }>;
        const verification = verifyExtraction(job.definition, command.input, observed.outputs, observed.observedAt, observed.mutations ?? []);
        if (!await store.appendEvent(job.id, token, { type: 'verification', accepted: verification.accepted, checks: verification.checks })) {
          loseLease(); return { jobId: job.id, persisted: false };
        }
        if (verification.accepted) {
          state = 'completed';
          result = { data: verification.data, checks: verification.checks, observedAt: observed.observedAt, finalUrl: observed.finalUrl };
        } else {
          state = 'needs_review';
          failure = { reason: 'independent verification rejected result', checks: verification.checks,
            ...(job.effect === 'write' ? { outcome: 'unknown' } : {}) };
        }
      } else if (finished.outcome === 'auth_required' && job.effect === 'read') {
        state = 'awaiting_auth'; failure = { reason: 'account authentication required', connectionId: session.connectionId };
      } else {
        state = job.effect === 'write' || finished.outcome === 'blocked' ? 'needs_review' : 'failed';
        failure = { reason: 'worker did not return a verified extraction', outcome: job.effect === 'write' ? 'unknown' : finished.outcome };
      }
    } catch (error) {
      if (error instanceof ExecutionAuthenticationRequired && !handle) {
        state = 'awaiting_auth'; failure = { reason: error.message, connectionId: error.connectionId };
      } else {
        state = job.effect === 'write' ? 'needs_review' : 'failed';
        failure = { reason: 'execution interrupted', outcome: job.effect === 'write' ? 'unknown' : 'failed' };
      }
    } finally {
      // Keep renewing while cleanup fences the browser. On cleanup failure leave
      // the job leased; expiry recovery will hold the account for reconciliation.
      try { await session?.release(); } catch { released = false; }
      clearInterval(pulse);
      clearTimeout(deadline);
      await heartbeat;
      await eventWrites;
    }
    if (cancelRequested) {
      state = job.effect === 'write' && handle ? 'needs_review' : 'cancelled';
      result = null;
      failure = { reason: 'cancellation requested', ...(state === 'needs_review' ? { outcome: 'unknown' } : {}) };
    }
    if (lost || !released) return { jobId: job.id, persisted: false };
    return { jobId: job.id, persisted: await store.finish(job.id, token, state, result, failure) };
  }
}

function eventSummary(event: WorkerEvent): Record<string, unknown> | undefined {
  switch (event.type) {
    case 'checkpoint': return { type: event.type, id: event.id, status: event.status };
    case 'action': return { type: event.type, checkpointId: event.checkpointId, step: event.step, kind: event.kind };
    case 'model_call': return { type: event.type, checkpointId: event.checkpointId, latencyMs: event.latencyMs, usage: event.usage };
    case 'provider_call': return { type: event.type, provider: event.provider };
    case 'policy_rejected': return { type: event.type, checkpointId: event.checkpointId, code: event.code };
    case 'mutation_check': return { type: event.type, checkpointId: event.checkpointId, kind: event.kind, ok: event.ok, before: event.before, after: event.after };
    case 'finished': return { type: event.type, outcome: event.outcome, elapsedMs: event.elapsedMs, modelCalls: event.modelCalls, actions: event.actions };
    default: return undefined;
  }
}
