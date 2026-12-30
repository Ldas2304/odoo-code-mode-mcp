import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { buildMcpServer } from '../../src/mcp.js';
import { type ConfirmAnswer, type Confirmer, type ConfirmRequest, loadWrites, parseWrites } from '../../src/writes.js';
import { fake20, FakeOdoo, makeCore, testConfig } from './fake-odoo.js';

const EXAMPLE = fileURLToPath(new URL('../../writes.example.json', import.meta.url));
const allowlist = () => loadWrites(EXAMPLE)!;

/** A client dialog stand-in: records what it was asked and answers like the person would. */
function person(answer: ConfirmAnswer | ((req: ConfirmRequest) => ConfirmAnswer | Promise<ConfirmAnswer>), supported = true) {
  const asked: ConfirmRequest[] = [];
  const confirmer: Confirmer & { asked: ConfirmRequest[] } = {
    supported,
    asked,
    async confirm(req) {
      asked.push(req);
      return typeof answer === 'function' ? answer(req) : answer;
    },
  };
  return confirmer;
}

const accept = (values: Record<string, unknown> = {}): ConfirmAnswer => ({ action: 'accept', values });
const withWrites = (fake = new FakeOdoo(), overrides = {}) => makeCore(fake, { writes: allowlist(), ...overrides });
const changesOnly = (fake: FakeOdoo) => fake.writes.filter((w) => w.method !== 'message_post');

describe('allowlist file (BR-15, AC-20)', () => {
  it('writes.example.json is valid', () => {
    const a = allowlist();
    expect(Object.keys(a.models)).toEqual(['mla.request', 'crm.lead', 'project.task']);
    expect(a.models['crm.lead'].methods.action_set_lost.params).toEqual({ lost_reason_id: { kind: 'value', label: 'Lý do thua', relation: 'crm.lost.reason' } });
  });

  it.each(['unlink', 'create', 'copy', 'write', 'sudo', 'with_user', '_compute_x', '_action_done'])('AC-20: "%s" cannot be declared', (method) => {
    expect(() => parseWrites({ models: { 'sale.order': { methods: { [method]: { label: 'x' } } } } })).toThrow(/cannot be allowed/);
  });

  it.each([
    [{}, /"models"/],
    [{ models: { 'crm.lead': {} } }, /neither/],
    [{ models: { 'crm.lead': { fields: 'stage_id' } } }, /list of field names/],
    [{ models: { 'crm.lead': { methods: { action_set_won: {} } } } }, /label/],
    [{ models: { 'crm.lead': { methods: { action_set_lost: { label: 'x', params: { lost_reason_id: { kind: 'free' } } } } } } }, /kind/],
    [{ models: { 'crm.lead': { methods: { action_set_lost: { label: 'x', params: { context: { kind: 'value' } } } } } } }, /parameter name/],
    [{ models: { 'crm.lead': { fields: ['stage_id'], colour: 1 } } }, /unknown key/],
  ])('a malformed file is refused: %j', (content, message) => {
    expect(() => parseWrites(content)).toThrow(message);
  });

  it('AC-20: the server does not start with a file that declares unlink', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-writes-'));
    const file = join(dir, 'writes.json');
    writeFileSync(file, JSON.stringify({ models: { 'sale.order': { methods: { unlink: { label: 'Delete' } } } } }));
    const env = { ODOO_URL: 'http://x', ODOO_DB: 'd', ODOO_LOGIN: 'l', ODOO_API_KEY: 'k', ODOO_MCP_WRITES: file };
    expect(() => loadConfig(env)).toThrow(/unlink/);
    writeFileSync(file, '{ not json');
    expect(() => loadConfig(env)).toThrow(/cannot read/);
  });

  it('AC-31: ODOO_MCP_WRITES with ODOO_MCP_REQUIRE_RO_KEY=1 does not start', () => {
    const env = { ODOO_URL: 'http://x', ODOO_DB: 'd', ODOO_LOGIN: 'l', ODOO_API_KEY: 'k', ODOO_MCP_WRITES: EXAMPLE, ODOO_MCP_REQUIRE_RO_KEY: '1' };
    expect(() => loadConfig(env)).toThrow(/contradict/);
    const { ODOO_MCP_REQUIRE_RO_KEY: _, ...withoutRo } = env;
    expect(loadConfig(withoutRo).writes?.models['crm.lead'].fields).toEqual(['stage_id']);
  });
});

describe('writes off (AC-20, AC-31)', () => {
  it('AC-20: without an allowlist odoo.write and odoo.action are blocked as in v1, no dialog', async () => {
    const { core, fake } = await makeCore();
    const p = person(accept());
    const out = await core.execute(`return await odoo.write('crm.lead', [12], { stage_id: 3 })`, p);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe('ReadOnlyError');
    const out2 = await core.execute(`return await odoo.action('mla.request', 'action_approval_approve', [7])`, p);
    expect(out2.error?.name).toBe('ReadOnlyError');
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
    expect(core.writesEnabled).toBe(false);
  });

  it('AC-31: Odoo 20 with a read-only key: writes off, spec says why, reads work', async () => {
    const { core, fake } = await withWrites(fake20());
    expect(core.writesOff).toBe('read-only-key');
    const s = await core.search(`return spec.writes`);
    expect(s.result).toMatchObject({ enabled: false, reason: expect.stringContaining('read-only') });
    const out = await core.execute(`return await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(accept()));
    expect(out.error).toMatchObject({ name: 'ReadOnlyError', message: expect.stringContaining('read-only key') });
    const read = await core.execute(`return await odoo.searchCount('crm.lead', [])`);
    expect(read.result).toBe(31);
    expect(fake.writes).toEqual([]);
  });

  it('AC-30: spec.writes lists the allowlist and the limit of 20, without models the database lacks', async () => {
    const { core } = await withWrites();
    const out = await core.search(`return spec.writes`);
    const w = out.result as { enabled: boolean; maxChanges: number; models: Record<string, { fields: string[]; methods: Record<string, unknown> }> };
    expect(w.enabled).toBe(true);
    expect(w.maxChanges).toBe(20);
    expect(Object.keys(w.models)).toEqual(['mla.request', 'crm.lead']); // no project.task in this database
    expect(w.models['crm.lead'].fields).toEqual(['stage_id']);
    expect(Object.keys(w.models['mla.request'].methods)).toEqual(['action_approval_approve', 'action_approval_reject']);
  });
});

describe('checks in the sandbox (BR-16, AC-25, AC-26)', () => {
  it.each([
    [`odoo.write('crm.lead', [12], { expected_revenue: 1 })`, 'WriteBlockedError', 'expected_revenue'],
    [`odoo.write('sale.order', [1], { state: 'sale' })`, 'WriteBlockedError', 'not in the write allowlist'],
    [`odoo.action('crm.lead', 'action_set_lost', [12], { lost_reason_id: 2, active: true })`, 'WriteBlockedError', '"active"'],
    [`odoo.action('crm.lead', 'unlink', [12])`, 'WriteBlockedError', 'never'],
    [`odoo.action('crm.lead', 'action_schedule_meeting', [12])`, 'WriteBlockedError', 'action_set_won'],
    [`odoo.write('crm.lead', [12], { stage_id: 'Đàm phán' })`, 'TypeError', 'record id'],
    [`odoo.write('crm.lead', [], { stage_id: 3 })`, 'TypeError', 'ids'],
    [`odoo.write('res.partner.bank', [1], { acc_number: 'x' })`, 'HiddenError', 'res.partner.bank'],
    [`odoo.call('crm.lead', 'write', [[12], { stage_id: 3 }])`, 'ReadOnlyError', 'odoo.write'],
  ])('AC-25: %s is refused before Odoo is called', async (call, name, message) => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    const out = await core.execute(`return await ${call}`, p);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe(name);
    expect(out.error?.message).toContain(message);
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
  });

  it('AC-26: 21 changes stop the run, no dialog, the error says to split', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    const out = await core.execute(`
      const ids = (await odoo.search('crm.lead', [], { limit: 21 }));
      for (const id of ids) { try { await odoo.write('crm.lead', [id], { stage_id: 3 }); } catch (e) {} }
      return ids.length;`, p);
    expect(out.ok).toBe(false);
    expect(out.error?.name).toBe('LimitError');
    expect(out.error?.message).toMatch(/more than 20 changes.*Split/s);
    expect(out.writes?.status).toBe('not_run');
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
  });

  it('20 changes in one call are fine', async () => {
    const { core, fake } = await withWrites();
    const out = await core.execute(`return await odoo.write('crm.lead', (await odoo.search('crm.lead', [], { limit: 20 })), { stage_id: 3 })`, person(accept()));
    expect(out.ok).toBe(true);
    expect(out.result).toMatchObject({ pending: true, changes: 20 });
    expect(out.writes?.status).toBe('done');
    expect(changesOnly(fake)).toHaveLength(20);
  });

  it('a script that fails after queueing proposes nothing', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 }); throw new Error('oops')`, p);
    expect(out.ok).toBe(false);
    expect(out.writes?.status).toBe('not_run');
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
  });
});

describe('dialog and run (BR-17..BR-21)', () => {
  const APPROVE_SCRIPT = `
    const r1 = await odoo.action('mla.request', 'action_approval_approve', [7, 9]);
    await odoo.action('mla.request', 'action_approval_reject', [11], { reason: 'Thiếu hóa đơn VAT' });
    return { r1 };`;

  it('AC-21: one dialog for 3 changes; accepted with an edited reason; run in order with chatter notes', async () => {
    const { core, fake } = await withWrites();
    const p = person((req) => accept({ [req.fields[0].key]: 'Thiếu hóa đơn VAT bản gốc' }));
    const out = await core.execute(APPROVE_SCRIPT, p);
    expect(out.ok).toBe(true);
    // BR-17: the script got a pending marker, not a result
    expect(out.result).toMatchObject({ r1: { pending: true, changes: 2 } });
    expect(p.asked).toHaveLength(1);
    const { message, fields } = p.asked[0];
    expect(message).toContain('3 thay đổi');
    expect(message).toMatch(/1\. Duyệt — mla\.request "TT-0007" · Request Type: Thanh toán · Amount: 12\.500\.000 · Requester: Trần Văn A · Approval Status: Chờ duyệt/);
    expect(message).toMatch(/2\. Duyệt — mla\.request "TT-0009"/);
    expect(message).toMatch(/3\. Từ chối — mla\.request "TT-0011".*ô 1/);
    expect(fields).toEqual([{ key: 'c2_reason', title: 'Lý do – Lý do từ chối TT-0011', default: 'Thiếu hóa đơn VAT' }]);

    expect(changesOnly(fake).map((w) => [w.method, w.id, w.params.reason])).toEqual([
      ['action_approval_approve', 7, undefined],
      ['action_approval_approve', 9, undefined],
      ['action_approval_reject', 11, 'Thiếu hóa đơn VAT bản gốc'],
    ]);
    const notes = fake.writes.filter((w) => w.method === 'message_post');
    expect(notes.map((n) => n.id)).toEqual([7, 9, 11]);
    expect(notes[0].params).toMatchObject({ message_type: 'comment', subtype_xmlid: 'mail.mt_note', body: expect.stringContaining('trợ lý AI') });
    expect(out.writes).toMatchObject({ status: 'done', changes: [{ status: 'done', record: 'TT-0007', chatter: 'posted' }, { status: 'done' }, { status: 'done' }] });
  });

  it('AC-22: declined → nothing changes, the AI is told not to resend', async () => {
    const { core, fake } = await withWrites();
    const out = await core.execute(APPROVE_SCRIPT, person({ action: 'decline' }));
    expect(out.writes?.status).toBe('declined');
    expect(out.writes?.message).toMatch(/Do not send these changes again/);
    expect(out.writes?.changes.every((c) => c.status === 'not_run')).toBe(true);
    expect(fake.writes).toEqual([]);
  });

  it('AC-23: not the user\'s turn → Odoo error, the rest of the batch does not run', async () => {
    const { core, fake } = await withWrites();
    const out = await core.execute(`
      await odoo.action('mla.request', 'action_approval_approve', [7, 99, 9]);
      return 'queued';`, person(accept()));
    expect(out.writes?.status).toBe('partial');
    expect(out.writes?.changes.map((c) => c.status)).toEqual(['done', 'error', 'not_run']);
    expect(out.writes?.changes[1].error).toEqual({ name: 'UserError', message: 'Không phải lượt duyệt của bạn.' });
    expect(changesOnly(fake).map((w) => w.id)).toEqual([7]);
  });

  it('AC-24: a stage change shows the stage names, old → new, and is written', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    const out = await core.execute(`return await odoo.write('crm.lead', [12], { stage_id: 3 })`, p);
    expect(p.asked[0].message).toMatch(/crm\.lead "Lắp đặt kho" · Customer: Partner 1 · Expected Revenue: 150\.000\.000 · Stage: Đề xuất → Đàm phán/);
    expect(p.asked[0].fields).toEqual([]);
    expect(out.writes?.status).toBe('done');
    expect(changesOnly(fake)).toEqual([{ model: 'crm.lead', method: 'write', id: 12, params: { vals: { stage_id: 3 } } }]);
    expect(fake.tables['crm.lead'][0].stage_id).toEqual([3, 'Đàm phán']);
  });

  it('marking lost shows the lost reason by name and passes only lost_reason_id', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    await core.execute(`return await odoo.action('crm.lead', 'action_set_lost', [12], { lost_reason_id: 2 })`, p);
    expect(p.asked[0].message).toMatch(/Đánh dấu thua — crm\.lead "Lắp đặt kho".*Lý do thua: Giá cao/);
    expect(changesOnly(fake)).toEqual([{ model: 'crm.lead', method: 'action_set_lost', id: 12, params: { lost_reason_id: 2 } }]);
  });

  it('BR-19: accepting with an empty reason changes nothing', async () => {
    const { core, fake } = await withWrites();
    const out = await core.execute(APPROVE_SCRIPT, person((req) => accept({ [req.fields[0].key]: '   ' })));
    expect(out.writes?.status).toBe('declined');
    expect(out.writes?.message).toMatch(/empty reason/);
    expect(fake.writes).toEqual([]);
  });

  it('BR-18: an unreadable record blocks the entire batch before confirmation', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    const out = await core.execute(`return await odoo.write('crm.lead', [12, 4242], { stage_id: 3 })`, p);
    expect(out.writes?.status).toBe('not_run');
    expect(out.writes?.changes).toHaveLength(2);
    expect(out.writes?.failure).toBe('unverified-record');
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
    expect(fake.modelCalls().filter((c) => c.model === 'crm.lead' && c.modelMethod === 'read')).toHaveLength(1);
  });

  it('AC-27: a client without elicitation → writes refused with a clear error, reads still run', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept(), false);
    const out = await core.execute(`
      const before = await odoo.searchCount('crm.lead', []);
      await odoo.write('crm.lead', [12], { stage_id: 3 });
      const after = await odoo.searchCount('sale.order', []);
      return { before, after };`, p);
    expect(out.ok).toBe(true);
    expect(out.result).toEqual({ before: 31, after: 2 });
    expect(out.writes?.status).toBe('unsupported');
    expect(out.writes?.message).toMatch(/cannot show a confirmation dialog/);
    expect(out.notes?.some((n) => n.includes('cannot show'))).toBe(true);
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
  });

  it('AC-27: no confirmer at all (e.g. a future transport without dialogs) behaves the same', async () => {
    const { core, fake } = await withWrites();
    const out = await core.execute(`return await odoo.write('crm.lead', [12], { stage_id: 3 })`);
    expect(out.writes?.status).toBe('unsupported');
    expect(fake.writes).toEqual([]);
  });

  it('AC-28: waiting for the person does not count against the script time limit; no answer in time → nothing runs', async () => {
    const { core, fake } = await withWrites(new FakeOdoo(), { limits: { ...testConfig().limits, timeoutMs: 300 } });
    const slow = person(async () => {
      await new Promise((r) => setTimeout(r, 800));
      return accept();
    });
    const ok = await core.execute(`return await odoo.write('crm.lead', [12], { stage_id: 3 })`, slow);
    expect(ok.ok).toBe(true);
    expect(ok.writes?.status).toBe('done');
    fake.writes = [];
    const late = await core.execute(`return await odoo.write('crm.lead', [12], { stage_id: 1 })`, person({ action: 'timeout' }));
    expect(late.writes?.status).toBe('timeout');
    expect(late.writes?.message).toMatch(/did not answer within 10 minutes/);
    expect(fake.writes).toEqual([]);
  });

  it('AC-29: the audit log has model, action, id, choice and outcome; no values, reasons or key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-audit-'));
    const logFile = join(dir, 'audit.jsonl');
    const { core, config } = await withWrites(new FakeOdoo(), { logFile });
    await core.execute(`
      await odoo.action('mla.request', 'action_approval_approve', [7, 99, 9]);
      await odoo.action('mla.request', 'action_approval_reject', [11], { reason: 'Lý do bí mật XYZ' });`, person((req) => accept({ [req.fields[0].key]: 'Lý do bí mật XYZ' })));
    await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person({ action: 'decline' }));
    await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(accept(), false));
    const text = readFileSync(logFile, 'utf8');
    const lines = text.trim().split('\n').map((l) => JSON.parse(l));
    // BR-23: a line before the first change runs, then the outcome
    expect(lines[0]).toMatchObject({ actorUid: 7, runId: expect.any(String), instanceId: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(lines[1]).toMatchObject({ actorUid: 7, runId: lines[0].runId, instanceId: lines[0].instanceId });
    expect(lines[2].runId).not.toBe(lines[0].runId);
    expect(lines[0].writes).toEqual({
      choice: 'accepted',
      phase: 'before-run',
      commands: [
        { model: 'mla.request', op: 'action_approval_approve', ids: [7, 99, 9] },
        { model: 'mla.request', op: 'action_approval_reject', ids: [11] },
      ],
    });
    expect(lines[1].writes).toEqual({
      choice: 'accepted',
      changes: [
        { model: 'mla.request', op: 'action_approval_approve', id: 7, status: 'done', chatter: 'posted' },
        { model: 'mla.request', op: 'action_approval_approve', id: 99, status: 'error', error: 'UserError' },
        { model: 'mla.request', op: 'action_approval_approve', id: 9, status: 'not_run' },
        { model: 'mla.request', op: 'action_approval_reject', id: 11, status: 'not_run' },
      ],
    });
    expect(lines[2].writes.choice).toBe('declined');
    expect(lines[3].writes.choice).toBe('unsupported');
    expect(lines).toHaveLength(4); // no "before-run" line when nothing was accepted
    expect(text).not.toContain('bí mật');
    expect(text).not.toContain('stage_id');
    expect(text).not.toContain(config.apiKey);
  });

  it('chatterNote: false posts no note', async () => {
    const { core, fake } = await withWrites(new FakeOdoo(), { writes: { ...allowlist(), chatterNote: false } });
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(accept()));
    expect(out.writes?.status).toBe('done');
    expect(fake.writes.map((w) => w.method)).toEqual(['write']);
  });

  it('Odoo 20 with a read-write key writes over JSON-2 with ids', async () => {
    const fake = fake20();
    fake.apiKey = `${'cd'.repeat(20)}_oak`;
    const { core } = await withWrites(fake);
    expect(core.writesEnabled).toBe(true);
    const out = await core.execute(`await odoo.action('crm.lead', 'action_set_won', [12])`, person(accept()));
    expect(out.writes?.status).toBe('done');
    const call = fake.calls.find((c) => c.modelMethod === 'action_set_won');
    expect(call).toMatchObject({ service: 'json2', model: 'crm.lead', kwargs: { ids: [12] } });
  });
});

describe('write parameter names', () => {
  it('Odoo 20: a write(values) override is retried with "values"; Odoo 18 passes vals positionally', async () => {
    const writes = parseWrites({ models: { 'sale.order': { fields: ['name'] } } });
    const fake = fake20();
    fake.apiKey = `${'cd'.repeat(20)}_oak`;
    const { core } = await makeCore(fake, { writes });
    const out = await core.execute(`await odoo.write('sale.order', [1], { name: 'S-NEW' })`, person(accept()));
    expect(out.writes?.status).toBe('done');
    expect(fake.writes).toEqual([{ model: 'sale.order', method: 'write', id: 1, params: { vals: { name: 'S-NEW' } } }]);

    const { core: core18, fake: fake18 } = await makeCore(new FakeOdoo(), { writes });
    const out18 = await core18.execute(`await odoo.write('sale.order', [1], { name: 'S-NEW' })`, person(accept()));
    expect(out18.writes?.status).toBe('done');
    expect(fake18.writes).toEqual([{ model: 'sale.order', method: 'write', id: 1, params: { vals: { name: 'S-NEW' } } }]);
  });

  it('a chatter note that fails is reported with its reason; the change stays done', async () => {
    const { core, fake } = await withWrites();
    fake.chatterFails = "Unable to send message, please configure the sender's email address.";
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(accept()));
    expect(out.writes).toMatchObject({ status: 'done', changes: [{ status: 'done', chatter: 'failed', chatterError: expect.stringContaining('email') }] });
    expect(out.writes?.message).toContain('could not be posted');
  });
});

describe('second review fixes (05/12/2026)', () => {
  it('numbers in the dialog keep every digit; datetimes say UTC', async () => {
    const fake = new FakeOdoo();
    fake.fields['crm.lead'].probability = { type: 'float', string: 'Probability', store: true };
    fake.fields['crm.lead'].date_deadline = { type: 'datetime', string: 'Deadline', store: true };
    fake.tables['crm.lead'][0].probability = 0;
    fake.tables['crm.lead'][0].date_deadline = false;
    const writes = parseWrites({ models: { 'crm.lead': { fields: ['probability', 'date_deadline'] } } });
    const { core } = await makeCore(fake, { writes });
    const p = person({ action: 'decline' });
    await core.execute(`await odoo.write('crm.lead', [12], { probability: 0.0004, date_deadline: '2026-12-05 02:00:00' })`, p);
    expect(p.asked[0].message).toContain('→ 0,0004');
    expect(p.asked[0].message).toContain('→ 2026-12-05 02:00:00 (UTC)');
  });

  it('control, bidi and zero-width characters, quotes and long space runs cannot disguise a change', async () => {
    const { core } = await makeCore(new FakeOdoo(), { writes: parseWrites({ models: { 'crm.lead': { fields: ['name', 'stage_id'] } } }) });
    const p = person({ action: 'decline' });
    const name = 'A\u202eB\u200bC\u0085D\u009bE" · Stage: x' + ' '.repeat(500) + 'F';
    await core.execute(`await odoo.write('crm.lead', [12], { name: ${JSON.stringify(name)}, stage_id: 3 })`, p);
    const line = p.asked[0].message.split('\n').find((l) => l.startsWith('1. '))!;
    expect(line).not.toMatch(/[\u202e\u200b\u0085\u009b]/);
    expect(line).toContain('\\" · Stage: x');
    expect(line).toContain('[500×␠]');
    expect(line).toContain('Stage: Đề xuất → Đàm phán');
  });

  it('a method that opens a wizard is reported as not done, with no chatter note, and stops the batch', async () => {
    const { core, fake } = await withWrites();
    fake.actionResult = { type: 'ir.actions.act_window', res_model: 'crm.lead.lost', target: 'new' };
    const out = await core.execute(`await odoo.action('crm.lead', 'action_set_won', [12, 100])`, person(accept()));
    expect(out.writes).toMatchObject({
      status: 'partial',
      changes: [{ status: 'error', error: { name: 'NeedsOdooScreen' } }, { status: 'not_run' }],
    });
    expect(fake.writes.map((w) => w.method)).toEqual(['action_set_won']);
  });

  it('other returned actions (e.g. a notification) count as done', async () => {
    const { core, fake } = await withWrites();
    fake.actionResult = { type: 'ir.actions.client', tag: 'display_notification' };
    const out = await core.execute(`await odoo.action('crm.lead', 'action_set_won', [12])`, person(accept()));
    expect(out.writes?.status).toBe('done');
  });

  it('update and web_save_multi cannot be declared', () => {
    for (const m of ['update', 'web_save_multi']) {
      expect(() => parseWrites({ models: { 'crm.lead': { methods: { [m]: { label: 'x' } } } } }), m).toThrow();
    }
  });
});

describe('cross-review fixes (Gemini, 05/12/2026)', () => {
  it('names like toString or constructor do not slip through the allowlist maps', async () => {
    const { core, fake } = await withWrites();
    for (const call of [
      `odoo.action('crm.lead', 'action_set_lost', [12], { lost_reason_id: 2, toString: { stage_id: 3 } })`,
      `odoo.action('crm.lead', 'action_set_lost', [12], { constructor: 1 })`,
      `odoo.action('crm.lead', 'toString', [12])`,
      `odoo.action('crm.lead', 'hasOwnProperty', [12])`,
    ]) {
      const p = person(accept());
      const out = await core.execute(`return await ${call}`, p);
      expect(out.error?.name, call).toBe('WriteBlockedError');
      expect(p.asked).toEqual([]);
    }
    expect(fake.writes).toEqual([]);
    expect(() => parseWrites({ models: { __proto__x: { fields: ['a'] } } })).toThrow(/not a model name/);
    expect(() => parseWrites(JSON.parse('{"models":{"crm.lead":{"methods":{"action_set_lost":{"label":"x","params":{"__proto__":{"kind":"value"}}}}}}}'))).toThrow(/parameter name/);
    expect(() => parseWrites({ models: { 'crm.lead': { methods: { action_set_lost: { label: 'x', params: { constructor: { kind: 'value' } } } } } } })).toThrow(/parameter name/);
  });

  it('a missing target relation also blocks the preview before confirmation', async () => {
    const { core, fake } = await withWrites();
    const p = person(accept());
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 4242 })`, p);
    expect(out.writes?.status).toBe('not_run');
    expect(p.asked).toEqual([]);
    expect(fake.writes).toEqual([]);
  });

  it('a changed old value during the dialog invalidates the entire batch', async () => {
    const { core, fake } = await withWrites();
    const p = person(() => {
      const oldLabel = (fake.tables['crm.lead'][0].stage_id as [number, string])[1];
      fake.tables['crm.lead'][0].stage_id = [2, oldLabel]; // visible label unchanged; underlying id is different
      return accept();
    });
    const out = await core.execute(`await odoo.write('crm.lead', [12, 100], { stage_id: 3 })`, p);
    expect(p.asked).toHaveLength(1);
    expect(out.writes?.status).toBe('not_run');
    expect(out.writes?.message).toMatch(/changed after the preview/);
    expect(out.writes?.failure).toBe('stale-preview');
    expect(out.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fake.writes).toEqual([]);
  });

  it('a changed write_date invalidates a confirmation even if shown values stay the same', async () => {
    const fake = new FakeOdoo();
    fake.fields['crm.lead'].write_date = { type: 'datetime', string: 'Last Updated', store: true };
    fake.tables['crm.lead'][0].write_date = '2026-12-30 00:00:00';
    const { core } = await withWrites(fake);
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(() => {
      fake.tables['crm.lead'][0].write_date = '2026-12-30 00:00:01';
      return accept();
    }));
    expect(out.writes?.status).toBe('not_run');
    expect(out.writes?.message).toMatch(/changed after the preview/);
    expect(fake.writes).toEqual([]);
  });

  it('a deleted record after confirmation invalidates the whole batch', async () => {
    const { core, fake } = await withWrites();
    const out = await core.execute(`await odoo.write('crm.lead', [12, 100], { stage_id: 3 })`, person(() => {
      fake.tables['crm.lead'] = fake.tables['crm.lead'].filter((r) => r.id !== 12);
      return accept();
    }));
    expect(out.writes?.status).toBe('not_run');
    expect(fake.writes).toEqual([]);
  });

  it('a required audit log that is a directory blocks writes but not reads', async () => {
    const logFile = mkdtempSync(join(tmpdir(), 'ocm-invalid-audit-'));
    const { core, fake } = await withWrites(new FakeOdoo(), { logFile });
    const p = person(accept());
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, p);
    expect(p.asked).toHaveLength(1);
    expect(out.writes?.status).toBe('not_run');
    expect(out.writes?.message).toContain('AuditError');
    expect(fake.writes).toEqual([]);
    const read = await core.execute(`return await odoo.searchCount('crm.lead', [])`);
    expect(read.ok).toBe(true);
    expect(read.result).toBe(31);
  });

  it('failure to persist the final outcome is reported, without rerunning a committed write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocm-final-audit-'));
    const logFile = join(dir, 'audit.jsonl');
    const fake = new FakeOdoo();
    const fetch = fake.fetch;
    let blocked = false;
    fake.fetch = async (...args) => {
      const response = await fetch(...args);
      if (!blocked && fake.writes.some((w) => w.method === 'write')) {
        blocked = true;
        renameSync(logFile, join(dir, 'before-run.jsonl'));
        mkdirSync(logFile);
      }
      return response;
    };
    const { core } = await withWrites(fake, { logFile });
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(accept()));
    expect(out.writes?.status).toBe('done');
    expect(out.notes).toEqual(expect.arrayContaining([expect.stringContaining('final outcome could not be recorded')]));
    expect(changesOnly(fake)).toHaveLength(1);
    const first = JSON.parse(readFileSync(join(dir, 'before-run.jsonl'), 'utf8').trim());
    expect(first).toMatchObject({ runId: out.runId, writes: { phase: 'before-run' } });
  });

  it('programmatic write config without an audit log refuses confirmed writes', async () => {
    const { core, fake } = await withWrites(new FakeOdoo(), { logFile: null });
    const out = await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`, person(accept()));
    expect(out.writes?.status).toBe('not_run');
    expect(out.writes?.message).toContain('AuditError');
    expect(fake.writes).toEqual([]);
  });

  it('write configuration cannot disable auditing', () => {
    expect(() => loadConfig({
      ODOO_URL: 'http://test', ODOO_DB: 'test', ODOO_LOGIN: 'test', ODOO_API_KEY: 'test',
      ODOO_MCP_WRITES: EXAMPLE, ODOO_MCP_LOG: 'off',
    })).toThrow(/requires an audit log/);
  });

  it('new text values are shown in full, on one line; html fields cannot be written', async () => {
    const fake = new FakeOdoo();
    fake.fields['crm.lead'].description = { type: 'html', string: 'Notes', store: true };
    const writes = parseWrites({ models: { 'crm.lead': { fields: ['name', 'description'], methods: { action_set_lost: { label: 'Lost', params: { note: { kind: 'value' } } } } } } });
    const { core } = await makeCore(fake, { writes });
    const html = await core.execute(`return await odoo.write('crm.lead', [12], { description: 'OK<img src=x>' })`, person(accept()));
    expect(html.error?.name).toBe('WriteBlockedError');
    const long = 'A'.repeat(300) + '<b>tail</b>';
    const p = person({ action: 'decline' });
    const lastOut = await core.execute(`
      await odoo.write('crm.lead', [12], { name: ${JSON.stringify(long)} });
      await odoo.write('crm.lead', [100], { name: 'x\\n2. Duyệt — fake line' });
      await odoo.action('crm.lead', 'action_set_lost', [101], { note: 'y\\n3. fake' });`, p);
    expect(lastOut.ok).toBe(true);
    const msg = p.asked[0].message;
    expect(msg).toContain(long);
    expect(msg.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(3);
    expect(msg).toContain('"x ⏎ 2. Duyệt — fake line"');
    expect(msg).toContain('"y ⏎ 3. fake"');
    const tooLong = await core.execute(`return await odoo.write('crm.lead', [12], { name: 'x'.repeat(2001) })`, person(accept()));
    expect(tooLong.error?.name).toBe('TypeError');
  });

  it('with display_name hidden and no display fields, the dialog read never asks for every field', async () => {
    const hidden = { models: [], fields: { 'crm.lead': ['display_name'] } };
    const writes = parseWrites({ models: { 'crm.lead': { methods: { action_set_won: { label: 'Won' } } } } });
    const { core, fake } = await makeCore(new FakeOdoo(), { writes, hidden });
    const p = person({ action: 'decline' });
    await core.execute(`await odoo.action('crm.lead', 'action_set_won', [12])`, p);
    const read = fake.calls.filter((c) => c.model === 'crm.lead' && c.modelMethod === 'read').at(-1);
    expect(read?.kwargs?.fields).toEqual(['id']);
    expect(p.asked[0].message).not.toContain('Lắp đặt kho');
  });

  it('the same field changed twice shows each step from the previous value', async () => {
    const { core } = await withWrites();
    const p = person({ action: 'decline' });
    await core.execute(`await odoo.write('crm.lead', [12], { stage_id: 3 }); await odoo.write('crm.lead', [12], { stage_id: 1 });`, p);
    expect(p.asked[0].message).toMatch(/1\. .*Stage: Đề xuất → Đàm phán/);
    expect(p.asked[0].message).toMatch(/2\. .*Stage: Đàm phán → Đề xuất/);
  });

  it('a tool call cancelled after acceptance skips the changes not yet run', async () => {
    const { core, fake } = await withWrites();
    const controller = new AbortController();
    const confirmer: Confirmer = {
      supported: true,
      signal: controller.signal,
      async confirm() {
        controller.abort();
        return accept();
      },
    };
    const out = await core.execute(`await odoo.write('crm.lead', [12, 100], { stage_id: 3 })`, confirmer);
    expect(out.writes?.status).toBe('partial');
    expect(out.writes?.message).toMatch(/cancelled/);
    expect(out.writes?.changes.map((c) => c.status)).toEqual(['not_run', 'not_run']);
    expect(fake.writes).toEqual([]);
  });
});

describe('MCP elicitation (BR-18, BR-20, BR-24)', () => {
  async function connect(capabilities: Record<string, unknown>, onElicit?: (params: { message: string; requestedSchema: unknown }) => Promise<unknown>, limits = testConfig().limits) {
    const { core, fake } = await withWrites(new FakeOdoo(), { limits });
    const server = buildMcpServer(core, limits);
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities });
    if (onElicit) client.setRequestHandler(ElicitRequestSchema, async (req) => onElicit(req.params as never) as never);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const execute = async (code: string) => {
      const res = (await client.callTool({ name: 'execute', arguments: { code } })) as { content: { text: string }[] };
      return JSON.parse(res.content[0].text);
    };
    return { client, fake, execute };
  }

  it('BR-24: with writes on, execute does not claim readOnlyHint', async () => {
    const { client } = await connect({});
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'execute')?.annotations?.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === 'search')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'execute')?.description).toContain('odoo.write');
  });

  it('a client with form elicitation gets the dialog with an editable reason, and its answer is used', async () => {
    let schema: { properties: Record<string, { default: string; minLength: number }>; required: string[] } | undefined;
    const { execute, fake } = await connect({ elicitation: { form: {} } }, async (params) => {
      schema = params.requestedSchema as never;
      return { action: 'accept', content: { c1_reason: 'Sửa lại: thiếu chứng từ' } };
    });
    const out = await execute(`await odoo.action('mla.request', 'action_approval_reject', [11], { reason: 'Thiếu chứng từ' })`);
    expect(schema?.properties.c1_reason).toMatchObject({ default: 'Thiếu chứng từ', minLength: 1 });
    expect(schema?.required).toEqual(['c1_reason']);
    expect(out.writes.status).toBe('done');
    expect(fake.writes[0]).toMatchObject({ method: 'action_approval_reject', id: 11, params: { reason: 'Sửa lại: thiếu chứng từ' } });
  });

  it('a reason without a draft has no empty default (it would contradict minLength)', async () => {
    let schema: { properties: Record<string, Record<string, unknown>> } | undefined;
    const { execute } = await connect({ elicitation: { form: {} } }, async (params) => {
      schema = params.requestedSchema as never;
      return { action: 'decline' };
    });
    await execute(`await odoo.action('mla.request', 'action_approval_reject', [11])`);
    expect(schema?.properties.c1_reason).toEqual({ type: 'string', title: expect.any(String), minLength: 1 });
  });

  it('AC-27: a client without elicitation gets no dialog and no write', async () => {
    const { execute, fake } = await connect({});
    const out = await execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`);
    expect(out.writes.status).toBe('unsupported');
    expect(fake.writes).toEqual([]);
  });

  it('AC-28: a dialog left open past the timeout → nothing runs', async () => {
    const limits = { ...testConfig().limits, confirmTimeoutMs: 300 };
    const { execute, fake } = await connect({ elicitation: { form: {} } }, () => new Promise(() => undefined), limits);
    const out = await execute(`await odoo.write('crm.lead', [12], { stage_id: 3 })`);
    expect(out.writes.status).toBe('timeout');
    expect(fake.writes).toEqual([]);
  });
});
