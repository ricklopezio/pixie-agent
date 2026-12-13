import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { requireRole } from "./auth.js";

export class PrivateFiles {
  constructor(private readonly config: { url: string; secret: string; bucket: string }, private readonly fetcher: typeof fetch = fetch) {}
  async upload(path: string, bytes: Buffer, contentType: string) {
    const response = await this.fetcher(`${this.config.url}/storage/v1/object/${this.config.bucket}/${path}`, {
      method: "POST", headers: { apikey: this.config.secret, "content-type": contentType }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error("Private file upload failed");
  }
  async access(path: string) {
    const response = await this.fetcher(`${this.config.url}/storage/v1/object/sign/${this.config.bucket}/${path}`, {
      method: "POST", headers: { apikey: this.config.secret, "content-type": "application/json" }, body: JSON.stringify({ expiresIn: 60 }), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error("Private file access failed");
    const data = await response.json() as { signedURL: string };
    if (!data.signedURL?.startsWith("/object/sign/")) throw new Error("Unexpected private storage response");
    return { url: `${this.config.url}/storage/v1${data.signedURL}`, expiresIn: 60 };
  }
}

export function registerFileRoutes(app: FastifyInstance, db: DatabaseSync, storage?: PrivateFiles) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_files (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
    content_type TEXT NOT NULL, size INTEGER NOT NULL, object_path TEXT NOT NULL, created_at TEXT NOT NULL)`);
  const types = ["image/jpeg", "image/png", "application/pdf"];
  for (const type of types) app.addContentTypeParser(type, { parseAs: "buffer", bodyLimit: 10485760 }, (_req, body, done) => done(null, body));
  const auth = requireRole(db, "developer");
  app.get("/v1/files", { preHandler: auth }, async req => ({ files: db.prepare("SELECT id,name,content_type AS contentType,size,created_at AS createdAt FROM personal_files WHERE tenant_id=? ORDER BY created_at DESC").all(req.principal.tenantId) }));
  app.post("/v1/files", { preHandler: auth, bodyLimit: 10485760 }, async (req, reply) => {
    if (!storage) return reply.code(503).send({ error: "Private storage is not configured" });
    const type = String(req.headers["content-type"] ?? "").split(";")[0]!;
    const bytes = req.body;
    const isFile = Buffer.isBuffer(bytes) && bytes.length > 0 && (
      type === "image/jpeg" && bytes.subarray(0, 3).equals(Buffer.from([255,216,255])) ||
      type === "image/png" && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
      type === "application/pdf" && bytes.subarray(0, 5).toString() === "%PDF-"
    );
    if (!isFile || !Buffer.isBuffer(bytes)) return reply.code(400).send({ error: "Upload a JPEG, PNG, or PDF file" });
    const query = req.query as { name?: string };
    const name = typeof query.name === "string" ? Array.from(query.name.slice(0, 200)).map(char => char.charCodeAt(0) < 32 || char === "/" || char === "\\" ? "_" : char).join("") : "Uploaded document";
    const id = randomUUID();
    const objectPath = `${req.principal.tenantId}/${id}`;
    try { await storage.upload(objectPath, bytes, type); }
    catch { return reply.code(502).send({ error: "Private file upload failed" }); }
    db.prepare("INSERT INTO personal_files VALUES (?,?,?,?,?,?,?)").run(id, req.principal.tenantId, name, type, bytes.length, objectPath, new Date().toISOString());
    return reply.code(201).send({ id, name, contentType: type, size: bytes.length, private: true });
  });
  app.post<{ Params: { id: string } }>("/v1/files/:id/access", { preHandler: auth }, async (req, reply) => {
    const row = db.prepare("SELECT object_path FROM personal_files WHERE id=? AND tenant_id=?").get(req.params.id, req.principal.tenantId) as { object_path: string } | undefined;
    if (!row) return reply.code(404).send({ error: "File not found" });
    if (!storage) return reply.code(503).send({ error: "Private storage is not configured" });
    reply.header("cache-control", "no-store");
    try { return await storage.access(row.object_path); }
    catch { return reply.code(502).send({ error: "Private file access failed" }); }
  });
}
