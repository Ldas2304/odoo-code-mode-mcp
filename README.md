<div align="center">

# Odoo Code Mode MCP

**Ask your Odoo 18 and 20 questions in plain language. Get numbers you can check.**

[![CI](https://github.com/Ldas2304/odoo-code-mode-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Ldas2304/odoo-code-mode-mcp/actions/workflows/ci.yml)
[![Odoo 18 | 20](https://img.shields.io/badge/Odoo-18.0%20%7C%2020.0-714B67)](https://www.odoo.com)
[![MCP](https://img.shields.io/badge/MCP-stdio%20%7C%20HTTP-black)](https://modelcontextprotocol.io)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[Overview](#overview) • [How it works](#how-it-works) • [Getting started](#getting-started) • [Configuration](#configuration) • [Development](#development) • [User guide (Vietnamese)](docs/guide/README.md)

</div>

This is a [Model Context Protocol](https://modelcontextprotocol.io) server that lets Claude, or any other MCP client, answer questions about an Odoo 18 or Odoo 20 database with the access rights of the person asking. It is read-only unless an administrator allows a short list of changes, such as approvals or moving a pipeline stage; every batch of changes is then shown to the user in a confirmation dialog first:

> *"Which customers have overdue invoices but still ordered this month?"*
>
> **Acme Corporation**: 31,750 overdue; 2 orders this month (5,000).
> *How it was computed: posted customer invoices in `account.move` that are past due and unpaid, grouped by partner; confirmed orders in `sale.order` since 1 December 00:00 local time. Nothing was truncated.*
>
> <sub>Odoo demo data, answered by Claude Sonnet during acceptance testing.</sub>

## Overview

Most Odoo MCP servers expose one tool per operation (`search_partners`, `get_invoice`, …), so the AI pulls raw rows into the chat one call at a time. This server follows Cloudflare's [Code Mode](https://blog.cloudflare.com/code-mode-mcp/) pattern instead and has **two tools**:

| Tool | What the AI does with it |
|---|---|
| `search` | Writes JavaScript that filters a spec of every model and field the user can read, to find the right names |
| `execute` | Writes JavaScript that reads Odoo through a read-only API inside a sandbox, and returns a small answer. With writes allowed, it can also propose changes, which run only after the user confirms them |

A single `execute` call can combine sales, invoices and stock in one script. Raw rows stay in the sandbox and only the answer reaches the conversation. In our measurements, the server adds about 2,000 tokens to a typical question.

Key features:

- **Read-only by default.** Only `search`, `search_read`, `search_count`, `read`, `read_group`, `fields_get` and `name_search` reach Odoo from a script. Any other method is refused before a request is sent. On Odoo 20 you can also give it a read-only API key, so Odoo itself refuses any write.
- **Changes only with a person's yes.** An administrator can allow specific fields and methods per model ([`writes.example.json`](writes.example.json): approve or reject requests, move CRM and project stages). Changes a script proposes are queued, not run. When the script ends, the user sees one dialog (MCP elicitation) listing each record by name with old → new values read from Odoo, and accepts all or none of the proposals; accepted changes run sequentially and can stop part-way. The AI cannot answer that dialog, and clients that cannot show it get no writes at all.
- **One API for Odoo 18 and 20.** Scripts are written the same way for both. The server talks JSON-RPC to Odoo 18 and the newer JSON-2 API to Odoo 20, and maps Odoo 20's changed `read_group` back to the Odoo 18 shape.
- **The user's own rights.** Every call runs with the user's API key, so access rights and record rules apply exactly as in the web client. The server never uses `sudo`.
- **Numbers you can check.** Every result lists the queries that produced it, and the AI is told to add a "How it was computed" line.
- **A hidden list on top of Odoo rights.** By default, bank accounts, contracts, payslips and private employee data stay hidden, even when Odoo would allow them. You can add your own entries, such as cost prices or margins.
- **Local time done right.** Odoo stores datetimes in UTC. Built-in helpers make "today" and "this month" mean the user's local days, daylight saving time included.
- **Bounded and sandboxed.** Scripts run in [QuickJS](https://github.com/justjake/quickjs-emscripten) (WebAssembly) in a worker thread. They have no network, file system or process access, and are limited in time, memory, Odoo calls and rows.

> [!IMPORTANT]
> Query results are sent to the AI provider as part of the conversation. Before you connect a production database, check that your company allows this, and use a business plan of your AI client.

## How it works

```mermaid
sequenceDiagram
    participant U as User
    participant C as Claude (MCP client)
    participant S as Odoo Code Mode MCP
    participant Q as QuickJS sandbox
    participant O as Odoo 18 or 20

    U->>C: "Overdue customers who still ordered this month?"
    C->>S: search(code)
    S->>Q: run code against the spec
    Q-->>C: model and field names
    C->>S: execute(code)
    S->>Q: run code
    Q->>S: odoo.readGroup(...)
    S->>S: read-only policy, hidden list, limits
    S->>O: JSON-RPC (18) or JSON-2 (20), user's API key
    O-->>Q: rows (they stay in the sandbox)
    Q-->>C: small answer + list of queries
    C-->>U: answer + "How it was computed"
```

Scripts in `execute` get a small API:

```js
const today = odoo.today();                                  // local date, e.g. "2026-12-04"
const month = odoo.dayRange(today.slice(0, 8) + '01', today); // UTC bounds of this month, local time
const groups = await odoo.readGroup('sale.order',
  [['state', '=', 'sale'], ['date_order', '>=', month.start], ['date_order', '<', month.end]],
  ['amount_total:sum'], ['partner_id']);
return groups.map(g => ({ customer: g.partner_id[1], orders: g.partner_id_count, total: g.amount_total }));
```

| Function | Purpose |
|---|---|
| `odoo.searchRead`, `search`, `searchCount`, `read`, `readGroup`, `nameSearch`, `fieldsGet`, `call` | Read methods, with Odoo's usual arguments |
| `odoo.today`, `addDays`, `dayRange`, `toLocal`, `toUtc` | Date helpers in the user's time zone |
| `odoo.user` | `{ id, name, lang, tz, companies, currentCompanyId }` |

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org) 22.12 or later.
- An Odoo **18** or **20** database you can reach over HTTP(S). The server refuses to start on other versions.
- An Odoo API key. In Odoo, open **Preferences → Account Security**:
  - Odoo 20: click **Create Read-only API Key** (recommended; the key starts with `ro_` and Odoo refuses any write) or **New API Key**. The server accepts both.
  - Odoo 18: click **New API Key**. Odoo 18 has no read-only keys, so read-only is enforced by the server.

```bash
git clone https://github.com/Ldas2304/odoo-code-mode-mcp.git
cd odoo-code-mode-mcp
npm install
npm run build
```

### Claude Desktop

Quit Claude Desktop completely (tray icon → **Quit**), then run:

```bash
npm run desktop -- --url https://odoo.example.com --db mydb --login me@example.com --key <api-key>
```

Start Claude Desktop again. The server appears as **odoo** in the tools menu.

The script finds the configuration file of the classic installer, the Microsoft Store build or macOS. It keeps a timestamped backup and only changes the `mcpServers.odoo` entry. To take the server out again, run `npm run desktop -- --remove`.

> [!WARNING]
> Claude Desktop stores the API key in plain text in its configuration file. Create a key that only this server uses, and revoke it in Odoo when you stop using it.

### Claude Code

```bash
claude mcp add odoo \
  -e ODOO_URL=https://odoo.example.com -e ODOO_DB=mydb \
  -e ODOO_LOGIN=me@example.com -e ODOO_API_KEY=<api-key> \
  -- node /path/to/odoo-code-mode-mcp/dist/server.js
```

Other MCP clients that start stdio servers should work the same way. Only Claude Desktop and Claude Code have been tested.

### Remote server over HTTP (OAuth)

`dist/http.js` runs the same tools once, on a server, over [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http). Clients connect with a URL and each person signs in with their **own** Odoo login and API key through OAuth 2.1 (dynamic client registration, PKCE, rotating refresh tokens). The key is checked against Odoo, stored encrypted (AES-256-GCM) on the server and never reaches the client or the AI.

```bash
ODOO_URL=https://odoo.example.com ODOO_DB=mydb ODOO_MCP_PUBLIC_URL=https://mcp.example.com ODOO_MCP_HTTP_SECRET=$(openssl rand -hex 32) node dist/http.js          # listens on 127.0.0.1:8787; put an HTTPS tunnel or proxy in front

claude mcp add --transport http --scope user odoo-http https://mcp.example.com/mcp
# then /mcp → odoo-http → Authenticate, and sign in in the browser
```

Tested end to end with Claude Code behind a Cloudflare tunnel (reads, and a write confirmed in the dialog). Claude web custom connectors have not been tested. Setup: [Nối MCP qua HTTP](docs/guide/how-to/ket-noi-qua-http.md); how the sign-in works and the security review: [Luồng đăng nhập qua HTTP](docs/guide/explanation/luong-http-oauth.md) (Vietnamese).

## Configuration

All settings are environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `ODOO_URL`, `ODOO_DB`, `ODOO_LOGIN`, `ODOO_API_KEY` | *required* | Connection. Use an API key, not a password. |
| `ODOO_MCP_HIDDEN` | built-in list | JSON file of extra models and fields to hide (see below) |
| `ODOO_MCP_LOG` | `~/.odoo-code-mode-mcp/audit.jsonl` | Audit file with one line per `execute`, without data or key. `off` disables it for read-only mode only. Confirmed writes require a writable audit log. |
| `ODOO_MCP_LOG_DOMAINS` | off | `1` also logs the query domains (for debugging) |
| `ODOO_MCP_SPEC_CACHE` | `~/.odoo-code-mode-mcp/spec-cache` | Where the spec (field metadata, no records) is kept between restarts. `off` disables it. |
| `ODOO_MCP_SPEC_TTL_MIN` | `60` | Minutes before the spec is rebuilt in the background |
| `ODOO_MCP_TIMEOUT_MS` | `60000` | Time limit per script (the time a confirmation dialog stays open does not count) |
| `ODOO_MCP_MEMORY_MB` / `ODOO_MCP_SEARCH_MEMORY_MB` | `128` / `256` | Sandbox memory for `execute` / `search` |
| `ODOO_MCP_MAX_RPC` | `200` | Odoo calls per script |
| `ODOO_MCP_DEFAULT_LIMIT` / `ODOO_MCP_MAX_LIMIT` | `80` / `500` | Rows per call when no limit is given / at most |
| `ODOO_MCP_MAX_TOTAL_ROWS` | `10000` | Rows per script |
| `ODOO_MCP_MAX_OUTPUT_KB` | `50` | Maximum size of the returned answer |
| `ODOO_MCP_REQUIRE_RO_KEY` | off | Odoo 20 only: `1` requires a recognized read-only key; keys of unknown privileges and read-write keys are refused. Cannot be combined with `ODOO_MCP_WRITES`. |
| `ODOO_MCP_WRITES` | off (read-only) | JSON file of the changes the assistant may propose (see below) |
| `ODOO_MCP_MAX_CHANGES` | `20` | Changes (records) one script may propose |
| `ODOO_MCP_CONFIRM_TIMEOUT_MIN` | `10` | Minutes the confirmation dialog waits for an answer |

### Hiding more data

Point `ODOO_MCP_HIDDEN` to a JSON file. Its entries are **added** to the built-in list:

```json
{
  "models": ["stock.valuation.layer"],
  "fields": {
    "product.product": ["standard_price"],
    "sale.order.line": ["purchase_price", "margin", "margin_percent"]
  }
}
```

A hidden field is refused everywhere it could leak:
- field lists;
- domains, including related paths;
- `read_group` aggregates and groupings;
- sort orders.

[`hidden.example.json`](hidden.example.json) covers cost prices, stock valuation and margins on both versions. Add `"replaceDefaults": true` only if you really mean to drop the built-in list. If the file is malformed, the server stops and names the problem.

> [!TIP]
> Odoo's own access rights remain the main protection: the assistant never shows a user anything they could not open in the web client. Use the hidden list for data that a role may see in Odoo but that should not reach an AI.

### Allowing changes

Point `ODOO_MCP_WRITES` to a JSON file that lists, per model, the fields `odoo.write` may change and the methods `odoo.action` may call, with the only arguments each accepts:

```json
{
  "models": {
    "crm.lead": {
      "display": ["partner_id", "expected_revenue"],
      "fields": ["stage_id"],
      "methods": {
        "action_set_won": { "label": "Mark as won" },
        "action_set_lost": { "label": "Mark as lost", "params": { "lost_reason_id": { "kind": "value", "relation": "crm.lost.reason" } } }
      }
    },
    "mla.request": {
      "display": ["type_id", "amount", "requester_id"],
      "methods": {
        "action_approval_approve": { "label": "Approve" },
        "action_approval_reject": { "label": "Reject", "params": { "reason": { "kind": "reason" } } }
      }
    }
  }
}
```

- A script calls `odoo.write('crm.lead', [12], { stage_id: 3 })` or `odoo.action('mla.request', 'action_approval_reject', [11], { reason: '…' })`. Anything outside the file is refused inside the sandbox; private methods and `create`, `copy`, `unlink`, `write`, `update`, `sudo`, `with_user`… cannot be listed at all.
- When the script ends, the server reads each record's name, the `display` fields and the old values with the user's rights, and asks the client to show one dialog. A `"kind": "reason"` argument is an editable box pre-filled with the AI's draft.
- On acceptance the changes run one by one with the user's key; the first Odoo error stops the rest. A method that answers with a form asking for more input (a wizard) counts as not done, and each call has 60 s. Numbers are shown with every digit and datetimes are marked UTC. Odoo's own rights and checks apply as usual (for example "not your turn to approve"). A note "done through the AI assistant" is posted in the chatter of each changed record (`"chatterNote": false` turns it off).
- The audit log records the choice (accepted, declined, closed, timed out, unsupported) and the outcome of each change, without field values or reasons. The log includes the Odoo actor UID, a stable hash identifying the Odoo URL/database, and per-execution correlation ID (also returned by execute). Restrict the audit file and its directory to the service user; check existing permissions or Windows ACLs. An accepted batch gets a flushed `before-run` line before the first change runs; if that audit entry cannot be saved, no change runs. The server re-reads the complete preview before execution, including visible `write_date` where available. If any target or referenced record cannot be verified, or a preview value changes, the whole batch stops and needs a new proposal. Odoo RPC reads and writes are separate calls, so this check is not an atomic compare-and-write; actions may still conflict with concurrent Odoo transactions.

> [!NOTE]
> The dialog needs a client with MCP form elicitation, such as Claude Code. Claude Desktop does not support it today (checked with [`scripts/elicitation-probe.mjs`](scripts/elicitation-probe.mjs)), so Desktop users can read but not write. An Odoo 20 read-only key also turns writes off.

## Development

```bash
npm test               # unit tests against a fake Odoo (both protocols)
npm run seed           # Odoo 18 in Docker + demo data + one user per role
npm run seed:20        # the same for Odoo 20
npm run test:it        # integration tests against every seeded Odoo
npm run seed:mla -- <path>/multi_level_approval   # database ocm_mla for the write tests
```

| Test Odoo | URL | Keys (ignored by git) | Claude Desktop |
|---|---|---|---|
| 18 | `http://127.0.0.1:8169` | `test/odoo/.keys.json` | `npm run desktop -- --from-seed accountant` |
| 20 | `http://127.0.0.1:8170` | `test/odoo20/.keys.json` | `npm run desktop -- --from-seed accountant --odoo 20` |

Both keep their data in a Docker volume, and `npm run seed` can be run again safely. The same integration tests run on each seeded version; a version without keys is skipped.

When the test Odoo runs on another machine and listens only on its own `127.0.0.1`, start the server through [`scripts/ssh-tunnel.mjs`](scripts/ssh-tunnel.mjs) (command `node`, that script as argument, plus `OCM_SSH_HOST`, `OCM_SSH_LOCAL_PORT` and `ODOO_URL=http://127.0.0.1:<local port>`): it opens an SSH tunnel for as long as the server runs, without opening any port on the network. A local port that is already open is reused only if it answers as Odoo; otherwise the script stops, since whatever listens there would see the API key. If the script is killed hard, a small guard process closes the tunnel.

| Path | Contents |
|---|---|
| `src/` | `server.ts` (entry point), `mcp.ts` (MCP tools, confirmation dialog), `core.ts` (transport-independent core), `policy.ts` (read-only rules, hidden list, limits), `writes.ts` (allowlist, queued changes, dialog, running), `dialect.ts` (Odoo 20 mapping), `odoo-client.ts` (JSON-RPC and JSON-2), `sandbox*.ts` (QuickJS worker), `spec.ts`, `timezone.ts` |
| `docs/guide/` | User and admin guide in Vietnamese: tutorial, how-to guides, reference, explanations |
| `docs/requirements/` | Business rules, acceptance scenarios, screen mockup and acceptance report |
| `docs/context-brief.md` | The Odoo 18 and 20 behaviour the code relies on, cited from source |

> [!NOTE]
> The stdio server (`src/server.ts`) runs one process per user on their own machine. The HTTP server (`src/http.ts`, see above) reuses the same core for a shared server; `src/core.ts` does not depend on the transport.
