# Pixie Personal

**Turn any agent into a personal agent. Dependable personal operations.**

See [the personal-agent rebuild scope and deployment guide](docs/personal-hackathon.md). The inherited framework documentation below describes the existing foundation; planned bill-management features are documented separately.

**Your business processes, callable by your agents.**

Website: [pixie.so](https://pixie.so/)

Pixie is an open-source CLI and developer workspace for building, testing, publishing, and running customer-owned browser workflows. The runtime exposes versioned operations through REST, OpenAPI, and MCP. Studio shows the workflow, decision trace, verification, and evidence.

## Quick start: create a Hacker News endpoint

[![Real Hacker News quick-start terminal recording](docs/media/hacker-news-quickstart.gif)](docs/media/hacker-news-quickstart.mp4)

[Watch/download MP4](docs/media/hacker-news-quickstart.mp4) · [Full-timing terminal recording (.cast)](docs/media/hacker-news-quickstart.cast)

Recorded against live Hacker News using local Chrome with no model or Browserbase keys. The preview shortens idle waits; output comes from the actual successful run. Recording uses alternate local ports 4188/5190 to avoid an existing demo; the commands below use defaults 4180/5173. To record your own run after starting the runtime: `node scripts/record-hn-demo.mjs` (writes the `.cast`; preview rendering is separate).

Requires **Node 22.13+**, npm, **Python 3.12+**, [uv](https://docs.astral.sh/uv/getting-started/installation/), Git, and Google Chrome or Chromium. macOS/Linux are the primary development targets; Windows users should use a compatible Chrome installation and configure its path if needed.

```sh
git clone https://github.com/ricklopezio/pixie.git
cd pixie
npm ci
cp .env.example .env
npm run build
npm run worker:sync
npm run pixie -- dev --scripted --headless
```

Keep that terminal running. In a **second terminal**, from the same checkout:

```sh
npm run demo:hn -- --limit 5
# Optional title + hostname filters (AND semantics):
npm run demo:hn -- --q AI --domain github.com --limit 5
```

No API keys are required. With blank Browserbase settings, Pixie launches **local Chrome in its own profile**, never your personal browser profile. `--scripted` disables model calls; it still reads the **real Hacker News website**, not a fixture. The reviewed template has no clicks or text-entry steps.

The command creates a workflow from `hn-front-page`, applies its reviewed definition, tests browser extraction, publishes a version after a separate smoke test, invokes the endpoint, and retrieves a filtered result. It prints the workflow/run IDs, OpenAPI URL, and Studio link. Results and reusable URLs are saved in `.pixie/hacker-news/` (git-ignored). Each invocation creates a new demo workflow. An empty filtered result is valid; live headlines change.

Studio: **http://127.0.0.1:5173** (developer token `dev-token-local`). API: **http://127.0.0.1:4180** (client token `client-token-local`). These tokens are loopback development defaults only. Omit `--headless` to see the dedicated browser. If Chrome is not detected, set `GATEWAY_CHROME_PATH` to its executable.

### Filter the same snapshot without another browser run

Use the `resultUrl` printed by the demo or saved in `.pixie/hacker-news/demo.json`:

```sh
curl -G 'http://127.0.0.1:4180/v1/automations/AUTOMATION_ID/runs/RUN_ID/result' \
  -H 'Authorization: Bearer client-token-local' \
  --data-urlencode 'q=AI' \
  --data-urlencode 'domain=github.com' \
  --data-urlencode 'limit=5'
```

`q` is a case-insensitive title substring. `domain` matches the hostname and its subdomains; relative story links resolve to `news.ycombinator.com`. `limit` is an integer from 1–100. Filters combine with AND and preserve front-page order. They operate on **one verified front-page snapshot**, not HN's entire archive. The response includes source/match/returned counts. Verification checks describe the unfiltered snapshot; saved evidence remains unchanged. Omit query parameters for the original full result. Unknown or invalid filters return HTTP 400. Filters are currently REST result-query parameters, not MCP tool arguments.

### Optional Browserbase and model keys

Set **both** `BROWSERBASE_API_KEY` and `BROWSERBASE_PROJECT_ID` in `.env` **before starting the runtime** to select Browserbase automatically in `demo:hn`. This creates a hosted session/context and may incur provider charges. No HN login is required. Use `--browser local` to override, or `--browser browserbase` to require hosted execution. Missing either setting in automatic mode uses local Chrome; an explicit Browserbase request with missing settings fails clearly. Provider outages are reported rather than silently switching sessions.

`JEV_API_KEY` (or `TYPESAFE_API_KEY`) is only needed for general model-driven workflows started without `--scripted`. Supabase and Render are **not required** for this local quick start. Their optional variables are documented in [.env.example](.env.example) and the [hosted demo guide](docs/hosted-demo.md). Do not overwrite an existing `.env`.

## Tech stack and architecture

TypeScript/Node: CLI, Fastify API, SQLite job/evidence state, React/Vite Studio, OpenAPI and MCP. Python: pinned Jev Ultrafast browser worker. Chrome communicates over CDP; Browserbase optionally hosts the browser. The prototype animation uses Framer Motion and is separate from real execution.

```mermaid
flowchart LR
  CLI[Pixie CLI / Hacker News demo] --> API[Fastify gateway]
  Studio[React Studio] --> API
  Agent[Agent: REST / MCP] --> API
  API --> DB[(SQLite: versions, jobs, evidence)]
  API --> Worker[Python browser worker]
  Worker --> Local[Local Chrome: default]
  Worker --> BB[Browserbase: optional]
  Local --> HN[Public Hacker News page]
  BB --> HN
  Worker --> Verify[Deterministic extraction and verification]
  Verify --> API
  API --> Filter[Snapshot filters: q, domain, limit]
```

Hosted deployments add Supabase Auth/Edge Functions in front of Render. Supabase stores exported publications and accepted result evidence; live job state remains on Render's persistent SQLite disk.

## The same workflow, step by step

Instead of the demo helper, use the CLI directly while the runtime is running:

```sh
npm run pixie -- create "Hacker News" \
  --url https://news.ycombinator.com/news --template hn-front-page
# Substitute the returned ID for WORKFLOW below.
npm run pixie -- definition get WORKFLOW -o /tmp/pixie-definition.json
npm run pixie -- definition set WORKFLOW /tmp/pixie-definition.json
npm run pixie -- test WORKFLOW --account acct_demo --input '{}' --follow
npm run pixie -- publish WORKFLOW
npm run pixie -- invoke WORKFLOW --revision 1 --account acct_demo --input '{}' --follow
npm run pixie -- mcp call list_operations --args '{}'
npm run pixie -- openapi WORKFLOW
```

This manual example uses the bootstrapped local `acct_demo` browser. The demo helper creates its own account and selects Browserbase when configured.

`publish` runs a separate smoke test before activating the revision. The definition, input schema, output schema, and verification are shared across the REST and MCP interfaces. `--json` supports scripts. Run `npm run pixie -- --help` for recording, adapters, repair review, rollback, API keys, accounts, and deployment commands.

For a separate customer workspace, optionally `npm link`, then `pixie init my-company`, `cd my-company`, and `pixie dev`. Runtime state and browser profiles live in that workspace's ignored `.pixie/runtime` directory. The framework's source stays in its checkout.

## Providers

Configuration is environment-only: no interactive provider onboarding. Supply the same variables in your deployment service environment. `pixie providers` and `pixie doctor` validate readiness without asking for or printing keys.

| Category | Working integration | Required settings |
|---|---|---|
| Decisions | Jev through the pinned Ultrafast worker | `JEV_API_KEY` or `TYPESAFE_API_KEY` |
| Browser | Local Chrome, or Browserbase contexts and login handoff | Browserbase API key + project ID for hosted sessions |
| Backend | Local SQLite runs; optional Supabase publication catalog and Auth validation | Supabase URL + secret key for catalog; public key + user allowlist for Auth |
| Hosting | Trigger deployments to an existing Render runtime | Render API key + service ID + deploy opt-in |

Kernel, Convex, AWS, and Azure are planned alternatives, not implemented integrations.

### Supabase

The URL is required in addition to the keys. Apply the catalog schema to **your** project using its SQL Editor:

```sh
npm run pixie -- backend sql
npm run pixie -- backend check
npm run pixie -- backend push WORKFLOW
```

The catalog stores review exports of published workflows, excluding runtime credentials and raw evidence. Versions are insert-only; conflicting revisions fail rather than overwrite. RLS denies browser/client access. The server-side secret key performs publishing.

For optional Supabase Auth, set `SUPABASE_URL`, `SUPABASE_PUBLIC_KEY`, `SUPABASE_OWNER_ID`, and optionally comma-separated `SUPABASE_CLIENT_IDS`. Supply an existing Supabase **user access token** as the gateway bearer token (or Studio developer token). Each JWT is validated with Supabase; only allowlisted users gain access. Hosted Studio supports owner email/password sign-in when its Supabase build configuration is supplied. Gateway API keys remain supported for agents.

**Published endpoint execution supports Supabase Postgres** with `PIXIE_EXECUTION_STORE=postgres`; SQLite remains the default and holds identity, authoring, and the workflow catalog. A hosted read has been verified through Supabase, Render, and Browserbase with durable job state, lease release, and idempotent request reuse. This remains one gateway process per customer installation; it is not a fully replicated gateway. The Render command does not provision a complete production stack. See [Postgres deployment](deploy/postgres/README.md) for explicit migrations and runtime privileges.

### Human login and resumption

Create a Browserbase account with `pixie accounts add --name ... --origin ... --provider browserbase`, then use `pixie connect ACCOUNT` for the protected Studio handoff. An authenticated Browserbase context can be reused after login. Expired sessions need another handoff.

If a read-only run stops at `awaiting_auth`, complete account login and run `pixie resume RUN`. The same run ID and immutable definition/engine snapshot are retained, including across a restart. **The read restarts from its entry point**, rather than claiming to resume the exact browser instruction. Writes cannot be automatically replayed. MCP exposes `resume_run` with the same behavior.

## Going to production

Deploy one isolated stack per customer: **Supabase is the authenticated API front door; Render hosts Studio and the execution worker; Browserbase hosts browser sessions.** TypeSafe/Jev supplies decisions when a workflow needs them. Tested scripted steps and deterministic extraction do not require a model call on every run.

```mermaid
flowchart LR
  Agent["Agent / CLI / API client"] --> Auth["Supabase Auth"]
  Studio["Pixie Studio on Render"] --> Auth
  Agent -->|"Bearer access token"| Edge["Supabase Edge Function: pixie"]
  Studio -->|"Bearer access token"| Edge
  Edge -->|"Validate identity and allowlist"| Auth
  Edge -->|"User token + private proxy credential"| Runtime["Pixie API + worker on Render"]
  Runtime -->|"Model decisions when needed"| Jev["TypeSafe / Jev API"]
  Runtime -->|"CDP execution"| Browser["Browserbase session"]
  Browser --> Portal["Business website / portal"]
  Runtime --> State[("Persistent SQLite: live jobs and evidence")]
  Runtime --> Verify["Deterministic extraction + verification"]
  Verify -->|"Accepted result"| Runtime
  Runtime -->|"Job ID, status and result via Edge Function"| Edge
  Export["Explicit publication / result export"] -->|"Server-only key"| Catalog[("Supabase Postgres: publications and result snapshots")]
  Runtime -.->|"Export reviewed artifacts"| Export
```

The Edge Function starts a job and returns its ID; callers poll status and retrieve the verified result through the same Supabase URL. A browser login does not hold an HTTP request open. Render validates both the forwarded user identity and the private proxy credential.

| Component | Configuration and responsibility |
|---|---|
| Supabase Auth | `SUPABASE_URL`, `SUPABASE_PUBLIC_KEY`, `SUPABASE_OWNER_ID`; optional client allowlist. Each customer uses its own project. |
| Supabase Edge Function | Secrets: `PIXIE_WORKER_URL`, `PIXIE_PROXY_SECRET`, `PIXIE_OWNER_ID`; optional `PIXIE_CLIENT_IDS` and `PIXIE_OPERATOR_IDS`. Forwards authorized requests to Render. |
| Render runtime | `PIXIE_HOSTED=1`, matching `PIXIE_PROXY_SECRET`, `PIXIE_SECRET_ENCRYPTION_KEY`, Supabase Auth settings, and a persistent disk at `/var/data`. Set `GATEWAY_PUBLIC_URL` to the Supabase function URL and `GATEWAY_STUDIO_URL` to hosted Studio. |
| TypeSafe / Jev | Set server-side `TYPESAFE_API_KEY` or `JEV_API_KEY` for `GATEWAY_ENGINE=live`. Do not place it in browser bundles or workflow definitions. |
| Browserbase | Server-side `BROWSERBASE_API_KEY` and `BROWSERBASE_PROJECT_ID`. Stores reusable authenticated browser contexts. |
| Studio build | Public build settings: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLIC_KEY`, `VITE_PIXIE_API_URL`. Never prefix a secret with `VITE_`. |
| Catalog export | Server-only `SUPABASE_SECRET_KEY`. Apply both SQL files under `deploy/supabase/`, then explicitly export accepted publications/results. |

Before upgrading an existing installation with saved account secrets, follow the offline encryption migration in [SECURITY.md](SECURITY.md). Keep the encryption key outside the database and preserve it for recovery. The Render provisioning script validates required environment settings before making requests; it does not update existing services or migrate their data.

Use the supplied `Dockerfile` for Render and `supabase/functions/pixie` for the API front door. The current Docker image uses Browserbase and does not install local Chrome. Local development still defaults to Chrome when Browserbase is not configured.

See the [hosted demo guide](docs/hosted-demo.md) for invocation and export commands. **This is the current deployment architecture, not a claim of full production hardening:** published endpoint jobs can use the private Postgres execution store with leases and recovery controls, while authoring and catalog state remain SQLite on one Render instance. The public catalog tables are exported snapshots. Full installation disaster recovery, evidence retention/storage, and replicated gateway operation remain incomplete. Supabase Storage is a future option; it is not wired into evidence storage today.

## Human-in-the-loop: login, save session, resume

The implemented handoff lets the account owner enter credentials or a one-time passcode in the browser embedded in Studio. Pixie saves the **authenticated session context**, not a username/password pair. Later runs reuse it while valid; expired sessions or new MFA challenges return to the same handoff.

```mermaid
sequenceDiagram
  actor Human as Account owner
  participant Agent as Agent / CLI
  participant API as Supabase API
  participant Worker as Pixie worker on Render
  participant Studio as Pixie Studio
  participant Browser as Browserbase / portal
  Agent->>API: Start published workflow
  API->>Worker: Authorized job request
  Worker-->>API: Job ID
  API-->>Agent: Accepted - poll job status
  Worker->>Browser: Open account's saved context
  alt Session is valid
    Worker->>Browser: Execute read workflow
  else Login or MFA required
    Worker-->>API: Job state: awaiting_auth
    Agent->>API: Poll status
    API-->>Agent: Handoff URL and job ID
    Human->>Studio: Open login handoff
    Studio->>Browser: Open controlled browser session
    Human->>Browser: Enter credentials / one-time passcode via Studio
    Human->>Studio: Click Resume (I'm logged in)
    Studio->>API: Verify account connection
    API->>Worker: Release handoff and verify saved context
    Worker->>Browser: Persist context and check a fresh session
    Worker-->>API: Connection: connected
    Agent->>API: Resume the awaiting-auth run
    API->>Worker: Requeue same job and version
    Worker->>Browser: Restart read from its entry point
  end
  Worker->>Worker: Extract and independently verify result
  Worker-->>API: Completed with accepted result, or needs_review
  Agent->>API: Retrieve result
  API-->>Agent: Verified data only when accepted
```

**Connection verification and job resumption are separate steps.** After the human completes login, run `pixie resume RUN_ID` or call the published run's `/resume` endpoint (MCP: `resume_run`). The same run ID and immutable workflow snapshot are retained, but the read restarts at its entry point—it does not resume an arbitrary browser instruction. Automatic replay of write workflows is refused. Business approvals beyond authentication are part of the broader product direction, not implemented by this login handoff.

## What works versus what is next

Working locally: CLI, Studio, per-project state, model-driven and scripted browser execution, definitions and recording, bounded actions, verification/evidence, tested publication, REST/MCP, versioned adapters, reviewed repairs, read-only authentication resumption, and provider checks.

Not yet complete: arbitrary natural-language-to-code generation, automatic safe self-healing, one-command hosted infrastructure provisioning, and production worker leases. A private Lemonade read workflow was verified in the owner deployment; its credentials, policy data, and saved session are not distributed. The synthetic eligibility example is explicitly a fixture, not real customer insurance data. The Launch One animation is a simulation, not runtime evidence.

## Data and provenance

- **Hacker News demo:** live public HTML from [news.ycombinator.com/news](https://news.ycombinator.com/news), operated by Y Combinator. Pixie extracts displayed story titles, IDs, ranks and destination links. No pre-downloaded dataset, account, or API key is used. Story content belongs to its respective authors/publishers; this repository does not grant rights to redistribute it. Avoid rapid repeated runs and respect the site's policies.
- **Automated tests:** small, hand-authored synthetic story records, fake providers, and synthetic eligibility/todo fixtures. These are test data, not real news or patient data.
- **Launch One:** simulated insurance data and provider responses for the animation only.
- **Private demonstrations:** Lemonade data and authentication are excluded from Git and are not necessary to reproduce the public demo.
- See [PROVENANCE.md](PROVENANCE.md) for prior prototype code reuse and dependency provenance.

## Known limitations and next steps

- HN selectors target the current front-page layout. Site changes, network failures, and fewer than ten stories fail verification; Pixie does not invent fallback news.
- The HN template is reviewed browser extraction, not an automatic workflow generator. A minimum-ten-story and unique-ID check validates extraction structure, not article truthfulness.
- Filters apply after collection. There is no pagination, full-text article search, points/date filtering, or periodic refresh yet.
- Local Chrome profiles and run state stay on your machine. Browserbase is optional; hosted authentication and session expiry still need explicit handling for protected sites.
- One runtime process owns SQLite. Multi-worker leases, automatic repair, Postgres job storage, and unattended cloud provisioning are future work.
- Next: pagination, richer story metadata, MCP filter parity, and reviewed adapter regeneration when layouts change.

## Development

```sh
npm run build
npm run typecheck
npm run lint
npm test
npm run worker:test
# With the local synthetic portal/runtime running:
bash scripts/e2e-cli.sh
```

Default tests use fake providers and synthetic data. Browser end-to-end checks exercise real local browser interactions. Live model/provider calls happen only when a runtime is started in live mode and invoked. Keep credentials, profiles, evidence, and customer workflows out of Git.

## Project

- [Runtime setup and gaps](docs/runtime-status.md)
- [Architecture and roadmap](docs/architecture.md)
- [Launch One prototype](launches/launch-one/README.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)
- [Provenance](PROVENANCE.md) · [License](LICENSE)

Runtime source was reused from the owner's earlier Pixie prototype with explicit authorization. See provenance before representing this as wholly new hackathon code or redistributing imported source.
