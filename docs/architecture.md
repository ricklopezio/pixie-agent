# Pixie: the app on paper

Date: 2026-10-27. Status: proposed implementation architecture; customer-owned deployment and provider categories are approved product direction. This repository starts a new implementation, not a copy of the previous prototype.

## Product contract

Pixie turns a demonstrated business process into a tested operation an agent can invoke. Customers own the workflow code, rules, accounts, and deployment. The first delivery is self-hosted; a managed offering uses the same framework later. Model and browser providers still process the data sent to them: customer ownership does not mean data never leaves the installation.

First end-to-end operation: read an authorized Lemonade renters policy, pause for human login/MFA, resume the same job, verify the extracted fields, and return structured results. No policy changes or purchases.

## What to borrow

- LoopBack 3: guided, small CLI commands; models and data sources; immediately discoverable API Explorer. Borrow the experience, not its end-of-life runtime.
- LoopBack 4: explicit model/repository/controller boundaries, extension packages, and generated OpenAPI. Add a workflow layer because durable business operations are more than CRUD.
- Airbyte: a connector SDK, standard connector metadata, shared acceptance tests, contribution guidance, and a discoverable catalog. Start with a few integrations; do not copy its infrastructure footprint.

## Two repository shapes

The framework is public. Each generated customer project is a separate customer-owned repository, private by default. Customer secrets, portal evidence, and business rules never become community contributions automatically.

Proposed framework layout (directories below are a target, not claims of existing implementation):

```text
pixie/
  apps/
    cli/                    # init, model, source, workflow, test, publish, doctor
    studio/                 # authoring, runs, handoffs, API Explorer
    gateway/                # Node local host; shared REST/MCP operation handlers
  packages/
    contracts/              # models, operation schemas, run states, events
    core/                   # operation registry, rules, authorization
    runtime/                # durable orchestration, checkpoints, leases, retries
    generator/              # project scaffold and reviewed workflow generation
    api/                    # shared handlers + OpenAPI/MCP descriptor generation
    provider-sdk/           # provider interfaces, capabilities, config schemas
    connector-sdk/          # business sources/actions and conformance fixtures
    testing/                # contract, verification and provider test harness
    providers/              # decision/jev, browser/browserbase,
                            # backend/supabase, hosting/render
    connectors/             # http, browser; later approved external MCP tools
  workers/
    browser/                # Python Ultrafast execution, Jev decision adapter
  templates/
    customer-project/       # generated customer-owned project
  examples/
    hacker-news/            # public no-login example, once implemented
    policy-reader/          # synthetic policy fixture; no personal data
  deploy/
    supabase/               # migrations, RLS, authenticated Edge gateway
    render/                 # Studio and worker deployment definitions
    local/                  # local bootstrap, fixture services
  tests/
    contracts/              # REST/MCP parity, schema and auth boundaries
    integration/            # persistence, leases, takeover and resume
    e2e/                    # complete synthetic path, optional authorized live path
  docs/
  .github/
  README.md
  CONTRIBUTING.md
  SECURITY.md
  CODE_OF_CONDUCT.md
  LICENSE
```

Start with npm workspaces and the Python worker's own pinned environment. Nested provider/connector packages require explicit workspace globs when introduced. Keep modules inside packages until independent versioning or testing warrants more packages. Do not create a forest of empty packages on day one.

Generated customer project:

```text
my-company/
  pixie.config.ts            # provider selection and non-secret settings
  pixie.lock.json            # exact framework/provider/artifact versions
  models/policy.schema.json
  sources/lemonade.source.ts
  repositories/policy.repository.ts
  workflows/read-policy.ts
  operations/read-policy.ts # inputs, outputs, permissions, workflow binding
  tests/                    # acceptance criteria + sanitized fixtures
  deploy/                   # customer deployment configuration
  generated/                # derived OpenAPI/MCP schemas; never secret values
  .env.example              # names only
  .gitignore
```

The model describes the data. The source reads a system. The repository maps and persists it. The workflow coordinates steps, human handoffs and verification. The operation exposes that complete job. Controllers and MCP tools are generated bindings to the same operation registry, not separately maintained business logic.

## Deployment and execution

```mermaid
flowchart LR
  subgraph Local[Developer machine]
    Install[Install Pixie] --> Init[pixie init]
    Init --> Providers[Choose providers and connect accounts]
    Providers --> Model[Define model and describe process]
    Model --> Build[Generate and review workflow]
    Build --> Test[Test exact candidate]
    Test --> Publish[pixie publish]
  end
  subgraph Customer[One customer-owned installation]
    subgraph SB[Customer Supabase]
      Auth[Auth and OAuth]
      Gateway[Pixie REST and MCP gateway]
      DB[(Models / jobs / revisions / checkpoints)]
    end
    subgraph Render[Customer Render]
      Studio[Studio and API Explorer]
      Worker[Durable worker / Ultrafast]
    end
    Gateway --> DB
    Gateway --> Auth
    Studio --> Gateway
    Worker <-->|claim / heartbeat / persist| DB
  end
  Publish --> Gateway
  Publish --> Studio
  Publish --> Worker
  Worker --> Decision[Jev decision provider]
  Worker --> Browser[Browserbase session]
  Browser --> Portal[Lemonade portal]
  Human[Authorized user] -->|login and MFA in protected takeover| Browser
  Studio -->|authorized resume command| Gateway
  Claude[Claude / Codex] -->|OAuth-authorized operation| Gateway
```

The Edge gateway must be a thin runtime-compatible adapter. Do not move Node-only or Python worker dependencies into Edge Functions. Both local and hosted adapters share schemas and operation behavior. Supabase-generated data REST/GraphQL APIs read stored data; they do not automatically implement business workflow tools. MCP is a Pixie server we build.

An accepted operation returns a run handle immediately. The worker claims a job with a lease and pins a workflow revision. Login creates an `awaiting_human` checkpoint rather than a terminal result. Human takeover suspends automation; authorized Continue verifies login and resumes the same run. Expired sessions require reauthentication. Retried or duplicate Continue requests must not produce two browser controllers. Browser failures never become successful empty policy responses.

Supabase Auth is per installation. Studio and agent clients use that installation's identity; operation permissions still apply between its users. Workers receive server-side credentials, never the client. Deployment credentials remain with the deployment controller and are not passed to ordinary workflows.

## Provider categories

| Category | Initial target | Planned alternatives | Interface responsibilities |
|---|---|---|---|
| Decision engine | Jev / TypeSafe | Other model providers | propose action, structured output, usage, cancellation |
| Browser runtime | Browserbase | Kernel | session/CDP, protected takeover, lifetime, cleanup |
| Application backend | Supabase | Convex | identity integration, durable storage/jobs, events |
| Application hosting | Render | AWS, Azure | deploy immutable artifact, health, inspect, rollback |

Providers declare capabilities; one provider may fulfill multiple roles. Alternatives are not drop-in compatible until contract tests pass. Ultrafast drives the browser session; Browserbase supplies that session. Do not invent a named future OpenAI API. Key entry follows provider selection and required metadata; configuration contains references, not literal secrets.

## Proposed CLI journey

These commands specify the intended interface, not available commands today. The npm package name and installation command are to be established at first release.

```sh
pixie init my-company
pixie provider add              # guided category/provider/credentials
pixie doctor
pixie model Policy
pixie source lemonade --url https://www.lemonade.com
pixie workflow create read-policy --model Policy --source lemonade
pixie test read-policy
pixie dev                      # Studio and authenticated /explorer
pixie publish --target production --plan
pixie publish --target production
pixie mcp config
```

Prompts have noninteractive equivalents; secrets use protected input/env references. `publish --plan` shows target accounts, changes and resource costs without applying. Deployment and workflow activation are separate stages. Publish stages a candidate, checks the deployed system, then activates its revision. On failure, the previous revision remains active; schema migrations need their own compatibility/rollback strategy.

## Swagger experience

Generate OpenAPI 3.1, MCP tool input/output schemas, and Studio forms from the same operation contract. Serve an authenticated Swagger UI at `/explorer` and the specification at `/openapi.json`. Include start/status/result/resume/cancel contracts with explicit permissions and async states. Try-it-out executes real operations and must show side effects and authentication requirements. Sanitize examples. No browser provider keys or portal passwords enter API documentation. Test that documented schemas match runtime requests and responses.

## First implementation sequence

1. New repo, contributor foundation, license, CI, fixture and contract definitions.
2. Scaffold one customer project; model + operation generate matching OpenAPI and MCP descriptions.
3. Complete the synthetic policy workflow locally with durable state, handoff, resume and verification.
4. Connect Browserbase and the existing engine technology through newly implemented adapters; validate one authorized Lemonade read.
5. Publish to existing customer-owned Supabase and Render resources; demonstrate agent invocation with the local CLI stopped.
6. Package a reproducible release and record evidence. Add community provider guidance from the implemented interfaces.

Use the old prototype as architectural evidence, not a code transplant. Any reused assets or dependencies must be attributed and consistent with the actual hackathon rules. A fresh Git repository by itself does not establish eligibility. No overnight completion guarantee: login compatibility and deployment integration are the first risk-reducing tests.

## Tests and release evidence

- Unit: model validation, output verification, policy checks, revision binding.
- Contract: REST/MCP parity; provider capability checks; published schema compatibility.
- Integration: restart mid-run, lease expiry, duplicate resume, unauthorized takeover, session expiry, canceled jobs, redacted logs.
- End-to-end: synthetic portal login handoff to verified result, then explicit authorized live Lemonade run.
- Deployment: failed candidate preserves active revision; hosted operation succeeds after local shutdown.
- Contribution: build/typecheck/lint/unit and synthetic contract suites without paid keys; paid/live checks opt-in, never fork-PR secrets.

Later: more providers, managed provisioning, model-run codification, repair proposals and controlled promotion. Passing one model run is not automatic proof of a deterministic script; test the exact generated artifact independently. Keep repaired candidates versioned and rerun unchanged acceptance tests before promotion.

## Boundaries

No provider resources or paid calls created by this design task. Existing $50 cap and no-new-cloud-resources constraint remain. Framework publication, license choice and release package names must be reviewed before public launch. Customer installation ownership does not eliminate dependencies on external hosting/model/browser providers.
