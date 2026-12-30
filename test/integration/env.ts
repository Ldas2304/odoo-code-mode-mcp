import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import type { Config } from '../../src/config.js';
import { DEFAULT_HIDDEN, DEFAULT_LIMITS } from '../../src/config.js';
import { CodeModeCore } from '../../src/core.js';
import { type CallParams, OdooClient } from '../../src/odoo-client.js';

// Real Odoo, several test files at once against one small test server: building the spec of a
// database with CRM and Project installed can take most of the 15 s unit-test budget.
vi.setConfig({ testTimeout: 60_000 });

export interface Keys {
  url: string;
  db: string;
  users: Record<string, { login: string; uid: number; key: string }>;
}

/** One test Odoo per supported version; a version runs only once `npm run seed` / `seed:20` made its keys. */
const KEY_FILES = { 18: '../odoo/.keys.json', 20: '../odoo20/.keys.json' } as const;

export interface Target {
  major: 18 | 20;
  keys: Keys;
  configFor(login: string, overrides?: Partial<Config>): Config;
  coreFor(login: string, overrides?: Partial<Config>): Promise<CodeModeCore>;
  /** A direct call as a user, bypassing the sandbox and the policy: the ground truth for comparisons. */
  direct(login: string, model: string, method: string, params?: CallParams, positional?: unknown[]): Promise<unknown>;
}

function target(major: 18 | 20, keys: Keys): Target {
  const configFor = (login: string, overrides: Partial<Config> = {}): Config => {
    const u = keys.users[login];
    return { url: keys.url, db: keys.db, login: u.login, apiKey: u.key, limits: DEFAULT_LIMITS, hidden: DEFAULT_HIDDEN, logFile: overrides.writes ? join(mkdtempSync(join(tmpdir(), 'ocm-it-write-audit-')), 'audit.jsonl') : null, logDomains: false, specCacheDir: null, specTtlMs: 3_600_000, ...overrides };
  };
  return {
    major,
    keys,
    configFor,
    async coreFor(login, overrides = {}) {
      const core = new CodeModeCore(configFor(login, overrides));
      await core.init();
      return core;
    },
    async direct(login, model, method, params = {}, positional = []) {
      const c = configFor(login);
      const client = new OdooClient(c.url, c.db, c.login, c.apiKey);
      await client.version();
      await client.authenticate();
      return client.call(model, method, params, undefined, positional);
    },
  };
}

export const targets: Target[] = Object.entries(KEY_FILES).flatMap(([major, rel]) => {
  const file = fileURLToPath(new URL(rel, import.meta.url));
  return existsSync(file) ? [target(Number(major) as 18 | 20, JSON.parse(readFileSync(file, 'utf8')) as Keys)] : [];
});
