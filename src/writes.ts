/**
 * v2 writes (requirements section 12): an allowlist declared by the administrator, changes
 * queued while the script runs, one confirmation dialog shown to the person (MCP
 * elicitation), then the changes run one by one with the user's own key.
 *
 * The AI never confirms anything itself: the dialog is shown by the client, and there is no
 * tool or code path that runs queued changes without the answer of that dialog (BR-20).
 */
import { readFileSync } from 'node:fs';
import type { HiddenList, Limits } from './config.js';
import { CodeModeError, hiddenError, LimitError, readOnlyError } from './errors.js';
import type { OdooClient, OdooContext } from './odoo-client.js';
import { isHiddenField, isHiddenModel, type ModelSpec, type UserInfo } from './spec.js';

// ---------------------------------------------------------------------------------------------
// Allowlist (BR-15)

/**
 * - `reason`: free text shown as an editable box in the dialog, pre-filled with the AI's draft;
 *   the value sent to Odoo is the one the person confirmed, and it may not be empty (BR-19).
 * - `value`: a value the AI chooses, shown in the dialog but not editable. With `relation` it is
 *   the id of a record of that model, and the dialog shows its name.
 */
export interface ParamRule {
  kind: 'reason' | 'value';
  label?: string;
  relation?: string;
}

export interface MethodRule {
  label: string;
  params: Record<string, ParamRule>;
}

export interface ModelRule {
  /** Fields `odoo.write` may change. */
  fields: string[];
  /** Methods `odoo.action` may call, with the only keyword arguments they accept. */
  methods: Record<string, MethodRule>;
  /** Fields shown in the dialog to identify each record (besides its name). */
  display: string[];
}

export interface WriteAllowlist {
  models: Record<string, ModelRule>;
  /** Q-15: note posted in the chatter after each change; false turns it off. */
  chatterNote: string | false;
}

/**
 * Never declarable, even when written in the file: they create, copy or delete records, write
 * without a field check, change the user or the environment, or import data.
 */
const FORBIDDEN_METHODS = new Set([
  'create', 'copy', 'copy_data', 'copy_multi', 'unlink', 'write', 'update', 'load', 'name_create', 'web_save',
  'web_save_multi', 'sudo', 'with_user', 'with_company', 'with_context', 'with_env', 'browse', 'invalidate_recordset',
]);

const NAME = /^[a-z_][a-z0-9_]*$/;
const MODEL_NAME = /^[a-z_][a-z0-9_]*(\.[a-z0-9_]+)*$/;

export function isForbiddenMethod(method: string): boolean {
  return method.startsWith('_') || FORBIDDEN_METHODS.has(method);
}

/** ODOO_MCP_WRITES: see writes.example.json. Wrong files stop the server with a clear error. */
export function loadWrites(path: string | undefined): WriteAllowlist | null {
  if (!path) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`ODOO_MCP_WRITES: cannot read ${path}: ${(err as Error).message}`);
  }
  return parseWrites(parsed, `ODOO_MCP_WRITES (${path})`);
}

export function parseWrites(parsed: unknown, where = 'ODOO_MCP_WRITES'): WriteAllowlist {
  const bad = (what: string) => new Error(`${where}: ${what}`);
  const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const checkKeys = (obj: Record<string, unknown>, allowed: string[], at: string) => {
    const unknown = Object.keys(obj).filter((k) => !k.startsWith('_') && !allowed.includes(k));
    if (unknown.length) throw bad(`${at}: unknown key(s) ${unknown.join(', ')}; allowed: ${allowed.join(', ')}`);
  };
  const names = (v: unknown, at: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && NAME.test(x))) throw bad(`${at} must be a list of field names`);
    return [...new Set(v as string[])];
  };

  if (!isObject(parsed)) throw bad('expected a JSON object');
  checkKeys(parsed, ['models', 'chatterNote'], 'top level');
  const { models, chatterNote = true } = parsed;
  if (!isObject(models) || Object.keys(models).length === 0) throw bad('"models" must be an object with at least one model');
  if (typeof chatterNote !== 'boolean' && (typeof chatterNote !== 'string' || !chatterNote.trim())) {
    throw bad('"chatterNote" must be true, false or a text');
  }

  const out: WriteAllowlist = { models: Object.create(null) as Record<string, ModelRule>, chatterNote: chatterNote === true ? DEFAULT_CHATTER_NOTE : chatterNote === false ? false : chatterNote };
  for (const [model, rawRule] of Object.entries(models)) {
    if (model.startsWith('_') && typeof rawRule === 'string') continue; // "_comment": "..."
    const at = `models."${model}"`;
    if (!MODEL_NAME.test(model) || model.startsWith('_')) throw bad(`${at}: not a model name`);
    if (!isObject(rawRule)) throw bad(`${at} must be an object`);
    checkKeys(rawRule, ['fields', 'methods', 'display'], at);
    const rule: ModelRule = { fields: names(rawRule.fields, `${at}.fields`), methods: Object.create(null) as Record<string, MethodRule>, display: names(rawRule.display, `${at}.display`) };
    const rawMethods = rawRule.methods ?? {};
    if (!isObject(rawMethods)) throw bad(`${at}.methods must be an object { "<method>": { "label": ... } }`);
    for (const [method, rawMethod] of Object.entries(rawMethods)) {
      if (method.startsWith('_') && typeof rawMethod === 'string') continue; // "_comment": "..."
      const mat = `${at}.methods.${method}`;
      if (isForbiddenMethod(method)) {
        throw bad(`${mat}: "${method}" cannot be allowed (private methods and create, copy, unlink, write, sudo, with_user... are never allowed; to change fields list them in "fields")`);
      }
      if (!NAME.test(method) || method in Object.prototype) throw bad(`${mat}: not a method name`);
      if (!isObject(rawMethod)) throw bad(`${mat} must be an object { "label": "...", "params": { ... } }`);
      checkKeys(rawMethod, ['label', 'params'], mat);
      if (typeof rawMethod.label !== 'string' || !rawMethod.label.trim()) throw bad(`${mat}.label must be a non-empty text`);
      // null prototype: a script may not reach "toString", "constructor"... through these maps
      const params = Object.create(null) as Record<string, ParamRule>;
      const rawParams = rawMethod.params ?? {};
      if (!isObject(rawParams)) throw bad(`${mat}.params must be an object { "<param>": { "kind": "reason" | "value" } }`);
      for (const [param, rawParam] of Object.entries(rawParams)) {
        const pat = `${mat}.params.${param}`;
        if (!NAME.test(param) || param.startsWith('_') || param in Object.prototype || ['context', 'ids', 'self'].includes(param)) {
          throw bad(`${pat}: not an allowed parameter name`);
        }
        if (!isObject(rawParam)) throw bad(`${pat} must be an object { "kind": "reason" | "value" }`);
        checkKeys(rawParam, ['kind', 'label', 'relation'], pat);
        if (rawParam.kind !== 'reason' && rawParam.kind !== 'value') throw bad(`${pat}.kind must be "reason" or "value"`);
        if (rawParam.label !== undefined && typeof rawParam.label !== 'string') throw bad(`${pat}.label must be a text`);
        if (rawParam.relation !== undefined && (typeof rawParam.relation !== 'string' || !MODEL_NAME.test(rawParam.relation) || rawParam.kind !== 'value')) {
          throw bad(`${pat}.relation must be a model name, on a "value" parameter`);
        }
        params[param] = {
          kind: rawParam.kind,
          ...(rawParam.label ? { label: rawParam.label as string } : {}),
          ...(rawParam.relation ? { relation: rawParam.relation as string } : {}),
        };
      }
      rule.methods[method] = { label: rawMethod.label.trim(), params };
    }
    if (rule.fields.length === 0 && Object.keys(rule.methods).length === 0) throw bad(`${at}: declares neither "fields" nor "methods"`);
    out.models[model] = rule;
  }
  if (Object.keys(out.models).length === 0) throw bad('"models" must declare at least one model');
  return out;
}

const DEFAULT_CHATTER_NOTE = '__default__';

// ---------------------------------------------------------------------------------------------
// Queue (BR-16, BR-17)

export interface Command {
  /** 1-based, in the order the script made them. */
  n: number;
  model: string;
  kind: 'write' | 'action';
  ids: number[];
  /** write */
  vals?: Record<string, unknown>;
  /** action */
  method?: string;
  kwargs?: Record<string, unknown>;
}

export interface WriteStats {
  commands: Command[];
  changes: number;
}

export function newWriteStats(): WriteStats {
  return { commands: [], changes: 0 };
}

/** Why writes are off; null when they are on. */
export type WritesOff = 'no-allowlist' | 'read-only-key' | null;

// html is left out: the dialog could not show markup faithfully
const WRITABLE_TYPES = new Set(['char', 'text', 'boolean', 'integer', 'float', 'monetary', 'date', 'datetime', 'selection', 'many2one']);

export class WritePolicy {
  constructor(
    private readonly allowlist: WriteAllowlist | null,
    private readonly off: WritesOff,
    private readonly models: Map<string, ModelSpec>,
    private readonly hidden: HiddenList,
    private readonly limits: Limits,
  ) {}

  /**
   * Checks one `odoo.write` / `odoo.action` call and queues it. Nothing reaches Odoo here.
   * `abort` is called when the run must fail as a whole (too many changes).
   */
  queue(stats: WriteStats, kind: unknown, model: unknown, ids: unknown, payload: unknown, abort: (err: LimitError) => never): unknown {
    if (kind !== 'write' && kind !== 'action') throw new CodeModeError('TypeError', 'unknown write kind');
    if (typeof model !== 'string') throw new CodeModeError('TypeError', `odoo.${kind}: model must be a string`);
    const p = (payload ?? {}) as Record<string, unknown>;
    const method = kind === 'write' ? 'write' : p.method;
    if (typeof method !== 'string') throw new CodeModeError('TypeError', 'odoo.action(model, method, ids, kwargs): method must be a string');
    if (!this.allowlist || this.off) throw writesOffError(model, method, this.off);
    if (isForbiddenMethod(method) && kind === 'action') throw writeBlocked(`${model}.${method} can never be called through this server.`);
    if (isHiddenModel(this.hidden, model)) throw hiddenError(`Model ${model}`);
    const spec = this.models.get(model);
    if (!spec) throw new CodeModeError('AccessError', `Model ${model} does not exist or you are not allowed to read it.`);
    const rule = own(this.allowlist.models, model);
    if (!rule) {
      const writable = Object.keys(this.allowlist.models).filter((m) => this.models.has(m) && !isHiddenModel(this.hidden, m));
      throw writeBlocked(`${model} is not in the write allowlist.${writable.length ? ` Writable models: ${writable.join(', ')}.` : ''} See spec.writes.`);
    }
    const idList = normalizeIds(ids, kind);

    const command: Command = { n: stats.commands.length + 1, model, kind, ids: idList };
    if (kind === 'write') {
      command.vals = this.checkVals(spec, rule, p.vals);
    } else {
      const mrule = own(rule.methods, method);
      if (!mrule) {
        const allowed = Object.keys(rule.methods);
        const fields = this.visibleFields(model, rule);
        throw writeBlocked(`${model}.${method} is not in the write allowlist.${allowed.length ? ` Allowed methods on ${model}: ${allowed.join(', ')}.` : ''}${fields.length ? ` Fields you can change with odoo.write: ${fields.join(', ')}.` : ''}`);
      }
      command.method = method;
      command.kwargs = checkKwargs(model, method, mrule, p.kwargs);
    }

    if (stats.changes + idList.length > this.limits.maxChanges) {
      abort(new LimitError(`Run stopped: more than ${this.limits.maxChanges} changes in one execute (each record of each odoo.write / odoo.action counts as one). Nothing was proposed or changed. Split the work into several execute calls of at most ${this.limits.maxChanges} changes.`));
    }
    stats.changes += idList.length;
    stats.commands.push(command);
    return {
      pending: true,
      command: command.n,
      changes: idList.length,
      note: 'Not done yet. When the script ends, the user is asked to confirm every change in one dialog; the outcome is in the `writes` part of the result.',
    };
  }

  private checkVals(spec: ModelSpec, rule: ModelRule, vals: unknown): Record<string, unknown> {
    const model = spec.model;
    if (!vals || typeof vals !== 'object' || Array.isArray(vals) || Object.keys(vals).length === 0) {
      throw new CodeModeError('TypeError', 'odoo.write(model, ids, vals): vals must be a non-empty object { field: value }');
    }
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(vals as Record<string, unknown>)) {
      if (isHiddenField(this.hidden, model, field)) throw hiddenError(`Field ${model}.${field}`);
      if (!rule.fields.includes(field)) {
        const fields = this.visibleFields(model, rule);
        throw writeBlocked(`Field ${model}.${field} cannot be changed through this server.${fields.length ? ` Writable fields of ${model}: ${fields.join(', ')}.` : ` No field of ${model} is writable; see spec.writes for its methods.`}`);
      }
      const f = spec.fields[field];
      if (!f) throw new CodeModeError('FieldError', `Field ${model}.${field} does not exist in this database or is not readable for you.`);
      if (f.relation && isHiddenModel(this.hidden, f.relation)) throw hiddenError(`Model ${f.relation}`);
      checkValue(model, field, f.type, f.selection, value);
      out[field] = value;
    }
    return out;
  }

  /** Writable fields the user may know about (not hidden, present in this database). */
  private visibleFields(model: string, rule: ModelRule): string[] {
    const spec = this.models.get(model);
    return rule.fields.filter((f) => spec && f in spec.fields && !isHiddenField(this.hidden, model, f));
  }
}

function own<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * Texts written into the dialog stay on one line, so nothing can pose as another change:
 * line breaks are shown as ⏎; control, bidi and zero-width characters become spaces; long
 * runs of spaces are counted instead of pushing the rest of the line off screen.
 */
function oneLine(text: string): string {
  return text
    .replace(/[\r\n\u0085\u2028\u2029]+/g, ' ⏎ ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, ' ')
    .replace(/ {4,}/g, (m) => ` [${m.length}×␠] `);
}

/** A text value as shown in the dialog: quoted, with quotes inside it escaped. */
function quoted(text: string): string {
  return oneLine(`"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
}

/** Longest an Odoo call made after the person accepted may take (BR-21). */
const CALL_TIMEOUT_MS = 60_000;

/** Methods may return an action; a window action means Odoo wants more input in its own UI. */
function needsUi(result: unknown): boolean {
  return typeof result === 'object' && result !== null && typeof (result as { type?: unknown }).type === 'string'
    && (result as { type: string }).type.startsWith('ir.actions.act_window');
}

/** Longest text odoo.write accepts: the dialog shows it in full. */
const MAX_TEXT = 2000;

function normalizeIds(ids: unknown, kind: string): number[] {
  const list = typeof ids === 'number' ? [ids] : ids;
  if (!Array.isArray(list) || list.length === 0 || !list.every((id) => Number.isInteger(id) && (id as number) > 0)) {
    throw new CodeModeError('TypeError', `odoo.${kind}: ids must be a record id or a non-empty list of record ids`);
  }
  return [...new Set(list as number[])];
}

function checkValue(model: string, field: string, type: string, selection: [string, string][] | undefined, value: unknown): void {
  const fail = (expected: string) => {
    throw new CodeModeError('TypeError', `${model}.${field} (${type}) expects ${expected}, got ${JSON.stringify(value)}`);
  };
  if (!WRITABLE_TYPES.has(type)) throw writeBlocked(`${model}.${field} is a ${type} field; this server only writes simple fields and many2one.`);
  if (value === false && type !== 'boolean') return; // clears the field
  switch (type) {
    case 'many2one': if (!Number.isInteger(value) || (value as number) <= 0) fail('a record id or false'); break;
    case 'selection': if (typeof value !== 'string' || !selection?.some(([v]) => v === value)) fail(`one of ${selection?.map(([v]) => v).join(', ')}`); break;
    case 'boolean': if (typeof value !== 'boolean') fail('true or false'); break;
    case 'integer': if (!Number.isInteger(value)) fail('an integer'); break;
    case 'float': case 'monetary': if (typeof value !== 'number' || !Number.isFinite(value)) fail('a number'); break;
    case 'date': if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('"YYYY-MM-DD"'); break;
    case 'datetime': if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) fail('"YYYY-MM-DD HH:MM:SS" in UTC (use odoo.toUtc)'); break;
    default:
      if (typeof value !== 'string') fail('a text');
      if ((value as string).length > MAX_TEXT) fail(`a text of at most ${MAX_TEXT} characters`);
  }
}

function checkKwargs(model: string, method: string, rule: MethodRule, kwargs: unknown): Record<string, unknown> {
  if (kwargs === undefined || kwargs === null) kwargs = {};
  if (typeof kwargs !== 'object' || Array.isArray(kwargs)) throw new CodeModeError('TypeError', 'odoo.action: kwargs must be an object');
  const out: Record<string, unknown> = {};
  const allowed = Object.keys(rule.params);
  for (const [key, value] of Object.entries(kwargs as Record<string, unknown>)) {
    const p = own(rule.params, key);
    if (!p) {
      throw writeBlocked(`${model}.${method} does not accept "${key}" through this server.${allowed.length ? ` Allowed: ${allowed.join(', ')}.` : ' It takes no arguments.'}`);
    }
    if (p.kind === 'reason' && typeof value !== 'string') throw new CodeModeError('TypeError', `${model}.${method}: ${key} must be a text`);
    if (typeof value === 'string' && value.length > MAX_TEXT) throw new CodeModeError('TypeError', `${model}.${method}: ${key} is longer than ${MAX_TEXT} characters`);
    if (p.kind === 'value') {
      if (p.relation ? !Number.isInteger(value) || (value as number) <= 0 : !['string', 'number', 'boolean'].includes(typeof value)) {
        throw new CodeModeError('TypeError', `${model}.${method}: ${key} must be ${p.relation ? `a ${p.relation} id` : 'a text, number or true/false'}`);
      }
    }
    out[key] = value;
  }
  return out;
}

const writeBlocked = (message: string) => new CodeModeError('WriteBlockedError', message);

function writesOffError(model: string, method: string, off: WritesOff): CodeModeError {
  if (off === 'read-only-key') {
    return new CodeModeError('ReadOnlyError', `${model}.${method} is blocked: writes are off because ODOO_API_KEY is an Odoo 20 read-only key ("ro_..."), which cannot write.`);
  }
  return readOnlyError(model, method);
}

/** spec.writes (BR-24): what the AI may write, before it writes. */
export function writesSpec(allowlist: WriteAllowlist | null, off: WritesOff, models: ModelSpec[], limits: Limits): Record<string, unknown> {
  if (!allowlist || off) {
    return {
      enabled: false,
      reason: off === 'read-only-key'
        ? 'ODOO_API_KEY is an Odoo 20 read-only key ("ro_..."): writes are off. Reads work as usual.'
        : 'The administrator has not set a write allowlist (ODOO_MCP_WRITES): this server is read-only.',
    };
  }
  const byName = new Map(models.map((m) => [m.model, m]));
  const out: Record<string, unknown> = {};
  for (const [model, rule] of Object.entries(allowlist.models)) {
    const spec = byName.get(model);
    if (!spec) continue; // not installed, or not readable for this user
    out[model] = {
      fields: rule.fields.filter((f) => f in spec.fields),
      methods: Object.fromEntries(Object.entries(rule.methods).map(([m, r]) => [m, { label: r.label, params: r.params }])),
    };
  }
  return {
    enabled: true,
    maxChanges: limits.maxChanges,
    models: out,
    usage: 'odoo.write(model, ids, { field: value }) and odoo.action(model, method, ids, { param: value }) only queue changes. After the script, the user confirms all of them in one dialog (or refuses). A "reason" parameter is shown pre-filled and the user can edit it.',
  };
}

// ---------------------------------------------------------------------------------------------
// Confirmation (BR-18, BR-19, BR-20) and running (BR-21)

export interface ConfirmField {
  key: string;
  title: string;
  default: string;
}

export interface ConfirmRequest {
  message: string;
  fields: ConfirmField[];
}

export type ConfirmAnswer =
  | { action: 'accept'; values: Record<string, unknown> }
  | { action: 'decline' | 'cancel' | 'timeout' | 'unsupported'; error?: string };

/** How the core asks the person. The MCP server implements it with elicitation. */
export interface Confirmer {
  /** False when the client cannot show the dialog: writes are refused (BR-20). */
  readonly supported: boolean;
  /** Aborted when the client cancels the tool call: changes not yet run are skipped. */
  readonly signal?: AbortSignal;
  confirm(request: ConfirmRequest, timeoutMs: number): Promise<ConfirmAnswer>;
}

export type WriteChoice = 'accepted' | 'declined' | 'cancelled' | 'timeout' | 'unsupported' | 'empty-reason' | 'not-asked';

export interface ChangeResult {
  n: number;
  command: number;
  model: string;
  id: number;
  action: string;
  record: string;
  status: 'done' | 'error' | 'not_run';
  error?: { name: string; message: string };
  chatter?: 'posted' | 'failed';
  /** Why the chatter note failed (e.g. the user has no email address). Not in the audit log. */
  chatterError?: string;
}

type WriteFailure = 'unverified-record' | 'unverified-relation' | 'transport' | 'preview-failed' | 'stale-preview' | 'audit-failed';

function previewFailure(err: unknown): WriteFailure {
  switch ((err as Error | undefined)?.name) {
    case 'PreviewRecordError': case 'MissingError': case 'AccessError': return 'unverified-record';
    case 'PreviewRelationError': return 'unverified-relation';
    case 'ConnectionError': case 'LimitError': case 'TimeoutError': case 'AuthenticationError': return 'transport';
    default: return 'preview-failed';
  }
}

export interface WritesOutput {
  failure?: WriteFailure;
  status: 'done' | 'partial' | 'declined' | 'cancelled' | 'timeout' | 'unsupported' | 'not_run';
  message: string;
  changes: ChangeResult[];
}

interface Texts {
  intro: (n: number) => string;
  outro: string;
  reasonTitle: (label: string, records: string) => string;
  reasonRef: (from: number, to: number) => string;
  notReadable: string;
  yes: string;
  no: string;
  empty: string;
  records: (n: number) => string;
  chatter: (label: string) => string;
}

const TEXTS: Record<'vi' | 'en', Texts> = {
  vi: {
    intro: (n) => `Trợ lý AI muốn thực hiện ${n} thay đổi trong Odoo bằng tài khoản của bạn:`,
    outro: 'Đồng ý: chạy lần lượt tất cả. Từ chối hoặc đóng hộp: không thay đổi gì.',
    reasonTitle: (label, records) => `Lý do – ${label} ${records}`,
    reasonRef: (a, b) => (a === b ? `lý do ở ô ${a} bên dưới` : `lý do ở ô ${a}–${b} bên dưới`),
    notReadable: 'không đọc được hoặc không tồn tại',
    yes: 'Có',
    no: 'Không',
    empty: '(trống)',
    records: (n) => `${n} bản ghi`,
    chatter: (label) => `${label}: thực hiện qua trợ lý AI (Odoo Code Mode MCP), người dùng đã xác nhận.`,
  },
  en: {
    intro: (n) => `The AI assistant wants to make ${n} change(s) in Odoo with your account:`,
    outro: 'Accept: all of them run in order. Decline or close: nothing changes.',
    reasonTitle: (label, records) => `Reason – ${label} ${records}`,
    reasonRef: (a, b) => (a === b ? `reason in box ${a} below` : `reasons in boxes ${a}–${b} below`),
    notReadable: 'not readable or does not exist',
    yes: 'Yes',
    no: 'No',
    empty: '(empty)',
    records: (n) => `${n} record(s)`,
    chatter: (label) => `${label}: done through the AI assistant (Odoo Code Mode MCP), confirmed by the user.`,
  },
};

type Row = Record<string, unknown> & { id: number };

/**
 * Builds the dialog from what Odoo says (names, display fields, old values), read with the
 * user's rights, never from text written by the AI (BR-18); asks; runs on acceptance.
 */
export class WriteRunner {
  private readonly t: Texts;
  private readonly locale: string;

  constructor(
    private readonly client: OdooClient,
    private readonly allowlist: WriteAllowlist,
    private readonly models: Map<string, ModelSpec>,
    private readonly hidden: HiddenList,
    private readonly user: UserInfo,
    private readonly context: OdooContext,
  ) {
    this.t = user.lang.startsWith('vi') ? TEXTS.vi : TEXTS.en;
    this.locale = user.lang.replace('_', '-');
  }

  /** `onAccepted` runs once the person has accepted, before any change (audit line, BR-23). */
  async run(
    commands: Command[],
    confirmer: Confirmer | undefined,
    timeoutMs: number,
    onAccepted?: () => Promise<void>,
  ): Promise<{ output: WritesOutput; choice: WriteChoice }> {
    const changes: ChangeResult[] = [];
    if (!confirmer?.supported) {
      for (const c of commands) for (const id of c.ids) changes.push(this.result(changes.length + 1, c, id, `#${id}`));
      return {
        choice: 'unsupported',
        output: {
          status: 'unsupported',
          message: 'Nothing was changed: this client cannot show a confirmation dialog (MCP elicitation), and changes need the user\'s confirmation. Reads in the script ran normally. Tell the user to make this change in Odoo, or to use a client that supports confirmations, such as Claude Code.',
          changes,
        },
      };
    }

    let preview: Awaited<ReturnType<WriteRunner['preview']>>;
    try {
      preview = await this.preview(commands);
    } catch (err) {
      for (const c of commands) for (const id of c.ids) changes.push(this.result(changes.length + 1, c, id, `#${id}`));
      return { choice: 'not-asked', output: { status: 'not_run', failure: previewFailure(err), message: 'Cannot verify every record and visible field for the preview. Nothing was changed or asked. Check the records in Odoo.', changes } };
    }
    const { message, fields, names, snapshot } = preview;
    for (const c of commands) for (const id of c.ids) changes.push(this.result(changes.length + 1, c, id, names.get(`${c.model},${id}`) ?? `#${id}`));

    let answer: ConfirmAnswer;
    try {
      answer = await confirmer.confirm({ message, fields }, timeoutMs);
    } catch (err) {
      answer = { action: 'cancel', error: (err as Error).message };
    }
    if (answer.action !== 'accept') {
      const status = answer.action === 'decline' ? 'declined' : answer.action === 'timeout' ? 'timeout' : answer.action === 'unsupported' ? 'unsupported' : 'cancelled';
      const why = {
        declined: 'The user declined',
        cancelled: 'The user closed the dialog without accepting',
        timeout: `The user did not answer within ${timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} minutes` : `${Math.round(timeoutMs / 1000)} s`}`,
        unsupported: 'This client cannot show a confirmation dialog',
      }[status];
      return {
        choice: status === 'declined' ? 'declined' : status === 'timeout' ? 'timeout' : status === 'unsupported' ? 'unsupported' : 'cancelled',
        output: { status, message: `${why}: nothing was changed. Do not send these changes again unless the user asks for it.`, changes },
      };
    }

    // BR-19: the reasons sent to Odoo are the ones the person confirmed, and none may be empty.
    const reasons = new Map<string, string>();
    for (const f of fields) {
      const value = answer.values[f.key];
      if (typeof value !== 'string' || !value.trim()) {
        return {
          choice: 'empty-reason',
          output: { status: 'declined', message: `The user accepted with an empty reason ("${f.title}"): nothing was changed. Ask the user for the reason.`, changes },
        };
      }
      reasons.set(f.key, value.trim());
    }
    try {
      if (!onAccepted) throw new Error('Audit callback missing');
      await onAccepted();
    } catch {
      return { choice: 'accepted', output: { status: 'not_run', failure: 'audit-failed', message: 'AuditError: cannot persist the required before-run audit entry. Nothing was changed. Fix the audit log before retrying.', changes } };
    }
    // Recheck raw values after the audit flush: labels may match despite changed raw values.
    // Separate Odoo RPCs are not an atomic compare/write; the final audit entry records stale previews.
    try {
      if ((await this.preview(commands)).snapshot !== snapshot) {
        return { choice: 'accepted', output: { status: 'not_run', failure: 'stale-preview', message: 'The records changed after the preview. Nothing was changed by this request. Make a new proposal and ask for confirmation again.', changes } };
      }
    } catch (err) {
      return { choice: 'accepted', output: { status: 'not_run', failure: previewFailure(err), message: 'Cannot verify the confirmed records again. Nothing was changed. Check them in Odoo before proposing a new change.', changes } };
    }

    // BR-21: one Odoo call per record, in order; stop at the first error.
    let failed = false;
    let stopped = false;
    let i = 0;
    for (const c of commands) {
      const label = this.label(c);
      for (const id of c.ids) {
        const change = changes[i++];
        if (failed) continue;
        if (confirmer.signal?.aborted) {
          stopped = true;
          continue;
        }
        // Not tied to the tool call: a request already sent is not cut off half-way.
        const deadline = AbortSignal.timeout(CALL_TIMEOUT_MS);
        try {
          if (c.kind === 'write') {
            await this.write(c.model, id, c.vals!, deadline);
          } else {
            const kwargs = { ...c.kwargs };
            for (const [param, rule] of Object.entries(own(own(this.allowlist.models, c.model)!.methods, c.method!)!.params)) {
              if (rule.kind === 'reason') kwargs[param] = reasons.get(reasonKey(c, param));
            }
            const result = await this.client.call(c.model, c.method!, { ids: [id], ...kwargs, context: this.context }, deadline);
            if (needsUi(result)) {
              change.status = 'error';
              change.error = {
                name: 'NeedsOdooScreen',
                message: `Odoo opened a form asking for more input instead of finishing "${label}"; nothing was confirmed there. The user has to do this one in Odoo.`,
              };
              failed = true;
              continue;
            }
          }
          change.status = 'done';
        } catch (err) {
          change.status = 'error';
          change.error = deadline.aborted
            ? { name: 'TimeoutError', message: `Odoo did not answer within ${CALL_TIMEOUT_MS / 1000} s; this change may or may not have been made. Check the record in Odoo.` }
            : { name: (err as Error).name || 'Error', message: (err as Error).message };
          failed = true;
          continue;
        }
        if (this.allowlist.chatterNote !== false && this.models.get(c.model)?.fields.message_ids) {
          const note = this.allowlist.chatterNote === DEFAULT_CHATTER_NOTE ? this.t.chatter(label) : `${label}: ${this.allowlist.chatterNote}`;
          try {
            await this.client.call(c.model, 'message_post', { ids: [id], body: note, message_type: 'comment', subtype_xmlid: 'mail.mt_note', context: this.context }, AbortSignal.timeout(CALL_TIMEOUT_MS));
            change.chatter = 'posted';
          } catch (err) {
            change.chatter = 'failed'; // best effort (Q-15): the change itself stays
            change.chatterError = `${(err as Error).name}: ${(err as Error).message}`;
          }
        }
      }
    }
    const done = changes.filter((c) => c.status === 'done').length;
    const err = changes.find((c) => c.status === 'error');
    const noNote = changes.find((c) => c.chatter === 'failed');
    const chatterText = noNote ? ` The note "done through the AI assistant" could not be posted on some records (${noNote.chatterError}); the changes themselves are done.` : '';
    if (stopped && !err) {
      return {
        choice: 'accepted',
        output: {
          status: 'partial',
          message: `The user accepted, but the request was cancelled while the changes ran: ${done} change(s) done, the other ${changes.length - done} not run.${chatterText}`,
          changes,
        },
      };
    }
    return {
      choice: 'accepted',
      output: err
        ? {
            status: 'partial',
            message: `The user accepted. ${done} change(s) done, then change ${err.n} failed (${err.error!.name}: ${err.error!.message}); the ${changes.length - done - 1} change(s) after it were not run. Changes already done stay done.${chatterText}`,
            changes,
          }
        : { status: 'done', message: `The user accepted; all ${done} change(s) done.${chatterText}`, changes },
    };
  }

  /**
   * `write` is overridden with different parameter names (`vals` in BaseModel, `values` in
   * sale_stock's sale.order @18, addons/sale_stock/models/sale_order.py:125). Odoo 18 takes
   * it positionally; JSON-2 (20) binds by name only, so try `vals` and fall back to `values`
   * when Odoo says the name is wrong (nothing was written then).
   */
  private async write(model: string, id: number, vals: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    if (this.client.protocol === 'jsonrpc') {
      await this.client.call(model, 'write', { ids: [id], context: this.context }, signal, [vals]);
      return;
    }
    try {
      await this.client.call(model, 'write', { ids: [id], vals, context: this.context }, signal);
    } catch (err) {
      if (!/unexpected keyword argument 'vals'/.test((err as Error).message)) throw err;
      await this.client.call(model, 'write', { ids: [id], values: vals, context: this.context }, signal);
    }
  }

  private result(n: number, c: Command, id: number, record: string): ChangeResult {
    return { n, command: c.n, model: c.model, id, action: c.kind === 'write' ? 'write' : c.method!, record, status: 'not_run' };
  }

  private label(c: Command): string {
    if (c.kind === 'action') return own(own(this.allowlist.models, c.model)!.methods, c.method!)!.label;
    const spec = this.models.get(c.model);
    return Object.keys(c.vals ?? {}).map((f) => spec?.fields[f]?.string ?? f).join(', ');
  }

  /** Reads names, display fields and old values with the user's rights (BR-18). */
  private async preview(commands: Command[]): Promise<{ message: string; fields: ConfirmField[]; names: Map<string, string>; snapshot: string }> {
    const rows = new Map<string, Row>(); // "model,id" -> row
    const byModel = new Map<string, { ids: Set<number>; fields: Set<string> }>();
    for (const c of commands) {
      const entry = byModel.get(c.model) ?? { ids: new Set(), fields: new Set() };
      c.ids.forEach((id) => entry.ids.add(id));
      for (const f of own(this.allowlist.models, c.model)!.display) entry.fields.add(f);
      for (const f of Object.keys(c.vals ?? {})) entry.fields.add(f);
      byModel.set(c.model, entry);
    }
    for (const [model, { ids, fields }] of byModel) {
      const spec = this.models.get(model)!;
      const visible = [...fields].filter((f) => f in spec.fields && !isHiddenField(this.hidden, model, f));
      if ('display_name' in spec.fields && !isHiddenField(this.hidden, model, 'display_name')) visible.unshift('display_name');
      if ('write_date' in spec.fields && !isHiddenField(this.hidden, model, 'write_date')) visible.push('write_date');
      if (!visible.length) visible.push('id'); // an empty list would make Odoo return every field
      const requested = [...new Set(visible)];
      const read = await this.readBatch(model, [...ids], requested);
      if (read.length !== ids.size || new Set(read.map((r) => r.id)).size !== ids.size ||
          read.some((r) => !ids.has(r.id) || requested.some((f) => !Object.hasOwn(r, f)))) {
        throw new CodeModeError('PreviewRecordError', 'A record or field could not be verified');
      }
      for (const r of read) rows.set(`${model},${r.id}`, r);
    }

    // names of the new many2one values and of "value" parameters with a relation
    const wanted = new Map<string, Set<number>>();
    const want = (relation: string | undefined, id: unknown) => {
      if (!relation || !Number.isInteger(id)) return;
      wanted.set(relation, (wanted.get(relation) ?? new Set()).add(id as number));
    };
    for (const c of commands) {
      const spec = this.models.get(c.model)!;
      for (const [f, v] of Object.entries(c.vals ?? {})) want(spec.fields[f]?.relation, v);
      if (c.kind === 'action') {
        for (const [p, rule] of Object.entries(own(own(this.allowlist.models, c.model)!.methods, c.method!)!.params)) want(rule.relation, c.kwargs?.[p]);
      }
    }
    const refNames = new Map<string, string>();
    for (const [relation, ids] of wanted) {
      if (!this.models.has(relation) || isHiddenModel(this.hidden, relation) || !('display_name' in this.models.get(relation)!.fields) ||
          isHiddenField(this.hidden, relation, 'display_name')) throw new CodeModeError('PreviewRelationError', 'A related record could not be verified');
      let read: Row[];
      try {
        read = await this.readBatch(relation, [...ids], ['display_name']);
      } catch (err) {
        if (previewFailure(err) === 'transport') throw err;
        throw new CodeModeError('PreviewRelationError', 'A related record could not be verified');
      }
      if (read.length !== ids.size || new Set(read.map((r) => r.id)).size !== ids.size ||
          read.some((r) => !ids.has(r.id) || typeof r.display_name !== 'string' || !r.display_name.trim())) {
        throw new CodeModeError('PreviewRelationError', 'A related record could not be verified');
      }
      for (const r of read) refNames.set(`${relation},${r.id}`, String(r.display_name));
    }
    const refName = (relation: string, id: number) => oneLine(refNames.get(`${relation},${id}`) ?? `#${id}`);
    /** The value a field will have after the changes listed before it (same record twice). */
    const pendingAfter = new Map<string, string>();

    const names = new Map<string, string>();
    const lines: string[] = [];
    const fields: ConfirmField[] = [];
    let n = 0;
    for (const c of commands) {
      const spec = this.models.get(c.model)!;
      const rule = own(this.allowlist.models, c.model)!;
      const label = this.label(c);
      const reasonParams = c.kind === 'action' ? Object.entries(rule.methods[c.method!].params).filter(([, r]) => r.kind === 'reason') : [];
      const recordNames: string[] = [];
      for (const id of c.ids) {
        n += 1;
        const row = rows.get(`${c.model},${id}`);
        const name = oneLine(row && row.display_name ? String(row.display_name) : `${spec.name} #${id}`);
        names.set(`${c.model},${id}`, name);
        recordNames.push(name);
        const parts = [`${n}. ${c.kind === 'action' ? `${label} — ` : ''}${spec.name} "${name}"${row ? '' : ` (${this.t.notReadable})`}`];
        if (row) {
          for (const f of rule.display) {
            if (!(f in spec.fields) || isHiddenField(this.hidden, c.model, f) || f in (c.vals ?? {})) continue;
            const shown = this.format(spec, f, row[f]);
            if (shown !== null) parts.push(`${spec.fields[f].string}: ${oneLine(shown)}`);
          }
        }
        if (c.kind === 'write') {
          for (const [f, v] of Object.entries(c.vals!)) {
            const field = spec.fields[f];
            const key = `${c.model},${id},${f}`;
            const before = pendingAfter.get(key) ?? (row ? oneLine(this.format(spec, f, row[f]) ?? this.t.empty) : '?');
            const after = field.relation && Number.isInteger(v) ? refName(field.relation, v as number) : this.formatNew(spec, f, v);
            pendingAfter.set(key, after);
            parts.push(`${field.string}: ${before} → ${after}`);
          }
        } else {
          for (const [p, r] of Object.entries(rule.methods[c.method!].params)) {
            if (r.kind !== 'value' || !(p in (c.kwargs ?? {}))) continue;
            const v = c.kwargs![p];
            parts.push(`${r.label ?? p}: ${r.relation ? refName(r.relation, v as number) : (typeof v === 'string' ? quoted(v) : oneLine(String(v)))}`);
          }
        }
        if (reasonParams.length) parts.push(`(${this.t.reasonRef(fields.length + 1, fields.length + reasonParams.length)})`);
        lines.push(parts.join(' · '));
      }
      for (const [p, r] of reasonParams) {
        const draft = c.kwargs?.[p];
        fields.push({
          key: reasonKey(c, p),
          title: this.t.reasonTitle(r.label ?? label, recordNames.length > 3 ? this.t.records(recordNames.length) : recordNames.join(', ')),
          default: typeof draft === 'string' ? draft : '',
        });
      }
    }
    const total = commands.reduce((s, c) => s + c.ids.length, 0);
    // Include full raw values (not display text), sorted by record and field. Retained only in memory.
    const sortedRows = [...rows].sort(([a], [b]) => a.localeCompare(b))
      .map(([key, row]) => [key, Object.keys(row).sort().map((field) => [field, row[field]])]);
    const snapshot = JSON.stringify([sortedRows, [...refNames].sort(([a], [b]) => a.localeCompare(b))]);
    return { message: [this.t.intro(total), '', ...lines, '', this.t.outro].join('\n'), fields, names, snapshot };
  }

  /** One bulk read only: if it fails, the entire preview is refused rather than retrying ids. */
  private async readBatch(model: string, ids: number[], fields: string[]): Promise<Row[]> {
    const read = await this.client.call(model, 'read', { ids, fields, context: this.context }, AbortSignal.timeout(CALL_TIMEOUT_MS));
    if (!Array.isArray(read)) throw new CodeModeError('PreviewRecordError', 'Invalid preview response');
    return read as Row[];
  }

  /** A value the script wants to write, shown in full (no markup stripping, no cut). */
  private formatNew(spec: ModelSpec, field: string, value: unknown): string {
    const f = spec.fields[field];
    if (value === false) return f?.type === 'boolean' ? this.t.no : this.t.empty;
    if (f?.type === 'datetime' && typeof value === 'string') return `${value} (UTC)`;
    if (typeof value === 'string' && f?.type !== 'selection') return quoted(value);
    return oneLine(this.format(spec, field, value) ?? this.t.empty);
  }

  /** Human text of a value as Odoo returned it; null when there is nothing to show. */
  private format(spec: ModelSpec, field: string, value: unknown): string | null {
    const f = spec.fields[field];
    if (value === false || value === null || value === undefined || value === '') return f?.type === 'boolean' ? this.t.no : null;
    if (Array.isArray(value)) {
      if (f?.type === 'many2one' && value.length === 2) return String(value[1]);
      return this.t.records(value.length);
    }
    if (f?.type === 'selection') return f.selection?.find(([v]) => v === value)?.[1] ?? String(value);
    if (f?.type === 'boolean') return value ? this.t.yes : this.t.no;
    if (f?.type === 'datetime' && typeof value === 'string') return `${value} (UTC)`;
    if (typeof value === 'number') {
      try {
        // every digit: the dialog must show the number that will be written, not a rounded one
        return new Intl.NumberFormat(this.locale, { maximumFractionDigits: 20 }).format(value);
      } catch {
        return String(value);
      }
    }
    const text = String(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  }
}

function reasonKey(c: Command, param: string): string {
  return `c${c.n}_${param}`;
}
