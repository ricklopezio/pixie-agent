# ✦ Pixie

**The API for how your company works.**

Turn a business process into a tested workflow your agents can run. Your processes. Your infrastructure. Your control.

## Start here

This new repository contains **Launch One**, an interactive React and Framer Motion product prototype, and the proposed framework architecture. The prototype simulates CLI setup, deployment, browser takeover, and policy extraction. It does not connect to Lemonade, deploy infrastructure, collect credentials, or execute real workflows.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Select **Play journey** or navigate individual chapters. The human-login chapter intentionally waits for a demonstration of the handoff.

```sh
npm test
npm run build
```

## The proposed experience

1. Initialize a customer-owned project and select providers by category.
2. Define a business model and demonstrate the source process.
3. Generate, review, and test a versioned workflow.
4. Publish to customer-controlled infrastructure.
5. Connect Claude or Codex, complete any human login step, and receive verified results.

Initial target stack: Jev / TypeSafe, Browserbase, Supabase, and Render. Other providers are planned, not implemented. A managed offering is a future delivery option using the same core framework.

## Explore

- [Launch One source](launches/launch-one/)
- [Architecture and repository proposal](docs/architecture.md)
- [Research: Airbyte and LoopBack](docs/research.md)
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)
- [Code of conduct](CODE_OF_CONDUCT.md)

## Status and roadmap

Today: interactive simulated product journey and architecture. Next: the framework CLI, shared operation contracts, synthetic end-to-end execution, protected human handoff, and an authorized read-only Lemonade integration. Production readiness requires the acceptance gates in the architecture document.

This project starts its own implementation history for the hackathon. Previous Pixie work informs the design; new-project eligibility depends on the organizer's actual rules, not merely creating a new Git repository. See [provenance](PROVENANCE.md).

## Community

Help improve the developer experience, provider contracts, tests, and documentation. Reusable contributions must exclude customer business rules, private data, credentials, and authenticated portal recordings.

## License

Apache-2.0. Third-party dependencies retain their respective licenses.
