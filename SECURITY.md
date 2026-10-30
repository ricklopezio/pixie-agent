# Security

Pixie includes a real CLI, API, Studio, and browser execution runtime. Launch One remains a separate simulated frontend. The runtime is under active development and has not completed the enterprise release gates in [the delivery plan](docs/enterprise-melio-plan.md).

Production credentials belong in server-side environment settings. Do not expose Browserbase control URLs, authenticated browser contexts, provider keys, or Supabase service credentials to API clients or public frontend bundles. Use Supabase identity validation and explicit owner/client permissions for hosted deployments; local development tokens are not production credentials.

The current SQLite runtime supports one gateway process per database. Do not run multiple replicas against it. On restart, interrupted reads and unstarted queued jobs fail explicitly. Potentially executed writes enter `needs_review` with an unknown outcome, including when their definition snapshot cannot establish read-only behavior. Reconcile the external application's state before issuing a new mutation request. Request idempotency prevents replay with the same key and request scope; it does not establish exactly-once effects in a third-party website.

Do not put credentials, personal policy details, cookies or browser control URLs into an issue. For a suspected vulnerability, use GitHub private vulnerability reporting when enabled on the published repository. If unavailable, contact the maintainer privately before disclosure; do not post exploit details publicly. A verified reporting contact must be established before the first public runtime release.

Only the latest development revision is maintained at this stage. No response-time or production-support guarantee is offered. Dependency and runtime security checks are release requirements, not claims of certification.

## Stored account secrets

Hosted startup requires `PIXIE_SECRET_ENCRYPTION_KEY` (32 random bytes encoded as 64 hex characters). Stored account secrets use AES-256-GCM with a fresh nonce and tenant/account/secret-name authenticated context. Both execution backends use the same decrypting store. Missing keys, tampering, and cross-account ciphertext copies fail closed. The encryption key belongs in the customer's server-side secret manager, separately from database backups. This protects the stored credential fields; it does not encrypt browser profiles, screenshots, extracted results, or the entire SQLite database.

Local development without a key retains plaintext fixture compatibility and must not hold production credentials. Enabling encryption refuses legacy plaintext records until explicitly migrated. Stop all runtime processes, protect a database backup, build the API, then run:

```sh
# Set these privately in the shell or deployment secret manager, without logging values:
# PIXIE_SQLITE_PATH: absolute path to the existing gateway.sqlite
# PIXIE_SECRET_ENCRYPTION_KEY: the key used on subsequent runtime startup
node scripts/encrypt-account-secrets.mjs --offline
```

The migration is transactional and verifies existing encrypted entries before committing. It then checkpoints/truncates SQLite WAL and vacuums the offline database. Old backups, filesystem snapshots, and storage-device remnants may still contain plaintext; manage those under the customer's retention policy. Retain the encryption key with protected recovery material: losing it loses access to stored credentials. Automated key rotation and external vault integration are not implemented yet. Do not deploy hosted updates until the encryption key and any required legacy migration are prepared.

### Account-scoped client keys

For a machine client that should operate only one account, issue a restricted key:

```sh
npm run pixie -- keys create melio-agent --role client --account ACCOUNT_ID
```

Owners can also select an account when creating a client key in Studio. The key-creation API accepts `accountIds` (an array of account IDs owned by the same tenant). An empty array denies all account execution; omitting the field retains access to all accounts in that tenant for compatibility. Existing keys retain their original access. Scope is immutable: revoke and reissue a key to change it.

The restriction covers invocation, run status/results, evidence, authentication resumption, and cancellation across REST and MCP, for SQLite and Postgres endpoint execution. Published operation schemas remain visible within the tenant. Client keys cannot operate Studio's human-login controls. Account restrictions apply to client API keys and optionally to hosted Supabase clients as described below; owner, developer, and operator identities retain their tenant-wide role permissions. This is not per-operation or per-record authorization.

Hosted client identities can be restricted with `SUPABASE_CLIENT_ACCOUNT_SCOPES`, a JSON object mapping an allowlisted Supabase user UUID to account IDs. For example, `{"USER_UUID":["acct_melio"]}` restricts that client to Melio; `[]` denies all account execution. The mapping does not itself allowlist a user: `SUPABASE_CLIENT_IDS` is still required. Omitted users retain tenant-wide access for compatibility. Configure this server-side on Render and restart the runtime after changes; existing MCP sessions must reconnect after a restart. Operators and owners retain their role's tenant-wide access. Configure `PIXIE_OPERATOR_IDS` in the Edge Function and matching `SUPABASE_OPERATOR_IDS` in the runtime for operator handoffs/recovery.

### Hosted startup migration

The Docker entrypoint runs `scripts/start-runtime.mjs` before opening the API. In hosted mode, it validates the encryption-key format and authenticates existing encrypted secrets. Legacy plaintext secrets block startup unless `PIXIE_MIGRATE_ACCOUNT_SECRETS=1` is explicitly configured. With that opt-in, the preflight makes a consistent SQLite `VACUUM INTO` backup, checks its integrity, encrypts secrets, and compacts the active database. Only then does it start the application. A missing or wrong key fails closed.

Use this only for a single-runtime upgrade after stopping the prior runtime; it is not an online migration or a cross-process coordination mechanism. Keep the same encryption key across restarts. Remove the migration opt-in after verifying the upgrade. Backups are retained in `GATEWAY_DATA_DIR/upgrade-backups` (directory mode 0700, files 0600) and can contain plaintext credentials and other sensitive data. Restrict and encrypt backup storage, then apply your retention policy after confirming recovery; do not publish these files or assume compaction erased old snapshots. Restore the complete backup with compatible code/configuration if rollback is needed—changing the key does not decrypt an encrypted database.
