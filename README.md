# Odoo Code Mode MCP

A **read-only lookup assistant for Odoo 18**, built as an MCP server with only two tools, following
Cloudflare's [Code Mode](https://blog.cloudflare.com/code-mode-mcp/) pattern:

| Tool | What the AI does with it |
|---|---|
| `search` | Writes JavaScript that filters a spec of every model and field the user can read |
| `execute` | Writes JavaScript that reads Odoo with the user's own API key, inside a QuickJS/WASM sandbox, and returns a small answer |

Instead of one tool per operation, the AI writes a short script for questions no Odoo screen answers,
such as *"customers with overdue invoices who still ordered this month"*, combining several models in
one call. Raw rows stay in the sandbox and only the answer reaches the conversation.

## Guarantees

- **Read-only.** Only `search`, `search_read`, `search_count`, `read`, `read_group`, `fields_get`,
  and `name_search` reach Odoo (`default_get` is blocked: some defaults consume a sequence number). Everything else is blocked before any request is sent.
- **The user's own rights.** Every call runs with the user's API key, so ACLs and record rules apply
  as in the web client. The server never uses sudo.
- **Transparent numbers.** Every `execute` result lists the queries it ran (model, method, domain,
  rows, truncated), and the AI is told to say how each number was computed.
- **Bounded runs.** 30 s, 64 MB, 100 Odoo calls and 5,000 rows per run. 80 rows per call by default,
  500 at most. 50 KB of output. Each run happens in a fresh worker thread that is killed when time
  runs out.
- **Company and time zone.** Calls carry the user's `lang`, `tz` and companies. A script may narrow the
  companies, never widen them. Odoo stores datetimes in UTC; scripts get `odoo.today()`,
  `odoo.addDays()`, `odoo.dayRange(from, to)` and `odoo.toLocal()` so that "today" or "this month"
  means the user's local days, daylight saving time included, without the AI doing the arithmetic.
- **Fast start.** The spec (one `fields_get` per model) is built when the server starts, kept on disk
  for the next start, and rebuilt in the background after an hour, so newly installed apps appear
  without restarting the client. It holds field metadata only, never records.
- **Hidden list.** Sensitive models and fields (bank accounts, contracts, payslips, private employee
  data by default) are left out of the spec and refused, even when Odoo would allow them.
- **No secrets in output.** The API key never appears in tool results, errors or the audit log, and
  Odoo tracebacks are dropped.

## Use it with Claude Code

```bash
npm install && npm run build
claude mcp add odoo \
  -e ODOO_URL=https://odoo.example.com -e ODOO_DB=mydb \
  -e ODOO_LOGIN=me@example.com -e ODOO_API_KEY=<key from Preferences → Account Security> \
  -- node /path/to/odoo-code-mode-mcp/dist/server.js
```

## Use it with Claude Desktop

Quit Claude Desktop completely (tray icon → Quit), then:

```bash
npm install && npm run build
npm run desktop -- --url https://odoo.example.com --db mydb --login me@example.com --key <api key>
```

Start Claude Desktop again: the server appears as **odoo** under the tools (🔨) menu. The script finds
the config file (`%APPDATA%\Claude\` for the classic installer, `%LOCALAPPDATA%\Claude-Data\<package>\` for the
Microsoft Store build, `~/Library/Application Support/Claude/` on macOS), keeps a timestamped backup,
and only touches `mcpServers.odoo`. `npm run desktop -- --remove` takes the server out again. Claude
Desktop stores the API key in plain text in that file, so use a key that only this server uses and
revoke it in Odoo when you stop using it.

Any other MCP client that runs stdio servers works the same way (Cursor, VS Code).

| Variable | Default | Meaning |
|---|---|---|
| `ODOO_URL`, `ODOO_DB`, `ODOO_LOGIN`, `ODOO_API_KEY` | required | Connection; use an API key, not a password |
| `ODOO_MCP_HIDDEN` | built-in list | JSON file `{ "models": [...], "fields": { "model": [...] } }` **added** to the built-in hidden list (`"replaceDefaults": true` to replace it). See `hidden.example.json` (cost prices and margins). A malformed file stops the server with a clear message |
| `ODOO_MCP_LOG` | `~/.odoo-code-mode-mcp/audit.jsonl` | Audit file (one line per `execute`, no data, no key); `off` to disable |
| `ODOO_MCP_LOG_DOMAINS` | off | `1` also logs domains (for debugging) |
| `ODOO_MCP_SPEC_CACHE` | `~/.odoo-code-mode-mcp/spec-cache` | Folder for the spec kept between restarts; `off` to disable |
| `ODOO_MCP_SPEC_TTL_MIN` | `60` | Minutes before the spec is rebuilt in the background |
| `ODOO_MCP_TIMEOUT_MS`, `ODOO_MCP_MEMORY_MB`, `ODOO_MCP_MAX_RPC`, `ODOO_MCP_MAX_OUTPUT_KB`, `ODOO_MCP_DEFAULT_LIMIT`, `ODOO_MCP_MAX_LIMIT`, `ODOO_MCP_MAX_TOTAL_ROWS` | see above | Limits |

The server refuses to start on anything other than Odoo 18.

## On a Linux server

QuickJS is WebAssembly, so `npm install` needs no compiler on x64, ARM or Alpine. v1 is stdio only,
with one process per user on their own machine. An HTTP transport for a shared server is planned:
`src/core.ts` does not depend on the transport.

## Development

```bash
npm test                                          # unit tests (fake Odoo)
docker compose -f test/odoo/docker-compose.yml up -d
npm run seed                                      # Odoo 18 + demo data + one user per role
npm run test:it                                   # integration tests against real Odoo 18
docker compose -f test/odoo/docker-compose.yml down -v
```

Requirements, the signed mockup and the acceptance report are in `docs/requirements/`. The Odoo 18
behaviour the code relies on is cited from source in `docs/context-brief.md`.

## License

MIT
