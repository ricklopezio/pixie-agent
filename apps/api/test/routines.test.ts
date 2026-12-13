import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { todoDefinition } from "@gateway/definition";
import { Routines, RoutineError, isRoutineArchived, registerRoutineRoutes, registerRoutineTools } from "../src/routines.js";
import { testApp, TOKENS, publishEligibility, call } from "./helpers.js";
const owner = { keyId: "owner-routine", tenantId: "tenant_demo", name: "Owner", role: "owner" as const };
const client = { ...owner, keyId: "client-routine", role: "client" as const };
const input = { name: "Review public page", startUrl: "https://example.com/", confirmed: true as const };

test("shared routine CRUD uses authoritative automation rows and optimistic versions", async () => {
  const built = await testApp(); const service = new Routines(built.db);
  try {
    const created = service.create(client, input);
    assert.equal(created.state, "draft"); assert.equal(created.name, input.name); assert.match(created.version, /^[a-f0-9]{64}$/);
    const row = built.db.prepare("SELECT * FROM automations WHERE id=?").get(created.id) as { name: string; state: string };
    assert.equal(row.name, input.name); assert.equal(row.state, "draft");
    assert.equal(service.list(client).routines.some(row => row.id === created.id), true);
    const updated = service.update(client, created.id, { expectedVersion: created.version, name: "Renamed", confirmed: true });
    assert.equal(updated.name, "Renamed"); assert.notEqual(updated.version, created.version);
    assert.throws(() => service.update(client, created.id, { expectedVersion: created.version, name: "Stale", confirmed: true }), (error: unknown) => error instanceof RoutineError && error.status === 409);
    // An edit made through old Studio routes also invalidates the optimistic snapshot.
    built.db.prepare("UPDATE automations SET name='Studio edit' WHERE id=?").run(created.id);
    assert.throws(() => service.update(client, created.id, { expectedVersion: updated.version, name: "Overwrite", confirmed: true }), /changed/);
    const current = service.get(client, created.id);
    const archived = service.archive(client, created.id, { expectedVersion: current.version, archived: true, confirmed: true });
    assert.equal(isRoutineArchived(built.db, created.id, owner.tenantId), true);
    assert.equal(service.list(client).routines.some(row => row.id === created.id), false);
    assert.equal(service.list(client, true).routines.some(row => row.id === created.id), true);
    assert.equal(service.archive(client, created.id, { expectedVersion: archived.version, archived: false, confirmed: true }).archived, false);
  } finally { await built.shutdown(); built.db.close(); }
});

test("published edits create a separate draft, preserving immutable published revision and archive recovery", async () => {
  const built = await testApp(); const service = new Routines(built.db);
  try {
    const created = service.create(owner, input);
    const definition = (built.db.prepare("SELECT definition FROM automations WHERE id=?").get(created.id) as { definition: string }).definition;
    built.db.prepare("UPDATE automations SET state='published' WHERE id=?").run(created.id);
    built.db.prepare("INSERT INTO revisions(automation_id,revision,checksum,definition,published_at,published_by) VALUES (?,1,'test-checksum',?,?,?)").run(created.id, definition, new Date().toISOString(), owner.keyId);
    const published = service.get(owner, created.id);
    const draft = service.update(owner, created.id, { expectedVersion: published.version, name: "Next workflow", confirmed: true });
    assert.notEqual(draft.id, created.id); assert.equal(draft.sourceRoutineId, created.id); assert.equal(draft.state, "draft");
    assert.equal(service.get(owner, created.id).state, "published"); assert.equal(service.get(owner, created.id).name, input.name);
    assert.equal((built.db.prepare("SELECT definition FROM revisions WHERE automation_id=?").get(created.id) as { definition: string }).definition, definition);
    assert.throws(() => service.update(owner, created.id, { expectedVersion: published.version, name: "Duplicate stale fork", confirmed: true }), /changed/);
    const freshPublished = service.get(owner, created.id);
    assert.throws(() => service.archive(client, created.id, { expectedVersion: freshPublished.version, archived: true, confirmed: true }));
    const archived = service.archive(owner, created.id, { expectedVersion: freshPublished.version, archived: true, confirmed: true });
    assert.equal(archived.archived, true);
    assert.ok(built.db.prepare("SELECT 1 FROM revisions WHERE automation_id=?").get(created.id));
    service.archive(owner, created.id, { expectedVersion: archived.version, archived: false, confirmed: true });
    assert.equal(isRoutineArchived(built.db, created.id, owner.tenantId), false);
  } finally { await built.shutdown(); built.db.close(); }
});

test("routine visibility is tenant/account scoped and client drafts cannot gain write or secret authority", async () => {
  const built = await testApp(); const service = new Routines(built.db);
  const scoped = { ...client, accountIds: ["acct_demo"] };
  try {
    const tenantWide = service.create(owner, input);
    assert.throws(() => service.get(scoped, tenantWide.id), /unavailable/);
    const draft = service.create(scoped, input);
    assert.deepEqual(draft.accountIds, ["acct_demo"]);
    assert.equal(service.list(scoped).routines.length, 1);
    assert.throws(() => service.get({ ...client, tenantId: "tenant_other" }, draft.id), /unavailable/);
    assert.throws(() => service.create({ ...client, accountIds: [] }, input));
    assert.throws(() => service.create(scoped, { ...input, accountIds: ["other-account"] }));
    const definition = todoDefinition("create-todo");
    assert.throws(() => service.create(client, { name: "Unsafe client write", definition: definition as unknown as Record<string, unknown>, confirmed: true }), /read-only/);
    assert.equal(service.create(owner, { name: "Owner write draft", definition: definition as unknown as Record<string, unknown>, confirmed: true }).state, "draft");
    assert.throws(() => service.create(client, { ...input, startUrl: "https://example.com/?token=private-capability" }));
    assert.throws(() => service.create(client, { ...input, startUrl: "http://127.0.0.1:4180/" }));
    assert.throws(() => service.create({ ...owner, role: "operator" }, input));
    built.db.prepare("UPDATE automations SET state='recording' WHERE id=?").run(draft.id);
    assert.throws(() => service.archive(owner, draft.id, { expectedVersion: service.get(owner, draft.id).version, archived: true, confirmed: true }));
  } finally { await built.shutdown(); built.db.close(); }
});

test("routine views redact runtime URLs, recordings and capability-bearing condition patterns", async () => {
  const built = await testApp(); const service = new Routines(built.db);
  try {
    const created = service.create(owner, input);
    const row = built.db.prepare("SELECT definition FROM automations WHERE id=?").get(created.id) as { definition: string };
    const definition = JSON.parse(row.definition); definition.startUrl = "https://example.com/?token=privatecapability"; definition.sourceRecordingId = "private-recording";
    definition.checkpoints[0].postcondition[0].pattern = "https://example.com/?token=privatecapability";
    built.db.prepare("UPDATE automations SET definition=? WHERE id=?").run(JSON.stringify(definition), created.id);
    const view = service.get(client, created.id); const text = JSON.stringify(view);
    assert.equal(text.includes("privatecapability"), false); assert.equal(text.includes("private-recording"), false);
    assert.equal(view.definition.urlRedacted, true); assert.equal(view.definition.runnable, false);
  } finally { await built.shutdown(); built.db.close(); }
});

test("REST and MCP clients use the same routine service", async () => {
  const built = await testApp(); const app = Fastify(); registerRoutineRoutes(app, built.db);
  const server = new McpServer({ name: "routines-test", version: "1" }); registerRoutineTools(server, { db: built.db }, client);
  const agent = new Client({ name: "Factory-or-Codex", version: "1" }); const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport); await agent.connect(clientTransport);
    const created = await app.inject({ method: "POST", url: "/v1/personal/routines", headers: { authorization: `Bearer ${TOKENS.client}` }, payload: input });
    assert.equal(created.statusCode, 201);
    const routine = created.json();
    const listed = await agent.callTool({ name: "list_routines", arguments: {} });
    assert.equal(JSON.parse((listed.content as { text: string }[])[0]!.text).routines.some((row: { id: string }) => row.id === routine.id), true);
    const updated = await agent.callTool({ name: "update_routine", arguments: { routineId: routine.id, expectedVersion: routine.version, name: "Factory update", confirmed: true } });
    assert.notEqual(updated.isError, true);
    const response = await app.inject({ method: "GET", url: `/v1/personal/routines/${routine.id}`, headers: { authorization: `Bearer ${TOKENS.client}` } });
    assert.equal(response.json().name, "Factory update");
    assert.equal((await app.inject({ method: "GET", url: "/v1/personal/routines" })).statusCode, 401);
    const tools = await agent.listTools(); assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ["archive_routine", "create_routine", "get_routine", "list_routines", "update_routine"]);
  } finally { await agent.close(); await server.close(); await app.close(); await built.shutdown(); built.db.close(); }
});


test("archive blocks future published starts and Studio mutations while retaining accepted run evidence", async () => {
  const built = await testApp();
  try {
    const published = await publishEligibility(built.app, built.runs);
    const service = new Routines(built.db, { allowLoopback: true });
    const before = service.get(owner, published.id);
    service.archive(owner, published.id, { expectedVersion: before.version, archived: true, confirmed: true });
    const start = await call(built.app, TOKENS.client, "POST", `/v1/automations/${published.id}/runs`, { revision: 1, accountId: "acct_demo", input: { memberId: "DEMO-1001" } });
    assert.equal(start.status, 410);
    const contractStart = await call(built.app, TOKENS.client, "POST", `/v1/repositories/${published.id}/operations/get/runs`, { accountId: "acct_demo", input: { memberId: "DEMO-1001" } }, { "Pixie-Contract-Version": "1" });
    assert.equal(contractStart.status, 410);
    const oldRun = await call(built.app, TOKENS.developer, "GET", `/studio/runs/${published.testRunId}`);
    assert.equal(oldRun.status, 200);
    assert.ok(built.db.prepare("SELECT 1 FROM revisions WHERE automation_id=? AND revision=1").get(published.id));
    const oldEditor = await call(built.app, TOKENS.developer, "POST", `/studio/automations/${published.id}/new-draft`);
    assert.equal(oldEditor.status, 409);
    const archived = service.get(owner, published.id);
    service.archive(owner, published.id, { expectedVersion: archived.version, archived: false, confirmed: true });
    assert.notEqual(service.get(owner, published.id).version, before.version);
    assert.throws(() => service.update(owner, published.id, { expectedVersion: before.version, name: "Stale after restore", confirmed: true }), /changed/);
    const next = await call(built.app, TOKENS.client, "POST", `/v1/automations/${published.id}/runs`, { revision: 1, accountId: "acct_demo", input: { memberId: "DEMO-1001" } });
    assert.equal(next.status, 202);
    await built.runs.waitForTerminal(next.json.id!);
  } finally { await built.shutdown(); built.db.close(); }
});
