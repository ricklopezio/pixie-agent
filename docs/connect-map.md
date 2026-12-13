# Connect map: capabilities and observed use

`GET /v1/personal/connect` returns a scoped map of Pixie, MCP assistant identities, and the server's registered tools. It uses the actual tool registry; no sample tool calls or reconstructed historical activity are inserted.

The map distinguishes three kinds of assistant nodes:

- **Setup verified:** the workspace owner has confirmed an integration after a separate test. This attestation is persisted per tenant. It does not assert an active socket or attribute historical tool calls to that product.
- **Observed:** an MCP client supplied its protocol name during initialization or a tool call. That name is client-reported, not an authenticated application identity. Actual first/last observation and tool-call metadata are retained.
- **Available option:** a setup target such as Claude, Codex or Factory, with no inferred connection or usage. Unknown attribution remains null rather than appearing as zero historical usage.

Only owners see tenant-wide usage aggregates. Other roles see the current API key's recorded metadata. Account names, tool arguments, results, credentials, browser capabilities and raw API key IDs are not recorded. External graph IDs are opaque hashes. Suspicious client names containing credential-like values or private URLs are dropped in favor of “Unidentified MCP client.”

The recorded usage window begins when instrumentation is initialized. Earlier calls are not inferred from task receipts or other histories. Counts represent Pixie MCP calls, including success/error outcomes, rather than provider inference counts, bill payments or provider charges. Duration statistics explicitly cover only calls with measured durations.

`POST /v1/personal/connect/integrations` accepts an owner-authenticated `{ "name": "Claude", "confirmed": true }` after the owner has tested that integration. The supported named setup attestations are Claude, Codex and Factory. This metadata operation does not issue credentials or grant new permissions.

The instrumentation helpers never accept argument/result payloads. Telemetry failure must not alter a tool's actual result. The MCP registration wrapper supplies the tool name, client-reported name, outcome, and elapsed duration; a separate initialization hook records observed clients that have not yet called a tool.

Regression checks: `node --test --import tsx apps/api/test/connect-activity.test.ts` covers key/tenant isolation, truthful unknown usage, per-tenant owner attestations, auth boundaries, metadata-only storage and suspicious-name redaction.
