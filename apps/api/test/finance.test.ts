import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MockPlaidProvider, detectRecurringBills, discoverBills } from "../src/finance.js";
import { TOKENS, testApp } from "./helpers.js";

test("monthly discovery handles variable utility amounts and excludes income and one-off purchases", async () => {
  const rows = await new MockPlaidProvider().transactions(new Date("2026-12-13T12:00:00Z"));
  const bills = detectRecurringBills([...rows, rows[0]!]);
  assert.deepEqual(bills.map(bill => bill.merchant), ["PG&E", "Netflix", "AT&T"]);
  const utility = bills[0]!;
  assert.equal(utility.evidence.length, 3);
  assert.equal(utility.lastAmount, 192.18);
  assert.equal(utility.dueDate, null);
  assert.equal(utility.currentAmountDue, null);
  assert.equal(utility.autopayStatus, "unknown");
  const scoped = await discoverBills(new MockPlaidProvider(), { keyId: "test", tenantId: "tenant_demo", role: "client", name: "Scoped", accountIds: [] });
  assert.deepEqual(scoped.bills, []);
});

test("mock discovery is authenticated, explicitly synthetic, opt-in, and available over MCP", async () => {
  const built = await testApp({}, { transactionsProvider: new MockPlaidProvider() });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const client = new Client({ name: "mock-finance-test", version: "1" });
  try {
    assert.equal((await built.app.inject({ method: "GET", url: "/v1/finance/discovery" })).statusCode, 401);
    const response = await built.app.inject({ method: "GET", url: "/v1/finance/discovery", headers: { authorization: `Bearer ${TOKENS.client}` } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().synthetic, true);
    assert.equal(response.json().bankConnected, false);
    assert.equal(response.json().taskCreated, false);
    assert.equal(response.json().paymentInitiated, false);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${built.app.listeningOrigin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKENS.client}` } } }));
    const result = await client.callTool({ name: "discover_recurring_bills", arguments: {} });
    const content = result.content as { type: string; text: string }[];
    assert.equal(JSON.parse(content[0]!.text).synthetic, true);
  } finally { await client.close(); await built.shutdown(); built.db.close(); }
  const disabled = await testApp();
  try {
    const response = await disabled.app.inject({ method: "GET", url: "/v1/finance/discovery", headers: { authorization: `Bearer ${TOKENS.client}` } });
    assert.equal(response.statusCode, 503);
  } finally { await disabled.shutdown(); disabled.db.close(); }
});
