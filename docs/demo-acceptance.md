# Personal-agent demo acceptance

Verified December 13, 2026 against the local Pixie service exposed through the authenticated ngrok MCP/API deployment. Provider responses were real; bank data, credentials and the PG&E portal/payment were explicitly synthetic.

## Observed journey

1. Plaid accepted Link-token creation and an official Sandbox test-token exchange. Nine provider-stored synthetic transactions produced three monthly patterns. Jev classified the utility responsibility into Bills; owner consent created one task, with repeated tracking deduplicated.
2. A real Notte browser opened the synthetic login portal. Protected credential entry, encrypted storage, interactive MFA, independent browser/server verification, profile saving, cleanup and later profile reuse all passed. Closed viewer access was rejected; MCP status contained no credentials or browser capabilities.
3. The tracked PG&E responsibility was explicitly linked to its provider account. Jev made a bounded browser decision in a real smol VM controlling Notte; bill extraction passed independent verification and Traceroot ingestion.
4. The owner approved the synthetic Business card, $192.18 bill plus $1.50 illustrative fee, $193.68 total, date, and $200 cap. A client key could not approve.
5. An intentional old-button regression stopped without debit. Factory Droid produced a data-only replacement-label artifact. Pixie reran under the same approval and independently verified exactly one receipt. The one controlled case improved from 0/1 to 1/1; this is not a general learning benchmark.
6. The same Bills item and Board task showed the checked result. Monthly tracking saved the next review without authorizing a future payment. After restart, the task, receipt and recurrence survived; two separate authenticated MCP sessions returned the same payment reference and status.

Studio was visually inspected for the unified task, synthetic funding/fees, Factory repair evaluation, Jev classification provenance, receipt and recurrence. Historical test fixtures remain visible with separate account names.

## Validation

- Workspace build and type checks pass; lint passes.
- API suite: 104 passed, one environment-gated Postgres test skipped.
- Full workspace tests passed, with existing environment-gated browser/Postgres skips; Python worker: 13 passed.
- Regression checks cover account/tenant scope, approval and funding binding, fee-inclusive limits, duplicate protection, unsafe repair output, secret isolation, timezone recurrence, wrong-merchant links and unverified completion states.
- Factory performed implementation and independent code review. Four consistency findings were corrected before final acceptance.
- Current environment secrets were scanned against source files; no exact matches were found. Private artifacts remain under ignored `.pixie/checks/`.

## Remaining boundaries

- Plaid Link was launched and inspected, but its human terms/consent step was not accepted by the assistant. Backend acceptance uses Plaid's official Sandbox testing API rather than claiming the full human browser journey was completed. Newly seeded Sandbox rows can appear asynchronously; seed acceptance and readback availability are separate states.
- Real PG&E credentials, real merchant payments and production financial connections remain outside this phase. The handoff deliberately rejects actual credentials.
- The monthly scheduler creates review tasks. The static December bill fixture is not a future-bill/payment integration.
- Reducto photo intake remains a stretch goal.
- This acceptance targets the local/ngrok deployment. It does not claim the earlier Render deployment has these new changes.
