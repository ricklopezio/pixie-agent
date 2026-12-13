# Phase two: PG&E partner path

Notte owns the remote browser. A short-lived smol VM receives only the reviewed Python worker, a read-only job definition, and the session-scoped CDP credential. It does not receive Render credentials, Supabase administrator credentials, bank tokens, or saved account passwords. With opt-in `PIXIE_PARTNER_ENGINE=live`, the VM also receives `TYPESAFE_API_KEY` in its process environment, and only for the exact read-only review that starts at `/demo/pge/:scenario/start`, so the Jev model makes one bounded link choice. Payments always remain scripted. See the developer guide. The existing deterministic controller enforces the origin and action limits. Screenshots return to private server storage before the VM is deleted. A ten-minute VM TTL bounds orphan lifetime if cleanup fails.

Traceroot receives manual stage spans for browser acquisition, isolated execution, and independent verification, plus synthetic/accepted flags. Automatic instrumentation is disabled. Account values, DOM, screenshots, prompts, credentials, viewer links, and CDP URLs are excluded from spans. A trace export failure leaves the run in review, rather than claiming complete partner acceptance.

Studio includes a synthetic PG&E review panel; REST and MCP expose the same persisted runs. All three integrations must be configured. Missing keys do not silently fall back to Browserbase or a local worker. REST run creation is owner/developer only; MCP creation uses the existing authenticated client key with explicit confirmation and account scoping; run results and screenshot evidence enforce tenant and account scope. Browserbase remains the existing general automation path.

## Validation

Set server-only `NOTTE_API_KEY`, `SMOL_CLOUD_TOKEN`, and `TRACEROOT_API_KEY` in the private root `.env`. Deploy using the existing private release workflow. Run:

```sh
PIXIE_SMOKE_URL=https://pixie-personal.onrender.com node scripts/smoke-pge-partners.mjs
```

The acceptance sequence deliberately rejects an incomplete bill, then reviews complete unpaid, autopay, and already-scheduled bills. The incomplete case demonstrates verification catching missing evidence. It is a failure-and-recovery demonstration, not autonomous learning or an agent repairing its own code.

## Current boundaries

The public `/demo/pge/:scenario` fixture is explicitly synthetic and contains no real account data or payment controls. No real PG&E login, balance, or payment has been validated by this path. The Notte adapter supports saved profile IDs, but secure PG&E profile enrollment and merchant-specific selectors still require a separate authenticated handoff and validation. No payment operation is exposed. The first acceptance target is genuine partner execution of the synthetic bill, followed by live read-only PG&E validation when the user is available.

Dependency-cold smol VMs install the pinned worker with uv. The overall worker timeout is five minutes; VM TTL is ten minutes. A prebuilt image is a later latency improvement. Egress is open for package installation and Notte CDP; the browser controller restricts portal origins. This is not a claim of network-level domain isolation.
