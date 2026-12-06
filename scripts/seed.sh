#!/usr/bin/env bash
# Create database ocm_demo (demo data) with Sales, Purchase, Invoicing, Inventory and Employees,
# then seed users. Usage: scripts/seed.sh [18|20]   (default 18)
set -euo pipefail
VERSION="${1:-18}"
case "$VERSION" in
  18) DIR=odoo; DEMO=() ;;
  20) DIR=odoo20; DEMO=(--with-demo) ;;  # since Odoo 19, new databases get no demo data by default
  *) echo "usage: $0 [18|20]" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/../test/$DIR"
DC="docker compose -f docker-compose.yml"
$DC up -d
# A fresh volume first runs initdb on a socket-only server: wait until Postgres answers over TCP.
for _ in $(seq 1 90); do
  $DC exec -T db pg_isready -h 127.0.0.1 -U odoo -q && break
  sleep 1
done
$DC exec -T db pg_isready -h 127.0.0.1 -U odoo -q || { echo "Postgres did not start" >&2; exit 1; }
MODULES=(sale_management purchase stock account hr crm project)
# Only install what is missing: re-installing loads the demo data again and can fail on
# records the tests changed. A missing database counts as nothing installed.
INSTALLED=$($DC exec -T db psql -U odoo -d ocm_demo -tAc \
  "SELECT name FROM ir_module_module WHERE state = 'installed'" 2>/dev/null || true)
MISSING=()
for m in "${MODULES[@]}"; do grep -qx "$m" <<<"$INSTALLED" || MISSING+=("$m"); done
if [ ${#MISSING[@]} -gt 0 ]; then
  $DC exec -T odoo odoo -d ocm_demo --db_host db --db_user odoo --db_password odoo "${DEMO[@]}" \
    -i "$(IFS=,; echo "${MISSING[*]}")" --stop-after-init --log-level=warn
fi
MSYS_NO_PATHCONV=1 $DC exec -T odoo bash -c "odoo shell -d ocm_demo --db_host db --db_user odoo --db_password odoo --log-level=warn < /mnt/seed/seed.py"
MSYS_NO_PATHCONV=1 $DC exec -T odoo cat /tmp/keys.json > .keys.json
echo "keys written to test/$DIR/.keys.json"
