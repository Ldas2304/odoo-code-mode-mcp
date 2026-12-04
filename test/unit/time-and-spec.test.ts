import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTzTable, offsetMinutes } from '../../src/timezone.js';
import { FakeOdoo, makeCore } from './fake-odoo.js';

describe('time zone table (G-01)', () => {
  it('Asia/Ho_Chi_Minh is UTC+7 since 1975 (UTC+8 before)', () => {
    expect(offsetMinutes('Asia/Ho_Chi_Minh', Date.UTC(2026, 11, 3))).toBe(420);
    const t = buildTzTable('Asia/Ho_Chi_Minh').transitions;
    expect(t.map(([, off]) => off)).toEqual([480, 420]);
    expect(new Date(t[1][0]).getUTCFullYear()).toBe(1975);
  });

  it('finds daylight saving changes to the minute', () => {
    const t = buildTzTable('Europe/Paris', 2026, 2026).transitions;
    expect(t.slice(1).map(([ms, off]) => [new Date(ms).toISOString(), off])).toEqual([
      ['2026-03-29T01:00:00.000Z', 120],
      ['2026-10-25T01:00:00.000Z', 60],
    ]);
  });
});

describe('execute: time helpers (G-01)', () => {
  it('converts local days in Asia/Ho_Chi_Minh to UTC bounds and back', async () => {
    const { core } = await makeCore();
    const out = await core.execute(`return {
      month: odoo.dayRange('2026-12-01', '2026-12-31'),
      day: odoo.dayRange('2026-12-03'),
      local: odoo.toLocal('2026-12-02 23:00:00'),
      utc: odoo.toUtc('2026-12-03 06:00:00'),
      none: odoo.toLocal(false),
      back7: odoo.addDays('2026-12-03', -7),
      overYear: odoo.addDays('2026-12-31', 1),
      tz: odoo.tz,
    }`);
    expect(out.ok).toBe(true);
    expect(out.result).toEqual({
      month: { start: '2026-11-30 17:00:00', end: '2026-12-31 17:00:00' },
      day: { start: '2026-12-02 17:00:00', end: '2026-12-03 17:00:00' },
      local: '2026-12-03 06:00:00',
      utc: '2026-12-02 23:00:00',
      none: false,
      back7: '2026-11-26',
      overYear: '2027-01-01',
      tz: 'Asia/Ho_Chi_Minh',
    });
    expect(out.queries).toEqual([]); // no Odoo call
  });

  it('today() is the local date, which differs from the UTC date before 7:00', async () => {
    const { core } = await makeCore();
    const out = await core.execute('return odoo.today()');
    const expected = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    expect(out.result).toBe(expected);
  });

  it('follows daylight saving time', async () => {
    const fake = new FakeOdoo();
    fake.userTz = 'Europe/Paris';
    const { core } = await makeCore(fake);
    const out = await core.execute(`return [odoo.dayRange('2026-03-29'), odoo.toLocal('2026-07-01 12:00:00'), odoo.toLocal('2026-01-15 12:00:00')]`);
    expect(out.result).toEqual([
      { start: '2026-03-28 23:00:00', end: '2026-03-29 22:00:00' },
      '2026-07-01 14:00:00',
      '2026-01-15 13:00:00',
    ]);
  });

  it('a user without a time zone gets UTC', async () => {
    const fake = new FakeOdoo();
    fake.userTz = false;
    const { core } = await makeCore(fake);
    const out = await core.execute(`return [odoo.user.tz, odoo.dayRange('2026-12-03')]`);
    expect(out.result).toEqual(['UTC', { start: '2026-12-03 00:00:00', end: '2026-12-04 00:00:00' }]);
  });

  it('bad input gives a clear error', async () => {
    const { core } = await makeCore();
    for (const code of [`odoo.dayRange('03/12/2026')`, `odoo.toLocal('2026-02-31 10:00:00')`, `odoo.dayRange('2026-12-05', '2026-12-01')`]) {
      const out = await core.execute(`return ${code}`);
      expect(out.ok).toBe(false);
      expect(out.error?.message).toMatch(/odoo\.(dayRange|toLocal)/);
    }
  });
});

function specCalls(fake: FakeOdoo): number {
  return fake.calls.filter((c) => c.modelMethod === 'fields_get' || c.modelMethod === 'get_available_models').length;
}

describe('spec cache and refresh (G-02)', () => {
  const fieldNames = `return Object.keys(spec.models.find(m => m.model === 'sale.order').fields)`;

  it('a restart reuses the spec from disk, then refreshes it in the background', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-spec-'));
    const first = await makeCore(new FakeOdoo(), { specCacheDir: dir });
    await first.core.search(fieldNames);
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toHaveLength(1);

    // An app adds a field while the client is closed.
    const fake = new FakeOdoo();
    fake.fields['sale.order'].x_note = { type: 'char', string: 'Note', store: true };
    const { core } = await makeCore(fake, { specCacheDir: dir });
    const cached = await core.search(fieldNames);
    expect(cached.result).not.toContain('x_note'); // answered from disk at once
    await core.refreshSpec(); // joins the background refresh
    expect((await core.search(fieldNames)).result).toContain('x_note');
    expect(specCalls(fake)).toBeGreaterThan(0);
  });

  it('a damaged cache file is ignored', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-spec-'));
    const first = await makeCore(new FakeOdoo(), { specCacheDir: dir });
    await first.core.search(fieldNames);
    const [file] = readdirSync(dir);
    writeFileSync(join(dir, file), '{not json');
    const { core } = await makeCore(new FakeOdoo(), { specCacheDir: dir });
    const out = await core.search(fieldNames);
    expect(out.ok).toBe(true);
    expect(out.result).toContain('state');
  });

  it('an old spec is rebuilt in the background while the old one answers', async () => {
    const fake = new FakeOdoo();
    const { core } = await makeCore(fake, { specTtlMs: 0 });
    await core.search(fieldNames);
    fake.fields['sale.order'].x_note = { type: 'char', string: 'Note', store: true };
    const stale = await core.search(fieldNames);
    expect(stale.result).not.toContain('x_note');
    await core.refreshSpec();
    expect((await core.search(fieldNames)).result).toContain('x_note');
  });

  it('a failed background refresh keeps the current spec', async () => {
    const fake = new FakeOdoo();
    const { core } = await makeCore(fake, { specTtlMs: 0 });
    await core.search(fieldNames);
    const fetch = fake.fetch;
    fake.fetch = async () => { throw new TypeError('fetch failed'); };
    const out = await core.search(fieldNames);
    expect(out.ok).toBe(true);
    await core.refreshSpec().catch(() => undefined);
    fake.fetch = fetch;
    expect((await core.search(fieldNames)).ok).toBe(true);
  });
});
