#!/usr/bin/env bash
# Build, migrate and activate a Tally release on hub. Run from the repo root on the workstation.
set -euo pipefail
HOST=${TALLY_HOST:-pacman@hub}
ROOT=${TALLY_REMOTE_ROOT:-/home/pacman/tally}
STAMP=$(date -u +%Y%m%d-%H%M%S)
MIGRATE=1
for arg in "$@"; do [ "$arg" = "--no-migrate" ] && MIGRATE=0; done
if [ -n "$(git status --porcelain)" ]; then echo "Commit or stash changes first (release packs HEAD)." >&2; exit 1; fi
COMMIT=$(git rev-parse HEAD)
echo "→ packing $COMMIT"
git archive --format=tar.gz -o "/tmp/tally-$STAMP.tar.gz" HEAD
ssh "$HOST" "mkdir -p $ROOT/staging/$STAMP $ROOT/releases/$STAMP"
scp -q "/tmp/tally-$STAMP.tar.gz" "$HOST:$ROOT/staging/$STAMP/source.tar.gz"
rm -f "/tmp/tally-$STAMP.tar.gz"
ssh "$HOST" bash -s -- "$ROOT" "$STAMP" "$COMMIT" "$MIGRATE" <<'REMOTE'
set -euo pipefail
ROOT=$1; STAMP=$2; COMMIT=$3; MIGRATE=$4
REL=$ROOT/releases/$STAMP
tar -xzf "$ROOT/staging/$STAMP/source.tar.gz" -C "$REL"
echo "$COMMIT" > "$REL/RELEASE_COMMIT"
cd "$REL"
echo "→ building image tally-hub:$STAMP"
docker build -q -f deploy/hub/Dockerfile --target build -t "tally-build:$STAMP" . > /dev/null
docker build -q -f deploy/hub/Dockerfile -t "tally-hub:$STAMP" . > /dev/null
IMAGE=$(docker image inspect "tally-hub:$STAMP" --format '{{.Id}}')
PREV=$(docker inspect tally-finance-1 --format '{{.Image}}' 2>/dev/null || true)
echo "   image $IMAGE (previous ${PREV:-none})"
# effective compose config of the running project, pointed at this release's files
FILES=$(docker inspect tally-finance-1 --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' 2>/dev/null | tr ',' '\n' | grep -v override | sed "s#$ROOT/releases/[^/]*/#$REL/#" | sort -u)
ARGS=""; for f in $FILES; do [ -f "$f" ] && ARGS="$ARGS -f $f"; done
# keep the gateway's live Caddyfile bind source so compose sees no change for the gateway service
CADDY_SRC=$(docker inspect tally-gateway-1 --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' 2>/dev/null || true)
[ -n "$CADDY_SRC" ] && sed -i "s#- ./Caddyfile:/etc/caddy/Caddyfile:ro#- $CADDY_SRC:/etc/caddy/Caddyfile:ro#" deploy/hub/compose.yaml
printf 'services:\n  finance:\n    image: %s\n' "$IMAGE" > deploy/hub/active-image.override.yaml
[ -n "$PREV" ] && printf 'services:\n  finance:\n    image: %s\n' "$PREV" > deploy/hub/rollback-image.override.yaml
ENVV=$(docker inspect tally-finance-1 --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E '^TALLY_AGENT_(PUBLIC_ORIGIN|WORKSPACE_ID|TRUSTED_PROXY_IPS)=' | sed 's/^/export /')
eval "$ENVV"
export TALLY_DATABASE_ROOT=$ROOT/database
echo "→ backup"
TALLY_DATABASE_ROOT=$ROOT/database sh deploy/hub/backup-database.sh
if [ "$MIGRATE" = "1" ]; then
  echo "→ migrations"
  docker run --rm --network tally_ledger -e TALLY_AGENT_ENABLED=true -e TALLY_AGENT_DATABASE_URL="$(cat $ROOT/database/secrets/admin-url)" "tally-build:$STAMP" sh -c "node scripts/migrate-agent-tools.mjs && node scripts/migrate-core-data.mjs"
fi
echo "→ activating"
docker compose --project-name tally $ARGS -f deploy/hub/active-image.override.yaml up -d --no-deps --no-build finance > /dev/null
for i in $(seq 1 40); do
  STATUS=$(docker inspect tally-finance-1 --format '{{.State.Health.Status}}' 2>/dev/null || echo starting)
  [ "$STATUS" = healthy ] && break
  sleep 2
done
echo "   health: $STATUS"
if [ "$STATUS" != healthy ]; then
  echo "!! new container unhealthy; rolling back to $PREV" >&2
  docker logs --tail 40 tally-finance-1 >&2 || true
  [ -n "$PREV" ] && docker compose --project-name tally $ARGS -f deploy/hub/rollback-image.override.yaml up -d --no-deps --no-build finance > /dev/null
  exit 1
fi
curl -fsS -o /dev/null -w "   /finance/ → %{http_code}\n" http://127.0.0.1:3001/finance/
curl -fsS http://127.0.0.1:3001/finance/api/v3/health && echo
ln -sfn "$REL" "$ROOT/current.next" && mv -T "$ROOT/current.next" "$ROOT/current"
docker image rm "tally-build:$STAMP" > /dev/null 2>&1 || true
echo "→ release $STAMP active ($COMMIT)"
REMOTE
