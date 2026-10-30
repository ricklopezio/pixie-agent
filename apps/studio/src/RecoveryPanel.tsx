import { useState } from 'react';
import { api, type RunEvidence } from './api';

export function RecoveryPanel({ runId, recovery, onReviewed }: {
  runId: string; recovery: NonNullable<RunEvidence['recovery']>; onReviewed(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!recovery.held && !recovery.reviewedAt) return null;
  return <section className="panel" aria-label="Account recovery">
    <h3>{recovery.held ? 'Account held for recovery' : 'Recovery reviewed'}</h3>
    <p>Stop the former browser controller and inspect the external record before recording a review. The original run remains unchanged and will not be replayed. Queued work can continue once every unresolved run on this account is reviewed.</p>
    {recovery.reviewedAt ? <>
      <p>Reviewed by <code>{recovery.actorId}</code> · {recovery.reviewedAt} · {recovery.outcome}</p>
      <p>Controller evidence: {recovery.fencingEvidence}</p>
      <p>External state evidence: {recovery.stateEvidence}</p>
      {recovery.held && <p>Other runs on this account still require review.</p>}
    </> : !recovery.canReview ? <p>An owner or operator must submit this recovery review.</p> : recovery.eligible ? <form onSubmit={async e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      setBusy(true); setError(null);
      try {
        await api('POST', `/studio/runs/${runId}/reconcile`, {
          outcome: form.get('outcome'), fencingEvidence: form.get('fencingEvidence'),
          stateEvidence: form.get('stateEvidence'), controllerStopped: form.has('controllerStopped'),
          externalStateChecked: form.has('externalStateChecked')
        });
        onReviewed();
      } catch (err) { setError(String(err)); }
      finally { setBusy(false); }
    }}>
      <label>Observed outcome <select name="outcome" required defaultValue="">
        <option value="" disabled>Select observed outcome</option>
        {recovery.effect === 'write' ? <><option value="applied">Change was applied</option><option value="not_applied">Change was not applied</option></>
          : <option value="read_interrupted">Interrupted read</option>}
      </select></label>
      <p><label>Controller fencing evidence <textarea name="fencingEvidence" required maxLength={2000} placeholder="Session termination or controller shutdown evidence reference" /></label></p>
      <p><label>External state evidence <textarea name="stateEvidence" required maxLength={2000} placeholder="Record ID and read-back evidence reference; do not include credentials" /></label></p>
      <p><label><input type="checkbox" name="controllerStopped" required /> I verified the former browser controller is stopped.</label></p>
      <p><label><input type="checkbox" name="externalStateChecked" required /> I inspected the external state and confirmed the selected outcome.</label></p>
      <button disabled={busy}>{busy ? 'Recording review…' : 'Record recovery review'}</button>
      {error && <p role="alert" className="error">{error}</p>}
    </form> : <p>Open the uncertain or expired run to complete its recovery review.</p>}
  </section>;
}
