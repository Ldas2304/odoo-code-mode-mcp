#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadConfig } from './config.js';
import { CodeModeCore, type ToolOutput } from './core.js';

const SEARCH_DESCRIPTION = `Explore the Odoo data model (Odoo 18 or 20; see spec.odoo.version) the current user can read. Write JavaScript that filters the global \`spec\` and returns what you need; no Odoo call is made.

Code is the body of an async function (use \`return\`), or an async arrow function.

spec = {
  odoo: { version, user: { id, name, lang, tz, companies: [{id, name}], currentCompanyId }, notes: string[] },
  readMethods: string[],
  models: [{ model: "sale.order", name: "Sales Order", fields: { <field>: { type, string, relation?, selection?: [[value, label]], store, required?, help?, aggregator? } } }]
}

Examples:
  return spec.models.filter(m => /purchase/.test(m.model)).map(m => ({ model: m.model, name: m.name }));
  const m = spec.models.find(m => m.model === 'account.move'); return Object.entries(m.fields).filter(([k, f]) => f.store).map(([k, f]) => [k, f.type, f.string, f.relation ?? f.selection]);

Read spec.odoo.notes once: dates are UTC, many2one values are [id, name].`;

const EXECUTE_DESCRIPTION = `Answer a question by reading Odoo (18 or 20, same API) with the user's own access rights. Read-only: create, write, unlink and action methods are blocked. Find model and field names with the search tool first.

Code is the body of an async function (use \`return\`), or an async arrow function. Return a small JSON value (max 50 KB): aggregate in the script rather than returning raw rows.

API (all return promises):
  odoo.searchRead(model, domain, { fields, limit, offset, order, context })
  odoo.readGroup(model, domain, fields, groupby, { limit, offset, orderby, lazy, context })   // Odoo 18 style on every version: fields like ['amount_total:sum'], groupby like ['partner_id', 'date_order:month']; each group has the groupby values, the aggregates and <groupby>_count (__count with lazy: false)
  odoo.searchCount(model, domain, { context })
  odoo.search(model, domain, { limit, offset, order, context })
  odoo.read(model, ids, fields)
  odoo.nameSearch(model, name, { args, operator, limit })
  odoo.fieldsGet(model, { allfields, attributes })
  odoo.call(model, method, args, kwargs)   // any of: search, search_read, search_count, read, read_group, fields_get, name_search
  odoo.user   // { id, name, lang, tz, companies, currentCompanyId }
  Time helpers (synchronous, in odoo.user.tz):
  odoo.today()                    // local date "YYYY-MM-DD"
  odoo.addDays(date, n)           // ("2026-12-01", -7) -> "2026-11-24"
  odoo.dayRange(from, to = from)  // local days -> { start, end } in UTC, for datetime fields: [[f, '>=', r.start], [f, '<', r.end]]
  odoo.toLocal(utc), odoo.toUtc(local)   // "YYYY-MM-DD HH:MM:SS"
  console.log(...)   // returned in logs

Rules:
- Without a limit, a call returns at most 80 rows; the maximum is 500 per call and 5,000 per run, and 100 Odoo calls per run, 30 s. When the result says truncated: true, totals are incomplete: use readGroup or searchCount instead.
- context accepts only allowed_company_ids (a subset of odoo.user.companies) and active_test.
- Datetime fields are UTC strings. To filter by local days ("today", "this month", "older than 7 days") use odoo.today, odoo.addDays and odoo.dayRange; to show a datetime use odoo.toLocal. Never add or subtract hours yourself. Date fields (type date) need no conversion. Many2one values are [id, name].
- With several companies, amounts may be in different currencies: group or filter by company_id / currency_id rather than adding them up blindly.
- Errors from Odoo (AccessError, UserError, ValidationError) are thrown as exceptions with that name.

When you give the user numbers, always add a short "How it was computed" line in their language: model, filters in plain words, and whether anything was truncated. The result includes \`queries\` (every call made) so you can describe it accurately.`;

function asToolResult(out: ToolOutput) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(out) }],
    isError: !out.ok,
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const core = new CodeModeCore(config);
  try {
    await core.init();
  } catch (err) {
    const e = err as Error;
    process.stderr.write(`odoo-code-mode-mcp: ${e.message}\n`);
    // Wrong version or credentials will not fix themselves: stop (BR-04). An unreachable
    // Odoo may come up later: keep serving and connect on the first tool call.
    if (e.name !== 'ConnectionError') process.exit(1);
    process.stderr.write('odoo-code-mode-mcp: will retry when a tool is called\n');
  }
  core.warmUp(); // G-02: load or build the spec now rather than on the first question

  const server = new McpServer(
    { name: 'odoo-code-mode', version: '0.1.0' },
    {
      instructions:
        'Read-only assistant for Odoo 18 and 20. Use `search` to find models and fields, then `execute` to compute the answer. Always state how numbers were computed.',
    },
  );
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'search',
    { title: 'Search the Odoo data model', description: SEARCH_DESCRIPTION, inputSchema: { code: z.string().min(1) }, annotations },
    async ({ code }) => asToolResult(await core.search(code)),
  );
  server.registerTool(
    'execute',
    { title: 'Run a read-only Odoo query script', description: EXECUTE_DESCRIPTION, inputSchema: { code: z.string().min(1) }, annotations },
    async ({ code }) => asToolResult(await core.execute(code)),
  );

  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  process.stderr.write(`odoo-code-mode-mcp: ${(err as Error).message}\n`);
  process.exit(1);
});
