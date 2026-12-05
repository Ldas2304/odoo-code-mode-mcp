import { CodeModeError } from './errors.js';
import type { CallParams } from './odoo-client.js';
import type { ModelSpec } from './spec.js';

/**
 * Scripts use one API, with Odoo 18 parameter names and result shapes, whatever the server
 * version. This module turns a checked call into what the connected Odoo expects, and the
 * answer back into the Odoo 18 shape.
 */
export interface PreparedCall {
  method: string;
  params: CallParams;
  reshape?: (result: unknown) => unknown;
}

/** `name:func(field)`, `name:func` or `name`, as Odoo's regex_field_agg (odoo/models.py @18). */
const FIELD_AGG = /^(\w+)(?::(\w+)(?:\((\w+)\))?)?$/;
const TEMPORAL = new Set(['date', 'datetime']);

export function prepareCall(major: number, spec: ModelSpec, method: string, params: CallParams): PreparedCall {
  if (major < 20) return { method, params };
  if (method === 'name_search') {
    // Odoo 20 renamed the domain parameter: name_search(name, domain, operator, limit)
    const { args, ...rest } = params;
    return { method, params: args === undefined ? rest : { ...rest, domain: args } };
  }
  if (method === 'read_group') return readGroupOn20(spec, params);
  return { method, params };
}

/**
 * Odoo 20 changed `read_group` to the `_read_group` signature, returning tuples
 * (odoo/orm/models.py @20). `formatted_read_group` (addons/web/models/models.py @20) returns
 * dicts; this maps the Odoo 18 call onto it the way Odoo 18's own compatibility layer maps
 * read_group onto _read_group (odoo/models.py @18, read_group), then rebuilds the 18 keys:
 * - groupby values under the groupby as written (a date groupby value is its label, e.g.
 *   "December 2026"), many2one as [id, name];
 * - aggregates under their field name or alias;
 * - the count as "<first groupby>_count" when lazy (the default), "__count" otherwise;
 * - "__domain" (the call domain plus the group's own) and "__context" for lazy sub-groups.
 * Not reproduced: "__range", and the empty groups Odoo 18 adds for folded stages.
 */
function readGroupOn20(spec: ModelSpec, params: CallParams): PreparedCall {
  const { fields = [], groupby, lazy = true, orderby, domain = [], ...rest } = params;
  const allGroupby = typeof groupby === 'string' ? [groupby] : (groupby as string[]);
  const lazyGroupby = lazy ? allGroupby.slice(0, 1) : allGroupby;

  // groupby as written -> explicit spec (18 defaults date groupbys to :month)
  const annotatedGroupby = new Map<string, string>();
  for (const gb of lazyGroupby) {
    const field = spec.fields[gb];
    annotatedGroupby.set(gb, !gb.includes(':') && field && TEMPORAL.has(field.type) ? `${gb}:month` : gb);
  }

  const countKey = lazy && lazyGroupby.length === 1 ? `${lazyGroupby[0].split(':')[0]}_count` : '__count';
  const aggregates = new Map<string, string>([[countKey, '__count']]);
  for (const fieldSpec of fields as string[]) {
    if (fieldSpec === '__count') continue;
    const match = FIELD_AGG.exec(fieldSpec.trim());
    if (!match) throw new CodeModeError('ValueError', `Invalid field specification ${JSON.stringify(fieldSpec)}`);
    const [, name, func, fname] = match;
    if (fname) aggregates.set(name, `${fname}:${func}`);
    else if (func) aggregates.set(name, `${name}:${func}`);
    else {
      const field = spec.fields[name];
      if (field?.store && field.aggregator && !annotatedGroupby.has(name)) aggregates.set(name, `${name}:${field.aggregator}`);
    }
  }

  let order: string;
  if (typeof orderby === 'string' && orderby.trim()) {
    const keys = [...[...annotatedGroupby].reverse(), ...aggregates];
    order = orderby
      .split(',')
      .map((term) => {
        let t = term.trim();
        for (const [key, annotated] of keys) {
          const base = key.split(':')[0];
          if (t === base || t.startsWith(`${base} `)) {
            t = t.replace(base, annotated);
            break;
          }
        }
        return t;
      })
      .join(',');
  } else {
    order = [...annotatedGroupby.values()].join(',');
  }

  const groupbySpecs = [...annotatedGroupby.values()];
  const aggregateSpecs = [...new Set(aggregates.values())];
  const reshape = (result: unknown) => {
    if (!Array.isArray(result)) return result;
    return result.map((row: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      for (const [key, annotated] of annotatedGroupby) {
        const value = row[annotated];
        // date granularity: [start, label] -> label, like Odoo 18
        out[key] = annotated.includes(':') && Array.isArray(value) ? value[1] : value;
      }
      for (const [key, annotated] of aggregates) out[key] = row[annotated];
      out.__domain = [...(domain as unknown[]), ...((row.__extra_domain as unknown[]) ?? [])];
      if (lazyGroupby.length < allGroupby.length) out.__context = { group_by: allGroupby.slice(lazyGroupby.length) };
      return out;
    });
  };
  return {
    method: 'formatted_read_group',
    params: { ...rest, domain, groupby: groupbySpecs, aggregates: aggregateSpecs, order },
    reshape,
  };
}
