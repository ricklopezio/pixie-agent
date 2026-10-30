import { useEffect, useState } from 'react';
import { api, type Connection, type Run } from './api';
import { navigate, RunTable } from './App';

export function OperatorHome() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    const [r,c] = await Promise.all([api<Run[]>('GET','/studio/runs'),api<Connection[]>('GET','/studio/connections')]);
    setRuns(r); setConnections(c);
  };
  useEffect(() => { void refresh().catch(e => setError(String(e))); }, []);
  return <>
    <div className="page-heading"><p className="eyebrow">OPERATIONS</p><h1>Run operations</h1><p>Inspect execution, complete account login, and review held runs. Workflow authoring and key administration are managed separately.</p></div>
    {error && <p role="alert" className="error">{error}</p>}
    <button disabled={busy} onClick={async () => { setBusy(true); setError(null); try { await refresh(); } catch(e) {setError(String(e));} finally {setBusy(false);} }}>Refresh</button>
    <section className="panel"><h2>Account connections</h2><table><thead><tr><th>Account</th><th>State</th><th>Login</th></tr></thead><tbody>
      {connections.map(c => <tr key={c.id}><td>{c.accountName}</td><td>{c.state}</td><td><button disabled={busy} onClick={async () => {
        setBusy(true); setError(null);
        try { await api('POST',`/studio/connections/${encodeURIComponent(c.id)}/connect`); navigate(`/connections/${c.id}`); }
        catch(e) { setError(String(e)); } finally {setBusy(false);}
      }}>Open login handoff</button></td></tr>)}
    </tbody></table><p className="muted">An owner or developer provisions new connections.</p></section>
    <section className="panel"><h2>Recent runs</h2><RunTable runs={runs} /></section>
  </>;
}
