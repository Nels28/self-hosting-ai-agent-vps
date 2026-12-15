#!/usr/bin/env bash
# Consistent SQLite snapshot of the running app -> gzip -> rotate.
# Run it by hand first, then from cron (see README).
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"

umask 077 # backups contain your data. Owner-only.
mkdir -p "$BACKUP_DIR"

out="$BACKUP_DIR/agent-$(date +%Y%m%d-%H%M%S).db.gz"
trap 'rm -f "$out.partial"' EXIT

# snapshot.mjs runs inside the app container: VACUUM INTO + integrity_check.
docker compose exec -T app node snapshot.mjs | gzip -9 > "$out.partial"
gzip -t "$out.partial"
mv "$out.partial" "$out"
echo "backup written: $out ($(du -h "$out" | cut -f1))"

find "$BACKUP_DIR" -name 'agent-*.db.gz' -mtime +"$KEEP_DAYS" -delete

# Off-box copy: a backup on the same disk is not a backup. Example with rclone
# (configure a remote first; I have not tested this line in this repo):
# rclone copy "$out" myremote:agent-backups/
