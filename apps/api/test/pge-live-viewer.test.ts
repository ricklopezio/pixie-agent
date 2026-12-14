import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import {createApiKey,type Principal} from '../src/auth.js';
import {PgeDemo,registerPgeDemo} from '../src/pge-demo.js';
import type {FinishedEvent,WorkerRunner} from '../src/worker.js';
import {testApp,TOKENS} from './helpers.js';

test('active Notte viewer is owner/account scoped, never persisted, and invalidated when browser stops',async()=>{
  const b=await testApp(),app=Fastify({logger:false});let stopped=0,finish!:(event:FinishedEvent)=>void;
  const worker:WorkerRunner={start(){return {finished:new Promise<FinishedEvent>(resolve=>{finish=resolve;}),cancel(){finish({type:'finished',outcome:'cancelled',reason:null,elapsedMs:0,modelCalls:0,actions:0});}};}};
  const viewerUrl='https://console.notte.cc/static/viewer?jwt=private-live-view';
  const service=new PgeDemo({db:b.db,baseUrl:'https://pixie.test',evidenceRoot:'/tmp',browser:{acquire:async()=>({cdpUrl:'wss://server-only-cdp',viewerUrl,stop:async()=>{stopped++;}})},worker,tracing:{configured:true,start:()=>undefined,flush:async()=>undefined}});
  registerPgeDemo(app,b.db,service);
  const owner:Principal={tenantId:'tenant_demo',keyId:'owner',role:'owner',name:'Owner'};
  const token=createApiKey(b.db,'tenant_demo','viewer test owner','owner','local-viewer-test-owner').token;
  try{
    const run=service.start(owner,'acct_demo','unpaid');
    for(let i=0;i<30&&!service.viewer(owner,run.id);i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(service.viewer(owner,run.id)?.viewerUrl,viewerUrl);
    assert.equal(service.viewer({...owner,role:'client'},run.id),null);
    assert.equal(service.viewer({...owner,tenantId:'tenant_other'},run.id),null);
    assert.equal(service.viewer({...owner,accountIds:[]},run.id),null);
    const path=`/v1/personal/pge/runs/${run.id}/viewer`;
    assert.equal((await app.inject({method:'GET',url:path})).statusCode,401);
    assert.equal((await app.inject({method:'GET',url:path,headers:{authorization:`Bearer ${TOKENS.client}`}})).statusCode,403);
    const result=await app.inject({method:'GET',url:path,headers:{authorization:`Bearer ${token}`}});assert.equal(result.statusCode,200);assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.headers['referrer-policy'],'no-referrer');assert.equal(result.json().readOnlyView,true);assert.equal(result.body.includes('server-only-cdp'),false);
    const saved=JSON.stringify(service.get(owner,run.id));assert.equal(saved.includes('private-live-view'),false);assert.equal(saved.includes('server-only-cdp'),false);
    finish({type:'finished',outcome:'failed',reason:'Controlled test completion',elapsedMs:1,modelCalls:0,actions:0});
    for(let i=0;i<30&&service.viewer(owner,run.id);i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(service.viewer(owner,run.id),null);assert.equal(stopped,1);
    assert.equal((await app.inject({method:'GET',url:path,headers:{authorization:`Bearer ${token}`}})).statusCode,404);
  }finally{await service.close();await app.close();await b.shutdown();b.db.close();}
});
