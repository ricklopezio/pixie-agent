# Plaid Sandbox onboarding and Jev classification

This path connects to real Plaid Sandbox APIs using synthetic bank accounts. It does not connect a real bank or authorize payment.

Server wiring creates `PlaidSandboxLink` with the existing encrypted `AccountSecrets` store and Sandbox credentials only, registers `registerPlaidLinkRoutes`, and uses that same object as the transactions provider. The service refuses a plaintext secret store. Optionally attach `JevTaskClassifier` as its `classifier`; use only the server-side TypeSafe key.

1. An authenticated owner/developer selects their Pixie account and calls `POST /v1/finance/plaid/link` with `{accountId}`. The response contains a short-lived request ID and Plaid Sandbox Link token.
2. Open the official Plaid Link UI with that token. Choose a Sandbox institution and test credentials. No real bank login belongs in this flow.
3. Pass Link's public token and the chosen `metadata.accounts` account ID to `POST /v1/finance/plaid/exchange`: `{requestId, publicToken, bankAccountId, seedDemo:true}`. The selected ID must belong to that exact Link item. A backend-only acceptance may omit the ID only when Plaid returns exactly one checking/savings account; multi-account items always require an explicit selection. Do not substitute an account ID from a different Sandbox item.
4. `seedDemo:true` explicitly requests nine synthetic monthly PG&E, Netflix and AT&T transactions through Plaid's `/sandbox/transactions/create`. The response distinguishes an accepted seed request from rows actually available: connections stay `pending` until discovery reads back all three monthly patterns. Sandbox initialization can take several minutes. The exchange request is one-use and bound to tenant, account and initiating key. If it fails, start a fresh Link request rather than replaying it.
5. The service encrypts the access token and exposes only masked account metadata. Discovery reads Plaid transactions scoped to the selected account, mapped to the owner's Pixie account.
6. Deterministic code detects monthly recurrence. Jev classifies bounded merchant/frequency metadata into Bills, Work, Travel, or Needs review; it receives no bank token, account ID, balances or transaction history. Invalid/unavailable/low-confidence answers become Needs review. Classification is capped at 25 candidates per discovery request; excess candidates also require review.
7. Only explicit tracking consent creates a responsibility and next-action task. The chosen list and classifier provenance persist with the task. PG&E merchant aliases are normalized so enrichment cannot change its identity between discovery and tracking. This consent never authorizes a payment.

Link endpoints require owner/developer authority; scoped client keys can read discovery and tasks. Each linked item stores one chosen bank account per Pixie account. Linking a second account requires another Pixie account. Sandbox transaction initialization can take time; retry discovery if Plaid is still preparing history.

Existing installation-level Sandbox fixtures remain a labeled fallback when the principal has no completed Link connection. They are not evidence that this person completed onboarding. A browser acceptance must test the actual Link UI separately from API acceptance.

Verified locally: finance/Link/classification regression tests. Live TypeSafe classification returned the expected Bills, Travel and Work choices for three synthetic examples. Live backend acceptance now passes through the running ngrok service: Link-token creation, official Sandbox custom-user public token, exchange, encrypted storage, nine synthetic transactions, three recurring patterns, Jev classification, consented task creation and duplicate-task protection. The repeatable script uses 180 days of custom-user history to avoid the default 90-day window truncating the oldest utility/subscription rows:

```sh
PIXIE_SMOKE_URL=https://YOUR-DOMAIN node scripts/smoke-plaid-link.mjs
```

Private evidence is saved to `.pixie/checks/plaid-link-live.json`. The script uses Plaid's official Sandbox endpoint in place of a human bank login; it does not accept Plaid's browser Terms and is not a claim that the complete owner-facing Link UI was exercised. Separate manual testing showed the real Link iframe reaches Pixie's Sandbox onboarding. Owner completion of that UI remains a separate check.

References: [Plaid Sandbox transactions](https://plaid.com/docs/api/sandbox/#sandboxtransactionscreate), [Plaid Link token](https://plaid.com/docs/api/link/#linktokencreate), [Jev model](https://vercel.com/ai-gateway/models/typesafe-ai/jev).
