/** The built server (dist/) over real MCP stdio, as an AI client sees it. Run `npm run build` first. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';
import { targets } from './env.js';

const d = targets.length ? describe.each(targets.map((t) => [t.major, t] as const)) : describe.skip.each([[0, null as never]]);

d('MCP stdio (dist build), Odoo %i', (_major, { configFor }) => {
  it('lists two read-only tools and answers search and execute', async () => {
    const c = configFor('accountant');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/server.js'],
      env: { ...process.env, ODOO_URL: c.url, ODOO_DB: c.db, ODOO_LOGIN: c.login, ODOO_API_KEY: c.apiKey, ODOO_MCP_LOG: 'off' } as Record<string, string>,
    });
    const client = new Client({ name: 'it', version: '1.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['execute', 'search']);
      for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);

      const s = await client.callTool({ name: 'search', arguments: { code: `return spec.models.filter(m => m.model === 'sale.order').length` } });
      expect(JSON.parse((s.content as { text: string }[])[0].text)).toMatchObject({ ok: true, result: 1 });

      const e = await client.callTool({ name: 'execute', arguments: { code: `return await odoo.searchCount('sale.order', [['state', '=', 'sale']])` } });
      const out = JSON.parse((e.content as { text: string }[])[0].text);
      expect(out.ok).toBe(true);
      expect(out.result).toBeGreaterThan(0);
      expect(out.queries[0]).toMatchObject({ model: 'sale.order', method: 'search_count' });

      const w = await client.callTool({ name: 'execute', arguments: { code: `return await odoo.call('sale.order', 'action_cancel', [[1]])` } });
      expect(w.isError).toBe(true);
      expect(JSON.stringify(w)).not.toContain(c.apiKey);
    } finally {
      await client.close();
    }
  });
});
