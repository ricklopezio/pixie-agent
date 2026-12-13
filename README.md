# Pixie Agent

**Turn any agent into a personal agent. Dependable personal operations.**

Pixie gives Codex and other MCP clients persistent personal tasks, reviewed browser operations, owner approvals, and independently checked results. Pixie Studio lets the owner inspect the work; Vercel Board coordinates its task lifecycle.

The current demo discovers a synthetic recurring PG&E bill, reviews it in a real Notte browser from a smol machine, requires exact owner approval, submits a simulated payment under hard spending limits, and verifies the browser receipt against the persisted simulator ledger. Traceroot records the execution stages. When a seeded button-label regression stops the old skill, OpenAI proposes a constrained repair and Pixie evaluates a rerun under the same approval.

**No real bank account or PG&E account is connected by this demo. No real payment network is called.** Remote browser, VM, model, and tracing providers are real services and can incur usage charges.

The unified workspace adds real Plaid Sandbox Link onboarding and Jev list classification, a protected Notte login/MFA handoff against the synthetic provider, saved synthetic funding choices with fee-inclusive approval, and Factory Droid as an optional constrained repair worker. Set `PIXIE_PARTNER_ENGINE=live` and `PIXIE_REPAIR_PROVIDER=factory` for that path. Structured decisions, evaluations, screenshots and receipts remain inspectable. Monthly tracking schedules the next review task; it never grants recurring payment authority. See the [end-to-end developer walkthrough](DEVELOPER-GUIDE.md#unified-personal-agent-demo).

## Start locally

Requires Node.js 24+, npm, Python 3.12, [uv](https://docs.astral.sh/uv/), and Git. The dashboard and offline tests need no provider keys.

```sh
git clone https://github.com/ricklopezio/pixie-agent.git
cd pixie-agent
npm ci
npm run demo:setup
npm run build
npm run demo:local
```

Open **http://127.0.0.1:4180**. Sign in using `GATEWAY_OWNER_TOKEN` from your private `.env`. The setup command generates distinct installation keys without printing them. It preserves existing provider credentials.

For the complete remote-browser demo, add `NOTTE_API_KEY`, `SMOL_CLOUD_TOKEN`, `TRACEROOT_API_KEY`, and `OPENAI_API_KEY` to `.env`, expose port 4180 through an HTTPS tunnel, and set `PIXIE_LOCAL_PUBLIC_URL` to that origin before restarting. See [DEVELOPER-GUIDE.md](DEVELOPER-GUIDE.md). Optionally, set `PIXIE_PARTNER_ENGINE=live` with the existing `TYPESAFE_API_KEY`/`JEV_API_KEY` so the Jev model makes browser decisions in read-only bill reviews. Payments remain scripted.

## Connect Codex

```sh
codex mcp add pixie -- node "$PWD/scripts/mcp-local-bridge.mjs" http://127.0.0.1:4180/mcp
```

For a tunnel, replace the URL with `https://YOUR-DOMAIN/mcp`. Reload MCP connections or open a new Codex conversation. The bridge reads the client token from the protected `.env`; it does not put credentials into Codex configuration or command arguments.

Try: “Discover recurring demo bills, ask me which to track, then review the unpaid PG&E demo bill.” Payment proposals return a Studio approval link. MCP clients cannot approve their own payments.

## Demo path

1. Discover and optionally track a monthly bill from mock or Plaid Sandbox transactions.
2. Review the unpaid synthetic PG&E bill through Notte and smol.
3. Prepare the exact $192.18 payment with a maximum of $200. Approve it in authenticated Studio.
4. Run skill v1. The seeded UI change stops it without a debit.
5. Ask Pixie to improve that failed run. OpenAI proposes only a button-label correction.
6. Verify one simulated receipt, the unchanged approval and cap, and the measured 0/1 → 1/1 result on that controlled case.
7. Inspect task intake, claim, failure, and checked result in the private Vercel Board channel and Studio.

The verified skill v2 persists for later bills. The simulator permits one payment per account and synthetic billing period. Use a fresh **synthetic account** for an additional independent demo bill; do not delete the ledger to bypass duplicate protection.

## Architecture

```mermaid
flowchart LR
  Codex[Codex / MCP client] --> Pixie[Pixie API]
  Studio[Pixie Studio / owner approval] --> Pixie
  Board[Vercel Board / task lifecycle] <--> Pixie
  Pixie --> DB[(SQLite: approvals, receipts, audit, outbox)]
  Pixie --> Notte[Notte browser]
  Pixie --> Smol[smol isolated Python worker]
  Smol --> Notte
  Notte --> Simulator[Approved payment simulator]
  Pixie --> Verify[Independent receipt verification]
  Pixie --> Traceroot[Traceroot stage spans]
  Pixie --> Repair[OpenAI constrained repair proposal]
```

Board never grants payment authority. The server enforces exact amount, funding, approval expiration, a $200 per-payment ceiling, a rolling $1,000 tenant ceiling, and duplicate prevention. Browser capabilities stay server-side and expire. A durable outbox retries Board updates with idempotent message IDs. Completion requires checked receipt evidence.

## Verification and collaboration

```sh
npm run typecheck
npm run lint
npm test
npm run worker:test
```

Live acceptance, with the four partner keys and a running HTTPS origin:

```sh
PIXIE_SMOKE_URL=https://YOUR-DOMAIN npm run demo:payment
PIXIE_SMOKE_URL=https://YOUR-DOMAIN node scripts/smoke-pge-payment.mjs --verify-existing
```

The live payment acceptance intentionally expects the initial skill v1. Run it on a fresh installation before the repair is promoted; an already-promoted installation starts with v2. See the developer guide for repeat verification.

- [Developer setup, configuration, and troubleshooting](DEVELOPER-GUIDE.md)
- [Agent/Factory collaboration and safety contract](AGENT-GUIDE.md)
- [Payment and Board design](docs/payment-and-board.md)
- [Hackathon judging evidence](docs/hackathon-judging.md)

The repository retains the earlier Browserbase, workflow authoring, publication, and optional Postgres execution foundation. Some internal packages still use the `gateway` name. The personal demo uses a single Node process and durable SQLite storage; multiple replicas require additional coordination.
