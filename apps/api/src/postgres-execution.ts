import type { Pool } from 'pg';
import type { AutomationDefinition, JsonValue } from '@gateway/definition';
import type { EngineSelection } from './runs.js';
import type { RunState } from './db.js';

export interface ExecutionJob {
  id: string;
  tenant_id: string;
  account_id: string;
  automation_id: string;
  revision: number;
  caller_id: string;
  idempotency_key: string | null;
  request_hash: string;
  created_at: Date | string;
  finished_at: Date | string | null;
  started_at: Date | string | null;
  operation_version_id: string | null;
  adapter_revision_id: string | null;
  state: RunState;
  effect: 'read' | 'write';
  definition: AutomationDefinition;
  selection: EngineSelection;
  input: Record<string, JsonValue>;
  lease_token: string | null;
  lease_until: Date | string | null;
  result: Record<string, unknown> | null;
  failure: Record<string, unknown> | null;
}

/** Private worker store; callers must first resolve identity and published contracts.
 * This adapter does not expose SQL or provider credentials to agents.
 */
export class PostgresExecutionStore {
  constructor(private readonly pool: Pool) {}

  async ensureAccount(tenantId: string, accountId: string): Promise<void> {
    await this.pool.query('INSERT INTO pixie_execution.accounts (tenant_id,account_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [tenantId, accountId]);
  }

  async submit(request: {
    tenant_id: string; account_id: string; caller_id: string; automation_id: string;
    operation_version_id?: string | null; adapter_revision_id?: string | null;
    revision: number; idempotency_key?: string; request_hash: string;
    effect: 'read' | 'write'; input: Record<string, JsonValue>;
    definition: AutomationDefinition; selection: EngineSelection;
  }): Promise<{ job: ExecutionJob; reused: boolean }> {
    const { rows } = await this.pool.query<{ job: ExecutionJob; reused: boolean }>(
      'SELECT * FROM pixie_execution.submit($1::jsonb)', [JSON.stringify(request)]);
    return rows[0]!;
  }

  async get(tenantId: string, jobId: string): Promise<ExecutionJob | undefined> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) return undefined;
    const { rows } = await this.pool.query<ExecutionJob>(
      'SELECT * FROM pixie_execution.jobs WHERE tenant_id=$1 AND id=$2', [tenantId, jobId]);
    return rows[0];
  }

  async claim(workerId: string, leaseSeconds = 60): Promise<ExecutionJob | undefined> {
    const { rows } = await this.pool.query<ExecutionJob>(
      'SELECT * FROM pixie_execution.claim($1,$2)', [workerId, leaseSeconds]);
    return rows[0];
  }

  async heartbeat(jobId: string, token: string, leaseSeconds = 60): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>(
      'SELECT pixie_execution.heartbeat($1,$2,$3) AS ok', [jobId, token, leaseSeconds]);
    return rows[0]!.ok;
  }

  async beginVerification(jobId: string, token: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>(
      'SELECT pixie_execution.begin_verification($1,$2) AS ok', [jobId, token]);
    return rows[0]!.ok;
  }

  async finish(jobId: string, token: string, state: Exclude<RunState, 'queued' | 'running' | 'verifying'>,
    result: Record<string, unknown> | null = null, failure: Record<string, unknown> | null = null): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>(
      'SELECT pixie_execution.finish($1,$2,$3,$4::jsonb,$5::jsonb) AS ok',
      [jobId, token, state, result === null ? null : JSON.stringify(result), failure === null ? null : JSON.stringify(failure)]);
    return rows[0]!.ok;
  }

  async recovery(tenantId: string, jobId: string) {
    const job = await this.get(tenantId, jobId);
    if (!job) return undefined;
    const { rows } = await this.pool.query<{
      held: boolean; actorId: string | null; outcome: string | null;
      fencingEvidence: string | null; stateEvidence: string | null; reviewedAt: Date | null;
    }>(`SELECT a.recovery_required AS held, r.actor_id AS "actorId", r.outcome,
      r.fencing_evidence AS "fencingEvidence", r.state_evidence AS "stateEvidence", r.reviewed_at AS "reviewedAt"
      FROM pixie_execution.accounts a LEFT JOIN pixie_execution.reconciliations r ON r.job_id=$3
      WHERE a.tenant_id=$1 AND a.account_id=$2`, [tenantId, job.account_id, jobId]);
    return { ...rows[0]!, effect: job.effect,
      eligible: ['failed','needs_review'].includes(job.state) &&
        (job.failure?.outcome === 'unknown' || job.failure?.reason === 'worker lease expired') };
  }

  /** Caller must authenticate an operator and verify fencing/state evidence.
   * This records review, never turns an uncertain mutation into a success. */
  async reconcile(tenantId: string, jobId: string, review: {
    actorId: string; outcome: 'applied' | 'not_applied' | 'read_interrupted';
    fencingEvidence: string; stateEvidence: string;
  }): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>(
      'SELECT pixie_execution.reconcile($1,$2,$3,$4,$5,$6) AS ok',
      [tenantId, jobId, review.actorId, review.outcome, review.fencingEvidence, review.stateEvidence]);
    return rows[0]!.ok;
  }

  async recoverExpired(): Promise<number> {
    const { rows } = await this.pool.query<{ count: number }>('SELECT pixie_execution.recover_expired() AS count');
    return rows[0]!.count;
  }

  async resumeRead(tenantId: string, jobId: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>('SELECT pixie_execution.resume_read($1,$2) AS ok', [tenantId, jobId]);
    return rows[0]!.ok;
  }

  async cancel(tenantId: string, jobId: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>('SELECT pixie_execution.cancel($1,$2) AS ok', [tenantId, jobId]);
    return rows[0]!.ok;
  }

  async cancellationRequested(jobId: string, token: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ cancel_requested: boolean }>(
      'SELECT cancel_requested FROM pixie_execution.jobs WHERE id=$1 AND lease_token=$2', [jobId, token]);
    return rows[0]?.cancel_requested ?? false;
  }

  async appendEvent(jobId: string, token: string, event: Record<string, unknown>): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>(
      'SELECT pixie_execution.append_event($1,$2,$3::jsonb) AS ok', [jobId, token, JSON.stringify(event)]);
    return rows[0]!.ok;
  }

  async events(tenantId: string, jobId: string) {
    const { rows } = await this.pool.query<{ seq: string; at: Date; event: Record<string, unknown> }>(
      `SELECT e.id AS seq,e.at,e.event FROM pixie_execution.events e JOIN pixie_execution.jobs j ON j.id=e.job_id
       WHERE j.tenant_id=$1 AND j.id=$2 ORDER BY e.id`, [tenantId, jobId]);
    return rows.map(row => ({ ...row, seq: Number(row.seq), at: row.at.toISOString() }));
  }

  async list(tenantId: string, automationId?: string): Promise<ExecutionJob[]> {
    const { rows } = await this.pool.query<ExecutionJob>(
      `SELECT * FROM pixie_execution.jobs WHERE tenant_id=$1 AND ($2::text IS NULL OR automation_id=$2)
       ORDER BY created_at DESC,id DESC LIMIT 100`, [tenantId, automationId ?? null]);
    return rows;
  }
}
