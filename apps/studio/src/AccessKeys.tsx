import { useEffect, useState } from 'react';
import { api } from './api';

type Key = { id: string; name: string; role: string; createdAt: string; revokedAt: string | null; accountIds: string[] | null };
export function AccessKeys() {
  const [role, setRole] = useState('operator');
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>([]);
  const [keys, setKeys] = useState<Key[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const load = () => api<Key[]>('GET', '/studio/api-keys').then(setKeys);
  useEffect(() => { void Promise.all([load(), api<{id: string; name: string}[]>('GET', '/studio/accounts').then(setAccounts)]).catch(e => setError(String(e))); }, []);
  return <section className="panel" aria-label="Access keys">
    <h2>Access keys</h2>
    <p>Owners manage access. Operator keys can review recovery and complete login handoffs; client keys invoke published workflows. Revocation blocks subsequent requests, but does not cancel work already running.</p>
    <form className="row" onSubmit={async e => {
      e.preventDefault(); const form = e.currentTarget; const data = new FormData(form);
      setBusy(true); setError(null); setIssued(null);
      try { const key = await api<{token: string}>('POST','/studio/api-keys',{name:data.get('name'),role, ...(role === 'client' && data.get('account') ? {accountIds:[data.get('account')]} : {})});
        setIssued(key.token); form.reset(); setRole('operator'); await load();
      } catch (err) { setError(String(err)); } finally { setBusy(false); }
    }}>
      <label>Key name <input name="name" required maxLength={120} /></label>
      <label>Role <select name="role" value={role} onChange={e => setRole(e.target.value)}><option>operator</option><option>client</option><option>developer</option><option>owner</option></select></label>
      {role === 'client' && <label>Account access <select name="account" defaultValue=""><option value="">All accounts in this installation</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>}
      <button disabled={busy}>Create key</button>
    </form>
    {issued && <div className="notice"><p>Save this key now. It will not be shown in the key list.</p><code>{issued}</code><button className="secondary" onClick={() => setIssued(null)}>Hide key</button></div>}
    {error && <p role="alert" className="error">{error}</p>}
    <table><thead><tr><th>Name</th><th>Role</th><th>Accounts</th><th>Status</th><th>Action</th></tr></thead><tbody>
      {keys.map(key => <tr key={key.id}><td>{key.name}</td><td>{key.role}</td><td>{key.accountIds === null ? 'All accounts' : key.accountIds.join(', ') || 'None'}</td><td>{key.revokedAt ? 'Revoked' : 'Active'}</td><td>
        {!key.revokedAt && <button className="danger" disabled={busy} onClick={async () => {
          if (confirmId !== key.id) { setConfirmId(key.id); return; }
          setBusy(true); setError(null);
          try { await api('POST',`/studio/api-keys/${key.id}/revoke`); await load(); setConfirmId(null); }
          catch (err) { setError(String(err)); } finally { setBusy(false); }
        }}>{confirmId === key.id ? "Confirm revoke" : "Revoke"}</button>}
        {confirmId === key.id && !key.revokedAt && <><p>Future requests using this key will be denied.</p><button className="secondary" disabled={busy} onClick={() => setConfirmId(null)}>Keep key</button></>}
      </td></tr>)}
    </tbody></table>
  </section>;
}
