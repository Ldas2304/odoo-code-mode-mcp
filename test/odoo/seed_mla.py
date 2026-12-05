"""Seed database ocm_mla for the v2 write tests (run inside `odoo shell`, see scripts/seed-mla.sh).

Fictional data only: a requester, an approver, an outsider (not an approver), one request type
and a one-level rule. The tests create their own requests. Keys go to /tmp/mla-keys.json.
"""
import json
from datetime import timedelta

from odoo import fields
from odoo.fields import Command

env = env  # noqa: F821  (provided by odoo shell)
company = env.ref('base.main_company')


def user(login, name):
    u = env['res.users'].with_context(no_reset_password=True).search([('login', '=', login)])
    vals = {'name': name, 'login': login, 'tz': 'Asia/Ho_Chi_Minh', 'lang': 'en_US', 'email': f'{login}@example.com',
            'groups_id': [Command.set([env.ref('base.group_user').id])],
            'company_ids': [Command.set(company.ids)], 'company_id': company.id}
    if u:
        u.write(vals)
    else:
        u = env['res.users'].with_context(no_reset_password=True).create(vals)
    return u


users = {
    'requester': user('mla_requester', 'Trần Văn Đề Nghị'),
    'approver': user('mla_approver', 'Nguyễn Thị Duyệt'),
    'outsider': user('mla_outsider', 'Lê Văn Ngoài'),
}
rtype = env['mla.request.type'].search([('name', '=', 'Thanh toán OCM')], limit=1) or env['mla.request.type'].create({
    'name': 'Thanh toán OCM', 'reference_format': 'common',
})
model = env['ir.model']._get('mla.request')
if not env['mla.rule'].search([('name', '=', 'OCM one level')]):
    env['mla.rule'].create({
        'name': 'OCM one level', 'model_id': model.id,
        'line_ids': [Command.create({'name': 'Trưởng phòng', 'sequence': 1, 'mode': 'any',
                                     'user_ids': [Command.set(users['approver'].ids)]})],
    })

expiration = fields.Datetime.now() + timedelta(days=30)
keys = {'url': 'http://127.0.0.1:8169', 'db': env.cr.dbname, 'type_id': rtype.id, 'users': {}}
for role, u in users.items():
    keys['users'][role] = {'login': u.login, 'uid': u.id,
                           'key': env['res.users.apikeys'].with_user(u).sudo()._generate(None, 'ocm write tests', expiration)}
admin = env.ref('base.user_admin')
keys['users']['admin'] = {'login': admin.login, 'uid': admin.id,
                          'key': env['res.users.apikeys'].with_user(admin).sudo()._generate(None, 'ocm write tests', expiration)}
env.cr.commit()
with open('/tmp/mla-keys.json', 'w') as f:
    json.dump(keys, f)
print('SEED MLA OK', {k: v['uid'] for k, v in keys['users'].items()})
