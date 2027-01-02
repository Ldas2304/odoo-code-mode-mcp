import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Limits } from './config.js';
import type { CodeModeCore, ToolOutput } from './core.js';
import type { ConfirmAnswer, Confirmer, ConfirmRequest } from './writes.js';

const SEARCH_DESCRIPTION = `Explore the Odoo data model (Odoo 18 or 20; see spec.odoo.version) the current user can read. Write JavaScript that filters the global \`spec\` and returns what you need; no Odoo call is made.

Code is the body of an async function (use \`return\`), or an async arrow function.

spec = {
  odoo: { version, user: { id, name, lang, tz, companies: [{id, name}], currentCompanyId }, notes: string[] },
  readMethods: string[],
  writes: { enabled, reason?, maxChanges?, models?: { <model>: { fields: string[], methods: { <method>: { label, params: { <param>: { kind: "reason" | "value", label?, relation? } } } } } } },
  models: [{ model: "sale.order", name: "Sales Order", fields: { <field>: { type, string, relation?, selection?: [[value, label]], store, required?, help?, aggregator? } } }]
}

Examples:
  return spec.models.filter(m => /purchase/.test(m.model)).map(m => ({ model: m.model, name: m.name }));
  const m = spec.models.find(m => m.model === 'account.move'); return Object.entries(m.fields).filter(([k, f]) => f.store).map(([k, f]) => [k, f.type, f.string, f.relation ?? f.selection]);

Read spec.odoo.notes once: dates are UTC, many2one values are [id, name].`;

function executeDescription(limits: Limits, writes: boolean): string {
  const k = (n: number) => n.toLocaleString('en-US');
  const intro = writes
    ? `Answer a question by reading Odoo (18 or 20, same API) with the user's own access rights, and propose changes the administrator allows (spec.writes); changes run only after the user confirms them in a dialog. Find model and field names with the search tool first.`
    : `Answer a question by reading Odoo (18 or 20, same API) with the user's own access rights. Read-only: create, write, unlink and action methods are blocked. Find model and field names with the search tool first.`;
  const writeApi = writes
    ? `
  Changes (only what spec.writes lists; they do NOT run during the script):
  odoo.write(model, ids, { field: value })        // e.g. odoo.write('crm.lead', [12], { stage_id: 3 })
  odoo.action(model, method, ids, { param: value }) // e.g. odoo.action('mla.request', 'action_approval_reject', [11], { reason: 'Missing VAT invoice' })`
    : '';
  const writeRules = writes
    ? `
- Changes: odoo.write / odoo.action return { pending: true } at once; nothing is changed yet, so never use their return value as a result. When the script ends, the user sees ONE dialog listing every change (record names and old -> new values read from Odoo) and accepts all or none. A "reason" parameter is shown pre-filled with your text and the user may edit it, so write a clear, polite draft in the user's language. At most ${limits.maxChanges} changes (records) per execute; read first and decide in the script which records to change.
- The outcome is in \`writes\`: status done, partial (stopped at the first Odoo error; changes[] says which ran), declined, cancelled, timeout, unsupported (the client cannot show the dialog) or not_run (the script failed). Report it to the user truthfully. If the user declined, cancelled or did not answer, do NOT send the same changes again unless the user asks for it.`
    : '';
  return `${intro}

Code is the body of an async function (use \`return\`), or an async arrow function. Return a small JSON value (max ${Math.round(limits.maxOutputBytes / 1024)} KB): aggregate in the script rather than returning raw rows.

API (all return promises):
  odoo.searchRead(model, domain, { fields, limit, offset, order, context })
  odoo.readGroup(model, domain, fields, groupby, { limit, offset, orderby, lazy, context })   // Odoo 18 style on every version: fields like ['amount_total:sum'], groupby like ['partner_id', 'date_order:month']; each group has the groupby values, the aggregates and <groupby>_count (__count with lazy: false)
  odoo.searchCount(model, domain, { context })
  odoo.search(model, domain, { limit, offset, order, context })
  odoo.read(model, ids, fields)
  odoo.nameSearch(model, name, { args, operator, limit })
  odoo.fieldsGet(model, { allfields, attributes })
  odoo.call(model, method, args, kwargs)   // any of: search, search_read, search_count, read, read_group, fields_get, name_search
  odoo.user   // { id, name, lang, tz, companies, currentCompanyId }${writeApi}
  Time helpers (synchronous, in odoo.user.tz):
  odoo.today()                    // local date "YYYY-MM-DD"
  odoo.addDays(date, n)           // ("2026-12-01", -7) -> "2026-11-24"
  odoo.dayRange(from, to = from)  // local days -> { start, end } in UTC, for datetime fields: [[f, '>=', r.start], [f, '<', r.end]]
  odoo.toLocal(utc), odoo.toUtc(local)   // "YYYY-MM-DD HH:MM:SS"
  console.log(...)   // returned in logs

Rules:
- Without a limit, a call returns at most ${limits.defaultLimit} rows; the maximum is ${k(limits.maxLimit)} per call and ${k(limits.maxTotalRows)} per run, and ${limits.maxRpc} Odoo calls per run, ${Math.round(limits.timeoutMs / 1000)} s. When the result says truncated: true, totals are incomplete: use readGroup or searchCount instead.
- context accepts only allowed_company_ids (a subset of odoo.user.companies) and active_test.
- Datetime fields are UTC strings. To filter by local days ("today", "this month", "older than 7 days") use odoo.today, odoo.addDays and odoo.dayRange; to show a datetime use odoo.toLocal. Never add or subtract hours yourself. Date fields (type date) need no conversion. Many2one values are [id, name].
- With several companies, amounts may be in different currencies: group or filter by company_id / currency_id rather than adding them up blindly.
- Errors from Odoo (AccessError, UserError, ValidationError) are thrown as exceptions with that name.${writeRules}

When you give the user numbers, always add a short "How it was computed" line in their language: model, filters in plain words, and whether anything was truncated. The result includes \`queries\` (every call made) so you can describe it accurately.`;
}

function asToolResult(out: ToolOutput) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(out) }],
    isError: !out.ok,
  };
}

/**
 * BR-18..BR-20 over MCP: the dialog is an elicitation request the client shows to the person.
 * A client that did not declare form elicitation gets no dialog and no write (BR-20).
 */
export function elicitationConfirmer(server: McpServer, signal?: AbortSignal, relatedRequestId?: string | number): Confirmer {
  const supported = Boolean(server.server.getClientCapabilities()?.elicitation?.form);
  return {
    supported,
    signal,
    async confirm(request: ConfirmRequest, timeoutMs: number): Promise<ConfirmAnswer> {
      if (!supported) return { action: 'unsupported' };
      const properties: Record<string, { type: 'string'; title: string; default?: string; minLength: number }> = {};
      // no draft → no default: an empty default would contradict minLength
      for (const f of request.fields) properties[f.key] = { type: 'string', title: f.title, ...(f.default ? { default: f.default } : {}), minLength: 1 };
      try {
        const result = await server.server.elicitInput(
          {
            mode: 'form',
            message: request.message,
            requestedSchema: { type: 'object', properties, ...(request.fields.length ? { required: request.fields.map((f) => f.key) } : {}) },
          },
          // relatedRequestId: over HTTP the dialog then travels on the tool call's own response
          // stream; on the standalone stream a proxy (e.g. Cloudflare) may hold it back (v3 test).
          { timeout: timeoutMs, signal, relatedRequestId },
        );
        if (result.action === 'accept') return { action: 'accept', values: (result.content ?? {}) as Record<string, unknown> };
        return { action: result.action };
      } catch (err) {
        if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) return { action: 'timeout' };
        if (/does not support/i.test((err as Error).message)) return { action: 'unsupported', error: (err as Error).message };
        return { action: 'cancel', error: (err as Error).message };
      }
    },
  };
}

/** The MCP server around the core (stdio today; an HTTP transport can reuse it). */
export function buildMcpServer(core: CodeModeCore, limits: Limits): McpServer {
  const writes = core.writesEnabled;
  const server = new McpServer(
    { name: 'odoo-code-mode', version: '0.2.0' },
    {
      instructions: writes
        ? 'Assistant for Odoo 18 and 20. Use `search` to find models and fields (spec.writes lists what may be changed), then `execute` to compute answers or propose changes; changes run only after the user confirms them in a dialog. Always state how numbers were computed.'
        : 'Read-only assistant for Odoo 18 and 20. Use `search` to find models and fields, then `execute` to compute the answer. Always state how numbers were computed.',
    },
  );
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  // BR-24: with writes on, execute is no longer read-only. Changes are confirmed one batch at a
  // time and are not deletions, so destructiveHint stays false.
  const executeAnnotations = writes ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } : readOnly;

  server.registerTool(
    'search',
    { title: 'Search the Odoo data model', description: SEARCH_DESCRIPTION, inputSchema: { code: z.string().min(1) }, annotations: readOnly },
    async ({ code }) => asToolResult(await core.search(code)),
  );
  server.registerTool(
    'execute',
    {
      title: writes ? 'Run an Odoo script (reads; changes after confirmation)' : 'Run a read-only Odoo query script',
      description: executeDescription(limits, writes),
      inputSchema: { code: z.string().min(1) },
      annotations: executeAnnotations,
    },
    async ({ code }, extra) => asToolResult(await core.execute(code, elicitationConfirmer(server, extra.signal, extra.requestId))),
  );
  return server;
}
