'use strict';
// Testy integracyjne API: uruchamiają prawdziwy serwer na tymczasowej bazie.
// Uruchom: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leasing-test-'));
let proc;

const local = (off = 0) => { const d = new Date(Date.now() + off * 86400000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };

function client() {
  let cookie = '';
  return async function call(method, p, body, extraHeaders = {}) {
    const headers = { 'X-Requested-With': 'fetch', ...extraHeaders };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + '/api/' + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data, headers: res.headers };
  };
}
const admin = client();
const staff = client();
const anon = client();

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), DATA_DIR, HOST: '127.0.0.1' }, stdio: 'pipe' });
  let err = ''; proc.stderr.on('data', (d) => { err += d; });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch { /* czekamy */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Serwer nie wystartował: ' + err);
});
after(() => { proc?.kill(); try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* Windows może trzymać plik */ } });

const ids = {};

test('pierwsze uruchomienie: wymaga konfiguracji, odrzuca słabe hasło', async () => {
  const s = await anon('GET', 'session');
  assert.equal(s.data.needsSetup, true);
  assert.equal(s.data.setupAllowed, true);
  const weak = await admin('POST', 'setup', { login: 'szef', password: 'krotkie', name: 'Szef' });
  assert.equal(weak.status, 400);
  const ok = await admin('POST', 'setup', { login: 'szef', password: 'TajneHaslo123', name: 'Szef Firmy', companyName: 'Test Sp. z o.o.' });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const again = await anon('POST', 'setup', { login: 'x', password: 'TajneHaslo123' });
  assert.equal(again.status, 409);
});

test('dostęp bez logowania jest zablokowany', async () => {
  assert.equal((await anon('GET', 'state')).status, 401);
  assert.equal((await anon('POST', 'customers', { name: 'X' })).status, 401);
});

test('ochrona CSRF: brak nagłówka lub obce Origin = 403', async () => {
  const noHeader = await fetch(BASE + '/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noHeader.status, 403);
  const evil = await admin('POST', 'customers', { name: 'X' }, { Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
});

test('nagłówki bezpieczeństwa na stronie', async () => {
  const r = await fetch(BASE + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  const trav = await fetch(BASE + '/..%2f..%2fserver.js');
  assert.notEqual(await trav.text().then((t) => t.includes('require(')), true);
});

test('użytkownicy: admin tworzy pracownika, pracownik nie ma uprawnień admina', async () => {
  const u = await admin('POST', 'users', { login: 'jan', name: 'Jan Pracownik', password: 'Pracownik123', role: 'staff' });
  assert.equal(u.status, 200);
  assert.equal(u.data.passwordHash, undefined);
  ids.staffUser = u.data.id;
  const bad = await staff('POST', 'login', { login: 'jan', password: 'zle-haslo1' });
  assert.equal(bad.status, 401);
  const ok = await staff('POST', 'login', { login: 'JAN', password: 'Pracownik123' });
  assert.equal(ok.status, 200);
  assert.equal((await staff('GET', 'users')).status, 403);
  assert.equal((await staff('PUT', 'settings', { lateSurchargePct: 10 })).status, 403);
  assert.equal((await staff('GET', 'audit')).status, 403);
  const st = await staff('GET', 'state');
  assert.equal(st.status, 200);
  assert.ok(st.data.users.every((x) => x.passwordHash === undefined));
});

test('admin nie może zablokować samego siebie', async () => {
  const me = (await admin('GET', 'session')).data.user;
  const r = await admin('PUT', 'users/' + me.id, { active: false });
  assert.equal(r.status, 400);
});

test('klienci i sprzęt: walidacja i tworzenie', async () => {
  assert.equal((await staff('POST', 'customers', { name: '' })).status, 400);
  assert.equal((await staff('POST', 'customers', { name: 'A', email: 'zly-email' })).status, 400);
  const c = await staff('POST', 'customers', { name: 'Klient Testowy', phone: '600000000', email: 'k@example.com' });
  assert.equal(c.status, 200); ids.cust = c.data.id;
  const c2 = await staff('POST', 'customers', { name: 'Klient Drugi' }); ids.cust2 = c2.data.id;
  assert.equal((await staff('POST', 'assets', { name: 'X', dailyRate: -5 })).status, 400);
  const a1 = await staff('POST', 'assets', { name: 'Koparka', dailyRate: 100, value: 50000 }); ids.a1 = a1.data.id;
  const a2 = await staff('POST', 'assets', { name: 'Agregat', dailyRate: 50, value: 5000 }); ids.a2 = a2.data.id;
  const a3 = await staff('POST', 'assets', { name: 'Auto', dailyRate: 200, value: 100000 }); ids.a3 = a3.data.id;
  assert.equal(a1.data.status, 'available');
});

test('wypożyczenie kilku sprzętów + blokada podwójnego wydania', async () => {
  const r = await staff('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: ids.a1 }, { assetId: ids.a2, dailyRate: 40 }], startDate: local(-6), plannedReturn: local(-2), deposit: 300 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, 'overdue');
  assert.equal(r.data.items[1].dailyRate, 40);
  ids.rent = r.data.id;
  const dup = await staff('POST', 'rentals', { customerId: ids.cust2, items: [{ assetId: ids.a1 }], startDate: local(0), plannedReturn: local(3) });
  assert.equal(dup.status, 400);
  const st = await staff('GET', 'state');
  assert.equal(st.data.assets.find((a) => a.id === ids.a1).status, 'rented');
});

test('przyszła data bez rezerwacji jest odrzucana', async () => {
  const r = await staff('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: ids.a3 }], startDate: local(5), plannedReturn: local(8) });
  assert.equal(r.status, 400);
});

test('rezerwacje: kolizje terminów, przedłużenie blokowane przez rezerwację', async () => {
  const res = await staff('POST', 'rentals', { customerId: ids.cust2, items: [{ assetId: ids.a3 }], startDate: local(5), plannedReturn: local(10), reservation: true, discountPct: 10 });
  assert.equal(res.status, 200); assert.equal(res.data.status, 'reserved'); ids.res = res.data.id;
  const clash = await staff('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: ids.a3 }], startDate: local(8), plannedReturn: local(12), reservation: true });
  assert.equal(clash.status, 400);
  const nowRent = await staff('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: ids.a3 }], startDate: local(0), plannedReturn: local(3) });
  assert.equal(nowRent.status, 200); ids.rentA3 = nowRent.data.id;
  const ext = await staff('POST', `rentals/${ids.rentA3}/extend`, { plannedReturn: local(7) });
  assert.equal(ext.status, 400);
  const ext2 = await staff('POST', `rentals/${ids.rentA3}/extend`, { plannedReturn: local(5) });
  assert.equal(ext2.status, 200);
  const early = await staff('POST', `rentals/${ids.res}/issue`, {});
  assert.equal(early.status, 400);
});

test('zwrot: naliczenie dni, spóźnienia (50%), uszkodzeń i rozliczenie z kaucją', async () => {
  const r = await staff('POST', `rentals/${ids.rent}/return`, { returnDate: local(0), damaged: [ids.a2], damageFee: 100 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // 6 dni × (100+40) = 840; 2 dni spóźnienia × 140 × 50% = 140; + 100 = 1080; kaucja 300 → dopłata 780
  assert.equal(r.data.baseAmount, 840);
  assert.equal(r.data.lateFee, 140);
  assert.equal(r.data.total, 1080);
  assert.equal(r.data.settlement, 780);
  const st = await staff('GET', 'state');
  assert.equal(st.data.assets.find((a) => a.id === ids.a1).status, 'available');
  assert.equal(st.data.assets.find((a) => a.id === ids.a2).status, 'service');
  assert.equal((await staff('POST', `rentals/${ids.rent}/return`, {})).status, 400);
  const paid = await staff('POST', `rentals/${ids.rent}/paid`, { paid: true, method: 'card' });
  assert.equal(paid.data.paid, true); assert.equal(paid.data.paidMethod, 'card');
});

test('anulowanie rezerwacji zwalnia termin', async () => {
  const c = await staff('POST', `rentals/${ids.res}/cancel`, {});
  assert.equal(c.data.status, 'cancelled');
  const again = await staff('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: ids.a3 }], startDate: local(8), plannedReturn: local(12), reservation: true });
  assert.equal(again.status, 200);
  ids.res2 = again.data.id;
});

test('zablokowany klient nie może wypożyczać', async () => {
  await staff('PUT', 'customers/' + ids.cust2, { name: 'Klient Drugi', blocked: true, blockReason: 'nie płaci' });
  const r = await staff('POST', 'rentals', { customerId: ids.cust2, items: [{ assetId: ids.a1 }], startDate: local(0), plannedReturn: local(1) });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /zablokowany/);
});

test('leasing: harmonogram, rata annuitetowa, wpłaty, wykup', async () => {
  const p = await staff('POST', 'leases/preview', { value: 100000, months: 36, initialPayment: 10000, buyoutPct: 1, interestRate: 8 });
  assert.equal(p.status, 200);
  assert.equal(p.data.installments.length, 36);
  assert.ok(Math.abs(p.data.installment - 2795.6) < 0.05, 'rata ' + p.data.installment);
  const bad = await staff('POST', 'leases/preview', { value: 1000, months: 0 });
  assert.equal(bad.status, 400);
  const l = await staff('POST', 'leases', { customerId: ids.cust, assetId: ids.a1, value: 50000, months: 12, initialPayment: 5000, buyoutPct: 10, interestRate: 0, startDate: local(-40) });
  assert.equal(l.status, 200, JSON.stringify(l.data));
  assert.equal(l.data.installment, 3333.33); // (45000 - 5000) / 12
  ids.lease = l.data.id;
  const busy = await staff('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: ids.a1 }], startDate: local(0), plannedReturn: local(2) });
  assert.equal(busy.status, 400);
  const pay = await staff('POST', `leases/${ids.lease}/pay/1`, {});
  assert.ok(pay.data.installments[0].paidDate);
  const end = await staff('POST', `leases/${ids.lease}/end`, { type: 'buyout' });
  assert.equal(end.data.status, 'finished');
  const st = await staff('GET', 'state');
  assert.equal(st.data.assets.find((a) => a.id === ids.a1).status, 'sold');
});

test('nie można usunąć rekordów z historią; pracownik nie może usuwać', async () => {
  assert.equal((await staff('DELETE', 'customers/' + ids.cust)).status, 403);
  const r = await admin('DELETE', 'customers/' + ids.cust);
  assert.equal(r.status, 400);
});

test('raporty i pulpit', async () => {
  const d = await staff('GET', 'dashboard');
  assert.equal(d.status, 200);
  assert.ok(d.data.counts.openRentals >= 1);
  const rep = await staff('GET', 'reports?year=' + local().slice(0, 4));
  assert.equal(rep.status, 200);
  assert.equal(rep.data.months.length, 12);
  assert.ok(rep.data.total >= 1080);
});

test('dziennik zmian zapisuje operacje i nieudane logowania', async () => {
  const a = await admin('GET', 'audit?limit=500');
  assert.equal(a.status, 200);
  const actions = a.data.map((x) => x.action);
  assert.ok(actions.includes('Przyjęcie zwrotu'));
  assert.ok(actions.includes('Nieudane logowanie'));
  assert.ok(a.data.find((x) => x.action === 'Przyjęcie zwrotu').user_name === 'Jan Pracownik');
});

test('eksport i import danych (z kopią zapasową)', async () => {
  const ex = await admin('GET', 'export');
  assert.equal(ex.status, 200);
  assert.ok(ex.data.rentals.length >= 3);
  assert.equal(ex.data.users, undefined);
  const im = await admin('POST', 'import', ex.data);
  assert.equal(im.status, 200);
  const backups = fs.readdirSync(path.join(DATA_DIR, 'backup'));
  assert.ok(backups.some((f) => f.includes('reczna')));
  const bad = await admin('POST', 'import', { foo: 1 });
  assert.equal(bad.status, 400);
});

test('zmiana hasła wylogowuje inne sesje', async () => {
  const other = client();
  assert.equal((await other('POST', 'login', { login: 'jan', password: 'Pracownik123' })).status, 200);
  const ch = await staff('POST', 'password', { current: 'Pracownik123', password: 'NoweHaslo456' });
  assert.equal(ch.status, 200);
  assert.equal((await other('GET', 'state')).status, 401);
  assert.equal((await staff('GET', 'state')).status, 200);
});

test('blokada po wielu nieudanych logowaniach', async () => {
  const c = client();
  for (let i = 0; i < 5; i++) await c('POST', 'login', { login: 'szef', password: 'zle' + i });
  const r = await c('POST', 'login', { login: 'szef', password: 'TajneHaslo123' });
  assert.equal(r.status, 429);
});

test('błąd w trakcie operacji niczego nie zapisuje (rollback)', async () => {
  const a4 = await admin('POST', 'assets', { name: 'Piła', dailyRate: 30 });
  const before = (await admin('GET', 'state')).data;
  const r = await admin('POST', 'rentals', { customerId: ids.cust, items: [{ assetId: a4.data.id }, { assetId: 'nie-istnieje' }], startDate: local(0), plannedReturn: local(1) });
  assert.equal(r.status, 404);
  const afterState = (await admin('GET', 'state')).data;
  assert.equal(afterState.rentals.length, before.rentals.length);
  assert.deepEqual(afterState.assets, before.assets);
});

test('dane przetrwają restart serwera', async () => {
  const count = (await admin('GET', 'state')).data.rentals.length;
  proc.kill();
  await new Promise((r) => proc.on('exit', r));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), DATA_DIR }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch { /* */ } await new Promise((r) => setTimeout(r, 100)); }
  const st = await admin('GET', 'state');
  assert.equal(st.status, 200, 'sesja powinna przetrwać restart');
  assert.equal(st.data.rentals.length, count);
});
