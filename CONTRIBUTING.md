# Contributing to Pixie

Welcome. Start with the README and architecture; distinguish the working prototype from proposed runtime features.

## Local setup

Use Node.js 22 or newer with npm. Run `npm ci`, `npm run build`, `npm test`, `npm run typecheck`, and `npm run lint`. Start the runtime with `npm run dev`; start the separate prototype with `npm run prototype:dev`.

## Changes

Open a focused issue describing the problem and expected behavior. Keep pull requests small and explain the user-facing change, verification performed, and limitations. Include screenshots for visual changes. Preserve keyboard navigation, reduced-motion support and responsive layouts.

Do not silently turn simulated screens into claims of real execution. A new provider needs a configuration schema, capability declaration, contract tests and documented limitations before it is marked supported.

## Tests

Default tests must run without cloud credentials or paid calls. Test state transitions and failure cases, not just snapshots. Runtime tests cover synthetic portal integration tests, REST/MCP parity, authorization boundaries, worker restart and duplicate-resume tests. Live portal checks require explicit account authorization and never run on untrusted fork pull requests.

## Ownership

Contribute only material you have the right to share. Keep customer workflows, personal data, credentials, session URLs and recordings out of public issues and source. Contributions are under the repository's Apache-2.0 license.
