import type { HiddenList, Limits } from './config.js';
import { prepareCall } from './dialect.js';
import { CodeModeError, hiddenError, LimitError, readOnlyError } from './errors.js';
import type { OdooClient, OdooContext } from './odoo-client.js';
import { isHiddenField, isHiddenModel, type ModelSpec, READ_METHODS, type UserInfo } from './spec.js';

/**
 * Positional parameters of each allowed method, as in odoo/models.py (Odoo 18). Scripts use
 * these names on every version; dialect.ts maps them for Odoo 20.
 */
const SIGNATURES: Record<string, string[]> = {
  search: ['domain', 'offset', 'limit', 'order'],
  search_read: ['domain', 'fields', 'offset', 'limit', 'order'],
  search_count: ['domain', 'limit'],
  read: ['ids', 'fields', 'load'],
  read_group: ['domain', 'fields', 'groupby', 'offset', 'limit', 'orderby', 'lazy'],
  fields_get: ['allfields', 'attributes'],
  name_search: ['name', 'args', 'operator', 'limit'],
};
/** Field types left out when the script does not list fields: large or slow to compute. */
const NOT_BY_DEFAULT = new Set(['binary', 'html']);
const LIMITED = new Set(['search', 'search_read', 'read_group', 'name_search']);
const ALLOWED_CONTEXT_KEYS = new Set(['allowed_company_ids', 'active_test']);

function isEmptyFieldList(v: unknown): boolean {
  return v === undefined || v === null || v === false || (Array.isArray(v) && v.length === 0);
}

export interface QueryLogEntry {
  model: string;
  method: string;
  domain?: unknown;
  fields?: unknown;
  groupby?: unknown;
  limit?: number;
  rows?: number;
  truncated?: boolean;
  ms: number;
  error?: string;
}

export interface RunStats {
  calls: number;
  rows: number;
  queries: QueryLogEntry[];
  /** Set when a run-wide limit is hit: every later call fails and the run is reported as failed. */
  aborted: LimitError | null;
}

export function newRunStats(): RunStats {
  return { calls: 0, rows: 0, queries: [], aborted: null };
}

/**
 * Applies BR-05 (read-only), BR-06 (row limits), BR-09 (company context) and BR-10
 * (hidden list) to every call coming from the sandbox, then forwards it to Odoo.
 */
export class ReadOnlyPolicy {
  readonly models: Map<string, ModelSpec>;

  constructor(
    private readonly client: OdooClient,
    private readonly user: UserInfo,
    models: ModelSpec[],
    private readonly hidden: HiddenList,
    private readonly limits: Limits,
    /** Aborted when the run ends, so Odoo requests still in flight are dropped. */
    private readonly signal?: AbortSignal,
    /** Called when a model is missing from the spec: it may be newer than the spec. */
    private readonly onUnknownModel?: () => void,
    /** Writes are on: blocked write methods point to odoo.write / odoo.action. */
    private readonly writesOn = false,
  ) {
    this.models = new Map(models.map((m) => [m.model, m]));
  }

  async call(stats: RunStats, model: unknown, method: unknown, args: unknown = [], kwargs: unknown = {}): Promise<unknown> {
    if (stats.aborted) throw stats.aborted;
    if (typeof model !== 'string' || typeof method !== 'string') {
      throw new CodeModeError('TypeError', 'odoo.call(model, method, args, kwargs): model and method must be strings');
    }
    if (!(READ_METHODS as readonly string[]).includes(method)) throw readOnlyError(model, method, this.writesOn);
    if (isHiddenModel(this.hidden, model)) throw hiddenError(`Model ${model}`);
    const spec = this.models.get(model);
    if (!spec) {
      this.onUnknownModel?.();
      throw new CodeModeError('AccessError', `Model ${model} does not exist or you are not allowed to read it. Use the search tool to find model names.`);
    }
    if (!Array.isArray(args)) throw new CodeModeError('TypeError', 'args must be an array');
    if (kwargs === null || typeof kwargs !== 'object' || Array.isArray(kwargs)) {
      throw new CodeModeError('TypeError', 'kwargs must be an object');
    }

    stats.calls += 1;
    if (stats.calls > this.limits.maxRpc) {
      stats.aborted = new LimitError(`Run stopped: more than ${this.limits.maxRpc} Odoo calls in one execute. Use read_group or fewer, larger queries.`);
      throw stats.aborted;
    }

    const params = this.normalize(method, args, kwargs as Record<string, unknown>);
    const { context, ...callKwargs } = params;
    callKwargs.context = this.context(context);
    const defaultFields = this.checkHidden(spec, method, callKwargs);
    const { limit, capped } = this.applyLimit(method, callKwargs);

    const entry: QueryLogEntry = { model, method, ms: 0 };
    if (callKwargs.domain !== undefined) entry.domain = callKwargs.domain;
    if (callKwargs.args !== undefined) entry.domain = callKwargs.args;
    // Token saving: the filled-in list can be 100+ names; say what it is instead.
    if (callKwargs.fields !== undefined) entry.fields = defaultFields ? '(stored fields)' : callKwargs.fields;
    if (callKwargs.groupby !== undefined) entry.groupby = callKwargs.groupby;
    if (limit !== undefined) entry.limit = limit;
    stats.queries.push(entry);

    const started = Date.now();
    let result: unknown;
    try {
      if (this.signal?.aborted) throw new LimitError('Run stopped');
      const prepared = prepareCall(this.client.major, spec, method, callKwargs);
      result = await this.client.call(model, prepared.method, prepared.params, this.signal);
      if (prepared.reshape) result = prepared.reshape(result);
    } catch (err) {
      entry.ms = Date.now() - started;
      entry.error = `${(err as Error).name}: ${(err as Error).message}`;
      throw err;
    }
    entry.ms = Date.now() - started;

    if (method === 'fields_get' && result && typeof result === 'object') {
      for (const name of Object.keys(result)) {
        if (!(name in spec.fields)) delete (result as Record<string, unknown>)[name];
      }
    }
    if (Array.isArray(result)) {
      entry.rows = result.length;
      if (limit !== undefined && result.length >= limit && capped) entry.truncated = true;
      stats.rows += result.length;
      if (stats.rows > this.limits.maxTotalRows) {
        stats.aborted = new LimitError(`Run stopped: more than ${this.limits.maxTotalRows} rows read in one execute. Aggregate with read_group or search_count instead of reading rows.`);
        throw stats.aborted;
      }
    } else if (typeof result === 'number') {
      entry.rows = 1;
    }
    return result;
  }

  /** Maps positional args onto named parameters so limits and checks apply uniformly. */
  private normalize(method: string, args: unknown[], kwargs: Record<string, unknown>): Record<string, unknown> {
    const names = SIGNATURES[method];
    if (args.length > names.length) {
      throw new CodeModeError('TypeError', `${method} takes at most ${names.length} positional arguments (${names.join(', ')})`);
    }
    const out: Record<string, unknown> = {};
    args.forEach((value, i) => (out[names[i]] = value));
    for (const [key, value] of Object.entries(kwargs)) {
      if (key !== 'context' && !names.includes(key)) {
        throw new CodeModeError('TypeError', `${method} has no parameter "${key}". Parameters: ${names.join(', ')}`);
      }
      if (key in out) throw new CodeModeError('TypeError', `${method}: "${key}" given twice`);
      out[key] = value;
    }
    if (method === 'read' && Array.isArray(out.ids) && out.ids.length > this.limits.maxLimit) {
      throw new CodeModeError('LimitError', `read accepts at most ${this.limits.maxLimit} ids per call`);
    }
    if (['search', 'search_read', 'search_count', 'read_group'].includes(method) && out.domain === undefined) {
      out.domain = [];
    }
    const isNameList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
    for (const key of ['fields', 'allfields']) {
      if (!isEmptyFieldList(out[key]) && !isNameList(out[key])) {
        throw new CodeModeError('TypeError', `${method}: ${key} must be a list of field names`);
      }
    }
    if (out.groupby !== undefined && typeof out.groupby !== 'string' && !isNameList(out.groupby)) {
      throw new CodeModeError('TypeError', `${method}: groupby must be a field name or a list of them`);
    }
    if (method === 'read_group') {
      if (isEmptyFieldList(out.fields)) out.fields = [];
      if (out.groupby === undefined) throw new CodeModeError('TypeError', 'read_group needs groupby');
    }
    return out;
  }

  /** BR-09: user context; the script may only narrow companies and toggle active_test. */
  private context(requested: unknown): OdooContext {
    const ctx: OdooContext = {
      lang: this.user.lang,
      tz: this.user.tz,
      allowed_company_ids: this.user.companies.map((c) => c.id),
    };
    if (requested === undefined) return ctx;
    if (requested === null || typeof requested !== 'object' || Array.isArray(requested)) {
      throw new CodeModeError('TypeError', 'context must be an object');
    }
    for (const [key, value] of Object.entries(requested)) {
      if (!ALLOWED_CONTEXT_KEYS.has(key)) {
        throw new CodeModeError('TypeError', `context key "${key}" is not allowed. Allowed: allowed_company_ids, active_test`);
      }
      if (key === 'active_test') ctx.active_test = Boolean(value);
      if (key === 'allowed_company_ids') {
        const allowed = new Set(ctx.allowed_company_ids);
        if (!Array.isArray(value) || value.length === 0 || !value.every((id) => allowed.has(id as number))) {
          throw new CodeModeError('AccessError', `allowed_company_ids must be a non-empty subset of your companies: ${[...allowed].join(', ')}`);
        }
        ctx.allowed_company_ids = value as number[];
      }
    }
    return ctx;
  }

  /** BR-06: default and maximum limit. `capped` means the caller did not get every matching row. */
  private applyLimit(method: string, kw: Record<string, unknown>): { limit?: number; capped: boolean } {
    if (!LIMITED.has(method)) return { capped: false };
    const requested = kw.limit;
    if (requested === undefined || requested === null || requested === false || requested === 0) {
      kw.limit = this.limits.defaultLimit;
      return { limit: this.limits.defaultLimit, capped: true };
    }
    if (typeof requested !== 'number' || !Number.isInteger(requested) || requested < 0) {
      throw new CodeModeError('TypeError', 'limit must be a positive integer');
    }
    if (requested > this.limits.maxLimit) {
      kw.limit = this.limits.maxLimit;
      return { limit: this.limits.maxLimit, capped: true };
    }
    return { limit: requested, capped: true };
  }

  /**
   * BR-10: refuse hidden fields anywhere they could leak (fields, groupby, order, domain).
   * Returns true when the field list was filled in by the server.
   */
  private checkHidden(spec: ModelSpec, method: string, kw: Record<string, unknown>): boolean {
    const model = spec.model;
    const fieldNames = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : typeof value === 'string' ? [value] : [];
    const base = (name: string) => name.split(':')[0].split('.')[0].trim();

    for (const name of fieldNames(kw.allfields)) this.assertVisibleField(model, base(name));
    for (const name of fieldNames(kw.fields)) {
      // read_group also accepts "alias:agg(field)" (odoo/models.py regex_field_agg): the
      // aggregated field is the one inside the parentheses, the alias is free text.
      const agg = method === 'read_group' ? /^(\w+):(\w+)\((\w+)\)/.exec(name.trim()) : null;
      this.assertVisibleField(model, agg ? agg[3] : base(name));
    }
    for (const name of fieldNames(kw.groupby)) this.assertVisibleField(model, base(name));
    for (const key of ['order', 'orderby']) {
      if (typeof kw[key] === 'string') {
        for (const part of (kw[key] as string).split(',')) {
          const name = part.trim().split(/\s+/)[0];
          if (name) this.assertVisibleField(model, base(name));
        }
      }
    }
    if (kw.domain !== undefined) this.checkDomain(model, kw.domain);
    if (method === 'name_search' && kw.args !== undefined) this.checkDomain(model, kw.args);

    // Without an explicit field list (undefined, null, false or []) Odoo returns every field,
    // hidden ones included: send the visible stored fields instead.
    if ((method === 'search_read' || method === 'read') && isEmptyFieldList(kw.fields)) {
      kw.fields = Object.entries(spec.fields)
        .filter(([, f]) => f.store && !NOT_BY_DEFAULT.has(f.type))
        .map(([name]) => name);
      return true;
    }
    return false;
  }

  /**
   * Strict: a field must be in the spec. The spec already drops hidden fields, fields whose
   * comodel is hidden, and fields the user may not see (fields_get skips them), so anything
   * missing is either a typo or something we must not reveal.
   */
  private assertVisibleField(model: string, field: string): void {
    if (field === 'id' || field === '__count' || field === '') return;
    if (isHiddenField(this.hidden, model, field)) throw hiddenError(`Field ${model}.${field}`);
    const spec = this.models.get(model);
    if (!spec || !(field in spec.fields)) {
      throw new CodeModeError('FieldError', `Field ${model}.${field} is unknown, hidden, or not readable for you. Use the search tool to list the fields of ${model}.`);
    }
  }

  private checkDomain(model: string, domain: unknown): void {
    if (!Array.isArray(domain)) throw new CodeModeError('TypeError', 'domain must be an array');
    for (const leaf of domain) {
      if (typeof leaf === 'string') continue; // '&', '|', '!'
      if (!Array.isArray(leaf) || leaf.length !== 3 || typeof leaf[0] !== 'string') {
        if (Array.isArray(leaf) && (leaf[0] === 1 || leaf[0] === 0)) continue; // TRUE_LEAF / FALSE_LEAF
        throw new CodeModeError('TypeError', `Invalid domain leaf ${JSON.stringify(leaf)}`);
      }
      let current: string | undefined = model;
      const path = (leaf[0] as string).split('.');
      for (const [i, hop] of path.entries()) {
        if (!current) {
          throw new CodeModeError('FieldError', `Domain path ${leaf[0]}: "${path[i - 1]}" is not a relational field`);
        }
        if (isHiddenModel(this.hidden, current)) throw hiddenError(`Model ${current}`);
        if (!this.models.has(current)) {
          throw new CodeModeError('AccessError', `Domain path ${leaf[0]} goes through ${current}, which you cannot read`);
        }
        this.assertVisibleField(current, hop);
        current = this.models.get(current)?.fields[hop]?.relation;
      }
      if ((leaf[1] === 'any' || leaf[1] === 'not any') && current) this.checkDomain(current, leaf[2]);
    }
  }
}
