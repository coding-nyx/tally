# Tally project instructions

Private, single-owner personal finance app. PostgreSQL is the only store; the browser keeps only display preferences.

- Read README.md and docs/review-2026-10.md first. `src/lib/core/ops.ts` is the single operation registry: UI, REST (`/api/v3`), MCP (`/api/mcp`) and the assistant all call it. Add features as ops with zod schemas; never add a second write path.
- Money is integer minor units. Journals are double-entry and append-only: amount/date/account changes reverse and re-post (`updateTransaction`), deletions are reversals. Note, payee and category edits are in place. INR and USD books are separate.
- Schema changes go in a new numbered file under `migrations/agent-tools/`; never edit an applied migration. Grant the runtime role what it needs inside the migration.
- Keep private ingress as is: loopback bindings, tailnet auth via the trusted proxy chain, no public listeners. Dev auth mode serves loopback only.
- Tests: `npm test` (pure modules), typecheck, lint, `npm run build:hub`. For integration, run a disposable PostgreSQL container and exercise ops through `runOp`; never test against the production database.
- Keep secrets, dumps, screenshots and live figures out of Git. Releases use `deploy/hub/release.sh` after committing.
