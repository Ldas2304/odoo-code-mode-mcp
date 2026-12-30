/**
 * v2 writes against real Odoo. Two parts:
 * - every seeded version (18 and 20): a real write and chatter note over JSON-RPC / JSON-2, and
 *   BR-25 (an Odoo 20 read-only key turns writes off);
 * - Odoo 18 database ocm_mla (`npm run seed:mla -- <path>/multi_level_approval`): approvals
 *   AC-21..AC-23 and the audit log AC-29. Skipped when that database was not seeded.
 * The dialog is answered by a stand-in for the person (the MCP glue has its own unit tests).
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { Config } from '../../src/config.js';
import { DEFAULT_HIDDEN, DEFAULT_LIMITS } from '../../src/config.js';
import { CodeModeCore } from '../../src/core.js';
import { type CallParams, OdooClient } from '../../src/odoo-client.js';
import { type ConfirmAnswer, type Confirmer, type ConfirmRequest, loadWrites, parseWrites } from '../../src/writes.js';
import { targets } from './env.js';

function person(answer: ConfirmAnswer | ((req: ConfirmRequest) => ConfirmAnswer)) {
  const asked: ConfirmRequest[] = [];
  const confirmer: Confirmer & { asked: ConfirmRequest[] } = {
    supported: true,
    asked,
    async confirm(req) {
      asked.push(req);
      return typeof answer === 'function' ? answer(req) : answer;
    },
  };
  return confirmer;
}
const accept = (values: Record<string, unknown> = {}): ConfirmAnswer => ({ action: 'accept', values });

// The accountant can change sales orders but not contacts (Odoo refuses that itself, BR-03).
const ORDER_WRITES = parseWrites({ models: { 'sale.order': { fields: ['client_order_ref'], display: ['partner_id', 'amount_total'] } } });
const d = targets.length ? describe.each(targets.map((t) => [t.major, t] as const)) : describe.skip.each([[0, null as never]]);

d('Odoo %i writes', (major, { coreFor, direct, keys }) => {
  // Odoo 18 keys are ordinary keys; on Odoo 20 the seeded keys are read-only except accountant_rw.
  const writer = major >= 20 ? 'accountant_rw' : 'accountant';

  it('a confirmed write changes the record and leaves a chatter note by the user', async () => {
    const core = await coreFor(writer, { writes: ORDER_WRITES });
    expect(core.writesEnabled).toBe(true);
    const [order] = (await direct('admin', 'sale.order', 'search_read', { domain: [], fields: ['id', 'name'], order: 'id', limit: 1 })) as { id: number; name: string }[];
    const ref = `OCM-${Date.now()}`;
    const p = person(accept());
    const out = await core.execute(`return await odoo.write('sale.order', [${order.id}], { client_order_ref: ${JSON.stringify(ref)} })`, p);
    expect(out.ok).toBe(true);
    expect(p.asked[0].message).toContain(order.name);
    expect(p.asked[0].message).toContain(`→ "${ref}"`);
    expect(out.writes).toMatchObject({ status: 'done', changes: [{ status: 'done', chatter: 'posted' }] });
    const [after] = (await direct('admin', 'sale.order', 'read', { ids: [order.id], fields: ['client_order_ref'] })) as { client_order_ref: string }[];
    expect(after.client_order_ref).toBe(ref);
    const [note] = (await direct('admin', 'mail.message', 'search_read', {
      domain: [['model', '=', 'sale.order'], ['res_id', '=', order.id]], fields: ['body', 'author_id', 'message_type'], order: 'id desc', limit: 1,
    })) as { body: string; author_id: [number, string]; message_type: string }[];
    expect(note.body).toMatch(/AI assistant|trợ lý AI/);
    expect(note.message_type).toBe('comment');
    expect(note.author_id[1]).toBe('Trần Thị Kế');
  });

  // Company settings: only system administrators may write them (contacts are no longer a safe
  // example once CRM is installed, which lets salespeople edit contacts).
  it('BR-03: Odoo refuses a write the user has no right to, even when the allowlist allows it', async () => {
    const core = await coreFor(writer, { writes: parseWrites({ models: { 'res.company': { fields: ['phone'] } } }) });
    const out = await core.execute(`return await odoo.write('res.company', [1], { phone: '000' })`, person(accept()));
    expect(out.writes?.status).toBe('partial');
    expect(out.writes?.changes[0]).toMatchObject({ status: 'error', error: { name: 'AccessError' } });
  });

  it('a declined write changes nothing', async () => {
    const core = await coreFor(writer, { writes: ORDER_WRITES });
    const [order] = (await direct('admin', 'sale.order', 'search_read', { domain: [], fields: ['id', 'client_order_ref'], order: 'id', limit: 1 })) as { id: number; client_order_ref: string | false }[];
    const out = await core.execute(`return await odoo.write('sale.order', [${order.id}], { client_order_ref: 'SHOULD-NOT-BE-WRITTEN' })`, person({ action: 'decline' }));
    expect(out.writes?.status).toBe('declined');
    const [after] = (await direct('admin', 'sale.order', 'read', { ids: [order.id], fields: ['client_order_ref'] })) as { client_order_ref: string | false }[];
    expect(after.client_order_ref).toBe(order.client_order_ref);
  });

  // Q-16: CRM and Project are seeded (scripts/seed.sh); the example allowlist is used as shipped.
  const rw = (login: string) => (major >= 20 ? `${login}_rw` : login);
  /** Direct write / create as a user, for test setup: Odoo 18 takes vals positionally, JSON-2 by name. */
  const directWrite = (login: string, model: string, id: number, vals: Record<string, unknown>) =>
    major >= 20 ? direct(login, model, 'write', { ids: [id], vals }) : direct(login, model, 'write', { ids: [id] }, [vals]);
  const directCreate = async (login: string, model: string, vals: Record<string, unknown>): Promise<number> => {
    const out = major >= 20 ? await direct(login, model, 'create', { vals_list: [vals] }) : await direct(login, model, 'create', {}, [[vals]]);
    return Array.isArray(out) ? (out as number[])[0] : (out as number);
  };
  /** Puts the seeded record back in its first stage; returns it with the first two stages. */
  const stageMove = async (model: 'crm.lead' | 'project.task', login: string, name: string) => {
    const [rec] = (await direct('admin', model, 'search_read', { domain: [['name', '=', name]], fields: ['id', model === 'project.task' ? 'project_id' : 'stage_id'], limit: 1 })) as { id: number; project_id?: [number, string] }[];
    expect(rec, `${name} is seeded`).toBeTruthy();
    const stages = (await direct('admin', model === 'crm.lead' ? 'crm.stage' : 'project.task.type', 'search_read', {
      domain: model === 'crm.lead' ? [] : [['project_ids', 'in', [rec.project_id![0]]]], fields: ['id', 'name'], order: 'sequence, id', limit: 2,
    })) as { id: number; name: string }[];
    await directWrite(rw(login), model, rec.id, { stage_id: stages[0].id });
    return { id: rec.id, from: stages[0], to: stages[1] };
  };

  it('AC-24: a salesperson moves an opportunity to the next stage; the dialog shows stage names, old → new', async () => {
    const { id, from, to } = await stageMove('crm.lead', 'sales_own', 'OCM Lắp đặt kho');
    const core = await coreFor(rw('sales_own'), { writes: EXAMPLE });
    const p = person(accept());
    const out = await core.execute(`return await odoo.write('crm.lead', [${id}], { stage_id: ${to.id} })`, p);
    expect(out.ok).toBe(true);
    expect(p.asked[0].message).toContain(`${from.name} → ${to.name}`);
    expect(out.writes).toMatchObject({ status: 'done', changes: [{ status: 'done', chatter: 'posted' }] });
    const [after] = (await direct('admin', 'crm.lead', 'read', { ids: [id], fields: ['stage_id'] })) as { stage_id: [number, string] }[];
    expect(after.stage_id[0]).toBe(to.id);
  });

  it('AC-33: a project member moves a task to the next stage', async () => {
    const { id, from, to } = await stageMove('project.task', 'project_user', 'OCM Lắp máy chủ');
    const core = await coreFor(rw('project_user'), { writes: EXAMPLE });
    const p = person(accept());
    const out = await core.execute(`return await odoo.write('project.task', [${id}], { stage_id: ${to.id} })`, p);
    expect(out.ok).toBe(true);
    expect(p.asked[0].message).toContain(`${from.name} → ${to.name}`);
    expect(out.writes).toMatchObject({ status: 'done', changes: [{ status: 'done' }] });
    const [after] = (await direct('admin', 'project.task', 'read', { ids: [id], fields: ['stage_id'] })) as { stage_id: [number, string] }[];
    expect(after.stage_id[0]).toBe(to.id);
  });

  it('crm.lead.action_set_lost with an existing lost reason: the dialog names the reason; the lead is lost', async () => {
    const [reason] = (await direct('admin', 'crm.lost.reason', 'search_read', { domain: [], fields: ['id', 'name'], limit: 1 })) as { id: number; name: string }[];
    expect(reason, 'a lost reason exists').toBeTruthy();
    const id = await directCreate(rw('sales_own'), 'crm.lead', { name: `OCM thua ${Date.now()}`, type: 'opportunity' });
    const core = await coreFor(rw('sales_own'), { writes: EXAMPLE });
    const p = person(accept());
    const out = await core.execute(`return await odoo.action('crm.lead', 'action_set_lost', [${id}], { lost_reason_id: ${reason.id} })`, p);
    expect(p.asked[0].message).toContain(reason.name);
    expect(out.writes).toMatchObject({ status: 'done', changes: [{ status: 'done' }] });
    const [after] = (await direct('admin', 'crm.lead', 'search_read', { domain: [['id', '=', id], ['active', 'in', [true, false]]], fields: ['active', 'lost_reason_id'] })) as { active: boolean; lost_reason_id: [number, string] }[];
    expect(after).toMatchObject({ active: false, lost_reason_id: [reason.id, expect.any(String)] });
  });

  it.runIf(major >= 20)('AC-31: allowlist with a read-only key → writes off, spec says why, reads still work', async () => {
    const core = await coreFor('accountant', { writes: ORDER_WRITES });
    expect(core.writesOff).toBe('read-only-key');
    const s = await core.search(`return spec.writes`);
    expect(s.result).toMatchObject({ enabled: false, reason: expect.stringContaining('read-only') });
    const out = await core.execute(`return await odoo.write('sale.order', [1], { client_order_ref: 'x' })`, person(accept()));
    expect(out.error?.name).toBe('ReadOnlyError');
    const read = await core.execute(`return await odoo.searchCount('sale.order', [])`);
    expect(read.ok).toBe(true);
    void keys;
  });
});

// ---------------------------------------------------------------------------------------------

interface MlaKeys {
  url: string;
  db: string;
  type_id: number;
  users: Record<'requester' | 'approver' | 'outsider' | 'admin', { login: string; uid: number; key: string }>;
}
const MLA_FILE = fileURLToPath(new URL('../odoo/.mla-keys.json', import.meta.url));
const mla: MlaKeys | null = existsSync(MLA_FILE) ? (JSON.parse(readFileSync(MLA_FILE, 'utf8')) as MlaKeys) : null;
const EXAMPLE = loadWrites(fileURLToPath(new URL('../../writes.example.json', import.meta.url)))!;

describe.skipIf(!mla)('Odoo 18 approvals through the assistant (ocm_mla)', () => {
  const k = mla!;
  const configFor = (role: keyof MlaKeys['users'], overrides: Partial<Config> = {}): Config => ({
    url: k.url, db: k.db, login: k.users[role].login, apiKey: k.users[role].key, limits: DEFAULT_LIMITS, hidden: DEFAULT_HIDDEN,
    logFile: join(mkdtempSync(join(tmpdir(), 'ocm-it-write-audit-')), 'audit.jsonl'), logDomains: false, specCacheDir: null, specTtlMs: 3_600_000, writes: EXAMPLE, ...overrides,
  });
  const coreFor = async (role: keyof MlaKeys['users'], overrides: Partial<Config> = {}) => {
    const core = new CodeModeCore(configFor(role, overrides));
    await core.init();
    return core;
  };
  const direct = async (role: keyof MlaKeys['users'], model: string, method: string, params: CallParams = {}) => {
    const c = configFor(role);
    const client = new OdooClient(c.url, c.db, c.login, c.apiKey);
    await client.version();
    await client.authenticate();
    return client.call(model, method, params);
  };
  /** Every request this file creates; those still pending at the end are withdrawn. */
  const created: number[] = [];
  /** Fresh requests by the requester, submitted, so each test starts from "pending". */
  const newRequests = async (amounts: number[]): Promise<number[]> => {
    // Odoo 18 create() takes its list positionally; `ids` is the client's first positional slot.
    const ids = (await direct('requester', 'mla.request', 'create', {
      ids: amounts.map((amount, i) => ({ title: `OCM test ${Date.now()}-${i}`, amount, type_id: k.type_id })) as never,
    })) as number[];
    created.push(...ids);
    await direct('requester', 'mla.request', 'action_approval_submit', { ids });
    return ids;
  };
  // Leave no pending requests behind: a later manual test would otherwise see them in the
  // approver's queue (G-05). Withdrawn requests go back to draft.
  afterAll(async () => {
    if (!created.length) return;
    const rows = (await direct('admin', 'mla.request', 'read', { ids: created, fields: ['approval_state'] })) as { id: number; approval_state: string }[];
    const pending = rows.filter((r) => r.approval_state === 'pending').map((r) => r.id);
    if (pending.length) await direct('requester', 'mla.request', 'action_approval_cancel', { ids: pending });
  });
  const states = async (ids: number[]) =>
    ((await direct('admin', 'mla.request', 'read', { ids, fields: ['approval_state'] })) as { id: number; approval_state: string }[])
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
      .map((r) => r.approval_state);

  it('AC-21: approve 2 and reject 1 in one dialog; the edited reason reaches Odoo; chatter names the approver', async () => {
    const ids = await newRequests([4_000_000, 2_500_000, 45_000_000]);
    expect(await states(ids)).toEqual(['pending', 'pending', 'pending']);
    const core = await coreFor('approver');
    const p = person((req) => accept({ [req.fields[0].key]: 'Thiếu hóa đơn VAT bản gốc' }));
    const out = await core.execute(`
      const pending = await odoo.searchRead('mla.request', [['id', 'in', ${JSON.stringify(ids)}], ['approval_state', '=', 'pending']], { fields: ['amount'] });
      const small = pending.filter(r => r.amount < 5000000).map(r => r.id);
      const big = pending.filter(r => r.amount >= 5000000).map(r => r.id);
      await odoo.action('mla.request', 'action_approval_approve', small);
      await odoo.action('mla.request', 'action_approval_reject', big, { reason: 'Thiếu hóa đơn VAT' });
      return { small, big };`, p);
    expect(out.ok).toBe(true);
    expect(p.asked).toHaveLength(1);
    const { message, fields } = p.asked[0];
    expect(message.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(3);
    expect(message).toContain('Trần Văn Đề Nghị');
    expect(message).toMatch(/45[.,]000[.,]000/);
    expect(fields).toHaveLength(1);
    expect(fields[0].default).toBe('Thiếu hóa đơn VAT');
    expect(out.writes?.status).toBe('done');
    expect(await states(ids)).toEqual(['approved', 'approved', 'rejected']);

    const steps = (await direct('admin', 'mla.approval.step', 'search_read', { domain: [['res_id', '=', ids[2]], ['res_model', '=', 'mla.request'], ['state', '=', 'rejected']], fields: ['reason'] })) as { reason: string }[];
    expect(steps.map((s) => s.reason)).toContain('Thiếu hóa đơn VAT bản gốc');
    const notes = (await direct('admin', 'mail.message', 'search_read', { domain: [['model', '=', 'mla.request'], ['res_id', '=', ids[0]]], fields: ['body', 'author_id'] })) as { body: string; author_id: [number, string] }[];
    expect(notes.some((n) => /AI assistant|trợ lý AI/.test(n.body) && n.author_id[1] === 'Nguyễn Thị Duyệt')).toBe(true);
  });

  it('AC-22: declined in the dialog → no request changes', async () => {
    const ids = await newRequests([1_000_000, 2_000_000]);
    const core = await coreFor('approver');
    const out = await core.execute(`await odoo.action('mla.request', 'action_approval_approve', ${JSON.stringify(ids)})`, person({ action: 'decline' }));
    expect(out.writes?.status).toBe('declined');
    expect(out.writes?.message).toMatch(/Do not send these changes again/);
    expect(await states(ids)).toEqual(['pending', 'pending']);
  });

  it('AC-23: not the user\'s turn → the dialog still shows, Odoo refuses, the rest of the batch does not run', async () => {
    const ids = await newRequests([1_000_000, 2_000_000]);
    const core = await coreFor('outsider');
    const p = person(accept());
    const out = await core.execute(`await odoo.action('mla.request', 'action_approval_approve', ${JSON.stringify(ids)})`, p);
    // Read access and write access are independent. An unreadable preview blocks all writes;
    // otherwise Odoo still rejects an action for which the person has no authority.
    if (out.writes?.status === 'not_run') {
      expect(p.asked).toHaveLength(0);
      expect(out.writes.changes.map((c) => c.status)).toEqual(['not_run', 'not_run']);
    } else {
      expect(p.asked).toHaveLength(1);
      expect(out.writes?.status).toBe('partial');
      expect(out.writes?.changes.map((c) => c.status)).toEqual(['error', 'not_run']);
      expect(['UserError', 'AccessError']).toContain(out.writes?.changes[0].error?.name);
    }
    expect(await states(ids)).toEqual(['pending', 'pending']);
  });

  it('AC-29: the audit log records choices and outcomes without values, reasons or the key', async () => {
    const logFile = join(mkdtempSync(join(tmpdir(), 'ocm-it-audit-')), 'audit.jsonl');
    const ids = await newRequests([1_000_000, 60_000_000]);
    const core = await coreFor('approver', { logFile });
    await core.execute(`
      await odoo.action('mla.request', 'action_approval_approve', [${ids[0]}]);
      await odoo.action('mla.request', 'action_approval_reject', [${ids[1]}], { reason: 'Lý do riêng tư ABC' });`, person((req) => accept({ [req.fields[0].key]: 'Lý do riêng tư ABC' })));
    const text = readFileSync(logFile, 'utf8');
    const entry = JSON.parse(text.trim().split('\n').at(-1)!);
    expect(entry.writes).toEqual({
      choice: 'accepted',
      changes: [
        { model: 'mla.request', op: 'action_approval_approve', id: ids[0], status: 'done', chatter: 'posted' },
        { model: 'mla.request', op: 'action_approval_reject', id: ids[1], status: 'done', chatter: 'posted' },
      ],
    });
    expect(text).not.toContain('riêng tư');
    expect(text).not.toContain(k.users.approver.key);
  });
});
