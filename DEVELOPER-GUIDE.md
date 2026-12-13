# Developer guide

This guide starts a new checkout without access to the original developer's machine. Start with [README.md](README.md), then use the sections below for the complete live demo.

## 1. Install and initialize

Use Node.js 24 or newer (Board requires at least 22.18), npm, Python 3.12, uv, and Git. Docker is not required for this demo. smol provides the remote VM; Notte provides its browser. Local Chrome is only needed for the inherited local-browser workflows.

```sh
npm ci
npm run demo:setup
npm run build
npm run demo:local
```

`demo:setup` creates `.env` from `.env.example` if necessary, makes it mode 0600, and generates distinct owner/developer/client/other-tenant keys plus the encryption key. It preserves populated credentials. Never overwrite an existing `.env` with the example.

Studio and API share http://127.0.0.1:4180. Sign in with the private `GATEWAY_OWNER_TOKEN`. `demo:local` runs the TypeScript API and serves the built Studio. Rebuild Studio after UI edits and restart the process after API edits. State is in `.pixie/local/`, not the checked-in source.

Without remote keys, mock recurring-bill discovery and offline tests work. Remote jobs report unconfigured integrations rather than silently substituting a local worker.

## 2. Enable the live browser path

Add these server-only settings to `.env`:

| Setting | Purpose |
|---|---|
| `NOTTE_API_KEY` | Remote browser session |
| `SMOL_CLOUD_TOKEN` | Isolated Python worker VM |
| `TRACEROOT_API_KEY` | Project key accepted by trace ingestion |
| `TRACEROOT_HOST_URL` | Optional alternative host; default is app.traceroot.ai |
| `OPENAI_API_KEY` | Constrained repair proposal |
| `PIXIE_REPAIR_MODEL` | Tested default: gpt-5.4-mini |

No model key is sent to smol. The remote worker follows a reviewed action plan. The repair model runs on the server and receives only bounded synthetic action labels and a failure description, with response storage disabled.

Notte cannot navigate to your laptop's loopback address. Start an authenticated ngrok agent against port 4180, using a domain you own:

```sh
ngrok http 127.0.0.1:4180 --url https://YOUR-DOMAIN --inspect=false
```

Set `PIXIE_LOCAL_PUBLIC_URL=https://YOUR-DOMAIN` in `.env` and restart `npm run demo:local`. Keep both processes running. The endpoint should return JSON from `/health` and `/ready`. `/mcp` requires a client bearer token; Studio and private evidence require authentication. Disabling ngrok inspection keeps request authorization headers out of its local inspector.

The local dashboard and remote worker must use the same origin. Do not set the origin to the Render installation while running a local payment ledger: its temporary simulator capabilities belong to this database only.

## 3. Connect an agent

From the checkout root:

```sh
codex mcp add pixie -- node "$PWD/scripts/mcp-local-bridge.mjs" https://YOUR-DOMAIN/mcp
```

Use an absolute Node executable if your desktop app cannot resolve `node`. The bridge resolves this checkout's `.env`, reads `GATEWAY_CLIENT_TOKEN`, and proxies tools over authenticated Streamable HTTP. It never prints the key. New MCP configuration may require a new conversation or connection reload.

Useful tools:

- `discover_recurring_bills`, `track_recurring_bill`, `list_personal_tasks`
- `review_pge_demo`, `get_pge_demo_run`, `pge_partner_status`
- `prepare_pge_payment`, `get_pge_payment`, `execute_pge_payment`
- `improve_pge_payment`, `list_pixie_work`, `run_pixie_work`

`prepare_pge_payment` returns a secure Studio approval link. The client role cannot call the approval endpoint. Approval is an explicit owner/developer action on the exact proposal.

## 4. Run the payment and improvement demo

1. Create/select a synthetic account in Studio. Run an **unpaid** bill review. Wait for completion and successful trace export.
2. Under “PG&E · approve and pay,” refresh reviews, select that review, and prepare a proposal. Default cap is $200; amount is $192.18.
3. Inspect amount, demo funding account, cap, and expiration. Click the explicit simulated-payment approval button.
4. Run the approved payment. On a fresh tenant, skill v1 expects an old button label and safely fails before any debit.
5. Click “Analyze failure, improve, and rerun,” or use the matching MCP tool. The model can propose only the observed replacement button label. Server validators preserve the origin, mutation contract, verification, amount, funding, and authorization.
6. Wait for the verified receipt. Inspect both attempts, screenshots, Traceroot IDs, and the one-case before/after evaluation.

Approval lasts ten minutes. Expired or altered approvals, autopay/scheduled bills, wrong amounts, insufficient caps, revoked capabilities, and duplicate payments are refused. Daily spend is rolling 24 hours per tenant. The limit applies to the simulator ledger, not API-provider usage charges.

Skill v2 is promoted only after the rerun verifies one receipt under the same approval. It persists across restarts. On an already-promoted tenant, a new synthetic account demonstrates successful reuse of v2. Do not reset the skill or ledger while a run is active. For a clean first-failure demonstration, use a separate installation/data directory and fresh installation keys.

Live acceptance:

```sh
PIXIE_SMOKE_URL=https://YOUR-DOMAIN node scripts/smoke-pge-payment.mjs
# Restart the server, then confirm the same receipt and evaluation survived:
PIXIE_SMOKE_URL=https://YOUR-DOMAIN node scripts/smoke-pge-payment.mjs --verify-existing
```

This test creates a synthetic account, makes real provider calls, grants explicit test-owner approval, and posts a simulated receipt. It expects fresh skill v1 and writes private reports under `.pixie/checks/`.

## 5. Vercel Board

Board is opt-in. Authenticate the Vercel CLI for the intended team, or provide `BOARD_TOKEN` for a hosted runtime. The Board SDK does not consume `VERCEL_TOKEN`; that variable is for other Vercel tooling.

Set `VERCEL_TEAM_ID`, choose a dedicated channel, and create it privately **before** enabling synchronization. Run `npm run demo:board:setup` after setting the team and channel, or use the official Board SDK/current CLI. The setup command refuses to alter an existing channel and enables Pixie only after private creation is confirmed. Do not reuse a public/synced channel for personal records.

```dotenv
PIXIE_BOARD_ENABLED=1
PIXIE_BOARD_CHANNEL=pixie-personal-demo
VERCEL_TEAM_ID=team_your_team
# Hosted only, unless the local CLI is not signed in:
BOARD_TOKEN=
```

Pixie writes as the `pixie` profile, narrowed to read/post/react/label in that channel. It creates an idempotent task from a proposal, blocks while awaiting approval, claims it before execution, and reports the independently checked result. Board cancellation/blocking is checked before execution; revoke an in-flight approval in Studio for immediate server-side invalidation. A Board reply never approves or increases spending.

The outbox survives restarts and retries without duplicate posts. Owner-triggered `/v1/personal/board/sync` can import earlier synthetic audit history with its source timestamps and reconcile a stored verified result. Imported history is not a claim that Board coordinated those earlier runs live.

The official Board package includes a loopback inspector:

```sh
node apps/api/node_modules/@vercel/board/dist/cli.mjs inspect --team TEAM_ID --port 4190 --no-open
```

Keep that inspector on loopback. It acts with your Board identity; do not expose it through ngrok. Studio provides authenticated, scoped inspection and approved-task execution through the public app instead.

To verify a new Board-managed bill after skill v2 was promoted:

```sh
PIXIE_SMOKE_URL=https://YOUR-DOMAIN node scripts/smoke-board-payment.mjs
```

This creates a fresh synthetic account, confirms the task cannot run before owner approval, observes a real Board claim, executes the saved v2 skill, and checks the completed task and receipt. It uses the existing private channel and incurs live provider usage.

## 6. Tests and source map

```sh
npm run typecheck
npm run lint
npm test
npm run worker:test
```

- `apps/api/src/pge-payments.ts`: immutable proposals, approval binding, caps, idempotent ledger.
- `pge-payment-definition.ts`: exact simulator contract and narrow remote write allowlist.
- `pge-demo.ts`: Notte/smol execution, verification, repair evaluation, promotion.
- `pge-repair.ts`: bounded OpenAI Responses request.
- `board-work.ts`: scoped task claims and durable outbox.
- `apps/studio/src/PgePayment.tsx`, `PixieWork.tsx`: owner interface.
- `workers/jev/gateway_worker`: reviewed controller, policy, extraction and evidence.
- `scripts/dev-local.mjs`, `mcp-local-bridge.mjs`: local runtime and Codex transport.

Some inherited browser/Postgres tests are environment-gated. Passing offline tests does not prove live providers or actual PG&E merchant integration. Label acceptance artifacts by environment and provider mode.

## 7. Deployment and recovery

The working deployment pattern is Render Node runtime + persistent disk, with optional Supabase identity/private object storage. Build the workspace and run the existing native runtime bootstrap. The private-release scripts are specific to the original Render/Supabase installation; a fresh developer should configure their own service and credentials rather than run them blindly.

SQLite, payment ledger, outbox and evidence must share durable storage and a single active API instance. Do not run two API processes against the same SQLite file. The optional Postgres execution path does not migrate all personal-payment tables.

After a restart, interrupted payment runs require inspection. A posted ledger receipt blocks resubmission even when browser verification or trace export failed. Never retry a potentially posted write merely because a browser run errored. Inspect receipt, authorization and evidence first.

Keep `.env`, databases, browser profiles, screenshots, tokens, and `.pixie/` artifacts out of Git. Private screenshots are authenticated. Browser execution links are short-lived capabilities, never Board content. No production Plaid secret or real PG&E payment should be used for this demo.
