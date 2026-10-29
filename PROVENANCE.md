# Provenance

Created October 27, 2026 as a new Pixie hackathon repository. Architecture is inspired by Airbyte, LoopBack 3, LoopBack 4, and prior Pixie product discussions. The initial prototype was newly authored; runtime reuse was added later as documented below.

Launch One contains newly authored React/Framer Motion prototype code. It uses synthetic insurance data and simulates external services. Dependencies are installed through npm and recorded in the lockfile. Third-party product names identify proposed integrations, not partnerships or endorsements.

Hackathon eligibility for work based on prior ideas must be checked against the organizers' rules before submission.

## Runtime bootstrap (2026-10-29)

At the owner’s explicit request, reused tracked CLI, API, Studio, portal, adapter, recorder, definition, and Jev worker source from the local Pixie prototype at commit 8a4418f. No credentials, customer data, browser profiles, or databases were copied. This is reused pre-existing runtime code, not a claim of entirely new hackathon implementation. The source prototype traces to ricklopezio/gateway at e977fb43736bbd6de0b69a19a7b4bcc91bda5ca6; its source had no license file. Owner authorized reuse; resolve third-party provenance before redistribution. Jev Ultrafast remains a pinned external MIT dependency.

## Public Hacker News demo

The demo reads live public Hacker News front-page HTML at https://news.ycombinator.com/news. No news dataset is bundled. Filter tests use hand-authored synthetic titles and URLs. These fixtures do not represent actual published stories. Private insurance records and browser authentication are excluded from the repository.
