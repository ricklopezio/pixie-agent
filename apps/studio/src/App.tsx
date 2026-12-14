import {ManualPgeLogin} from './ManualPgeLogin';
import { ConnectGraph } from "./ConnectGraph";
import { UsageSidebarCard } from "./UsageSidebarCard";
import { Usage } from "./Usage";
import { AgentOperations, PartnerRunInspector } from "./AgentActivity";
import { ConnectionHandoff as SecureConnectionHandoff } from "./ConnectionHandoff";
import { PersonalWorkspace } from "./PersonalWorkspace";
import { AccessKeys } from "./AccessKeys";
import { OperatorHome } from "./OperatorHome";
import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import { hostedAuth, signIn, apiUrl, api, ApiError, getClientToken, getToken, setClientToken, setToken, type Account, type Automation, type Connection, type Run, type SpendSummary } from "./api";
import { AutomationPage } from "./AutomationPage";
import { RunInspector } from "./RunInspector";

type Route = { page: "home"; view?: "today" | "inbox" | "todos" | "drive"; filter?: string; list?: string } | {page: "agent"; view: "automations" | "runs" | "activity"} | {page: "connect-map"} | {page: "usage"} | {page: "partner-run"; runId: string} | {page: "skills"} | {page: "settings"} | {page: "connect"; id: string} | { page: "automation"; id: string; tab?: string } | { page: "run"; runId: string } | { page: "connection"; id: string };

function parseRoute(hash: string): Route {
  const [path, query] = hash.replace(/^#\/?/, "").split("?");
  const parts = (path ?? "").split("/").filter(Boolean);
  const params = new URLSearchParams(query);
  if (["today", "inbox", "todos", "drive"].includes(parts[0] ?? "")) return {page: "home", view: parts[0] as "today" | "inbox" | "todos" | "drive", filter: params.get("filter") ?? undefined, list: params.get("list") ?? undefined};
  if (parts[0] === "bills") return {page: "home", view: "todos", list: "Bills"};
  if (parts[0] === "activity") return {page: "home", view: "todos", filter: "Completed"};
  if (parts[0] === "files") return {page: "home", view: "drive"};
  if (parts[0] === "payments") return {page: "home", view: "todos"};
  if (parts[0] === "agent" && parts[1] === "usage") return {page: "usage"};
  if (parts[0] === "agent" && parts[1] === "runs" && parts[2]) return {page: "partner-run", runId: parts[2]};
  if (parts[0] === "agent" && ["automations", "runs", "activity"].includes(parts[1] ?? "")) return {page: "agent", view: parts[1] as "automations" | "runs" | "activity"};
  if (parts[0] === "skills") return {page: "skills"};
  if (parts[0] === "agents") return {page: "connect-map"};
  if (parts[0] === "connect" && !parts[1]) return {page: "connect-map"};
  if (parts[0] === "connect" && parts[1]) return {page: "connect", id: parts[1]};
  if (parts[0] === "settings") return {page: "settings"};
  if (parts[0] === "automations" && parts[1]) return { page: "automation", id: parts[1], tab: parts[2] };
  if (parts[0] === "runs" && parts[1]) return { page: "run", runId: parts[1] };
  if (parts[0] === "connections" && parts[1]) return { page: "connection", id: parts[1] };
  return { page: "home" };
}

export function navigate(path: string) {
  location.hash = path;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  const [token, setTokenState] = useState(getToken());
  const [me, setMe] = useState<{ tenantId: string; name: string; workspaceName?: string; role: string; publicApiUrl: string } | null>(null);
  const [keyLogin, setKeyLogin] = useState(!hostedAuth);
  const [authError, setAuthError] = useState<string | null>(null);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const refresh = useCallback(async () => {
    if (!getToken()) return;
    try {
      const [who, list, accts] = await Promise.all([
        api<{ tenantId: string; name: string; workspaceName?: string; role: string; publicApiUrl: string }>("GET", "/studio/me"),
        api<Automation[]>("GET", "/studio/automations"),
        api<Account[]>("GET", "/studio/accounts")
      ]);
      setMe(who);
      setAutomations(list);
      setAccounts(accts);
      setAuthError(null);
    } catch (e) {
      setMe(null);
      setAuthError(e instanceof ApiError && (e.status === 401 || e.status === 403) ? "This token is not a developer key for any tenant." : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, token]);

  if (!me) {
    return (
      <div className="main" style={{ maxWidth: 520, margin: "60px auto" }}>
        <div className="panel">
          <h2>Pixie Studio</h2>
          <p className="muted">{!keyLogin ? "Sign in with your Pixie Supabase account." : "Sign in with your local owner, operator, or developer API key."}</p>
          <form
            className="row"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                if(!keyLogin) await signIn(String(form.get("email")), String(form.get("password")));
                else setToken(String(form.get("token") ?? ""));
                setTokenState(getToken());
              } catch { setAuthError("Sign-in failed. Check your credentials."); }
            }}
          >
            {!keyLogin ? <><input name="email" type="email" placeholder="Email" required /><input name="password" type="password" placeholder="Password" required /></> : <input name="token" type="password" placeholder="developer API key" defaultValue={token} style={{ flex: 1 }} />}
            <button type="submit">Sign in</button>
          </form>
          {hostedAuth && <button onClick={() => { setKeyLogin(!keyLogin); setAuthError(null); }}>{keyLogin ? "Use Supabase account" : "Use installation access key"}</button>}
          {authError && <p className="error">{authError}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <h1 className="brand"><span aria-hidden="true">✦</span> pixie <small>STUDIO</small></h1>
        <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
          {me.role.charAt(0).toUpperCase() + me.role.slice(1)} · {me.workspaceName ?? me.name}
        </div>
        <p className="sidebar-section">YOUR WORKSPACE</p>
        {(me.role === "operator" ? [["/", "Operations"]] : [["/today", "Today"], ["/inbox", "Inbox"], ["/todos", "To-dos"], ["/drive", "Drive"], ["/agents", "Agents"]]).map(([path, label]) => <a href={`#${path}`} key={path} className={`item ${(route.page === "home" && (route.view ?? "today") === path?.slice(1)) || (route.page === "connect-map" && path === "/agents") ? "active" : ""}`}>{label}</a>)}
        {me.role !== "operator" && <><p className="sidebar-section">YOUR AGENT</p><a href="#/agent/automations" className={`item ${route.page === "agent" && route.view === "automations" || route.page === "skills" || route.page === "automation" ? "active" : ""}`}>Routines</a><a href="#/agent/runs" className={`item ${route.page === "agent" && route.view === "runs" || (route.page === "run" || route.page === "partner-run") ? "active" : ""}`}>Runs</a><a href="#/settings" className={`item ${route.page === "settings" ? "active" : ""}`}>Connections</a><a href="#/agent/activity" className={`item ${route.page === "agent" && route.view === "activity" ? "active" : ""}`}>Activity</a></>}

        <div className="sidebar-promise"><span>✦</span><p>One workspace.<br />Your choice of assistant.</p><small>Pixie keeps the task, approval, and checked result together.</small></div>
        <div className="sidebar-bottom"><UsageSidebarCard />
        <div style={{ marginTop: 12 }}>
          <button
            className="secondary"
            onClick={() => {
              setToken("");
              setTokenState("");
              setMe(null);
            }}
          >
            Sign out
          </button>
        </div></div>
      </aside>
      <main className="main"><div className="workspace-bar"><span>WORKSPACE / {(route.page === "run" || route.page === "partner-run") ? "RUN EVIDENCE" : route.page === "automation" ? "ROUTINE" : route.page === "connect-map" ? "AGENTS" : (route.page === "home" || route.page === "agent") ? (route.view ?? "today").toUpperCase() : route.page.toUpperCase()}</span><a href="https://pixie.so" target="_blank" rel="noreferrer">Pixie framework ↗</a></div>
        {route.page === "home" && (me.role === "operator" ? <OperatorHome /> : <PersonalWorkspace view={route.view ?? "today"} initialFilter={route.filter} initialList={route.list} accounts={accounts} />)}
        {route.page === "connect-map" && <ConnectGraph />}
        {route.page === "usage" && <Usage canEditBudget={me.role === "owner"} />}
        {route.page === "agent" && me.role !== "operator" && <AgentOperations view={route.view} accounts={accounts} />}
        {route.page === "skills" && me.role !== "operator" && <Home automations={automations} accounts={accounts} refresh={refresh} initialView="Automations" />}
        {route.page === "settings" && me.role !== "operator" && <>{me.role === "owner" && <ManualPgeLogin accounts={accounts}/>}<Home automations={automations} accounts={accounts} refresh={refresh} initialView="Connections & keys" />{me.role === "owner" && <AccessKeys />}</>}
        {route.page === "automation" && me.role === "operator" && <p>Open Operations to inspect runs. Workflow authoring requires developer access.</p>}
        {route.page === "automation" && me.role !== "operator" && <AutomationPage id={route.id} tab={route.tab} accounts={accounts} publicApiUrl={me.publicApiUrl} onChanged={refresh} />}
        {route.page === "partner-run" && <PartnerRunInspector runId={route.runId} />}
        {route.page === "run" && <RunInspector runId={route.runId} />}
        {route.page === "connect" && <SecureConnectionHandoff id={route.id} />}
        {route.page === "connection" && <ConnectionHandoff id={route.id} />}
      </main>
    </div>
  );
}

function Home({ automations, accounts, refresh, initialView = "Automations" }: { automations: Automation[]; accounts: Account[]; refresh: () => Promise<void>; initialView?: string }) {
  const [workspaceView, setWorkspaceView] = useState(initialView);
  useEffect(() => { setWorkspaceView(initialView); }, [initialView]);
  const [name, setName] = useState("Eligibility overview");
  const [startUrl, setStartUrl] = useState("http://127.0.0.1:4174/demo-portal");
  const [template, setTemplate] = useState<"blank" | "eligibility-overview" | "hn-front-page">("blank");
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [spend, setSpend] = useState<SpendSummary | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [clientToken, setClientTokenState] = useState(getClientToken());
  const [secretAccount, setSecretAccount] = useState(accounts[0]?.id ?? "");
  const [secretStatus, setSecretStatus] = useState<string | null>(null);

  useEffect(() => {
    api<Run[]>("GET", "/studio/runs").then(setRuns).catch(() => setRuns([]));
    api<SpendSummary>("GET", "/studio/spend").then(setSpend).catch(() => setSpend(null));
    api<Connection[]>("GET", "/studio/connections").then(setConnections).catch(() => setConnections([]));
  }, [automations]);

  const startConnection = async (account: Account) => {
    try {
      const connection = await api<Connection>("POST", "/studio/connections", { accountId: account.id, environment: account.environment ?? "local" });
      await api("POST", `/studio/connections/${encodeURIComponent(connection.id)}/connect`);
      navigate(`/connections/${connection.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? JSON.stringify(e.body) : String(e));
    }
  };

  return (
    <>
      <div className="page-heading"><p className="eyebrow">YOUR AGENT</p><h1>{workspaceView === "Connections & keys" ? "Connections" : workspaceView === "Runs" ? "Original workflow runs" : "Routines"}</h1><p className="muted">{initialView === "Connections & keys" ? "Manage account access and the assistants connected to your workspace." : "Teach reusable operations, inspect decisions, test safeguards, and evaluate every result."}</p></div>
      {initialView !== "Connections & keys" && <div className="stat-grid">
        <div><span>Routines</span><strong>{automations.length}</strong></div>
        <div><span>Published</span><strong>{automations.filter(a => a.state === "published").length}</strong></div>
        <div><span>Browser accounts</span><strong>{accounts.length}</strong></div>
      </div>}
      <nav className="tabs view-tabs" aria-label="Workspace views">{["Automations", "Runs", "Connections & keys"].map(v => <button key={v} className={workspaceView === v ? "active" : ""} aria-pressed={workspaceView === v} onClick={() => setWorkspaceView(v)}>{v === "Automations" ? "Routines" : v}</button>)}</nav>
      <section hidden={workspaceView !== "Automations"}>
      <div className="panel">
        <h2>New routine</h2>
        <p className="muted">
          Start from a blank draft, the reviewed eligibility-overview template, or the read-only Hacker News front-page template.
        </p>
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              const created = await api<Automation>("POST", "/studio/automations", { name, startUrl, ...(template !== "blank" ? { template } : {}) });
              await refresh();
              navigate(`/automations/${created.id}`);
            } catch (err) {
              setError(err instanceof ApiError ? JSON.stringify(err.body) : String(err));
            }
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="name" />
          <input value={startUrl} onChange={(e) => setStartUrl(e.target.value)} placeholder="start URL" style={{ width: 340 }} />
          <select value={template} onChange={(e) => {
            const next = e.target.value as "blank" | "eligibility-overview" | "hn-front-page";
            setTemplate(next);
            if (next === "hn-front-page") {
              setName("Hacker News front page");
              setStartUrl("https://news.ycombinator.com/news");
            }
          }}>
            <option value="blank">blank (record first)</option>
            <option value="eligibility-overview">template: eligibility overview</option>
            <option value="hn-front-page">template: Hacker News front page (read-only)</option>
          </select>
          <button type="submit">Create</button>
        </form>
        {error && <p className="error">{error}</p>}
      </div>

      <div className="panel">
        <h2>Routines</h2>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>State</th>
              <th>Revisions</th>
              <th>Start URL</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {automations.map((a) => (
              <tr key={a.id} style={{ cursor: "pointer" }} onClick={() => navigate(`/automations/${a.id}`)}>
                <td>{a.name}</td>
                <td>
                  <span className={`badge ${a.state === "published" ? "ok" : "active"}`}>{a.state}</span>
                </td>
                <td>{a.revisions.length ? a.revisions.map((r) => `v${r.revision}`).join(", ") : "—"}</td>
                <td className="muted">{a.definition.startUrl}</td>
                <td className="muted">{new Date(a.updatedAt).toLocaleString()}</td>
              </tr>
            ))}
            {!automations.length && (
              <tr>
                <td colSpan={5} className="muted">
                  No automations yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      </section>
      <section hidden={workspaceView !== "Connections & keys"}>
      <div className="panel">
        <h2>Persistent connections</h2>
        <p className="muted">A Browserbase context is isolated per account and environment. Login is driven only through this Pixie handoff.</p>
        <table>
          <thead><tr><th>Account</th><th>Environment</th><th>State</th><th>Verified</th><th>Actions</th></tr></thead>
          <tbody>
            {connections.map((connection) => (
              <tr key={connection.id}>
                <td>{connection.accountName}</td><td>{connection.environment}</td><td><span className="badge">{connection.state}</span>{connection.contextStatus === "orphaned" && <span className="error"> context orphaned</span>}</td>
                <td className="muted">{connection.lastVerifiedAt ? new Date(connection.lastVerifiedAt).toLocaleString() : "—"}</td>
                <td className="row">
                  <button className="secondary" onClick={() => void navigate(`/connections/${connection.id}`)}>Open</button>
                  <button onClick={() => {
                    const account = accounts.find((item) => item.id === connection.accountId);
                    if (account) void startConnection(account);
                  }}>Connect</button>
                  <button className="secondary" onClick={async () => {
                    await api("POST", `/studio/connections/${connection.id}/disconnect`);
                    setConnections(await api<Connection[]>("GET", "/studio/connections"));
                  }}>Disconnect</button>
                </td>
              </tr>
            ))}
            {!connections.length && <tr><td colSpan={5} className="muted">No Browserbase connections configured.</td></tr>}
          </tbody>
        </table>
        {error && <p className="error">{error}</p>}
      </div>
      <div className="grid2">
        <div className="panel">
          <h2>Accounts</h2>
          <p className="muted">Portal accounts belong to this tenant. Secrets are stored server-side, passed only to the worker for that account's runs, and never returned by any API.</p>
          <table>
            <thead>
              <tr>
                <th>Id</th>
                <th>Name</th>
                <th>Portal origin</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td>
                    <code>{a.id}</code>
                  </td>
                  <td>{a.name}</td>
                  <td className="muted">{a.portalOrigin}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <form
            className="row"
            style={{ marginTop: 10 }}
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const ref = String(form.get("ref") ?? "");
              const value = String(form.get("value") ?? "");
              if (!ref || !value) return;
              await api("PUT", `/studio/accounts/${secretAccount}/secrets`, { [ref]: value });
              setSecretStatus(`stored secret '${ref}' for ${secretAccount} (value not shown again)`);
              e.currentTarget.reset();
            }}
          >
            <select value={secretAccount} onChange={(e) => setSecretAccount(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id}
                </option>
              ))}
            </select>
            <input name="ref" placeholder="secret ref (e.g. portalPassword)" />
            <input name="value" type="password" placeholder="synthetic value" />
            <button type="submit" className="secondary">
              Store secret
            </button>
          </form>
          {secretStatus && <p className="muted">{secretStatus}</p>}
        </div>
        <div className="panel">
          <h2>Client key for the API explorer</h2>
          <p className="muted">The explorer invokes published endpoints exactly like an external client, with a client-role key rather than your developer key.</p>
          <div className="row">
            <input
              type="password"
              value={clientToken}
              onChange={(e) => {
                setClientToken(e.target.value);
                setClientTokenState(e.target.value);
              }}
              placeholder="client API key"
              style={{ flex: 1 }}
            />
            <button
              className="secondary"
              onClick={async () => {
                const created = await api<{ id: string; token: string }>("POST", "/studio/api-keys", { name: "studio explorer", role: "client" });
                setClientToken(created.token);
                setClientTokenState(created.token);
              }}
            >
              Mint new client key
            </button>
          </div>
        </div>
      </div>

      </section>
      <section hidden={workspaceView !== "Runs"}>
      <div className="panel">
        <h2>Recent runs</h2>
        <p className="muted">
          Total provider spend: {spend ? `$${spend.total.estimatedCostUsd.toFixed(6)} · ${spend.total.providerCalls} provider calls · ${spend.total.inputTokens} input tokens` : "unavailable"}
          {spend ? ` · Browserbase ${((spend.browserSessionSeconds ?? 0) / 60).toFixed(2)} session-minutes` : ""}
        </p>
        <RunTable runs={runs} />
      </div>
      </section>
    </>
  );
}

export function RunTable({ runs }: { runs: Run[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Run</th>
          <th>Kind</th>
          <th>Revision</th>
          <th>Account</th>
          <th>Input</th>
          <th>State</th>
          <th>Engine</th>
          <th>Decisions / provider calls / cost / browser minutes / actions / ms</th>
          <th>Created</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => {
          const metrics = r.metrics;
          const decisionLabel = metrics?.engine.toLowerCase().includes("scripted") ? "scripted decisions" : "Jev decisions";
          const estimatedCost = typeof metrics?.estimatedCostUsd === "number" ? `$${metrics.estimatedCostUsd.toFixed(6)}` : "unknown";
          return (
            <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => navigate(`/runs/${r.id}`)}>
              <td>
                <code>{r.id.slice(0, 8)}</code>
              </td>
              <td>{r.kind}</td>
              <td>{r.revision || "draft"}</td>
              <td>
                <code>{r.accountId}</code>
              </td>
              <td>
                <code>{JSON.stringify(r.input)}</code>
              </td>
              <td>
                <StateBadge state={r.state} />
              </td>
              <td className="muted">{metrics?.engine ?? "—"}</td>
              <td className="muted">
                {metrics
                  ? `${decisionLabel} ${metrics.modelCalls} · ${metrics.providerCalls ?? "unknown"} provider calls · estimated cost ${estimatedCost} · Browserbase ${((metrics.browserSessionSeconds ?? 0) / 60).toFixed(2)} min · ${metrics.actions} actions · ${metrics.elapsedMs} ms`
                  : "—"}
              </td>
              <td className="muted">{new Date(r.createdAt).toLocaleTimeString()}</td>
            </tr>
          );
        })}
        {!runs.length && (
          <tr>
            <td colSpan={9} className="muted">
              No runs yet.
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export function StateBadge({ state }: { state: string }) {
  const cls = state === "completed" ? "ok" : state === "needs_review" || state === "awaiting_auth" ? "warn" : state === "failed" || state === "cancelled" ? "bad" : "active";
  return <span className={`badge ${cls}`}>{state}</span>;
}

function ConnectionHandoff({ id }: { id: string }) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [frame, setFrame] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const current = await api<Connection>("GET", `/studio/connections/${encodeURIComponent(id)}`);
        if (active) setConnection(current);
      } catch (e) {
        if (active) setError(String(e));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [id]);

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    const refreshFrame = async () => {
      try {
        const response = await fetch(apiUrl(`/studio/connections/${encodeURIComponent(id)}/frame`), { headers: { authorization: `Bearer ${getToken()}` } });
        if (!response.ok) return;
        const blob = await response.blob();
        if (!blob.size || !active) return;
        const next = URL.createObjectURL(blob);
        setFrame(next);
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = next;
      } catch {
        if (active) setError("The handoff frame is unavailable.");
      }
    };
    void refreshFrame();
    const timer = window.setInterval(() => void refreshFrame(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);

  const send = async (body: Record<string, unknown>) => {
    try {
      await api("POST", `/studio/connections/${encodeURIComponent(id)}/input`, body);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? "Only the developer who started this handoff may send input." : String(e));
    }
  };
  const pointer = (event: ReactMouseEvent<HTMLImageElement>, type: "mousePressed" | "mouseReleased") => {
    const rect = event.currentTarget.getBoundingClientRect();
    void send({ type: "mouse", event: type, x: Math.round(((event.clientX - rect.left) / rect.width) * 1120), y: Math.round(((event.clientY - rect.top) / rect.height) * 780) });
  };

  if (!connection) return <div className="panel">{error ?? "Loading connection…"}</div>;
  return (
    <div className="panel">
      <p className="eyebrow">PERSISTENT BROWSERBASE CONTEXT</p>
      <h1>Login handoff</h1>
      <p className="muted">{connection.accountName} · {connection.environment} · <StateBadge state={connection.state} /></p>
      <p>Complete login in this Pixie-controlled browser, then select Resume to verify the persisted session.</p>
      {frame && (
        <img
          src={frame}
          alt="Browser handoff"
          tabIndex={0}
          style={{ width: "min(100%, 1120px)", border: "1px solid #39445b", borderRadius: 8, cursor: "crosshair" }}
          onMouseDown={(event) => pointer(event, "mousePressed")}
          onMouseUp={(event) => pointer(event, "mouseReleased")}
          onWheel={(event) => { event.preventDefault(); void send({ type: "wheel", x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY, deltaY: event.deltaY }); }}
          onKeyDown={(event) => { event.preventDefault(); void send({ type: "key", event: "keyDown", key: event.key, code: event.code, ...(event.key.length === 1 ? { text: event.key } : {}) }); }}
          onKeyUp={(event) => { event.preventDefault(); void send({ type: "key", event: "keyUp", key: event.key, code: event.code }); }}
        />
      )}
      <form className="row" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const value = String(new FormData(form).get("remoteText") ?? "");
        for (const text of value) await send({ type: "insertText", text });
        form.reset();
      }}>
        <input name="remoteText" aria-label="Text to send to focused browser field" autoComplete="off" placeholder="Paste text or passcode for the focused field" />
        <button disabled={!connection.controller} type="submit">Send text</button>
      </form>
      <div className="row" style={{ marginTop: 12 }}>
        <button disabled={!connection.controller} onClick={async () => {
          try {
            const result = await api<{ state: string }>("POST", `/studio/connections/${encodeURIComponent(id)}/resume`);
            setConnection({ ...connection, state: result.state as Connection["state"], controller: false });
          } catch (e) { setError(String(e)); }
        }}>Resume (“I'm logged in”)</button>
        <button className="secondary" onClick={async () => {
          await api("POST", `/studio/connections/${encodeURIComponent(id)}/disconnect`);
          navigate("/");
        }}>Disconnect</button>
      </div>
      {!connection.controller && <p className="muted">You can view this handoff, but only its controller can send input.</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
