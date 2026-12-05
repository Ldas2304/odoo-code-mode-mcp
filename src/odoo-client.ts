import { CodeModeError } from './errors.js';

export interface OdooContext {
  lang?: string;
  tz?: string;
  allowed_company_ids?: number[];
  active_test?: boolean;
}

interface OdooErrorBody {
  code?: number;
  message?: string;
  name?: string;
  data?: { name?: string; message?: string; debug?: string };
}

/** Odoo major versions this server supports, and how it talks to each. */
export const SUPPORTED_MAJORS = [18, 20] as const;
export type Protocol = 'jsonrpc' | 'json2';

/**
 * Named parameters of a model method call. `ids` is the recordset for record methods
 * (`read`); everything else is passed by name.
 */
export type CallParams = Record<string, unknown> & { ids?: number[] };

/**
 * Minimal Odoo client for both supported versions:
 * - Odoo 18: JSON-RPC `/jsonrpc` (`object.execute_kw`, odoo/service/model.py);
 * - Odoo 20: JSON-2 `POST /json/2/<model>/<method>` with the key as a bearer token
 *   (addons/rpc/controllers/json2.py). `/jsonrpc` still exists in 20 but is deprecated
 *   and logs a warning on every call (addons/rpc/controllers/jsonrpc.py).
 * The API key is only ever placed in a request body or an Authorization header; it is never
 * part of a URL, an error message or a return value (BR-03).
 */
export class OdooClient {
  private uid: number | null = null;
  private seq = 0;
  private protocolInUse: Protocol | null = null;
  major = 0;

  constructor(
    private readonly url: string,
    private readonly db: string,
    private readonly login: string,
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get protocol(): Protocol {
    if (!this.protocolInUse) throw new Error('Call version() first');
    return this.protocolInUse;
  }

  private async post(path: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.url}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw new CodeModeError('LimitError', 'Run stopped');
      throw new CodeModeError('ConnectionError', `Cannot reach Odoo at ${this.url}: ${(err as Error).message}`);
    }
  }

  private async json(response: Response, path: string): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      // e.g. a proxy maintenance page served with HTTP 200
      throw new CodeModeError('ConnectionError', `Odoo at ${this.url}${path} did not answer with JSON (HTTP ${response.status})`);
    }
  }

  private async rpc(service: string, method: string, args: unknown[], signal?: AbortSignal): Promise<unknown> {
    const response = await this.post('/jsonrpc', { jsonrpc: '2.0', method: 'call', id: ++this.seq, params: { service, method, args } }, {}, signal);
    if (!response.ok) {
      throw new CodeModeError('ConnectionError', `Odoo answered HTTP ${response.status} at ${this.url}/jsonrpc`);
    }
    const body = (await this.json(response, '/jsonrpc')) as { result?: unknown; error?: OdooErrorBody };
    if (body.error) throw toCodeModeError(body.error);
    return body.result;
  }

  private async json2(model: string, method: string, params: CallParams, signal?: AbortSignal): Promise<unknown> {
    const path = `/json/2/${encodeURIComponent(model)}/${encodeURIComponent(method)}`;
    const response = await this.post(path, params, { Authorization: `bearer ${this.apiKey}`, 'X-Odoo-Database': this.db }, signal);
    if (response.ok) return this.json(response, path);
    if (response.status === 401) {
      throw new CodeModeError('AuthenticationError', `Odoo 20 refused the API key of "${this.login}" on database "${this.db}". It may be wrong, expired or revoked; create a new one in Odoo (Preferences → Account Security → New API Key).`);
    }
    // JSON-2 errors: {name, message, arguments, context, debug} with HTTP 4xx/5xx
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new CodeModeError('ConnectionError', `Odoo answered HTTP ${response.status} at ${this.url}${path}`);
    }
    throw toCodeModeError(body as OdooErrorBody);
  }

  /**
   * Server version, before logging in. Odoo 19+ answers `GET /json/version`
   * (addons/rpc/controllers/__init__.py); Odoo 18 only `common.version` over JSON-RPC.
   * Picks the protocol for the supported majors.
   */
  async version(): Promise<{ server_version: string; server_version_info: unknown[] }> {
    let info: { server_version: string; server_version_info: unknown[] } | null = null;
    try {
      const r = await this.fetchImpl(`${this.url}/json/version`);
      if (r.ok) {
        const v = (await r.json()) as { version?: string; version_info?: unknown[] };
        if (typeof v.version === 'string' && Array.isArray(v.version_info)) {
          info = { server_version: v.version, server_version_info: v.version_info };
        }
      }
    } catch {
      // older Odoo, a proxy that does not route it, or not reachable: try JSON-RPC below
    }
    info ??= (await this.rpc('common', 'version', [])) as { server_version: string; server_version_info: unknown[] };
    this.major = Number(info.server_version_info?.[0]) || 0;
    this.protocolInUse = this.major >= 20 ? 'json2' : 'jsonrpc';
    return info;
  }

  async authenticate(): Promise<number> {
    if (this.protocol === 'json2') {
      // the key decides who we are; check that it belongs to ODOO_LOGIN
      const ctx = (await this.json2('res.users', 'context_get', {})) as { uid?: number };
      const uid = ctx.uid;
      if (typeof uid !== 'number' || uid <= 0) throw new CodeModeError('AuthenticationError', 'Odoo did not say which user the API key belongs to.');
      const [me] = (await this.json2('res.users', 'read', { ids: [uid], fields: ['login'] })) as { login: string }[];
      if (me?.login.toLowerCase() !== this.login.toLowerCase()) {
        throw new CodeModeError('AuthenticationError', `The API key belongs to another user than ODOO_LOGIN "${this.login}". Use the key and login of the same person.`);
      }
      this.uid = uid;
      return uid;
    }
    const uid = await this.rpc('common', 'authenticate', [this.db, this.login, this.apiKey, {}]);
    if (typeof uid !== 'number' || uid <= 0) {
      throw new CodeModeError('AuthenticationError', `Login "${this.login}" was refused by database "${this.db}". Check ODOO_LOGIN and ODOO_API_KEY.`);
    }
    this.uid = uid;
    return uid;
  }

  get userId(): number {
    if (this.uid === null) throw new Error('Not authenticated');
    return this.uid;
  }

  /**
   * Calls `model.method` with named parameters. On Odoo 18 `ids` becomes the first positional
   * argument of `execute_kw` (odoo/api.py call_kw: record methods take `args[0]` as ids); on
   * Odoo 20 JSON-2 takes `ids` and the other parameters by name. `positional` (Odoo 18 only)
   * follows the ids, for parameters whose name differs between overrides (`write(vals)` vs
   * `write(values)`).
   */
  async call(model: string, method: string, params: CallParams = {}, signal?: AbortSignal, positional: unknown[] = []): Promise<unknown> {
    if (this.protocol === 'json2') return this.json2(model, method, params, signal);
    const { ids, ...kwargs } = params;
    const args = ids !== undefined ? [ids, ...positional] : positional;
    return this.rpc('object', 'execute_kw', [this.db, this.userId, this.apiKey, model, method, args, kwargs], signal);
  }
}

/**
 * Odoo 20 key format (odoo/tools/api_key.py): 40 hex digits + "_oak", with a "ro_" prefix for
 * read-only keys. Keys made before that format have neither and cannot be told apart.
 */
export function isReadWriteApiKey(key: string): boolean {
  return /^[0-9a-f]{40}_oak$/.test(key);
}

/** Odoo 20 read-only key (odoo/tools/api_key.py): "ro_" + 40 hex digits + "_oak". It cannot write. */
export function isReadOnlyApiKey(key: string): boolean {
  return /^ro_[0-9a-f]{40}_oak$/.test(key);
}

/** `odoo.exceptions.AccessError` -> `AccessError`; the traceback in `data.debug` / `debug` is dropped. */
export function toCodeModeError(error: OdooErrorBody): CodeModeError {
  const fullName = error.data?.name ?? error.name ?? 'OdooError';
  const name = fullName.split('.').pop() || 'OdooError';
  const message = (error.data?.message ?? error.message ?? 'Unknown Odoo error').trim();
  return new CodeModeError(name, message);
}
