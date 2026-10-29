# CLI-first runtime — October 29, 2026

The new repository now contains the original Pixie runtime components, brought over at the owner's request, plus Launch One bootstrap changes. No original checkout was modified and no secrets or databases were copied.

## Added in this implementation

- CLI entry point, npm workspaces, API, Studio, synthetic portal, adapter/recorder/definition packages, and the pinned Jev worker.
- `.env` precedence, `JEV_API_KEY` compatibility, provider categories and secret-free checks.
- Separate customer-project runtime storage and correct API/Studio/portal port propagation.
- Supabase insert-only publication catalog, SQL schema, connectivity check, and export command.
- Optional Supabase Auth validation with explicit owner/client user allowlists. No implicit access for every signed-in user.
- Read-only run resumption with persisted definition/engine snapshots, same job ID, duplicate rejection, and no write replay.
- Fixed publication smoke tests dropping the scripted action list and incorrectly classifying live Jev runs as scripted.
- End-to-end script updated to account for the publication smoke run.

## Explicit limits

Supabase is not yet the execution database. SQLite owns local jobs; interrupted active jobs are failed rather than automatically retried. Waiting-for-login reads can resume from their saved snapshot. The runtime is single-process, not a distributed worker system.

Browserbase and Supabase live tests require their project settings. A Lemonade-specific workflow must be built from the authorized portal's observed structure; no selectors or output data have been invented. Model discovery, exact-code replay, and repair review are distinct operations in the current runtime, not a fully autonomous compiler.

## Verification

See `npm test`, `npm run worker:test`, and `scripts/e2e-cli.sh`. The latter exercises a real local browser against synthetic data and tests publication activation, verified results, duplicate request handling, and Studio visibility. Model execution mode is reported in each result. Supabase tests use a stub until project URL is supplied.

## Verified in this checkout

- Full Node suite: 100 passed, 4 browser opt-in tests skipped. Python worker: 13 passed.
- Build, TypeScript checks, and lint passed.
- Scripted-decision CLI E2E passed in a real local Chrome browser: create, test, smoke-test publication, invoke, idempotent replay, and Studio history.
- Live Jev authoring test and publication smoke passed. A first endpoint invocation failed with a browser transport disconnect; an explicit retry passed all 16 verification checks.
- MCP invoke/get_run completed a live Jev run with an accepted result and all 16 checks.
- Supabase remains mock-tested only: the provided environment has keys but no project URL. Browserbase and Render settings are absent.

These checks validate the local synthetic portal, not Lemonade. Runtime reports model usage estimates, not provider invoices.
