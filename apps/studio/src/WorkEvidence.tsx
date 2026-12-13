import { useEffect, useState } from "react";
import { api, apiUrl, getToken } from "./api";
type EvidenceEvent = {type: string; name?: string; accepted?: boolean; ref?: string; label?: string; id?: string; status?: string; outcome?: string; model?: string; operation?: string; choice?: string; candidates?: unknown; labels?: string[]; checks?: unknown; changed?: string; from?: string; to?: string};
type EvidenceRun = {id: string; state: string; trace_id?: string; events?: EvidenceEvent[]};
export function WorkEvidence({runId}: {runId: string}) {
  const [run, setRun] = useState<EvidenceRun>();
  const [error, setError] = useState("");
  const [image, setImage] = useState("");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setRun(undefined); setError(""); setImage("");
    async function refresh() {
      try {
        const value = await api<EvidenceRun>("GET", `/v1/personal/pge/runs/${encodeURIComponent(runId)}`);
        if (!active) return;
        setRun(value); setError("");
        if (value.state === "running") timer = setTimeout(() => void refresh(), 2000);
      } catch { if (active) setError("Could not load this run's private evidence."); }
    }
    void refresh();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [runId]);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);
  async function screenshot(ref: string) {
    const response = await fetch(apiUrl(`/v1/personal/pge/runs/${encodeURIComponent(runId)}/evidence/${encodeURIComponent(ref)}`), {headers: {authorization: `Bearer ${getToken()}`}});
    if (!response.ok) { setError("Could not load the private screenshot."); return; }
    setImage(URL.createObjectURL(await response.blob()));
  }
  return <details className="run-evidence"><summary>Inspect decisions, checks &amp; screenshots</summary>{error && <p className="error" role="alert">{error}</p>}{run && <><p>Saved outcome: <strong>{run.state.replaceAll("_", " ")}</strong></p><ol className="work-timeline">{run.events?.filter(event => ["stage", "checkpoint", "verification", "trace_export", "model_call", "decision", "observed_actions", "repair_proposal", "improvement_evaluation", "finished"].includes(event.type)).map((event, index) => <li key={index}><strong>{event.name ?? event.type.replaceAll("_", " ")}</strong><p>{event.status ?? event.outcome}{event.accepted !== undefined ? ` · ${event.accepted ? "passed" : "rejected"}` : ""}{event.model ? ` · ${event.model}` : ""}{event.operation ? ` · ${event.operation}` : ""}</p>{event.labels && <p>Observed candidates: {event.labels.join(" · ") || "none"}</p>}{event.from && <p>Proposed change: “{event.from}” → “{event.to}”</p>}{Boolean(event.checks) && <pre>{JSON.stringify(event.checks, null, 2)}</pre>}{Boolean(event.candidates) && <pre>{JSON.stringify(event.candidates, null, 2)}</pre>}</li>)}</ol><div className="row">{run.events?.filter(event => event.type === "screenshot" && event.ref).map((event, index) => <button className="secondary" key={index} onClick={() => void screenshot(event.ref!)}>View {event.label ?? "screenshot"}</button>)}</div>{run.trace_id && <p className="muted">Correlated Traceroot trace <code>{run.trace_id}</code></p>}<p className="muted">Structured observations and decisions, not private model reasoning. A browser result is accepted only after independent verification.</p></>}{image && <img src={image} alt="Private browser evidence from the selected run" style={{maxWidth: "100%"}} />}</details>;
}
