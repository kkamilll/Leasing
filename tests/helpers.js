'use strict';
// Wspólne narzędzia testów: prawdziwy serwer na wolnym porcie i tymczasowej bazie.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { localDate } = require('../lib/util');

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function startServer(env = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leasing-test-'));
  let proc;

  async function start() {
    proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, HOST: '127.0.0.1', TRUST_PROXY: '', COOKIE_SECURE: '', ALLOW_REMOTE_SETUP: '', ADMIN_LOGIN: '', ADMIN_PASSWORD: '', ...env, PORT: String(port), DATA_DIR: dataDir },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    proc.stderr.on('data', (d) => { err += d; });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(base + '/api/health')).ok) return; } catch { /* czekamy na start */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Serwer nie wystartował: ' + err);
  }
  async function stop() {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    const exited = new Promise((r) => proc.once('exit', r));
    proc.kill();
    await exited;
  }

  /** Klient API pamiętający ciasteczko sesji. */
  function client() {
    let cookie = '';
    async function call(method, p, body, extraHeaders = {}) {
      const headers = { 'X-Requested-With': 'fetch', ...extraHeaders };
      if (cookie) headers.Cookie = cookie;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(base + '/api/' + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
      return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
    }
    call.cookie = () => cookie;
    return call;
  }

  await start();
  return {
    port, base, dataDir, client,
    restart: async () => { await stop(); await start(); },
    cleanup: async () => { await stop(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }); },
  };
}

module.exports = { startServer, local: localDate };
