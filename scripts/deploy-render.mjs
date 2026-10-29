import 'dotenv/config';
import {appendFileSync} from 'node:fs';
const e=process.env;
const required=['RENDER_API_KEY','SUPABASE_URL','SUPABASE_PUBLIC_KEY','SUPABASE_OWNER_ID','PIXIE_PROXY_SECRET','BROWSERBASE_API_KEY','BROWSERBASE_PROJECT_ID'];
for(const key of required) if(!e[key]) throw Error(`Missing ${key}`);
const headers={authorization:`Bearer ${e.RENDER_API_KEY}`,'content-type':'application/json'};
const owners=await fetch('https://api.render.com/v1/owners',{headers}).then(r=>r.json());
const owner=e.RENDER_OWNER_ID ?? (owners.length===1 ? owners[0].owner.id : undefined);
if(!owner) throw Error('Set RENDER_OWNER_ID to choose a workspace');
const values={PIXIE_HOSTED:'1',GATEWAY_LOG:'0',GATEWAY_ENGINE:'live',SUPABASE_URL:e.SUPABASE_URL,SUPABASE_PUBLIC_KEY:e.SUPABASE_PUBLIC_KEY,SUPABASE_OWNER_ID:e.SUPABASE_OWNER_ID,PIXIE_PROXY_SECRET:e.PIXIE_PROXY_SECRET,BROWSERBASE_API_KEY:e.BROWSERBASE_API_KEY,BROWSERBASE_PROJECT_ID:e.BROWSERBASE_PROJECT_ID,TYPESAFE_API_KEY:e.TYPESAFE_API_KEY||e.JEV_API_KEY,FIREWORKS_API_KEY:e.FIREWORKS_API_KEY,GATEWAY_PUBLIC_URL:e.SUPABASE_URL+'/functions/v1/pixie',VITE_SUPABASE_URL:e.SUPABASE_URL,VITE_SUPABASE_PUBLIC_KEY:e.SUPABASE_PUBLIC_KEY,VITE_PIXIE_API_URL:e.SUPABASE_URL+'/functions/v1/pixie'};
const existing=await fetch('https://api.render.com/v1/services?limit=100',{headers}).then(r=>r.json());
const match=existing.find(x=>x.service.name==='pixie-hackathon');
if(match){console.log(JSON.stringify({id:match.service.id,url:match.service.serviceDetails.url,status:'existing'}));process.exit(0);}
const body={type:'web_service',name:'pixie-hackathon',ownerId:owner,repo:'https://github.com/ricklopezio/pixie',branch:'main',autoDeployTrigger:'off',envVars:Object.entries(values).filter(([,value])=>value).map(([key,value])=>({key,value})),serviceDetails:{runtime:'docker',plan:'starter',region:'ohio',healthCheckPath:'/health',numInstances:1,envSpecificDetails:{dockerfilePath:'./Dockerfile',dockerContext:'.'},disk:{name:'pixie-data',mountPath:'/var/data',sizeGB:1}}};
const response=await fetch('https://api.render.com/v1/services',{method:'POST',headers,body:JSON.stringify(body)});
if(!response.ok){console.error('Render creation failed',response.status,await response.text());process.exit(1);}
const result=await response.json();const service=result.service??result;
appendFileSync('.env',`\nRENDER_SERVICE_ID=${service.id}\nPIXIE_WORKER_URL=${service.serviceDetails.url}\n`);
console.log(JSON.stringify({id:service.id,url:service.serviceDetails.url,deployId:result.deployId}));
