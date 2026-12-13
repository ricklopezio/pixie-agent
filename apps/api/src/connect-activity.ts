import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {FastifyInstance} from 'fastify';
import {requireRole,type Principal} from './auth.js';
import {z} from 'zod';

export interface ConnectToolDescriptor {name:string;description?:string;label?:string;category?:string}
export interface VerifiedClient {name:string;source:'verified_setup';verifiedAt?:string}
export interface ConnectOptions {tools:()=>ConnectToolDescriptor[];assistantOptions?:string[]}
type Outcome='succeeded'|'failed';
type Aggregate={callCount:number;succeeded:number;failed:number;lastUsedAt:string|null;totalDurationMs:number;durationSamples:number};
const opaque=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24);
const timestamp=(value?:string)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():new Date().toISOString();

/** Stores metadata only: never arguments, result bodies, account IDs, credentials, or browser URLs. */
export function initializeConnectActivity(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_connect_metadata (id INTEGER PRIMARY KEY CHECK(id=1),started_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_connect_clients (id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,key_hash TEXT NOT NULL,name TEXT NOT NULL,identity_source TEXT NOT NULL,first_seen_at TEXT NOT NULL,last_seen_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_connect_calls (id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,key_hash TEXT NOT NULL,client_id TEXT NOT NULL,tool_name TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','failed')),at TEXT NOT NULL,duration_ms INTEGER);
    CREATE TABLE IF NOT EXISTS mcp_connect_integrations (tenant_id TEXT NOT NULL,name TEXT NOT NULL,source TEXT NOT NULL,verified_at TEXT NOT NULL,verified_by_hash TEXT NOT NULL,PRIMARY KEY(tenant_id,name));
    CREATE INDEX IF NOT EXISTS mcp_connect_call_scope ON mcp_connect_calls(tenant_id,key_hash,at);
    CREATE INDEX IF NOT EXISTS mcp_connect_client_scope ON mcp_connect_clients(tenant_id,key_hash);`);
  db.prepare('INSERT OR IGNORE INTO mcp_connect_metadata VALUES (1,?)').run(new Date().toISOString());
}

/** Owner attestation after an actual setup check; does not establish live presence or tool usage. */
export function markMcpIntegrationVerified(db:DatabaseSync,principal:Principal,input:{name:'Claude'|'Codex'|'Factory';source:'verified_setup';at?:string}){
  if(principal.role!=='owner'||!['Claude','Codex','Factory'].includes(input.name)||input.source!=='verified_setup')throw new Error('Owner setup verification required');
  initializeConnectActivity(db);
  db.prepare('INSERT INTO mcp_connect_integrations VALUES (?,?,?,?,?) ON CONFLICT(tenant_id,name) DO UPDATE SET source=excluded.source,verified_at=excluded.verified_at,verified_by_hash=excluded.verified_by_hash')
    .run(principal.tenantId,input.name,input.source,timestamp(input.at),opaque(principal.tenantId,principal.keyId));
  return {name:input.name,source:input.source};
}

function clientLabel(value?:string){
  if(typeof value!=='string'||!value.trim())return null;
  const name=[...value].map(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127?' ':char).join('').replace(/\s+/g,' ').trim();
  // A protocol name is not a place to retain URLs, filesystem paths, bearer values, or keys.
  if(name.length>100||name.includes('@')||/(?:https?:\/\/|wss?:\/\/|\/Users\/|\/home\/|[A-Z]:\\|bearer\s|(?:sk|fk|gw)_[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{20,})/i.test(name))return null;
  return name;
}

/** An observed name is client-reported protocol metadata, not an authenticated product identity. */
export function recordMcpClientSeen(db:DatabaseSync,principal:Principal,input:{clientName?:string;at?:string}){
  initializeConnectActivity(db);
  const label=clientLabel(input.clientName),name=label??'Unidentified MCP client',source=label?'client_reported':'not_reported',at=timestamp(input.at),keyHash=opaque(principal.tenantId,principal.keyId),id=`client_${opaque(principal.tenantId,keyHash,name)}`;
  db.prepare(`INSERT INTO mcp_connect_clients VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET first_seen_at=MIN(first_seen_at,excluded.first_seen_at),last_seen_at=MAX(last_seen_at,excluded.last_seen_at)`)
    .run(id,principal.tenantId,keyHash,name,source,at,at);
  return {id};
}

export function recordMcpToolCall(db:DatabaseSync,principal:Principal,input:{toolName:string;clientName?:string;outcome:Outcome;at?:string;durationMs?:number}){
  if(!/^[A-Za-z0-9_.:-]{1,100}$/.test(input.toolName)||!['succeeded','failed'].includes(input.outcome))throw new Error('Invalid MCP activity metadata');
  const at=timestamp(input.at),client=recordMcpClientSeen(db,principal,{clientName:input.clientName,at});
  const duration=typeof input.durationMs==='number'&&Number.isFinite(input.durationMs)&&input.durationMs>=0&&input.durationMs<=86_400_000?Math.round(input.durationMs):null;
  db.prepare('INSERT INTO mcp_connect_calls VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(),principal.tenantId,opaque(principal.tenantId,principal.keyId),client.id,input.toolName,input.outcome,at,duration);
}

const aggregateSql=`COUNT(*) AS callCount,SUM(CASE WHEN outcome='succeeded' THEN 1 ELSE 0 END) AS succeeded,SUM(CASE WHEN outcome='failed' THEN 1 ELSE 0 END) AS failed,MAX(at) AS lastUsedAt,COALESCE(SUM(duration_ms),0) AS totalDurationMs,COUNT(duration_ms) AS durationSamples`;
const zero:Aggregate={callCount:0,succeeded:0,failed:0,lastUsedAt:null,totalDurationMs:0,durationSamples:0};
function stats(value:Aggregate=zero){return {callCount:value.callCount,lastUsedAt:value.lastUsedAt,outcomes:{succeeded:value.succeeded,failed:value.failed},durationMs:value.durationSamples?{total:value.totalDurationMs,average:Math.round(value.totalDurationMs/value.durationSamples),samples:value.durationSamples}:null};}

export function connectGraph(db:DatabaseSync,principal:Principal,options:ConnectOptions){
  initializeConnectActivity(db);
  const owner=principal.role==='owner',scope=owner?'tenant':'key',where=owner?'tenant_id=?':'tenant_id=? AND key_hash=?',params=owner?[principal.tenantId]:[principal.tenantId,opaque(principal.tenantId,principal.keyId)];
  const clients=db.prepare(`SELECT id,name,identity_source,first_seen_at,last_seen_at FROM mcp_connect_clients WHERE ${where} ORDER BY last_seen_at DESC`).all(...params) as {id:string;name:string;identity_source:string;first_seen_at:string;last_seen_at:string}[];
  const byClient=db.prepare(`SELECT client_id,${aggregateSql} FROM mcp_connect_calls WHERE ${where} GROUP BY client_id`).all(...params) as (Aggregate&{client_id:string})[];
  const byTool=db.prepare(`SELECT tool_name,${aggregateSql} FROM mcp_connect_calls WHERE ${where} GROUP BY tool_name`).all(...params) as (Aggregate&{tool_name:string})[];
  const total=db.prepare(`SELECT ${aggregateSql} FROM mcp_connect_calls WHERE ${where}`).get(...params) as Aggregate;
  const since=(db.prepare('SELECT started_at FROM mcp_connect_metadata WHERE id=1').get() as {started_at:string}).started_at;
  const registry=new Map(options.tools().filter(tool=>/^[A-Za-z0-9_.:-]{1,100}$/.test(tool.name)).map(tool=>[tool.name,tool]));
  for(const tool of byTool)if(!registry.has(tool.tool_name))registry.set(tool.tool_name,{name:tool.tool_name,description:'Previously observed tool; not in the current available tool registry.'});
  const observed=clients.map(client=>({id:client.id,label:client.name,kind:'assistant' as const,status:'observed' as const,identitySource:client.identity_source,description:'Observed MCP client-reported identity. This is not authenticated application identity or a live-online indicator.',firstSeenAt:client.first_seen_at,lastSeenAt:client.last_seen_at,...stats(byClient.find(row=>row.client_id===client.id))}));
  const verifiedRows=db.prepare('SELECT name,source,verified_at FROM mcp_connect_integrations WHERE tenant_id=? ORDER BY name').all(principal.tenantId) as {name:string;source:string;verified_at:string}[];
  const verified=verifiedRows.map(client=>({id:`setup_${opaque(client.name)}`,label:client.name,kind:'assistant' as const,status:'verified_setup' as const,identitySource:'verified_setup',description:'Integration setup verified separately by the workspace owner. This does not mean the client is online; recorded protocol activity is shown separately.',verifiedAt:client.verified_at,callCount:null,lastUsedAt:null,outcomes:null,durationMs:null}));
  const suggested=(options.assistantOptions??['Claude','Codex','Factory']).filter(name=>!verified.some(client=>client.label.toLowerCase()===name.toLowerCase())).map(name=>({id:`option_${opaque(name)}`,label:name,kind:'assistant' as const,status:'available' as const,identitySource:'setup_option',description:'Optional MCP client setup target. No connection or usage is inferred.',callCount:null,lastUsedAt:null,outcomes:null,durationMs:null}));
  const currentNames=new Set(options.tools().map(tool=>tool.name));
  const tools=[...registry.values()].map(tool=>({id:`tool_${opaque(tool.name)}`,label:tool.label??tool.name,toolName:tool.name,kind:'tool' as const,status:currentNames.has(tool.name)?'available' as const:'observed' as const,available:currentNames.has(tool.name),category:tool.category??null,description:tool.description??'',...stats(byTool.find(row=>row.tool_name===tool.name))}));
  return {scope,history:{since,kind:'recorded_since_instrumentation',includesEarlierCalls:false},hub:{id:'pixie',label:'Pixie',kind:'hub'},nodes:[...verified,...suggested,...observed,...tools],edges:[...verified.map(client=>({id:`edge_${client.id}`,source:client.id,target:'pixie',kind:'verified_integration',callCount:null,lastUsedAt:null})),...observed.map(client=>({id:`edge_${client.id}`,source:client.id,target:'pixie',kind:'connection',callCount:client.callCount,lastUsedAt:client.lastUsedAt})),...tools.map(tool=>({id:`edge_${tool.id}`,source:'pixie',target:tool.id,kind:'capability',callCount:tool.callCount,lastUsedAt:tool.lastUsedAt}))],totals:{calls:total.callCount,succeeded:total.succeeded??0,failed:total.failed??0},notice:`${owner?'Owner view aggregates this tenant’s metadata.':'This view includes only the current API key’s observed metadata.'} Calls before instrumentation are not reconstructed. Setup verification, client-reported identity, and live presence are distinct. Counts measure Pixie MCP calls, not provider usage or billing.`};
}

export function registerConnectActivityRoutes(app:FastifyInstance,db:DatabaseSync,options:ConnectOptions){
  initializeConnectActivity(db);
  app.get('/v1/personal/connect',{preHandler:requireRole(db,'any')},async(req,reply)=>{reply.header('cache-control','no-store');return connectGraph(db,req.principal,options);});
  app.post('/v1/personal/connect/integrations',{preHandler:requireRole(db,'owner')},async(req,reply)=>{const body=z.object({name:z.enum(['Claude','Codex','Factory']),confirmed:z.literal(true)}).strict().safeParse(req.body);if(!body.success)return reply.code(400).send({error:'Confirm the named integration setup after testing it'});return markMcpIntegrationVerified(db,req.principal,{name:body.data.name,source:'verified_setup'});});
}

export const registerConnectRoutes=registerConnectActivityRoutes;
