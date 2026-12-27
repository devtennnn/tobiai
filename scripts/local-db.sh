#!/usr/bin/env bash
# Creates a fresh LOCAL database and applies all migrations. Refuses non-local hosts.
# Usage: scripts/local-db.sh [dbname]   (env: PGHOST PGPORT PGUSER PGPASSWORD)
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${1:-tob_local}"
export PGHOST="${PGHOST:-127.0.0.1}" PGPORT="${PGPORT:-54329}" PGUSER="${PGUSER:-tob}" PGPASSWORD="${PGPASSWORD:-tob_local_only}"
case "$PGHOST" in 127.0.0.1|localhost|::1) ;; *) echo "Refusing: $PGHOST is not local"; exit 1;; esac
case "$DB" in tob_*) ;; *) echo "Refusing: database must be named tob_*"; exit 1;; esac
if ! pg_isready -q 2>/dev/null; then
  BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1 || true)"
  if [ -z "$BIN" ]; then BIN="$(dirname "$(command -v initdb)")"; fi
  DATA="${TOB_PGDATA:-/tmp/tob-pgdata}"
  AS=(); if [ "$(id -u)" = 0 ]; then mkdir -p "$DATA"; chown postgres "$DATA"; AS=(runuser -u postgres --); fi
  if [ ! -f "$DATA/PG_VERSION" ]; then
    PW="$(mktemp)"; echo "$PGPASSWORD" > "$PW"; chmod 644 "$PW"
    "${AS[@]}" "$BIN/initdb" -D "$DATA" -U "$PGUSER" --pwfile="$PW" --auth=scram-sha-256 -E UTF8 --locale=C.UTF-8 >/dev/null; rm "$PW"
  fi
  "${AS[@]}" "$BIN/pg_ctl" -D "$DATA" -o "-p $PGPORT -k /tmp -c listen_addresses=127.0.0.1 -c fsync=off" -l "$DATA/server.log" -w start >/dev/null
fi
psql -qX -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB" 2>/dev/null
{ cat tests/support/auth-shim.sql supabase/migrations/*.sql; } | psql -qX -v ON_ERROR_STOP=1 -1 -d "$DB" >/dev/null
echo "ready: postgres://$PGUSER:***@$PGHOST:$PGPORT/$DB"
