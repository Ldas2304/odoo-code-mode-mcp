#!/usr/bin/env node
/**
 * Adds (or updates) this server in Claude Desktop's config, keeping a timestamped backup.
 *
 *   node scripts/claude-desktop.mjs --url https://odoo.example.com --db mydb --login me@example.com --key <api key>
 *   node scripts/claude-desktop.mjs --from-seed accountant     # test Odoo 18 from `npm run seed`
 *   node scripts/claude-desktop.mjs --from-seed accountant --odoo 20   # test Odoo 20 from `npm run seed:20`
 *   node scripts/claude-desktop.mjs --remove
 *
 * Options: --name <server name> (default "odoo"), --config <path to claude_desktop_config.json>.
 * Quit Claude Desktop completely (tray icon → Quit) before running, then start it again:
 * it reads the MCP servers only at start-up, and may rewrite the file while it runs.
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, []),
);

/** Candidate config files, most specific first. The Microsoft Store build keeps its data under Claude-Data. */
function findConfig() {
  if (typeof args.config === 'string') return args.config;
  const candidates = [];
  if (platform() === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const storeData = join(local, 'Claude-Data');
    if (existsSync(storeData)) {
      for (const d of readdirSync(storeData)) candidates.push(join(storeData, d, 'claude_desktop_config.json'));
    }
    candidates.push(join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json'));
  } else if (platform() === 'darwin') {
    candidates.push(join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
  } else {
    candidates.push(join(homedir(), '.config', 'Claude', 'claude_desktop_config.json'));
  }
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

function connection() {
  if (args['from-seed']) {
    const dir = args.odoo === '20' ? 'odoo20' : 'odoo';
    const keys = JSON.parse(readFileSync(join(root, 'test', dir, '.keys.json'), 'utf8'));
    const user = keys.users[args['from-seed']];
    if (!user) throw new Error(`No seeded user "${args['from-seed']}". Seeded: ${Object.keys(keys.users).join(', ')}`);
    return { url: keys.url, db: keys.db, login: user.login, key: user.key };
  }
  for (const k of ['url', 'db', 'login', 'key']) {
    if (typeof args[k] !== 'string') throw new Error(`Missing --${k} (or use --from-seed <user>)`);
  }
  return { url: args.url, db: args.db, login: args.login, key: args.key };
}

const name = typeof args.name === 'string' ? args.name : 'odoo';
const configPath = findConfig();
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
if (existsSync(configPath)) {
  const backup = `${configPath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(configPath, backup);
  console.log(`Backup: ${backup}`);
}

config.mcpServers ??= {};
if (args.remove) {
  delete config.mcpServers[name];
  console.log(`Removed MCP server "${name}"`);
} else {
  const server = join(root, 'dist', 'server.js');
  if (!existsSync(server)) throw new Error('dist/server.js not found: run `npm run build` first');
  const c = connection();
  config.mcpServers[name] = {
    command: process.execPath,
    args: [server],
    env: { ODOO_URL: c.url, ODOO_DB: c.db, ODOO_LOGIN: c.login, ODOO_API_KEY: c.key },
  };
  console.log(`MCP server "${name}" → ${c.url} (db ${c.db}, login ${c.login})`);
}
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
console.log(`Written: ${configPath}`);
console.log('Quit Claude Desktop completely (tray icon → Quit) and start it again.');
