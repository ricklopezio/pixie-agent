import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import {registerSupabaseAuth} from '../src/supabase-auth.js';
import {authenticate} from '../src/auth.js';
import {openDatabase} from '../src/db.js';
test('Supabase identities require allowlisting and are revalidated, not persisted as permanent API keys',async()=>{
 const app=Fastify();const db=openDatabase(':memory:');let authorized=true;let id='owner';
 registerSupabaseAuth(app,{url:'https://example.supabase.co',publicKey:'public',ownerId:'owner',clientIds:['client'],operatorIds:['operator'],fetcher:async()=>new Response(JSON.stringify({id}),{status:authorized?200:401})});
 app.get('/who',async(req,reply)=>{const p=authenticate(db,req);return p ?? reply.code(401).send({error:'denied'});});
 const get=()=>app.inject({url:'/who',headers:{authorization:'Bearer eyJ.fixture.signature'}});
 try {
  assert.equal((await get()).json().role,'owner');id='client';assert.equal((await get()).json().role,'client');
  id='operator';assert.equal((await get()).json().role,'operator');
  id='stranger';assert.equal((await get()).statusCode,401);id='owner';authorized=false;assert.equal((await get()).statusCode,401);
  assert.equal((db.prepare('SELECT COUNT(*) as n FROM api_keys').get() as {n:number}).n,0);
 } finally {await app.close();db.close();}
});
