import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import { initializePersonalTasks, listPersonalTasks } from "./personal-tasks.js";
import type { PgeDemo } from "./pge-demo.js";

function nextMonthAtNine(date:Date,timezone:string) {
  const formatter=new Intl.DateTimeFormat("en-US",{timeZone:timezone,year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric",second:"numeric",hourCycle:"h23"});
  const parts=(value:Date)=>Object.fromEntries(formatter.formatToParts(value).filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));
  const current=parts(date);const desired=new Date(Date.UTC(current.year!,current.month!,1,9));let candidate=desired.getTime();
  for(let i=0;i<3;i++){const p=parts(new Date(candidate));candidate+=desired.getTime()-Date.UTC(p.year!,p.month!-1,p.day!,p.hour!,p.minute!,p.second!);}
  return new Date(candidate);
}

export class PersonalWorkspace {
  constructor(private readonly db: DatabaseSync, private readonly pge?: PgeDemo) {
    initializePersonalTasks(db);
    db.exec(`CREATE TABLE IF NOT EXISTS personal_work_links(task_id TEXT PRIMARY KEY REFERENCES personal_tasks(id),account_id TEXT NOT NULL,review_run_id TEXT,payment_id TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS personal_recurrences(responsibility_id TEXT PRIMARY KEY REFERENCES personal_responsibilities(id),next_at TEXT NOT NULL,timezone TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS personal_work_events(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,at TEXT NOT NULL,event TEXT NOT NULL);`);
  }
  list(principal: Principal) {
    const payments = this.pge?.payments.list(principal) ?? [];
    const board = this.pge?.boardTasks(principal) ?? [];
    const linked = new Set<string>();
    const items = listPersonalTasks(this.db, principal).map(task => {
      const link = this.db.prepare("SELECT * FROM personal_work_links WHERE task_id=?").get(task.id) as {account_id:string;review_run_id?:string;payment_id?:string} | undefined;
      // Both the source bank task and destination merchant account must be accessible.
      const visible = link && canAccessAccount(principal, link.account_id) ? link : undefined;
      const payment = payments.find(p => p.id === visible?.payment_id);
      if (payment) linked.add(payment.id);
      const recurrence = this.db.prepare("SELECT next_at AS nextAt,timezone,enabled FROM personal_recurrences WHERE responsibility_id=?").get(task.responsibilityId);
      const personalBoard = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_board_tasks'").get() ? this.db.prepare("SELECT board_id FROM personal_board_tasks WHERE task_id=?").get(task.id) as {board_id:string}|undefined : undefined;
      return {...task, decision:task.classification, status: task.status, accountId: visible?.account_id ?? task.accountId, merchantAccountId:visible?.account_id, sourceAccountId:task.accountId,
        reviewRunId: visible?.review_run_id, paymentId:payment?.id, boardTaskId:board.find(b => b.paymentId === payment?.id)?.taskId ?? personalBoard?.board_id, recurrence,
        events:this.db.prepare("SELECT at,event FROM personal_work_events WHERE task_id=? ORDER BY at").all(task.id)};
    });
    return {items:[...items, ...payments.filter(p => !linked.has(p.id)).map(p => ({id:`payment:${p.id}`,title:"PG&E simulated payment",list:"Bills",status:this.verifiedStatus(p.id,p.state),accountId:p.account_id,paymentId:p.id,reviewRunId:p.review_run_id,synthetic:true,boardTaskId:board.find(b=>b.paymentId===p.id)?.taskId}))]};
  }
  link(principal:Principal, taskId:string, input:{accountId:string;reviewRunId?:string;paymentId?:string}) {
    const task = listPersonalTasks(this.db,principal).find(t=>t.id===taskId);
    if(task?.merchant!=="PG&E") throw new Error("This workflow supports PG&E responsibilities only");
    if (!task || !canAccessAccount(principal,input.accountId) || !this.db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(input.accountId,principal.tenantId)) throw new Error("Work item or merchant account unavailable");
    const previous = this.db.prepare("SELECT payment_id FROM personal_work_links WHERE task_id=?").get(taskId) as {payment_id?:string}|undefined;
    if (previous?.payment_id && previous.payment_id!==input.paymentId) throw new Error("A payment is already linked; preserve its audit history");
    if (input.reviewRunId) {
      const review=this.pge?.get(principal,input.reviewRunId) as {account_id?:string}|null;
      if (review?.account_id!==input.accountId) throw new Error("Review account mismatch");
    }
    if(input.paymentId) {
      const payment=this.pge?.payments.get(principal,input.paymentId);
      if(payment?.account_id!==input.accountId || (input.reviewRunId && payment.review_run_id!==input.reviewRunId)) throw new Error("Payment account mismatch");
    }
    this.db.prepare("INSERT INTO personal_work_links VALUES (?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET account_id=excluded.account_id,review_run_id=excluded.review_run_id,payment_id=excluded.payment_id").run(taskId,input.accountId,input.reviewRunId??null,input.paymentId??null);
    this.event(taskId,"Merchant workflow linked explicitly by owner");
    return this.list(principal).items.find(t=>t.id===taskId);
  }
  recurring(principal:Principal,taskId:string,timezone:string) {
    const task=listPersonalTasks(this.db,principal).find(t=>t.id===taskId);
    if(!task) throw new Error("Task unavailable");
    try {new Intl.DateTimeFormat("en-US",{timeZone:timezone}).format();} catch {throw new Error("Invalid timezone");}
    const next=nextMonthAtNine(new Date(),timezone);
    this.db.prepare("INSERT INTO personal_recurrences VALUES (?,?,?,1) ON CONFLICT(responsibility_id) DO UPDATE SET next_at=excluded.next_at,timezone=excluded.timezone,enabled=1").run(task.responsibilityId,next.toISOString(),timezone);
    this.event(taskId,"Monthly tracking enabled; future payments require separate approval");
    return {nextAt:next.toISOString(),timezone,paymentAuthorized:false};
  }
  tick(now=new Date()) {
    const rows=this.db.prepare("SELECT r.*,p.tenant_id,p.account_id,p.merchant FROM personal_recurrences r JOIN personal_responsibilities p ON p.id=r.responsibility_id WHERE r.enabled=1 AND r.next_at<=?").all(now.toISOString()) as {responsibility_id:string;next_at:string;timezone:string;merchant:string;tenant_id:string}[];
    for(const row of rows) {
      const dateParts=new Intl.DateTimeFormat("en-US",{timeZone:row.timezone,year:"numeric",month:"2-digit"}).formatToParts(new Date(row.next_at));
      const period=`${dateParts.find(p=>p.type==='year')!.value}-${dateParts.find(p=>p.type==='month')!.value}`; const id=randomUUID();
      this.db.prepare("INSERT OR IGNORE INTO personal_tasks VALUES (?,?,?,?,?,?,?,?)").run(id,row.tenant_id,row.responsibility_id,period,`Check current ${row.merchant} bill and payment status`,"next_action","[]",now.toISOString());
      const next=nextMonthAtNine(new Date(row.next_at),row.timezone);
      this.db.prepare("UPDATE personal_recurrences SET next_at=? WHERE responsibility_id=?").run(next.toISOString(),row.responsibility_id);
    }
  }
  private verifiedStatus(id:string,state:string) {
    if(state!=="paid")return state;
    const run=this.db.prepare("SELECT r.state,r.result FROM pge_payment_attempts a JOIN pge_partner_runs r ON r.id=a.run_id WHERE a.intent_id=? ORDER BY a.rowid DESC LIMIT 1").get(id) as {state:string;result:string|null}|undefined;
    return run?.state==="completed" && run.result && JSON.parse(run.result).verified===true ? "paid" : "needs_review";
  }
  private event(taskId:string,event:string) {this.db.prepare("INSERT INTO personal_work_events VALUES (?,?,?,?)").run(randomUUID(),taskId,new Date().toISOString(),event);}
}
export function registerWorkspace(app:FastifyInstance,db:DatabaseSync,workspace:PersonalWorkspace) {
  app.get("/v1/personal/workspace",{preHandler:requireRole(db,"any")},async req=>workspace.list(req.principal));
  app.post<{Params:{id:string}}>("/v1/personal/workspace/:id/link",{preHandler:requireRole(db,"developer")},async(req,reply)=>{
    const input=z.object({accountId:z.string().min(1),reviewRunId:z.string().uuid().optional(),paymentId:z.string().uuid().optional()}).strict().safeParse(req.body);
    if(!input.success)return reply.code(400).send({error:"Choose an account and explicit workflow references"});
    try{return workspace.link(req.principal,req.params.id,input.data);}catch{return reply.code(409).send({error:"Task/workflow references unavailable or inconsistent"});}
  });
  app.post<{Params:{id:string}}>("/v1/personal/workspace/:id/recurring",{preHandler:requireRole(db,"developer")},async(req,reply)=>{
    const input=z.object({confirmed:z.literal(true),timezone:z.string().min(1).max(100)}).strict().safeParse(req.body);
    if(!input.success)return reply.code(400).send({error:"Confirm monthly tracking and timezone"});
    try{return workspace.recurring(req.principal,req.params.id,input.data.timezone);}catch{return reply.code(404).send({error:"Task or timezone unavailable"});}
  });
}
