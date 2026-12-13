export type ConnectItem = {id:string;label:string;kind:"assistant"|"tool";status:"observed"|"available"|"verified_setup";callCount:number|null;lastUsedAt?:string|null;outcomes?:{succeeded:number;failed:number};description?:string;category?:string;identitySource?:string;durationMs?:{total:number;average:number};sourceEntries?:ConnectItem[]};
function assistantName(label:string) {
  const normalized=label.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
  if(/\bcodex\b/.test(normalized))return {key:"codex",label:"Codex"};
  if(/\bfactory\b|\bdroid\b/.test(normalized))return {key:"factory",label:"Factory"};
  if(/\bclaude\b/.test(normalized))return {key:"claude",label:"Claude"};
  return {key:normalized||"unnamed",label};
}
/** Display grouping only. Raw setup evidence and client-reported identities remain separate source entries. */
export function groupAssistantNodes(nodes:ConnectItem[]):ConnectItem[] {
  const groups=new Map<string,{label:string;entries:ConnectItem[]}>();
  for(const item of nodes.filter(node=>node.kind==="assistant")) {
    const name=assistantName(item.label), group=groups.get(name.key)??{label:name.label,entries:[]};
    group.entries.push(item);groups.set(name.key,group);
  }
  return [...groups].map(([key,{label,entries}])=>{
    const observed=entries.filter(item=>item.status==="observed");
    const verified=entries.some(item=>item.status==="verified_setup");
    const counts=observed.flatMap(item=>typeof item.callCount==="number"?[item.callCount]:[]);
    const outcomes=observed.flatMap(item=>item.outcomes?[item.outcomes]:[]);
    const timed=observed.filter(item=>item.durationMs&&typeof item.callCount==="number");
    const timedCalls=timed.reduce((sum,item)=>sum+(item.callCount??0),0);
    const totalMs=timed.reduce((sum,item)=>sum+(item.durationMs?.total??0),0);
    const lastUsedAt=observed.flatMap(item=>item.lastUsedAt?[item.lastUsedAt]:[]).sort().at(-1)??null;
    return {id:`assistant-display:${key}`,label,kind:"assistant",status:verified?"verified_setup":observed.length?"observed":"available",identitySource:"display_group",callCount:counts.length?counts.reduce((sum,value)=>sum+value,0):null,lastUsedAt,
      ...(outcomes.length?{outcomes:{succeeded:outcomes.reduce((sum,value)=>sum+value.succeeded,0),failed:outcomes.reduce((sum,value)=>sum+value.failed,0)}}:{}),
      ...(timedCalls>0?{durationMs:{total:totalMs,average:totalMs/timedCalls}}:{}),
      description:verified?"This agent's setup is verified. Recorded usage, when present, is grouped by the identity reported by MCP clients; it is not an authenticated application identity or online indicator.":observed.length?"Recorded MCP clients report this assistant name. The display groups those entries without asserting an authenticated application identity or persistent connection.":"An available agent setup option. No observed usage is attributed to this option.",sourceEntries:entries};
  });
}
