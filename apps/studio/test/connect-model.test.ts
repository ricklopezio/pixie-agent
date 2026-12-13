import {strict as assert} from "node:assert";
import {test} from "node:test";
import {groupAssistantNodes,type ConnectItem} from "../src/connect-model";
const setup=(label:string):ConnectItem=>({id:`setup:${label}`,label,kind:"assistant",status:"verified_setup",identitySource:"verified_setup",callCount:null});
test("groups setup and client-reported assistant identities without double counting setup evidence",()=>{
  const observed:ConnectItem={id:"reported:codex",label:"Codex CLI",kind:"assistant",status:"observed",callCount:4,lastUsedAt:"2026-12-13T22:00:00Z",outcomes:{succeeded:3,failed:1}};
  const grouped=groupAssistantNodes([setup("Codex"),observed,setup("Claude"),setup("Factory"),{id:"factory-cli",label:"Factory Droid",kind:"assistant",status:"observed",callCount:2,outcomes:{succeeded:2,failed:0}}]);
  assert.equal(grouped.length,3);
  assert.equal(grouped.find(item=>item.label==="Codex")?.callCount,4);
  assert.equal(grouped.find(item=>item.label==="Codex")?.sourceEntries?.length,2);
  assert.equal(grouped.find(item=>item.label==="Codex")?.status,"verified_setup");
  assert.deepEqual(grouped.find(item=>item.label==="Factory")?.outcomes,{succeeded:2,failed:0});
  assert.equal(grouped.find(item=>item.label==="Claude")?.callCount,null);
  assert.equal(grouped.find(item=>item.label==="Claude")?.lastUsedAt,null);
});
test("keeps actual zero observations distinct from unavailable attribution",()=>{
  const rows=groupAssistantNodes([{id:"reported",label:"Other MCP client",kind:"assistant",status:"observed",callCount:0},{id:"available",label:"Factory",kind:"assistant",status:"available",callCount:null}]);
  assert.equal(rows.find(item=>item.label==="Other MCP client")?.callCount,0);
  assert.equal(rows.find(item=>item.label==="Factory")?.callCount,null);
});
