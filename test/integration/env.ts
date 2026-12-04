import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Config } from '../../src/config.js';
import { DEFAULT_HIDDEN, DEFAULT_LIMITS } from '../../src/config.js';
import { CodeModeCore } from '../../src/core.js';
import { OdooClient } from '../../src/odoo-client.js';

const KEYS_FILE = fileURLToPath(new URL('../odoo/.keys.json', import.meta.url));

export interface Keys {
  url: string;
  db: string;
  users: Record<string, { login: string; uid: number; key: string }>;
}

export const keys: Keys | null = existsSync(KEYS_FILE) ? JSON.parse(readFileSync(KEYS_FILE, 'utf8')) : null;

export function configFor(login: string, overrides: Partial<Config> = {}): Config {
  if (!keys) throw new Error('Run `npm run seed` first');
  const u = keys.users[login];
  return { url: keys.url, db: keys.db, login: u.login, apiKey: u.key, limits: DEFAULT_LIMITS, hidden: DEFAULT_HIDDEN, logFile: null, logDomains: false, specCacheDir: null, specTtlMs: 3_600_000, ...overrides };
}

export async function coreFor(login: string, overrides: Partial<Config> = {}): Promise<CodeModeCore> {
  const core = new CodeModeCore(configFor(login, overrides));
  await core.init();
  return core;
}

/** Direct JSON-RPC as a user, bypassing the server: the ground truth for comparisons. */
export async function direct(login: string, model: string, method: string, args: unknown[], kwargs: Record<string, unknown> = {}): Promise<unknown> {
  const c = configFor(login);
  const client = new OdooClient(c.url, c.db, c.login, c.apiKey);
  await client.authenticate();
  return client.executeKw(model, method, args, kwargs);
}
