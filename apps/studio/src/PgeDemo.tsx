import { useEffect, useState } from "react";
import { api } from "./api";

type Status = { notte: boolean; smol: boolean; traceroot: boolean };
type Run = { id: string; state: string; trace_id?: string; result?: { facts?: Record<string, string>; nextAction?: string; error?: string } };
export function PgeDemo() {
  const [status, setStatus] = useState<Status>();
  const [scenario, setScenario] = useState("unpaid");
  const [run, setRun] = useState<Run>();
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>([]);
  const [accountId, setAccountId] = useState("");
  useEffect(() => {
    void api<{ runs: Run[] }>("GET", "/v1/personal/pge/runs").then(data => setRun(data.runs[0])).catch(() => undefined);
    void api<Status>("GET", "/v1/personal/pge/integrations").then(setStatus).catch(() => setError("Could not read partner status."));
    void api<typeof accounts>("GET", "/studio/accounts").then(rows => { setAccounts(rows); setAccountId(rows[0]?.id ?? ""); }).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!run || run.state !== "running") return;
    const timer = setInterval(() => { void api<Run>("GET", `/v1/personal/pge/runs/${run.id}`).then(setRun).catch(() => setError("Could not refresh run; retry from its saved run ID.")); }, 2000);
    return () => clearInterval(timer);
  }, [run?.id, run?.state]);
  async function start() {
    setStarting(true); setError("");
    try { setRun(await api<Run>("POST", "/v1/personal/pge/runs", { accountId, scenario, confirmed: true })); }
    catch { setError("Could not start. Check partner configuration and account access; only one run can execute at a time."); }
    finally { setStarting(false); }
  }
  return <section className="panel">
    <div className="row"><h2>PG&amp;E · verified bill review</h2><span className="badge">Synthetic · read only</span></div>
    <p>Notte browser → smol isolated worker → independent verification, traced with Traceroot. This fixture contains no real account and cannot make payments.</p>
    <p>{status ? `Notte: ${status.notte ? "configured" : "missing key"} · smol: ${status.smol ? "configured" : "missing key"} · Traceroot: ${status.traceroot ? "configured" : "missing key"}` : "Checking integrations…"}</p>
    <div className="row">
      <label>Save run under account <select value={accountId} onChange={e => setAccountId(e.target.value)}>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
      <label>Demo scenario <select value={scenario} onChange={e => setScenario(e.target.value)}><option value="unpaid">Unpaid bill</option><option value="autopay">Autopay enabled</option><option value="scheduled">Payment already scheduled</option><option value="incomplete">Missing payment status · should fail verification</option></select></label>
      <button disabled={starting || run?.state === "running" || !accountId || !status?.notte || !status.smol || !status.traceroot} onClick={() => void start()}>Run synthetic bill review</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {run && <div aria-live="polite"><p>Run {run.id} · {run.state.replaceAll("_", " ")}</p>{run.result?.facts && <dl>{Object.entries(run.result.facts).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}<p>{run.result?.nextAction ?? run.result?.error}</p>{run.trace_id && <p className="muted">Trace ID: {run.trace_id}</p>}</div>}
  </section>;
}
