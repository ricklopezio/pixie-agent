import { z } from "zod";
import type { TaskClassifier } from "./jev-classifier.js";
import { initializePersonalTasks, listPersonalTasks, trackBill } from "./personal-tasks.js";
import type { FastifyInstance } from "fastify";
import { canAccessAccount, requireRole, type Principal } from "./auth.js";
import type { DatabaseSync } from "node:sqlite";

export interface BankTransaction {
  id: string;
  accountId: string;
  merchant: string;
  date: string;
  amount: number; // Positive = outflow; negative = income/refund.
  currency: string;
  pending: boolean;
}

export interface TransactionsProvider {
  readonly mode: "mock" | "sandbox" | "live";
  classifier?: TaskClassifier;
  transactions(asOf: Date, principal?: Principal): Promise<BankTransaction[]>;
}

/** Local synthetic fixtures, not Plaid Sandbox and never a real bank connection. */
export class MockPlaidProvider implements TransactionsProvider {
  readonly mode = "mock" as const;
  async transactions(asOf: Date): Promise<BankTransaction[]> {
    const rows: BankTransaction[] = [];
    for (let monthsAgo = 3; monthsAgo >= 1; monthsAgo--) {
      for (const [merchant, day, amount] of [
        ["PG&E", 8, [164.32, 178.46, 192.18][3 - monthsAgo]],
        ["Netflix", 12, 17.99],
        ["AT&T", 15, 85],
        ["Payroll", 20, -4200]
      ] as const) {
        const date = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - monthsAgo, day));
        rows.push({ id: `mock-${merchant}-${date.toISOString().slice(0, 10)}`, accountId: "mock-checking", merchant,
          date: date.toISOString().slice(0, 10), amount: amount!, currency: "USD", pending: false });
      }
    }
    rows.push({ id: "mock-one-off", accountId: "mock-checking", merchant: "Groceries", date: asOf.toISOString().slice(0, 10), amount: 73.21, currency: "USD", pending: false });
    return rows;
  }
}

export function detectRecurringBills(transactions: BankTransaction[]) {
  const groups = new Map<string, BankTransaction[]>();
  for (const tx of transactions) {
    if (tx.pending || tx.amount <= 0 || !Number.isFinite(tx.amount)) continue;
    const key = JSON.stringify([tx.accountId, tx.merchant.trim().toLowerCase(), tx.currency]);
    const group = groups.get(key) ?? [];
    if (!group.some(row => row.id === tx.id)) group.push(tx);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(group => {
    const rows = group.sort((a, b) => a.date.localeCompare(b.date));
    if (rows.length < 3) return [];
    const gaps = rows.slice(1).map((row, index) => (Date.parse(row.date) - Date.parse(rows[index]!.date)) / 86400000);
    if (gaps.some(days => !Number.isFinite(days) || days < 26 || days > 35)) return [];
    const last = rows.at(-1)!;
    const intervals = [...gaps].sort((a, b) => a - b);
    const typicalInterval = intervals[Math.floor(intervals.length / 2)]!;
    return [{ merchant: last.merchant, accountId: last.accountId, currency: last.currency,
      classification: "likely_recurring_outflow", frequency: "monthly", lastAmount: last.amount,
      averageAmount: Math.round(rows.reduce((sum, row) => sum + row.amount, 0) / rows.length * 100) / 100,
      lastPaymentDate: last.date,
      estimatedNextPaymentDate: new Date(Date.parse(last.date) + typicalInterval * 86400000).toISOString().slice(0, 10),
      dueDate: null, currentAmountDue: null, autopayStatus: "unknown", paymentStatus: "unknown",
      evidence: rows.map(({ id, date, amount }) => ({ transactionId: id, date, amount })),
      suggestion: `Would you like to track ${last.merchant} in your Bills list?`
    }];
  });
}

export async function discoverBills(provider: TransactionsProvider, principal: Principal, asOf = new Date()) {
  const transactions = (await provider.transactions(asOf, principal)).filter(tx => canAccessAccount(principal, tx.accountId));
  const bills = await Promise.all(detectRecurringBills(transactions).map(async (bill, index) => ({ ...bill, listSuggestion: provider.classifier ? index < 25 ? await provider.classifier.classify({ merchant: bill.merchant, frequency: bill.frequency }) : { list: "Needs review" as const, confidence: 0, source: "review" as const, model: null, needsReview: true } : { list: "Bills" as const, confidence: null, source: "rules" as const, model: null, needsReview: false } })));
  return {
    provider: "plaid", mode: provider.mode, synthetic: provider.mode !== "live", bankConnected: false,
    notice: provider.mode === "live" ? "Transaction-derived estimates require merchant verification." : `DEMO: ${provider.mode === "sandbox" ? "Plaid Sandbox" : "mock"} synthetic transactions. No real bank is connected; these are not your bills.`,
    asOf: asOf.toISOString(), bills,
    taskCreated: false, paymentInitiated: false
  };
}

export function registerFinanceRoutes(app: FastifyInstance, db: DatabaseSync, provider?: TransactionsProvider) {
  initializePersonalTasks(db);
  app.get("/v1/personal/tasks", { preHandler: requireRole(db, "any") }, async req => ({ tasks: listPersonalTasks(db, req.principal) }));
  app.post("/v1/finance/track", { preHandler: requireRole(db, "any") }, async (req, reply) => {
    const parsed = z.object({ accountId: z.string().min(1), merchant: z.string().min(1), confirmed: z.literal(true) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Confirm the account and merchant before tracking" });
    if (!provider) return reply.code(503).send({ error: "Bank discovery is not configured" });
    try { return await trackBill(db, provider, req.principal, parsed.data); }
    catch { return reply.code(400).send({ error: "Bill is unavailable or could not be tracked" }); }
  });
  app.get("/v1/finance/discovery", { preHandler: requireRole(db, "any") }, async (req, reply) => {
    if (!provider) return reply.code(503).send({ error: "Bank discovery is not configured" });
    try { return await discoverBills(provider, req.principal); }
    catch { return reply.code(502).send({ error: "Bank discovery is unavailable. Retry after Sandbox initialization." }); }
  });
}
