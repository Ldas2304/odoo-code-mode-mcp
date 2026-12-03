"""Seed the throwaway database for integration tests (run inside `odoo shell`).

Fictional data only. Creates one user per acceptance role and an API key for each,
written to /tmp/keys.json (copied out by scripts/seed.sh).
"""
import json
from datetime import timedelta

from odoo import fields

env = env  # noqa: F821  (provided by odoo shell)
ref = env.ref

company_a = ref('base.main_company')
company_b = env['res.company'].search([('name', '=', 'Chi nhánh Đà Nẵng')], limit=1) or env['res.company'].create({
    'name': 'Chi nhánh Đà Nẵng', 'currency_id': company_a.currency_id.id,
})

def user(login, name, groups, companies=None):
    u = env['res.users'].with_context(no_reset_password=True).search([('login', '=', login)])
    vals = {
        'name': name, 'login': login, 'tz': 'Asia/Ho_Chi_Minh',
        'groups_id': [(6, 0, [ref('base.group_user').id] + [ref(g).id for g in groups])],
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

keys = {'url': 'http://127.0.0.1:8169', 'db': env.cr.dbname, 'users': {}}
# sudo() skips the per-group maximum duration (res_users.py _check_expiration_date): 30-day test keys
expiration = fields.Datetime.now() + timedelta(days=30)
for login, u in users.items():
    keys['users'][login] = {'login': login, 'uid': u.id, 'key': env['res.users.apikeys'].with_user(u).sudo()._generate(None, 'integration tests', expiration)}
admin = ref('base.user_admin')
keys['users']['admin'] = {'login': admin.login, 'uid': admin.id, 'key': env['res.users.apikeys'].with_user(admin).sudo()._generate(None, 'integration tests', expiration)}
env.cr.commit()
with open('/tmp/keys.json', 'w') as f:
    json.dump(keys, f)
print('SEED OK', {k: v['uid'] for k, v in keys['users'].items()})
