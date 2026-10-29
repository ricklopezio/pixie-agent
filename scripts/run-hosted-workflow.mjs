// Invoke a published revision through Supabase and wait for its verified result.
import fs from 'node:fs/promises';
const [automationId,accountId,revisionText='1']=process.argv.slice(2);
const revision=Number(revisionText);
if(!automationId||!accountId||!Number.isSafeInteger(revision)||revision<1)throw Error('Usage: node --env-file=.env scripts/run-hosted-workflow.mjs <automationId> <accountId> [revision]');
const e=process.env;
const auth=await fetch(e.SUPABASE_URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:e.SUPABASE_PUBLIC_KEY,'content-type':'application/json'},body:JSON.stringify({email:e.PIXIE_OWNER_EMAIL,password:e.PIXIE_OWNER_PASSWORD})}).then(r=>r.json());
if(!auth.access_token)throw Error('Owner sign-in failed');
const base=e.SUPABASE_URL+'/functions/v1/pixie';
async function request(path,body){const r=await fetch(base+path,{method:body?'POST':'GET',headers:{authorization:`Bearer ${auth.access_token}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(`Request failed: HTTP ${r.status}`);return r.json();}
let run=await request(`/v1/automations/${automationId}/runs`,{revision,accountId,input:{}});
console.log(`Run ${run.id}: ${run.state}`);
const path=`/v1/automations/${automationId}/runs/${run.id}`;
const deadline=Date.now()+300000;
while(['queued','running'].includes(run.state)&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,3000));run=await request(path);}
console.log(`Run ${run.id}: ${run.state}`);
if(run.state!=='completed')throw Error(`Run did not complete. Inspect ${base}${path}`);
const result=await request(path+'/result');
await fs.mkdir('.pixie/results',{recursive:true});
const file=`.pixie/results/${run.id}.json`;
await fs.writeFile(file,JSON.stringify(result,null,2),{mode:0o600});
console.log(`Verified result saved to ${file}`);
