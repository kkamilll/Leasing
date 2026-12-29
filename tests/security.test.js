'use strict';
// Testy bezpieczeństwa i odporności na błędne dane.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, local } = require('./helpers');

const PASSWORD = 'TajneHaslo123';
let srv; let admin;
before(async () => {
  srv = await startServer();
  admin = srv.client();
});
after(() => srv?.cleanup());

/** Żądanie z dowolnymi nagłówkami (fetch nie pozwala ustawić Host) i treścią wysyłaną w kawałkach. */
function raw(method, path, { headers = {}, chunks = [], between } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: srv.port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on('error', reject);
    (async () => {
      for (const [i, c] of chunks.entries()) { if (i && between) await between(); req.write(c); }
      req.end();
    })().catch(reject);
  });
}
const authHeaders = () => ({ 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', Cookie: admin.cookie() });

test('pierwszego konta nie można założyć przez proxy ani z obcej domeny', async () => {
  for (const headers of [{ 'X-Forwarded-For': '8.8.8.8' }, { Host: 'evil.example' }]) {
    const s = await raw('GET', '/api/session', { headers });
    assert.equal(JSON.parse(s.text).setupAllowed, false);
    const r = await raw('POST', '/api/setup', { headers: { ...headers, 'X-Requested-With': 'fetch' }, chunks: [JSON.stringify({ login: 'intruz', password: PASSWORD })] });
    assert.equal(r.status, 403);
  }
  assert.equal((await admin('POST', 'setup', { login: 'szef', password: PASSWORD, name: 'Szef' })).status, 200);
});

test('błędne kodowanie adresu to 400, a obce ciasteczka nie psują żądania', async () => {
  assert.equal((await raw('GET', '/%')).status, 400);
  assert.equal((await raw('GET', '/api/customers/%')).status, 400);
  assert.equal((await raw('GET', '/api/session', { headers: { Cookie: 'inne=%; sid=zly' } })).status, 200);
});

test('nie można wyjść poza katalog public', async () => {
  for (const p of ['/..%2fserver.js', '/..%5cserver.js', '/%2e%2e/package.json', '/../lib/auth.js', '/server.js']) {
    assert.equal((await raw('GET', p)).status, 404, p);
  }
});

test('nieprawidłowe dane JSON dają 400, nie 500', async () => {
  for (const body of ['null', '[]', '"tekst"', '5', '{zle']) {
    assert.equal((await raw('POST', '/api/customers', { headers: authHeaders(), chunks: [body] })).status, 400, body);
  }
  assert.equal((await admin('POST', 'customers', { name: { toString: 1 } })).status, 400);
  const c = await admin('POST', 'customers', { name: 'Klient' });
  assert.equal((await admin('POST', 'rentals', { customerId: c.data.id, items: [null], plannedReturn: local(1) })).status, 400);
});

test('za duże żądanie dostaje czytelną odpowiedź 413', async () => {
  const r = await admin('POST', 'customers', { name: 'x'.repeat(2e6) });
  assert.equal(r.status, 413);
  assert.match(r.data.error, /Za duże/);
});

test('równoległy błąd innego żądania nie gubi zapisu', async () => {
  const body = JSON.stringify({ name: 'Zapis równoległy' });
  const r = await raw('POST', '/api/customers', {
    headers: authHeaders(), chunks: [body.slice(0, 5), body.slice(5)],
    between: async () => {
      await new Promise((ok) => setTimeout(ok, 100));
      assert.equal((await admin('POST', 'customers', { name: '' })).status, 400); // wycofanie zmian
    },
  });
  assert.equal(r.status, 200);
  assert.ok((await admin('GET', 'state')).data.customers.some((c) => c.name === 'Zapis równoległy'));
});

test('zablokowanie konta w trakcie wysyłania żądania je zatrzymuje', async () => {
  const u = await admin('POST', 'users', { login: 'ola', password: 'Pracownik123', role: 'staff' });
  const ola = srv.client();
  await ola('POST', 'login', { login: 'ola', password: 'Pracownik123' });
  const body = JSON.stringify({ name: 'Nie powinien powstać' });
  const r = await raw('POST', '/api/customers', {
    headers: { ...authHeaders(), Cookie: ola.cookie() }, chunks: [body.slice(0, 5), body.slice(5)],
    between: async () => {
      await new Promise((ok) => setTimeout(ok, 100));
      await admin('PUT', 'users/' + u.data.id, { active: false });
    },
  });
  assert.equal(r.status, 401);
});

test('dziennik: parametry spoza zakresu są ograniczane', async () => {
  for (const q of ['limit=-1', 'limit=1.5', 'limit=abc', 'offset=-5', 'offset=1.5', 'limit=1e99']) {
    assert.equal((await admin('GET', 'audit?' + q)).status, 200, q);
  }
  assert.equal((await admin('GET', 'audit?limit=-1')).data.length, 1);
});

test('import odrzuca uszkodzony plik i nie zmienia danych', async () => {
  const a = await admin('POST', 'assets', { name: 'Wiertarka', dailyRate: 20 });
  const c = (await admin('GET', 'state')).data.customers[0];
  await admin('POST', 'rentals', { customerId: c.id, items: [{ assetId: a.data.id }], startDate: local(-1), plannedReturn: local(2) });
  const good = (await admin('GET', 'export')).data;
  const before = (await admin('GET', 'state')).data;
  const broken = {
    'HTML w identyfikatorze': (d) => { d.rentals[0].id = '"><img src=x>'; },
    'HTML w rabacie': (d) => { d.rentals[0].discountPct = '<b>5</b>'; },
    'brak dat': (d) => { delete d.rentals[0].startDate; },
    'zwrot bez daty': (d) => { d.rentals[0].status = 'returned'; },
    'nieznany status': (d) => { d.assets[0].status = 'x'; },
    'pusty rekord': (d) => { d.customers.push(null); },
    'powtórzony identyfikator': (d) => { d.customers.push(d.customers[0]); },
    'umowa bez rat': (d) => { d.leases.push({ id: 'l1' }); },
  };
  for (const [name, change] of Object.entries(broken)) {
    const d = structuredClone(good); change(d);
    assert.equal((await admin('POST', 'import', d)).status, 400, name);
  }
  assert.deepEqual((await admin('GET', 'state')).data, before);
  assert.equal((await admin('GET', 'dashboard')).status, 200);
});

test('zgadywanie obecnego hasła jest blokowane', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await admin('POST', 'password', { current: 'zle' + i, password: 'NoweHaslo456' })).status, 400);
  assert.equal((await admin('POST', 'password', { current: PASSWORD, password: 'NoweHaslo456' })).status, 429);
});

test('wylogowanie unieważnia sesję na serwerze', async () => {
  const c = srv.client();
  await c('POST', 'login', { login: 'szef', password: PASSWORD });
  const Cookie = c.cookie();
  assert.equal((await raw('GET', '/api/state', { headers: { Cookie } })).status, 200);
  await c('POST', 'logout', {});
  assert.equal((await raw('GET', '/api/state', { headers: { Cookie } })).status, 401);
});

test('za reverse proxy: ciasteczko Secure, HSTS i konto administratora z ENV', async () => {
  const proxy = await startServer({ TRUST_PROXY: '1', ADMIN_LOGIN: 'admin', ADMIN_PASSWORD: PASSWORD });
  try {
    const r = await proxy.client()('POST', 'login', { login: 'admin', password: PASSWORD }, { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '8.8.8.8' });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie'), /; Secure/);
    assert.ok(r.headers.get('strict-transport-security'));
  } finally { await proxy.cleanup(); }
});
