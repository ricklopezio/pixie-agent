import fs from 'node:fs/promises';
const e=process.env;
const [automationId,runId]=process.argv.slice(2);
if(!automationId||!runId)throw Error('Usage: node --env-file=.env scripts/export-hosted-publication.mjs <automationId> <acceptedRunId>');
const login=await fetch(e.SUPABASE_URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:e.SUPABASE_PUBLIC_KEY,'content-type':'application/json'},body:JSON.stringify({email:e.PIXIE_OWNER_EMAIL,password:e.PIXIE_OWNER_PASSWORD})}).then(r=>r.json());
if(!login.access_token)throw Error('Owner login failed');
const base=e.SUPABASE_URL+'/functions/v1/pixie';
async function api(path){const r=await fetch(base+path,{headers:{authorization:`Bearer ${login.access_token}`}});if(!r.ok)throw Error(`API ${r.status}: ${path}`);return r.json();}
const publications=await api(`/studio/automations/${automationId}/publications`);
if(!publications.activations.some(p=>p.state==='active'))throw Error('No active publication');
const artifact=await api(`/studio/automations/${automationId}/export`);
const run=await api(`/studio/runs/${runId}`);
if(run.run.state!=='completed'||!run.verification?.accepted)throw Error('Run has no accepted result');
const workflow=await api(`/studio/automations/${automationId}`);
const revision=Math.max(...workflow.revisions.map(r=>r.revision));
async function insert(table,body){const key=e.SUPABASE_SECRET_KEY;const r=await fetch(`${e.SUPABASE_URL}/rest/v1/${table}`,{method:'POST',headers:{apikey:key,...(key.startsWith('eyJ')?{authorization:`Bearer ${key}`} : {}),'content-type':'application/json',Prefer:'resolution=ignore-duplicates'},body:JSON.stringify(body)});if(!r.ok)throw Error(`Catalog ${table}: ${r.status}`);}
await insert('pixie_publications',{automation_id:automationId,revision,artifact});
await insert('pixie_run_results',{run_id:runId,automation_id:automationId,state:run.run.state,result:run.data??run.rawExtraction??{},verification:run.verification});
const openapi=await api(`/v1/automations/${automationId}/openapi.json`);
await fs.mkdir('.pixie/lemonade',{recursive:true});
await fs.writeFile('.pixie/lemonade/hosted-openapi.json',JSON.stringify(openapi,null,2));
console.log(JSON.stringify({automationId,revision,runId,tables:['pixie_publications','pixie_run_results'],api:base,paths:Object.keys(openapi.paths)}));
