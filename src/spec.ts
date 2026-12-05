import type { HiddenList } from './config.js';
import type { OdooClient } from './odoo-client.js';

export interface FieldSpec {
  type: string;
  string: string;
  relation?: string;
  selection?: [string, string][];
  store: boolean;
  required?: true;
  help?: string;
  /** Default aggregate in read_group, e.g. "sum" (fields_get `aggregator`, Odoo 18 and 20). */
  aggregator?: string;
}

export interface ModelSpec {
  model: string;
  name: string;
  fields: Record<string, FieldSpec>;
}

export interface UserInfo {
  id: number;
  name: string;
  lang: string;
  tz: string;
  companies: { id: number; name: string }[];
  currentCompanyId: number;
}

export interface Spec {
  odoo: { version: string; user: UserInfo; notes: string[] };
  readMethods: string[];
  /** BR-24: what may be written (filled in by the core from the allowlist). */
  writes?: Record<string, unknown>;
  models: ModelSpec[];
}

export const READ_METHODS = [
  'search', 'search_read', 'search_count', 'read', 'read_group', 'fields_get', 'name_search',
] as const;

const FIELD_ATTRIBUTES = ['type', 'string', 'relation', 'selection', 'store', 'required', 'help', 'aggregator'];
const HELP_MAX = 200;
const CONCURRENCY = 8;

export function isHiddenModel(hidden: HiddenList, model: string): boolean {
  return hidden.models.includes(model);
}

export function isHiddenField(hidden: HiddenList, model: string, field: string): boolean {
  return hidden.fields[model]?.includes(field) ?? false;
}

export function compactFields(model: string, raw: Record<string, Record<string, unknown>>, hidden: HiddenList): Record<string, FieldSpec> {
  const out: Record<string, FieldSpec> = {};
  for (const [name, f] of Object.entries(raw)) {
    if (isHiddenField(hidden, model, name)) continue;
    const relation = typeof f.relation === 'string' ? f.relation : undefined;
    if (relation && isHiddenModel(hidden, relation)) continue;
    const spec: FieldSpec = { type: String(f.type), string: String(f.string ?? name), store: Boolean(f.store) };
    if (relation) spec.relation = relation;
    if (Array.isArray(f.selection) && f.selection.length) spec.selection = f.selection as [string, string][];
    if (f.required) spec.required = true;
    if (typeof f.aggregator === 'string' && f.aggregator) spec.aggregator = f.aggregator;
    if (typeof f.help === 'string' && f.help) {
      spec.help = f.help.length > HELP_MAX ? `${f.help.slice(0, HELP_MAX)}…` : f.help;
    }
    out[name] = spec;
  }
  return out;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

// default_get is not here: it evaluates field defaults, and some consume a sequence number
// (stock.lot name: stock/models/stock_lot.py:42), which is a write.

/**
 * Builds the spec from the models the user can read (BR-01):
 * `ir.model.get_available_models` (addons/web/models/ir_model.py:48) already applies
 * `has_access("read")` and drops transient and abstract models; regular users cannot
 * read `ir.model` itself (addons/base/security/ir.model.access.csv:18).
 */
export async function buildSpec(client: OdooClient, hidden: HiddenList, user: UserInfo, version: string): Promise<Spec> {
  const available = (await client.call('ir.model', 'get_available_models')) as { model: string; display_name: string }[];
  const visible = available.filter((m) => !isHiddenModel(hidden, m.model)).sort((a, b) => a.model.localeCompare(b.model));
  const models = await mapLimit(visible, CONCURRENCY, async (m): Promise<ModelSpec | null> => {
    try {
      const raw = (await client.call(m.model, 'fields_get', { attributes: FIELD_ATTRIBUTES })) as Record<string, Record<string, unknown>>;
      return { model: m.model, name: m.display_name, fields: compactFields(m.model, raw, hidden) };
    } catch {
      return null; // a model that refuses fields_get is left out rather than failing the whole spec
    }
  });
  return {
    odoo: {
      version,
      user,
      notes: [
        'Datetime values are returned in UTC as "YYYY-MM-DD HH:MM:SS". In execute, never compute time zone offsets yourself: filter local days with odoo.dayRange(from, to) and show values with odoo.toLocal(utc).',
        'read_group with a datetime groupby such as date_order:month already groups by the user time zone.',
        'Date fields ("date" type) have no time zone.',
        'Many2one values are returned as [id, display_name] or false.',
        'Monetary amounts are in the currency of the record (usually a currency_id field).',
        'Only stored fields (store: true) can be used in read_group groupby and are efficient in domains and order.',
      ],
    },
    readMethods: [...READ_METHODS],
    models: models.filter((m): m is ModelSpec => m !== null),
  };
}
