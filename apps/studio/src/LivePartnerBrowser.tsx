import {useEffect,useState} from 'react';
import {api,ApiError} from './api';

/** Ephemeral owner-only viewer; no URL is persisted or included in a share link. */
export function LivePartnerBrowser({runId,running}:{runId:string;running:boolean}){
  const [viewer,setViewer]=useState(''),[notice,setNotice]=useState('Waiting for the Notte browser to start…');
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout>|undefined;
    setViewer('');setNotice('Waiting for the Notte browser to start…');
    if(!running)return;
    async function load(){
      try{
        const result=await api<{viewerUrl:string}>('GET',`/v1/personal/pge/runs/${encodeURIComponent(runId)}/viewer`);
        if(!active)return;
        const url=new URL(result.viewerUrl);if(url.protocol!=='https:'||url.hostname!=='console.notte.cc')throw new Error('Invalid viewer');
        url.searchParams.set('mode','embed-minimal');url.searchParams.set('interactive','0');
        setViewer(url.toString());setNotice('Live Notte browser · view only');
      }catch(error){
        if(!active)return;
        if(error instanceof ApiError&&(error.status===401||error.status===403)){setNotice('Sign in as the workspace owner to watch this live browser.');return;}
        timer=setTimeout(()=>void load(),1000);
      }
    }
    void load();return()=>{active=false;if(timer)clearTimeout(timer);};
  },[runId,running]);
  if(!running)return null;
  return <section className="panel"><div className="row" style={{justifyContent:'space-between'}}><h2>Watch Pixie work</h2><span className="badge">Live · synthetic account</span></div><p>{notice}</p><p className="muted">This is the actual remote browser used by the current job, not a replay. The worker runs inside smol; the browser closes when the run finishes.</p>{viewer&&<iframe title="Live Notte browser for this run" src={viewer} referrerPolicy="no-referrer" style={{width:'100%',height:570,border:'1px solid var(--line)',borderRadius:12}}/>}</section>;
}
