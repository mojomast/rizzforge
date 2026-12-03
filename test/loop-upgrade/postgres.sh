#!/usr/bin/env bash
# Pass psql connection options for a disposable local PostgreSQL database.
set -euo pipefail
cd "$(dirname "$0")/../.."

exercise() {
  local source=$1 old_model=$2 old_billing=$3 legacy_ddl
  shift 3
  legacy_ddl=$(git show "$source:apps/api/pi/go-allowance.sql")
  printf 'Testing one-shot allowance schema at %s\n' "$source"
  printf '%s\n' "$legacy_ddl" | psql -X -v ON_ERROR_STOP=1 \
    -v "old_model=$old_model" -v "old_billing=$old_billing" \
    -f test/loop-upgrade/setup.sql -f - -f test/loop-upgrade/postgres.sql "$@"
}

# First one-shot schema, then the last one-shot schema before b8bb841.
exercise 8927a48d81c311ec58281e65decd12331045bb59 kimi-k3 false "$@"
exercise 59112edd0586466483b8c34e23bcfb19bc558bb5 deepseek-v4.1-flash true "$@"
