#!/usr/bin/env node
/**
 * Starts the MCP server behind an SSH tunnel, for an Odoo that only listens on 127.0.0.1 of
 * another machine (e.g. the test server). No port is opened on the network.
 *
 *   OCM_SSH_HOST         ssh host or alias, e.g. "ubuntu-das" (key login, no password prompt)
 *   OCM_SSH_REMOTE_PORT  Odoo port on that host (default 8169)
 *   OCM_SSH_LOCAL_PORT   local end of the tunnel (default 18169); set ODOO_URL=http://127.0.0.1:<it>
 *
 * Every other variable (ODOO_URL, ODOO_DB, ODOO_LOGIN, ODOO_API_KEY, ODOO_MCP_*) goes to the
 * server unchanged. If the local port already answers (another client opened the same tunnel),
 * it is reused. The tunnel closes when the server exits.
 *
 * Claude Desktop / Claude Code: command "node", args ["<repo>/scripts/ssh-tunnel.mjs"].
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';

const host = process.env.OCM_SSH_HOST;
const remotePort = Number(process.env.OCM_SSH_REMOTE_PORT || 8169);
const localPort = Number(process.env.OCM_SSH_LOCAL_PORT || 18169);
const log = (msg) => process.stderr.write(`ssh-tunnel: ${msg}\n`);

if (!host) {
  log('set OCM_SSH_HOST (e.g. ubuntu-das)');
  process.exit(1);
}

const isOpen = () =>
  new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port: localPort });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

// Windows: OpenSSH ships in System32; a desktop app may start us with a short PATH.
const winSsh = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
const sshBin = process.platform === 'win32' && existsSync(winSsh) ? winSsh : 'ssh';

let tunnel = null;
if (await isOpen()) {
  log(`127.0.0.1:${localPort} already answers, reusing it`);
} else {
  tunnel = spawn(
    sshBin,
    ['-N', '-n', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
      '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`, host],
    // never touch stdin/stdout: they carry the MCP protocol
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );
  tunnel.stderr.on('data', (d) => log(String(d).trim()));
  tunnel.on('exit', (code) => {
    log(`ssh exited (${code})`);
    tunnel = null;
  });
  let up = false;
  for (let i = 0; i < 50 && tunnel; i++) {
    if ((up = await isOpen())) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  // The server still starts: it reports a clear ConnectionError and retries on each tool call.
  log(up ? `127.0.0.1:${localPort} -> ${host}:${remotePort}` : `tunnel to ${host} is not up yet`);
}

const serverJs = fileURLToPath(new URL('../dist/server.js', import.meta.url));
const server = spawn(process.execPath, [serverJs], { stdio: 'inherit', env: process.env });
const stop = () => {
  if (tunnel) tunnel.kill();
};
server.on('exit', (code, signal) => {
  stop();
  process.exit(code ?? (signal ? 1 : 0));
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => server.kill(sig));
process.on('exit', stop);
