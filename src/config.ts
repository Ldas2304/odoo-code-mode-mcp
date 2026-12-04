import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface HiddenList {
  /** Models removed from the spec and refused by execute (BR-10). */
  models: string[];
  /** Fields per model removed from the spec and refused by execute (BR-10). */
  fields: Record<string, string[]>;
}

export interface Limits {
  timeoutMs: number;
  memoryBytes: number;
  searchMemoryBytes: number;
  maxRpc: number;
  maxOutputBytes: number;
  defaultLimit: number;
  maxLimit: number;
  maxTotalRows: number;
}

export interface Config {
  url: string;
  db: string;
  login: string;
  apiKey: string;
  limits: Limits;
  hidden: HiddenList;
  /** JSONL audit file, or null when disabled (BR-11). */
  logFile: string | null;
  /** Debug only: also write domains to the audit file (Q-09). */
  logDomains: boolean;
  /** Folder where the spec is kept between restarts, or null when disabled (G-02). */
  specCacheDir: string | null;
  /** After this long the spec is rebuilt in the background (G-02). */
  specTtlMs: number;
}

/**
 * Sensitive data hidden by default (Q-07). Odoo 18 names; models that are not
 * installed are simply absent. The administrator adds to it with ODOO_MCP_HIDDEN
 * (see loadHidden).
 */
const PRIVATE_EMPLOYEE_FIELDS = [
  'bank_account_id', 'identification_id', 'ssnid', 'passport_id', 'permit_no', 'visa_no',
  'private_street', 'private_street2', 'private_city', 'private_zip', 'private_state_id',
  'private_country_id', 'private_phone', 'private_email', 'birthday', 'place_of_birth',
  'emergency_contact', 'emergency_phone', 'spouse_complete_name', 'spouse_birthdate',
  'contract_id', 'contract_ids',
];

export const DEFAULT_HIDDEN: HiddenList = {
  models: ['res.partner.bank', 'hr.contract', 'hr.payslip', 'hr.payslip.line', 'res.users.apikeys'],
  fields: {
    'res.partner': ['bank_ids'],
    'hr.employee': PRIVATE_EMPLOYEE_FIELDS,
    // hr adds related copies of the private fields on res.users (hr/models/res_users.py)
    'res.users': PRIVATE_EMPLOYEE_FIELDS,
  },
};

export const DEFAULT_LIMITS: Limits = {
  timeoutMs: 30_000,
  memoryBytes: 64 * 1024 * 1024,
  searchMemoryBytes: 256 * 1024 * 1024,
  maxRpc: 100,
  maxOutputBytes: 50 * 1024,
  defaultLimit: 80,
  maxLimit: 500,
  maxTotalRows: 5_000,
};

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

/**
 * ODOO_MCP_HIDDEN: a JSON file `{ "models": [...], "fields": { "<model>": [...] } }`. It is
 * ADDED to the built-in list, so a company list for, say, cost prices does not silently
 * re-open bank accounts and private employee data. `"replaceDefaults": true` replaces the
 * built-in list instead.
 */
export function loadHidden(path: string | undefined): HiddenList {
  if (!path) return DEFAULT_HIDDEN;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`ODOO_MCP_HIDDEN: cannot read ${path}: ${(err as Error).message}`);
  }
  const bad = (what: string) => new Error(`ODOO_MCP_HIDDEN (${path}): ${what}`);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw bad('expected a JSON object');
  const { models = [], fields = {}, replaceDefaults = false, ...rest } = parsed as Record<string, unknown>;
  const unknownKeys = Object.keys(rest).filter((k) => !k.startsWith('_')); // "_comment" etc. allowed
  if (unknownKeys.length) throw bad(`unknown key(s) ${unknownKeys.join(', ')}; allowed: models, fields, replaceDefaults`);
  const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
  if (!isNames(models)) throw bad('"models" must be a list of model names');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw bad('"fields" must be an object { "<model>": ["field", ...] }');
  for (const [model, names] of Object.entries(fields)) {
    if (!isNames(names)) throw bad(`"fields"."${model}" must be a list of field names`);
  }
  if (typeof replaceDefaults !== 'boolean') throw bad('"replaceDefaults" must be true or false');

  const own = { models, fields: fields as Record<string, string[]> };
  if (replaceDefaults) return own;
  const merged: Record<string, string[]> = {};
  for (const [model, names] of [...Object.entries(DEFAULT_HIDDEN.fields), ...Object.entries(own.fields)]) {
    merged[model] = [...new Set([...(merged[model] ?? []), ...names])];
  }
  return { models: [...new Set([...DEFAULT_HIDDEN.models, ...own.models])], fields: merged };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const log = env.ODOO_MCP_LOG;
  const specCache = env.ODOO_MCP_SPEC_CACHE;
  return {
    url: required(env, 'ODOO_URL').replace(/\/+$/, ''),
    db: required(env, 'ODOO_DB'),
    login: required(env, 'ODOO_LOGIN'),
    apiKey: required(env, 'ODOO_API_KEY'),
    limits: {
      timeoutMs: intEnv(env, 'ODOO_MCP_TIMEOUT_MS', DEFAULT_LIMITS.timeoutMs),
      memoryBytes: intEnv(env, 'ODOO_MCP_MEMORY_MB', DEFAULT_LIMITS.memoryBytes / 1048576) * 1048576,
      searchMemoryBytes: intEnv(env, 'ODOO_MCP_SEARCH_MEMORY_MB', DEFAULT_LIMITS.searchMemoryBytes / 1048576) * 1048576,
      maxRpc: intEnv(env, 'ODOO_MCP_MAX_RPC', DEFAULT_LIMITS.maxRpc),
      maxOutputBytes: intEnv(env, 'ODOO_MCP_MAX_OUTPUT_KB', DEFAULT_LIMITS.maxOutputBytes / 1024) * 1024,
      defaultLimit: intEnv(env, 'ODOO_MCP_DEFAULT_LIMIT', DEFAULT_LIMITS.defaultLimit),
      maxLimit: intEnv(env, 'ODOO_MCP_MAX_LIMIT', DEFAULT_LIMITS.maxLimit),
      maxTotalRows: intEnv(env, 'ODOO_MCP_MAX_TOTAL_ROWS', DEFAULT_LIMITS.maxTotalRows),
    },
    hidden: loadHidden(env.ODOO_MCP_HIDDEN),
    logFile: log === 'off' ? null : log || join(homedir(), '.odoo-code-mode-mcp', 'audit.jsonl'),
    logDomains: env.ODOO_MCP_LOG_DOMAINS === '1',
    specCacheDir: specCache === 'off' ? null : specCache || join(homedir(), '.odoo-code-mode-mcp', 'spec-cache'),
    specTtlMs: intEnv(env, 'ODOO_MCP_SPEC_TTL_MIN', 60) * 60_000,
  };
}
