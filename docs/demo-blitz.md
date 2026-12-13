# Demo blitz backlog

Discussed with Rick on December 13, 2026. Implementation status after the integration blitz. Checked items have code and acceptance evidence; explicit limitations remain below.

## End-to-end product flow to complete

- [x] Owner-facing Plaid Sandbox onboarding link and test-bank connection. Discover seeded recurring PG&E transactions; clearly distinguish sandbox data from real financial activity. Verify the complete owner-facing connection journey, rather than just API access.
- [x] Proactively suggest tracking the likely monthly electric bill. Bank patterns indicate an expected recurrence; obtain actual amount, due date, autopay, scheduled-payment and paid status from the provider before proposing payment.
- [x] On consent, create or reuse the Bills list and add the PG&E next-action task linked to the recurring responsibility. Map that same task into headless Vercel Board coordination, Studio, and MCP. Current Board payment-intent mapping does not yet cover all Bills tasks.
- [x] Persist needs-login, needs-user-choice, awaiting-approval, running, and checked-result states on the shared work item. A different authorized client must be able to discover and continue the same pending task.
- [x] Add conversational payment-method selection: prefer the credit/debit-card route when requested, discover the available saved methods, ask the owner which one, accept the Business-card choice, persist that choice, and resume the browser to select the exact matching method. Use masked descriptions; ask for clarification or secure browser selection if ambiguous. Do not infer bank-account selection from the Plaid connection.
- [x] After selecting the method, read fees and present exact amount, payment date, selected funding method and total for separate owner approval. Changing a material detail invalidates the pending approval. Method selection alone does not authorize submission.
- [x] Verify the two-client journey with Claude and Codex: initiate or continue work in one, retrieve the same task and checked result in the other, and prevent repeat execution of the same account/bill.

Simulation versus live-demo choices will be decided separately. These backlog entries record desired behavior, not authorization to submit a real payment or a claim that merchant integration is implemented.

## Integration work

- [x] Use TypeSafe Jev's typed classification API for transaction/task list suggestions, independently of its browser adapter. Supply bounded context and permitted list choices such as Bills, Work, Travel, and Needs review; validate the returned choice server-side, retain decision provenance, and route uncertain/invalid/unavailable responses to review. Preserve deterministic recurrence detection and user consent before creating a tracked responsibility. Classification cannot authorize payments. Evaluate labeled synthetic examples before making accuracy or efficiency claims.

- [x] Add the closing recurring-task offer: after a checked result, ask whether to track this responsibility monthly. Persist recurrence, timezone, next check and notification/approval policy in Pixie; schedule and deduplicate due work, then launch each browser job in smol. smol is the execution VM, not the current scheduler. Recurring tracking does not itself authorize future payments. Demonstrate durable recovery and no duplicate scheduled jobs.

- [x] Add Factory as the constrained repair worker. Produce a retained proposal artifact from failed-run evidence; preserve Pixie's independent evaluation, approval, spending limits, and promotion gates. Keep the existing repair path working until live validation passes.
- [x] Add a secure Notte account-login handoff returned through MCP. Owner-authenticated, short-lived, request-bound entry for credentials; no secret values in chat, model context, traces, or Board posts. Handle MFA or browser takeover and verify the saved session before resuming. First real PG&E acceptance is login and bill reading only; payment authorization remains separate.
- [x] Clarify synthetic bill/account labels so separate test fixtures are not presented as duplicate payments for one real account.
- [x] Embed Notte's interactive live viewer in the protected Pixie login handoff for MFA, device approval, or manual login. Return the Pixie link through MCP; keep the signed viewer URL out of chat, traces, and Board. Pause automated input during takeover, enforce session ownership and expiry, stop the browser on completion, and verify authentication before resuming. Documented provider support is not yet live-tested in Pixie: https://docs.notte.cc/features/sessions/embed-iframe.
- [ ] Stretch: Reducto bill-photo intake, validated extracted fields and website, feeding the same review and approval flow.

Demo clients: Claude and Codex, sharing Pixie's persisted work and receipts. Duet is outside the required demo scope.

## Acceptance limits

- Real Plaid Link launch was inspected in Studio; owner acceptance of Plaid terms and the complete human Link journey remain manual and unverified. The official Sandbox token/exchange/custom-user API path, nine transactions, classification, tracking and duplicate protection passed live. Seeded transactions may take time to appear; availability is reported separately from seed acceptance.
- PG&E login and payment are synthetic only. Real Notte, smol, TypeSafe Jev, Factory, Board and Traceroot services were exercised. The profile from the protected synthetic login was reused in the live bill review.
- Monthly scheduling creates review tasks only. The static December bill fixture is not a general future-bill/payment integration.
- The workspace has explicit workflow links and payment states. General-purpose task choice states and arbitrary non-PG&E execution remain future product work.
- Reducto intake remains a stretch goal. No real credentials or payment network were used.
