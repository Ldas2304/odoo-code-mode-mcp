/**
 * v3 HTTP server: the whole OAuth sign-in (dynamic registration, PKCE, login page checked
 * against Odoo, token, refresh) and MCP over Streamable HTTP with the issued token.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthStore } from '../../src/auth.js';
import { createApp } from '../../src/http.js';
import { API_KEY, FakeOdoo, testConfig } from './fake-odoo.js';

const SECRET = 'x'.repeat(40);
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

let base: string;
let storeFile: string;
let store: AuthStore;
let close: () => void;

beforeAll(async () => {
  storeFile = join(mkdtempSync(join(tmpdir(), 'ocm-http-')), 'store.json');
  store = new AuthStore(storeFile, SECRET);
  const fake = new FakeOdoo();
  // the public URL is only known once the port is: start, then build the app on that URL
  const { createServer } = await import('node:http');
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { app } = createApp(testConfig({ login: '', apiKey: '', logFile: null }), new URL(base), store, fake.fetch);
  server.on('request', app);
  close = () => server.close();
});
afterAll(() => close());

const form = (o: Record<string, string>) => new URLSearchParams(o);

async function signIn(apiKey = API_KEY) {
  const reg = await fetch(`${base}/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Claude', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
  });
  expect(reg.status).toBe(201);
  const client = (await reg.json()) as { client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authz = await fetch(`${base}/authorize?${form({
    response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1',
  })}`, { redirect: 'manual' });
  expect(authz.status).toBe(200);
  const page = await authz.text();
  const id = /name="id" value="([^"]+)"/.exec(page)![1];
  const login = await fetch(`${base}/login`, { method: 'POST', body: form({ id, login: 'demo', api_key: apiKey }), redirect: 'manual' });
  return { client, verifier, page, login, id };
}

async function tokens(clientId: string, verifier: string, location: string) {
  const code = new URL(location).searchParams.get('code')!;
  const res = await fetch(`${base}/token`, {
    method: 'POST', body: form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
}

const mcpClient = async (token: string) => {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return c;
};

describe('v3 HTTP server with OAuth sign-in', () => {
  it('without a token /mcp answers 401 and points to the resource metadata (Claude starts sign-in from that)', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/mcp');
    const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json() as Record<string, unknown>;
    expect(meta).toMatchObject({ registration_endpoint: `${base}/register`, code_challenge_methods_supported: ['S256'] });
  });

  it('a wrong API key is refused on the login page, with Odoo\'s reason; no code is issued', async () => {
    const { login } = await signIn('wrong-key');
    expect(login.status).toBe(401);
    expect(await login.text()).toContain('Odoo không chấp nhận');
  });

  it('sign in, get tokens with PKCE, then use MCP with the person\'s own Odoo key', async () => {
    const { client, verifier, page, login } = await signIn();
    expect(page).toContain('database');
    expect(login.status).toBe(302);
    const location = login.headers.get('location')!;
    expect(location).toMatch(/^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=.+&state=st-1$/);
    const t = await tokens(client.client_id, verifier, location);
    expect(t.expires_in).toBe(3600);

    const c = await mcpClient(t.access_token);
    expect((await c.listTools()).tools.map((x) => x.name).sort()).toEqual(['execute', 'search']);
    const out = await c.callTool({ name: 'execute', arguments: { code: 'return odoo.user' } });
    expect(JSON.stringify(out.content)).toContain('Demo User');
    await c.close();

    // the code works once only
    const again = await fetch(`${base}/token`, {
      method: 'POST', body: form({ grant_type: 'authorization_code', code: new URL(location).searchParams.get('code')!, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT }),
    });
    expect(again.status).toBe(400);
  });

  it('a wrong PKCE verifier gets no token', async () => {
    const { client, login } = await signIn();
    const code = new URL(login.headers.get('location')!).searchParams.get('code')!;
    const res = await fetch(`${base}/token`, {
      method: 'POST', body: form({ grant_type: 'authorization_code', code, code_verifier: randomBytes(32).toString('base64url'), client_id: client.client_id, redirect_uri: REDIRECT }),
    });
    expect(res.status).toBe(400);
  });

  it('refresh rotates the refresh token; the old one stops working', async () => {
    const { client, verifier, login } = await signIn();
    const t = await tokens(client.client_id, verifier, login.headers.get('location')!);
    const refresh = (rt: string) => fetch(`${base}/token`, { method: 'POST', body: form({ grant_type: 'refresh_token', refresh_token: rt, client_id: client.client_id }) });
    const r1 = await refresh(t.refresh_token);
    expect(r1.status).toBe(200);
    const t2 = (await r1.json()) as { access_token: string };
    expect(t2.access_token).not.toBe(t.access_token);
    expect((await refresh(t.refresh_token)).status).toBe(400);
  });

  it('a session cannot be used with another person\'s token', async () => {
    const { client, verifier, login } = await signIn();
    const t = await tokens(client.client_id, verifier, login.headers.get('location')!);
    const init = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${t.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
    });
    const sid = init.headers.get('mcp-session-id')!;
    expect(sid).toBeTruthy();
    store.setKey('someone_else', 'their-key');
    const other = store.issue('access', 'someone_else', client.client_id, [], 3600);
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${other}`, 'mcp-session-id': sid, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(res.status).toBe(403);
  });

  it('the store keeps the API key encrypted and only hashes of tokens', async () => {
    const text = readFileSync(storeFile, 'utf8');
    expect(text).not.toContain(API_KEY);
    expect(store.getKey('demo')).toBe(API_KEY);
    const reopened = new AuthStore(storeFile, SECRET);
    expect(reopened.getKey('demo')).toBe(API_KEY);
    expect(() => new AuthStore(storeFile, 'y'.repeat(40)).getKey('demo')).toThrow();
    expect(() => new AuthStore(null, 'short')).toThrow(/32 characters/);
  });

  it('forget() signs a person out: their tokens stop working', async () => {
    const { client, verifier, login } = await signIn();
    const t = await tokens(client.client_id, verifier, login.headers.get('location')!);
    store.forget('demo');
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${t.access_token}`, 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
  });
});
