# Hosted workflow demo

The request path is **agent or CLI → Supabase Edge Function → Render worker → Browserbase → verified result**. Supabase Auth verifies the caller. Render runs the browser job and retains its live state on a persistent disk.

## Run a published workflow

Use the automation and account IDs shown in Studio. The revision is explicit; calls never silently select the newest workflow version.

```sh
node --env-file=.env scripts/run-hosted-workflow.mjs AUTOMATION_ID ACCOUNT_ID 1
```

The command signs in using the configured demo owner, starts an asynchronous job through Supabase, polls until terminal, and saves the accepted result under `.pixie/results/`. It never prints credentials. Keep `.env` and `.pixie/` private.

Required environment variables: `SUPABASE_URL`, `SUPABASE_PUBLIC_KEY`, `PIXIE_OWNER_EMAIL`, `PIXIE_OWNER_PASSWORD`.

## Show the architecture

1. Supabase dashboard: open the `pixie` Edge Function.
2. Studio: open the published workflow and its generated OpenAPI contract.
3. Run the command above and inspect the returned job in Studio.
4. Show verification and the returned result. Saved authentication is reused while valid; expired sessions require the login handoff.
5. Supabase Table Editor: show `pixie_publications` and `pixie_run_results`.

The catalog tables contain exported publication artifacts and accepted run evidence. They are **not a continuously synchronized live job store**. To export another accepted run:

```sh
node --env-file=.env scripts/export-hosted-publication.mjs AUTOMATION_ID ACCEPTED_RUN_ID
```

This also requires the server-only `SUPABASE_SECRET_KEY`. Both tables enable row-level security and prohibit anonymous and ordinary authenticated data access. Workflow execution and result retrieval use the authenticated Edge Function.

## Scope of the current Lemonade demo

The demonstrated workflow reads a known policy page using its saved authenticated session. It verifies and returns the rendered policy content. It does not change coverage or create insurance. The Rainey policy demonstrated is cancelled, so present its coverage as historical. General discovery, popup handling, automatic repair, and fully compiled deterministic execution are not proven by this specific run.

## Recover a failed read-only publication smoke test

After resolving an upstream outage or waiting out a rate limit, an owner or developer can call `POST /studio/activations/ACTIVATION_ID/retry` through the authenticated gateway. It returns HTTP 202 with a new `activationId` and `smokeRunId`; poll `GET /studio/activations/NEW_ACTIVATION_ID` for the outcome. This avoids holding the Edge Function request open during browser execution.

The retry uses the original account, input, engine selection, and immutable artifact. The failed activation remains in history, and the new run records a `publication_retry` event with its actor and original activation. The previous binding stays active until verification passes. Concurrent retries, changed bindings, invalid artifacts, and write workflows are rejected. This endpoint is an explicit read-only recovery action, not automatic retry of external mutations. Studio’s Deployment section offers “Retry smoke test” on the latest failed read-only activation and refreshes its status while the new test runs.
