#!/usr/bin/env bash
# Create database ocm_demo (demo data) with Sales, Purchase, Invoicing, Inventory, then seed users.
set -euo pipefail
cd "$(dirname "$0")/../test/odoo"
DC="docker compose -f docker-compose.yml"
$DC up -d
$DC exec -T odoo odoo -d ocm_demo --db_host db --db_user odoo --db_password odoo \
  -i sale_management,purchase,stock,account --stop-after-init --log-level=warn
MSYS_NO_PATHCONV=1 $DC exec -T odoo bash -c "odoo shell -d ocm_demo --db_host db --db_user odoo --db_password odoo --log-level=warn < /mnt/seed/seed.py"
MSYS_NO_PATHCONV=1 $DC exec -T odoo cat /tmp/keys.json > .keys.json
echo "keys written to test/odoo/.keys.json"
