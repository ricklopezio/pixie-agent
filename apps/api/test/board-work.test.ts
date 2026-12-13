import { test } from "node:test";
import assert from "node:assert/strict";
import type { Board } from "@vercel/board";
import { BoardWork } from "../src/board-work.js";
import { PgeDemo } from "../src/pge-demo.js";
import { testApp } from "./helpers.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
const principal = {keyId:"owner",tenantId:"tenant_demo",role:"owner" as const,name:"Owner"};
function fakeBoard() {
  let state="ready"; let blocked: {kind: string} | null=null; let created=0; let claims=0; let failReplies=false;
  const posts=new Map<string,string>();
  const task=()=>({id:"board-task-1",task:{state,blocked}});
  const handle={
    tasks:{create:async()=>{created++;return {task:task()};},block:async(_id:string,_reason:string,opts:{kind:string})=>{state="blocked";blocked={kind:opts.kind};return task();},unblock:async()=>{state="ready";blocked=null;return task();},cancel:async()=>{state="canceled";return task();},claim:async()=>{if(state!=="ready")throw new Error("not ready");state="claimed";claims++;return {task:task(),epoch:claims,renew:async()=>undefined,release:async()=>{state="ready";},complete:async()=>{state="completed";return task();},block:async(_reason:string,opts:{kind:string})=>{state="blocked";blocked={kind:opts.kind};return task();}};}},
    reply:async(_id:string,input:{text:string;id:string})=>{if(failReplies)throw new Error("offline");posts.set(input.id,input.text);return task();},thread:async()=>({message:task()})
  };
  return {handle:handle as unknown as Board,posts,get state(){return state;},get created(){return created;},get claims(){return claims;},setOffline(value:boolean){failReplies=value;}};
}

test("Board task lifecycle is durable, scoped, and cannot complete without checked payment evidence",async()=>{
  const built=await testApp();const fake=fakeBoard();const board=new BoardWork({db:built.db,team:"fixture",channel:"private-demo",baseUrl:"https://pixie.example",handle:fake.handle});
  const service=new PgeDemo({db:built.db,baseUrl:"https://pixie.example",evidenceRoot:tmpdir(),tracing:{configured:true,start:()=>undefined,flush:async()=>undefined},boardWork:board});
  try{
    const review=randomUUID();built.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,result,created_at) VALUES (?,'tenant_demo','acct_demo','unpaid','completed',?,?)").run(review,JSON.stringify({verified:true,synthetic:true,facts:{"Amount due":"$192.18","Due date":"2026-12-20",Autopay:"Disabled","Payment status":"Not scheduled"}}),new Date().toISOString());
    const intent=service.payments.prepare(principal,review,20000);await board.flush();assert.equal(fake.state,"blocked");assert.equal(fake.created,1);
    assert.deepEqual(board.list({...principal,tenantId:"tenant_other"}),[]);assert.deepEqual(board.list({...principal,accountIds:[]}),[]);
    await assert.rejects(()=>board.beforeRun(intent.id));
    service.payments.approve(principal,intent.id,{amountCents:19218,limitCents:20000,funding:"Demo checking 0000",confirmed:true});await board.flush();assert.equal(fake.state,"ready");
    service.payments.begin(principal,intent.id,randomUUID());
    await board.beforeRun(intent.id);assert.equal(fake.state,"claimed");
    service.payments.recordOutcome(intent.id,"execution_needs_review");await board.flush();assert.equal(fake.state,"blocked");
    service.payments.recordOutcome(intent.id,"execution_verified");await assert.rejects(()=>board.flush());assert.notEqual(fake.state,"completed");
    assert.equal((built.db.prepare("SELECT COUNT(*) AS count FROM pixie_board_outbox WHERE state='pending'").get() as {count:number}).count,1);
    assert.ok([...fake.posts.values()].every(text=>!text.includes("19218")&&!text.includes("token_hash")&&!text.includes("approval_hash")));
  }finally{await service.close();await built.shutdown();built.db.close();}
});

test("Board outbox retries a failed post without creating another task or bypassing approval",async()=>{
  const built=await testApp();const fake=fakeBoard();const board=new BoardWork({db:built.db,team:"fixture",channel:"private-demo",baseUrl:"https://pixie.example",handle:fake.handle});
  const service=new PgeDemo({db:built.db,baseUrl:"https://pixie.example",evidenceRoot:tmpdir(),tracing:{configured:true,start:()=>undefined,flush:async()=>undefined},boardWork:board});
  try{
    const review=randomUUID();built.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,result,created_at) VALUES (?,'tenant_demo','acct_demo','unpaid','completed',?,?)").run(review,JSON.stringify({verified:true,synthetic:true,facts:{"Amount due":"$192.18","Due date":"2026-12-20",Autopay:"Disabled","Payment status":"Not scheduled"}}),new Date().toISOString());
    fake.setOffline(true);const intent=service.payments.prepare(principal,review,20000);await assert.rejects(()=>board.flush());
    fake.setOffline(false);await board.flush();await board.flush();assert.equal(fake.created,1);assert.equal(fake.posts.size,1);assert.equal(service.payments.get(principal,intent.id).state,"awaiting_approval");
  }finally{await service.close();await built.shutdown();built.db.close();}
});
