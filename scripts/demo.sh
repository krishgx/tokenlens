#!/usr/bin/env bash
# Run TokenLens locally for a demo: data containers, gateway, worker, web, and seed data.
#
#   scripts/demo.sh up       start everything and auto-seed demo data if missing (safe to run again)
#   scripts/demo.sh status   show what is running
#   scripts/demo.sh seed     ensure demo user exists and refresh demo seed data
#   scripts/demo.sh down     stop gateway, worker and web (containers keep running)
#
# Env overrides:
#   WEB_PORT=3200  GATEWAY_PORT=8787
#   POSTGRES_PORT=15432  CLICKHOUSE_HTTP_PORT=18123  CLICKHOUSE_NATIVE_PORT=19000  DRAGONFLY_PORT=16379
#   COMPOSE_PROJECT=tokenlens-alt
#   DEMO_EMAIL=demo@tokenlens.test  DEMO_PASSWORD=TokenLensDemo!2026  DEMO_NAME="Demo User"
#   SEED_DEMO=auto|force|skip
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG_DIR="$ROOT/.demo-logs"

WEB_PORT="${WEB_PORT:-3200}"
GATEWAY_PORT="${GATEWAY_PORT:-8787}"
POSTGRES_PORT="${POSTGRES_PORT:-15432}"
CLICKHOUSE_HTTP_PORT="${CLICKHOUSE_HTTP_PORT:-18123}"
CLICKHOUSE_NATIVE_PORT="${CLICKHOUSE_NATIVE_PORT:-19000}"
DRAGONFLY_PORT="${DRAGONFLY_PORT:-16379}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-tokenlens-alt}"

PG_CONTAINER="${COMPOSE_PROJECT}-postgres-1"
CH_CONTAINER="${COMPOSE_PROJECT}-clickhouse-1"
DF_CONTAINER="${COMPOSE_PROJECT}-dragonfly-1"
CONTAINERS=("$PG_CONTAINER" "$CH_CONTAINER" "$DF_CONTAINER")

PG_USER="${POSTGRES_USER:-tokenlens}"
PG_DB="${POSTGRES_DB:-tokenlens}"

DEMO_EMAIL="${DEMO_EMAIL:-demo@tokenlens.test}"
DEMO_PASSWORD="${DEMO_PASSWORD:-TokenLensDemo!2026}"
DEMO_NAME="${DEMO_NAME:-Demo User}"
SEED_DEMO="${SEED_DEMO:-auto}"

DEFAULT_ENCRYPTION_KEY="0000000000000000000000000000000000000000000000000000000000000000"
DEFAULT_BETTER_AUTH_SECRET="dev-demo-better-auth-secret-change-in-production-32chars"

export CLICKHOUSE_URL="${CLICKHOUSE_URL:-http://localhost:$CLICKHOUSE_HTTP_PORT}"
export DRAGONFLY_URL="${DRAGONFLY_URL:-redis://localhost:$DRAGONFLY_PORT}"

env_has_key() {
  local file=$1 key=$2
  [ -f "$file" ] && grep -qE "^[[:space:]]*${key}=" "$file"
}

db_url() {
  if [ -n "${DATABASE_URL:-}" ]; then
    printf '%s\n' "$DATABASE_URL"
    return
  fi
  if env_has_key "$ROOT/worker/.env" "DATABASE_URL"; then
    grep '^DATABASE_URL=' "$ROOT/worker/.env" | head -n 1 | cut -d= -f2- | sed "s/localhost:5432/localhost:$POSTGRES_PORT/"
    return
  fi
  printf 'postgres://tokenlens:local@localhost:%s/tokenlens\n' "$POSTGRES_PORT"
}

bun_with_env() {
  if [ -f "$ROOT/worker/.env" ]; then
    bun --env-file="$ROOT/worker/.env" "$@"
  else
    ENCRYPTION_KEY="${ENCRYPTION_KEY:-$DEFAULT_ENCRYPTION_KEY}" bun "$@"
  fi
}

pg_query() {
  local sql=$1
  shift
  printf '%s\n' "$sql" | docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 ${@+"$@"} -tA 2>/dev/null
}

web_ok() { [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://localhost:$WEB_PORT/login")" = "200" ]; }
gateway_ok() { curl -s -m 5 "http://localhost:$GATEWAY_PORT/health" | grep -q '"status":"ok"'; }
worker_ok() { [ -f "$LOG_DIR/worker.pid" ] && kill -0 "$(cat "$LOG_DIR/worker.pid")" 2>/dev/null; }
port_busy() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  elif command -v ss >/dev/null 2>&1; then
    ss -ltn "sport = :$1" 2>/dev/null | grep -q ":$1"
  else
    return 1
  fi
}

wait_for() { # wait_for <seconds> <command...>
  local tries=$1; shift
  for _ in $(seq 1 "$tries"); do "$@" && return 0; sleep 1; done
  return 1
}

start_data() {
  if ! docker info >/dev/null 2>&1; then
    if [ "$(uname -s)" = "Darwin" ] && command -v open >/dev/null 2>&1; then
      echo "Starting Docker Desktop..."
      open -a Docker
      wait_for 120 docker info >/dev/null 2>&1 || { echo "Docker did not start. Open Docker Desktop and run this again."; exit 1; }
    else
      echo "Docker daemon is not running. Start Docker and run this again."
      exit 1
    fi
  fi

  local missing=0
  for c in "${CONTAINERS[@]}"; do
    if ! docker inspect "$c" >/dev/null 2>&1; then
      missing=1
      break
    fi
  done

  if [ "$missing" -eq 1 ]; then
    echo "Creating TokenLens Docker data stack ($COMPOSE_PROJECT)..."
    POSTGRES_PORT="$POSTGRES_PORT" \
    CLICKHOUSE_HTTP_PORT="$CLICKHOUSE_HTTP_PORT" \
    CLICKHOUSE_NATIVE_PORT="$CLICKHOUSE_NATIVE_PORT" \
    DRAGONFLY_PORT="$DRAGONFLY_PORT" \
    docker compose -p "$COMPOSE_PROJECT" -f "$ROOT/docker-compose.dev.yml" up -d
  else
    docker start "${CONTAINERS[@]}" >/dev/null
  fi

  wait_for 60 docker exec "$PG_CONTAINER" pg_isready -U "$PG_USER" >/dev/null 2>&1 || { echo "Postgres did not come up."; exit 1; }
  wait_for 60 sh -c "curl -s -m 2 'http://localhost:$CLICKHOUSE_HTTP_PORT/ping' | grep -q Ok" || { echo "ClickHouse did not come up."; exit 1; }
  wait_for 60 sh -c "docker exec '$DF_CONTAINER' redis-cli ping 2>/dev/null | grep -q PONG" || { echo "DragonflyDB did not come up."; exit 1; }
  echo "Data containers up (Postgres $POSTGRES_PORT, ClickHouse $CLICKHOUSE_HTTP_PORT, DragonflyDB $DRAGONFLY_PORT)."
}

start_app() { # start_app <name> <dir> <command...>
  local name=$1 dir=$2; shift 2
  cd "$ROOT/$dir"
  # Fully detached: no inherited terminal or pipe, so this script can return.
  nohup "$@" >"$LOG_DIR/$name.log" 2>&1 </dev/null &
  echo $! >"$LOG_DIR/$name.pid"
  cd "$ROOT"
}

demo_user_exists() {
  pg_query "SELECT 1 FROM users WHERE lower(email) = lower(:'email') LIMIT 1" -v "email=$DEMO_EMAIL" | grep -q '^1$'
}

ensure_demo_user() {
  if demo_user_exists; then
    return 0
  fi

  if ! web_ok; then
    echo "Demo user ($DEMO_EMAIL) does not exist yet and web is not running. Run 'scripts/demo.sh up' first."
    return 1
  fi

  echo "Creating demo account ($DEMO_EMAIL)..."
  local payload
  payload="$(bun -e 'console.log(JSON.stringify({ name: process.argv[1], email: process.argv[2], password: process.argv[3] }))' "$DEMO_NAME" "$DEMO_EMAIL" "$DEMO_PASSWORD")"
  curl -sS -o /dev/null -m 15 \
    -X POST "http://localhost:$WEB_PORT/api/auth/sign-up/email" \
    -H "Content-Type: application/json" \
    -H "Origin: http://localhost:$WEB_PORT" \
    -d "$payload" || true

  if ! demo_user_exists; then
    echo "Failed to create demo user ($DEMO_EMAIL). Ensure the database tables exist and check $LOG_DIR/web.log."
    return 1
  fi
}

seed_pricing_if_empty() {
  local count
  count="$(pg_query "SELECT count(*) FROM model_pricing" | tr -d '[:space:]' || echo "")"
  if [ "$count" = "0" ]; then
    echo "Seeding model_pricing..."
    ( cd "$ROOT" && bun_with_env packages/shared/src/db/seed.ts )
  fi
}

demo_seeded() {
  local has_pg_key ch_count
  has_pg_key="$(
    pg_query "SELECT 1
              FROM virtual_keys vk
              JOIN workspace_members wm ON wm.workspace_id = vk.workspace_id
              JOIN users u ON u.id = wm.user_id
              WHERE lower(u.email) = lower(:'email') AND vk.name = 'prod-chat'
              LIMIT 1" -v "email=$DEMO_EMAIL" || true
  )"
  [ "$has_pg_key" = "1" ] || return 1

  ch_count="$(
    curl -s -m 5 --get "http://localhost:$CLICKHOUSE_HTTP_PORT/" \
      --data-urlencode "query=SELECT count() FROM request_logs WHERE startsWith(request_id, 'demo_')" 2>/dev/null | tr -d '[:space:]' || echo "0"
  )"
  case "$ch_count" in
    ''|*[!0-9]*) return 1 ;;
    *) [ "$ch_count" -gt 0 ] ;;
  esac
}

seed_data() {
  ensure_demo_user
  seed_pricing_if_empty
  echo "Injecting demo seed data for $DEMO_EMAIL..."
  ( cd "$ROOT" && bun_with_env packages/shared/src/db/seedDemo.ts --email "$DEMO_EMAIL" )
}

up() {
  mkdir -p "$LOG_DIR"
  start_data
  DATABASE_URL="$(db_url)"; export DATABASE_URL

  if gateway_ok; then
    echo "Gateway already running."
  else
    port_busy "$GATEWAY_PORT" && { echo "Port $GATEWAY_PORT is used by something else. Free it and run this again."; exit 1; }
    local gw_cmd=(env "PORT=$GATEWAY_PORT")
    if [ -z "${ENCRYPTION_KEY:-}" ] && ! env_has_key "$ROOT/gateway/.env" "ENCRYPTION_KEY"; then
      gw_cmd+=("ENCRYPTION_KEY=$DEFAULT_ENCRYPTION_KEY")
    fi
    gw_cmd+=(bun src/index.ts)
    start_app gateway gateway "${gw_cmd[@]}"
  fi

  if worker_ok; then
    echo "Worker already running."
  else
    local wk_cmd=(env)
    if [ -z "${ENCRYPTION_KEY:-}" ] && ! env_has_key "$ROOT/worker/.env" "ENCRYPTION_KEY"; then
      wk_cmd+=("ENCRYPTION_KEY=$DEFAULT_ENCRYPTION_KEY")
    fi
    wk_cmd+=(bun src/index.ts)
    start_app worker worker "${wk_cmd[@]}"
  fi

  if web_ok; then
    echo "Web already running."
  else
    port_busy "$WEB_PORT" && { echo "Port $WEB_PORT is used by something else. Run: WEB_PORT=3300 scripts/demo.sh up"; exit 1; }
    local web_cmd=(
      env
      "BETTER_AUTH_URL=http://localhost:$WEB_PORT"
      "NEXT_PUBLIC_APP_URL=http://localhost:$WEB_PORT"
    )
    if [ -z "${ENCRYPTION_KEY:-}" ] && ! env_has_key "$ROOT/web/.env.local" "ENCRYPTION_KEY" && ! env_has_key "$ROOT/web/.env" "ENCRYPTION_KEY"; then
      web_cmd+=("ENCRYPTION_KEY=$DEFAULT_ENCRYPTION_KEY")
    fi
    if [ -z "${BETTER_AUTH_SECRET:-}" ] && ! env_has_key "$ROOT/web/.env.local" "BETTER_AUTH_SECRET" && ! env_has_key "$ROOT/web/.env" "BETTER_AUTH_SECRET"; then
      web_cmd+=("BETTER_AUTH_SECRET=$DEFAULT_BETTER_AUTH_SECRET")
    fi
    if [ -z "${NEXT_PUBLIC_GATEWAY_URL:-}" ] && ! env_has_key "$ROOT/web/.env.local" "NEXT_PUBLIC_GATEWAY_URL" && ! env_has_key "$ROOT/web/.env" "NEXT_PUBLIC_GATEWAY_URL"; then
      web_cmd+=("NEXT_PUBLIC_GATEWAY_URL=http://localhost:$GATEWAY_PORT")
    fi
    web_cmd+=(bunx next dev --port "$WEB_PORT")
    start_app web web "${web_cmd[@]}"
  fi

  wait_for 60 gateway_ok || { echo "Gateway failed to start. See $LOG_DIR/gateway.log"; exit 1; }
  wait_for 90 web_ok || { echo "Web failed to start. See $LOG_DIR/web.log"; exit 1; }

  case "$SEED_DEMO" in
    skip|0|false)
      echo "Skipping demo seed (SEED_DEMO=$SEED_DEMO)."
      ;;
    force|always|1|true)
      seed_data
      ;;
    auto)
      if demo_seeded; then
        echo "Demo data already seeded (run 'scripts/demo.sh seed' to refresh)."
      else
        seed_data
      fi
      ;;
    *)
      echo "Unknown SEED_DEMO value '$SEED_DEMO' (expected auto, force, or skip)."
      exit 1
      ;;
  esac

  status
}

status() {
  gateway_ok && echo "Gateway  up    http://localhost:$GATEWAY_PORT" || echo "Gateway  DOWN"
  web_ok && echo "Web      up    http://localhost:$WEB_PORT" || echo "Web      DOWN"
  worker_ok && echo "Worker   up" || echo "Worker   DOWN"
  echo "Demo login: $DEMO_EMAIL / $DEMO_PASSWORD"
}

seed() {
  start_data
  DATABASE_URL="$(db_url)"; export DATABASE_URL
  seed_data
}

down() {
  for name in web worker gateway; do
    if [ -f "$LOG_DIR/$name.pid" ]; then
      pid="$(cat "$LOG_DIR/$name.pid")"
      pkill -P "$pid" 2>/dev/null || true
      kill "$pid" 2>/dev/null || true
      rm -f "$LOG_DIR/$name.pid"
    fi
  done
  echo "Stopped apps started by this script. Data containers left running."
}

case "${1:-up}" in
  up) up ;;
  status) status ;;
  seed) seed ;;
  down) down ;;
  *) echo "Usage: scripts/demo.sh [up|status|seed|down]"; exit 1 ;;
esac
