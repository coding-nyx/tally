# Tally

**Your finances, in one private workspace.** A self-hosted personal finance app for one person: bank accounts, cash, credit cards, loans, investments, statement imports, budgets, salary slips and an Indian tax estimate, with an AI assistant and an MCP server that expose every operation to agents.

## What it does

| Area | Details |
| --- | --- |
| **Home** | Net worth with breakdown and 12-month history, this month's income/spend/savings, budgets vs actual, cash-flow trend, upcoming card bills, EMIs and recurring entries, items that need attention |
| **Entry** | One sheet for expense, income, transfer, card bill payment, loan EMI and refund. Accounts filtered by kind, payee memory with remembered category/account, split entries, inline duplicate warning. Keyboard shortcut `A` |
| **Accounts** | Bank, cash, credit card, loan and investment accounts with balance history. Cards show limit, utilisation, current bill, due date and minimum. Loans show terms, EMI schedule, interest paid and payoff date |
| **Import** | CSV, selectable-text PDF or pasted rows. Detects delimiter, preamble, bank profile (HDFC, ICICI, SBI, Axis, Kotak, Federal/Jupiter, Indian Bank, Amex, generic), date format and amount layout. Flags rows already recorded, matches rows to existing manual entries, suggests categories and payees, learns from corrections, reconciles the closing balance, and records the card bill from a card statement |
| **Investments** | Investment accounts with holdings (funds, stocks, ETFs, gold, FDs, RDs, PPF, EPF, NPS…), dated valuations, allocation, gains. Contributions are transfers, so they never count as spending |
| **Salary & tax** | Pay slips per financial year with components and deductions, TDS tracking, old vs new regime estimate with projection |
| **Assistant** | Chat with DeepSeek or any OpenAI-compatible model. The model reads your ledger through tools and proposes changes you apply with one click |
| **MCP & API** | Streamable HTTP MCP endpoint served in-process at `/api/mcp`; REST at `/api/v3`; CSV export; stdio relay for older clients |

Money is stored as integer minor units (paise/cents). Every movement is a balanced double-entry journal in PostgreSQL. Edits to note, payee and category are in place; changes to amount, date or account reverse the original and re-post, so history is never rewritten. INR and USD books are separate.

## Setup

Requirements: Node 22+, PostgreSQL 17 (Docker Compose files for the private deployment are in `deploy/hub`).

```sh
npm ci
export TALLY_AGENT_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/tally
npm run db:migrate           # applies migrations/agent-tools/*.sql (checksum tracked)
npm run db:migrate-data      # only when upgrading a v2 database: copies old workspace data into the new tables
npm run dev                  # http://127.0.0.1:8080, dev auth mode (loopback only)
```

Quality gates: `npm run typecheck`, `npm test`, `npm run lint`, `npm run build:hub`.

### Runtime configuration

| Variable | Purpose |
| --- | --- |
| `TALLY_AGENT_DATABASE_URL` / `_FILE` | PostgreSQL connection for the runtime role |
| `TALLY_AGENT_AUTH_MODE` | `tailnet` (default in production), `bearer`, or `dev` (loopback only) |
| `TALLY_AGENT_PUBLIC_ORIGIN` | Canonical `https://host.tailnet.ts.net` origin (tailnet mode) |
| `TALLY_AGENT_TRUSTED_PROXY_IPS` | Socket IPs of the local reverse proxy (tailnet mode) |
| `TALLY_AGENT_WORKSPACE_ID` | Workspace identifier (default `personal`) |
| `TALLY_ACCESS_TOKENS` / `_FILE` | Comma/newline separated bearer tokens (≥24 chars) for API/MCP clients outside the tailnet |
| `TALLY_AI_API_KEY` / `_FILE`, `TALLY_AI_BASE_URL`, `TALLY_AI_MODEL` | Optional AI provider defaults; the key can also be saved from Settings → Assistant |
| `TALLY_BASE_PATH`, `TALLY_DEPLOY_TARGET` | Build-time: `/finance/` and `node` for the hub deployment |

Tailnet mode trusts only requests that arrive through the local proxy chain (Tailscale Serve → Caddy → app) from a tailnet address. There is no application login; everyone on the tailnet who can reach the host has full access.

## MCP

Point any Streamable-HTTP MCP client at `https://<host>/finance/api/mcp`. With Claude Code:

```sh
claude mcp add --transport http tally https://<host>/finance/api/mcp
```

Clients limited to stdio can run the relay from a checkout:

```json
{ "mcpServers": { "tally": { "command": "node", "args": ["--experimental-strip-types", "/path/to/tally/scripts/tally-mcp.ts"], "env": { "TALLY_URL": "https://<host>/finance" } } } }
```

Tools mirror the operation registry in `src/lib/core/ops.ts` (`tally_get_overview`, `tally_create_transaction`, `tally_create_import`, …). Amounts are integer minor units; `tally_find_duplicates` guards against double entry; imports go `create_import → get_import (includeRows) → decide_import_rows → commit_import`.

## Layout

```
src/lib/core/        domain + persistence (ledger, categories, reports, cards, loans, investments, import/, salary, tax, recurring, settings, ai, mcp, http, auth)
src/lib/core/ops.ts  the operation registry shared by REST, MCP and the assistant
src/routes/          TanStack Start pages and the /api/v3, /api/mcp handlers
src/components/      UI primitives, charts, entry sheet
migrations/agent-tools/  PostgreSQL schema (0001–0005)
scripts/             migrations, data migration, stdio MCP relay, route generation, launcher
deploy/hub/          private deployment (Compose, Caddy, Dockerfile, release script, backup)
docs/                review and archived design notes
```

See [docs/review-2026-10.md](docs/review-2026-10.md) for the review that led to this version and [deploy/hub/README.md](deploy/hub/README.md) for releases.
