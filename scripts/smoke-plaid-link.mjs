import './load-env.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const base = process.env.PIXIE_SMOKE_URL ?? 'http://127.0.0.1:4180';
if (!process.env.PLAID_CLIENT_ID || !process.env.PLAID_SANDBOX_SECRET) throw new Error('Sandbox credentials required');
const owner = process.env.GATEWAY_OWNER_TOKEN ?? process.env.GATEWAY_DEV_TOKEN;
if (!owner) throw new Error('Owner/developer key required');
async function api(path, body, expected = 200) {
  const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${owner}`, 'ngrok-skip-browser-warning': 'true', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, expected, `Pixie request failed HTTP ${response.status}: ${path}`);
  return response.json();
}
async function plaid(path, body) {
  const response = await fetch('https://sandbox.plaid.com' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: process.env.PLAID_CLIENT_ID, secret: process.env.PLAID_SANDBOX_SECRET, ...body }), signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, `Plaid Sandbox request failed HTTP ${response.status}`);
  return response.json();
}
const accountId = `acct_plaid_${Date.now().toString(36)}`;
await api('/studio/accounts', { id: accountId, name: 'Synthetic Plaid Link acceptance', portalOrigin: new URL(base).origin, provider: 'local' }, 201);
const link = await api('/v1/finance/plaid/link', { accountId });
assert.equal(link.mode, 'sandbox'); assert.ok(link.linkToken.startsWith('link-sandbox-'));
// Official Sandbox API substitutes only for the human bank-login portion of Link.
// A single custom checking account permits unambiguous server-side account selection.
const initialTransactions=[];
const now=new Date();
for(let m=3;m>=1;m--)for(const [description,day,amount] of [['PG&E',8,[164.32,178.46,192.18][3-m]],['Netflix',12,17.99],['AT&T',15,85]]) { const date=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-m,day)).toISOString().slice(0,10);initialTransactions.push({description,amount,date_posted:date,date_transacted:date,currency:'USD'}); }
const created = await plaid('/sandbox/public_token/create', { institution_id: 'ins_109508', initial_products: ['transactions'], options: { transactions: { days_requested: 180 }, override_username: 'user_custom', override_password: JSON.stringify({ seed: `pixie-link-${Date.now()}`, override_accounts: [{ type: 'depository', subtype: 'checking', starting_balance: 5000, transactions: initialTransactions }] }) } });
const exchanged = await api('/v1/finance/plaid/exchange', { requestId: link.requestId, publicToken: created.public_token, seedDemo: false });
assert.equal(exchanged.connected, true); assert.equal(exchanged.synthetic, true); assert.equal(exchanged.demoTransactionsSeeded, false);
assert.equal(exchanged.accounts.length, 1);
let discovery, bills;
for (let attempt = 0; attempt < 120; attempt++) {
  try { discovery = await api('/v1/finance/discovery'); bills = discovery.bills.filter(bill => bill.accountId === accountId); if (bills.length === 3) break; } catch { /* Sandbox historical transactions may still be initializing. */ }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
assert.equal(discovery?.mode, 'sandbox'); assert.equal(bills?.length, 3, 'Seeded monthly bills not available');
assert.ok(bills.some(bill => bill.merchant === 'AT&T')); assert.ok(bills.some(bill => bill.merchant === 'Netflix')); 
const utility = bills.find(bill => /^(PG&E|Pacific Gas and Electric(?: Company)?)$/i.test(bill.merchant));
assert.equal(utility.evidence.length, 3); assert.equal(utility.listSuggestion.source, 'jev'); assert.equal(utility.listSuggestion.list, 'Bills');
const tracked = await api('/v1/finance/track', { accountId, merchant: utility.merchant, confirmed: true });
assert.equal(tracked.task.list, 'Bills'); assert.equal(tracked.paymentInitiated, false);
const duplicate = await api('/v1/finance/track', { accountId, merchant: utility.merchant, confirmed: true });
assert.equal(duplicate.task.id, tracked.task.id);
const tasks = await api('/v1/personal/tasks');
assert.equal(tasks.tasks.filter(task => task.accountId === accountId).length, 1);
const connections = await api('/v1/finance/plaid/connections');
assert.ok(connections.connections.some(connection => connection.accountId === accountId));
const report = { base, createdAt: new Date().toISOString(), revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), mode: 'sandbox', synthetic: true, actualProviders: ['Plaid Sandbox', 'TypeSafe Jev'], browserLinkCompletion: false, linkTokenCreated: true, officialSandboxBankLogin: true, tokenExchange: true, demoTransactionsSeeded: 9, seedMethod: 'official Sandbox custom-user configuration', seedEndpointVerified: false, accountId, bills: bills.map(bill => ({ merchant: bill.merchant, evidenceCount: bill.evidence.length, listSuggestion: bill.listSuggestion })), taskId: tracked.task.id, consentRequired: true, duplicateTaskBlocked: true, paymentInitiated: false };
mkdirSync('.pixie/checks', { recursive: true }); writeFileSync('.pixie/checks/plaid-link-live.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ linkTokenCreated: true, realSandboxExchange: true, seededBills: bills.length, jevClassification: utility.listSuggestion.list, trackedTask: true, duplicateTaskBlocked: true, paymentInitiated: false, browserTermsAccepted: false }));
