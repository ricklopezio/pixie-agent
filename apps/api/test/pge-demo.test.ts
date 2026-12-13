import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { validateDefinition, verifyExtraction } from "@gateway/definition";
import { assessBill, pgeDefinition, pgeFixture, PgeDemo } from "../src/pge-demo.js";
import { SmolClient, SmolWorker } from "../src/smol-worker.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { TOKENS, testApp } from "./helpers.js";
import type { Principal } from "../src/auth.js";
import type { WorkerCommand, WorkerRunner } from "../src/worker.js";

const facts = (autopay = "Disabled", status = "Not scheduled") => [["Amount due", "$192.18"], ["Due date", "2026-12-20"], ["Autopay", autopay], ["Payment status", status]].map(([label, value]) => ({ text: label!, completed: false, fields: { label: label!, value: value! } }));
const principal: Principal = { keyId: "test", tenantId: "tenant_demo", role: "developer", name: "test" };
const definition = pgeDefinition("https://pixie.example", "unpaid");

test("PG&E review stays read-only and refuses incomplete or ambiguous payment facts", () => {
  assert.equal(validateDefinition(definition).ok, true);
  assert.equal(definition.effect, "read");
  assert.deepEqual(definition.checkpoints[0]!.allowedEffects, []);
  assert.match(pgeFixture("incomplete"), /SYNTHETIC/);
  assert.ok(!pgeFixture("incomplete").includes('class="label">Payment status'));
  assert.match(assessBill(facts("Enabled")).nextAction, /Autopay/);
  assert.match(assessBill(facts("Disabled", "Scheduled")).nextAction, /do not submit another/);
  assert.throws(() => assessBill(facts().slice(0, 3)));
  assert.throws(() => assessBill(facts("Unknown")));
  const verified = verifyExtraction(definition, {}, { bill: { value: facts().slice(0, 3), source: "test", checkpointId: "bill-review" }, observedAt: { value: new Date().toISOString(), source: "test" } }, new Date().toISOString());
  assert.equal(verified.accepted, false);
});

test("partner runs persist, reject cross-tenant/scoped access, and stop the browser after verification failure", async () => {
  const built = await testApp();
  const directory = await mkdtemp(join(tmpdir(), "pge-test-"));
  let stopped = 0;
  const worker: WorkerRunner = { start(command, emit) {
    emit({ type: "extraction", outputs: { bill: { value: command.definition.startUrl.endsWith("incomplete") ? facts().slice(0, 3) : facts(), source: "fixture", checkpointId: "bill-review" }, observedAt: { value: new Date().toISOString(), source: "fixture" } }, observedAt: new Date().toISOString(), finalUrl: command.definition.startUrl });
    return { finished: Promise.resolve({ type: "finished", outcome: "extracted", reason: null, elapsedMs: 1, modelCalls: 0, actions: 0 }), cancel() {} };
  } };
  const service = new PgeDemo({ db: built.db, baseUrl: "https://pixie.example", evidenceRoot: directory, browser: { acquire: async () => ({ cdpUrl: "wss://private-session", stop: async () => { stopped++; } }) }, worker, tracing: { configured: true, start: () => undefined, flush: async () => undefined } });
  try {
    for (const scenario of ["incomplete", "unpaid"] as const) {
      const run = service.start(principal, "acct_demo", scenario);
      assert.throws(() => service.start(principal, "acct_demo", scenario));
      let result;
      for (let i = 0; i < 30; i++) { result = service.get(principal, run.id) as { state: string; result: { paymentInitiated: boolean } }; if (result.state !== "running") break; await new Promise(resolve => setTimeout(resolve, 5)); }
      assert.equal(result!.state, scenario === "incomplete" ? "needs_review" : "completed");
      assert.equal(result!.result.paymentInitiated, false);
      assert.equal(service.get({ ...principal, tenantId: "tenant_other" }, run.id), null);
      assert.equal(service.get({ ...principal, accountIds: [] }, run.id), null);
    }
    const exportFailure = new PgeDemo({ db: built.db, baseUrl: "https://pixie.example", evidenceRoot: directory, browser: { acquire: async () => ({ cdpUrl: "wss://private-session", stop: async () => { stopped++; } }) }, worker, tracing: { configured: true, start: () => undefined, flush: async () => { throw new Error("ingest rejected"); } } });
    const failedTrace = exportFailure.start(principal, "acct_demo", "unpaid");
    let traceResult;
    for (let i = 0; i < 30; i++) { traceResult = exportFailure.get(principal, failedTrace.id) as { state: string; result: { verified: boolean; error: string } }; if (traceResult.state !== "running") break; await new Promise(resolve => setTimeout(resolve, 5)); }
    assert.equal(traceResult!.state, "needs_review");
    assert.equal(traceResult!.result.verified, true);
    assert.match(traceResult!.result.error, /Trace export/);
    assert.equal(stopped, 3);
    assert.throws(() => service.start({ ...principal, accountIds: [] }, "acct_demo", "unpaid"));
  } finally { await built.shutdown(); built.db.close(); await rm(directory, { recursive: true, force: true }); }
});

test("smol transfers only worker source and job data, forwards scoped browser access, and cleans up on failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smol-test-"));
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input); const method = init?.method ?? "GET";
    const body = init?.headers && (init.headers as Record<string, string>)["content-type"] === "application/json" ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    if (url.endsWith("/machines") && method === "POST") return Response.json({ id: "vm-test" });
    if (url.endsWith("/exec")) return Response.json({ exitCode: Array.isArray(body.command) && body.command[0] === "mkdir" ? 0 : 1, stdout: "", stderr: "private data must never be returned" });
    return new Response(null, { status: 204 });
  };
  try {
    const worker = new SmolWorker(new SmolClient("not-a-real-key", fetcher), fileURLToPath(new URL("../../../workers/jev", import.meta.url)));
    const command: WorkerCommand = { type: "run", runId: "test", accountId: "acct_demo", engine: "scripted", script: [], definition, input: {}, secrets: {}, evidenceDir: directory, deadlineMs: 60_000, cancelOnStdinClose: true };
    const result = await worker.start(command, () => undefined, "wss://session-only").finished;
    assert.equal(result.outcome, "failed");
    assert.ok(typeof result.machineDurationMs === "number" && result.machineDurationMs >= 0);
    assert.ok(!JSON.stringify(result).includes("private data"));
    assert.equal(calls.at(-1)!.method, "DELETE");
    const uploaded = calls.filter(call => call.method === "PUT").map(call => call.url);
    assert.ok(uploaded.some(url => url.endsWith("/uv.lock")));
    assert.ok(uploaded.every(url => !url.includes(".env") && !url.includes(".git")));
    const exec = calls.filter(call => call.url.endsWith("/exec")).at(-1)!.body as { env: Record<string, string> };
    assert.equal(exec.env.BU_CDP_WS, "wss://session-only");
    assert.equal(Object.keys(exec.env).some(key => /TOKEN|KEY|SECRET/.test(key)), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test("the MCP client role can explicitly start a scoped demo and read its saved result", async () => {
  const data = await testApp();
  const service = new PgeDemo({ db: data.db, baseUrl: "https://pixie.example", evidenceRoot: tmpdir(), browser: { acquire: async () => { throw new Error("offline browser"); } }, worker: { start: () => { throw new Error("offline worker"); } }, tracing: { configured: true, start: () => undefined, flush: async () => undefined } });
  const server = await testApp({}, { pgeDemo: service });
  await server.app.listen({port: 0, host: "127.0.0.1"});
  const client = new Client({name: "pge-client", version: "1"});
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.app.listeningOrigin}/mcp`), {requestInit:{headers:{authorization:`Bearer ${TOKENS.client}`}}}));
    const started = await client.callTool({name:"review_pge_demo",arguments:{accountId:"acct_demo",scenario:"unpaid",confirmed:true}});
    assert.notEqual(started.isError, true);
    const handle = JSON.parse((started.content as {text:string}[])[0]!.text);
    assert.ok(handle.id);
    const read = await client.callTool({name:"get_pge_demo_run",arguments:{runId:handle.id}});
    assert.notEqual(read.isError, true);
    const denied = await client.callTool({name:"review_pge_demo",arguments:{accountId:"acct_other",scenario:"unpaid",confirmed:true}});
    assert.equal(denied.isError, true);
  } finally { await client.close(); await server.shutdown(); server.db.close(); await data.shutdown(); data.db.close(); }
});
