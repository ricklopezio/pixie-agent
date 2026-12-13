import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDefinition, verifyExtraction } from "@gateway/definition";
import { BILL_LINK_LABEL, isPgeLiveReviewDefinition, pgeDefinition, pgeLiveDefinition, PgeDemo } from "../src/pge-demo.js";
import { paymentDefinition, PAYMENT_LABEL } from "../src/pge-payment-definition.js";
import { SmolClient, SmolWorker } from "../src/smol-worker.js";
import { testApp } from "./helpers.js";
import type { Principal } from "../src/auth.js";
import type { FinishedEvent, WorkerCommand, WorkerEvent, WorkerRunner } from "../src/worker.js";

const BASE = "https://pixie.example";
const MODEL_KEY = "typesafe-fixture-key-0123456789";
const UNRELATED = { OPENAI_API_KEY: "openai-fixture-secret", SUPABASE_SECRET_KEY: "supabase-fixture-secret", PLAID_SANDBOX_SECRET: "plaid-fixture-secret", BOARD_TOKEN: "board-fixture-secret", NOTTE_API_KEY: "notte-fixture-secret" };
const SMOL_TOKEN = "smol-fixture-token";
const workerDir = fileURLToPath(new URL("../../../workers/jev", import.meta.url));
const principal: Principal = { keyId: "test", tenantId: "tenant_demo", role: "owner", name: "test" };
const tracing = { configured: true, start: () => undefined, flush: async () => undefined };
const billRows = [["Amount due", "$192.18"], ["Due date", "2026-12-20"], ["Autopay", "Disabled"], ["Payment status", "Not scheduled"]].map(([label, value]) => ({ text: label!, completed: false, fields: { label: label!, value: value! } }));

type Call = { url: string; method: string; json: unknown; bytes: string };
function fakeSmol(stdout: string) {
  const calls: Call[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input); const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const json = headers["content-type"] === "application/json" ? JSON.parse(String(init!.body)) : null;
    const bytes = init?.body && headers["content-type"] === "application/octet-stream" ? Buffer.from(init.body as Uint8Array).toString("utf8") : "";
    calls.push({ url, method, json, bytes });
    if (url.endsWith("/machines") && method === "POST") return Response.json({ id: "vm-live" });
    if (url.endsWith("/exec")) return Response.json(Array.isArray(json.command) && json.command[0] === "mkdir" ? { exitCode: 0, stdout: "" } : { exitCode: 0, stdout });
    return new Response(null, { status: 204 });
  };
  return { calls, client: new SmolClient(SMOL_TOKEN, fetcher) };
}
const command = (overrides: Partial<WorkerCommand>, evidenceDir: string): WorkerCommand => ({ type: "run", runId: "live-test", accountId: "acct_demo", engine: "live", definition: pgeLiveDefinition(BASE, "unpaid"), input: {}, secrets: {}, evidenceDir, deadlineMs: 60_000, cancelOnStdinClose: true, ...overrides });
const liveStdout = [
  { type: "started", runId: "live-test", engine: "live" },
  { type: "model_call", checkpointId: "open-bill", model: "jev-latest", latencyMs: 40, operation: "CLICK", target: "1", choice: "e1", confidence: 0.97, usage: {}, elapsedMs: 50 },
  { type: "action", checkpointId: "open-bill", step: 1, action: BILL_LINK_LABEL, kind: "click", boundInput: null, page_changed: true, url: `${BASE}/demo/pge/unpaid`, typedLength: 0 },
  { type: "checkpoint", id: "open-bill", status: "passed", reason: `upstream echoed ${MODEL_KEY}` },
  { type: "extraction", outputs: { bill: { value: billRows, source: "list 'bill'", checkpointId: "bill-review" } }, mutations: [], observedAt: new Date().toISOString(), finalUrl: `${BASE}/demo/pge/unpaid` },
  { type: "finished", outcome: "extracted", reason: null, elapsedMs: 90, modelCalls: 1, providerCalls: 1, actions: 1 }
].map(event => JSON.stringify(event)).join("\n");

async function withUnrelatedSecrets<T>(run: () => Promise<T>) {
  const saved = Object.fromEntries(Object.keys(UNRELATED).map(key => [key, process.env[key]]));
  Object.assign(process.env, UNRELATED);
  try { return await run(); } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
const leaked = (calls: Call[], secrets: string[]) => secrets.filter(secret => calls.some(call => JSON.stringify(call.json ?? "").includes(secret) || call.bytes.includes(secret)));

test("live bill review requires one bounded navigation and keeps the reviewed read contract", () => {
  const live = pgeLiveDefinition(BASE, "unpaid");
  const scripted = pgeDefinition(BASE, "unpaid");
  assert.equal(validateDefinition(live).ok, true);
  assert.equal(live.effect, "read");
  assert.deepEqual(live.allowedOrigins, [BASE]);
  assert.deepEqual(live.limits, scripted.limits);
  assert.equal(live.limits.maxActions, 1);
  assert.match(live.startUrl, /\/demo\/pge\/unpaid\/start$/);
  const [open, review] = live.checkpoints;
  assert.deepEqual(open!.allowedEffects, ["click"]);
  assert.equal(open!.maxActions, 1);
  assert.ok(open!.postcondition.some(condition => condition.kind === "itemPresent"), "the start page cannot satisfy the first checkpoint");
  assert.deepEqual(review, scripted.checkpoints[0]);
  assert.deepEqual([live.outputs, live.assertions, live.lists], [scripted.outputs, scripted.assertions, scripted.lists]);
  assert.ok(live.checkpoints.every(checkpoint => !checkpoint.mutation && !checkpoint.allowedEffects.includes("type")));
  assert.equal(isPgeLiveReviewDefinition(live), true);
  assert.equal(isPgeLiveReviewDefinition(scripted), false);
  assert.equal(isPgeLiveReviewDefinition({ ...live, allowedOrigins: [BASE, "https://pge.com"] }), false);
  assert.equal(isPgeLiveReviewDefinition({ ...live, limits: { maxActions: 5, deadlineMs: 60_000 } }), false);
  assert.equal(isPgeLiveReviewDefinition({ ...live, checkpoints: [{ ...open!, allowedEffects: ["click", "type"] }, review!] }), false);
  assert.equal(isPgeLiveReviewDefinition({ ...live, startUrl: `${BASE}/demo/pge/unpaid/start?next=pay` }), false);
  assert.equal(isPgeLiveReviewDefinition({ ...live, effect: "write" }), false);
  assert.equal(isPgeLiveReviewDefinition(paymentDefinition(BASE, randomUUID(), "a".repeat(43), 2)), false);
});

test("the synthetic start page links to the bill and has no payment controls", async () => {
  const built = await testApp();
  try {
    const page = await built.app.inject({ method: "GET", url: "/demo/pge/unpaid/start" });
    assert.equal(page.statusCode, 200);
    assert.ok(page.body.includes(`<a href="/demo/pge/unpaid">${BILL_LINK_LABEL}</a>`));
    assert.doesNotMatch(page.body, /<form|<button|<input/);
    assert.equal((await built.app.inject({ method: "GET", url: "/demo/pge/other/start" })).statusCode, 404);
  } finally { await built.shutdown(); built.db.close(); }
});

test("smol accepts the live read with only the decision key in the VM environment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smol-live-"));
  try {
    await withUnrelatedSecrets(async () => {
      const { calls, client } = fakeSmol(liveStdout);
      const worker = new SmolWorker(client, workerDir, { typesafeApiKey: MODEL_KEY });
      assert.equal(worker.liveDecisions, true);
      assert.ok(!JSON.stringify(worker).includes(MODEL_KEY));
      const events: WorkerEvent[] = [];
      const result = await worker.start(command({}, directory), event => events.push(event), "wss://session-only").finished;
      assert.equal(result.outcome, "extracted");
      assert.equal(result.modelCalls, 1);
      assert.ok(calls.some(call => call.url.endsWith("/machines") && call.method === "POST"));
      const exec = calls.filter(call => call.url.endsWith("/exec")).at(-1)!.json as { env: Record<string, string> };
      assert.equal(exec.env.TYPESAFE_API_KEY, MODEL_KEY);
      assert.deepEqual(Object.keys(exec.env).filter(key => /TOKEN|KEY|SECRET/.test(key)), ["TYPESAFE_API_KEY"]);
      const job = calls.find(call => call.url.endsWith("/workspace/command.json"))!;
      assert.equal(JSON.parse(job.bytes).engine, "live");
      assert.deepEqual(JSON.parse(job.bytes).secrets, {});
      assert.ok(!job.bytes.includes(MODEL_KEY), "the job JSON never contains the model key");
      assert.ok(calls.filter(call => call.method === "PUT").every(call => !call.bytes.includes(MODEL_KEY)));
      assert.deepEqual(leaked(calls, [...Object.values(UNRELATED), SMOL_TOKEN]), []);
      assert.ok(!JSON.stringify(events).includes(MODEL_KEY), "worker output is redacted before events reach the server");
      assert.equal(calls.at(-1)!.method, "DELETE");
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("smol refuses live decisions without a key, for writes, or for an altered read before creating a machine", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smol-live-"));
  try {
    const cases: [string, string | undefined, Partial<WorkerCommand>][] = [
      ["missing key", undefined, {}],
      ["empty key", "", {}],
      ["payment write", MODEL_KEY, { definition: paymentDefinition(BASE, randomUUID(), "a".repeat(43), 2), input: { receipt: "SIMULATED" } }],
      ["payment write without input", MODEL_KEY, { definition: paymentDefinition(BASE, randomUUID(), "a".repeat(43), 1) }],
      ["scripted read definition", MODEL_KEY, { definition: pgeDefinition(BASE, "unpaid") }],
      ["widened action budget", MODEL_KEY, { definition: { ...pgeLiveDefinition(BASE, "unpaid"), limits: { maxActions: 10, deadlineMs: 60_000 } } }],
      ["account secrets", MODEL_KEY, { secrets: { password: "x" } }],
      ["scripted steps", MODEL_KEY, { script: [{ operation: "CLICK", label: PAYMENT_LABEL }] }],
      ["unknown engine", MODEL_KEY, { engine: "failing" }]
    ];
    for (const [name, key, overrides] of cases) {
      const smol = fakeSmol(liveStdout);
      const events: WorkerEvent[] = [];
      const result = await new SmolWorker(smol.client, workerDir, { typesafeApiKey: key }).start(command(overrides, directory), event => events.push(event), "wss://session-only").finished;
      assert.equal(result.outcome, "failed", name);
      assert.equal(smol.calls.length, 0, `${name}: no machine is created`);
      assert.ok(!JSON.stringify(events).includes(MODEL_KEY), name);
    }
    assert.equal(new SmolWorker(fakeSmol("").client, workerDir).liveDecisions, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("scripted smol commands never forward the decision key, even when one is configured", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smol-live-"));
  try {
    await withUnrelatedSecrets(async () => {
      const finished = JSON.stringify({ type: "finished", outcome: "blocked", reason: "fixture", elapsedMs: 1, modelCalls: 0, actions: 0 });
      for (const definition of [pgeDefinition(BASE, "unpaid"), paymentDefinition(BASE, randomUUID(), "a".repeat(43), 2)]) {
        const { calls, client } = fakeSmol(finished);
        const worker = new SmolWorker(client, workerDir, { typesafeApiKey: MODEL_KEY });
        const result = await worker.start(command({ engine: "scripted", script: [], definition }, directory), () => undefined, "wss://session-only").finished;
        assert.equal(result.outcome, "blocked", definition.id);
        const exec = calls.filter(call => call.url.endsWith("/exec")).at(-1)!.json as { env: Record<string, string> };
        assert.equal("TYPESAFE_API_KEY" in exec.env, false);
        assert.deepEqual(leaked(calls, [MODEL_KEY, ...Object.values(UNRELATED), SMOL_TOKEN]), []);
      }
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

function recordingWorker(live: boolean, finish: Partial<FinishedEvent> = {}) {
  const commands: WorkerCommand[] = [];
  const worker: WorkerRunner & { liveDecisions: boolean } = { liveDecisions: live, start(cmd, emit) {
    commands.push(cmd);
    if (cmd.engine === "live") {
      emit({ type: "model_call", checkpointId: "open-bill", model: "jev-latest", latencyMs: 40, operation: "CLICK", target: "1", choice: "e1", confidence: 0.97, usage: {}, elapsedMs: 50 });
      emit({ type: "action", checkpointId: "open-bill", step: 1, action: BILL_LINK_LABEL, kind: "click", boundInput: null, page_changed: true, url: `${BASE}/demo/pge/unpaid`, typedLength: 0 });
    }
    emit({ type: "extraction", outputs: { bill: { value: billRows, source: "fixture", checkpointId: "bill-review" }, observedAt: { value: new Date().toISOString(), source: "fixture" } }, observedAt: new Date().toISOString(), finalUrl: `${BASE}/demo/pge/unpaid` });
    const event: FinishedEvent = { type: "finished", outcome: "extracted", reason: null, elapsedMs: 1, modelCalls: cmd.engine === "live" ? 1 : 0, actions: cmd.engine === "live" ? 1 : 0, ...finish };
    emit(event);
    return { finished: Promise.resolve(event), cancel() {} };
  } };
  return { commands, worker };
}
async function settle(service: PgeDemo, id: string) {
  for (let i = 0; i < 100; i++) { const run = service.get(principal, id) as { state: string; result: Record<string, unknown>; events: Record<string, unknown>[] }; if (run.state !== "running") return run; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error("Run did not finish");
}
const browser = { acquire: async () => ({ cdpUrl: "wss://private-session", stop: async () => undefined }) };

test("partner status reports the configured decision engine truthfully", async () => {
  const built = await testApp();
  try {
    const scripted = new PgeDemo({ db: built.db, baseUrl: BASE, evidenceRoot: tmpdir(), browser, worker: recordingWorker(true).worker, tracing });
    assert.deepEqual([scripted.status().engine, scripted.status().decisions], ["scripted", { reviews: "scripted", payments: "scripted", provider: null, model: null, keyConfigured: false, workerSecrets: [] }]);
    const live = new PgeDemo({ db: built.db, baseUrl: BASE, evidenceRoot: tmpdir(), browser, worker: recordingWorker(true).worker, partnerEngine: "live", tracing });
    assert.deepEqual([live.status().engine, live.status().decisions], ["live", { reviews: "live", payments: "scripted", provider: "jev-typesafe", model: "jev-latest", keyConfigured: true, workerSecrets: ["TYPESAFE_API_KEY"] }]);
    assert.equal(live.status().paymentEnabled, false);
    const missing = new PgeDemo({ db: built.db, baseUrl: BASE, evidenceRoot: tmpdir(), browser, worker: recordingWorker(false).worker, partnerEngine: "live", tracing });
    assert.equal(missing.status().decisions.keyConfigured, false);
    assert.throws(() => missing.start(principal, "acct_demo", "unpaid"), /TYPESAFE_API_KEY/);
  } finally { await built.shutdown(); built.db.close(); }
});

test("live mode drives reviews with model decisions, keeps payments scripted, and rejects a review with no decision", async () => {
  const built = await testApp();
  const directory = await mkdtemp(join(tmpdir(), "pge-live-"));
  try {
    const { commands, worker } = recordingWorker(true);
    const service = new PgeDemo({ db: built.db, baseUrl: BASE, evidenceRoot: directory, browser, worker, partnerEngine: "live", tracing });
    const run = await settle(service, service.start(principal, "acct_demo", "unpaid").id);
    assert.equal(run.state, "completed");
    assert.equal(run.result.decisionEngine, "live");
    assert.equal(run.result.paymentInitiated, false);
    assert.equal(commands[0]!.engine, "live");
    assert.equal(commands[0]!.script, undefined);
    assert.deepEqual(commands[0]!.secrets, {});
    assert.equal(isPgeLiveReviewDefinition(commands[0]!.definition), true);
    assert.ok(run.events.some(event => event.type === "model_call" && event.checkpointId === "open-bill"));
    assert.ok(run.events.some(event => event.type === "action" && event.action === BILL_LINK_LABEL));
    assert.ok(run.events.some(event => event.type === "stage" && event.engine === "live"));

    const reviewId = randomUUID();
    built.db.prepare("INSERT INTO pge_partner_runs (id,tenant_id,account_id,scenario,state,result,created_at) VALUES (?,'tenant_demo','acct_demo','unpaid','completed',?,?)").run(reviewId, JSON.stringify({ verified: true, synthetic: true, facts: { "Amount due": "$192.18", "Due date": "2026-12-20", Autopay: "Disabled", "Payment status": "Not scheduled" } }), new Date().toISOString());
    const draft = service.payments.prepare(principal, reviewId, 20000);
    service.payments.approve(principal, draft.id, { amountCents: 19218, limitCents: 20000, funding: "Demo checking 0000", confirmed: true });
    await settle(service, service.startPayment(principal, draft.id).id);
    const payment = commands.at(-1)!;
    assert.equal(payment.engine, "scripted");
    assert.equal(payment.definition.effect, "write");
    assert.equal(service.payments.receipt(draft.id), undefined);
    await service.close();

    const silent = recordingWorker(true, { modelCalls: 0, actions: 0 });
    const unproven = new PgeDemo({ db: built.db, baseUrl: BASE, evidenceRoot: directory, browser, worker: silent.worker, partnerEngine: "live", tracing });
    const rejected = await settle(unproven, unproven.start(principal, "acct_demo", "unpaid").id);
    assert.equal(rejected.state, "needs_review");
    await unproven.close();

    const scripted = recordingWorker(true);
    const offline = new PgeDemo({ db: built.db, baseUrl: BASE, evidenceRoot: directory, browser, worker: scripted.worker, tracing });
    const offlineRun = await settle(offline, offline.start(principal, "acct_demo", "unpaid").id);
    assert.equal(offlineRun.state, "completed");
    assert.equal(scripted.commands[0]!.engine, "scripted");
    assert.equal(scripted.commands[0]!.definition.id, "pge-partner-demo");
    await offline.close();
  } finally { await built.shutdown(); built.db.close(); await rm(directory, { recursive: true, force: true }); }
});
/** Runs the real worker controller against a scripted page model; it is not the live model. */
const CONTROLLER_PROBE = `
import json
import sys

from gateway_worker.controller import Controller
from gateway_worker.scripted import ScriptedEngine

definition = json.load(open(sys.argv[1]))
origin, rows, link = sys.argv[2], json.loads(sys.argv[3]), sys.argv[4]
START = {"url": f"{origin}/demo/pge/unpaid/start", "title": "Synthetic", "text": f"SYNTHETIC PG&E demo {link} No payment controls",
         "actions": [{"id": "e1", "kind": "click", "label": link, "node": 1, "role": "link"},
                     {"id": "wait", "kind": "wait", "label": "Wait for the page to update"}], "fingerprint": "start"}
BILL = {"url": f"{origin}/demo/pge/unpaid", "title": "Synthetic", "text": "SYNTHETIC PG&E demo Amount due $192.18",
        "actions": [{"id": "wait", "kind": "wait", "label": "Wait for the page to update"}], "fingerprint": "bill"}


class Session:
    def __init__(self):
        self.current = START
        self.acted = []

    def observe(self, screenshot=False):
        return dict(self.current)

    def act(self, action, page, text=None):
        self.acted.append(action["label"])
        if action["label"] == link:
            self.current = BILL

    def evaluate(self, expression):
        if "checkOpacity" in expression:
            return True
        if "input, textarea" in expression:
            return {}
        if "spec.fields" in expression:
            return rows if self.current is BILL else []
        return []

    def screenshot(self):
        return b""


out = {}
for name, script in [("click", [{"operation": "CLICK", "label": link}]), ("done", [{"operation": "DONE"}]), ("blocked", [])]:
    events, session = [], Session()
    result = Controller(definition, {}, session, ScriptedEngine(script), events.append).run()
    extraction = next((e for e in events if e["type"] == "extraction"), None)
    out[name] = {"result": result, "acted": session.acted, "extraction": extraction,
                 "modelCalls": sum(e["type"] == "model_call" for e in events)}
print(json.dumps(out))`;

const uv = spawnSync("uv", ["--version"], { encoding: "utf8" });
test("the reviewed Python controller must call choose() and click once before the live review can pass", { skip: uv.status !== 0 ? "uv is not installed" : false }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pge-live-controller-"));
  try {
    const definition = pgeLiveDefinition(BASE, "unpaid");
    const file = join(directory, "definition.json");
    await writeFile(file, JSON.stringify(definition));
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
    const child = spawnSync("uv", ["run", "--frozen", "python", "-c", CONTROLLER_PROBE, file, BASE, JSON.stringify(billRows), BILL_LINK_LABEL], { cwd: workerDir, env, encoding: "utf8", timeout: 120_000 });
    assert.equal(child.status, 0, child.stderr);
    const out = JSON.parse(child.stdout) as Record<string, { result: FinishedEvent; acted: string[]; modelCalls: number; extraction: Extract<WorkerEvent, { type: "extraction" }> | null }>;
    assert.equal(out.click!.result.outcome, "extracted", out.click!.result.reason ?? "");
    assert.deepEqual([out.click!.modelCalls, out.click!.result.actions, out.click!.acted], [1, 1, [BILL_LINK_LABEL]]);
    const verified = verifyExtraction(definition, {}, out.click!.extraction!.outputs, out.click!.extraction!.observedAt, out.click!.extraction!.mutations ?? []);
    assert.equal(verified.accepted, true);
    for (const name of ["done", "blocked"]) {
      assert.equal(out[name]!.result.outcome, "blocked", name);
      assert.deepEqual([out[name]!.modelCalls, out[name]!.acted, out[name]!.extraction], [1, [], null], name);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
