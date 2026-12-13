import { randomBytes, randomUUID, createHash, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import { AccountSecrets } from "./account-secrets.js";
import type { NotteBrowser } from "./partner-browser.js";

type Lease = Awaited<ReturnType<NotteBrowser["handoff"]>>;
type Row = { id: string; tenant_id: string; account_id: string; state: string; expires_at: string; profile_id: string | null; created_at: string; verified_at: string | null };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const DEMO_USER = "demo@pixie.test", DEMO_PASSWORD = "pixie-demo-only";

/** Simulator-only login lifecycle. Owner auth gates all credential/viewer operations. */
export class NotteHandoff {
  private openingCaps = new Map<string,string>();
  private active = new Map<string, { lease: Lease; cap: string; credentialsAccepted: boolean; loggedIn: boolean; browserToken?: string; timer: ReturnType<typeof setTimeout>; busy: boolean }>();
  constructor(private options: { db: DatabaseSync; baseUrl: string; browser: Pick<NotteBrowser, "handoff">; secretEncryptionKey: string; clock?: () => number }) {
    if (!/^[a-f0-9]{64}$/i.test(options.secretEncryptionKey)) throw new Error("Encrypted secret storage is required for login handoff");
    options.db.exec(`CREATE TABLE IF NOT EXISTS notte_handoffs (id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,account_id TEXT NOT NULL,state TEXT NOT NULL,expires_at TEXT NOT NULL,profile_id TEXT,created_at TEXT NOT NULL,verified_at TEXT);
      CREATE TABLE IF NOT EXISTS notte_handoff_audit (id INTEGER PRIMARY KEY, handoff_id TEXT NOT NULL,at TEXT NOT NULL,event TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notte_account_profiles (tenant_id TEXT NOT NULL,account_id TEXT NOT NULL,profile_id TEXT NOT NULL,PRIMARY KEY(tenant_id,account_id));`);
    // An expired process must not claim a browser or verified login survived restart.
    options.db.prepare("UPDATE notte_handoffs SET state='interrupted' WHERE state IN ('needs_credentials','needs_verification','opening')").run();
  }
  private now() { return this.options.clock?.() ?? Date.now(); }
  private audit(id: string, event: string) { this.options.db.prepare("INSERT INTO notte_handoff_audit(handoff_id,at,event) VALUES (?,?,?)").run(id,new Date(this.now()).toISOString(),event); }
  private row(principal: Principal, id: string) {
    const row = this.options.db.prepare("SELECT * FROM notte_handoffs WHERE id=? AND tenant_id=?").get(id,principal.tenantId) as Row | undefined;
    if (!row || !canAccessAccount(principal,row.account_id)) throw new Error("Handoff unavailable");
    return row;
  }
  private live(principal: Principal, id: string) {
    const row = this.row(principal,id), active = this.active.get(id);
    if (!active || Date.parse(row.expires_at) <= this.now() || !["needs_credentials","needs_verification"].includes(row.state)) throw new Error("Handoff expired or no longer active");
    if (active.busy) throw new Error("Handoff operation already in progress");
    return {row,active};
  }
  async create(principal: Principal, accountId: string) {
    if (!canAccessAccount(principal,accountId) || !this.options.db.prepare("SELECT 1 FROM accounts WHERE id=? AND tenant_id=?").get(accountId,principal.tenantId)) throw new Error("Account unavailable");
    if (this.options.db.prepare("SELECT 1 FROM notte_handoffs WHERE tenant_id=? AND account_id=? AND state IN ('opening','needs_credentials','needs_verification') AND expires_at>?").get(principal.tenantId,accountId,new Date(this.now()).toISOString())) throw new Error("Account already has an active login");
    const id=randomUUID(), cap=randomBytes(32).toString("base64url"), createdAt=new Date(this.now()).toISOString(), expiresAt=new Date(this.now()+10*60_000).toISOString();
    const profile = this.options.db.prepare("SELECT profile_id FROM notte_account_profiles WHERE tenant_id=? AND account_id=?").get(principal.tenantId,accountId) as {profile_id:string}|undefined;
    this.options.db.prepare("INSERT INTO notte_handoffs VALUES (?,?,?,'opening',?,?,?,NULL)").run(id,principal.tenantId,accountId,expiresAt,profile?.profile_id ?? null,createdAt);
    this.audit(id,"requested_simulator_login");
    this.openingCaps.set(id,cap);
    try {
      const lease = await this.options.browser.handoff(`${new URL(this.options.baseUrl).origin}/demo/pge-login/${id}?cap=${cap}`,profile?.profile_id);
      const timer = setTimeout(()=>void this.stop(id,"expired"),10*60_000); timer.unref();
      this.active.set(id,{lease,cap,credentialsAccepted:false,loggedIn:false,timer,busy:false});
      this.openingCaps.delete(id);
      this.options.db.prepare("UPDATE notte_handoffs SET state='needs_credentials' WHERE id=?").run(id);
      this.audit(id,"notte_browser_opened");
      return this.get(principal,id);
    } catch { this.openingCaps.delete(id); this.options.db.prepare("UPDATE notte_handoffs SET state='failed' WHERE id=?").run(id); this.audit(id,"browser_unavailable"); throw new Error("Login browser unavailable"); }
  }
  get(principal: Principal,id: string) {
    const row=this.row(principal,id);
    return {id:row.id,accountId:row.account_id,state:Date.parse(row.expires_at)<=this.now() && ["needs_credentials","needs_verification"].includes(row.state)?"expired":row.state,expiresAt:row.expires_at,verifiedAt:row.verified_at,synthetic:true,realAccountConnected:false,
      handoffUrl:`${this.options.baseUrl.replace(/\/$/,"")}/#/connect/${id}`,
      audit:this.options.db.prepare("SELECT at,event FROM notte_handoff_audit WHERE handoff_id=? ORDER BY id").all(id)};
  }
  list(principal: Principal) {
    return (this.options.db.prepare("SELECT id FROM notte_handoffs WHERE tenant_id=? ORDER BY created_at DESC LIMIT 50").all(principal.tenantId) as {id:string}[]).filter(({id})=>{try{this.row(principal,id);return true;}catch{return false;}}).map(({id})=>this.get(principal,id));
  }
  viewer(principal: Principal,id: string) {
    const {active}=this.live(principal,id);
    this.audit(id,"owner_opened_interactive_takeover");
    return {viewerUrl:active.lease.viewerUrl,automationPaused:true,synthetic:true};
  }
  async credentials(principal: Principal,id: string,input:{username:string;password:string;save:boolean}) {
    const {row,active}=this.live(principal,id);
    if (!['owner','developer'].includes(principal.role)) throw new Error("Owner login required");
    if (row.state!=="needs_credentials") throw new Error("Credentials already submitted; use browser takeover");
    if (input.username!==DEMO_USER || input.password!==DEMO_PASSWORD) throw new Error("Only the displayed synthetic demo credentials are accepted; never enter real credentials");
    active.busy=true;
    try {
      if (input.save) { new AccountSecrets(this.options.db,this.options.secretEncryptionKey,true).store(row.tenant_id,row.account_id,{pgeDemoUsername:input.username,pgeDemoPassword:input.password}); this.audit(id,"synthetic_credentials_saved_encrypted"); }
      await active.lease.signIn();
      this.options.db.prepare("UPDATE notte_handoffs SET state='needs_verification' WHERE id=?").run(id);
      this.audit(id,"synthetic_login_submitted_mfa_required");
      return this.get(principal,id);
    } finally { active.busy=false; }
  }
  async verify(principal: Principal,id: string) {
    const {row,active}=this.live(principal,id);
    active.busy=true;
    try {
      if (!active.loggedIn || !await active.lease.verify()) { this.audit(id,"authentication_not_verified"); return {...this.get(principal,id),connected:false}; }
      const profileId=await active.lease.saveProfile();
      this.options.db.prepare("INSERT INTO notte_account_profiles VALUES (?,?,?) ON CONFLICT(tenant_id,account_id) DO UPDATE SET profile_id=excluded.profile_id").run(row.tenant_id,row.account_id,profileId);
      this.options.db.prepare("UPDATE notte_handoffs SET profile_id=?,verified_at=? WHERE id=?").run(profileId,new Date(this.now()).toISOString(),id);
      this.audit(id,"browser_and_server_authentication_verified");
      await this.stop(id,"connected");
      return {...this.get(principal,id),connected:true};
    } finally { active.busy=false; }
  }
  async cancel(principal: Principal,id:string) { this.row(principal,id); await this.stop(id,"cancelled"); return this.get(principal,id); }
  private async stop(id:string,state:string) {
    const active=this.active.get(id);
    if (active) {clearTimeout(active.timer);this.active.delete(id);try{await active.lease.stop();}catch{state="cleanup_failed";} }
    this.options.db.prepare("UPDATE notte_handoffs SET state=? WHERE id=?").run(state,id);this.audit(id,state);
  }
  async close() { await Promise.all([...this.active.keys()].map(id=>this.stop(id,"interrupted"))); }
  fixtureAllowed(id:string,cap:string) { const expected=this.active.get(id)?.cap??this.openingCaps.get(id); const row=this.options.db.prepare('SELECT expires_at FROM notte_handoffs WHERE id=?').get(id) as {expires_at:string}|undefined; return Boolean(row && Date.parse(row.expires_at)>this.now() && expected && cap.length===expected.length && timingSafeEqual(Buffer.from(cap),Buffer.from(expected))); }
  fixtureLogin(id:string,cap:string,username:string,password:string) { if (!this.fixtureAllowed(id,cap)||!this.active.has(id)||username!==DEMO_USER||password!==DEMO_PASSWORD) throw new Error("Synthetic login rejected"); this.active.get(id)!.credentialsAccepted=true; this.audit(id,"simulator_credentials_verified"); }
  fixtureMfa(id:string,cap:string,code:string) { if (!this.fixtureAllowed(id,cap)||!this.active.get(id)?.credentialsAccepted||code!=="000000") throw new Error("Synthetic verification rejected");const active=this.active.get(id)!;active.loggedIn=true;active.browserToken=randomBytes(32).toString("base64url");this.audit(id,"simulator_mfa_verified");return active.browserToken; }
  fixtureAuthenticated(id:string,token:string) { const active=this.active.get(id);return Boolean(active?.browserToken&&this.fixtureAllowed(id,active.cap)&&digest(token)===digest(active.browserToken)); }
}

export function registerNotteHandoffRoutes(app:FastifyInstance,db:DatabaseSync,service:NotteHandoff) {
  const owner=requireRole(db,"developer"), any=requireRole(db,"any");
  app.get('/v1/personal/connections',{preHandler:any},async req=>({connections:service.list(req.principal)}));
  app.post('/v1/personal/connections',{preHandler:any},async(req,reply)=>{const body=z.object({accountId:z.string().min(1)}).strict().safeParse(req.body);if(!body.success)return reply.code(400).send({error:'Account required'});try{return await service.create(req.principal,body.data.accountId);}catch{return reply.code(409).send({error:'Login could not start; check account access and active handoffs'});}});
  app.get<{Params:{id:string}}>('/v1/personal/connections/:id',{preHandler:any},async(req,reply)=>{try{return service.get(req.principal,req.params.id);}catch{return reply.code(404).send({error:'Handoff unavailable'});}});
  app.get<{Params:{id:string}}>('/v1/personal/connections/:id/viewer',{preHandler:owner},async(req,reply)=>{reply.header('cache-control','no-store');try{return service.viewer(req.principal,req.params.id);}catch{return reply.code(404).send({error:'Active handoff unavailable'});}});
  app.post<{Params:{id:string}}>('/v1/personal/connections/:id/credentials',{preHandler:owner,bodyLimit:4096},async(req,reply)=>{const body=z.object({username:z.literal(DEMO_USER),password:z.literal(DEMO_PASSWORD),save:z.boolean()}).strict().safeParse(req.body);if(!body.success)return reply.code(400).send({error:'Use synthetic demo credentials only'});try{return await service.credentials(req.principal,req.params.id,body.data);}catch{return reply.code(409).send({error:'Login submission unavailable; inspect handoff state'});}});
  app.post<{Params:{id:string}}>('/v1/personal/connections/:id/verify',{preHandler:owner},async(req,reply)=>{try{return await service.verify(req.principal,req.params.id);}catch{return reply.code(409).send({error:'Authentication could not be verified'});}});
  app.post<{Params:{id:string}}>('/v1/personal/connections/:id/cancel',{preHandler:owner},async(req,reply)=>{try{return await service.cancel(req.principal,req.params.id);}catch{return reply.code(404).send({error:'Handoff unavailable'});}});
  app.get<{Params:{id:string};Querystring:{cap?:string}}>('/demo/pge-login/:id',async(req,reply)=>{if(!service.fixtureAllowed(req.params.id,req.query.cap??''))return reply.code(404).send();reply.header('cache-control','no-store').header('referrer-policy','no-referrer');return reply.type('text/html; charset=utf-8').send(loginFixture(req.params.id,req.query.cap!));});
  app.post<{Params:{id:string}}>('/demo/pge-login/:id/session',async(req,reply)=>{const body=z.object({cap:z.string(),username:z.string(),password:z.string()}).strict().safeParse(req.body);try{if(!body.success)throw new Error();service.fixtureLogin(req.params.id,body.data.cap,body.data.username,body.data.password);return {mfaRequired:true};}catch{return reply.code(403).send({error:'Synthetic login rejected'});}});
  app.post<{Params:{id:string}}>('/demo/pge-login/:id/mfa',async(req,reply)=>{const body=z.object({cap:z.string(),code:z.string()}).strict().safeParse(req.body);try{if(!body.success)throw new Error();const token=service.fixtureMfa(req.params.id,body.data.cap,body.data.code);reply.header('set-cookie',`pixie_demo_login=${token}; HttpOnly; SameSite=Strict; Path=/demo/pge-login/${req.params.id}; Max-Age=600; Secure`);return {verified:true};}catch{return reply.code(403).send({error:'Synthetic verification rejected'});}});
  app.get<{Params:{id:string}}>('/demo/pge-login/:id/bill',async(req,reply)=>{const token=req.headers.cookie?.match(/(?:^|;\s*)pixie_demo_login=([^;]+)/)?.[1]??'';if(!service.fixtureAuthenticated(req.params.id,token))return reply.code(403).send();return reply.header('cache-control','no-store').type('text/html; charset=utf-8').send('<!doctype html><html><body><main data-pixie-authenticated="true"><h1>Synthetic PG&amp;E account connected</h1><p>Amount due: $192.18 · Due December 20, 2026</p><p>No real account. No payment controls.</p></main></body></html>');});
}

function loginFixture(id:string,cap:string) {
  return `<!doctype html><html><head><meta name="referrer" content="no-referrer"><title>Pixie synthetic login</title></head><body><main><h1>Synthetic PG&amp;E login</h1><p>Demo only. Never enter real credentials. Use demo@pixie.test / pixie-demo-only.</p><form id="form"><label>Username <input id="username" autocomplete="off"></label><label>Password <input id="password" type="password" autocomplete="off"></label><button id="login">Sign in to demo</button></form><form id="mfa" hidden><label>Demo MFA code (000000)<input id="code" inputmode="numeric" autocomplete="off"></label><button>Verify demo code</button></form><p id="status" role="status"></p></main><script>const cap=${JSON.stringify(cap)},root=${JSON.stringify(`/demo/pge-login/${id}`)};document.querySelector('#form').onsubmit=async e=>{e.preventDefault();const r=await fetch(root+'/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cap,username:document.querySelector('#username').value,password:document.querySelector('#password').value})});if(r.ok){document.querySelector('#form').hidden=true;document.querySelector('#mfa').hidden=false;}else document.querySelector('#status').textContent='Use the synthetic credentials displayed above';};document.querySelector('#mfa').onsubmit=async e=>{e.preventDefault();const r=await fetch(root+'/mfa',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cap,code:document.querySelector('#code').value})});if(r.ok)location.href=root+'/bill';else document.querySelector('#status').textContent='Use synthetic code 000000';};</script></body></html>`;
}
