import { useEffect, useState } from "react";
import { api, apiUrl, getToken } from "./api";
import {LivePartnerBrowser} from "./LivePartnerBrowser";

type Status = { notte: boolean; smol: boolean; traceroot: boolean };
type Run = { id: string; account_id?: string; state: string; scenario?: string; events?: { type: string; name?: string; accepted?: boolean; ref?: string; label?: string }[]; trace_id?: string; result?: { facts?: Record<string, string>; nextAction?: string; error?: string } };
export function PgeDemo({accountId: selectedAccountId, onChanged, onReviewed}: {accountId?: string; onChanged?: () => void; onReviewed?: (run: {id: string; accountId: string; scenario?: string}) => void} = {}) {
  const [history, setHistory] = useState<Run[]>([]);
  const [image, setImage] = useState("");
  const [status, setStatus] = useState<Status>();
  const [scenario, setScenario] = useState("unpaid");
  const [run, setRun] = useState<Run>();
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>([]);
  const [accountId, setAccountId] = useState(selectedAccountId ?? "");
  useEffect(() => { if (selectedAccountId) setAccountId(selectedAccountId); }, [selectedAccountId]);
  useEffect(() => {
    void api<{ runs: Run[] }>("GET", "/v1/personal/pge/runs").then(data => { setHistory(data.runs); setRun(data.runs.find(row => !selectedAccountId || row.account_id === selectedAccountId)); }).catch(() => undefined);
    void api<Status>("GET", "/v1/personal/pge/integrations").then(setStatus).catch(() => setError("Could not read partner status."));
    void api<typeof accounts>("GET", "/studio/accounts").then(rows => { setAccounts(rows); setAccountId(selectedAccountId ?? rows[0]?.id ?? ""); }).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!run || run.state !== "running") return;
    const timer = setInterval(() => { void api<Run>("GET", `/v1/personal/pge/runs/${run.id}`).then(setRun).catch(() => setError("Could not refresh run; retry from its saved run ID.")); }, 2000);
    return () => clearInterval(timer);
  }, [run?.id, run?.state]);
  useEffect(() => { return () => { if (image) URL.revokeObjectURL(image); }; }, [image]);
  useEffect(() => {
    if (!run || run.state === "running") return;
    onChanged?.();
    if (run.state === "completed" && run.account_id) onReviewed?.({id: run.id, accountId: run.account_id, scenario: run.scenario});
    void api<{ runs: Run[] }>("GET", "/v1/personal/pge/runs").then(data => setHistory(data.runs)).catch(() => undefined);
  }, [run?.id, run?.state]);
  async function showEvidence(ref: string) {
    try {
      const response = await fetch(apiUrl(`/v1/personal/pge/runs/${run!.id}/evidence/${encodeURIComponent(ref)}`), { headers: { authorization: `Bearer ${getToken()}` } });
      if (!response.ok) throw new Error();
      setImage(URL.createObjectURL(await response.blob()));
    } catch { setError("Could not load private screenshot evidence."); }
  }
  async function start() {
    setStarting(true); setError(""); setImage("");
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
    {history.length > 0 && <label>Saved reviews <select value={history.some(item => item.id === run?.id) ? run?.id : ""} onChange={event => { setImage(""); setRun(history.find(item => item.id === event.target.value)); }}><option value="" disabled>Select a review</option>{history.map(item => <option key={item.id} value={item.id}>{item.scenario} · {item.state.replaceAll("_", " ")} · {item.id.slice(0, 8)}</option>)}</select></label>}
    {error && <p role="alert" className="error">{error}</p>}
    {run && <LivePartnerBrowser runId={run.id} running={run.state === "running"}/>}{run && <div aria-live="polite"><p>Run {run.id} · {run.state.replaceAll("_", " ")}</p>{run.result?.facts && <dl>{Object.entries(run.result.facts).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}<p>{run.result?.nextAction ?? run.result?.error}</p>{run.events && <details><summary>Execution and verification evidence</summary><ul>{run.events.filter(event => ["stage", "verification", "trace_export"].includes(event.type)).map((event, index) => <li key={index}>{event.name ?? event.type.replaceAll("_", " ")}{event.accepted !== undefined ? ` · ${event.accepted ? "passed" : "rejected"}` : ""}</li>)}</ul><div className="row">{run.events.filter(event => event.type === "screenshot" && event.ref).map((event, index) => <button key={index} onClick={() => void showEvidence(event.ref!)}>View {event.label ?? "screenshot"}</button>)}</div></details>}{image && <img src={image} alt="Private screenshot from the selected synthetic bill review" style={{ maxWidth: "100%" }} />}{run.trace_id && <p className="muted">Trace ID: {run.trace_id}</p>}</div>}
  </section>;
}
