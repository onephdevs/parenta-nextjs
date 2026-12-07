#!/usr/bin/env bash
# Local Postgres for occupant-stay history tests.
# Listens on 127.0.0.1:5433 only. Does not read .env.local and does not
# connect to Supabase or any other remote database.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LOCAL_URL="postgresql://127.0.0.1:5433/parenta_history"
DATA="$ROOT/.local/history-pg"
LOG="$ROOT/.local/history-pg.log"

if [[ "${DATABASE_URL:-}" == *supabase* || "${DATABASE_URL:-}" == *vercel* || "${DIRECT_URL:-}" == *supabase* ]]; then
  echo "Ignoring DATABASE_URL/DIRECT_URL from the environment. This script only uses ${LOCAL_URL}."
fi

PG=""
for candidate in /opt/homebrew/opt/postgresql@16/bin /opt/homebrew/opt/postgresql@15/bin /usr/lib/postgresql/16/bin; do
  if [[ -x "$candidate/initdb" && -x "$candidate/pg_ctl" ]]; then
    PG="$candidate"
    break
  fi
done
if [[ -z "$PG" ]]; then
  echo "PostgreSQL server binaries were not found. Install postgresql@16 (the client in libpq is not enough)."
  exit 1
fi

mkdir -p "$ROOT/.local"

if [[ ! -f "$DATA/PG_VERSION" ]]; then
  echo "Creating a new data directory at .local/history-pg"
  "$PG/initdb" -D "$DATA" --username="$(whoami)" --auth=trust --encoding=UTF8 --locale=C >/dev/null
  cat >> "$DATA/pg_hba.conf" <<'EOF'
host all all 127.0.0.1/32 trust
host all all ::1/128 trust
EOF
fi

if ! grep -q "^listen_addresses" "$DATA/postgresql.conf"; then
  echo "listen_addresses = '127.0.0.1'" >> "$DATA/postgresql.conf"
fi
if ! grep -q "^port" "$DATA/postgresql.conf"; then
  echo "port = 5433" >> "$DATA/postgresql.conf"
fi
if ! grep -q "^unix_socket_directories" "$DATA/postgresql.conf"; then
  echo "unix_socket_directories = '/tmp'" >> "$DATA/postgresql.conf"
fi

if ! "$PG/pg_isready" -h 127.0.0.1 -p 5433 >/dev/null 2>&1; then
  echo "Starting Postgres on 127.0.0.1:5433"
  "$PG/pg_ctl" -D "$DATA" -l "$LOG" start
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    "$PG/pg_isready" -h 127.0.0.1 -p 5433 >/dev/null 2>&1 && break
    sleep 0.3
  done
fi

if ! "$PG/pg_isready" -h 127.0.0.1 -p 5433 >/dev/null 2>&1; then
  echo "Postgres did not start. See $LOG"
  exit 1
fi

"$PG/psql" -h 127.0.0.1 -p 5433 -d postgres -v ON_ERROR_STOP=1 -c \
  "SELECT 1 FROM pg_database WHERE datname = 'parenta_history'" | grep -q 1 \
  || "$PG/createdb" -h 127.0.0.1 -p 5433 parenta_history

run_file() {
  local file="$1"
  echo ">>> $(basename "$file")"
  if [[ "$(basename "$file")" == "add-performance-indexes.sql" ]]; then
    sed 's/CREATE INDEX CONCURRENTLY/CREATE INDEX IF NOT EXISTS/g; s/CREATE UNIQUE INDEX CONCURRENTLY/CREATE UNIQUE INDEX IF NOT EXISTS/g' "$file" \
      | "$PG/psql" "$LOCAL_URL" -v ON_ERROR_STOP=0 >/dev/null
  else
    "$PG/psql" "$LOCAL_URL" -v ON_ERROR_STOP=0 -f "$file" >/dev/null
  fi
}

run_file "$ROOT/src/lib/schema.sql"

MIGRATIONS=(
  add-user-tenant-link.sql
  add-reservations-table.sql
  add-occupants-table.sql
  add-maintenance-requests-table.sql
  add-app-settings.sql
  add-building-deposit-config.sql
  add-room-deposit-config.sql
  add-advance-utility-deposit-to-assignments.sql
  add-advance-utility-to-reservations.sql
  add-downpayment-payment-type.sql
  add-advance-payment-type.sql
  add-receipt-fields-to-payments.sql
  add-room-id-to-expenses.sql
  add-room-support-to-utility-bills.sql
  enhance-utility-bills-allocation.sql
  add-tenant-agreement-field.sql
  add-tenant-profile-picture.sql
  add-late-fees-system.sql
  add-lease-management.sql
  fix-lease-functions.sql
  add-notifications-system.sql
  add-auto-invoicing-tables.sql
  add-dashboard-reports.sql
  add-performance-indexes.sql
  make-maintenance-tenant-nullable.sql
  tenancy-and-asset-location-history.sql
  activity-log-and-notification-prefs.sql
  add-background-jobs.sql
  add-address-locations.sql
  add-pipeline-tasks.sql
  add-pipeline-lost-reason.sql
  add-pipeline-onboarding-flow.sql
  add-pipeline-onboarding-stages-fix.sql
  add-pipeline-lease-dates.sql
  add-pipeline-move-in-payment.sql
  add-pipeline-payment-stage.sql
  add-pipeline-maintenance-and-invoice-sync.sql
  add-pipeline-card-assignee.sql
  remove-pipeline-nurture-board.sql
  add-pipeline-payments-refund-stage.sql
  remove-pipeline-reconciled-and-closed.sql
  add-pipeline-utility-bill-sync.sql
  add-maintenance-request-attachments.sql
  add-phase1-foundational-schema.sql
  add-phase2-payments-schema.sql
  add-phase3-expenses-disbursement.sql
  add-phase4-reporting-schema.sql
  add-phase6-moveout-inspection-history.sql
  seed-default-utility-vendors.sql
  add-caretaker-role.sql
  seed-alfonso-ops-defaults.sql
  add-maya-payment-method.sql
  add-entity-notes.sql
  add-entity-notes-author-name.sql
  add-maintenance-request-updates.sql
  add-maintenance-update-reactions.sql
  add-maintenance-assignee-user-id.sql
  add-building-coordinates.sql
  add-building-nearby-snapshots.sql
  add-building-show-on-landing-nearby.sql
  building-landing-opt-in-default.sql
  add-building-google-maps-url.sql
  clear-building-postal-code.sql
  add-payment-or-fields.sql
  add-payment-updates.sql
  add-lease-package-templates.sql
  optional-lease-package-penalties.sql
  add-lease-template-cms.sql
  one-active-assignment-per-room.sql
  add-pipeline-payments-rejected-stage.sql
  add-apartment-period-notes.sql
  add-user-username-optional-email.sql
)

for m in "${MIGRATIONS[@]}"; do
  run_file "$ROOT/migrations/$m"
done

node "$ROOT/scripts/local-history-seed.mjs"

echo ""
echo "Local history database is ready."
echo "  ${LOCAL_URL}"
echo "  sign-in (this database only): local-history@parenta.test / local-history-only"
echo "  tests: npm run test:stay-history"
echo "Production is not used."
