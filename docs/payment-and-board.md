# Payment, improvement, and Board design

The simulator is an application with a durable ledger, not a stubbed success response. A real Notte browser submits its HTML form from an isolated smol worker. The server validates authority again at submission, creates one unique receipt atomically, and renders it. Pixie independently compares browser output, the approved facts, and ledger receipt before marking the run complete.

Approval binds intent, tenant/account, bill key, source review, exact amount, currency, demo funding, cap, and expiration. The capability handed to the browser is random, stored only as a hash, and invalidated when the run finishes. Its form cannot supply a new amount or account. One bill/account/period has one intent and one receipt. Rolling spend is checked in the ledger transaction.

A v1 action-label regression fails before debit and records observed controls and failure evidence. The repair planner receives only bounded synthetic labels and a failure description. Its structured proposal is checked against the one allowed label change; canonical definition comparison guards remote writes. A v2 rerun uses the same still-valid approval. Evaluation requires a verified receipt, the same approval, no first-attempt receipt, exactly one final receipt, and unchanged spending limits. Successful evaluation promotes the skill for that tenant.

Vercel Board provides intake, ownership/claim, blocked/review states, handoff links and checked results. The `pixie` profile is narrowed to the private demo channel. Board messages do not grant authority. Pixie retains its approval/receipt ledger; Board is the coordination surface.

Payment audit changes enqueue durable, idempotent Board events. Posts contain synthetic task metadata and authenticated inspection links, not credentials, browser capabilities, bank details or private screenshots. Outages leave events pending and retry. A task is completed only after checking persisted verification and receipt evidence. Earlier history imported by owner-triggered synchronization is labeled with source audit timestamps; it is not proof that those earlier runs were coordinated live through Board.

The current installation is a single-process SQLite demo. Cloud providers are real and can incur usage costs. Provider credentials are server-only. Do not expose the official local Board inspector publicly: it acts with its caller's identity. Use the authenticated Studio and scoped MCP surface for remote inspection.
