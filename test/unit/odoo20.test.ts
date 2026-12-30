/** Odoo 20 support (BR-04, BR-14): JSON-2, read-only keys, read_group and name_search mapped to Odoo 20. */
import { describe, expect, it } from 'vitest';
import { CodeModeCore } from '../../src/core.js';
import { OdooClient } from '../../src/odoo-client.js';
import { FakeOdoo, fake20, makeCore, RO_KEY_20, testConfig } from './fake-odoo.js';

function coreOn(fake: FakeOdoo, overrides = {}) {
  const config = testConfig({ apiKey: fake.apiKey, ...overrides });
  return new CodeModeCore(config, new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch));
}

describe('Odoo 20 connection', () => {
  it('talks JSON-2 only (no deprecated /jsonrpc) and reads the user', async () => {
    const { core, fake } = await makeCore(fake20());
    expect(fake.calls.every((c) => c.service === 'json2')).toBe(true);
    expect(core.userInfo).toMatchObject({ id: 7, tz: 'Asia/Ho_Chi_Minh', companies: [{ id: 1 }, { id: 2 }] });
    const s = await core.search('return spec.odoo.version');
    expect(s.result).toBe('20.0');
  });

  it('BR-14: accepts a key that can write; refuses it when a read-only key is required', async () => {
    const fake = fake20();
    fake.apiKey = `${'ab'.repeat(20)}_oak`;
    await expect(coreOn(fake).init()).resolves.toBeUndefined();
    await expect(coreOn(fake, { requireReadOnlyKey: true }).init()).rejects.toThrow(/can also write.*Read-only API Key/);
    fake.apiKey = `ro_${'ab'.repeat(20)}_oak`;
    await expect(coreOn(fake, { requireReadOnlyKey: true }).init()).resolves.toBeUndefined();
  });

  it('accepts keys made before the ro_/_oak format (Odoo decides)', async () => {
    const fake = fake20();
    fake.apiKey = 'ab'.repeat(20);
    await expect(coreOn(fake).init()).resolves.toBeUndefined();
    await expect(coreOn(fake, { requireReadOnlyKey: true }).init()).rejects.toThrow(/cannot be verified as read-only/);
  });

  it('a key of another user than ODOO_LOGIN is refused', async () => {
    await expect(coreOn(fake20(), { login: 'someone.else' }).init()).rejects.toThrow(/belongs to another user/);
  });

  it('a wrong key gives a clear message without the key', async () => {
    const fake = fake20();
    const core = coreOn(fake, { apiKey: `ro_${'cd'.repeat(20)}_oak` });
    const err = (await core.init().catch((e: Error) => e)) as Error;
    expect(err.name).toBe('AuthenticationError');
    expect(err.message).toContain('refused the API key');
    expect(err.message).not.toContain('cd'.repeat(20));
  });
});

describe('Odoo 20 read_group keeps the Odoo 18 shape', () => {
  it('maps fields/groupby to formatted_read_group and rebuilds the 18 keys', async () => {
    const { core, fake } = await makeCore(fake20());
    const out = await core.execute(`return await odoo.readGroup('sale.order', [['id', '>', 0]], ['amount_total:sum'], ['state'], { orderby: 'amount_total desc' })`);
    expect(out.ok).toBe(true);
    const call = fake.modelCalls().find((c) => c.modelMethod === 'formatted_read_group')!;
    expect(call.kwargs).toMatchObject({ groupby: ['state'], aggregates: ['__count', 'amount_total:sum'], order: 'amount_total:sum desc' });
    expect(call.kwargs).not.toHaveProperty('fields');
    expect(out.result).toEqual([
      { state: 'sale', amount_total: 100, state_count: 1, __domain: [['id', '>', 0], ['state', '=', 'sale']] },
      { state: 'draft', amount_total: 250, state_count: 1, __domain: [['id', '>', 0], ['state', '=', 'draft']] },
    ]);
    expect(out.queries?.[0]).toMatchObject({ method: 'read_group' }); // the log shows what the script asked
  });

  it('lazy: false gives __count; a bare field uses its default aggregator; an alias keeps its name', async () => {
    const { core, fake } = await makeCore(fake20());
    const out = await core.execute(`return await odoo.readGroup('sale.order', [], ['amount_total', 'big:max(amount_total)'], ['state'], { lazy: false })`);
    expect(out.ok).toBe(true);
    const call = fake.modelCalls().find((c) => c.modelMethod === 'formatted_read_group')!;
    expect(call.kwargs).toMatchObject({ aggregates: ['__count', 'amount_total:sum', 'amount_total:max'] });
    expect((out.result as Record<string, unknown>[])[0]).toMatchObject({ state: 'sale', amount_total: 100, __count: 1 });
    expect((out.result as Record<string, unknown>[])[0]).toHaveProperty('big');
  });

  it('a date groupby gives the label, like Odoo 18', async () => {
    const fake = fake20();
    fake.fields['sale.order'].date_order = { type: 'datetime', string: 'Order Date', store: true };
    for (const r of fake.tables['sale.order']) r.date_order = '2026-12';
    const { core } = await makeCore(fake);
    const out = await core.execute(`return await odoo.readGroup('sale.order', [], ['amount_total:sum'], ['date_order'])`);
    expect(out.ok).toBe(true);
    expect((out.result as Record<string, unknown>[])[0]).toMatchObject({ date_order: 'label 2026-12', date_order_count: 2, amount_total: 350 });
  });

  it('hidden fields stay refused on Odoo 20 (alias and bare)', async () => {
    const { core, fake } = await makeCore(fake20());
    for (const code of [
      `return await odoo.readGroup('res.partner', [], ['x:count(bank_ids)'], ['name'])`,
      `return await odoo.readGroup('res.partner', [], ['bank_ids'], ['name'])`,
    ]) {
      const out = await core.execute(code);
      expect(out.error?.name).toBe('HiddenError');
    }
    expect(fake.modelCalls()).toHaveLength(0);
  });
});

describe('Odoo 20 other methods', () => {
  it('name_search passes the domain under its Odoo 20 name', async () => {
    const { core, fake } = await makeCore(fake20());
    const out = await core.execute(`return await odoo.nameSearch('res.partner', 'Partner', { args: [['customer_rank', '>', 0]], limit: 2 })`);
    expect(out.ok).toBe(true);
    expect(fake.modelCalls()[0].kwargs).toMatchObject({ domain: [['customer_rank', '>', 0]], name: 'Partner' });
    expect(fake.modelCalls()[0].kwargs).not.toHaveProperty('args');
  });

  it.each([['18', () => new FakeOdoo()], ['20', fake20]])('odoo.read works on Odoo %s', async (_v, make) => {
    const { core } = await makeCore(make());
    const out = await core.execute(`return await odoo.read('res.partner', [2, 3], ['name'])`);
    expect(out.ok).toBe(true);
    expect(out.result).toEqual([{ id: 2, name: 'Partner 2' }, { id: 3, name: 'Partner 3' }]);
  });

  it('errors keep their Odoo name and never contain the key', async () => {
    const { core } = await makeCore(fake20());
    const out = await core.execute(`return await odoo.searchRead('sale.order', [['name', '=', 'boom']], { fields: ['name'] })`);
    expect(out.error).toEqual({ name: 'UserError', message: 'Boom from Odoo' });
    expect(JSON.stringify(out)).not.toContain(RO_KEY_20);
  });

  it('write methods are still refused before reaching Odoo', async () => {
    const { core, fake } = await makeCore(fake20());
    const out = await core.execute(`return await odoo.call('sale.order', 'write', [[1], { name: 'x' }])`);
    expect(out.error?.name).toBe('ReadOnlyError');
    expect(fake.modelCalls()).toHaveLength(0);
  });
});
