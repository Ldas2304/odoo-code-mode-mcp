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
 * Claude Desktop: add to claude_desktop_config.json under "mcpServers":
 *                 "elicitation-probe": { "command": "node", "args": ["/path/to/scripts/elicitation-probe.mjs"] }
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = new McpServer({ name: 'elicitation-probe', version: '0.0.1' });
const WAIT = { timeout: 10 * 60 * 1000 }; // a person may take a while to answer

const CHANGES = [
  'Đề nghị TT-0007 (Thanh toán, 12.500.000 ₫): Chờ duyệt → Đã duyệt',
  'Đề nghị TT-0009 (Mua sắm, 3.200.000 ₫): Chờ duyệt → Đã duyệt',
  'Cơ hội "Lắp đặt kho Bình Dương": Đề xuất → Đàm phán',
];

const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

async function ask(params) {
  const started = Date.now();
  try {
    const res = await server.server.elicitInput(params, WAIT);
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
  async () =>
    ask({
      mode: 'form',
      message: `[THỬ NGHIỆM, không thay đổi gì]\nAI muốn thực hiện ${CHANGES.length} thay đổi:\n${CHANGES.map((c, i) => `${i + 1}. ${c}`).join('\n')}\n\nĐồng ý tất cả?`,
      requestedSchema: { type: 'object', properties: {} },
    }),
);

server.registerTool(
  'probe_reason',
  { description: 'Show a dialog with a reject reason pre-filled by the AI that the user can edit (test only).', inputSchema: {} },
  async () =>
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
    }),
);

server.registerTool(
  'probe_checklist',
  { description: 'Show a dialog where the user ticks which of 3 fictional changes to apply (test only).', inputSchema: {} },
  async () =>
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
    }),
);

await server.connect(new StdioServerTransport());
