import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import {NotteHandoff,registerNotteHandoffRoutes} from '../src/notte-handoff.js';
import {AccountSecrets} from '../src/account-secrets.js';
import {testApp,TOKENS} from './helpers.js';
import type {Principal} from '../src/auth.js';

const owner:Principal={tenantId:'tenant_demo',keyId:'owner',role:'owner',name:'owner'};
test('secure Notte handoff is scoped, owner-only, encrypted, and verified before completion',async()=>{
  const built=await testApp();let cap='',fixtureId='',stopped=0,verified=false;const key='ab'.repeat(32);
  const service:NotteHandoff=new NotteHandoff({db:built.db,baseUrl:'https://pixie.test',secretEncryptionKey:key,browser:{handoff:async url=>{const u=new URL(url);cap=u.searchParams.get('cap')!;fixtureId=u.pathname.split('/').at(-1)!;assert.equal(service.fixtureAllowed(fixtureId,cap),true);return {viewerUrl:'https://console.notte.cc/viewer?jwt=private-viewer',signIn:async()=>service.fixtureLogin(fixtureId,cap,'demo@pixie.test','pixie-demo-only'),verify:async()=>verified,saveProfile:async()=>'notte-profile-test',stop:async()=>{stopped++;}};}}});
  const app=Fastify({logger:false});registerNotteHandoffRoutes(app,built.db,service);
  try {
    const connection=await service.create(owner,'acct_demo');
    assert.equal(connection.state,'needs_credentials');
    assert.throws(()=>service.get({...owner,tenantId:'tenant_other'},connection.id));
    assert.throws(()=>service.get({...owner,accountIds:[]},connection.id));
    assert.throws(()=>service.fixtureMfa(connection.id,cap,'000000'));
    assert.equal(JSON.stringify(connection).includes('private-viewer'),false);
    assert.equal(JSON.stringify(connection).includes(cap),false);
    const denied=await app.inject({method:'GET',url:`/v1/personal/connections/${connection.id}/viewer`,headers:{authorization:`Bearer ${TOKENS.client}`}});assert.equal(denied.statusCode,403);
    assert.equal((await app.inject({method:'GET',url:`/v1/personal/connections/${connection.id}/viewer`})).statusCode,401);
    const rejected=await app.inject({method:'POST',url:`/v1/personal/connections/${connection.id}/credentials`,headers:{authorization:`Bearer ${TOKENS.developer}`},payload:{username:'real-user',password:'real-password',save:true}});assert.equal(rejected.statusCode,400);assert.equal(rejected.body.includes('real-password'),false);
    const before=await service.verify(owner,connection.id);assert.equal(before.connected,false);
    await service.credentials(owner,connection.id,{username:'demo@pixie.test',password:'pixie-demo-only',save:true});
    const stored=built.db.prepare('SELECT value FROM account_secrets WHERE account_id=?').all('acct_demo') as {value:string}[];
    assert.ok(stored.every(row=>row.value.startsWith('pixie:secret:v1:')));
    assert.equal(new AccountSecrets(built.db,key,true).load('tenant_demo','acct_demo').pgeDemoUsername,'demo@pixie.test');
    assert.throws(()=>service.fixtureMfa(connection.id,'wrong','000000'));
    const token=service.fixtureMfa(connection.id,cap,'000000');assert.equal(service.fixtureAuthenticated(connection.id,token),true);
    assert.equal((await service.verify(owner,connection.id)).connected,false,'server MFA alone cannot prove browser page state');
    verified=true;const done=await service.verify(owner,connection.id);assert.equal(done.connected,true);assert.equal(done.state,'connected');assert.equal(stopped,1);assert.throws(()=>service.viewer(owner,connection.id));assert.equal(service.fixtureAuthenticated(connection.id,token),false);
    assert.equal(JSON.stringify(done).includes('pixie-demo-only'),false);assert.equal(JSON.stringify(done).includes(cap),false);
  }finally{await service.close();await app.close();await built.shutdown();built.db.close();}
});

test('expiry and cancellation invalidate browser access; restart does not report pending login as connected',async()=>{
  const built=await testApp();let now=Date.now(),stops=0;
  const browser={handoff:async()=>({viewerUrl:'https://console.notte.cc/viewer?jwt=private',signIn:async()=>{},verify:async()=>true,saveProfile:async()=>'profile',stop:async()=>{stops++;}})};
  const service=new NotteHandoff({db:built.db,baseUrl:'https://pixie.test',browser,secretEncryptionKey:'cd'.repeat(32),clock:()=>now});
  try{const connection=await service.create(owner,'acct_demo');now+=600_001;assert.equal(service.get(owner,connection.id).state,'expired');assert.throws(()=>service.viewer(owner,connection.id));await service.cancel(owner,connection.id);assert.equal(stops,1);
    now=Date.now();const other=await service.create(owner,'acct_demo');const restarted=new NotteHandoff({db:built.db,baseUrl:'https://pixie.test',browser,secretEncryptionKey:'cd'.repeat(32)});assert.equal(restarted.get(owner,other.id).state,'interrupted');await restarted.close();
  }finally{await service.close();await built.shutdown();built.db.close();}
});
