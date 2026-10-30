import { canonicalJson, inputJsonSchema, sha256Hex, validateInput } from '@gateway/definition';
import type { CreateRunParams, CreateRunResult, EngineSelection } from './runs.js';
import type { RunRow } from './db.js';
import { PostgresExecutionStore, type ExecutionJob } from './postgres-execution.js';
import { runView } from './views.js';

/** Published execution bridge. The gateway must validate tenant/account ownership
 * and resolve an immutable published definition before calling create().
 */
export class PostgresRuns {
  constructor(private readonly store: PostgresExecutionStore,
    private readonly selectEngine: (params: CreateRunParams) => EngineSelection,
    private readonly canResume: (run: RunRow) => Promise<boolean> = async () => false) {}

  async create(params: CreateRunParams): Promise<CreateRunResult> {
    const errors = validateInput(inputJsonSchema(params.definition), params.input);
    if (errors.length) return { ok: false, status: 400, error: 'invalid input', details: errors };
    if (params.kind !== 'endpoint') return { ok: false, status: 400, error: 'Postgres bridge currently accepts published endpoint runs only' };
    const input = params.input as ExecutionJob['input'];
    const requestHash = await sha256Hex(canonicalJson({ revision: params.revision, accountId: params.accountId, input }));
    const selection = params.engine || params.adapterSource ? {
      ...(params.engine === 'scripted' ? this.selectEngine(params) : {}),
      engine: params.engine ?? 'script', ...(params.adapterSource ? { adapterSource: params.adapterSource } : {})
    } satisfies EngineSelection : this.selectEngine(params);
    try {
      await this.store.ensureAccount(params.tenantId, params.accountId);
      const admitted = await this.store.submit({ tenant_id: params.tenantId, account_id: params.accountId,
        caller_id: params.callerId, automation_id: params.automationId, revision: params.revision,
        ...(params.idempotencyKey ? { idempotency_key: params.idempotencyKey } : {}), request_hash: requestHash,
        operation_version_id: params.operationVersionId, adapter_revision_id: params.adapterRevisionId,
        effect: params.definition.effect, input, definition: params.definition, selection });
      return { ok: true, run: postgresRunRow(admitted.job), reused: admitted.reused };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return { ok: false, status: 409, error: 'idempotency key was already used with a different request body' };
      throw error;
    }
  }

  async get(runId: string, tenantId: string): Promise<RunRow | undefined> {
    const job = await this.store.get(tenantId, runId);
    return job ? postgresRunRow(job) : undefined;
  }

  async list(tenantId: string, automationId?: string): Promise<RunRow[]> {
    return (await this.store.list(tenantId, automationId)).map(postgresRunRow);
  }

  async resume(runId: string, tenantId: string) {
    const run = await this.get(runId, tenantId);
    if (!run) return { ok: false, status: 404, error: 'run not found' };
    if (run.state !== 'awaiting_auth') return { ok: false, status: 409, error: 'only a run awaiting authentication can resume' };
    if (!await this.canResume(run)) return { ok: false, status: 409, error: 'complete the account login handoff first' };
    if (!await this.store.resumeRead(tenantId, runId)) return { ok: false, status: 409, error: 'write replay, held accounts, and duplicate resumes are refused' };
    return { ok: true, status: 202, run: await this.get(runId, tenantId) };
  }

  async cancel(runId: string, tenantId: string) {
    const run = await this.get(runId, tenantId);
    if (!run) return { ok: false, state: null };
    const ok = await this.store.cancel(tenantId, runId);
    return { ok, state: (await this.get(runId, tenantId))!.state };
  }

  recovery(runId: string, tenantId: string) { return this.store.recovery(tenantId, runId); }

  async reconcile(runId: string, tenantId: string, review: Parameters<PostgresExecutionStore['reconcile']>[2]) {
    if (!await this.get(runId, tenantId)) return { status: 404, error: 'run not found' };
    const current = await this.recovery(runId, tenantId);
    if (!current?.eligible || !current.held || current.reviewedAt) return { status: 409, error: 'run is not awaiting recovery review' };
    if ((current.effect === 'read') !== (review.outcome === 'read_interrupted')) return { status: 400, error: 'outcome must match the operation effect' };
    const ok = await this.store.reconcile(tenantId, runId, review);
    return ok ? { status: 200, recovery: await this.recovery(runId, tenantId) }
      : { status: 409, error: 'account has active work or this review was already recorded' };
  }

  async evidence(runId: string, tenantId: string) {
    const run = await this.get(runId, tenantId);
    if (!run) return undefined;
    const timeline = await this.store.events(tenantId, runId);
    const result = run.result ? JSON.parse(run.result) as Record<string, unknown> : null;
    return {
      run: runView(run), timeline,
      checkpoints: timeline.filter(x => x.event.type === 'checkpoint').map(x => x.event),
      modelDecisions: timeline.filter(x => x.event.type === 'model_call').map(x => x.event),
      actions: timeline.filter(x => x.event.type === 'action').map(x => x.event),
      policyRejections: timeline.filter(x => x.event.type === 'policy_rejected').map(x => x.event),
      verification: timeline.find(x => x.event.type === 'verification')?.event ?? null,
      data: run.state === 'completed' ? result?.data ?? null : null,
      rawExtraction: null, finalUrl: result?.finalUrl ?? null, screenshots: [],
      evidenceStorage: 'postgres-events', screenshotsAvailable: false
    };
  }
}

const iso = (value: Date | string | null) => value instanceof Date ? value.toISOString() : value;
export function postgresRunRow(job: ExecutionJob): RunRow {
  return { id: job.id, tenant_id: job.tenant_id, automation_id: job.automation_id, revision: job.revision,
    account_id: job.account_id, caller_id: job.caller_id, kind: 'endpoint', state: job.state,
    operation_version_id: job.operation_version_id, adapter_revision_id: job.adapter_revision_id, connection_id: typeof job.failure?.connectionId === 'string' ? job.failure.connectionId : null,
    input: JSON.stringify(job.input), idempotency_key: job.idempotency_key,
    request_hash: job.request_hash, result: job.result === null ? null : JSON.stringify(job.result),
    failure: job.failure === null ? null : JSON.stringify(job.failure), metrics: null,
    created_at: iso(job.created_at)!, started_at: iso(job.started_at), finished_at: iso(job.finished_at) };
}
