import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import {createApiKey,type Principal} from '../src/auth.js';
import {connectGraph,markMcpIntegrationVerified,recordMcpClientSeen,recordMcpToolCall,registerConnectRoutes} from '../src/connect-activity.js';
import {testApp,TOKENS} from './helpers.js';

const owner:Principal={tenantId:'tenant_demo',keyId:'private-owner-id',role:'owner',name:'Owner'};
const first:Principal={tenantId:'tenant_demo',keyId:'private-key-one',role:'client',name:'First',accountIds:[]};
const second:Principal={tenantId:'tenant_demo',keyId:'private-key-two',role:'client',name:'Second'};
const other:Principal={tenantId:'tenant_other',keyId:'private-key-one',role:'client',name:'Other'};
const tools=()=>[{name:'get_personal_workspace',description:'Read shared work',category:'workspace'},{name:'review_pge_demo',description:'Review a synthetic bill',category:'browser'}];

test('Connect graph records actual calls with key/tenant scope, unknown metadata and no historical inference',async()=>{
  const b=await testApp();
  try{
    const initial=connectGraph(b.db,owner,{tools});assert.equal(initial.totals.calls,0);assert.equal(initial.nodes.filter(node=>node.status==='observed').length,0);assert.equal(initial.history.includesEarlierCalls,false);assert.equal(initial.nodes.filter(node=>node.kind==='tool').length,2);
    const at=new Date().toISOString();
    recordMcpClientSeen(b.db,first,{clientName:'Codex Desktop',at});
    const seen=connectGraph(b.db,first,{tools});const seenNode=seen.nodes.find(node=>node.label==='Codex Desktop')!;assert.equal(seenNode.callCount,0);assert.equal(seenNode.status,'observed');assert.equal('identitySource' in seenNode&&seenNode.identitySource,'client_reported');
    recordMcpToolCall(b.db,first,{toolName:'get_personal_workspace',clientName:'Codex Desktop',outcome:'succeeded',at,durationMs:123});
    recordMcpToolCall(b.db,second,{toolName:'review_pge_demo',clientName:'Claude Desktop',outcome:'failed',durationMs:77});
    recordMcpToolCall(b.db,other,{toolName:'review_pge_demo',clientName:'Other private client',outcome:'succeeded'});
    const mine=connectGraph(b.db,first,{tools});assert.equal(mine.scope,'key');assert.equal(mine.totals.calls,1);assert.equal(mine.totals.failed,0);assert.equal(mine.nodes.some(node=>node.label==='Claude Desktop'),false);assert.equal(mine.nodes.some(node=>node.label==='Other private client'),false);assert.equal(mine.nodes.find(node=>'toolName' in node&&node.toolName==='get_personal_workspace')!.callCount,1);assert.equal(mine.nodes.find(node=>'toolName' in node&&node.toolName==='review_pge_demo')!.callCount,0);
    const aggregate=connectGraph(b.db,owner,{tools});assert.equal(aggregate.scope,'tenant');assert.equal(aggregate.totals.calls,2);assert.equal(aggregate.totals.succeeded,1);assert.equal(aggregate.totals.failed,1);assert.equal(JSON.stringify(aggregate).includes('private-key-one'),false);assert.equal(JSON.stringify(aggregate).includes('Other private client'),false);
    const observed=aggregate.nodes.find(node=>node.label==='Codex Desktop')!;assert.deepEqual(observed.durationMs,{total:123,average:123,samples:1});
    const developer=connectGraph(b.db,{...first,role:'developer'},{tools});assert.equal(developer.scope,'key');assert.equal(developer.totals.calls,1);
  }finally{await b.shutdown();b.db.close();}
});

test('Verified integrations are owner-recorded per tenant, distinct from reported identity and usage',async()=>{
  const b=await testApp();
  try{
    assert.throws(()=>markMcpIntegrationVerified(b.db,first,{name:'Claude',source:'verified_setup'}));
    markMcpIntegrationVerified(b.db,owner,{name:'Claude',source:'verified_setup'});
    markMcpIntegrationVerified(b.db,owner,{name:'Codex',source:'verified_setup'});
    const own=connectGraph(b.db,owner,{tools});const verified=own.nodes.filter(node=>node.status==='verified_setup');assert.equal(verified.length,2);assert.ok(verified.every(node=>node.callCount===null&&node.lastUsedAt===null));assert.equal(own.totals.calls,0);
    const foreign=connectGraph(b.db,other,{tools});assert.equal(foreign.nodes.some(node=>node.status==='verified_setup'),false);
    recordMcpToolCall(b.db,first,{toolName:'get_personal_workspace',clientName:'Claude',outcome:'succeeded'});
    const withReported=connectGraph(b.db,owner,{tools});assert.equal(withReported.nodes.filter(node=>node.label==='Claude').length,2,'reported identity does not establish an authenticated match to setup attestation');
    assert.ok(withReported.nodes.filter(node=>node.status==='verified_setup').every(node=>node.callCount===null));
  }finally{await b.shutdown();b.db.close();}
});

test('Activity drops suspicious client names and ignores arguments/results while retaining actual tool counts',async()=>{
  const b=await testApp();
  try{
    recordMcpToolCall(b.db,first,{toolName:'get_personal_workspace',clientName:'Bearer gw_client_do_not_retain_this_key',outcome:'succeeded',durationMs:NaN,...{arguments:{password:'never-store-password'},result:{private:'never-store-result'}}});
    recordMcpToolCall(b.db,first,{toolName:'retired_tool',clientName:'https://private.example/login?token=hidden',outcome:'failed',durationMs:-2});
    const graph=connectGraph(b.db,owner,{tools});const serialized=JSON.stringify(graph);assert.equal(graph.totals.calls,2);for(const value of ['do_not_retain','never-store-password','never-store-result','private.example','private-key-one'])assert.equal(serialized.includes(value),false);
    const stored=JSON.stringify(b.db.prepare('SELECT * FROM mcp_connect_calls').all());assert.equal(stored.includes('never-store'),false);assert.equal(stored.includes('gw_client'),false);
    const unknown=graph.nodes.find(node=>node.label==='Unidentified MCP client')!;assert.equal(unknown.callCount,2);assert.equal(unknown.durationMs,null);
    const retired=graph.nodes.find(node=>'toolName' in node&&node.toolName==='retired_tool')!;assert.equal('available' in retired&&retired.available,false);assert.equal(retired.callCount,1);
    assert.throws(()=>recordMcpToolCall(b.db,first,{toolName:'https://secret.example/token',outcome:'succeeded'}));
  }finally{await b.shutdown();b.db.close();}
});

test('Connect routes require authentication and setup confirmation is owner-only',async()=>{
  const b=await testApp(),app=Fastify({logger:false});registerConnectRoutes(app,b.db,{tools});
  const ownerKey=createApiKey(b.db,'tenant_demo','test owner','owner','local-test-owner');
  try{
    assert.equal((await app.inject({method:'GET',url:'/v1/personal/connect'})).statusCode,401);
    const headers={authorization:`Bearer ${TOKENS.client}`};const graph=await app.inject({method:'GET',url:'/v1/personal/connect',headers});assert.equal(graph.statusCode,200);assert.equal(graph.headers['cache-control'],'no-store');assert.equal(graph.json().scope,'key');
    assert.equal((await app.inject({method:'POST',url:'/v1/personal/connect/integrations',headers,payload:{name:'Claude',confirmed:true}})).statusCode,403);
    const auth={authorization:`Bearer ${ownerKey.token}`};assert.equal((await app.inject({method:'POST',url:'/v1/personal/connect/integrations',headers:auth,payload:{name:'Claude'}})).statusCode,400);
    assert.equal((await app.inject({method:'POST',url:'/v1/personal/connect/integrations',headers:auth,payload:{name:'Claude',confirmed:true}})).statusCode,200);
    assert.equal((await app.inject({method:'GET',url:'/v1/personal/connect',headers:auth})).json().nodes.some((node:{status:string})=>node.status==='verified_setup'),true);
  }finally{await app.close();await b.shutdown();b.db.close();}
});
