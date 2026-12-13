import './load-env.mjs';
import { appendFileSync } from 'node:fs';
const env = process.env;
if (!env.PLAID_CLIENT_ID || !env.PLAID_SANDBOX_SECRET) throw new Error('Sandbox credentials are missing');
async function plaid(path, params) {
  const response = await fetch(`https://sandbox.plaid.com${path}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SANDBOX_SECRET, ...params }) });
  const data = await response.json();
  if (!response.ok) throw new Error(`Plaid Sandbox ${path}: ${data.error_code ?? response.status}`);
  return data;
}
let token = env.PLAID_SANDBOX_ACCESS_TOKEN;
if (!token || env.PLAID_SANDBOX_SCENARIO !== 'personal-bills-v2') {
  const transactions = [];
  const asOf = new Date();
  for (let monthsAgo = 3; monthsAgo >= 1; monthsAgo--) {
    for (const [merchant, day, amount] of [['PG&E',8,[164.32,178.46,192.18][3-monthsAgo]],['Netflix',12,17.99],['AT&T',15,85],['Payroll',20,-4200]]) {
      const date = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth()-monthsAgo, day)).toISOString().slice(0,10);
      transactions.push({ description: merchant, date_posted: date, date_transacted: date, amount, currency: 'USD' });
    }
  }
  const today = asOf.toISOString().slice(0,10);
  transactions.push({ description: 'Groceries', date_posted: today, date_transacted: today, amount: 73.21, currency: 'USD' });
  const config = { seed: 'pixie-personal-bills-v2', override_accounts: [{type:'depository',subtype:'checking',starting_balance:5000,transactions}] };
  const created = await plaid('/sandbox/public_token/create', { institution_id: 'ins_109508', initial_products: ['transactions'], options: { transactions: { days_requested: 180 }, override_username:'user_custom',override_password:JSON.stringify(config) } });
  const exchanged = await plaid('/item/public_token/exchange', { public_token: created.public_token });
  token = exchanged.access_token;
  appendFileSync('.env', `\nPLAID_SANDBOX_ACCESS_TOKEN=${token}\nPLAID_SANDBOX_SCENARIO=personal-bills-v2\n`);
  console.log('Created a dedicated Plaid Sandbox scenario with synthetic bills, income, and a one-off purchase. No real bank connected.');
} else console.log('Reusing the existing Sandbox scenario; no duplicate transactions seeded.');
const end = new Date(), start = new Date(end); start.setUTCDate(start.getUTCDate()-180);
const result = await plaid('/transactions/get', { access_token: token, start_date: start.toISOString().slice(0,10), end_date: end.toISOString().slice(0,10) });
console.log(JSON.stringify({ mode: 'sandbox', synthetic: true, transactionsAvailable: result.total_transactions }));
