/**
 * Integration tests against real Odoo 18 and 20 (test/odoo and test/odoo20 docker-compose.yml + npm run seed /
 * seed:20). Each test compares what the server returns with a direct call made as the same
 * (or an admin) user, outside the sandbox. Versions without seeded keys are skipped.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadHidden } from '../../src/config.js';
import { targets } from './env.js';

const d = targets.length ? describe.each(targets.map((t) => [t.major, t] as const)) : describe.skip.each([[0, null as never]]);

d('Odoo %i integration', (major, { coreFor, direct, keys }) => {
  it('AC-01: search finds purchase models with fields and selection values', async () => {
    const core = await coreFor('accountant');
    const out = await core.search(`
      const models = spec.models.filter(m => /^purchase\\.order/.test(m.model)).map(m => m.model);
      const po = spec.models.find(m => m.model === 'purchase.order');
      return { models, state: po.fields.state.selection.map(s => s[0]), receipt: po.fields.receipt_status?.selection?.map(s => s[0]) };`);
    expect(out.ok).toBe(true);
    const r = out.result as { models: string[]; state: string[]; receipt: string[] };
    expect(r.models).toEqual(expect.arrayContaining(['purchase.order', 'purchase.order.line']));
    // Odoo 19+ dropped the 'done' state of purchase orders (a "locked" flag replaces it)
    expect(r.state).toEqual(expect.arrayContaining(major === 18 ? ['draft', 'purchase', 'done', 'cancel'] : ['draft', 'purchase', 'cancel']));
    expect(r.receipt).toEqual(['pending', 'partial', 'full']);
  });

  it('AC-02: an inventory-only user does not see account.move and cannot read it', async () => {
    const core = await coreFor('stock_only');
    const s = await core.search(`return spec.models.some(m => m.model === 'account.move')`);
    expect(s.result).toBe(false);
    const e = await core.execute(`return await odoo.searchCount('account.move', [])`);
    expect(e.ok).toBe(false);
    expect(e.error?.name).toBe('AccessError');
    // Odoo itself agrees
    await expect(direct('stock_only', 'account.move', 'search_count', { domain: [] })).rejects.toMatchObject({ name: 'AccessError' });
  });

  it('AC-03: a salesperson (own documents) only counts their own orders, same as the web client', async () => {
    const core = await coreFor('sales_own');
    const out = await core.execute(`
      const rows = await odoo.readGroup('sale.order', [['state', '=', 'sale']], ['amount_total:sum'], ['user_id']);
      return rows.map(r => ({ user: r.user_id && r.user_id[1], total: r.amount_total, count: r.user_id_count ?? r.__count }));`);
    expect(out.ok).toBe(true);
    const rows = out.result as { user: string; total: number; count: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].user).toBe('Nguyễn Văn Bán');
    const truth = (await direct('sales_own', 'sale.order', 'search_count', { domain: [['state', '=', 'sale']] })) as number;
    expect(rows[0].count).toBe(truth);
    const all = (await direct('admin', 'sale.order', 'search_count', { domain: [['state', '=', 'sale']] })) as number;
    expect(all).toBeGreaterThan(truth);
  });

  it('AC-04 (D-3): overdue customer invoices per customer match a direct computation', async () => {
    const core = await coreFor('accountant');
    const today = new Date().toISOString().slice(0, 10);
    const domain = [['move_type', '=', 'out_invoice'], ['state', '=', 'posted'], ['payment_state', 'in', ['not_paid', 'partial']], ['invoice_date_due', '<', today]];
    const out = await core.execute(`
      const g = await odoo.readGroup('account.move', ${JSON.stringify(domain)}, ['amount_residual:sum'], ['partner_id'], { orderby: 'amount_residual desc' });
      return g.map(r => [r.partner_id[1], r.amount_residual]);`);
    expect(out.ok).toBe(true);
    const rows = (await direct('accountant', 'account.move', 'search_read', { domain, fields: ['partner_id', 'amount_residual'] })) as { partner_id: [number, string]; amount_residual: number }[];
    const truth = new Map<string, number>();
    for (const r of rows) truth.set(r.partner_id[1], (truth.get(r.partner_id[1]) ?? 0) + r.amount_residual);
    const got = new Map(out.result as [string, number][]);
    expect(truth.size).toBeGreaterThan(0);
    expect(got.size).toBe(truth.size);
    for (const [partner, amount] of truth) expect(got.get(partner)).toBeCloseTo(amount, 2);
    expect(out.queries?.[0]).toMatchObject({ model: 'account.move', method: 'read_group', groupby: ['partner_id'] });
  });

  it('AC-04 (D-5): customers overdue AND with a sales order this month (no single Odoo screen answers it)', async () => {
    const core = await coreFor('accountant');
    const out = await core.execute(`
      const today = new Date().toISOString().slice(0, 10);
      const monthStart = today.slice(0, 8) + '01 00:00:00';
      const overdue = await odoo.readGroup('account.move', [['move_type', '=', 'out_invoice'], ['state', '=', 'posted'], ['payment_state', 'in', ['not_paid', 'partial']], ['invoice_date_due', '<', today]], ['amount_residual:sum'], ['partner_id']);
      const ordering = await odoo.readGroup('sale.order', [['state', '=', 'sale'], ['date_order', '>=', monthStart]], ['amount_total:sum'], ['partner_id']);
      const buyers = new Set(ordering.map(r => r.partner_id[0]));
      return overdue.filter(r => buyers.has(r.partner_id[0])).map(r => r.partner_id[1]);`);
    expect(out.ok).toBe(true);
    expect(Array.isArray(out.result)).toBe(true);
    expect(out.queries).toHaveLength(2);
  });

  it('D-2: confirmed purchase orders not fully received, compared with a direct read', async () => {
    const core = await coreFor('accountant');
    const domain = [['state', 'in', ['purchase', 'done']], ['receipt_status', '!=', 'full']];
    const out = await core.execute(`return (await odoo.searchRead('purchase.order', ${JSON.stringify(domain)}, { fields: ['name', 'partner_id', 'date_approve'], limit: 500 })).map(r => r.name).sort();`);
    const truth = ((await direct('accountant', 'purchase.order', 'search_read', { domain, fields: ['name'] })) as { name: string }[]).map((r) => r.name).sort();
    expect(truth.length).toBeGreaterThan(0);
    expect(out.result).toEqual(truth);
  });

  it('D-4: products below their reorder minimum', async () => {
    const core = await coreFor('accountant');
    const out = await core.execute(`
      const rules = await odoo.searchRead('stock.warehouse.orderpoint', [], { fields: ['product_id', 'product_min_qty', 'qty_forecast'], limit: 500 });
      return rules.filter(r => r.qty_forecast < r.product_min_qty).map(r => r.product_id[1]);`);
    expect(out.ok).toBe(true);
  });

  it('AC-09: two companies by default, one when narrowed, refused outside', async () => {
    const core = await coreFor('two_companies');
    const ids = core.userInfo.companies.map((c) => c.id);
    expect(ids).toHaveLength(2);
    const companyB = core.userInfo.companies.find((c) => c.name === 'Chi nhánh Đà Nẵng')!.id;
    const out = await core.execute(`
      const all = await odoo.searchCount('sale.order', []);
      const onlyB = await odoo.searchCount('sale.order', [], { context: { allowed_company_ids: [${companyB}] } });
      let outside;
      try { await odoo.searchCount('sale.order', [], { context: { allowed_company_ids: [9999] } }); } catch (e) { outside = e.name; }
      return { all, onlyB, outside };`);
    expect(out.result).toEqual({ all: expect.any(Number), onlyB: 1, outside: 'AccessError' });
    expect((out.result as { all: number }).all).toBeGreaterThan(1);
  });

  it('AC-05: write methods never reach Odoo (the record is unchanged)', async () => {
    const core = await coreFor('accountant');
    const before = (await direct('admin', 'res.partner', 'read', { ids: [1], fields: ['name'] })) as { name: string }[];
    const out = await core.execute(`return await odoo.call('res.partner', 'write', [[1], { name: 'HACKED' }])`);
    expect(out.error?.name).toBe('ReadOnlyError');
    const after = (await direct('admin', 'res.partner', 'read', { ids: [1], fields: ['name'] })) as { name: string }[];
    expect(after[0].name).toBe(before[0].name);
  });

  it('AC-12: the API key appears neither in results nor in the audit log', async () => {
    const logFile = join(mkdtempSync(join(tmpdir(), 'ocm-it-')), 'audit.jsonl');
    const core = await coreFor('accountant', { logFile });
    const key = keys.users.accountant.key;
    const outs = [
      await core.execute(`return await odoo.searchRead('res.partner', [], { fields: ['name'], limit: 3 })`),
      await core.execute(`return await odoo.call('res.partner', 'read', [[999999]], { fields: ['name'] })`),
      await core.execute(`return await odoo.searchRead('res.partner', [['no_such_field', '=', 1]])`),
    ];
    for (const o of outs) expect(JSON.stringify(o)).not.toContain(key);
    const log = readFileSync(logFile, 'utf8');
    expect(log).not.toContain(key);
    expect(log.trim().split('\n')).toHaveLength(3);
  });

  it('AC-14: datetimes come back in UTC and the user time zone is in the spec', async () => {
    const core = await coreFor('accountant');
    const s = await core.search(`return [spec.odoo.user.tz, spec.odoo.notes[0]]`);
    expect((s.result as string[])[0]).toBe('Asia/Ho_Chi_Minh');
    expect((s.result as string[])[1]).toContain('UTC');
    const out = await core.execute(`return (await odoo.searchRead('sale.order', [], { fields: ['date_order'], limit: 1, order: 'id desc' }))[0].date_order`);
    const truth = ((await direct('accountant', 'sale.order', 'search_read', { domain: [], fields: ['date_order'], limit: 1, order: 'id desc' })) as { date_order: string }[])[0].date_order;
    expect(out.result).toBe(truth);
  });

  it('G-01: odoo.dayRange selects the same orders as local-day bounds computed by hand', async () => {
    const core = await coreFor('accountant');
    const out = await core.execute(`
      const today = odoo.today();
      const r = odoo.dayRange(today.slice(0, 8) + '01', today);
      const n = await odoo.searchCount('sale.order', [['date_order', '>=', r.start], ['date_order', '<', r.end]]);
      const last = (await odoo.searchRead('sale.order', [], { fields: ['date_order'], limit: 1, order: 'id desc' }))[0].date_order;
      return { today, r, n, last, lastLocal: odoo.toLocal(last) };`);
    expect(out.ok).toBe(true);
    const res = out.result as { today: string; r: { start: string; end: string }; n: number; last: string; lastLocal: string };
    // Asia/Ho_Chi_Minh is UTC+7 all year: local midnight is 17:00 UTC the day before.
    const vn = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    const [y, m, d] = res.today.split('-').map(Number);
    const start = vn(Date.UTC(y, m - 1, 1) - 7 * 3_600_000);
    const end = vn(Date.UTC(y, m - 1, d + 1) - 7 * 3_600_000);
    expect(res.r).toEqual({ start, end });
    const truth = await direct('accountant', 'sale.order', 'search_count', { domain: [['date_order', '>=', start], ['date_order', '<', end]] });
    expect(res.n).toBe(truth);
    expect(res.lastLocal).toBe(vn(Date.parse(`${res.last.replace(' ', 'T')}Z`) + 7 * 3_600_000));
  });

  it('odoo.read and odoo.nameSearch work (ids and domain passed the way this version expects)', async () => {
    const core = await coreFor('accountant');
    const out = await core.execute(`
      const [p] = await odoo.nameSearch('res.partner', 'Acme', { args: [['is_company', '=', true]], limit: 1 });
      const [r] = await odoo.read('res.partner', [p[0]], ['name']);
      return { p, r };`);
    expect(out.ok).toBe(true);
    const r = out.result as { p: [number, string]; r: { id: number; name: string } };
    expect(r.p[1]).toContain('Acme');
    expect(r.r).toEqual({ id: r.p[0], name: (await direct('accountant', 'res.partner', 'read', { ids: [r.p[0]], fields: ['name'] }) as { name: string }[])[0].name });
  });

  it('readGroup by month (lazy: false, bare aggregated field) matches sums computed from rows', async () => {
    const core = await coreFor('accountant');
    const out = await core.execute(`
      return await odoo.readGroup('sale.order', [['state', '=', 'sale']], ['amount_total'], ['partner_id', 'date_order:month'], { lazy: false, limit: 500 });`);
    expect(out.ok).toBe(true);
    const groups = out.result as { partner_id: [number, string]; 'date_order:month': string; amount_total: number; __count: number; __domain: unknown[] }[];
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups.slice(0, 5)) {
      expect(typeof g['date_order:month']).toBe('string'); // a label such as "December 2026" on both versions
      const rows = (await direct('accountant', 'sale.order', 'search_read', { domain: g.__domain, fields: ['amount_total'] })) as { amount_total: number }[];
      expect(g.__count).toBe(rows.length);
      expect(g.amount_total).toBeCloseTo(rows.reduce((sum, r) => sum + r.amount_total, 0), 2);
    }
  });

  it('BR-10: salary and contract data stay hidden even for an administrator', async () => {
    const core = await coreFor('admin');
    const s = await core.search(`
      const emp = spec.models.find(m => m.model === 'hr.employee');
      return { hasVersionModel: spec.models.some(m => m.model === 'hr.version' || m.model === 'hr.contract'), leaked: ['wage', 'private_email', 'bank_account_id', 'bank_account_ids', 'birthday'].filter(f => f in emp.fields), visible: 'job_id' in emp.fields };`);
    expect(s.result).toEqual({ hasVersionModel: false, leaked: [], visible: true });
    for (const code of [
      `return await odoo.readGroup('hr.employee', [], ['x:sum(wage)'], ['department_id'])`,
      `return await odoo.searchRead('hr.employee', [['wage', '>', 0]], { fields: ['name'] })`,
      `return await odoo.searchCount('hr.version', [])`,
    ]) {
      expect((await core.execute(code)).error?.name).toBe('HiddenError');
    }
  });

  it('hidden.example.json hides cost and stock value on this version; sale prices stay readable', async () => {
    const hidden = loadHidden(fileURLToPath(new URL('../../hidden.example.json', import.meta.url)));
    const core = await coreFor('admin', { hidden });
    for (const code of [
      `return await odoo.searchRead('product.product', [], { fields: ['standard_price'], limit: 1 })`,
      `return await odoo.readGroup('product.product', [], ['v:sum(total_value)'], ['categ_id'])`,
      `return await odoo.readGroup('stock.quant', [], ['value:sum'], ['product_id'])`,
      `return await odoo.searchRead('stock.move', [['price_unit', '>', 0]], { fields: ['product_id'], limit: 1 })`,
    ]) {
      expect((await core.execute(code)).error?.name, code).toBe('HiddenError');
    }
    const price = await core.execute(`return await odoo.searchRead('product.product', [], { fields: ['list_price'], limit: 1 })`);
    expect(price.ok).toBe(true);
    const rows = await core.execute(`return await odoo.searchRead('product.product', [], { limit: 1 })`);
    const fields = Object.keys((rows.result as Record<string, unknown>[])[0]);
    expect(fields.filter((f) => ['standard_price', 'avg_cost', 'total_value', 'value_svl'].includes(f))).toEqual([]);
  });

  it.runIf(major >= 20)('BR-14 (Odoo 20): a read/write key works, or is refused on request; a read-only key cannot write even directly', async () => {
    const rw = await coreFor('accountant_rw');
    expect((await rw.execute(`return await odoo.searchCount('sale.order', [])`)).ok).toBe(true);
    await expect(coreFor('accountant_rw', { requireReadOnlyKey: true })).rejects.toThrow(/can also write/);
    // admin may write res.partner 1 in Odoo, so only the read-only key stops it
    await expect(direct('admin', 'res.partner', 'write', { ids: [1], vals: { name: 'HACKED' } })).rejects.toThrow(/read-only transaction/);
  });

  it('G-02: a restart answers from the spec kept on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-spec-it-'));
    const first = await coreFor('accountant', { specCacheDir: dir });
    let t = Date.now();
    await first.search('return spec.models.length');
    const coldMs = Date.now() - t;
    const second = await coreFor('accountant', { specCacheDir: dir });
    t = Date.now();
    const out = await second.search('return spec.models.length');
    const warmMs = Date.now() - t;
    expect(out.ok).toBe(true);
    expect(warmMs).toBeLessThan(coldMs);
    await second.refreshSpec();
    console.log(`spec: first build ${coldMs} ms, from disk ${warmMs} ms`);
  });
});
