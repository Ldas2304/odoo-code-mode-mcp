/** Findings of the 2026-12-04 cross-review (Claude + Gemini), one test each. */
import { describe, expect, it } from 'vitest';
import { CodeModeCore } from '../../src/core.js';
import { OdooClient } from '../../src/odoo-client.js';
import { FakeOdoo, makeCore, testConfig } from './fake-odoo.js';

const lastKwargs = (fake: FakeOdoo) => fake.modelCalls().at(-1)?.kwargs as Record<string, unknown>;

describe('hidden list cannot be bypassed (BR-10)', () => {
  it.each([
    [`odoo.searchRead('res.partner', [], { fields: null })`],
    [`odoo.searchRead('res.partner', [], { fields: false })`],
    [`odoo.call('res.partner', 'search_read', [], { fields: null })`],
    [`odoo.call('res.partner', 'read', [[1]], { fields: false })`],
  ])('%s sends the visible stored fields only', async (call) => {
    const { core, fake } = await makeCore();
    const out = await core.execute(`return (await ${call}).length`);
    expect(out.ok).toBe(true);
    const fields = lastKwargs(fake).fields as string[];
    expect(fields).toContain('name');
    expect(fields).not.toContain('bank_ids');
    expect(fields).not.toContain('image_1920');
    expect(out.queries?.at(-1)?.fields).toBe('(stored fields)'); // not 100+ names in the result
  });

  it('without fields, html and non-stored fields are left out', async () => {
    const { core, fake } = await makeCore();
    await core.execute(`return odoo.searchRead('sale.order', [])`);
    const fields = lastKwargs(fake).fields as string[];
    expect(fields).toEqual(['id', 'name', 'partner_id', 'amount_total', 'state']);
  });

  it('a field list that is not a list of names is refused', async () => {
    const { core, fake } = await makeCore();
    for (const code of [`odoo.searchRead('res.partner', [], { fields: 'bank_ids' })`, `odoo.searchRead('res.partner', [], { fields: [{}] })`]) {
      const out = await core.execute(`return ${code}`);
      expect(out.ok).toBe(false);
    }
    expect(fake.modelCalls()).toEqual([]);
  });

  it('read_group "alias:agg(field)" checks the aggregated field', async () => {
    const { core, fake } = await makeCore();
    const ok = await core.execute(`return odoo.readGroup('sale.order', [], ['total:sum(amount_total)'], ['state'])`);
    expect(ok.ok).toBe(true);
    const bad = await core.execute(`return odoo.readGroup('res.partner', [], ['name:count(bank_ids)'], ['id'])`);
    expect(bad.ok).toBe(false);
    expect(fake.modelCalls()).toHaveLength(1);
  });

  it('private employee fields are hidden on res.users too', async () => {
    const { DEFAULT_HIDDEN } = await import('../../src/config.js');
    expect(DEFAULT_HIDDEN.fields['res.users']).toContain('private_email');
    expect(DEFAULT_HIDDEN.fields['res.users']).toEqual(DEFAULT_HIDDEN.fields['hr.employee']);
  });
});

describe('scripts', () => {
  it('a helper async function followed by statements runs as a body', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`async function double(x) { return x * 2; }\nreturn await double(21);`);
    expect(out.result).toBe(42);
  });

  it('a lone async function is still called', async () => {
    const { core } = await makeCore();
    expect((await core.execute(`async function main() { return 7; }`)).result).toBe(7);
    expect((await core.execute(`async () => 8`)).result).toBe(8);
  });

  it('forgetting return gives a hint', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`await odoo.searchCount('sale.order', [])`);
    expect(out.result).toBeNull();
    expect(out.notes?.join(' ')).toContain('return');
  });

  it('a top-N with an explicit limit is flagged as possibly incomplete, with an offset hint', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`return (await odoo.searchRead('res.partner', [], { fields: ['name'], limit: 5 })).length`);
    expect(out.truncated).toBe(true);
    expect(out.notes?.join(' ')).toMatch(/top-N.*offset/);
  });

  it('odoo.user has the current company', async () => {
    const { core } = await makeCore();
    expect((await core.execute(`return odoo.user.currentCompanyId`)).result).toBe(1);
  });

  it('dates with out-of-range minutes or trailing text are refused', async () => {
    const { core } = await makeCore();
    for (const code of [`odoo.toLocal('2026-12-03 10:70:00')`, `odoo.toUtc('2026-12-03 24:00:00')`, `odoo.dayRange('2026-12-01xyz')`, `odoo.dayRange(20261201)`]) {
      const out = await core.execute(`return ${code}`);
      expect(out.ok, code).toBe(false);
    }
    const ok = await core.execute(`return odoo.dayRange('2026-12-01 15:30:00')`);
    expect(ok.result).toEqual({ start: '2026-11-30 17:00:00', end: '2026-12-01 17:00:00' });
  });
});

describe('robustness', () => {
  it('pending Odoo requests are aborted when a run times out', async () => {
    const fake = new FakeOdoo();
    const { core } = await makeCore(fake, { limits: { ...testConfig().limits, timeoutMs: 300 } });
    fake.delayMs = 2000;
    const out = await core.execute(`return odoo.searchCount('sale.order', [])`);
    expect(out.ok).toBe(false);
    expect(fake.signals.at(-1)?.aborted).toBe(true);
  });

  it('a non-JSON answer (proxy page) is a ConnectionError, so the server keeps running', async () => {
    const fake = new FakeOdoo();
    fake.rawAnswer = '<html>Maintenance</html>';
    const config = testConfig();
    const core = new CodeModeCore(config, new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch));
    await expect(core.init()).rejects.toMatchObject({ name: 'ConnectionError' });
  });

  it('concurrent first calls log in once', async () => {
    const fake = new FakeOdoo();
    const config = testConfig();
    const core = new CodeModeCore(config, new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch));
    await Promise.all([core.search('return 1'), core.search('return 2'), core.execute('return 3')]);
    expect(fake.calls.filter((c) => c.method === 'authenticate')).toHaveLength(1);
  });

  it('a model missing from the spec triggers a refresh', async () => {
    const fake = new FakeOdoo();
    const { core } = await makeCore(fake);
    await core.search('return 1');
    fake.fields['purchase.order'] = { id: { type: 'integer', string: 'ID', store: true } };
    const first = await core.execute(`return odoo.searchCount('purchase.order', [])`);
    expect(first.ok).toBe(false);
    await core.refreshSpec(); // joins the refresh the failure started
    const second = await core.execute(`return odoo.searchCount('purchase.order', [])`);
    expect(second.ok).toBe(true);
  });
});
