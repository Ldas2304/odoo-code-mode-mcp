import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Config } from './config.js';
import { CodeModeError } from './errors.js';
import { isReadWriteApiKey, OdooClient, SUPPORTED_MAJORS } from './odoo-client.js';
import { newRunStats, type QueryLogEntry, ReadOnlyPolicy } from './policy.js';
import { runInSandbox } from './sandbox.js';
import { buildSpec, type Spec, type UserInfo } from './spec.js';
import { buildTzTable, isValidTimeZone, TIME_PRELUDE, type TzTable } from './timezone.js';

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

/**
 * Helpers available to execute scripts. Odoo calls go through `__host('call', ...)`; the
 * time helpers (G-01) run in the guest with the user's offset table.
 */
export const EXECUTE_PRELUDE = `${TIME_PRELUDE}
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
  ...globalThis.__time,
});
delete globalThis.__user;
delete globalThis.__time;
`;

/** Bumped when the spec gains or changes attributes, so older cache files are rebuilt. */
const SPEC_CACHE_FORMAT = 2;

/**
 * Transport-independent core (Q-04): the MCP stdio server today, an HTTP server later,
 * both call `search` and `execute` here.
 */
export class CodeModeCore {
  private user!: UserInfo;
  private version = '';
  private tz!: TzTable;
  private spec: Spec | null = null;
  /** The spec serialised once: every search run receives this string (G-02). */
  private specJson = '';
  private specBuiltAt = 0;
  private specRefresh: Promise<void> | null = null;
  private ready = false;
  private initializing: Promise<void> | null = null;
  private initAt = 0;
  readonly client: OdooClient;

  constructor(private readonly config: Config, client?: OdooClient) {
    this.client = client ?? new OdooClient(config.url, config.db, config.login, config.apiKey);
  }

  /** BR-04 version gate, then login and user context (BR-09). Concurrent calls share one run. */
  init(): Promise<void> {
    this.initializing ??= this.doInit().finally(() => {
      this.initializing = null;
    });
    return this.initializing;
  }

  private async doInit(): Promise<void> {
    const version = await this.client.version();
    const major = this.client.major;
    if (!(SUPPORTED_MAJORS as readonly number[]).includes(major)) {
      throw new CodeModeError('VersionError', `This server needs Odoo ${SUPPORTED_MAJORS.join(' or ')}; ${this.config.url} runs Odoo ${version.server_version}.`);
    }
    // BR-14: Odoo 20 can enforce read-only itself. A read-only key ("ro_..."; odoo/tools/api_key.py)
    // gets a read-only database cursor (odoo/http/router.py). Both kinds are accepted (Q-12); a company
    // can require the read-only kind with ODOO_MCP_REQUIRE_RO_KEY=1.
    if (major >= 20 && isReadWriteApiKey(this.config.apiKey) && this.config.requireReadOnlyKey) {
      throw new CodeModeError(
        'AuthenticationError',
        'This Odoo 20 API key can also write, and ODOO_MCP_REQUIRE_RO_KEY=1 asks for a read-only key. Create one in Preferences → Account Security → Create Read-only API Key (it starts with "ro_").',
      );
    }
    this.version = version.server_version;
    const uid = await this.client.authenticate();
    const [user] = (await this.client.call('res.users', 'read', {
      ids: [uid],
      fields: ['name', 'lang', 'tz', 'company_ids', 'company_id'],
    })) as { name: string; lang: string | false; tz: string | false; company_ids: number[]; company_id: [number, string] }[];
    const companies = (await this.client.call('res.company', 'read', { ids: user.company_ids, fields: ['name'] })) as {
      id: number;
      name: string;
    }[];
    const tz = user.tz && isValidTimeZone(user.tz) ? user.tz : 'UTC';
    this.tz = buildTzTable(tz);
    this.user = {
      id: uid,
      name: user.name,
      lang: user.lang || 'en_US',
      tz,
      companies: companies.map((c) => ({ id: c.id, name: c.name })),
      currentCompanyId: user.company_id[0],
    };
    this.ready = true;
    this.initAt = Date.now();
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

  /**
   * G-02: the spec takes one fields_get per model (about 4 s for 170 models), so it is
   * - kept on disk and reused at the next start, then rebuilt in the background;
   * - rebuilt in the background once older than specTtlMs, so newly installed apps and new
   *   access rights show up without restarting the client. The old spec answers meanwhile.
   * Odoo still checks every execute call with the user's own rights, so a stale spec can
   * show a model the user has lost, never give access to it.
   */
  async getSpec(): Promise<Spec> {
    if (!this.spec) {
      const cached = await this.readSpecCache();
      if (cached) {
        this.setSpec(cached.spec, cached.builtAt);
        this.refreshSpecInBackground();
      } else {
        await this.refreshSpec();
      }
    } else if (Date.now() - this.specBuiltAt > this.config.specTtlMs) {
      this.refreshSpecInBackground();
    }
    return this.spec!;
  }

  /** Starts building the spec now, so the first question does not wait for it. */
  warmUp(): void {
    if (this.ready && !this.spec) void this.getSpec().catch(() => undefined);
  }

  /** Rebuilds the spec (and re-reads the user's time zone and companies). */
  refreshSpec(): Promise<void> {
    this.specRefresh ??= (async () => {
      try {
        // Re-read time zone and companies, unless that was just done (start-up).
        if (Date.now() - this.initAt > 60_000) await this.init();
        const spec = await buildSpec(this.client, this.config.hidden, this.user, this.version);
        this.setSpec(spec, Date.now());
        await this.writeSpecCache(spec);
      } finally {
        this.specRefresh = null;
      }
    })();
    return this.specRefresh;
  }

  private refreshSpecInBackground(): void {
    this.refreshSpec().catch(() => undefined); // keep serving the current spec
  }

  private setSpec(spec: Spec, builtAt: number): void {
    // The cached spec may come from before a time zone or company change: use the live user.
    this.spec = { ...spec, odoo: { ...spec.odoo, version: this.version, user: this.user } };
    this.specJson = JSON.stringify(this.spec);
    this.specBuiltAt = builtAt;
  }

  /** One file per Odoo, database, login and hidden list; it holds field metadata, no records. */
  private specCacheFile(): string | null {
    if (!this.config.specCacheDir) return null;
    const id = createHash('sha256')
      .update(JSON.stringify([this.config.url, this.config.db, this.config.login, this.config.hidden]))
      .digest('hex')
      .slice(0, 32);
    return join(this.config.specCacheDir, `${id}.json`);
  }

  private async readSpecCache(): Promise<{ spec: Spec; builtAt: number } | null> {
    const file = this.specCacheFile();
    if (!file) return null;
    try {
      const data = JSON.parse(await readFile(file, 'utf8')) as { format?: number; builtAt: number; version: string; spec: Spec };
      if (data.format !== SPEC_CACHE_FORMAT || data.version !== this.version || !Array.isArray(data.spec?.models)) return null;
      return { spec: data.spec, builtAt: data.builtAt };
    } catch {
      return null; // missing or damaged: build a new one
    }
  }

  private async writeSpecCache(spec: Spec): Promise<void> {
    const file = this.specCacheFile();
    if (!file) return;
    try {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ format: SPEC_CACHE_FORMAT, builtAt: Date.now(), version: this.version, spec }), 'utf8');
      await rename(tmp, file);
    } catch {
      // the cache is only a speed-up
    }
  }

  /** Tool `search` (BR-01): run JS against the spec, no access to Odoo. */
  async search(code: string): Promise<ToolOutput> {
    try {
      await this.prepare();
    } catch (err) {
      return this.failure(err);
    }
    const run = await runInSandbox(code, {
      timeoutMs: this.config.limits.timeoutMs,
      memoryBytes: this.config.limits.searchMemoryBytes,
      maxOutputBytes: this.config.limits.maxOutputBytes,
      globalsJson: { spec: this.specJson },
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
    const abort = new AbortController();
    const policy = new ReadOnlyPolicy(this.client, this.user, spec.models, this.config.hidden, this.config.limits, abort.signal, () =>
      this.refreshSpecInBackground(),
    );
    const stats = newRunStats();
    const run = await runInSandbox(code, {
      timeoutMs: this.config.limits.timeoutMs,
      memoryBytes: this.config.limits.memoryBytes,
      maxOutputBytes: this.config.limits.maxOutputBytes,
      globals: {
        __user: {
          id: this.user.id,
          name: this.user.name,
          lang: this.user.lang,
          tz: this.user.tz,
          companies: this.user.companies,
          currentCompanyId: this.user.currentCompanyId,
        },
        __tz: this.tz,
      },
      prelude: EXECUTE_PRELUDE,
      host: async (name, args) => {
        if (name !== 'call') throw new CodeModeError('TypeError', `Unknown host function ${name}`);
        const [model, method, callArgs, kwargs] = args;
        return policy.call(stats, model, method, callArgs, kwargs);
      },
    });
    abort.abort(); // drop Odoo requests the script left running (timeout, unawaited calls)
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
      notes.push(
        'A call returned as many rows as its limit (truncated: true), so more rows may exist. Fine for a top-N; for totals use read_group or search_count, or page with offset.',
      );
    }
    if (run.ok && run.value === 'null' && !/return|=>/.test(code)) {
      notes.push('The script returned nothing: add a return statement.');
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
