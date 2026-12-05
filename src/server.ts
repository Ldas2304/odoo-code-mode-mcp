#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { CodeModeCore } from './core.js';
import { buildMcpServer } from './mcp.js';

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
  if (core.writesOff === 'read-only-key') {
    process.stderr.write('odoo-code-mode-mcp: ODOO_MCP_WRITES is set but the API key is read-only ("ro_..."): writes are off (BR-25)\n');
  }
  core.warmUp(); // G-02: load or build the spec now rather than on the first question
  await buildMcpServer(core, config.limits).connect(new StdioServerTransport());
}

main().catch((err) => {
  process.stderr.write(`odoo-code-mode-mcp: ${(err as Error).message}\n`);
  process.exit(1);
});
