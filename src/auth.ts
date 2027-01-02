/**
 * v3 sign-in for the HTTP server: an OAuth 2.1 authorization server (PKCE, dynamic client
 * registration through the SDK's mcpAuthRouter) whose login page asks for an Odoo login and
 * API key. The key is checked against Odoo, stored encrypted, and each access token maps to
 * that person, so every call runs with their own Odoo rights (BR-03).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Response } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidTokenError, TooManyRequestsError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 30 * 24 * 3600;
const CODE_TTL_MS = 5 * 60_000;
const PENDING_TTL_MS = 15 * 60_000;
/** At most this many registered clients; unused ones are dropped first (see AuthStore.pruneClients). */
export const MAX_CLIENTS = 200;
/** A client that never completed a sign-in is dropped after this long. */
const CLIENT_GRACE_S = 24 * 3600;

/**
 * Where an authorization code may be sent: Claude's own callback, or a loopback address on the
 * person's computer (Claude Code and other local clients). Anything else could be an attacker's
 * site collecting the code for a key typed in by someone they sent the sign-in link to.
 */
export function allowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === 'https:') return ['claude.ai', 'claude.com'].includes(u.hostname) && !u.port && u.pathname === '/api/mcp/auth_callback';
  return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

/** What the sign-in page says about where the code goes. */
function redirectLabel(uri: string): string {
  const u = new URL(uri);
  return u.protocol === 'https:' ? u.hostname : `máy của bạn (${u.host}, ứng dụng như Claude Code)`;
}

/** Checks an Odoo login and API key; resolves when Odoo accepts them, rejects otherwise. */
export type CredentialCheck = (login: string, apiKey: string) => Promise<void>;

interface TokenRecord {
  kind: 'access' | 'refresh';
  login: string;
  clientId: string;
  scopes: string[];
  expiresAt: number; // seconds since epoch
}

interface StoreData {
  clients: Record<string, OAuthClientInformationFull>;
  /** login -> API key encrypted with the server secret (iv.tag.data, base64) */
  keys: Record<string, string>;
  /** sha256(token) -> record; the tokens themselves are never stored */
  tokens: Record<string, TokenRecord>;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

/** A small JSON file store; the API keys in it are encrypted (AES-256-GCM). */
export class AuthStore {
  private data: StoreData = { clients: {}, keys: {}, tokens: {} };
  private readonly key: Buffer;

  constructor(private readonly file: string | null, secret: string) {
    if (secret.length < 32) throw new Error('ODOO_MCP_HTTP_SECRET must be at least 32 characters (e.g. openssl rand -hex 32)');
    this.key = scryptSync(secret, 'odoo-code-mode-mcp/http', 32);
    if (file) {
      try {
        this.data = { clients: {}, keys: {}, tokens: {}, ...JSON.parse(readFileSync(file, 'utf8')) };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${file}: ${(err as Error).message}`);
      }
    }
    this.prune();
    this.pruneClients();
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private prune(): void {
    const t = now();
    for (const [h, r] of Object.entries(this.data.tokens)) if (r.expiresAt <= t) delete this.data.tokens[h];
  }

  getClient(id: string): OAuthClientInformationFull | undefined {
    return Object.hasOwn(this.data.clients, id) ? this.data.clients[id] : undefined;
  }

  /** Drops clients that no live token refers to, once past the grace period. Returns how many are left. */
  pruneClients(): number {
    const used = new Set(Object.values(this.data.tokens).map((r) => r.clientId));
    const t = now();
    for (const [id, c] of Object.entries(this.data.clients)) {
      if (!used.has(id) && (c.client_id_issued_at ?? 0) + CLIENT_GRACE_S <= t) delete this.data.clients[id];
    }
    return Object.keys(this.data.clients).length;
  }

  addClient(client: OAuthClientInformationFull): void {
    this.prune();
    if (this.pruneClients() >= MAX_CLIENTS) throw new TooManyRequestsError('Too many registered clients; try again later');
    this.data.clients[client.client_id] = client;
    this.save();
  }

  setKey(login: string, apiKey: string): void {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(apiKey, 'utf8'), c.final()]);
    this.data.keys[login] = [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
    this.save();
  }

  getKey(login: string): string | undefined {
    const v = Object.hasOwn(this.data.keys, login) ? this.data.keys[login] : undefined;
    if (!v) return undefined;
    const [iv, tag, data] = v.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  }

  issue(kind: TokenRecord['kind'], login: string, clientId: string, scopes: string[], ttl: number): string {
    const token = randomBytes(32).toString('base64url');
    this.data.tokens[sha256(token)] = { kind, login, clientId, scopes, expiresAt: now() + ttl };
    this.save();
    return token;
  }

  find(token: string, kind: TokenRecord['kind']): TokenRecord | undefined {
    const r = this.data.tokens[sha256(token)];
    return r && r.kind === kind && r.expiresAt > now() ? r : undefined;
  }

  revoke(token: string): void {
    if (delete this.data.tokens[sha256(token)]) this.save();
  }

  /** Signs a person out everywhere and forgets their key (H-07). */
  forget(login: string): void {
    delete this.data.keys[login];
    for (const [h, r] of Object.entries(this.data.tokens)) if (r.login === login) delete this.data.tokens[h];
    this.save();
  }
}

interface Pending {
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  expires: number;
}

interface Code {
  clientId: string;
  login: string;
  challenge: string;
  redirectUri: string;
  scopes: string[];
  expires: number;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class OdooOAuthProvider implements OAuthServerProvider {
  /** login page requests waiting for the form (id -> request); in memory only */
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, Code>();

  constructor(
    private readonly store: AuthStore,
    private readonly check: CredentialCheck,
    private readonly site: { odooUrl: string; db: string },
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (id) => this.store.getClient(id),
      registerClient: (client) => {
        const bad = client.redirect_uris.filter((u) => !allowedRedirect(String(u)));
        if (bad.length) throw new InvalidClientMetadataError(`redirect_uri not allowed: ${bad.join(', ')} (only Claude's callback or a loopback address)`);
        const full = { ...client, client_id: randomUUID(), client_id_issued_at: now() } as OAuthClientInformationFull;
        this.store.addClient(full);
        return full;
      },
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const t = Date.now(); // drop abandoned sign-ins and unused codes
    for (const [k, v] of this.pending) if (v.expires < t) this.pending.delete(k);
    for (const [k, v] of this.codes) if (v.expires < t) this.codes.delete(k);
    // clients registered before the allow-list existed are checked here too
    if (!allowedRedirect(params.redirectUri)) throw new InvalidRequestError('redirect_uri not allowed');
    const id = randomBytes(16).toString('base64url');
    this.pending.set(id, { client, params, expires: Date.now() + PENDING_TTL_MS });
    res.status(200).type('html').send(this.page(id, params.redirectUri));
  }

  /** POST /login from the form: check the key with Odoo, then redirect back with a code. */
  async login(id: string, login: string, apiKey: string): Promise<{ redirect: string } | { error: string; page: string }> {
    const p = this.pending.get(id);
    if (!p || p.expires < Date.now()) return { error: 'expired', page: this.page(null, '', 'Phiên đăng nhập đã hết hạn. Hãy thêm lại connector từ Claude.') };
    login = login.trim();
    apiKey = apiKey.trim();
    try {
      await this.check(login, apiKey);
    } catch (err) {
      return { error: 'denied', page: this.page(id, p.params.redirectUri, `Odoo không chấp nhận: ${(err as Error).message}`, login) };
    }
    this.pending.delete(id);
    this.store.setKey(login, apiKey);
    const code = randomBytes(32).toString('base64url');
    this.codes.set(code, {
      clientId: p.client.client_id, login, challenge: p.params.codeChallenge, redirectUri: p.params.redirectUri,
      scopes: p.params.scopes ?? [], expires: Date.now() + CODE_TTL_MS,
    });
    const url = new URL(p.params.redirectUri);
    url.searchParams.set('code', code);
    if (p.params.state !== undefined) url.searchParams.set('state', p.params.state);
    return { redirect: url.href };
  }

  private code(client: OAuthClientInformationFull, code: string): Code {
    const c = this.codes.get(code);
    if (!c || c.expires < Date.now() || c.clientId !== client.client_id) throw new InvalidGrantError('Invalid or expired authorization code');
    return c;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.code(client, authorizationCode).challenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string, _verifier?: string, redirectUri?: string): Promise<OAuthTokens> {
    const c = this.code(client, authorizationCode);
    if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidGrantError('redirect_uri does not match');
    this.codes.delete(authorizationCode); // single use
    return this.tokens(c.login, client.client_id, c.scopes);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const r = this.store.find(refreshToken, 'refresh');
    if (!r || r.clientId !== client.client_id) throw new InvalidGrantError('Invalid or expired refresh token');
    if (!this.store.getKey(r.login)) throw new InvalidGrantError('Signed out: sign in again');
    this.store.revoke(refreshToken); // rotate
    return this.tokens(r.login, client.client_id, r.scopes);
  }

  private tokens(login: string, clientId: string, scopes: string[]): OAuthTokens {
    return {
      access_token: this.store.issue('access', login, clientId, scopes, ACCESS_TTL_S),
      refresh_token: this.store.issue('refresh', login, clientId, scopes, REFRESH_TTL_S),
      token_type: 'bearer',
      expires_in: ACCESS_TTL_S,
      ...(scopes.length ? { scope: scopes.join(' ') } : {}),
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const r = this.store.find(token, 'access');
    if (!r || !this.store.getKey(r.login)) throw new InvalidTokenError('Invalid or expired token');
    return { token, clientId: r.clientId, scopes: r.scopes, expiresAt: r.expiresAt, extra: { login: r.login } };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: { token: string }): Promise<void> {
    this.store.revoke(request.token);
  }

  /** The sign-in form. No scripts, no outside resources. */
  private page(id: string | null, redirectUri: string, message = '', login = ''): string {
    const form = id
      ? `<form method="post" action="/login">
  <input type="hidden" name="id" value="${esc(id)}">
  <label>Login Odoo<input name="login" autocomplete="username" required value="${esc(login)}"></label>
  <label>API key<input name="api_key" type="password" autocomplete="off" required></label>
  <p class="hint">Tạo key trong Odoo: Hồ sơ của tôi → Bảo mật tài khoản → Khóa API. Server kiểm tra key với Odoo rồi lưu dạng mã hóa; mọi truy vấn chạy bằng quyền của chính bạn.</p>
  <button>Đăng nhập</button>
</form>`
      : '';
    return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Odoo Code Mode MCP – đăng nhập</title>
<style>body{font:16px system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem;color:#222}h1{font-size:1.3rem}
label{display:block;margin:.8rem 0}input{display:block;width:100%;box-sizing:border-box;padding:.5rem;margin-top:.3rem;font:inherit}
button{padding:.6rem 1.2rem;font:inherit;background:#714b67;color:#fff;border:0;border-radius:4px}.hint{font-size:.85rem;color:#555}
.err{background:#fdecea;padding:.6rem;border-radius:4px}</style></head><body>
<h1>Đăng nhập Odoo cho trợ lý AI</h1>
<p>Odoo: <b>${esc(this.site.odooUrl)}</b>, database <b>${esc(this.site.db)}</b></p>
${redirectUri ? `<p>Sau khi đăng nhập, quyền truy cập được trao cho: <b>${esc(redirectLabel(redirectUri))}</b>. Chỉ tiếp tục nếu chính bạn vừa bấm kết nối từ đó; nếu ai đó gửi link này cho bạn, hãy đóng trang.</p>` : ''}
${message ? `<p class="err">${esc(message)}</p>` : ''}${form}</body></html>`;
  }
}
