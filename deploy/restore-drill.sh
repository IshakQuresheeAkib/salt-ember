#!/bin/sh
set -eu

# Automated PostgreSQL backup restore drill.
# Usage inside pg-backup container:
#   /usr/local/bin/restore-drill.sh                         # uses newest local .dump in /backups
#   /usr/local/bin/restore-drill.sh /backups/file.dump      # uses explicit dump path
#   /usr/local/bin/restore-drill.sh --from-r2               # pulls newest dump from R2/S3 first

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-salt-ember}"
TARGET_ARG="${1:-}"
TMP_DOWNLOAD=""

cleanup() {
  if [ -n "${DRILL_DB:-}" ]; then
    psql -v ON_ERROR_STOP=1 -d postgres \
      -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DRILL_DB}' AND pid <> pg_backend_pid();" \
      >/dev/null 2>&1 || true
    dropdb --if-exists "${DRILL_DB}" >/dev/null 2>&1 || true
  fi
  if [ -n "${TMP_DOWNLOAD}" ] && [ -f "${TMP_DOWNLOAD}" ]; then
    rm -f "${TMP_DOWNLOAD}"
  fi
}
trap cleanup EXIT

if [ "${TARGET_ARG}" = "--from-r2" ]; then
  if [ -z "${R2_BUCKET:-}" ] || [ -z "${R2_ENDPOINT:-}" ] || [ -z "${R2_ACCESS_KEY_ID:-}" ] || [ -z "${R2_SECRET_ACCESS_KEY:-}" ]; then
    echo "[restore-drill] ERROR: R2_* env vars are required for --from-r2" >&2
    exit 1
  fi

  remote_prefix="${R2_PREFIX:-pg-backups}"
  export RCLONE_CONFIG_OFFSITE_TYPE="s3"
  export RCLONE_CONFIG_OFFSITE_PROVIDER="${R2_PROVIDER:-Cloudflare}"
  export RCLONE_CONFIG_OFFSITE_ENDPOINT="${R2_ENDPOINT}"
  export RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="${R2_ACCESS_KEY_ID}"
  export RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="${R2_SECRET_ACCESS_KEY}"
  export RCLONE_CONFIG_OFFSITE_REGION="${R2_REGION:-auto}"
  export RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET="true"

  latest_remote="$(rclone lsf "offsite:${R2_BUCKET}/${remote_prefix}" --files-only | grep '\.dump$' | sort | tail -n 1 || true)"
  if [ -z "${latest_remote}" ]; then
    echo "[restore-drill] ERROR: No .dump files found in offsite:${R2_BUCKET}/${remote_prefix}" >&2
    exit 1
  fi

  TMP_DOWNLOAD="/tmp/restore-drill-${latest_remote}"
  echo "[restore-drill] Downloading offsite:${R2_BUCKET}/${remote_prefix}/${latest_remote}"
  rclone copyto "offsite:${R2_BUCKET}/${remote_prefix}/${latest_remote}" "${TMP_DOWNLOAD}"
  DUMP_FILE="${TMP_DOWNLOAD}"
elif [ -n "${TARGET_ARG}" ]; then
  DUMP_FILE="${TARGET_ARG}"
else
  DUMP_FILE="$(ls -1t "${BACKUP_DIR}/${BACKUP_PREFIX}"-*.dump 2>/dev/null | head -n 1 || true)"
fi

if [ -z "${DUMP_FILE:-}" ] || [ ! -f "${DUMP_FILE}" ]; then
  echo "[restore-drill] ERROR: No backup dump found to test" >&2
  exit 1
fi

echo "[restore-drill] Verifying archive listing for ${DUMP_FILE}"
pg_restore --list "${DUMP_FILE}" >/dev/null

DRILL_DB="salt_ember_drill_$(date -u +%Y%m%d%H%M%S)"
echo "[restore-drill] Creating scratch database ${DRILL_DB}"
createdb "${DRILL_DB}"

echo "[restore-drill] Restoring dump into ${DRILL_DB}"
pg_restore --no-owner --no-acl --exit-on-error -d "${DRILL_DB}" "${DUMP_FILE}"

COUNTS_SQL="
SELECT 'menu_categories', count(*) FROM menu_categories
UNION ALL SELECT 'menu_items', count(*) FROM menu_items
UNION ALL SELECT 'menu_item_variants', count(*) FROM menu_item_variants
UNION ALL SELECT 'restaurant_settings', count(*) FROM restaurant_settings
UNION ALL SELECT 'admins', count(*) FROM admins
UNION ALL SELECT 'customers', count(*) FROM customers
UNION ALL SELECT 'orders', count(*) FROM orders
UNION ALL SELECT 'order_items', count(*) FROM order_items
UNION ALL SELECT 'order_status_events', count(*) FROM order_status_events;
"

echo "[restore-drill] Restored table row counts:"
DRILL_COUNTS="$(psql -At -F '=' -v ON_ERROR_STOP=1 -d "${DRILL_DB}" -c "${COUNTS_SQL}")"
echo "${DRILL_COUNTS}"

if [ -n "${PGDATABASE:-}" ]; then
  LIVE_COUNTS="$(psql -At -F '=' -v ON_ERROR_STOP=1 -d "${PGDATABASE}" -c "${COUNTS_SQL}")"
  if [ "${DRILL_COUNTS}" = "${LIVE_COUNTS}" ]; then
    echo "[restore-drill] PASS: Restored row counts match live database (${PGDATABASE}) exactly."
  else
    echo "[restore-drill] NOTE: Live database counts differ (expected if new writes occurred after dump):"
    echo "${LIVE_COUNTS}"
  fi
fi

echo "[restore-drill] PASS: Scratch restore succeeded and will now be cleaned up."
