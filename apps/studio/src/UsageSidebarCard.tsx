import {useEffect, useState} from "react";
import {api} from "./api";
type SpendEstimate = {amountUsd: number | null; coverage: {pricedRecords: number; totalRecords: number; unpricedRecords: number; partialRecords: number}};
type UsageBudget = {estimatedSpendUsd?: number | null; monthlyBudgetCents: number | null; knownActualCostUsd: number | null; remainingKnownCents: number | null; coverage: string; exhausted: boolean};
const dollars = (value: number) => new Intl.NumberFormat("en-US", {style: "currency", currency: "USD", maximumFractionDigits: value > 0 && value < .01 ? 5 : 2}).format(value);
export function UsageSidebarCard() {
  const [budget, setBudget] = useState<UsageBudget>();
  const [spend, setSpend] = useState<SpendEstimate>();
  const [failed, setFailed] = useState(false);
  useEffect(() => { let active = true; const refresh = () => { void api<{budget: UsageBudget; spend?: SpendEstimate}>("GET", "/v1/personal/usage").then(data => { if (active) { setBudget(data.budget); setSpend(data.spend); setFailed(false); } }).catch(() => { if (active) setFailed(true); }); }; refresh(); window.addEventListener("pixie:usage-updated", refresh); const timer = setInterval(refresh, 30000); return () => { active = false; window.removeEventListener("pixie:usage-updated", refresh); clearInterval(timer); }; }, []);
  const cap = budget?.monthlyBudgetCents;
  const estimated = spend?.amountUsd ?? budget?.estimatedSpendUsd;
  const percentage = !failed && typeof cap === "number" && cap > 0 && typeof estimated === "number" ? Math.max(0, Math.min(100, estimated * 10000 / cap)) : undefined;
  return <a className="usage-sidebar-card" href="#/agent/usage"><div className="usage-sidebar-heading"><strong>Usage</strong><span className="usage-estimate-marker">Estimate</span><span aria-hidden="true">↗</span></div><p>{failed ? "Usage unavailable" : !budget ? "Loading usage…" : typeof estimated === "number" ? `${dollars(estimated)} estimated spend` : "Estimate unavailable"}<span>{typeof cap === "number" ? `${dollars(cap / 100)} budget` : budget ? "Set a budget" : ""}</span></p><div className={`usage-sidebar-track ${percentage === undefined ? "unknown" : ""}`} role={percentage === undefined ? undefined : "progressbar"} aria-label="Estimated spending against budget" aria-valuenow={percentage} aria-valuemin={percentage === undefined ? undefined : 0} aria-valuemax={percentage === undefined ? undefined : 100}>{percentage !== undefined && <span style={{width: `${percentage}%`}} />}</div><small>{failed ? "Open usage to retry" : spend && (spend.coverage.unpricedRecords > 0 || spend.coverage.partialRecords > 0) ? "Partial estimate · view coverage" : budget?.exhausted ? "Known budget reached" : "Provider usage & budget"}</small></a>;
}
