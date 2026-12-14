import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {canAccessAccount,requireRole,type Principal} from './auth.js';
import type {NotteBrowser} from './partner-browser.js';

/** Manual, owner-controlled real login only. No credentials, extraction, verified-login claim or payment code. */
export class RealPgeManualBrowser {
  private sessions=new Map<string,{tenantId:string;accountId:string;controller:string;expiresAt:string;lease:Awaited<ReturnType<NotteBrowser['manualPge']>>;timer:ReturnType<typeof setTimeout>}>();
  private opening=new Set<string>();
  constructor(private options:{db:DatabaseSync;browser:Pick<NotteBrowser,'manualPge'>}){options.db.exec('CREATE TABLE IF NOT EXISTS pge_manual_profiles (tenant_id TEXT NOT NULL,account_id TEXT NOT NULL,profile_id TEXT NOT NULL,saved_at TEXT NOT NULL,PRIMARY KEY(tenant_id,account_id))');}
  private assertOwner(principal:Principal){if(principal.role!=='owner')throw new Error('Owner required');}
  async create(principal:Principal,accountId:string){
    this.assertOwner(principal);
    if(!canAccessAccount(principal,accountId)||!this.options.db.prepare('SELECT 1 FROM accounts WHERE id=? AND tenant_id=?').get(accountId,principal.tenantId))throw new Error('Account unavailable');
    const scope=`${principal.tenantId}:${principal.keyId}`;
    if(this.opening.has(scope)||[...this.sessions.values()].some(session=>session.tenantId===principal.tenantId&&session.controller===principal.keyId))throw new Error('Close the current manual browser first');
    this.opening.add(scope);
    try{
      const profile=this.options.db.prepare('SELECT profile_id FROM pge_manual_profiles WHERE tenant_id=? AND account_id=?').get(principal.tenantId,accountId) as {profile_id:string}|undefined;
      const lease=await this.options.browser.manualPge(profile?.profile_id),id=randomUUID(),expiresAt=new Date(Date.now()+10*60_000).toISOString();
      const timer=setTimeout(()=>void this.stop(id).catch(()=>undefined),10*60_000);timer.unref();
      this.sessions.set(id,{tenantId:principal.tenantId,accountId,controller:principal.keyId,expiresAt,lease,timer});
      return this.get(principal,id);
    }finally{this.opening.delete(scope);}
  }
  get(principal:Principal,id:string){
    this.assertOwner(principal);const session=this.sessions.get(id);
    if(!session||session.tenantId!==principal.tenantId||session.controller!==principal.keyId||!canAccessAccount(principal,session.accountId)||Date.parse(session.expiresAt)<=Date.now())throw new Error('Active manual browser unavailable');
    return {id,accountId:session.accountId,state:'manual_sign_in',expiresAt:session.expiresAt,viewerUrl:session.lease.viewerUrl,targetOrigin:'https://myaccount.pge.com',loginVerified:false,paymentImplemented:false,credentialsStored:false};
  }
  current(principal:Principal){this.assertOwner(principal);const pair=[...this.sessions].find(([,session])=>session.tenantId===principal.tenantId&&session.controller===principal.keyId);return pair?this.get(principal,pair[0]):null;}
  async save(principal:Principal,id:string){this.get(principal,id);const session=this.sessions.get(id)!;const profileId=await session.lease.saveProfile();this.options.db.prepare('INSERT INTO pge_manual_profiles VALUES (?,?,?,?) ON CONFLICT(tenant_id,account_id) DO UPDATE SET profile_id=excluded.profile_id,saved_at=excluded.saved_at').run(session.tenantId,session.accountId,profileId,new Date().toISOString());return {profileSaved:true,loginVerified:false};}
  async cancel(principal:Principal,id:string){this.get(principal,id);await this.stop(id);return {closed:true};}
  private async stop(id:string){const session=this.sessions.get(id);if(!session)return;this.sessions.delete(id);clearTimeout(session.timer);await session.lease.stop();}
  async close(){await Promise.allSettled([...this.sessions.keys()].map(id=>this.stop(id)));}
}
export function registerRealPgeManualRoutes(app:FastifyInstance,db:DatabaseSync,service:RealPgeManualBrowser){
  const auth={preHandler:requireRole(db,'owner')};
  app.post('/v1/personal/pge/manual-login',auth,async(req,reply)=>{
    reply.header('cache-control','no-store').header('referrer-policy','no-referrer');
    const body=z.object({accountId:z.string().min(1),confirmed:z.literal(true)}).strict().safeParse(req.body);
    if(!body.success)return reply.code(400).send({error:'Confirm manual real-account sign-in and select an account'});
    try{return await service.create(req.principal,body.data.accountId);}catch{return reply.code(409).send({error:'Could not open PG&E. Close any active manual browser and retry.'});}
  });
  app.get('/v1/personal/pge/manual-login/current',auth,async(req,reply)=>{reply.header('cache-control','no-store');return service.current(req.principal)??reply.code(404).send({error:'No active browser'});});
  app.post<{Params:{id:string}}>('/v1/personal/pge/manual-login/:id/save',auth,async(req,reply)=>{if(!z.object({confirmed:z.literal(true)}).strict().safeParse(req.body).success)return reply.code(400).send({error:'Confirm browser session storage'});try{return await service.save(req.principal,req.params.id);}catch{return reply.code(409).send({error:'Browser profile was not saved'});}});
  app.get<{Params:{id:string}}>('/v1/personal/pge/manual-login/:id',auth,async(req,reply)=>{reply.header('cache-control','no-store').header('referrer-policy','no-referrer');try{return service.get(req.principal,req.params.id);}catch{return reply.code(404).send({error:'Active manual browser unavailable'});}});
  app.post<{Params:{id:string}}>('/v1/personal/pge/manual-login/:id/cancel',auth,async(req,reply)=>{try{return await service.cancel(req.principal,req.params.id);}catch{return reply.code(404).send({error:'Manual browser unavailable or cleanup not confirmed'});}});
  app.addHook('onClose',async()=>service.close());
}
