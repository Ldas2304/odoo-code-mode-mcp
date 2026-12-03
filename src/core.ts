import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Config } from './config.js';
import { CodeModeError } from './errors.js';
import { OdooClient } from './odoo-client.js';
import { newRunStats, type QueryLogEntry, ReadOnlyPolicy } from './policy.js';
import { runInSandbox } from './sandbox.js';
import { buildSpec, type Spec, type UserInfo } from './spec.js';

export interface ToolOutput {
  ok: boolean;
  result?: unknown;
  error?: { name: string; message: string };
  logs?: string[];
  /** BR-07: every Odoo call the script made. */
  queries?: QueryLogEntry[];
  truncated?: boolean;
  notes?: string[];
}

/** Helpers available to execute scripts; everything goes through `__host('call', ...)`. */
export const EXECUTE_PRELUDE = `
const __call = async (model, method, args, kwargs) => JSON.parse(await __host('call', JSON.stringify([model, method, args ?? [], kwargs ?? {}])));
globalThis.odoo = Object.freeze({
  user: globalThis.__user,
  call: __call,
  searchRead: (model, domain = [], opts = {}) => __call(model, 'search_read', [], { domain, ...opts }),
  search: (model, domain = [], opts = {}) => __call(model, 'search', [], { domain, ...opts }),
  searchCount: (model, domain = [], opts = {}) => __call(model, 'search_count', [], { domain, ...opts }),
  read: (model, ids, fields, opts = {}) => __call(model, 'read', [], { ids, ...(fields ? { fields } : {}), ...opts }),
  readGroup: (model, domain, fields, groupby, opts = {}) => __call(model, 'read_group', [], { domain, fields, groupby, ...opts }),
  fieldsGet: (model, opts = {}) => __call(model, 'fields_get', [], opts),
  nameSearch: (model, name = '', opts = {}) => __call(model, 'name_search', [], { name, ...opts }),
});
delete globalThis.__user;
`;

/**
 * Transport-independent core (Q-04): the MCP stdio server today, an HTTP server later,
 * both call `search` and `execute` here.
 */
export class CodeModeCore {
  private user!: UserInfo;
  private version = '';
  private spec: Spec | null = null;
  private specLoading: Promise<Spec> | null = null;
  private ready = false;
  readonly client: OdooClient;

  constructor(private readonly config: Config, client?: OdooClient) {
    this.client = client ?? new OdooClient(config.url, config.db, config.login, config.apiKey);
  }

  /** BR-04 version gate, then login and user context (BR-09). */
  async init(): Promise<void> {
    const version = await this.client.version();
    const major = version.server_version_info?.[0];
    if (major !== 18) {
      throw new CodeModeError('VersionError', `This server needs Odoo 18; ${this.config.url} runs Odoo ${version.server_version}.`);
    }
    this.version = version.server_version;
    const uid = await this.client.authenticate();
    const [user] = (await this.client.executeKw('res.users', 'read', [[uid]], {
      fields: ['name', 'lang', 'tz', 'company_ids', 'company_id'],
    })) as { name: string; lang: string | false; tz: string | false; company_ids: number[]; company_id: [number, string] }[];
    const companies = (await this.client.executeKw('res.company', 'read', [user.company_ids], { fields: ['name'] })) as {
      id: number;
      name: string;
    }[];
    this.user = {
      id: uid,
      name: user.name,
      lang: user.lang || 'en_US',
      tz: user.tz || 'UTC',
      companies: companies.map((c) => ({ id: c.id, name: c.name })),
      currentCompanyId: user.company_id[0],
    };
    this.ready = true;
  }

  /**
   * Connects on first use when Odoo was not reachable at start-up (a desktop client starts
   * MCP servers with the app, often before a local Odoo is up).
   */
  private async prepare(): Promise<Spec> {
    if (!this.ready) await this.init();
    return this.getSpec();
  }

  private failure(err: unknown): ToolOutput {
    const e = err as Error;
    return this.redact({ ok: false, error: { name: e.name || 'Error', message: e.message } });
  }

  get userInfo(): UserInfo {
    return this.user;
  }

  async getSpec(): Promise<Spec> {
    if (this.spec) return this.spec;
    this.specLoading ??= buildSpec(this.client, this.config.hidden, this.user, this.version).then((s) => (this.spec = s));
    try {
      return await this.specLoading;
    } finally {
      this.specLoading = null;
    }
  }

  /** Tool `search` (BR-01): run JS against the spec, no access to Odoo. */
  async search(code: string): Promise<ToolOutput> {
    let spec: Spec;
    try {
      spec = await this.prepare();
    } catch (err) {
      return this.failure(err);
    }
    const run = await runInSandbox(code, {
      timeoutMs: this.config.limits.timeoutMs,
      memoryBytes: this.config.limits.searchMemoryBytes,
      maxOutputBytes: this.config.limits.maxOutputBytes,
      globals: { spec },
    });
    if (!run.ok) return this.redact({ ok: false, error: run.error, logs: run.logs });
    return this.redact({ ok: true, result: JSON.parse(run.value!), logs: run.logs.length ? run.logs : undefined, truncated: run.truncated || undefined });
  }

  /** Tool `execute` (BR-02, 05-09): run JS that reads Odoo through the read-only policy. */
  async execute(code: string): Promise<ToolOutput> {
    let spec: Spec;
    try {
      spec = await this.prepare();
    } catch (err) {
      return this.failure(err);
    }
    const policy = new ReadOnlyPolicy(this.client, this.user, spec.models, this.config.hidden, this.config.limits);
    const stats = newRunStats();
    const run = await runInSandbox(code, {
      timeoutMs: this.config.limits.timeoutMs,
      memoryBytes: this.config.limits.memoryBytes,
      maxOutputBytes: this.config.limits.maxOutputBytes,
      globals: { __user: { id: this.user.id, name: this.user.name, lang: this.user.lang, tz: this.user.tz, companies: this.user.companies } },
      prelude: EXECUTE_PRELUDE,
      host: async (name, args) => {
        if (name !== 'call') throw new CodeModeError('TypeError', `Unknown host function ${name}`);
        const [model, method, callArgs, kwargs] = args;
        return policy.call(stats, model, method, callArgs, kwargs);
      },
    });
    // A run-wide limit (BR-02 calls, BR-06 rows) fails the run even if the script caught the error.
    if (stats.aborted) {
      run.ok = false;
      run.error = { name: stats.aborted.name, message: stats.aborted.message };
      delete run.value;
    }
    const truncated = stats.queries.some((q) => q.truncated) || run.truncated;
    await this.audit({
      calls: stats.calls,
      models: [...new Set(stats.queries.map((q) => q.model))],
      rows: stats.rows,
      ms: run.ms,
      error: run.ok ? undefined : run.error?.name,
      ...(this.config.logDomains ? { queries: stats.queries } : {}),
    });
    const notes: string[] = [];
    if (truncated) {
      notes.push('Some results were cut by a row limit (truncated: true). Totals computed from them are incomplete: use read_group or search_count, or narrow the domain.');
    }
    if (!run.ok) {
      return this.redact({ ok: false, error: run.error, logs: run.logs, queries: stats.queries, notes: notes.length ? notes : undefined });
    }
    return this.redact({
      ok: true,
      result: JSON.parse(run.value!),
      logs: run.logs.length ? run.logs : undefined,
      queries: stats.queries,
      truncated: truncated || undefined,
      notes: notes.length ? notes : undefined,
    });
  }

  /** BR-11: one JSON line per execute, no API key, no data, domains only when debugging. */
  private async audit(entry: Record<string, unknown>): Promise<void> {
    if (!this.config.logFile) return;
    const line = this.redactText(JSON.stringify({ ts: new Date().toISOString(), tool: 'execute', ...entry }));
    try {
      await mkdir(dirname(this.config.logFile), { recursive: true });
      await appendFile(this.config.logFile, `${line}\n`, 'utf8');
    } catch {
      // auditing must never break a query
    }
  }

  /** BR-03 defence in depth: the API key can never appear in a tool result. */
  private redact<T>(value: T): T {
    return JSON.parse(this.redactText(JSON.stringify(value))) as T;
  }

  private redactText(text: string): string {
    const key = this.config.apiKey;
    return key && key.length >= 8 ? text.split(key).join('[redacted]') : text;
  }
}
