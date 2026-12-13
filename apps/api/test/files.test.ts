import { test } from "node:test";
import assert from "node:assert/strict";
import { PrivateFiles } from "../src/files.js";
import { TOKENS, testApp } from "./helpers.js";

test("private storage uses server credentials, bounded access links, owner auth and tenant isolation", async () => {
  const requests: { url: string; headers: Headers; body: unknown }[] = [];
  const storage = new PrivateFiles({ url: "https://example.supabase.co", secret: "private-storage-key", bucket: "private" }, (async (url, options) => {
    requests.push({ url: String(url), headers: new Headers(options?.headers), body: options?.body });
    return new Response(JSON.stringify(String(url).includes("/sign/") ? { signedURL: "/object/sign/private/owned?token=temporary" } : {}), { status: 200 });
  }) as typeof fetch);
  const built = await testApp({}, { privateFiles: storage });
  try {
    const upload = (token: string, payload: Buffer) => built.app.inject({ method: "POST", url: "/v1/files?name=invoice.pdf", headers: { authorization: `Bearer ${token}`, "content-type": "application/pdf" }, payload });
    assert.equal((await upload(TOKENS.client, Buffer.from("%PDF-1.4\nfixture"))).statusCode, 403);
    assert.equal((await upload(TOKENS.developer, Buffer.from("<script>bad</script>"))).statusCode, 400);
    const saved = await upload(TOKENS.developer, Buffer.from("%PDF-1.4\nfixture"));
    assert.equal(saved.statusCode, 201);
    assert.equal(saved.json().private, true);
    const id = saved.json().id;
    const access = await built.app.inject({ method: "POST", url: `/v1/files/${id}/access`, headers: { authorization: `Bearer ${TOKENS.developer}` } });
    assert.equal(access.statusCode, 200);
    assert.equal(access.json().expiresIn, 60);
    assert.ok(!access.body.includes("private-storage-key"));
    assert.equal(requests[0]!.headers.get("apikey"), "private-storage-key");
    const other = await built.app.inject({ method: "POST", url: `/v1/files/${id}/access`, headers: { authorization: `Bearer ${TOKENS.otherTenantClient}` } });
    assert.notEqual(other.statusCode, 200);
  } finally { await built.shutdown(); built.db.close(); }
});
