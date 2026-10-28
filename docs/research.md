# Airbyte and LoopBack research for Pixie

Date: 2026-10-27. Status: repository inspection and design recommendation, not implementation certification.

## Sources inspected

- [Airbyte](https://github.com/airbytehq/airbyte), tree at `61079e634eb8983717555d353fe39b134452da94`: integration connectors, CDKs, CI, contributor docs and product README. [Python CDK](https://docs.airbyte.com/platform/connector-development/cdk-python) describes connector abstractions and links its separate current Python repository.
- [LoopBack 3](https://github.com/strongloop/loopback), tree at `13371fd2a138a6f39db77e5a455b3170e5d4a0f5`: runtime library, common models, examples and tests. Its CLI and Explorer are separate ecosystem components; the runtime repo alone does not contain the complete authoring experience. [CLI documentation](https://loopback.io/doc/en/lb3/Command-line-tools.html), [API Explorer](https://loopback.io/doc/en/lb3/Use-API-Explorer.html).
- [LoopBack 4](https://github.com/loopbackio/loopback-next), tree at `58c972ec129490fa3479fbbca70a169e1afcd7f7`: packages include CLI, core, context, repository, OpenAPI, REST, Explorer, authentication, authorization and testlab. CLI generators include app, model, datasource, repository, controller and service. [Repository concept](https://loopback.io/doc/en/lb4/Repository.html).

Inspection was bounded to repository trees, READMEs, package metadata and official concept documentation. No full code or security audit was performed. Two attempted project-layout documentation URLs were unavailable; package trees and the official repository concept page were used instead.

## Findings and recommendation

Use LoopBack 3's guided developer experience, LoopBack 4's explicit layers, and Airbyte's extension ecosystem. These are design inspirations, not dependencies to copy wholesale. LoopBack 3 is end-of-life according to the LoopBack 4 README. Airbyte uses multiple licenses; its public source is not blanket permission to copy under Pixie's license.

Pixie should expose complete operations rather than silently turn a data read into a browser job. Keep model, source, repository, workflow and operation separate. Derive REST, OpenAPI and MCP from a shared operation contract. Add async run state and human continuation to the workflow runtime.

The prior Pixie prototype has npm workspaces, CLI, Studio, definition/adapter/recorder packages and a Python Jev worker. Its `apps/api/src/openapi.ts` emits OpenAPI 3.1; `apps/api/src/mcp.ts` binds MCP; `apps/cli/src/main.ts` exposes test/publish/OpenAPI commands. Its CLI treats `awaiting_auth` as terminal, so seamless continuation is not established by those existing commands. This is architectural evidence only: this new repo does not transplant that implementation.

## Updated product decisions

One isolated customer installation: Supabase backend/identity, Render Studio/worker, Browserbase browser runtime, Jev decision provider. A managed version is a later delivery option. Provider categories expose planned alternatives without claiming compatibility. Each customer owns its project; generic community contributions exclude private process definitions.

Browserbase [Contexts](https://docs.browserbase.com/platform/browser/core-features/contexts) preserve authentication data across sessions when configured to persist. Close and synchronization precede reuse. A portal can invalidate authentication; Pixie must detect this and request takeover again. The design promises session reuse attempts, not permanent login or password storage.

## Delivery / validation

See [architecture](architecture.md) for repository trees, CLI journey, deployment diagram, tests, and migration boundaries. The current deliverable is an interactive simulated prototype. Next implement one synthetic end-to-end path, then validate real portal compatibility and authenticated deployment. Do not equate a new repository with compliance with hackathon eligibility rules.

Open questions: organizer reuse rules, first package publication name, exact worker/Edge compatibility, provider plans, exclusive takeover behavior, and reviewed generation-to-script conversion. No paid APIs or customer records were used for this research.
