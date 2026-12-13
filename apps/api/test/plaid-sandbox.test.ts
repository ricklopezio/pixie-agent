import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaidSandboxProvider } from "../src/plaid-sandbox.js";
test("Sandbox adapter stays on Sandbox, paginates, and maps provider fields", async () => {
  const offsets: number[] = [];
  const provider = new PlaidSandboxProvider({ clientId: "client", secret: "secret", accessToken: "access-sandbox-fixture" }, (async (url, options) => {
    assert.equal(url, "https://sandbox.plaid.com/transactions/get");
    const body = JSON.parse(options!.body as string);
    offsets.push(body.options.offset);
    return new Response(JSON.stringify({ total_transactions: 501, transactions: [{ transaction_id: `transaction-${body.options.offset}`, account_id: "checking", merchant_name: null, name: "PG&E", date: "2026-12-01", amount: 192.18, iso_currency_code: "USD", pending: false }] }), { status: 200 });
  }) as typeof fetch);
  const rows = await provider.transactions(new Date("2026-12-13T12:00:00Z"));
  assert.deepEqual(offsets, [0, 500]);
  assert.equal(rows[0]!.merchant, "PG&E");
  assert.equal(rows[0]!.amount, 192.18);
  assert.throws(() => new PlaidSandboxProvider({ clientId: "client", secret: "secret", accessToken: "access-production-fixture" }));
});
test("Sandbox upstream failures do not expose provider response or credentials", async () => {
  const provider = new PlaidSandboxProvider({ clientId: "client", secret: "private-fixture", accessToken: "access-sandbox-fixture" }, (async () => new Response("private-fixture", { status: 400 })) as typeof fetch);
  await assert.rejects(provider.transactions(new Date()), error => error instanceof Error && !error.message.includes("private-fixture"));
});
