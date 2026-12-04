import type { Config } from '../../src/config.js';
import { DEFAULT_HIDDEN, DEFAULT_LIMITS } from '../../src/config.js';
import { CodeModeCore } from '../../src/core.js';
import { OdooClient } from '../../src/odoo-client.js';

export const API_KEY = 'fake-api-key-0123456789abcdef';

export interface FakeCall {
  service: string;
  method: string;
  model?: string;
  modelMethod?: string;
  kwargs?: Record<string, unknown>;
}

type Row = Record<string, unknown> & { id: number };

/** Minimal in-memory Odoo 18 speaking /jsonrpc, enough for the policy and sandbox tests. */
export class FakeOdoo {
  calls: FakeCall[] = [];
  version = [18, 0, 0, 'final', 0, ''];
  tables: Record<string, Row[]> = {
    'res.partner': Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, name: `Partner ${i + 1}`, customer_rank: i % 3, bank_ids: [] })),
    'sale.order': [
      { id: 1, name: 'S00001', partner_id: [1, 'Partner 1'], amount_total: 100, state: 'sale' },
      { id: 2, name: 'S00002', partner_id: [2, 'Partner 2'], amount_total: 250, state: 'draft' },
    ],
  };
  fields: Record<string, Record<string, Record<string, unknown>>> = {
    'res.partner': {
      id: { type: 'integer', string: 'ID', store: true },
      name: { type: 'char', string: 'Name', store: true, required: true },
      customer_rank: { type: 'integer', string: 'Customer Rank', store: true },
      image_1920: { type: 'binary', string: 'Image', store: true },
      bank_ids: { type: 'one2many', string: 'Banks', relation: 'res.partner.bank', store: true },
      parent_id: { type: 'many2one', string: 'Parent', relation: 'res.partner', store: true },
    },
    'sale.order': {
      id: { type: 'integer', string: 'ID', store: true },
      name: { type: 'char', string: 'Order Reference', store: true },
      partner_id: { type: 'many2one', string: 'Customer', relation: 'res.partner', store: true },
      amount_total: { type: 'monetary', string: 'Total', store: true },
      note: { type: 'html', string: 'Terms', store: true },
      is_late: { type: 'boolean', string: 'Late', store: false },
      state: { type: 'selection', string: 'Status', store: true, selection: [['draft', 'Quotation'], ['sale', 'Sales Order']] },
    },
    'res.partner.bank': {
      acc_number: { type: 'char', string: 'Account Number', store: true },
    },
  };
  userTz: string | false = 'Asia/Ho_Chi_Minh';
  /** Each call answers after this many ms (to test timeouts while waiting on Odoo). */
  delayMs = 0;

  /** Abort signals of every request, to check that runs drop their pending calls. */
  signals: (AbortSignal | undefined)[] = [];
  /** When set, answers with this text instead of JSON-RPC (a proxy page). */
  rawAnswer: string | null = null;

  fetch: typeof fetch = async (_url, init) => {
    if (this.rawAnswer !== null) return new Response(this.rawAnswer, { status: 200, headers: { 'content-type': 'text/html' } });
    const body = JSON.parse(String(init?.body));
    this.signals.push(init?.signal ?? undefined);
    const { service, method, args } = body.params;
    const call: FakeCall = { service, method };
    this.calls.push(call);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    try {
      const result = this.dispatch(service, method, args, call);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    } catch (err) {
      const e = err as Error;
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        error: { code: 200, message: 'Odoo Server Error', data: { name: `odoo.exceptions.${e.name}`, message: e.message, debug: `Traceback (most recent call last):\n  secret internals ${API_KEY}` } },
      }));
    }
  };

  private dispatch(service: string, method: string, args: unknown[], call: FakeCall): unknown {
    if (service === 'common' && method === 'version') {
      return { server_version: `${this.version[0]}.0`, server_version_info: this.version };
    }
    if (service === 'common' && method === 'authenticate') {
      return args[2] === API_KEY ? 7 : false;
    }
    const [, , key, model, modelMethod, , kwargs] = args as [string, number, string, string, string, unknown[], Record<string, unknown>];
    if (key !== API_KEY) throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
    call.model = model;
    call.modelMethod = modelMethod;
    call.kwargs = kwargs;
    const ctx = (kwargs?.context ?? {}) as { allowed_company_ids?: number[] };
    if (ctx.allowed_company_ids?.some((id) => ![1, 2].includes(id))) {
      throw Object.assign(new Error('Access to unauthorized or invalid companies.'), { name: 'AccessError' });
    }
    if (model === 'res.users' && modelMethod === 'read') {
      return [{ id: 7, name: 'Demo User', lang: 'vi_VN', tz: this.userTz, company_ids: [1, 2], company_id: [1, 'Company A'] }];
    }
    if (model === 'res.company' && modelMethod === 'read') return [{ id: 1, name: 'Company A' }, { id: 2, name: 'Company B' }];
    if (model === 'ir.model' && modelMethod === 'get_available_models') {
      return Object.keys(this.fields).map((m) => ({ model: m, display_name: m }));
    }
    if (modelMethod === 'fields_get') return this.fields[model];
    if (modelMethod === 'write' || modelMethod === 'unlink') return true;
    if (JSON.stringify(kwargs?.domain ?? []).includes('"boom"')) {
      throw Object.assign(new Error('Boom from Odoo'), { name: 'UserError' });
    }
    const rows = this.tables[model] ?? [];
    const limit = (kwargs.limit as number) || rows.length;
    const pick = (r: Row) => {
      const fields = kwargs.fields as string[] | undefined;
      return fields?.length ? Object.fromEntries([['id', r.id], ...fields.map((f) => [f, r[f]])]) : r;
    };
    switch (modelMethod) {
      case 'search_read': return rows.slice(0, limit).map(pick);
      case 'search': return rows.slice(0, limit).map((r) => r.id);
      case 'search_count': return rows.length;
      case 'read': return rows.filter((r) => (kwargs.ids as number[]).includes(r.id)).map(pick);
      case 'read_group': return [{ state: 'sale', amount_total: 100, __count: 1 }, { state: 'draft', amount_total: 250, __count: 1 }];
      case 'name_search': return rows.slice(0, limit).map((r) => [r.id, r.name]);
      default: throw Object.assign(new Error(`method ${modelMethod} not in fake`), { name: 'UserError' });
    }
  }

  /** Calls that reached execute_kw for a model method (ignoring startup and spec calls). */
  modelCalls(): FakeCall[] {
    return this.calls.filter((c) => c.method === 'execute_kw' && c.model !== 'ir.model' && c.modelMethod !== 'fields_get' && c.model !== 'res.users' && c.model !== 'res.company');
  }
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    url: 'http://odoo.test',
    db: 'test',
    login: 'demo',
    apiKey: API_KEY,
    limits: { ...DEFAULT_LIMITS, timeoutMs: 5_000 },
    hidden: DEFAULT_HIDDEN,
    logFile: null,
    logDomains: false,
    specCacheDir: null,
    specTtlMs: 3_600_000,
    ...overrides,
  };
}

export async function makeCore(fake = new FakeOdoo(), overrides: Partial<Config> = {}): Promise<{ core: CodeModeCore; fake: FakeOdoo; config: Config }> {
  const config = testConfig(overrides);
  const client = new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch);
  const core = new CodeModeCore(config, client);
  await core.init();
  return { core, fake, config };
}
