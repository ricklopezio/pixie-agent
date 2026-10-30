# Security

Pixie includes a real CLI, API, Studio, and browser execution runtime. Launch One remains a separate simulated frontend. The runtime is under active development and has not completed the enterprise release gates in [the delivery plan](docs/enterprise-melio-plan.md).

Production credentials belong in server-side environment settings. Do not expose Browserbase control URLs, authenticated browser contexts, provider keys, or Supabase service credentials to API clients or public frontend bundles. Use Supabase identity validation and explicit owner/client permissions for hosted deployments; local development tokens are not production credentials.

The current SQLite runtime supports one gateway process per database. Do not run multiple replicas against it. On restart, interrupted reads and unstarted queued jobs fail explicitly. Potentially executed writes enter `needs_review` with an unknown outcome, including when their definition snapshot cannot establish read-only behavior. Reconcile the external application's state before issuing a new mutation request. Request idempotency prevents replay with the same key and request scope; it does not establish exactly-once effects in a third-party website.

Do not put credentials, personal policy details, cookies or browser control URLs into an issue. For a suspected vulnerability, use GitHub private vulnerability reporting when enabled on the published repository. If unavailable, contact the maintainer privately before disclosure; do not post exploit details publicly. A verified reporting contact must be established before the first public runtime release.

Only the latest development revision is maintained at this stage. No response-time or production-support guarantee is offered. Dependency and runtime security checks are release requirements, not claims of certification.
