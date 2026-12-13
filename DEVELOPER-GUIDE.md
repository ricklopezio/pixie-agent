# Developer guide

This guide starts a new checkout without access to the original developer's machine. Start with [README.md](README.md), then use the sections below for the complete live demo.

## 1. Install and initialize

### Unified personal-agent demo

Studio starts with Today, Inbox, To-dos, and Drive. Your Agent contains Routines, Runs, Connections, then Activity. A compact Usage budget card above Sign out opens the full report. To-dos groups lists and filters new, review, recurring, and completed tasks. Runs shows saved execution events and typed contracts; older reference contracts are explicitly distinguished from recorded snapshots. The task inspector keeps owner approval, funding choice, receipt, structured decision evidence, and Board coordination together. MCP `get_personal_workspace` reads those same persistent items. Explicitly link a bank-discovered responsibility to its provider account; they are different account identities.

Usage reports provider metadata for the UTC calendar month. Missing tokens, costs, and durations remain unknown; estimates and Factory credits are separate from actual USD. Published-rate estimates include only supported recorded units, with rate sources and exclusions shown in Usage; they are not complete invoices. Owner-confirmed monthly budgets block new partner runs and repair work when recorded actual charges reach the threshold. Missing provider charges and concurrent work mean this is an observed-cost threshold, not a universal billing cap.

For the real partner path set `PIXIE_PARTNER_ENGINE=live` and `PIXIE_REPAIR_PROVIDER=factory`. The first setting enables bounded Jev decisions for read-only reviews in smol; payment writes remain constrained. Factory requires the official `droid` CLI installed and signed in on the runtime host (`PIXIE_FACTORY_EXECUTABLE` may specify its absolute path). It runs in an isolated temporary working directory with only a read tool, receives sanitized synthetic labels, and returns a strictly validated data patch. Artifacts stay under the private data directory. No server/provider credentials are included in its prompt or inherited environment other than Factory's own optional credential.

1. In Inbox connect a **Plaid Sandbox** test bank. The real Plaid Link UI handles connection; its terms/consent are the owner's action. Explicit demo seeding creates synthetic recurring transactions through Plaid's Sandbox API. Jev suggests a list; the owner consents before tracking.
2. Select the PG&E responsibility in Bills and explicitly choose its provider account. The secure connection page accepts only the displayed synthetic credentials. It opens a real Notte viewer for synthetic MFA, independently verifies login, and saves the browser profile. Real PG&E credentials are deliberately rejected in this phase. See [handoff details](docs/notte-login-handoff.md).
3. Review the simulated bill with Jev, Notte and smol. Prepare a payment and choose one server-listed saved synthetic method. The Business and Personal demo cards each have an illustrative $1.50 fee; this is fixture data, not a statement of actual PG&E fees. Approval binds the bill amount, total including fee, funding and date. Limits cover the total.
4. Execute normally, or deliberately choose **Test changed-button regression** on an approved, unexecuted proposal. This tests the old label without resetting the stored skill or ledger. Inspect the safe failure, ask Factory to propose its label patch, and inspect the independently evaluated rerun and receipt.
5. Ask another connected assistant for the same work item/result. Enable monthly tracking if desired; Pixie's durable recurrence creates next-action tasks only and does not approve future payments. smol executes jobs; it is not the scheduler.

Acceptance commands (live provider usage; simulator payments only):

```sh
node scripts/smoke-plaid-link.mjs
node scripts/smoke-factory-payment.mjs
```

The Sandbox smoke uses Plaid's official test-token API to exercise backend exchange without accepting Link terms for the owner. Browser Link launch and backend smoke are distinct checks. Preserve reports in `.pixie/checks/`; never publish credentials or signed viewer links.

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

No model key is sent to smol by default. The remote worker follows a reviewed action plan. The repair model runs on the server and receives only bounded synthetic action labels and a failure description, with response storage disabled.

### Optional: live Jev decisions for read-only bill reviews

Set `PIXIE_PARTNER_ENGINE=live` (default `scripted`) to let the Jev TypeSafe model choose the browser action in synthetic bill reviews. It uses the existing `TYPESAFE_API_KEY`, or `JEV_API_KEY` as an alias. The server refuses to start in live mode without that key, and rejects any other value of the setting.

- Only reviews use live decisions. Simulated payments, the v1 to v2 repair, and the rerun stay scripted under the unchanged approval, cap, and duplicate checks.
- A live review starts at `/demo/pge/<scenario>/start`, one link away from the bill. The model must choose the “View synthetic bill” link (one click, one action, at most one model decision), then the unchanged bill checkpoint, extraction, and verification run. If the model chooses anything else, the run is blocked and goes to review. A live review that reports no model call or no action is never marked complete.
- Before creating a VM, the smol worker accepts a live command only for that exact reviewed read definition, with no account secrets, inputs, or scripted steps. It refuses writes, edited definitions, and commands sent without a key.
- Only `TYPESAFE_API_KEY` goes into the VM's process environment. It never goes into the uploaded job JSON, run events, or logs, and worker output is redacted before parsing. No other server credential is forwarded. The worker uses its default model; there is no model override setting.
- `GET /v1/personal/pge/integrations` and the `pge_partner_status` MCP tool report `engine` and `decisions` (review/payment engines, provider, model, whether the key is configured, and which secret names are sent to the VM).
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

Live Jev review acceptance (with `PIXIE_PARTNER_ENGINE=live` and the key in `.env`, after restarting the server):

```sh
PIXIE_SMOKE_URL=https://YOUR-DOMAIN node scripts/smoke-pge-partners.mjs
```

First confirm the status reports `"engine": "live"` and `decisions.keyConfigured: true`. The smoke script runs four synthetic reviews but does not yet check the engine. For each run ID it prints, read `GET /v1/personal/pge/runs/<id>` and confirm that the `smol.execute` stage has `engine: "live"`, there is at least one `model_call` event for checkpoint `open-bill`, and there is one `action` event for “View synthetic bill”. Also confirm that completed results show `decisionEngine: "live"` and that the incomplete scenario still ends in `needs_review`. Offline tests do not prove this path. Only this live run does.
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

## Shared routine management

Studio's Routines screen and MCP use the same versioned automation records. MCP tools are `list_routines`, `get_routine`, `create_routine`, `update_routine`, and `archive_routine` (also restores). REST equivalents live under `/v1/personal/routines`. Mutations require `confirmed: true`; updates and archive/restore require the `version` returned by the last read as `expectedVersion`. Stale edits fail rather than overwrite another client's work.

Client keys can propose read-only drafts with caller-supplied inputs; they cannot bind stored secrets or gain publishing/payment authority. Account-scoped keys cannot create workspace-wide routines. Published updates create a separate draft; publishing remains an explicit reviewed Studio workflow. Archive is recoverable, blocks new invocations, and retains revisions, runs, and receipts. Restoring does not publish a draft.

To connect Factory to the same workspace without copying a key into its configuration, run from your private checkout:

```sh
droid mcp add --type stdio pixie-personal node "$PWD/scripts/mcp-local-bridge.mjs" https://YOUR-DOMAIN/mcp
droid mcp list
```

Both Factory and Codex can manage routine drafts through this bridge. Demonstration recording still takes place in the protected recording/testing editor; CRUD does not automatically watch arbitrary desktop tabs or publish a recorded workflow.

## Agents map

Agents sits below Drive and opens the React Flow map; Connections remains the account/key/API Explorer page. The map uses `/v1/personal/connect`: actual registered MCP tools, metadata-only invocation counts, outcomes, durations, and client-reported names. Telemetry starts when instrumentation is installed; earlier calls are not reconstructed or inferred from provider billing. Only owners see tenant-wide aggregates; other keys see their own activity.

A tested integration can be marked through owner-confirmed `POST /v1/personal/connect/integrations` with `{ "name": "Claude", "confirmed": true }` (also Codex or Factory). This persists workspace-specific setup verification, not proof of current online presence or authenticated application identity. A fresh install starts without verified integrations. Tool arguments, results, account data, and access keys are not recorded by this map. Reconnect an MCP client after restarting the API if its old protocol session expires.
