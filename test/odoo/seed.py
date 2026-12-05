"""Seed the throwaway database for integration tests (run inside `odoo shell`).

Fictional data only. Creates one user per acceptance role and an API key for each,
written to /tmp/keys.json (copied out by scripts/seed.sh).
"""
import json
from datetime import timedelta

import odoo
from odoo import fields

env = env  # noqa: F821  (provided by odoo shell)
ref = env.ref
# Odoo 19 renamed res.users.groups_id to group_ids; the same seed serves Odoo 18 and 20.
GROUPS = 'group_ids' if 'group_ids' in env['res.users']._fields else 'groups_id'
PORT = {18: 8169, 20: 8170}[odoo.release.version_info[0]]  # noqa: F821

company_a = ref('base.main_company')
company_b = env['res.company'].search([('name', '=', 'Chi nhánh Đà Nẵng')], limit=1) or env['res.company'].create({
    'name': 'Chi nhánh Đà Nẵng', 'currency_id': company_a.currency_id.id,
})

def user(login, name, groups, companies=None):
    u = env['res.users'].with_context(no_reset_password=True).search([('login', '=', login)])
    vals = {
        'name': name, 'login': login, 'tz': 'Asia/Ho_Chi_Minh', 'email': f'{login}@example.com',  # chatter notes need a sender address
        GROUPS: [(6, 0, [ref('base.group_user').id] + [ref(g).id for g in groups])],
        'company_ids': [(6, 0, (companies or company_a).ids)], 'company_id': (companies or company_a)[0].id,
    }
    if u:
        u.write(vals)
    else:
        u = env['res.users'].with_context(no_reset_password=True).create(vals)
    return u

users = {
    'sales_own': user('sales_own', 'Nguyễn Văn Bán', ['sales_team.group_sale_salesman']),
    'accountant': user('accountant', 'Trần Thị Kế', ['account.group_account_invoice', 'sales_team.group_sale_salesman_all_leads', 'purchase.group_purchase_user', 'stock.group_stock_user']),
    'stock_only': user('stock_only', 'Lê Văn Kho', ['stock.group_stock_user']),
    'two_companies': user('two_companies', 'Phạm Hai Nơi', ['sales_team.group_sale_salesman_all_leads'], company_a | company_b),
}

# Sales orders owned by sales_own (AC-03): two confirmed this month (only on the first run).
first_run = not env['sale.order'].search_count([('user_id', '=', users['sales_own'].id)])
partner = ref('base.res_partner_2')
product = ref('product.product_product_6')
for i in range(2 if first_run else 0):
    so = env['sale.order'].create({
        'partner_id': partner.id, 'user_id': users['sales_own'].id,
        'order_line': [(0, 0, {'product_id': product.id, 'product_uom_qty': 2 + i, 'price_unit': 1000})],
    })
    so.action_confirm()

# One order in company B (AC-09).
first_run and env['sale.order'].with_company(company_b).create({
    'partner_id': partner.id, 'company_id': company_b.id, 'user_id': users['two_companies'].id,
    'order_line': [(0, 0, {'product_id': product.id, 'product_uom_qty': 1, 'price_unit': 5000})],
})

keys = {'url': f'http://127.0.0.1:{PORT}', 'db': env.cr.dbname, 'users': {}}
# sudo() skips the per-group maximum duration (res_users.py _check_expiration_date): 30-day test keys
expiration = fields.Datetime.now() + timedelta(days=30)


def new_key(u, readonly=True):
    keys_model = env['res.users.apikeys'].with_user(u).sudo()
    if odoo.release.version_info[0] >= 20:
        # Odoo 20: /json/2 needs scope 'rpc'; read-only keys ("ro_...") get a read-only cursor
        return keys_model._generate('rpc', 'integration tests', expiration, readonly)
    return keys_model._generate(None, 'integration tests', expiration)


users['admin'] = ref('base.user_admin')
for login, u in users.items():
    keys['users'][login] = {'login': u.login, 'uid': u.id, 'key': new_key(u)}
if odoo.release.version_info[0] >= 20:
    # a read/write key, to check that the server refuses it
    keys['users']['accountant_rw'] = dict(keys['users']['accountant'], key=new_key(users['accountant'], readonly=False))
env.cr.commit()
with open('/tmp/keys.json', 'w') as f:
    json.dump(keys, f)
print('SEED OK', {k: v['uid'] for k, v in keys['users'].items()})
