# Private deployment on hub

Three containers under the Compose project `tally`: `gateway` (Caddy on 127.0.0.1:9080 behind Tailscale Serve), `finance` (this app on 127.0.0.1:3001, base path `/finance/`) and `database` (PostgreSQL 17, internal network only). Releases live in `~/tally/releases/<stamp>` with `~/tally/current` pointing at the active one; database data, secrets and backups live under `~/tally/database`.

## Release

From a checkout on the workstation:

```sh
deploy/hub/release.sh            # builds on hub, migrates, activates, verifies
deploy/hub/release.sh --no-migrate
```

The script:

1. Packs the working tree (`git archive` plus uncommitted changes are **not** included: commit first) and copies it to `~/tally/staging/<stamp>`.
2. Builds the arm64 image on hub with `deploy/hub/Dockerfile` (`npm ci`, `npm run build:hub`).
3. Takes a `pg_dump` backup with `backup-database.sh`.
4. Applies schema migrations with the admin connection (`~/tally/database/secrets/admin-url`) and then the one-time data migration (`scripts/migrate-core-data.mjs`), both idempotent.
5. Starts the new image with the existing Compose files plus `active-image.override.yaml`, waits for health, checks `/finance/api/v3/health`, and repoints `current`.

Rollback: `docker compose -p tally -f … -f rollback-image.override.yaml up -d --no-deps finance` with the previous image id (printed by the script), or `pg_restore` the dump taken in step 3 if the schema must be reverted (the v3 migration is additive, so the old image keeps working against the migrated database).

## Runtime environment

Set in `tailnet-access.compose.yaml` / `agent-tools.compose.yaml`: `TALLY_AGENT_ENABLED=true`, `TALLY_AGENT_AUTH_MODE=tailnet`, `TALLY_AGENT_PUBLIC_ORIGIN`, `TALLY_AGENT_TRUSTED_PROXY_IPS`, `TALLY_AGENT_WORKSPACE_ID`, `TALLY_AGENT_DATABASE_URL_FILE=/run/secrets/tally_database_url`. Optional: `TALLY_AI_API_KEY_FILE`, `TALLY_ACCESS_TOKENS_FILE`.

## Database roles

`tally_admin` owns the schema and runs migrations. `tally_runtime` is what the app connects as; migration 0005 grants it what it needs (read/write on the v3 tables, insert/update on journals, never delete).

## Backups

`backup-database.sh` writes `~/tally/database/backups/tally-<stamp>.dump` (custom format). Keep copies off the device.
