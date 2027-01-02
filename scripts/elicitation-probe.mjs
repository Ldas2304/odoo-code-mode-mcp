#!/usr/bin/env node
/**
 * Elicitation probe: a throwaway MCP server (stdio) that checks what confirmation dialogs an
 * MCP client can show, before write support relies on them. It touches no Odoo and no data.
 *
 * Tools (ask the AI to call them one by one):
 *   probe_info         client name, version and declared elicitation capabilities
 *   probe_confirm      one dialog listing 3 fictional changes, accept or decline   (Q 2a)
 *   probe_reason       a text field pre-filled with a draft reason, editable        (Q 3a)
 *   probe_checklist    a multi-select list, one entry per change                    (Q 2c)
 *
 * Each tool returns what the client sent back: action accept / decline / cancel and the
 * content, or the error when the client cannot show the dialog.
 *
 * Claude Code:    claude mcp add elicitation-probe -- node /path/to/scripts/elicitation-probe.mjs
 * HTTP (v3 test): node scripts/elicitation-probe.mjs --http 8788   → POST/GET/DELETE /mcp
 *                 Streamable HTTP with sessions (the dialog is a request from server to client),
 *                 no authentication: it has no data. Put it behind a tunnel only while testing.
 * Claude Desktop: add to claude_desktop_config.json under "mcpServers":
 *                 "elicitation-probe": { "command": "node", "args": ["/path/to/scripts/elicitation-probe.mjs"] }
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const WAIT = { timeout: 10 * 60 * 1000 }; // a person may take a while to answer

const CHANGES = [
  'Đề nghị TT-0007 (Thanh toán, 12.500.000 ₫): Chờ duyệt → Đã duyệt',
  'Đề nghị TT-0009 (Mua sắm, 3.200.000 ₫): Chờ duyệt → Đã duyệt',
  'Cơ hội "Lắp đặt kho Bình Dương": Đề xuất → Đàm phán',
];

function buildServer() {
const server = new McpServer({ name: 'elicitation-probe', version: '0.0.2' });
const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

// relatedRequestId: send the dialog on the tool call's own response stream. Without it the
// request goes to the standalone GET stream, which proxies such as Cloudflare may buffer.
async function ask(params, extra) {
  const started = Date.now();
  try {
    const res = await server.server.elicitInput(params, { ...WAIT, relatedRequestId: extra?.requestId });
    return text({ shown: true, seconds: Math.round((Date.now() - started) / 1000), ...res });
  } catch (err) {
    return text({ shown: false, error: err.message });
  }
}

server.registerTool(
  'probe_info',
  { description: 'Report the MCP client name, version and its declared elicitation capabilities.', inputSchema: {} },
  async () =>
    text({
      client: server.server.getClientVersion() ?? null,
      elicitation: server.server.getClientCapabilities()?.elicitation ?? null,
    }),
);

server.registerTool(
  'probe_confirm',
  { description: 'Show one confirmation dialog listing 3 fictional changes (test only, nothing is changed).', inputSchema: {} },
  async (_args, extra) =>
    ask({
      mode: 'form',
      message: `[THỬ NGHIỆM, không thay đổi gì]\nAI muốn thực hiện ${CHANGES.length} thay đổi:\n${CHANGES.map((c, i) => `${i + 1}. ${c}`).join('\n')}\n\nĐồng ý tất cả?`,
      requestedSchema: { type: 'object', properties: {} },
    }, extra),
);

server.registerTool(
  'probe_reason',
  { description: 'Show a dialog with a reject reason pre-filled by the AI that the user can edit (test only).', inputSchema: {} },
  async (_args, extra) =>
    ask({
      mode: 'form',
      message: '[THỬ NGHIỆM] Từ chối đề nghị TT-0011 (Thanh toán, 45.000.000 ₫). Sửa lý do nếu cần, rồi đồng ý.',
      requestedSchema: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            title: 'Lý do từ chối',
            default: 'Thiếu hóa đơn VAT đính kèm',
            minLength: 3,
          },
        },
        required: ['reason'],
      },
    }, extra),
);

server.registerTool(
  'probe_checklist',
  { description: 'Show a dialog where the user ticks which of 3 fictional changes to apply (test only).', inputSchema: {} },
  async (_args, extra) =>
    ask({
      mode: 'form',
      message: '[THỬ NGHIỆM] Chọn những thay đổi được thực hiện. Bỏ chọn dòng nào thì dòng đó không chạy.',
      requestedSchema: {
        type: 'object',
        properties: {
          apply: {
            type: 'array',
            title: 'Thay đổi',
            items: { type: 'string', enum: CHANGES },
            default: CHANGES,
          },
        },
        required: ['apply'],
      },
    }, extra),
);

return server;
}

const httpAt = process.argv.indexOf('--http');
if (httpAt === -1) {
  await buildServer().connect(new StdioServerTransport());
} else {
  const port = Number(process.argv[httpAt + 1] || 8788);
  const sessions = new Map(); // session id -> transport
  const log = (msg) => process.stderr.write(`${new Date().toISOString()} ${msg}
`);
  createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    let body;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
      } catch {
        res.writeHead(400).end('bad json');
        return;
      }
    }
    const sid = req.headers['mcp-session-id'];
    let transport = typeof sid === 'string' ? sessions.get(sid) : undefined;
    if (!transport) {
      const isInit = req.method === 'POST' && [body].flat().some((m) => m?.method === 'initialize');
      if (!isInit) {
        res.writeHead(sid ? 404 : 400, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'No valid session' }, id: null }));
        return;
      }
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, transport);
          log(`session ${id.slice(0, 8)} from ${req.headers['user-agent'] ?? '?'}`);
        },
      });
      transport.onclose = () => transport.sessionId && sessions.delete(transport.sessionId);
      await buildServer().connect(transport);
    }
    log(`${req.method} ${body?.method ?? (Array.isArray(body) ? 'batch' : '')}`);
    await transport.handleRequest(req, res, body);
  }).listen(port, '127.0.0.1', () => log(`elicitation-probe on http://127.0.0.1:${port}/mcp`));
}
