#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-salt-ember}"
LOCAL_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
REMOTE_RETENTION_DAYS="${BACKUP_REMOTE_RETENTION_DAYS:-30}"
INTERVAL_SEC="${BACKUP_INTERVAL_SEC:-86400}"

notify_telegram_failure() {
  msg="$1"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
    curl -fsS --max-time 10 \
      -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
      --data-urlencode "text=Salt & Ember BACKUP ALERT: ${msg}" >/dev/null 2>&1 || true
  fi
}

upload_offsite() {
  file_path="$1"
  file_name="$(basename "$file_path")"

  if [ -z "${R2_BUCKET:-}" ] || [ -z "${R2_ENDPOINT:-}" ] || [ -z "${R2_ACCESS_KEY_ID:-}" ] || [ -z "${R2_SECRET_ACCESS_KEY:-}" ]; then
    echo "[pg-backup] Off-site R2/S3 env vars not configured; kept local backup at ${file_path}"
    return 0
  fi

  remote_prefix="${R2_PREFIX:-pg-backups}"
  remote_target="offsite:${R2_BUCKET}/${remote_prefix}/${file_name}"

  export RCLONE_CONFIG_OFFSITE_TYPE="s3"
  export RCLONE_CONFIG_OFFSITE_PROVIDER="${R2_PROVIDER:-Cloudflare}"
  export RCLONE_CONFIG_OFFSITE_ENDPOINT="${R2_ENDPOINT}"
  export RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="${R2_ACCESS_KEY_ID}"
  export RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="${R2_SECRET_ACCESS_KEY}"
  export RCLONE_CONFIG_OFFSITE_REGION="${R2_REGION:-auto}"
  export RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET="true"

  echo "[pg-backup] Uploading ${file_name} to ${remote_target}"
  rclone copyto "${file_path}" "${remote_target}" --retries 3 --low-level-retries 5

  echo "[pg-backup] Pruning off-site backups older than ${REMOTE_RETENTION_DAYS}d"
  rclone delete "offsite:${R2_BUCKET}/${remote_prefix}" --min-age "${REMOTE_RETENTION_DAYS}d" || true
}

run_once() {
  mkdir -p "${BACKUP_DIR}"
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  final_file="${BACKUP_DIR}/${BACKUP_PREFIX}-${ts}.dump"
  tmp_file="${final_file}.tmp"

  rm -f "${tmp_file}"
  echo "[pg-backup] Starting pg_dump at ${ts}"

  if ! pg_dump -Fc --no-owner --no-acl -f "${tmp_file}"; then
    rm -f "${tmp_file}"
    echo "[pg-backup] ERROR: pg_dump failed" >&2
    notify_telegram_failure "pg_dump failed at ${ts}"
    return 1
  fi

  if ! pg_restore --list "${tmp_file}" >/dev/null 2>&1; then
    rm -f "${tmp_file}"
    echo "[pg-backup] ERROR: pg_restore archive verification failed" >&2
    notify_telegram_failure "Backup verification failed at ${ts}"
    return 1
  fi

  mv "${tmp_file}" "${final_file}"
  size_bytes="$(wc -c < "${final_file}" | tr -d ' ')"
  echo "[pg-backup] Created verified dump ${final_file} (${size_bytes} bytes)"

  if ! upload_offsite "${final_file}"; then
    echo "[pg-backup] ERROR: off-site upload failed for ${final_file}" >&2
    notify_telegram_failure "Off-site upload failed for ${final_file}"
    return 1
  fi

  find "${BACKUP_DIR}" -name "${BACKUP_PREFIX}-*.dump" -mtime "+${LOCAL_RETENTION_DAYS}" -delete
  echo "[pg-backup] Completed backup cycle ${ts}"
}

if [ "${1:-}" = "--once" ]; then
  run_once
  exit $?
fi

while true; do
  run_once || true
  sleep "${INTERVAL_SEC}"
done
