import type { BankTransaction, TransactionsProvider } from "./finance.js";

/** Sandbox only: no Production endpoint or Production secret is accepted. */
export class PlaidSandboxProvider implements TransactionsProvider {
  readonly mode = "sandbox" as const;
  constructor(private readonly credentials: { clientId: string; secret: string; accessToken: string }, private readonly fetcher: typeof fetch = fetch) {
    if (!credentials.accessToken.startsWith("access-sandbox-")) throw new Error("A Plaid Sandbox access token is required");
  }
  async transactions(asOf: Date): Promise<BankTransaction[]> {
    const start = new Date(asOf); start.setUTCDate(start.getUTCDate() - 180);
    const rows: BankTransaction[] = [];
    let total = Infinity;
    for (let offset = 0; offset < total; offset += 500) {
      const response = await this.fetcher("https://sandbox.plaid.com/transactions/get", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ client_id: this.credentials.clientId, secret: this.credentials.secret, access_token: this.credentials.accessToken,
          start_date: start.toISOString().slice(0, 10), end_date: asOf.toISOString().slice(0, 10), options: { count: 500, offset } })
      });
      if (!response.ok) throw new Error("Plaid Sandbox transactions are unavailable; retry after initialization");
      const data = await response.json() as { total_transactions: number; transactions: { transaction_id: string; account_id: string; merchant_name: string | null; name: string; date: string; amount: number; iso_currency_code: string | null; pending: boolean }[] };
      total = data.total_transactions;
      if (total > 5000) throw new Error("Sandbox transaction limit exceeded");
      rows.push(...data.transactions.map(row => ({ id: row.transaction_id, accountId: row.account_id, merchant: /^(?:PG&E|Pacific Gas and Electric(?: Company)?)$/i.test((row.merchant_name || row.name).trim()) ? "PG&E" : row.merchant_name || row.name,
        date: row.date, amount: row.amount, currency: row.iso_currency_code ?? "USD", pending: row.pending })));
      if (!data.transactions.length) break;
    }
    return rows;
  }
}
