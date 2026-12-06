#!/usr/bin/env node
/**
 * v3: the same server over Streamable HTTP, for Claude web, mobile and remote clients.
 * Sign-in is OAuth (src/auth.ts): each person enters their own Odoo login and API key once,
 * and every session runs with that person's rights. The stdio server (server.ts) is unchanged.
 *
 *   ODOO_URL, ODOO_DB             the Odoo every user signs in to
 *   ODOO_MCP_PUBLIC_URL           https URL clients use (e.g. the Cloudflare tunnel)
 *   ODOO_MCP_HTTP_SECRET          ≥ 32 characters; encrypts the stored API keys
 *   ODOO_MCP_HTTP_PORT            default 8787, listens on 127.0.0.1 only (put a tunnel or proxy in front)
 *   ODOO_MCP_HTTP_STORE           default ~/.odoo-code-mode-mcp/http/store.json
 *   other ODOO_MCP_* variables    as for the stdio server (writes, hidden list, limits, log)
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import express, { type Request, type Response } from 'express';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AuthStore, OdooOAuthProvider } from './auth.js';
import { type Config, loadConfig } from './config.js';
import { CodeModeCore } from './core.js';
import { buildMcpServer } from './mcp.js';
import { OdooClient } from './odoo-client.js';

const log = (msg: string) => process.stderr.write(`odoo-code-mode-mcp-http: ${msg}\n`);

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing ${name}`);
  return v;
}

/** `fetchImpl` lets tests talk to a fake Odoo. */
export function createApp(base: Config, publicUrl: URL, store: AuthStore, fetchImpl?: typeof fetch) {
  const check = async (login: string, apiKey: string) => {
    const client = new OdooClient(base.url, base.db, login, apiKey, fetchImpl);
    await client.version();
    await client.authenticate();
  };
  const provider = new OdooOAuthProvider(store, check, { odooUrl: base.url, db: base.db });
  const mcpUrl = new URL('/mcp', publicUrl);

  /** One core per person, rebuilt when their key changes (signed in again). */
  const cores = new Map<string, { key: string; core: Promise<CodeModeCore> }>();
  const coreFor = (login: string): Promise<CodeModeCore> => {
    const key = store.getKey(login);
    if (!key) throw new Error('Signed out');
    const hit = cores.get(login);
    if (hit && hit.key === key) return hit.core;
    const core = (async () => {
      const c = new CodeModeCore({ ...base, login, apiKey: key }, fetchImpl ? new OdooClient(base.url, base.db, login, key, fetchImpl) : undefined);
      await c.init();
      c.warmUp();
      return c;
    })();
    core.catch(() => cores.delete(login)); // retry on the next call
    cores.set(login, { key, core });
    return core;
  };

  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; login: string }>();

  const app = express();
  app.set('trust proxy', 1); // behind one tunnel or reverse proxy: rate limits use the client address
  app.use(mcpAuthRouter({
    provider,
    issuerUrl: publicUrl,
    resourceServerUrl: mcpUrl,
    scopesSupported: ['odoo'],
    resourceName: 'Odoo Code Mode MCP',
  }));

  app.post('/login', express.urlencoded({ extended: false, limit: '16kb' }), async (req: Request, res: Response) => {
    const { id = '', login = '', api_key: apiKey = '' } = (req.body ?? {}) as Record<string, string>;
    const out = await provider.login(String(id), String(login), String(apiKey));
    if ('redirect' in out) {
      log(`signed in: ${String(login).trim()}`);
      res.redirect(302, out.redirect);
    } else {
      res.status(out.error === 'expired' ? 400 : 401).type('html').send(out.page);
    }
  });

  const auth = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });

  app.all('/mcp', auth, express.json({ limit: '1mb' }), async (req: Request, res: Response) => {
    const login = String(req.auth?.extra?.login ?? '');
    const sid = req.headers['mcp-session-id'];
    let session = typeof sid === 'string' ? sessions.get(sid) : undefined;
    if (session && session.login !== login) {
      res.status(403).json({ jsonrpc: '2.0', error: { code: -32000, message: 'This session belongs to another user' }, id: null });
      return;
    }
    if (!session) {
      const isInit = req.method === 'POST' && [req.body].flat().some((m) => m?.method === 'initialize');
      if (!isInit) {
        res.status(sid ? 404 : 400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'No valid session' }, id: null });
        return;
      }
      let core: CodeModeCore;
      try {
        core = await coreFor(login);
      } catch (err) {
        res.status(502).json({ jsonrpc: '2.0', error: { code: -32000, message: `Odoo: ${(err as Error).message}` }, id: null });
        return;
      }
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, login });
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      await buildMcpServer(core, base.limits).connect(transport);
      session = { transport, login };
    }
    await session.transport.handleRequest(req, res, req.body);
  });

  return { app, provider, sessions };
}

async function main(): Promise<void> {
  const base = loadConfig(process.env, { perUser: true });
  const publicUrl = new URL(required('ODOO_MCP_PUBLIC_URL'));
  const store = new AuthStore(
    process.env.ODOO_MCP_HTTP_STORE?.trim() || join(homedir(), '.odoo-code-mode-mcp', 'http', 'store.json'),
    required('ODOO_MCP_HTTP_SECRET'),
  );
  const port = Number(process.env.ODOO_MCP_HTTP_PORT || 8787);
  const { app } = createApp(base, publicUrl, store);
  app.listen(port, '127.0.0.1', () => log(`listening on http://127.0.0.1:${port}, public ${publicUrl.href}mcp, Odoo ${base.url} db ${base.db}`));
}

if (process.argv[1] && /http\.(js|ts)$/.test(process.argv[1])) {
  main().catch((err) => {
    log((err as Error).message);
    process.exit(1);
  });
}
