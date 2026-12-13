# Notte account connection handoff

This implementation connects an **explicitly synthetic PG&E login fixture**, not the real PG&E website. It uses a real Notte browser and interactive viewer. It intentionally rejects every username/password except the displayed synthetic values. Do not enter real credentials.

1. A client or owner requests `POST /v1/personal/connections` with `{ "accountId": "the-scoped-account" }`.
2. Pixie opens a ten-minute Notte browser against a request-bound fixture and returns an owner-authenticated Studio link. Client-visible status excludes the viewer URL, browser connection, credentials, and fixture capability.
3. The owner opens the link, enters the displayed synthetic credentials, and optionally saves them encrypted with the installation's AES-GCM account-secret store.
4. Pixie uses fixed synthetic login actions. The task pauses for the owner to enter the displayed synthetic MFA code (`000000`) in Notte's interactive viewer. No model sees credentials.
5. The owner selects “I finished · verify login.” Pixie requires both its server-side authenticated simulator session and the browser's signed-in page marker. A click or MFA response alone cannot mark the connection complete.
6. Pixie saves the account-scoped Notte profile, stops the temporary browser, and retains a metadata-only audit. Failure to confirm cleanup yields `cleanup_failed`, not a successful connection.

Owner/developer authentication is required for credentials, viewer, verify and cancel routes. The opaque handoff ID alone grants no owner access. Capabilities expire with the request; cancel, completion and process restart invalidate live handoff access. Interrupted requests need a new browser. Profile storage is retained, but a new connection must be verified again; the implementation does not infer authentication from a saved profile's existence.

Read APIs expose explicit `synthetic: true` and `realAccountConnected: false`. This connection grants no payment authorization. The payment flow remains governed separately by Pixie's exact approval, funding selection, spending limits, canonical simulator write guard, and independent receipt verifier.

Notte documentation: [interactive viewer](https://docs.notte.cc/features/sessions/embed-iframe). Notte's signed viewer remains a session capability; the public MCP response returns Pixie's protected handoff link instead. Never put the viewer URL in Board, traces, chat, or durable audit events.

Validation: `node --test --import tsx apps/api/test/notte-handoff.test.ts` exercises owner-only routes, account/tenant scope, encryption, false-positive verification rejection, expiry, cancellation, restart interruption and secret/capability omission. Provider execution must be verified separately in the intended HTTPS environment.
