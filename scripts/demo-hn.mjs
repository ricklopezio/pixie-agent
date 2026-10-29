import './load-env.mjs';
import { parseArgs } from 'node:util';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
const {values}=parseArgs({options:{q:{type:'string'},domain:{type:'string'},limit:{type:'string',default:'5'},browser:{type:'string',default:'auto'},help:{type:'boolean'}}});
if(values.help){console.log('npm run demo:hn -- [--q AI] [--domain github.com] [--limit 5] [--browser auto|local|browserbase]');process.exit(0);}
if(!['auto','local','browserbase'].includes(values.browser))throw Error('--browser must be auto, local, or browserbase');
if(!/^\d+$/.test(values.limit)||Number(values.limit)<1||Number(values.limit)>100)throw Error('--limit must be 1–100');
let project={};try{project=JSON.parse(await readFile('pixie.json','utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
const e=process.env,base=(e.GATEWAY_URL??project.apiUrl??'http://127.0.0.1:4180').replace(/\/$/,'');
const configured=Boolean(e.BROWSERBASE_API_KEY&&e.BROWSERBASE_PROJECT_ID);
const provider=values.browser==='auto'?(configured?'browserbase':'local'):values.browser;
if(provider==='browserbase'&&!configured)throw Error('Browserbase requires BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID in both CLI and runtime environments');
const dev=e.GATEWAY_DEV_TOKEN||'dev-token-local',client=e.GATEWAY_CLIENT_TOKEN||project.clientToken||'client-token-local';
async function api(path,method='GET',body,token=dev){const r=await fetch(base+path,{method,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(240000)});const text=await r.text();if(!r.ok)throw Error(`${method} ${path}: HTTP ${r.status} ${text.slice(0,500)}`);return text?JSON.parse(text):null;}
async function wait(id){const until=Date.now()+180000;while(Date.now()<until){const evidence=await api('/studio/runs/'+id);if(evidence.run.state==='completed')return evidence;if(!['queued','running','verifying'].includes(evidence.run.state))throw Error(`Run ${id} ${evidence.run.state}: ${JSON.stringify(evidence.run.failure)}`);await new Promise(r=>setTimeout(r,1000));}throw Error(`Run ${id} timed out; inspect Studio`);}
await api('/health');
console.log(`Browser: ${provider}. Source: live https://news.ycombinator.com/news`);
const accounts=await api('/studio/accounts');const accountId=`acct_hn_${provider}`;
if(!accounts.some(a=>a.id===accountId))await api('/studio/accounts','POST',{id:accountId,name:`Hacker News (${provider})`,portalOrigin:'https://news.ycombinator.com',provider});
if(provider==='browserbase'){
 const connection=await api('/studio/connections','POST',{accountId});
 if(connection.state!=='connected'){await api(`/studio/connections/${connection.id}/connect`,'POST',{});const connected=await api(`/studio/connections/${connection.id}/resume`,'POST',{});if(connected.state!=='connected')throw Error('Browserbase session did not connect');}
}
const workflow=await api('/studio/automations','POST',{name:'Hacker News demo',startUrl:'https://news.ycombinator.com/news',template:'hn-front-page'});
console.log(`Created ${workflow.id}`);
const reviewed=await api(`/studio/automations/${workflow.id}`);
await api(`/studio/automations/${workflow.id}/definition`,'PUT',reviewed.definition);
const test=await api(`/studio/automations/${workflow.id}/test`,'POST',{accountId,input:{}});await wait(test.id);console.log('Browser extraction and verification passed');
const publication=await api(`/studio/automations/${workflow.id}/publish`,'POST',{});console.log(`Published revision ${publication.revision}`);
const run=await api(`/v1/automations/${workflow.id}/runs`,'POST',{revision:publication.revision,accountId,input:{}},client);await wait(run.id);
const filters=new URLSearchParams({limit:values.limit});if(values.q)filters.set('q',values.q);if(values.domain)filters.set('domain',values.domain);
const resultPath=`/v1/automations/${workflow.id}/runs/${run.id}/result`;
const result=await api(`${resultPath}?${filters}`, 'GET',undefined,client);
await mkdir('.pixie/hacker-news',{recursive:true});
await writeFile('.pixie/hacker-news/demo.json',JSON.stringify({automationId:workflow.id,accountId,revision:publication.revision,runId:run.id,resultUrl:base+resultPath,openapiUrl:publication.openapiUrl},null,2));
await writeFile('.pixie/hacker-news/result.json',JSON.stringify(result,null,2));
console.log(JSON.stringify(result.data.stories,null,2));
console.log(`Filtered ${result.filter.returnedCount} of ${result.filter.sourceCount} verified stories. Zero matches is valid.`);
console.log(`Result: ${base}${resultPath}?${filters}\nOpenAPI: ${publication.openapiUrl}\nStudio: ${e.GATEWAY_STUDIO_URL??project.studioUrl??'http://127.0.0.1:5173'}/#/runs/${run.id}\nSaved .pixie/hacker-news/demo.json and result.json`);
