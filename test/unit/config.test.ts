import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HIDDEN, loadHidden } from '../../src/config.js';

function file(content: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'ocm-hidden-')), 'hidden.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

describe('ODOO_MCP_HIDDEN (BR-10)', () => {
  it('without a file the built-in list applies', () => {
    expect(loadHidden(undefined)).toBe(DEFAULT_HIDDEN);
  });

  it('a company list is added to the built-in list, not replacing it', () => {
    const h = loadHidden(file({ models: ['stock.valuation.layer'], fields: { 'product.template': ['standard_price'], 'res.partner': ['comment'] } }));
    expect(h.models).toEqual(expect.arrayContaining(['res.partner.bank', 'hr.payslip', 'stock.valuation.layer']));
    expect(h.fields['product.template']).toEqual(['standard_price']);
    expect(h.fields['res.partner']).toEqual(['bank_ids', 'comment']); // merged per model
    expect(h.fields['hr.employee']).toEqual(DEFAULT_HIDDEN.fields['hr.employee']);
  });

  it('duplicates are merged once', () => {
    const h = loadHidden(file({ models: ['res.partner.bank'], fields: { 'res.partner': ['bank_ids'] } }));
    expect(h.models.filter((m) => m === 'res.partner.bank')).toHaveLength(1);
    expect(h.fields['res.partner']).toEqual(['bank_ids']);
  });

  it('"replaceDefaults": true replaces the built-in list', () => {
    const h = loadHidden(file({ replaceDefaults: true, models: ['x.model'], fields: {} }));
    expect(h).toEqual({ models: ['x.model'], fields: {} });
  });

  it('the shipped example file is valid and keeps the defaults', () => {
    const h = loadHidden(new URL('../../hidden.example.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    expect(h.models).toContain('res.partner.bank');
    expect(h.fields['sale.order.line']).toContain('purchase_price');
  });

  it.each([
    ['not json {', /cannot read/],
    [[], /JSON object/],
    [{ model: ['x'] }, /unknown key\(s\) model/],
    [{ models: 'x' }, /"models" must be a list/],
    [{ fields: { 'res.partner': 'email' } }, /"fields"."res.partner" must be a list/],
    [{ replaceDefaults: 'yes' }, /true or false/],
  ])('a wrong file stops start-up with a clear message: %j', (content, message) => {
    expect(() => loadHidden(file(content))).toThrow(message);
  });
});
