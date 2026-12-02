#!/usr/bin/env bash
set -euo pipefail
umask 077
trap 'exit 0' INT TERM

fail() { printf 'rizzforge: %s\n' "$1" >&2; exit 1; }
operation=${1:-}
data=${RIZZFORGE_DATA:?}
export PGDATA="$data/postgres"
export PGHOST=/run/rizzforge-pg PGPORT=5432
export DATABASE_URL='postgresql://rizzforge@localhost/rizzforge?host=%2Frun%2Frizzforge-pg'
export MIGRATION_DATABASE_URL='postgresql://rizzforge_admin@localhost/rizzforge?host=%2Frun%2Frizzforge-pg'

[[ $(id -u) != 0 ]] || fail 'the runtime must not run as root'
[[ -d "$data" && -O "$data" && -w "$data" ]] || fail 'mount a data volume owned by uid 999 (see infra/README.md)'
exec 9>>"$data/.rizzforge.lock"
flock -n 9 || fail 'the data volume is already in use'
[[ ! -e "$data/.restore-in-progress" ]] || fail 'restore did not complete; discard this volume and retry'

check_cluster() {
    [[ -f "$PGDATA/PG_VERSION" && $(<"$PGDATA/PG_VERSION") == "$PG_MAJOR" ]] \
        || fail 'missing or incompatible PostgreSQL cluster'
}

check_stopped() {
    check_cluster
    if ! LC_ALL=C pg_controldata "$PGDATA" | grep -Eq '^Database cluster state:[[:space:]]+shut down$'; then
        fail 'PostgreSQL must complete a clean shutdown before backup or after restore'
    fi
}

case "$operation" in
    backup)
        check_stopped
        exec tar -C "$data" --exclude='./.rizzforge.lock' -cf - .
        ;;
    restore)
        [[ -z $(find "$data" -mindepth 1 -maxdepth 1 ! -name .rizzforge.lock -print -quit) ]] \
            || fail 'restore requires an empty data volume'
        touch "$data/.restore-in-progress"
        tar -C "$data" --no-same-owner --same-permissions -xf -
        check_stopped
        sync -f "$data"
        rm "$data/.restore-in-progress"
        sync -f "$data"
        exit 0
        ;;
esac

if [[ ! -e "$PGDATA" ]]; then
    # Publish a complete cluster atomically. An interrupted init only leaves staging data.
    stage="$data/.postgres-init"
    rm -rf -- "$stage"
    initdb -D "$stage" --username=postgres --auth-local=peer --auth-host=scram-sha-256 \
        --encoding=UTF8 --locale=C.UTF-8 --data-checksums
    postgres --single -D "$stage" -v ON_ERROR_STOP=1 postgres <<'SQL'
CREATE ROLE rizzforge_admin LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE rizzforge LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE rizzforge OWNER rizzforge_admin;
REVOKE CONNECT, TEMP ON DATABASE rizzforge FROM PUBLIC;
GRANT CONNECT ON DATABASE rizzforge TO rizzforge;
SQL
    # Single-user mode can report a SQL error without returning a failed status.
    result=$(postgres --single -D "$stage" rizzforge <<'SQL'
SELECT 93713 AS initialized WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rizzforge_admin' AND NOT rolsuper AND NOT rolbypassrls) AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rizzforge' AND NOT rolsuper AND NOT rolbypassrls) AND has_database_privilege('rizzforge', 'rizzforge', 'CONNECT') AND NOT has_database_privilege('rizzforge', 'rizzforge', 'TEMP');
SQL
)
    [[ "$result" == *'initialized = "93713"'* ]] || fail 'database role initialization failed'
    mv -T "$stage" "$PGDATA"
    sync -f "$data"
fi

check_cluster
# The data lock excludes another container. A previous PID namespace may have
# left a PID file; WAL replay (not this file) determines database recovery.
rm -f -- "$PGDATA/postmaster.pid"
exec node /opt/rizzforge/supervise.mjs "$@"
