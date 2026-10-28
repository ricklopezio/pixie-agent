# Launch One

Interactive app-on-paper prototype built with React, Framer Motion and Vite. Source lives here; build output lives at the repository root in `dist/`.

Run from repository root: `npm ci`, `npm run dev`, `npm test`, `npm run build`.

Nine chapters: initialize, providers, process/model, Studio decision review, first human login, verification/session persistence, customer deployment, Studio evidence, agent result. Play advances chapters until the first login gate. Manually complete the simulated login to continue. The final agent chapter supports Claude/Codex selection and a session-expiry scenario that returns to takeover.

Everything is simulated. No external credentials, deployment, portal execution or real policy data are used. Provider choices and API routes illustrate the proposed product. Existing-session reuse is conditional on portal acceptance.
