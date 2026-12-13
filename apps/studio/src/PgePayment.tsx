import { useEffect, useState } from "react";
import { api } from "./api";
type Attempt = {id: string; state: string; version: number; trace_id?: string};
type Payment = {id: string; state: string; amount_cents: number; limit_cents: number; funding: string; expires_at?: string; receipt?: {id: string; amount_cents: number; posted_at: string}; attempts: Attempt[]; improvements: {state: string; old_label: string; new_label: string; evaluation?: {cases: number; before: {rate: number}; after: {rate: number}; checks: Record<string, boolean>}}[]};
const money = (cents: number) => new Intl.NumberFormat("en-US", {style: "currency", currency: "USD"}).format(cents / 100);
export function PgePayment() {
  const [reviews, setReviews] = useState<{id: string; account_id: string}[]>([]);
  const [reviewId, setReviewId] = useState("");
  const [limit, setLimit] = useState("200.00");
  const [payment, setPayment] = useState<Payment>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refreshReviews() {
    const data = await api<{runs: {id: string; account_id: string; scenario: string; state: string}[]}>("GET", "/v1/personal/pge/runs");
    const eligible = data.runs.filter(run => run.scenario === "unpaid" && run.state === "completed");
    setReviews(eligible); setReviewId(value => value || eligible[0]?.id || "");
  }
  async function refreshPayment(id: string) { setPayment(await api<Payment>("GET", `/v1/personal/pge/payments/${id}`)); }
  useEffect(() => {
    void refreshReviews().catch(() => undefined);
    const loadLinked = () => { const linkedId = location.hash.match(/^#\/payments\/([a-f0-9-]{36})$/)?.[1];
    if (linkedId) void refreshPayment(linkedId).catch(() => setError("Approval link is unavailable for this account."));
    else void api<{payments: Payment[]}>("GET", "/v1/personal/pge/payments").then(data => setPayment(data.payments[0])).catch(() => undefined); };
    loadLinked(); window.addEventListener("hashchange", loadLinked);
    return () => window.removeEventListener("hashchange", loadLinked);
  }, []);
  const latest = payment?.attempts.at(-1);
  useEffect(() => {
    if (!payment || (payment.state !== "executing" && latest?.state !== "running")) return;
    const timer = setInterval(() => { void refreshPayment(payment.id).catch(() => setError("Could not refresh the saved payment.")); }, 2000);
    return () => clearInterval(timer);
  }, [payment?.id, payment?.state, latest?.state]);
  async function action(fn: () => Promise<void>) { setBusy(true); setError(""); try { await fn(); } catch (error) { setError(error instanceof Error ? error.message : "Action refused"); } finally { setBusy(false); } }
  const inFlight = busy || payment?.state === "executing" || latest?.state === "running";
  return <section className="panel" id="pge-payment">
    <div className="row"><h2>PG&amp;E · approve and pay</h2><span className="badge">Simulation · no real money</span></div>
    <p>Review an exact payment proposal, approve its limit, and let Pixie submit and verify the simulated receipt.</p>
    {!payment && <div className="row">
      <label>Verified unpaid bill <select value={reviewId} onChange={event => setReviewId(event.target.value)}><option value="">Choose a bill review</option>{reviews.map(review => <option key={review.id} value={review.id}>{review.account_id} · {review.id.slice(0, 8)}</option>)}</select></label>
      <button disabled={busy} onClick={() => void action(refreshReviews)}>Refresh bill reviews</button>
      <label>Maximum payment (USD) <input type="number" min="0.01" max="200" step="0.01" value={limit} onChange={event => setLimit(event.target.value)} /></label>
      <button disabled={busy || !reviewId} onClick={() => void action(async () => { setPayment(await api<Payment>("POST", "/v1/personal/pge/payments", {reviewRunId: reviewId, limitCents: Math.round(Number(limit) * 100)})); })}>Prepare payment proposal</button>
    </div>}
    {payment && <div aria-live="polite">
      <dl><div><dt>Payee</dt><dd>PG&amp;E simulator</dd></div><div><dt>Exact amount</dt><dd>{money(payment.amount_cents)}</dd></div><div><dt>Funding account</dt><dd>{payment.funding}</dd></div><div><dt>Your maximum</dt><dd>{money(payment.limit_cents)}</dd></div><div><dt>Status</dt><dd>{payment.state.replaceAll("_", " ")}</dd></div></dl>
      <p className="muted">Hard limit: $200 per payment and $1,000 over 24 hours. Approval expires after ten minutes and covers this bill only.</p>
      {payment.expires_at && <p>Approval expires {new Date(payment.expires_at).toLocaleTimeString()}.</p>}
      {["awaiting_approval", "needs_review"].includes(payment.state) && <button disabled={inFlight || payment.limit_cents < payment.amount_cents} onClick={() => void action(async () => { setPayment(await api<Payment>("POST", `/v1/personal/pge/payments/${payment.id}/approve`, {amountCents: payment.amount_cents, limitCents: payment.limit_cents, funding: payment.funding, confirmed: true})); })}>Approve simulated {money(payment.amount_cents)} payment · cap {money(payment.limit_cents)}</button>}
      {payment.state === "approved" && <div className="row"><button disabled={inFlight} onClick={() => void action(async () => { await api("POST", `/v1/personal/pge/payments/${payment.id}/execute`, {confirmed: true}); await refreshPayment(payment.id); })}>Run approved payment</button><button disabled={inFlight} onClick={() => void action(async () => { setPayment(await api<Payment>("POST", `/v1/personal/pge/payments/${payment.id}/cancel`, {})); })}>Revoke approval</button></div>}
      {latest?.state === "needs_review" && latest.version === 1 && !payment.receipt && payment.state === "approved" && !payment.improvements.length && <div className="panel"><h3>Skill v1 stopped safely</h3><p>The portal changed its payment button. Pixie can inspect the failed run, propose a button-label correction, and test it under the same approval and cap.</p><button disabled={inFlight} onClick={() => void action(async () => { await api("POST", "/v1/personal/pge/improve", {failedRunId: latest.id, confirmed: true}); await refreshPayment(payment.id); })}>Analyze failure, improve, and rerun</button></div>}
      {payment.attempts.length > 0 && <ul>{payment.attempts.map(attempt => <li key={attempt.id}>Skill v{attempt.version} · {attempt.state.replaceAll("_", " ")} · <code>{attempt.id.slice(0, 8)}</code></li>)}</ul>}
      {payment.receipt && <div className="panel"><h3>{latest?.state === "completed" ? "Verified simulated receipt" : "Simulation posted · review verification"}</h3><p>{money(payment.receipt.amount_cents)} · {payment.receipt.id}</p><p>{latest?.state === "completed" ? "The browser receipt and persisted ledger match the approved payment." : "Do not submit again. Inspect the saved receipt and run evidence."}</p><p>No real money moved.</p></div>}
      {payment.improvements.map((improvement, index) => <div className="panel" key={index}><h3>Measured improvement · {improvement.state}</h3><p>Button label: “{improvement.old_label}” → “{improvement.new_label}”</p>{improvement.evaluation && <><p>Same approved bill: {Math.round(improvement.evaluation.before.rate * 100)}% → {Math.round(improvement.evaluation.after.rate * 100)}% completion · {improvement.evaluation.cases} controlled case.</p><ul>{Object.entries(improvement.evaluation.checks).map(([name, passed]) => <li key={name}>{name.replace(/([A-Z])/g, " $1").toLowerCase()} · {passed ? "passed" : "failed"}</li>)}</ul><p className="muted">A verified fix for one UI regression. Amount, approval, funding, and spending limits stayed fixed.</p></>}</div>)}
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
