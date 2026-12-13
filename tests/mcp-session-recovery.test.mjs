import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withSessionRecovery} from '../scripts/mcp-session-recovery.mjs';
test('explicit pre-execution expired session reconnects once; ambiguous failures never retry writes',async()=>{
 let calls=0,reconnections=0;
 assert.equal(await withSessionRecovery(()=>{if(++calls===1)throw Error('404: Session not found');return 'receipt';},async()=>{reconnections++;}),'receipt');
 assert.equal(calls,2);assert.equal(reconnections,1);
 for(const failure of ['500: Session not found','404: resource not found','connection lost after submission']){
   calls=0;reconnections=0;
   await assert.rejects(()=>withSessionRecovery(()=>{calls++;throw Error(failure);},async()=>{reconnections++;}));
   assert.equal(calls,1);assert.equal(reconnections,0);
 }
 calls=0;reconnections=0;
 await assert.rejects(()=>withSessionRecovery(()=>{calls++;throw Error('404: Session not found');},async()=>{reconnections++;}));
 assert.equal(calls,2);assert.equal(reconnections,1);
});
