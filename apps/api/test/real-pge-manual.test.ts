import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {RealPgeManualBrowser,registerRealPgeManualRoutes} from '../src/real-pge-manual.js';
import type {Principal} from '../src/auth.js';
import {testApp,TOKENS} from './helpers.js';
test('manual real PG&E browser is owner/controller scoped and persists profiles only on explicit save',async()=>{
  const b=await testApp();let stops=0;const profiles:(string|undefined)[]=[];
  const service=new RealPgeManualBrowser({db:b.db,browser:{manualPge:async profile=>{profiles.push(profile);return {viewerUrl:'https://console.notte.cc/viewer?jwt=private',saveProfile:async()=>'saved-profile',stop:async()=>{stops++;}};}}});
  const owner:Principal={tenantId:'tenant_demo',keyId:'owner',role:'owner',name:'Owner'};
  try{
    await assert.rejects(service.create({...owner,role:'client'},'acct_demo'));
    const session=await service.create(owner,'acct_demo');assert.equal(session.loginVerified,false);assert.equal(session.credentialsStored,false);assert.equal(session.paymentImplemented,false);
    assert.throws(()=>service.get({...owner,tenantId:'tenant_other'},session.id));assert.throws(()=>service.get({...owner,keyId:'other-owner'},session.id));assert.throws(()=>service.get({...owner,accountIds:[]},session.id));
    assert.equal(b.db.prepare('SELECT COUNT(*) AS n FROM pge_manual_profiles').get()!.n,0);
    assert.deepEqual(await service.save(owner,session.id),{profileSaved:true,loginVerified:false});
    await service.cancel(owner,session.id);assert.equal(stops,1);assert.throws(()=>service.get(owner,session.id));
    await service.create(owner,'acct_demo');assert.deepEqual(profiles,[undefined,'saved-profile']);
    const app=Fastify({logger:false});registerRealPgeManualRoutes(app,b.db,service);
    assert.equal((await app.inject({method:'POST',url:'/v1/personal/pge/manual-login',headers:{authorization:`Bearer ${TOKENS.client}`},payload:{accountId:'acct_demo',confirmed:true}})).statusCode,403);
    await app.close();
  }finally{await service.close();await b.shutdown();b.db.close();}
});
