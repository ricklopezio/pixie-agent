import { canonicalJson, inputJsonSchema, sha256Hex, validateInput } from '@gateway/definition';
import type { CreateRunParams, CreateRunResult, EngineSelection } from './runs.js';
import type { RunRow } from './db.js';
import { PostgresExecutionStore, type ExecutionJob } from './postgres-execution.js';

/** Published execution bridge. The gateway must validate tenant/account ownership
 * and resolve an immutable published definition before calling create().
 */
export class PostgresRuns {
  constructor(private readonly store: PostgresExecutionStore,
    private readonly selectEngine: (params: CreateRunParams) => EngineSelection) {}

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
}

const iso = (value: Date | string | null) => value instanceof Date ? value.toISOString() : value;
export function postgresRunRow(job: ExecutionJob): RunRow {
  return { id: job.id, tenant_id: job.tenant_id, automation_id: job.automation_id, revision: job.revision,
    account_id: job.account_id, caller_id: job.caller_id, kind: 'endpoint', state: job.state,
    operation_version_id: job.operation_version_id, adapter_revision_id: job.adapter_revision_id, connection_id: null,
    input: JSON.stringify(job.input), idempotency_key: job.idempotency_key,
    request_hash: job.request_hash, result: job.result === null ? null : JSON.stringify(job.result),
    failure: job.failure === null ? null : JSON.stringify(job.failure), metrics: null,
    created_at: iso(job.created_at)!, started_at: iso(job.started_at), finished_at: iso(job.finished_at) };
}
