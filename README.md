# Pixie

**Your business processes, callable by your agents.**

Pixie is an open-source CLI and developer workspace for building, testing, publishing, and running customer-owned browser workflows. The runtime exposes versioned operations through REST, OpenAPI, and MCP. Studio shows the workflow, decision trace, verification, and evidence.

## Start with the CLI

Requires Node **22.13+**, npm, Python **3.12+**, [uv](https://docs.astral.sh/uv/), and Chrome for local browser execution.

```sh
git clone https://github.com/ricklopezio/pixie.git
cd pixie
npm ci
npm run build
npm run worker:sync
cp .env.example .env    # only for a fresh checkout; keep your existing .env
npm run pixie -- providers
npm run pixie -- doctor
npm run pixie -- dev --headless --portal
```

`JEV_API_KEY` (or `TYPESAFE_API_KEY`) enables real Jev decisions. The CLI reads `.env` automatically. Shell values take precedence, then a customer project's `.env`, then the framework checkout's `.env`. Keys are never printed by provider checks.

For a real local browser with scripted decisions and **no model calls**, use:

```sh
npm run pixie -- dev --scripted --headless --portal
```

Studio: **http://127.0.0.1:5173**. API: **http://127.0.0.1:4180**. The optional synthetic test portal runs at **http://127.0.0.1:4174/demo-portal**. Sign into local Studio with `dev-token-local`; the API client token is `client-token-local`. These defaults are for loopback development only.

The interactive Launch One design remains separate: `npm run prototype:dev`.

For the deployed Supabase/Render flow, see the [hosted demo guide](docs/hosted-demo.md).

## A complete CLI workflow

In a second terminal while `pixie dev` runs:

```sh
npm run pixie -- create "My first workflow" \
  --url http://127.0.0.1:4174/demo-portal --template eligibility-overview
# Substitute the returned ID for WORKFLOW below.
npm run pixie -- definition get WORKFLOW -o /tmp/pixie-definition.json
npm run pixie -- definition set WORKFLOW /tmp/pixie-definition.json
npm run pixie -- test WORKFLOW --input '{"memberId":"DEMO-1001"}' --follow
npm run pixie -- publish WORKFLOW
npm run pixie -- invoke WORKFLOW --input '{"memberId":"DEMO-1002"}' --follow
npm run pixie -- mcp call list_operations --args '{}'
npm run pixie -- openapi WORKFLOW
```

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

For optional Supabase Auth, set `SUPABASE_URL`, `SUPABASE_PUBLIC_KEY`, `SUPABASE_OWNER_ID`, and optionally comma-separated `SUPABASE_CLIENT_IDS`. Supply an existing Supabase **user access token** as the gateway bearer token (or Studio developer token). Each JWT is validated with Supabase; only allowlisted users gain access. There is no email/password sign-in UI yet. Gateway API keys remain supported for agents.

**Execution state still uses SQLite, not Supabase Postgres.** This is one runtime process per customer installation. Hosted deployment, background worker separation, and Postgres job storage remain follow-up work. The Render command deploys an existing configured service; it does not provision a complete stack.

### Human login and resumption

Create a Browserbase account with `pixie accounts add --name ... --origin ... --provider browserbase`, then use `pixie connect ACCOUNT` for the protected Studio handoff. An authenticated Browserbase context can be reused after login. Expired sessions need another handoff.

If a read-only run stops at `awaiting_auth`, complete account login and run `pixie resume RUN`. The same run ID and immutable definition/engine snapshot are retained, including across a restart. **The read restarts from its entry point**, rather than claiming to resume the exact browser instruction. Writes cannot be automatically replayed. MCP exposes `resume_run` with the same behavior.

## What works versus what is next

Working locally: CLI, Studio, per-project state, model-driven and scripted browser execution, definitions and recording, bounded actions, verification/evidence, tested publication, REST/MCP, versioned adapters, reviewed repairs, read-only authentication resumption, and provider checks.

Not yet complete: arbitrary natural-language-to-code generation, automatic safe self-healing, hosted end-to-end Supabase/Render provisioning, production worker leases, and a verified Lemonade policy workflow. The synthetic eligibility example is explicitly a fixture, not real customer insurance data. The Launch One animation is a simulation, not runtime evidence.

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
