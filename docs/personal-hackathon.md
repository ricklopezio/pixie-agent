# Pixie Personal

**Turn any agent into a personal agent. Dependable personal operations.**

Fresh private repository based on the newer `pixie-hackathon` implementation. The older Pixie repository remains a reference. Neither source working tree is modified or its runtime databases copied.

## Phase one

- Retain Pixie Studio, Browserbase contexts, verified browser operations, REST/OpenAPI, MCP, encrypted account secrets, and run evidence.
- Render hosts the Node/Python runtime and Studio together. A single instance uses a persistent disk for SQLite and execution evidence.
- Supabase supplies existing allowlisted user authentication. The legacy Edge Function proxy remains optional; the new runtime supports direct authenticated requests so it does not repoint the original gateway.
- A private Supabase Storage bucket is reserved for user-uploaded documents. Moving live execution state to Postgres is a separate, explicit migration, not implied by enabling Supabase authentication.
- Plaid mock discovery is opt-in with `PLAID_PROVIDER=mock`. It uses synthetic transactions and exposes `GET /v1/finance/discovery` and MCP `discover_recurring_bills`. It does not create tasks, connect banks, establish current balances/due dates, or initiate payments.
- Plaid Sandbox authentication has been checked independently; a successful credential check is not a completed Transactions integration.

## Local run

Install dependencies and build with `npm ci` and `npm run build`. Private settings are in the git-ignored `.env`. Run `node scripts/start-runtime.mjs`. Studio shares the API origin when its production build exists.

## Deployment

`node scripts/deploy-personal-render.mjs` uses the explicit allowlist in `scripts/personal-render-environment.mjs`. Set `PIXIE_REPO_URL` to the fresh private repository URL. It creates only `pixie-personal` and does not update the old `pixie-hackathon` service. Runtime keys and the encryption key must remain stable across redeploys. Back up the encryption key separately from the database.

Render receives a minimal set of credentials; the Render deployment key and production Plaid credentials are not forwarded. Only public Supabase client settings enter the browser build. The runtime's installation-specific Browserbase cleanup tag prevents the new service from reclaiming the old service's sessions.

## Next phase

Add Plaid Sandbox Transactions, inbox/list/task persistence and consent, photo upload plus Reducto extraction, secure expiring credential links, and the PG&E read/prepare/verify workflow. Add Notte, smol and traceroot after the existing deployment path is verified. Do not describe a submitted payment as posted, and do not replay payment writes during tests or authentication recovery.
