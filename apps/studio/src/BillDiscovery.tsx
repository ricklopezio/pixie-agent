import { useEffect, useState } from "react";
import { api, ApiError } from "./api";

type Discovery = { mode: string; notice: string; bills: { accountId: string; merchant: string; lastAmount: number; currency: string; frequency: string; evidence: { date: string; amount: number }[]; suggestion: string }[] };

export function BillDiscovery() {
  const [result, setResult] = useState<Discovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tasks, setTasks] = useState<{ id: string; title: string; status: string; list: string; synthetic: boolean }[]>([]);
  const [notice, setNotice] = useState("");
  async function refreshTasks() { const data = await api<{ tasks: typeof tasks }>("GET", "/v1/personal/tasks"); setTasks(data.tasks); }
  useEffect(() => { void refreshTasks().catch(() => undefined); }, []);
  async function track(accountId: string, merchant: string) {
    setBusy(true); setError(null);
    try { const tracked = await api<{ notice: string }>("POST", "/v1/finance/track", { accountId, merchant, confirmed: true }); setNotice(tracked.notice); await refreshTasks(); }
    catch { setError("Could not track the bill. Retry discovery."); }
    finally { setBusy(false); }
  }
  async function discover() {
    setBusy(true); setError(null);
    try { setResult(await api<Discovery>("GET", "/v1/finance/discovery")); }
    catch (e) { setError(e instanceof ApiError && e.status === 503 ? "Bank discovery is not configured on this installation." : "Could not load bill discovery."); }
    finally { setBusy(false); }
  }
  return <section className="panel">
    <div className="row"><h2>Recurring bill discovery</h2><span className="badge">Demo · synthetic transactions</span></div>
    <p>No bank connection or real payment. Review suggested recurring bills before creating tasks.</p>
    <button onClick={() => void discover()} disabled={busy}>{busy ? "Reviewing transactions…" : "Discover recurring bills"}</button>
    {error && <p className="error" role="alert">{error}</p>}
    {result && <div aria-live="polite"><p>{result.notice}</p>{result.bills.map(bill => <div key={bill.merchant} className="panel">
      <h3>{bill.merchant} · likely {bill.frequency}</h3>
      <p>Last payment: {new Intl.NumberFormat("en-US", { style: "currency", currency: bill.currency }).format(bill.lastAmount)} · {bill.evidence.length} supporting transactions</p>
      <p>{bill.suggestion}</p>
      <button disabled={busy} onClick={() => void track(bill.accountId, bill.merchant)}>Track in Bills</button>
      <details><summary>Transaction evidence</summary><ul>{bill.evidence.map(row => <li key={row.date}>{row.date} — {new Intl.NumberFormat("en-US", { style: "currency", currency: bill.currency }).format(row.amount)}</li>)}</ul></details>
      <p className="muted">Current balance, due date, autopay, and payment status require merchant verification. Tracking does not authorize payment.</p>
    </div>)}</div>}
    {notice && <p role="status">{notice}</p>}
    <h3>Bills · Next actions</h3>
    {tasks.length ? <ul>{tasks.map(task => <li key={task.id}>{task.title} · {task.synthetic ? "Demo" : ""} · {task.status.replaceAll("_", " ")}</li>)}</ul> : <p className="muted">No tracked bills yet.</p>}
  </section>;
}
