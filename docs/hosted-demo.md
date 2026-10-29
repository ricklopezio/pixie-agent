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
