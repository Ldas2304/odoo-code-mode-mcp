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

/** Methods that take a recordset (ids) in Odoo, as opposed to @api.model methods. */
const RECORD_METHODS = new Set(['read', 'write', 'unlink']);
export const RO_KEY_20 = `ro_${'ab'.repeat(20)}_oak`;

/**
 * Minimal in-memory Odoo, enough for the policy and sandbox tests: Odoo 18 speaking /jsonrpc,
 * or Odoo 20 (`version = [20, ...]`) speaking /json/2.
 */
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
      amount_total: { type: 'monetary', string: 'Total', store: true, aggregator: 'sum' },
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

  /** The API key the fake accepts. Odoo 20 tests use a read-only one ("ro_..._oak"). */
  apiKey = API_KEY;

  fetch: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/json/version') {
      // Odoo 19+ only (addons/rpc); Odoo 18 answers 404
      if (Number(this.version[0]) < 19) return new Response('Not Found', { status: 404 });
      return new Response(JSON.stringify({ version_info: this.version, version: `${this.version[0]}.0` }));
    }
    if (this.rawAnswer !== null) return new Response(this.rawAnswer, { status: 200, headers: { 'content-type': 'text/html' } });
    this.signals.push(init?.signal ?? undefined);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (path.startsWith('/json/2/')) return this.json2(path, init);
    const body = JSON.parse(String(init?.body));
    const { service, method, args } = body.params;
    const call: FakeCall = { service, method };
    this.calls.push(call);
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

  /** Odoo 20 JSON-2: POST /json/2/<model>/<method>, bearer key, named parameters. */
  private json2(path: string, init: RequestInit | undefined): Response {
    const [, , , model, modelMethod] = path.split('/');
    const headers = init?.headers as Record<string, string>;
    const params = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const call: FakeCall = { service: 'json2', method: 'execute_kw', model, modelMethod, kwargs: params };
    this.calls.push(call);
    const error = (status: number, name: string, message: string) =>
      new Response(JSON.stringify({ name, message, arguments: [message], context: {}, debug: `Traceback\n  secret internals ${this.apiKey}` }), { status });
    if (headers.Authorization !== `bearer ${this.apiKey}`) return error(401, 'werkzeug.exceptions.Unauthorized', 'Invalid apikey');
    try {
      if (model === 'res.users' && modelMethod === 'context_get') return new Response(JSON.stringify({ uid: 7, tz: this.userTz, lang: 'vi_VN' }));
      if (modelMethod === 'read_group') throw Object.assign(new Error('read_group() got an unexpected keyword argument \'fields\''), { name: 'TypeError' });
      if (modelMethod === 'name_search' && 'args' in params) throw Object.assign(new Error('name_search() got an unexpected keyword argument \'args\''), { name: 'TypeError' });
      if (modelMethod === 'formatted_read_group') return new Response(JSON.stringify(this.formattedReadGroup(model, params)));
      return new Response(JSON.stringify(this.model(model, modelMethod, params)));
    } catch (err) {
      const e = err as Error;
      const status = e.name === 'AccessError' ? 403 : e.name === 'UserError' ? 422 : 500;
      return error(status, e.name === 'TypeError' ? 'builtins.TypeError' : `odoo.exceptions.${e.name}`, e.message);
    }
  }

  /** Enough of formatted_read_group (addons/web/models/models.py @20) for one groupby. */
  private formattedReadGroup(model: string, params: Record<string, unknown>): Record<string, unknown>[] {
    const groupby = params.groupby as string[];
    const aggregates = params.aggregates as string[];
    for (const a of aggregates) {
      if (a !== '__count' && !a.includes(':')) throw Object.assign(new Error(`Aggregate method is mandatory for '${a}'`), { name: 'ValueError' });
    }
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const row of this.tables[model] ?? []) {
      const key = JSON.stringify(groupby.map((g) => row[g.split(':')[0]]));
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups].map(([key, rows]) => {
      const values = JSON.parse(key) as unknown[];
      const out: Record<string, unknown> = {};
      groupby.forEach((g, i) => (out[g] = g.includes(':') ? [`${values[i]}-01 00:00:00`, `label ${values[i]}`] : values[i]));
      out.__extra_domain = groupby.map((g, i) => [g.split(':')[0], '=', Array.isArray(values[i]) ? values[i][0] : values[i]]);
      for (const a of aggregates) {
        const [f, fn] = a.split(':');
        out[a] = a === '__count' ? rows.length : fn === 'sum' ? rows.reduce((s, r) => s + Number(r[f] ?? 0), 0) : null;
      }
      return out;
    });
  }

  private dispatch(service: string, method: string, args: unknown[], call: FakeCall): unknown {
    if (service === 'common' && method === 'version') {
      return { server_version: `${this.version[0]}.0`, server_version_info: this.version };
    }
    if (service === 'common' && method === 'authenticate') {
      return args[2] === this.apiKey ? 7 : false;
    }
    const [, , key, model, modelMethod, positional, kw] = args as [string, number, string, string, string, unknown[], Record<string, unknown>];
    if (key !== this.apiKey) throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
    // like odoo/api.py call_kw @18: record methods take the ids as the first positional argument
    if ('ids' in (kw ?? {})) throw Object.assign(new Error(`${modelMethod}() got an unexpected keyword argument 'ids'`), { name: 'TypeError' });
    if (RECORD_METHODS.has(modelMethod) && !Array.isArray(positional?.[0])) throw Object.assign(new Error('tuple index out of range'), { name: 'IndexError' });
    const kwargs = RECORD_METHODS.has(modelMethod) ? { ...kw, ids: positional[0] } : kw;
    call.model = model;
    call.modelMethod = modelMethod;
    call.kwargs = kwargs;
    return this.model(model, modelMethod, kwargs);
  }

  private model(model: string, modelMethod: string, kwargs: Record<string, unknown>): unknown {
    const ctx = (kwargs?.context ?? {}) as { allowed_company_ids?: number[] };
    if (ctx.allowed_company_ids?.some((id) => ![1, 2].includes(id))) {
      throw Object.assign(new Error('Access to unauthorized or invalid companies.'), { name: 'AccessError' });
    }
    if (model === 'res.users' && modelMethod === 'read') {
      return [{ id: 7, login: 'demo', name: 'Demo User', lang: 'vi_VN', tz: this.userTz, company_ids: [1, 2], company_id: [1, 'Company A'] }];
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

/** A fake Odoo 20 with a read-only key. */
export function fake20(): FakeOdoo {
  const fake = new FakeOdoo();
  fake.version = [20, 0, 0, 'final', 0, ''];
  fake.apiKey = RO_KEY_20;
  return fake;
}

export async function makeCore(fake = new FakeOdoo(), overrides: Partial<Config> = {}): Promise<{ core: CodeModeCore; fake: FakeOdoo; config: Config }> {
  const config = testConfig({ apiKey: fake.apiKey, ...overrides });
  const client = new OdooClient(config.url, config.db, config.login, config.apiKey, fake.fetch);
  const core = new CodeModeCore(config, client);
  await core.init();
  return { core, fake, config };
}
