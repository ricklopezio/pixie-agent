# Private execution backend (in development)

`001_execution.sql` is the first Postgres execution-store migration. It is not yet connected to the Node runtime; the existing gateway still uses SQLite. Do not deploy multiple gateway replicas on the basis of this migration alone.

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
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < tests/postgres/admission.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < tests/postgres/execution.sql
docker exec -i pixie-postgres-acceptance psql -U postgres -d pixie_test -v ON_ERROR_STOP=1 < tests/postgres/completion.sql
node tests/postgres/concurrency.mjs
```

The SQL test rolls back its synthetic records. It checks exclusive account claims sequentially, lease ownership, expiry, unknown write outcomes, and the account hold. The completion test checks lease-fenced verification/completion and transactional state events. The concurrency test uses separate connections and an uncommitted account claim to verify that another account can progress while the first remains exclusive. Admission tests cover atomic job/event insertion, idempotent reuse, input conflicts, caller scoping, and rollback on an injected event failure. The typed Node adapter is in `apps/api/src/postgres-execution.ts`; it is not yet wired into the runtime. Authorization, complete event storage, adapter integration testing, and runtime wiring are still required. PostgreSQL row fencing cannot stop an external action already executing in a browser.

The schema is private and grants nothing to PUBLIC. Production deployment must explicitly grant the minimum worker permissions and keep this schema out of PostgREST's exposed schemas. Do not reuse Supabase public/client credentials for worker database access.
