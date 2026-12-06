#!/usr/bin/env bash
# v2 write tests (AC-21..AC-23, AC-29): database ocm_mla on the Odoo 18 test server, with the
# multi_level_approval module (a separate repository; nothing in it is changed), an approval
# rule and users with API keys. Usage: scripts/seed-mla.sh <path to multi_level_approval>
set -euo pipefail
SRC="${1:?usage: $0 <path to the multi_level_approval module folder>}"
[ -f "$SRC/__manifest__.py" ] || { echo "$SRC is not an Odoo module folder" >&2; exit 2; }
SRC="$(cd "$SRC" && pwd)"
cd "$(dirname "$0")/../test/odoo"
mkdir -p addons
rm -rf addons/multi_level_approval
cp -r "$SRC" addons/multi_level_approval
DC="docker compose -f docker-compose.yml"
$DC up -d --force-recreate odoo   # picks up the addons volume
for _ in $(seq 1 60); do $DC exec -T db pg_isready -h 127.0.0.1 -U odoo -q && break; sleep 1; done
EXISTS=$($DC exec -T db psql -U odoo -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'ocm_mla'" || true)
if [ "$EXISTS" != "1" ]; then
  $DC exec -T odoo odoo -d ocm_mla --db_host db --db_user odoo --db_password odoo --without-demo=all \
    -i multi_level_approval --stop-after-init --log-level=warn
else
  $DC exec -T odoo odoo -d ocm_mla --db_host db --db_user odoo --db_password odoo \
    -u multi_level_approval --stop-after-init --log-level=warn
fi
MSYS_NO_PATHCONV=1 $DC exec -T odoo bash -c "odoo shell -d ocm_mla --db_host db --db_user odoo --db_password odoo --log-level=warn < /mnt/seed/seed_mla.py"
MSYS_NO_PATHCONV=1 $DC exec -T odoo cat /tmp/mla-keys.json > .mla-keys.json
$DC restart odoo >/dev/null   # the running server loads the newly installed module
echo "keys written to test/odoo/.mla-keys.json"
