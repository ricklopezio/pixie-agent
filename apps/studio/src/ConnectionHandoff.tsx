import { useEffect, useState } from "react";
import { api } from "./api";

type Connection = {id:string;accountId:string;state:string;expiresAt:string;verifiedAt:string|null;synthetic:boolean;audit:{at:string;event:string}[]};
export function ConnectionHandoff({id}:{id:string}) {
  const [connection,setConnection]=useState<Connection|null>(null),[viewer,setViewer]=useState<string|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);
  const root=`/v1/personal/connections/${encodeURIComponent(id)}`;
  useEffect(()=>{let active=true;setConnection(null);setViewer(null);setError(null);api<Connection>('GET',root).then(value=>{if(active)setConnection(value);}).catch(()=>{if(active)setError('Sign in as the workspace owner to open this connection.');});return()=>{active=false;};},[root]);
  async function run(action:()=>Promise<void>){setBusy(true);setError(null);try{await action();}catch(e){setError(e instanceof Error?e.message:'Connection unavailable');}finally{setBusy(false);}}
  return <section className="panel"><p className="eyebrow">ACCOUNT CONNECTION · DEMO</p><h1>Connect PG&amp;E</h1><p>This is a synthetic account. Never enter your real username, password, or verification code here.</p>
    {connection&&<><p><strong>{connection.state.replaceAll('_',' ')}</strong> · Expires {new Date(connection.expiresAt).toLocaleTimeString()}</p>
      {connection.state==='needs_credentials'&&<form onSubmit={e=>{e.preventDefault();const form=e.currentTarget,data=new FormData(form);void run(async()=>{const username=String(data.get('username')??''),password=String(data.get('password')??'');setConnection(await api<Connection>('POST',root+'/credentials',{username,password,save:data.get('save')==='on'}));form.reset();const view=await api<{viewerUrl:string}>('GET',root+'/viewer');setViewer(view.viewerUrl);});}}>
        <p>Demo username: <code>demo@pixie.test</code><br/>Demo password: <code>pixie-demo-only</code></p>
        <label>Demo username<input name="username" required autoComplete="off" placeholder="demo@pixie.test"/></label>
        <label>Demo password<input name="password" type="password" required autoComplete="off" placeholder="Synthetic password only"/></label>
        <label><input name="save" type="checkbox"/> Save these synthetic credentials encrypted for this account</label>
        <button disabled={busy}>Connect demo account</button>
      </form>}
      {['needs_credentials','needs_verification'].includes(connection.state)&&<div className="row"><button className="secondary" disabled={busy} onClick={()=>void run(async()=>setViewer((await api<{viewerUrl:string}>('GET',root+'/viewer')).viewerUrl))}>Open secure browser</button><button disabled={busy} onClick={()=>void run(async()=>{const result=await api<Connection>('POST',root+'/verify');setConnection(result);if(result.state==='connected')setViewer(null);else setError('Login is not verified. Complete the demo login and MFA in the browser, then check again.');})}>I finished · verify login</button><button className="secondary" disabled={busy} onClick={()=>void run(async()=>{setConnection(await api<Connection>('POST',root+'/cancel'));setViewer(null);})}>Cancel connection</button></div>}
      {viewer&&<><p>Browser takeover: automation is paused. Complete the synthetic verification using code <code>000000</code>, then select “I finished · verify login.”</p><iframe title="Secure Notte demo login" src={`${viewer}&mode=embed-minimal&interactive=1`} referrerPolicy="no-referrer" style={{width:'100%',height:620,border:'1px solid #d2dfd9',borderRadius:12}}/></>}
      {connection.state==='connected'&&<p>Browser and server verification passed. Saved Notte profile retained; temporary browser stopped. No payment was initiated.</p>}
      <details><summary>Connection audit</summary><ol>{connection.audit.map((item,index)=><li key={index}>{item.event.replaceAll('_',' ')} · {new Date(item.at).toLocaleTimeString()}</li>)}</ol></details>
    </>}{error&&<p role="alert">{error}</p>}</section>;
}
