import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from '../../src/config.js';
import { CodeModeCore } from '../../src/core.js';
import { OdooClient } from '../../src/odoo-client.js';
import { API_KEY, FakeOdoo, makeCore, testConfig } from './fake-odoo.js';

describe('search (BR-01, BR-10)', () => {
  it('AC-01: returns models and fields from the spec', async () => {
    const { core } = await makeCore();
    const out = await core.search(`return spec.models.filter(m => m.model === 'sale.order').map(m => ({ model: m.model, fields: Object.keys(m.fields), state: m.fields.state.selection }))`);
    expect(out.ok).toBe(true);
    expect(out.result).toEqual([{ model: 'sale.order', fields: ['id', 'name', 'partner_id', 'amount_total', 'note', 'is_late', 'state'], state: [['draft', 'Quotation'], ['sale', 'Sales Order']] }]);
  });

  it('AC-10: hidden models and fields are not in the spec', async () => {
    const { core } = await makeCore();
    const out = await core.search(`return { models: spec.models.map(m => m.model), partnerFields: Object.keys(spec.models.find(m => m.model === 'res.partner').fields) }`);
    expect((out.result as { models: string[] }).models).not.toContain('res.partner.bank');
    expect((out.result as { partnerFields: string[] }).partnerFields).not.toContain('bank_ids');
  });

  it('accepts an async arrow function as well as a function body', async () => {
    const { core } = await makeCore();
    const out = await core.search(`async () => spec.odoo.user.tz`);
    expect(out.result).toBe('Asia/Ho_Chi_Minh');
  });
});

describe('execute: read-only (BR-05)', () => {
  it.each([
    [`return odoo.call('sale.order', 'write', [[1], { state: 'cancel' }])`, 'write'],
    [`return odoo.call('sale.order', 'unlink', [[1]])`, 'unlink'],
    [`return odoo.call('sale.order', 'action_confirm', [[1]])`, 'action_confirm'],
    [`return odoo.call('sale.order', '_compute_amounts', [[1]])`, '_compute_amounts'],
    [`return odoo.call('sale.order', 'create', [{}])`, 'create'],
    [`return odoo.call('stock.lot', 'default_get', [['name']])`, 'default_get'],
  ])('AC-05: %s is blocked before reaching Odoo', async (code, method) => {
    const { core, fake } = await makeCore();
    const out = await core.execute(code);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe('ReadOnlyError');
    expect(out.error?.message).toContain(method);
    expect(fake.modelCalls()).toEqual([]);
  });

  it('a blocked call can be caught by the script', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`try { await odoo.call('sale.order', 'write', [[1], {}]); } catch (e) { return e.name; }`);
    expect(out.result).toBe('ReadOnlyError');
  });
});

describe('execute: sandbox (BR-02)', () => {
  it.each([
    ['fetch', `return await fetch('http://example.com')`],
    ['require', `return require('fs')`],
    ['process', `return process.env`],
    ['import', `return await import('fs')`],
    ['setTimeout', `return setTimeout(() => 1, 1)`],
  ])('AC-06: %s is not available', async (_name, code) => {
    const { core } = await makeCore();
    const out = await core.execute(code);
    expect(out.ok).toBe(false);
  });

  it('AC-06: an infinite loop is stopped and the server keeps working', async () => {
    const { core } = await makeCore(new FakeOdoo(), { limits: { ...testConfig().limits, timeoutMs: 500 } });
    const out = await core.execute(`while (true) {}`);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe('LimitError');
    const next = await core.execute(`return 1 + 1`);
    expect(next.result).toBe(2);
  });

  it('AC-06: allocating 1 GB is stopped by the memory or time limit', { timeout: 20_000 }, async () => {
    const { core } = await makeCore(new FakeOdoo(), { limits: { ...testConfig().limits, timeoutMs: 3_000 } });
    const out = await core.execute(`const a = []; for (;;) a.push('x'.repeat(1024 * 1024));`);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe('LimitError');
    expect((await core.execute(`return 'alive'`)).result).toBe('alive');
  });

  it('a timeout while waiting on Odoo stops the run', async () => {
    const fake = new FakeOdoo();
    const { core } = await makeCore(fake, { limits: { ...testConfig().limits, timeoutMs: 300 } });
    fake.delayMs = 1000;
    const out = await core.execute(`return await odoo.searchCount('sale.order', [])`);
    expect(out.error?.name).toBe('LimitError');
  });

  it('AC-32: 200 Odoo calls run; the 201st stops the run', async () => {
    const { core } = await makeCore();
    const ok = await core.execute(`for (let i = 0; i < 200; i++) await odoo.searchCount('sale.order', []); return 'done';`);
    expect(ok.result).toBe('done');
    const out = await core.execute(`for (let i = 0; i < 250; i++) { try { await odoo.searchCount('sale.order', []); } catch (e) {} } return 'done';`);
    expect(out.ok).toBe(false);
    expect(out.error?.message).toContain('200');
  });

  it('a result over 50 KB is refused', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`return 'x'.repeat(60 * 1024)`);
    expect(out.error?.name).toBe('LimitError');
  });
});

describe('execute: limits (BR-06)', () => {
  it('AC-07: no limit gives 80 rows and truncated; 5000 is lowered to 500', async () => {
    const { core, fake } = await makeCore();
    const a = await core.execute(`return (await odoo.searchRead('res.partner', [], { fields: ['name'] })).length`);
    expect(a.result).toBe(80);
    expect(a.truncated).toBe(true);
    expect(a.queries?.[0]).toMatchObject({ model: 'res.partner', method: 'search_read', limit: 80, rows: 80, truncated: true });
    const b = await core.execute(`return (await odoo.searchRead('res.partner', [], { fields: ['name'], limit: 5000 })).length`);
    expect(b.result).toBe(500);
    expect(fake.modelCalls().at(-1)?.kwargs?.limit).toBe(500);
  });

  it('AC-08, AC-32: 9,000 rows in one run are fine; more than 10000 stops it', async () => {
    const { core } = await makeCore();
    const ok = await core.execute(`let n = 0; for (let i = 0; i < 18; i++) n += (await odoo.searchRead('res.partner', [], { fields: ['name'], limit: 500 })).length; return n;`);
    expect(ok.result).toBe(9000);
    const out = await core.execute(`let n = 0; for (let i = 0; i < 21; i++) n += (await odoo.searchRead('res.partner', [], { fields: ['name'], limit: 500 })).length; return n;`);
    expect(out.ok).toBe(false);
    expect(out.error?.message).toContain('10000');
  });

  it('AC-32: the default limits are 60 s, 128 MB, 200 calls and 10,000 rows', () => {
    expect(DEFAULT_LIMITS).toMatchObject({ timeoutMs: 60_000, memoryBytes: 128 * 1024 * 1024, maxRpc: 200, maxTotalRows: 10_000, maxLimit: 500, defaultLimit: 80, maxChanges: 20 });
  });

  it('search_read without fields does not return binary or hidden fields', async () => {
    const { core, fake } = await makeCore();
    await core.execute(`return await odoo.searchRead('res.partner', [], { limit: 1 })`);
    const fields = fake.modelCalls().at(-1)?.kwargs?.fields as string[];
    expect(fields).toContain('name');
    expect(fields).not.toContain('image_1920');
    expect(fields).not.toContain('bank_ids');
  });
});

describe('execute: hidden list (BR-10)', () => {
  it.each([
    [`return await odoo.searchRead('res.partner.bank', [])`],
    [`return await odoo.searchRead('res.partner', [], { fields: ['bank_ids'] })`],
    [`return await odoo.searchRead('res.partner', [['bank_ids.acc_number', '=', '123']], { fields: ['name'] })`],
    [`return await odoo.searchRead('res.partner', [['parent_id.bank_ids', '!=', false]], { fields: ['name'] })`],
    [`return await odoo.readGroup('res.partner', [], ['name'], ['bank_ids'])`],
    [`return await odoo.searchRead('res.partner', [], { fields: ['name'], order: 'bank_ids desc' })`],
    [`return await odoo.readGroup('res.partner', [], ['name:count(bank_ids)'], ['id'])`],
    [`return await odoo.call('res.partner', 'read_group', [[], [' name:max(bank_ids)'], ['id']])`],
  ])('AC-10: %s is refused before reaching Odoo', async (code) => {
    const { core, fake } = await makeCore();
    const out = await core.execute(code);
    expect(out.ok).toBe(false);
    expect(fake.modelCalls()).toEqual([]);
  });
});

describe('execute: context (BR-09)', () => {
  it('AC-09: default context has every company of the user, lang and tz', async () => {
    const { core, fake } = await makeCore();
    await core.execute(`return await odoo.searchCount('sale.order', [])`);
    expect(fake.modelCalls()[0].kwargs?.context).toEqual({ lang: 'vi_VN', tz: 'Asia/Ho_Chi_Minh', allowed_company_ids: [1, 2] });
  });

  it('AC-09: narrowing to one company is allowed, an outside company is refused', async () => {
    const { core, fake } = await makeCore();
    const ok = await core.execute(`return await odoo.searchCount('sale.order', [], { context: { allowed_company_ids: [2] } })`);
    expect(ok.ok).toBe(true);
    expect((fake.modelCalls()[0].kwargs?.context as { allowed_company_ids: number[] }).allowed_company_ids).toEqual([2]);
    const bad = await core.execute(`return await odoo.searchCount('sale.order', [], { context: { allowed_company_ids: [3] } })`);
    expect(bad.error?.name).toBe('AccessError');
    expect(fake.modelCalls()).toHaveLength(1);
  });

  it('other context keys are refused', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`return await odoo.searchCount('sale.order', [], { context: { force_company: 3 } })`);
    expect(out.error?.message).toContain('force_company');
  });
});

describe('errors, transparency and secrets (BR-03, BR-07, BR-08, BR-11)', () => {
  it('Odoo errors keep their type and lose the traceback', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`return await odoo.searchCount('sale.order', [['name', '=', 'boom']])`);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe('UserError');
    expect(JSON.stringify(out)).not.toContain('Traceback');
  });

  it('AC-13: every result lists the queries that produced it', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`
      const n = await odoo.searchCount('sale.order', [['state', '=', 'sale']]);
      const g = await odoo.readGroup('sale.order', [], ['amount_total:sum'], ['state']);
      return { n, g: g.length };`);
    expect(out.queries).toHaveLength(2);
    expect(out.queries?.[0]).toMatchObject({ model: 'sale.order', method: 'search_count', domain: [['state', '=', 'sale']], rows: 1 });
    expect(out.queries?.[1]).toMatchObject({ model: 'sale.order', method: 'read_group', groupby: ['state'], fields: ['amount_total:sum'] });
  });

  it('AC-12: the API key never appears in results or the audit log; the log holds no data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-'));
    const logFile = join(dir, 'audit.jsonl');
    const { core } = await makeCore(new FakeOdoo(), { logFile });
    const outputs = [
      await core.execute(`return await odoo.searchRead('sale.order', [['name', '=', 'S00001']], { fields: ['name', 'amount_total'] })`),
      await core.execute(`return await odoo.searchCount('sale.order', [['name', '=', 'boom']])`),
      await core.execute(`return '${API_KEY}'`),
      await core.search(`return 1`),
    ];
    for (const out of outputs) expect(JSON.stringify(out)).not.toContain(API_KEY);
    const log = readFileSync(logFile, 'utf8');
    expect(log).not.toContain(API_KEY);
    expect(log).not.toContain('S00001');
    const lines = log.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ tool: 'execute', calls: 1, models: ['sale.order'], rows: 2 }); // the fake ignores domains
    expect(lines[1]).toMatchObject({ error: 'UserError' });
  });
});

describe('startup (BR-03, BR-04)', () => {
  it.each([17, 19])('AC-11: refuses Odoo %i', async (major) => {
    const fake = new FakeOdoo();
    fake.version = [major, 0, 0, 'final', 0, ''];
    const config = testConfig();
    const core = new CodeModeCore(config, new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch));
    await expect(core.init()).rejects.toThrow(`needs Odoo 18 or 20; http://odoo.test runs Odoo ${major}.0`);
  });

  it('a wrong API key fails without echoing the key', async () => {
    const fake = new FakeOdoo();
    const config = testConfig({ apiKey: 'wrong-key-123456789' });
    const core = new CodeModeCore(config, new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch));
    const err = await core.init().catch((e: Error) => e);
    expect((err as Error).message).toContain('refused');
    expect((err as Error).message).not.toContain('wrong-key');
  });
});

describe('start-up while Odoo is down', () => {
  it('connects on the first tool call once Odoo is reachable', async () => {
    const fake = new FakeOdoo();
    let up = false;
    const flaky: typeof fetch = (url, init) => (up ? fake.fetch(url, init) : Promise.reject(new Error('ECONNREFUSED')));
    const config = testConfig();
    const core = new CodeModeCore(config, new OdooClient(config.url, config.db, config.login, config.apiKey, flaky));
    await expect(core.init()).rejects.toMatchObject({ name: 'ConnectionError' });
    const down = await core.execute(`return 1`);
    expect(down.error?.name).toBe('ConnectionError');
    up = true;
    const ok = await core.execute(`return await odoo.searchCount('sale.order', [])`);
    expect(ok).toMatchObject({ ok: true, result: 2 });
  });
});
