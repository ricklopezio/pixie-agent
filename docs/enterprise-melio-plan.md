# Enterprise delivery: Melio CRUD

Status: implementation assessment, October 29, 2026. This is the acceptance plan, not a claim of production readiness.

## Product and architecture

Pixie makes a company's processes callable by agents, one verified workflow at a time. Preserve customer-owned deployments and the CLI-first authoring experience: define, test, publish, invoke, inspect. Studio provides the same operation catalog, evidence, human handoffs, and recovery controls.

Target: Supabase Auth and Edge API front door, Render runtime and Studio, Browserbase sessions with local Chrome support, and interchangeable decision engines starting with TypeSafe/Jev. Move durable execution state to Supabase Postgres before claiming distributed execution; published endpoint execution now has an opt-in Postgres store with leases and account holds; identity, authoring, and the catalog still use single-process SQLite. Keep provider credentials server-side and exclude session material from exported workflows.

## Evidence from this checkout

- CLI, REST/OpenAPI, MCP, Studio, immutable run snapshots, publication gates, and per-account execution queues exist.
- Read resumption restarts the original snapshot after authentication. `RunManager.resume` explicitly rejects write workflows.
- Request idempotency is scoped by caller, account, automation, revision, and key. This does not alone prove an external mutation happened exactly once.
- Definition and worker contracts have create/update/delete mutation checks. Existing synthetic todo workflows exercise these contracts; they do not prove Melio compatibility.
- The Hacker News template is read-only. Lemonade established the authentication/session-reuse pattern. Neither proves financial-app CRUD recovery.
- Supabase, Browserbase, Render, Jev, and DevMail environment entries are present. Presence is not a fresh connectivity test.
- DevMail dashboard is signed in. Melio is at account creation; authenticated business screens have not been inspected.

## Melio acceptance workflow

Choose a non-payment record type after inspecting the actual application, preferably a dedicated test vendor/contact if supported. Record observed fields, stable identifiers, and deletion semantics before authoring selectors. Do not invent account/business information or treat payments as ordinary CRUD.

1. Create one uniquely namespaced test record and capture its authoritative ID.
2. Read by ID and list/filter records through a published operation.
3. Update a controlled field with an expected-before-state guard; read back the changed value.
4. Delete/archive only that test record using the application's supported behavior; verify absence or archived status. Require explicit approval for irreversible deletion.
5. Repeat a request with the same idempotency key and prove no duplicate mutation.
6. Interrupt authentication before a mutation and prove safe recovery. Interrupt after submission and reconcile observed state before allowing any retry.
7. Surface unknown outcomes as review-required with evidence, never as success or blind replay.

Deliver all four operations through CLI, REST/OpenAPI, MCP, and Studio using the same contracts. Tests must assert state changes in the real application in addition to local contract tests. Do not add payment execution, bank connections, or financial commitments to this workflow.

## Enterprise release gates

- Durable Postgres job/event/snapshot storage with atomic claims, leases, recovery, and per-account serialization across workers.
- Authorization on every operation, run, artifact, and human handoff; owner/operator/client roles with cross-account denial tests.
- Mutation intent journal, idempotency conflict detection, before/after verification, explicit uncertain-outcome recovery, and auditable approvals.
- Auth expiry, session reuse, reconnect, worker restart, upstream timeout, and duplicate-request tests.
- Versioned adapters, reviewed repair candidates, regression fixtures, exact-version invocation, and rollback.
- Secret-safe logs and artifacts, retention controls, backup/restore verification, operational health checks, and deployment upgrade/migration instructions.
- Fresh-clone quickstart, sample env, pinned dependencies, CI, contribution guide, accurate security policy, license/provenance, and release notes.
- Reproducible local and Supabase/Render acceptance runs with evidence. No enterprise-readiness claim based solely on the demo or passing unit tests.

## Next access step

The user authorized creating the Melio account and retrieving its verification code through DevMail. The pending prerequisite is selecting the intended DevMail inbox (rl, ac, or rv). After that selection, proceed with the authorized signup; request any required business identity details that cannot be established from the user's information. Application account creation is separate from enabling payment or financial account functionality. No authenticated Melio CRUD evidence exists yet.

## Hosted execution staging evidence

On October 29, 2026 (local time), the linked customer Supabase project received migrations 001–006 using the checksummed transaction bundle. A follow-up remote query confirmed six ledger entries, zero jobs, the reconciliation function installed, and no schema USAGE for either `anon` or `authenticated`. Render still uses the prior SQLite runtime configuration and `/health`; its PostgreSQL connection, encryption key, offline secret migration, and deployment remain pending. Schema installation is staging progress, not hosted execution acceptance.

A dedicated `pixie_runtime` login has now been created in the linked Supabase project with explicit execution privileges. A TLS-verified connection using the dashboard-provided CA succeeded; a remote query confirmed zero jobs, no schema CREATE, and no audit DELETE privilege. Credentials are staged only in the ignored, mode-0600 `.pixie/deployment/runtime.env`; the CA is staged beside it. They have not been installed into Render or used to switch the hosted runtime. Local acceptance separately proves the role can execute the job lifecycle and cannot modify schema, the ledger, or existing audit entries.

Render upgrade staging: the dedicated database URL, verified TLS CA, persistent encryption key, Postgres store selection, and one-time legacy-secret migration flag have now been installed and read back from the service environment. The encryption key is also retained in the ignored mode-0600 deployment directory. No deployment was triggered in this step: the live service remains at commit `7052334` with SQLite and `/health`. CI for `3a19e1d` passed. Next: verify live jobs are idle, deploy the tested revision, check `/ready`, and exercise a published read through the Supabase gateway before treating the upgrade as accepted.

Hosted rollout: Render deployment `dep-dbi0vfui0phs73ch8d90` built revision `3a19e1d` and reported live. Both `/health` and `/ready` returned HTTP 200, and authenticated Supabase-to-Render `/studio/runs` returned the five completed historical runs. Render health checks now target `/ready`. Supabase Edge Function `pixie` is ACTIVE at version 5. Before rollout, all five visible runs were completed. A temporary owner acceptance session was obtained using the authorized Supabase admin connection without changing the password or sending email; its token is held only in the ignored deployment directory. This proves startup and authenticated routing, not yet a fresh hosted Postgres browser run or Melio CRUD.

Hosted browser acceptance: created public account `acct_hn_hosted` and workflow `auto-06f86efe`. A Browserbase context was created and verified through Studio; the original test run `86c490a2-3279-4999-8435-ff55ade4ad9e` resumed and completed with 30 live Hacker News stories and passing independent minimum-count/unique-ID checks. This authoring test uses SQLite and scripted decisions against a real browser, so it does not establish Postgres endpoint execution or model quality. Publication smoke run `274e0975-7bde-4101-be43-501322af7361` encountered the upstream page saying requests were too quick; its zero-story result was rejected and activation failed. Screenshot and JSON evidence are retained under ignored `.pixie/deployment`. No publication gate was bypassed. Code inspection also exposed a recovery gap: a failed activation leaves the automation published but without an active binding, and the existing publish handler cannot retry its smoke test. Add explicit, audited retry of the same immutable artifact before continuing acceptance; do not create duplicate workflows to evade the failed activation.

Hosted Postgres acceptance completed: CI passed for `5a6dd12`, deployed as `dep-dbi13sutlv9c738hobi0`; `/ready` passed. Explicit retry activation `745774f0-3d02-4550-aeee-2543299d8f47` activated the same artifact after fresh smoke run `583d5faa-089c-4e90-ad6f-29708918c2cf` passed. Published endpoint run `2b050a39-90fd-4e60-a527-89d45c725cbf` was invoked through Supabase and observed directly in customer Postgres first running with a lease, then completed with 30 verified live Hacker News stories and the lease released. The authenticated result API returned 200 and evidence reported `postgres-events`. Repeating the original idempotency key returned the same run with HTTP 200; a direct database count remained one job for this automation. Evidence is saved in ignored `.pixie/deployment/hn-endpoint-*.json`. This proves the hosted read execution path, not Melio mutation recovery or full enterprise release readiness.

Studio recovery UI verification: an isolated synthetic fixture exercised the new Retry smoke test button through real Chrome clicks. The view changed from failed to a new staged activation, then automatically refreshed to active with smoke-passed and binding-switched timestamps; the failed attempt remained visible. The immutable artifact hash was unchanged. Screenshot: ignored `.pixie/deployment/studio-retry-verified.png`. This is UI acceptance using the fake test worker, separate from hosted live HN evidence. UI revision `1591e5d` passed CI and is now live in Render deployment `dep-dbi170e1egvs73ejpcvg`. After restart, `/ready` returned 200 and the Supabase result endpoint returned the same accepted Postgres run with 30 stories; the deployed Studio bundle includes the retry control. No new browser job was needed for this persistence check.
