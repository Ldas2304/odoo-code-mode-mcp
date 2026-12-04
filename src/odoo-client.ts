import { CodeModeError } from './errors.js';

export interface OdooContext {
  lang?: string;
  tz?: string;
  allowed_company_ids?: number[];
  active_test?: boolean;
}

interface JsonRpcError {
  code?: number;
  message?: string;
  data?: { name?: string; message?: string; debug?: string };
}

/**
 * Minimal JSON-RPC client for Odoo 18 (`/jsonrpc`, addons/base/controllers/rpc.py:174).
 * The API key is only ever placed in the request body; it is never part of a URL,
 * an error message or a return value (BR-03).
 */
export class OdooClient {
  private uid: number | null = null;
  private seq = 0;

  constructor(
    private readonly url: string,
    private readonly db: string,
    private readonly login: string,
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async rpc(service: string, method: string, args: unknown[], signal?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.url}/jsonrpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'call',
          id: ++this.seq,
          params: { service, method, args },
        }),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw new CodeModeError('LimitError', 'Run stopped');
      throw new CodeModeError('ConnectionError', `Cannot reach Odoo at ${this.url}: ${(err as Error).message}`);
    }
    if (!response.ok) {
      throw new CodeModeError('ConnectionError', `Odoo answered HTTP ${response.status} at ${this.url}/jsonrpc`);
    }
    let body: { result?: unknown; error?: JsonRpcError };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      // e.g. a proxy maintenance page served with HTTP 200
      throw new CodeModeError('ConnectionError', `Odoo at ${this.url}/jsonrpc did not answer with JSON`);
    }
    if (body.error) throw toCodeModeError(body.error);
    return body.result;
  }

  /** `common.version` (odoo/service/common.py:33). */
  async version(): Promise<{ server_version: string; server_version_info: unknown[] }> {
    return (await this.rpc('common', 'version', [])) as { server_version: string; server_version_info: unknown[] };
  }

  async authenticate(): Promise<number> {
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

  /** `object.execute_kw` (odoo/service/model.py:81). */
  async executeKw(model: string, method: string, args: unknown[], kwargs: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
    return this.rpc('object', 'execute_kw', [this.db, this.userId, this.apiKey, model, method, args, kwargs], signal);
  }
}

/** `odoo.exceptions.AccessError` -> `AccessError`; the traceback in `data.debug` is dropped. */
export function toCodeModeError(error: JsonRpcError): CodeModeError {
  const fullName = error.data?.name ?? 'OdooError';
  const name = fullName.split('.').pop() || 'OdooError';
  const message = (error.data?.message ?? error.message ?? 'Unknown Odoo error').trim();
  return new CodeModeError(name, message);
}
