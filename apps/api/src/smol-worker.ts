import { isSandboxPaymentDefinition } from "./pge-payment-definition.js";
import { isPgeLiveReviewDefinition } from "./pge-demo.js";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FinishedEvent, WorkerCommand, WorkerEvent, WorkerRunner } from "./worker.js";

type Fetch = typeof fetch;
export class SmolClient {
  constructor(private readonly token: string, private readonly fetcher: Fetch = fetch) {}
  async request(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const response = await this.fetcher(`https://api.smolmachines.com/v1${path}`, { method,
      headers: { authorization: `Bearer ${this.token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: signal ?? AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`smol request failed (${response.status})`);
    return response.status === 204 ? null : response.json();
  }
  async file(id: string, path: string, bytes?: Uint8Array, signal?: AbortSignal) {
    const response = await this.fetcher(`https://api.smolmachines.com/v1/machines/${encodeURIComponent(id)}/files/${path.split("/").map(encodeURIComponent).join("/")}`, {
      method: bytes ? "PUT" : "GET", headers: { authorization: `Bearer ${this.token}`, ...(bytes ? { "content-type": "application/octet-stream" } : {}) },
      body: bytes ? Buffer.from(bytes) : undefined, signal: signal ?? AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`smol file transfer failed (${response.status})`);
    if (!bytes) { const data = new Uint8Array(await response.arrayBuffer()); if (data.byteLength > 10_000_000) throw new Error("Evidence too large"); return data; }
  }
}

/**
 * Upload only the reviewed worker, not the repository or server environment. Every VM has a hard TTL.
 * With a decision key, the exact live bill-review definition may run with that one key; writes stay scripted.
 */
export class SmolWorker implements WorkerRunner {
  readonly #typesafeApiKey: string | undefined;
  constructor(private readonly client: SmolClient, private readonly workerDir: string, options: { typesafeApiKey?: string } = {}) {
    this.#typesafeApiKey = options.typesafeApiKey || undefined;
  }
  get liveDecisions() { return Boolean(this.#typesafeApiKey); }
  #accepts(command: WorkerCommand, cdpUrl: string | undefined): cdpUrl is string {
    if (!cdpUrl || Object.keys(command.secrets).length) return false;
    if (command.engine === "scripted") return command.definition.effect === "read" || isSandboxPaymentDefinition(command.definition);
    if (command.engine === "live") return this.liveDecisions && !command.script?.length && !Object.keys(command.input).length
      && command.definition.effect === "read" && !isSandboxPaymentDefinition(command.definition) && isPgeLiveReviewDefinition(command.definition);
    return false;
  }
  start(command: WorkerCommand, onEvent: (event: WorkerEvent) => void, cdpUrl?: string) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 300_000);
    const started = Date.now();
    const finished = (async (): Promise<FinishedEvent> => {
      let id: string | undefined;
      let machineStarted: number | undefined;
      let result: FinishedEvent | undefined;
      try {
        if (!this.#accepts(command, cdpUrl)) throw new Error("Unsupported remote command");
        const live = command.engine === "live";
        const machine = await this.client.request("/machines", "POST", { name: `pixie-${command.runId}`, source: { type: "image", reference: "python:3.12-bookworm" },
          resources: { cpus: 1, memoryMb: 1024 }, network: { mode: "open" }, ephemeral: true,
          ttlSeconds: 600, autoStopSeconds: 60, labels: { app: "pixie-personal", workflow: "pge-read-only" } }, abort.signal) as { id: string };
        id = machine.id;
        if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Missing machine id");
        machineStarted = Date.now();
        const files = ["pyproject.toml", "uv.lock", ...(await readdir(join(this.workerDir, "gateway_worker"))).filter(name => name.endsWith(".py")).map(name => `gateway_worker/${name}`)];
        // Parent directories are created explicitly before uploading files.
        const setup = await this.client.request(`/machines/${id}/exec`, "POST", { command: ["mkdir", "-p", "/workspace/worker/gateway_worker", "/workspace/evidence"], timeoutSeconds: 30 }, abort.signal) as { exitCode: number };
        if (setup.exitCode !== 0) throw new Error("Workspace setup failed");
        for (const path of files) await this.client.file(id, `workspace/worker/${path}`, await readFile(join(this.workerDir, path)), abort.signal);
        const remote = { ...command, evidenceDir: "/workspace/evidence" };
        await this.client.file(id, "workspace/command.json", Buffer.from(JSON.stringify(remote)), abort.signal);
        await this.client.file(id, "workspace/run.py", Buffer.from("import json,sys,threading\nfrom gateway_worker.main import run_command,emit_to\ncommand=json.load(open('/workspace/command.json'))\nrun_command(command,emit_to(sys.stdout),threading.Event())\n"), abort.signal);
        const exec = await this.client.request(`/machines/${id}/exec`, "POST", {
          command: ["sh", "-lc", "python -m pip install --quiet uv && uv sync --frozen --no-dev && uv run --frozen --no-dev python /workspace/run.py"],
          cwd: "/workspace/worker", env: { BU_CDP_URL: cdpUrl, BU_CDP_WS: /^wss?:/.test(cdpUrl) ? cdpUrl : "", BH_TELEMETRY: "0", BH_TAB_MARKER: "0", BH_UPDATE_CHECK: "0", ...(live ? { TYPESAFE_API_KEY: this.#typesafeApiKey! } : {}) }, timeoutSeconds: 240
        }, abort.signal) as { exitCode: number; stdout: string };
        if (exec.exitCode !== 0) throw new Error("Remote worker failed");
        if (exec.stdout.length > 2_000_000) throw new Error("Worker output too large");
        const stdout = live ? exec.stdout.split(this.#typesafeApiKey!).join("[redacted]") : exec.stdout;
        await mkdir(command.evidenceDir, { recursive: true });
        for (const line of stdout.split("\n").filter(Boolean)) {
          let event: WorkerEvent;
          try { event = JSON.parse(line) as WorkerEvent; } catch { continue; }
          if (event.type === "screenshot") {
            if (!/^[a-zA-Z0-9_.-]+$/.test(event.ref) || event.ref.includes("..")) throw new Error("Invalid evidence reference");
            const data = await this.client.file(id, `workspace/evidence/${event.ref}`, undefined, abort.signal);
            await writeFile(join(command.evidenceDir, event.ref), data!);
          }
          if (event.type === "finished") result = event;
          else onEvent(event);
        }
        if (!result) throw new Error("Worker finished without a terminal event");
      } catch {
        result = { type: "finished", outcome: abort.signal.aborted ? "cancelled" : "failed", reason: "Isolated worker did not complete; inspect integration availability", elapsedMs: Date.now() - started, modelCalls: 0, actions: 0 };
      } finally {
        clearTimeout(timer);
        if (id) {
          try { await this.client.request(`/machines/${id}`, "DELETE", undefined, AbortSignal.timeout(30_000)); if (result && machineStarted !== undefined) result.machineDurationMs = Date.now() - machineStarted; }
          catch { result = { type: "finished", outcome: "failed", reason: "Machine cleanup could not be confirmed; VM TTL is enforced", elapsedMs: Date.now() - started, modelCalls: 0, actions: 0 }; }
        }
      }
      onEvent(result!); return result!;
    })();
    return { finished, cancel: () => abort.abort() };
  }
}
