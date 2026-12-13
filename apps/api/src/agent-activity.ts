import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { AutomationDefinition } from "@gateway/definition";
import { canAccessAccount,requireRole,type Principal } from "./auth.js";
import { pgeDefinition,pgeLiveDefinition,type PgeDemo } from "./pge-demo.js";
import { paymentDefinition } from "./pge-payment-definition.js";

/** Publish the typed contract, never its credential-bearing runtime URL or bound inputs. */
export function publicWorkflow(definition:AutomationDefinition) {
  const {startUrl: _startUrl,...contract}=definition;
  void _startUrl;
  return {...contract,inputSchema:{type:"object",properties:Object.fromEntries(definition.inputs.map(input=>[input.name,{type:input.type==="date"?"string":input.type,description:`Bound to ${input.binding?.checkpointId??"workflow"}`}]))},urlRedacted:true};
}
const exists=(db:DatabaseSync,name:string)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name));
export function agentCatalog(db:DatabaseSync,principal:Principal,base:string) {
  const runs=exists(db,"pge_partner_runs") ? (db.prepare("SELECT account_id,scenario FROM pge_partner_runs WHERE tenant_id=?").all(principal.tenantId) as {account_id:string;scenario:string}[]).filter(r=>canAccessAccount(principal,r.account_id)) : [];
  const contracts=[pgeLiveDefinition(base,"unpaid"),pgeDefinition(base,"unpaid"),paymentDefinition(base,"catalog","redacted",1),paymentDefinition(base,"catalog","redacted",2)];
  return {automations:contracts.map(definition=>({...publicWorkflow(definition),synthetic:true,implementation:"canonical typed worker contract",runCount:runs.filter(run=>definition.effect==="write"?run.scenario===`payment:v${definition.id.endsWith('1')?1:2}`:!run.scenario.startsWith("payment:")).length,runCountScope:definition.effect==="read"?"All read reviews; historical engine is recorded per run":"This skill version"}))};
}
export function personalActivity(db:DatabaseSync,principal:Principal) {
  const events:Record<string,unknown>[]=[];
  if(exists(db,"pge_partner_events")) {
    const rows=db.prepare("SELECT e.rowid AS event_id,e.run_id,e.at,e.data,r.account_id,r.state,r.trace_id FROM pge_partner_events e JOIN pge_partner_runs r ON r.id=e.run_id WHERE r.tenant_id=? ORDER BY e.rowid DESC LIMIT 1500").all(principal.tenantId) as {event_id:number;run_id:string;at:string;data:string;account_id:string;state:string;trace_id:string|null}[];
    for(const row of rows.filter(row=>canAccessAccount(principal,row.account_id))) {const data=JSON.parse(row.data);if(data.type==="definition_snapshot")continue;events.push({id:`run-${row.event_id}`,runId:row.run_id,at:row.at,type:data.type,name:data.name??data.type,state:row.state,accountId:row.account_id,traceId:row.trace_id,data});}
  }
  if(exists(db,"pge_payment_audit")) {
    const rows=db.prepare("SELECT a.rowid AS event_id,a.at,a.event,p.account_id,p.state,p.id FROM pge_payment_audit a JOIN pge_payment_intents p ON p.id=a.intent_id WHERE p.tenant_id=? ORDER BY a.rowid DESC LIMIT 300").all(principal.tenantId) as {event_id:number;at:string;event:string;account_id:string;state:string;id:string}[];
    for(const row of rows.filter(row=>canAccessAccount(principal,row.account_id)))events.push({id:`payment-${row.event_id}`,at:row.at,type:"payment_audit",name:row.event,state:row.state,accountId:row.account_id,paymentId:row.id});
  }
  if(exists(db,"personal_task_classifications")) {
    const rows=db.prepare("SELECT t.id,t.created_at,r.account_id,c.decision FROM personal_task_classifications c JOIN personal_tasks t ON t.id=c.task_id JOIN personal_responsibilities r ON r.id=t.responsibility_id WHERE t.tenant_id=?").all(principal.tenantId) as {id:string;created_at:string;account_id:string;decision:string}[];
    for(const row of rows.filter(row=>canAccessAccount(principal,row.account_id)))events.push({id:`classification-${row.id}`,at:row.created_at,type:"list_classification",name:"Jev list classification",accountId:row.account_id,taskId:row.id,data:JSON.parse(row.decision)});
  }
  return {events:events.sort((a,b)=>String(b.at).localeCompare(String(a.at))).slice(0,1000)};
}
export function registerAgentActivity(app:FastifyInstance,db:DatabaseSync,base:string,_service?:PgeDemo) {
  const auth={preHandler:requireRole(db,"any")};
  app.get("/v1/personal/automations",auth,async req=>agentCatalog(db,req.principal,base));
  app.get("/v1/personal/activity",auth,async req=>personalActivity(db,req.principal));
}
