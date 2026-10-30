# Private execution backend (in development)

`001_execution.sql` is the first Postgres execution-store migration. The Node runtime supports opt-in Postgres endpoint execution; SQLite remains the authoring/catalog store. Do not deploy multiple gateway replicas on the basis of this migration alone.

The private schema stores the job and its definition/engine snapshot together. Claims lock an account and select its oldest queued job. A partial unique index prevents two running/verifying jobs per account. Heartbeats require an unexpired matching lease token. Lease expiry fails reads, marks writes as unknown/needs-review, and holds the account until a recovery controller has fenced the orphan browser session and reconciled state. No automatic release or mutation replay is provided.

Run the isolated database check (no production keys required):

```sh
docker run -d --name pixie-postgres-acceptance \
  -e POSTGRES_PASSWORD=pixie-local-test-only -e POSTGRES_DB=pixie_test postgres:17
# Wait until this reports accepting connections:
docker exec pixie-postgres-acceptance pg_isready -U postgres
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < deploy/postgres/001_execution.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < deploy/postgres/002_completion.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < deploy/postgres/003_admission.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < deploy/postgres/004_events.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < deploy/postgres/005_controls.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < deploy/postgres/006_reconciliation.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < tests/postgres/admission.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < tests/postgres/execution.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < tests/postgres/completion.sql
node tests/postgres/concurrency.mjs
```

The SQL test rolls back its synthetic records. It checks exclusive account claims sequentially, lease ownership, expiry, unknown write outcomes, and the account hold. The completion test checks lease-fenced verification/completion and transactional state events. The concurrency test uses separate connections and an uncommitted account claim to verify that another account can progress while the first remains exclusive. Admission tests cover atomic job/event insertion, idempotent reuse, input conflicts, caller scoping, and rollback on an injected event failure. The typed Node adapter is in `apps/api/src/postgres-execution.ts`; it is wired into opt-in endpoint execution. Production database-role authorization, complete artifact storage, and recovery controls are still required. The Node adapter integration test below verifies its current database path. PostgreSQL row fencing cannot stop an external action already executing in a browser.

The schema is private and grants nothing to PUBLIC. Production deployment must explicitly grant the minimum worker permissions and keep this schema out of PostgREST's exposed schemas. Do not reuse Supabase public/client credentials for worker database access.

## Node adapter integration test

Use a separate disposable database with a loopback-only port:

```sh
docker run -d --name pixie-postgres-node-test -p 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD=pixie-local-test-only -e POSTGRES_DB=pixie_test postgres:17
docker exec pixie-postgres-node-test pg_isready -U postgres
docker port pixie-postgres-node-test 5432
# Substitute the printed host port below, from apps/api:
PIXIE_TEST_DATABASE_URL=postgresql://postgres:pixie-local-test-only@127.0.0.1:PORT/pixie_test \
  node --test --import tsx test/postgres-execution.test.ts
```

The opt-in test applies migrations, submits twelve duplicate requests concurrently through the actual Node adapter, races eight worker claims, checks tenant-scoped reads, and verifies fenced completion. It cleans up its synthetic tenant. Use an otherwise empty dedicated database because worker claims are global. The normal API suite skips this test when `PIXIE_TEST_DATABASE_URL` is absent. This verifies the adapter plus REST/MCP/Studio API integration with a test worker; it does not prove Melio behavior.

`PostgresWorker` now bridges this store to the existing `WorkerRunner` protocol. It prepares a trusted session, renews its lease, cancels on lease loss/deadline, independently verifies extraction, releases the browser controller, then persists a fenced result. Failed session cleanup leaves the job for expiry recovery instead of releasing the account for another run. The integration test exercises successful/rejected extraction, login-required reads, and lease-loss cancellation using the test worker against real Postgres. The API startup includes the session resolver and graceful worker loop. Screenshot/object-storage persistence and recovery controls still need wiring. Real-browser read execution was verified with the Hacker News harness below (30 live stories, accepted result). Melio mutations remain unverified. A separate local application run exercised CLI publication, REST invocation, and Studio inspector retrieval with 30 live Hacker News stories.

## Real browser acceptance run

After the normal repository build and `npm run worker:sync`, use the same disposable database URL from the repository root:

```sh
PIXIE_TEST_DATABASE_URL=postgresql://postgres:pixie-local-test-only@127.0.0.1:PORT/pixie_test \
  node --import tsx scripts/demo-postgres-hn.ts
```

This submits a read-only Hacker News snapshot to Postgres and runs the actual Python browser worker against dedicated local Chrome. Scripted mode avoids model calls while still fetching live pages. The run closes its browser before storing the accepted result, keeps its job in Postgres for inspection, and writes evidence/result files under ignored `.pixie/postgres-hn/`. It requires an idle acceptance queue and does not use the public API or Studio. This is an execution-backend acceptance harness, not the completed enterprise CLI.

`PostgresRuns` adapts validated published run requests to this store and maps jobs back to the existing gateway run response fields. It preserves operation/adapter identities and execution timestamps, validates inputs, scopes reads by tenant, and reports conflicting idempotency requests as HTTP-compatible 409 errors. The real database integration test covers these behaviors. Passing `endpointExecution: new PostgresRuns(store, selectEngine)` to `buildApp` opts published REST and MCP submission/status/results into Postgres. Set `PIXIE_EXECUTION_STORE=postgres` and `PIXIE_DATABASE_URL` to enable this option in the normal API process after applying migrations. Authoring, publication tests, identity, and the workflow catalog still use SQLite. The integration test exercises authenticated REST and MCP through the option and checks cross-tenant denial. Postgres screenshot downloads remain unsupported. REST, MCP, and Studio support explicit read resumption after the account connection is ready; REST and Studio support cancellation. Structured event evidence is available through REST and the Studio inspector. Account provisioning in Postgres must be performed from trusted catalog data before submission.

Postgres events are lease-fenced and persisted before verification/completion. Worker diagnostics retain selected checkpoint/action/model metadata; raw page text and extraction payloads are omitted from this timeline. Studio combines local authoring-test history with Postgres endpoint runs, scoped to the authenticated tenant. The database-backed integration test checks list/inspector/evidence APIs and denial of late events and cross-tenant timeline reads. Visual UI verification and durable screenshot storage remain outstanding.

## Opt-in application startup

Apply all numbered migrations using the deployment database owner, then start the API with `PIXIE_EXECUTION_STORE=postgres` and a server-only `PIXIE_DATABASE_URL`. Startup checks the migration function exists and fails instead of falling back to SQLite. Do not put the database URL in Vite variables or public examples with real credentials.

The gateway validates the published operation and account before provisioning its execution account and submitting work. A service loop claims one job at a time, resolves the account from the existing catalog, acquires Browserbase or a dedicated local Chrome profile, and closes/releases it before completion. Browserbase accounts without a connected context wait for authentication. SIGINT/SIGTERM stops new claims and waits for the current execution before closing the pool.

This is a transitional single-gateway deployment: identity/catalog, authoring, and Browserbase connection metadata still live in SQLite. Do not run multiple independent catalog copies as an enterprise cluster. Read authentication resumption and cancellation are implemented; write recovery and release of held accounts still require a reviewed reconciliation flow. Use the local acceptance database until those release gates are satisfied.

The controls migration adds queued cancellation, active cancellation requests, and immutable read resumption. Active cancellation retains the lease until the worker has stopped and released its browser. Cancelled writes with a started worker are classified as unknown and hold their account; successful completion cannot overwrite a cancellation request. The actual database/worker tests cover login readiness, tenant denial, duplicate resume, no write replay, queued cancellation, active worker cancellation, and account holds. The actual Melio login/resume and CRUD acceptance run is still pending.

Rejected verification after a write is also an unknown outcome: the external mutation may have occurred even though its extracted result is unacceptable. The worker returns no accepted result and holds the account. The database integration test queues a follow-up job and verifies that it cannot execute on that account before reconciliation.

## Reviewed recovery foundation

Migration `006_reconciliation.sql` adds a private operator review journal. The trusted store method `reconcile` requires an actor, an effect-compatible observed outcome, evidence that the former browser controller is fenced, and evidence of the external record state. It refuses review while an account has an active controller, cannot overwrite a prior review, and releases the account only after every uncertain/expired job has a review. Original failures, snapshots, results, and idempotency identities remain unchanged; reconciliation never replays the job or manufactures verified success.

The database cannot determine whether an operator's evidence is truthful. An authenticated recovery interface must validate the evidence and operator permissions before calling this method. Studio now exposes a tenant-scoped owner/operator review form and `POST /studio/runs/:runId/reconcile`. The actor is taken from authentication, never the request body. Both controller-stop and external-state attestations are required, along with bounded evidence references. Automated session-fencing verification remains pending; this method is not exposed to agents or public API clients. Do not manually clear account holds to bypass review. The integration test uses explicitly synthetic evidence and verifies cross-tenant rejection, required evidence, outcome validation, multiple unresolved jobs, and continued request deduplication after release.

The Studio inspector shows the account hold, prior review, and evidence references. Review is an operator attestation, not an automated check of the external portal. API tests exercise client-role denial, cross-tenant developer denial, incomplete attestations, blank evidence, successful review, and duplicate review rejection against real Postgres. Studio builds successfully; visual browser verification of the new form remains outstanding. Startup now requires migration 006.

## Recovery access

`SUPABASE_OWNER_ID` maps to the owner role. `SUPABASE_OPERATOR_IDS` is a comma-separated allowlist for operational access. Local installations can configure a distinct `GATEWAY_OWNER_TOKEN`; startup never promotes an existing developer key. Owners can mint operator keys through Studio's key endpoint. Developers retain authoring permissions but cannot reconcile holds or create owner/operator keys. Operators can inspect runs, complete existing login handoffs, cancel/resume runs, and review recovery; they cannot edit definitions, write stored credentials, or administer keys. Agents continue to use client keys.

Existing SQLite key IDs, hashes, and roles survive the role migration unchanged. Take the normal database backup before upgrading. Local owner keys are persisted: removing the environment variable does not revoke a previously issued key. Owners can list and revoke local keys in Studio. Revocation is audited and denies subsequent authenticated requests; it does not cancel already running jobs or terminate browser sessions. Fine-grained account assignments remain release work.

Operator sign-in opens a dedicated Operations workspace with runs and existing account login handoffs. Owners additionally see key creation and revocation controls. A local synthetic browser fixture verified both role views. The revocation API is covered by authorization, cross-tenant, repeat-request, audit-retention, and revoked-token denial tests. Browser verification of the final inline confirmation remains pending.

## Repeatable upgrades and CI

Use `npm run db:migrate` with a server-only `PIXIE_DATABASE_URL` for the deployment migration role. Stop gateway/worker processes and take a database backup before an upgrade. The command runs numbered migrations under a database advisory lock, records SHA-256 checksums, and commits each migration with its history entry. Re-running an unchanged checkout is a no-op. Modified, missing, or out-of-order applied migrations are rejected; add a new numbered migration instead of editing history. A failed migration rolls back its own DDL and history entry while earlier committed migrations remain applied.

Existing development installations without a migration ledger reapply the current idempotent migrations once to establish that ledger. Verify the target and backup first. This is a forward migration path, not an automatic downgrade tool. Do not use worker/client credentials as the migration owner.

The `postgres-execution` CI job starts a disposable Postgres 17 service, builds the repository, verifies concurrent migration locking/checksum drift/rollback, then exercises real-Postgres REST, MCP, Studio, leases, cancellation, and recovery permissions. It needs no provider or production secrets. The equivalent sequence passed locally against a newly created Postgres 17 container; GitHub Actions execution is pending push.

```sh
# Dedicated local acceptance database only (must be named pixie_test):
export PIXIE_TEST_DATABASE_URL=postgresql://postgres:YOUR_LOCAL_TEST_PASSWORD@127.0.0.1:PORT/pixie_test
node --test tests/postgres/migrations.test.mjs
(cd apps/api && node --test --import tsx test/postgres-execution.test.ts)
```

## Backup and restore acceptance

`tests/postgres/restore.test.mjs` creates synthetic completed, uncertain, queued, and reviewed jobs, takes a custom-format `pg_dump` of the private execution schema, and restores it into a newly created disposable database. It compares records and events, then proves that duplicate submission reuses the original job, a held account cannot execute queued work, and PUBLIC still lacks schema access. The matching Postgres container provides both dump and restore binaries. No customer backup is uploaded or checked into the repository.

```sh
# With the dedicated local acceptance database idle:
export PIXIE_TEST_POSTGRES_CONTAINER=pixie-postgres-node-test
node --test tests/postgres/restore.test.mjs
```

The CI Postgres job runs this after execution acceptance. It uses a temporary restore database and removes its own fixtures afterward.

For an actual deployment, stop admission and workers, fence their browser controllers, and back up the SQLite catalog/identity store as well as Postgres and any local evidence. Preserve the separately managed encryption key and browser-session recovery procedures. Use a protected PostgreSQL service file for credentials rather than placing passwords on a command line. A custom dump of `pixie_execution` contains sensitive request inputs and workflow definitions; store it with restricted permissions and encrypted backup storage. Restore into an isolated database first, preserve schema grants, run the migration checksum check, and compare the captured run/reconciliation records before switching configuration.

**Do not start workers automatically after restoring an older backup.** A job that was queued at backup time might have completed against the external application afterward. Database idempotency cannot detect changes absent from the restored snapshot. Fence old workers and reconcile external state and pending jobs before enabling new execution. An automated restore quarantine/reconciliation workflow, complete SQLite/evidence recovery, and a hosted Supabase recovery drill remain outstanding release gates. This test verifies execution-database fidelity, not end-to-end disaster recovery or any recovery-time guarantee.

### Deployment readiness

Use `GET /ready` for the runtime's deployment health check. It checks the local catalog database and, in Postgres mode, the execution service state and a live database query. It returns HTTP 503 during startup before the worker is ready, after a failed execution cycle until a successful recovery check, and during shutdown. Database query and connection acquisition have three-second timeouts. Responses expose only an availability boolean, never database error details.

`GET /health` remains process liveness. Readiness does not prove that an external portal, model provider, or account session is available; those failures are tracked per run. The Render provisioning script uses `/ready` for new services. Existing services must have their health-check path updated separately; changing this source does not update deployed settings.

### Linked Supabase migration path

When the Supabase CLI is authenticated and linked to the intended customer project, generate and inspect the migration bundle before applying it through the Management API:

```sh
mkdir -p .pixie/deployment
node scripts/postgres-migration-bundle.mjs > .pixie/deployment/execution-migrations.sql
supabase db query --linked --file .pixie/deployment/execution-migrations.sql --output json
```

This path needs deployment authorization, not an application API key. The bundle takes the same advisory lock as `db:migrate`, validates the same checksums, and commits all pending migrations and ledger entries in one transaction. It rejects unknown, modified, or out-of-order applied migrations. Stop workers and back up an existing installation before upgrades. The local acceptance test injects a failure before commit and verifies that no partial schema survives, then checks repeat application and compatibility with `db:migrate`.

Applying the schema does not configure a runtime database credential, change the execution backend, or migrate SQLite history. Keep `pixie_execution` private and outside PostgREST's exposed schemas. The worker still needs a separate server-only database connection and appropriate grants before selecting Postgres execution.

### Dedicated runtime database role

Use a dedicated non-privileged login for the runtime, separate from the migration owner. After creating that role through your deployment secret-management process, generate the explicit grants (this command does not create or rotate a password):

```sh
node scripts/postgres-runtime-grants.mjs pixie_runtime > .pixie/deployment/runtime-grants.sql
supabase db query --linked --file .pixie/deployment/runtime-grants.sql --output json
```

The grant script refuses superuser, create-role, create-database, bypass-RLS, inherited membership, and schema-owner roles. It grants the existing execution functions, job/account read-write access, append/read access to event/reconciliation records, and event sequence usage. It does not grant schema creation, object ownership, migration-ledger access, DELETE, TRUNCATE, or audit UPDATE. Database-owner administrators remain trusted; this does not make the database cryptographically tamper-proof. The runtime is trusted to validate tenant/account authorization before issuing SQL and retains direct job/account update capability for the current invoker-function design.

Supabase's [connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres) documents custom-role shared-pooler usernames as `ROLE.PROJECT_REF`. Copy the actual pooler host from the project rather than guessing it. Use a verified TLS connection. If the certificate chain needs the project CA, download it from the authenticated dashboard's Database → Settings → SSL configuration and configure your runtime's trust store (for Node, `NODE_EXTRA_CA_CERTS` points to the certificate file before startup). Never disable certificate or hostname verification to make a connection succeed.

The runtime-grants acceptance test uses an isolated PostgreSQL database and role: it executes admission, claim, heartbeat, event append, verification and completion, then verifies schema modification, audit changes/deletion, migration-ledger reads, and TRUNCATE are denied. The temporary database and role are removed afterward.

For hosts that provide secrets as environment variables rather than certificate files, set `PIXIE_DATABASE_CA_CERT` to the complete PEM certificate. The runtime passes it to node-postgres with certificate/hostname verification enabled and removes conflicting URL CA parameters. It refuses an explicitly disabled SSL URL or client-certificate URL combined with this setting. The verified connection path was exercised against the linked Supabase project's dedicated runtime role; no jobs were submitted during that check.
