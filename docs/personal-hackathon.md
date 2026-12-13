# Pixie Personal

**Turn any agent into a personal agent. Dependable personal operations.**

Fresh private repository based on the newer `pixie-hackathon` implementation. The older Pixie repository remains a reference. Neither source working tree is modified or its runtime databases copied.

## Phase one

- Retain Pixie Studio, Browserbase contexts, verified browser operations, REST/OpenAPI, MCP, encrypted account secrets, and run evidence.
- Render hosts the Node/Python runtime and Studio together. A single instance uses a persistent disk for SQLite and execution evidence.
- Supabase supplies existing allowlisted user authentication. The legacy Edge Function proxy remains optional; the new runtime supports direct authenticated requests so it does not repoint the original gateway.
- Private Supabase Storage uploads and expiring downloads are implemented for JPEG, PNG and PDF documents; Studio includes a document panel. A separate private bucket holds checksum-verified deployment bundles. Moving live execution state to Postgres is a separate, explicit migration, not implied by enabling Supabase authentication.
- Plaid mock discovery is opt-in with `PLAID_PROVIDER=mock`. It uses synthetic transactions and exposes `GET /v1/finance/discovery` and MCP `discover_recurring_bills`. It does not create tasks, connect banks, establish current balances/due dates, or initiate payments.
- Plaid Sandbox Transactions is implemented with a dedicated synthetic scenario and 180 days of requested history. Discovery identifies PG&E, Netflix and AT&T; income and the one-off purchase are excluded. Set `PLAID_PROVIDER=sandbox`. No real bank is linked.
- Consented tracking saves a recurring responsibility and a current next-action task in Bills. Repeating the same request does not duplicate that task. MCP exposes `track_recurring_bill` and `list_personal_tasks`. This does not schedule or authorize payments.

## Local run

Install dependencies and build with `npm ci` and `npm run build`. Private settings are in the git-ignored `.env`. Run `node scripts/start-runtime.mjs`. Studio shares the API origin when its production build exists.

## Deployment

`node scripts/deploy-personal-render.mjs` uses the explicit allowlist in `scripts/personal-render-environment.mjs`. Set `PIXIE_REPO_URL` to the fresh private repository URL. It creates only `pixie-personal` and does not update the old `pixie-hackathon` service. Runtime keys and the encryption key must remain stable across redeploys. Back up the encryption key separately from the database.

Render receives a minimal set of credentials; the Render deployment key and production Plaid credentials are not forwarded. Only public Supabase client settings enter the browser build. The runtime's installation-specific Browserbase cleanup tag prevents the new service from reclaiming the old service's sessions.

## Next phase

Add general inbox/list organization, scheduled task generation, Reducto extraction, secure expiring credential links, and the PG&E read/prepare/verify workflow. Add Notte, smol and traceroot after the existing deployment path is verified. Do not describe a submitted payment as posted, and do not replay payment writes during tests or authentication recovery.

## Private bundle deployment fallback

Render could not fetch the new private GitHub repository through its existing Git connection. Rather than publish the source or expand GitHub permissions, `upload-release.mjs` archives committed source (no `.env`, databases, or runtime evidence) into a private Supabase bucket. The native Render builder downloads it using its server-side storage key and verifies its SHA-256 digest before extraction. A public Render example repository supplies only the bootstrap checkout; it is not the application source. The explicit build command replaces its build/start behavior.

Run `node scripts/upload-release.mjs`, then `node scripts/update-personal-render.mjs` to publish a committed revision. Render builds the actual private app and pinned worker. `NODE_VERSION` selects Node 24; the worker uses a managed Python 3.12 installation explicitly, avoiding Render's Python environment wrappers. Deployments remain manual.

`node scripts/smoke-personal.mjs` verifies authenticated discovery, consent, deduplication, MCP task retrieval, private upload, and expiring download. Override `PIXIE_SMOKE_URL` for the hosted service. Results are saved privately under `.pixie/checks/`. These smoke tests use only synthetic transactions and documents.

## Verified first-version behavior

- Local full JavaScript suite, type checks, lint, and Python worker tests passed. Browser-only and external Postgres tests retain their explicit environment gates.
- The authenticated seven-check smoke flow passed locally and on the hosted service with Plaid Sandbox. Local restart retained the same task and document IDs.
- The actual Browserbase → worker → verification → publication → REST result flow passed locally using the public Hacker News website. It uses scripted browser decisions, not a claim of model self-improvement.
- A hosted smoke attempt found project-global Browserbase context-name collisions between installations. New context names include an installation label and unique suffix; persisted context IDs remain stable. A regression test protects this.
- Real PG&E authentication/payment, Reducto extraction, Notte/smol/traceroot adapters, and a phone-client connection are not yet validated.

### Hosted acceptance result

The hosted Browserbase → Python worker → independent verification → publication → client REST result flow passed using Pixie's own public Studio sign-in heading. This is an infrastructure smoke operation, not a merchant/payment demonstration. Hacker News rate limiting was captured as `needs_review`; its verification checks were retained, not weakened.

Hosted bill discovery, consented task tracking, MCP retrieval, and private file upload/download passed after redeployment. The task and file IDs matched the pre-deploy baseline.
