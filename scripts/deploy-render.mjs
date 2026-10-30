import 'dotenv/config';
import {renderEnvironment} from './render-environment.mjs';
import {appendFileSync} from 'node:fs';
const e=process.env;
if(!e.RENDER_API_KEY) throw Error('Missing RENDER_API_KEY');
const values=renderEnvironment(e);
const headers={authorization:`Bearer ${e.RENDER_API_KEY}`,'content-type':'application/json'};
const owners=await fetch('https://api.render.com/v1/owners',{headers}).then(r=>r.json());
const owner=e.RENDER_OWNER_ID ?? (owners.length===1 ? owners[0].owner.id : undefined);
if(!owner) throw Error('Set RENDER_OWNER_ID to choose a workspace');

const existing=await fetch('https://api.render.com/v1/services?limit=100',{headers}).then(r=>r.json());
const match=existing.find(x=>x.service.name==='pixie-hackathon');
if(match){console.log(JSON.stringify({id:match.service.id,url:match.service.serviceDetails.url,status:'existing'}));process.exit(0);}
const body={type:'web_service',name:'pixie-hackathon',ownerId:owner,repo:'https://github.com/ricklopezio/pixie',branch:'main',autoDeployTrigger:'off',envVars:Object.entries(values).filter(([,value])=>value).map(([key,value])=>({key,value})),serviceDetails:{runtime:'docker',plan:'starter',region:'ohio',healthCheckPath:'/ready',numInstances:1,envSpecificDetails:{dockerfilePath:'./Dockerfile',dockerContext:'.'},disk:{name:'pixie-data',mountPath:'/var/data',sizeGB:1}}};
const response=await fetch('https://api.render.com/v1/services',{method:'POST',headers,body:JSON.stringify(body)});
if(!response.ok){console.error('Render creation failed',response.status);process.exit(1);}
const result=await response.json();const service=result.service??result;
appendFileSync('.env',`\nRENDER_SERVICE_ID=${service.id}\nPIXIE_WORKER_URL=${service.serviceDetails.url}\n`);
console.log(JSON.stringify({id:service.id,url:service.serviceDetails.url,deployId:result.deployId}));
