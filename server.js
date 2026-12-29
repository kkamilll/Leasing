'use strict';
// Leasing i Wypożyczalnia - serwer HTTP bez zewnętrznych zależności (Node.js 22.13+)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Store } = require('./lib/store');
const { ApiError, need, str } = require('./lib/util');
const auth = require('./lib/auth');
const L = require('./lib/logic');

// Baza zawiera dane osobowe: nowe pliki są czytelne tylko dla właściciela (działa w systemach Unix)
process.umask(0o077);

// ---------- Konfiguracja (zmienne środowiskowe) ----------
const config = {
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '127.0.0.1',            // na serwerze: 0.0.0.0 albo za reverse proxy
  dataDir: path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data')),
  trustProxy: process.env.TRUST_PROXY === '1',       // ustaw 1, gdy aplikacja stoi za Caddy/Nginx
  cookieSecure: process.env.COOKIE_SECURE,           // '1' wymusza flagę Secure (HTTPS)
  allowRemoteSetup: process.env.ALLOW_REMOTE_SETUP === '1',
};
const PUBLIC_DIR = path.join(__dirname, 'public');

const store = new Store(config.dataDir);
const sessions = new auth.Sessions(store);
const limiter = new auth.LoginLimiter();

// Migracja ze starej wersji (data/db.json)
const legacy = path.join(config.dataDir, 'db.json');
if (fs.existsSync(legacy) && !store.db.customers.length && !store.db.assets.length) {
  try {
    L.importData(store.db, JSON.parse(fs.readFileSync(legacy, 'utf8')));
    store.commit();
    fs.renameSync(legacy, legacy + '.zaimportowano');
    console.log('Zaimportowano dane ze starej wersji (db.json).');
  } catch (e) { store.rollback(); console.error('Nie udało się zaimportować db.json:', e.message); }
}
// Konto administratora z ENV (przydatne przy pierwszym uruchomieniu na serwerze)
if (!store.db.users.length && process.env.ADMIN_LOGIN && process.env.ADMIN_PASSWORD) {
  auth.createUser(store.db, { login: process.env.ADMIN_LOGIN, password: process.env.ADMIN_PASSWORD, name: 'Administrator', role: 'admin' });
  store.commit();
  console.log(`Utworzono konto administratora: ${process.env.ADMIN_LOGIN}`);
}

// ---------- Pomocnicze HTTP ----------
function clientIp(req) {
  if (config.trustProxy && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',').pop().trim();
  return req.socket.remoteAddress || '';
}
/** Dekoduje fragment adresu; błędne kodowanie (np. samo „%”) to błąd klienta, nie serwera. */
function decode(s) {
  try { return decodeURIComponent(s); } catch { throw new ApiError(400, 'Nieprawidłowy adres'); }
}
const isLoopback = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
/**
 * Pierwsze konto można założyć tylko lokalnie. Samo IP nie wystarcza: za reverse proxy bez TRUST_PROXY
 * każdy wygląda na 127.0.0.1, a obca domena może wskazywać na 127.0.0.1 (DNS rebinding).
 */
function canSetup(req) {
  if (config.allowRemoteSetup) return true;
  const proxied = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers.forwarded;
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
  return localHost && (config.trustProxy || !proxied) && isLoopback(clientIp(req));
}
function isHttps(req) {
  if (config.cookieSecure === '1') return true;
  if (config.cookieSecure === '0') return false;
  return config.trustProxy && req.headers['x-forwarded-proto'] === 'https';
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
function sessionCookie(req, token, maxAgeSec) {
  return `sid=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${isHttps(req) ? '; Secure' : ''}`;
}
function securityHeaders(req) {
  const h = {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (isHttps(req)) h['Strict-Transport-Security'] = 'max-age=31536000';
  return h;
}
function send(res, req, status, data, extra = {}) {
  res.writeHead(status, { ...securityHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(data));
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      // reszta jest odrzucana bez zapisywania w pamięci, a połączenie zamyka odpowiedź 413
      if (size > limit) { chunks = []; reject(new ApiError(413, 'Za duże żądanie')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let data;
      try { data = raw ? JSON.parse(raw) : {}; } catch { /* obsłużone niżej */ }
      if (data && typeof data === 'object' && !Array.isArray(data)) resolve(data);
      else reject(new ApiError(400, 'Nieprawidłowe dane (JSON)'));
    });
    req.on('error', reject);
  });
}

// ---------- Trasy API ----------
// role: 'public' | 'staff' (każdy zalogowany) | 'admin'
const routes = [];
const route = (method, pattern, role, handler) => routes.push({ method, parts: pattern.split('/').filter(Boolean), role, handler });

const { publicUser } = auth;
const stateFor = (db, user) => ({
  user: publicUser(user), settings: db.settings, customers: db.customers, assets: db.assets, rentals: db.rentals, leases: db.leases,
});

route('GET', 'health', 'public', () => ({ ok: true }));
route('GET', 'session', 'public', (c) => ({ user: publicUser(c.user), needsSetup: !c.db.users.length, setupAllowed: !c.db.users.length && canSetup(c.req) }));

route('POST', 'setup', 'public', (c) => {
  need(!c.db.users.length, 'Konfiguracja została już wykonana', 409);
  need(canSetup(c.req), 'Pierwsze konto można utworzyć tylko z komputera, na którym działa serwer (albo ustaw ALLOW_REMOTE_SETUP=1)', 403);
  const u = auth.createUser(c.db, { ...c.body, role: 'admin' });
  if (c.body.companyName) c.db.settings.company.name = str(c.body.companyName, 300);
  c.login(u);
  c.audit('Utworzenie konta administratora', 'user', u.id, u.login);
  return { user: publicUser(u) };
});

route('POST', 'login', 'public', (c) => {
  const login = str(c.body.login, 50).toLowerCase();
  const wait = limiter.blocked(c.ip, login);
  need(!wait, `Zbyt wiele nieudanych prób. Spróbuj ponownie za ${wait} min.`, 429);
  const u = c.db.users.find((x) => x.login === login);
  const ok = auth.verifyPassword(String(c.body.password || ''), u ? u.passwordHash : auth.DUMMY_HASH) && u && u.active;
  if (!ok) {
    limiter.fail(c.ip, login);
    c.audit('Nieudane logowanie', 'user', u?.id, login);
    throw new ApiError(401, 'Nieprawidłowy login lub hasło');
  }
  limiter.success(c.ip, login);
  u.lastLogin = new Date().toISOString();
  c.login(u);
  c.user = u;
  c.audit('Logowanie', 'user', u.id, u.login);
  return { user: publicUser(u) };
});
route('POST', 'logout', 'staff', (c) => { sessions.destroy(c.token); c.setCookie(sessionCookie(c.req, '', 0)); return { ok: true }; });
route('POST', 'password', 'staff', (c) => {
  const key = 'zmiana-hasla:' + c.user.id;
  const wait = limiter.blocked(c.ip, key);
  need(!wait, `Zbyt wiele nieudanych prób. Spróbuj ponownie za ${wait} min.`, 429);
  if (!auth.verifyPassword(String(c.body.current || ''), c.user.passwordHash)) {
    limiter.fail(c.ip, key);
    throw new ApiError(400, 'Obecne hasło jest nieprawidłowe');
  }
  limiter.success(c.ip, key);
  auth.checkPasswordStrength(c.body.password);
  c.user.passwordHash = auth.hashPassword(c.body.password);
  sessions.destroyUser(c.user.id, c.session.tokenHash);
  c.audit('Zmiana hasła', 'user', c.user.id);
  return { ok: true };
});

route('GET', 'state', 'staff', (c) => stateFor(c.db, c.user));
route('GET', 'dashboard', 'staff', (c) => L.dashboard(c.db));
route('GET', 'reports', 'staff', (c) => L.reports(c.db, c.query.get('year')));

// Klienci
route('POST', 'customers', 'staff', (c) => { const x = { id: require('crypto').randomUUID(), ...L.cleanCustomer(c.body), createdAt: new Date().toISOString() }; c.db.customers.push(x); c.audit('Dodanie klienta', 'customer', x.id, x.name); return x; });
route('PUT', 'customers/:id', 'staff', (c) => { const x = L.find(c.db, 'customers', c.params.id); const before = x.blocked; Object.assign(x, L.cleanCustomer(c.body)); c.audit(before !== x.blocked ? (x.blocked ? 'Zablokowanie klienta' : 'Odblokowanie klienta') : 'Edycja klienta', 'customer', x.id, x.name); return x; });
route('DELETE', 'customers/:id', 'admin', (c) => { const x = L.deleteCustomer(c.db, c.params.id); c.audit('Usunięcie klienta', 'customer', x.id, x.name); return { ok: true }; });

// Sprzęt
route('POST', 'assets', 'staff', (c) => { const x = L.createAsset(c.db, c.body); c.audit('Dodanie sprzętu', 'asset', x.id, x.name); return x; });
route('PUT', 'assets/:id', 'staff', (c) => { const x = L.updateAsset(c.db, c.params.id, c.body); c.audit('Edycja sprzętu', 'asset', x.id, `${x.name} (${x.status})`); return x; });
route('DELETE', 'assets/:id', 'admin', (c) => { const x = L.deleteAsset(c.db, c.params.id); c.audit('Usunięcie sprzętu', 'asset', x.id, x.name); return { ok: true }; });

// Wypożyczenia
route('POST', 'rentals', 'staff', (c) => { const r = L.createRental(c.db, c.body, c.user); c.audit(r.status === 'reserved' ? 'Rezerwacja' : 'Wydanie sprzętu', 'rental', r.id, r.number); return r; });
route('POST', 'rentals/:id/issue', 'staff', (c) => { const r = L.issueRental(c.db, c.params.id, c.body); c.audit('Wydanie z rezerwacji', 'rental', r.id, r.number); return r; });
route('POST', 'rentals/:id/cancel', 'staff', (c) => { const r = L.cancelRental(c.db, c.params.id, c.body); c.audit('Anulowanie rezerwacji', 'rental', r.id, r.number); return r; });
route('POST', 'rentals/:id/extend', 'staff', (c) => { const r = L.extendRental(c.db, c.params.id, c.body); c.audit('Zmiana terminu zwrotu', 'rental', r.id, `${r.number} → ${r.plannedReturn}`); return r; });
route('POST', 'rentals/:id/return', 'staff', (c) => { const r = L.returnRental(c.db, c.params.id, c.body); c.audit('Przyjęcie zwrotu', 'rental', r.id, `${r.number}: ${r.total} zł${r.condition === 'damaged' ? ', uszkodzenia' : ''}`); return r; });
route('POST', 'rentals/:id/paid', 'staff', (c) => { const r = L.setRentalPaid(c.db, c.params.id, c.body); c.audit(r.paid ? 'Rozliczenie wypożyczenia' : 'Cofnięcie rozliczenia', 'rental', r.id, r.number); return r; });
route('PUT', 'rentals/:id', 'staff', (c) => { const r = L.updateRental(c.db, c.params.id, c.body); c.audit('Edycja wypożyczenia', 'rental', r.id, r.number); return r; });
route('DELETE', 'rentals/:id', 'admin', (c) => { const r = L.deleteRental(c.db, c.params.id); c.audit('Usunięcie wypożyczenia', 'rental', r.id, r.number); return { ok: true }; });

// Leasing
route('POST', 'leases/preview', 'staff', (c) => L.leaseSchedule(L.leaseParams(c.body)));
route('POST', 'leases', 'staff', (c) => { const l = L.createLease(c.db, c.body, c.user); c.audit('Nowa umowa leasingu', 'lease', l.id, l.number); return l; });
route('POST', 'leases/:id/pay/:n', 'staff', (c) => { const { lease, inst } = L.payInstallment(c.db, c.params.id, c.params.n, c.body); c.audit(inst.paidDate ? 'Wpłata raty' : 'Cofnięcie wpłaty raty', 'lease', lease.id, `${lease.number} rata ${inst.n}`); return lease; });
route('POST', 'leases/:id/end', 'staff', (c) => { const l = L.endLease(c.db, c.params.id, c.body); c.audit('Zakończenie umowy leasingu', 'lease', l.id, `${l.number}: ${l.endType}`); return l; });
route('PUT', 'leases/:id', 'staff', (c) => { const l = L.updateLease(c.db, c.params.id, c.body); c.audit('Edycja umowy', 'lease', l.id, l.number); return l; });
route('DELETE', 'leases/:id', 'admin', (c) => { const l = L.deleteLease(c.db, c.params.id); c.audit('Usunięcie umowy leasingu', 'lease', l.id, l.number); return { ok: true }; });

// Administracja
route('PUT', 'settings', 'admin', (c) => { const s = L.updateSettings(c.db, c.body); c.audit('Zmiana ustawień', 'settings'); return s; });
route('GET', 'users', 'admin', (c) => c.db.users.map(publicUser));
route('POST', 'users', 'admin', (c) => { const u = auth.createUser(c.db, c.body); c.audit('Dodanie użytkownika', 'user', u.id, `${u.login} (${u.role})`); return publicUser(u); });
route('PUT', 'users/:id', 'admin', (c) => {
  const u = L.find(c.db, 'users', c.params.id);
  const role = c.body.role === 'admin' ? 'admin' : c.body.role === 'staff' ? 'staff' : u.role;
  const active = c.body.active === undefined ? u.active : !!c.body.active;
  if (u.id === c.user.id) need(role === 'admin' && active, 'Nie możesz odebrać sobie uprawnień ani zablokować własnego konta');
  const adminsLeft = c.db.users.filter((x) => x.active && x.role === 'admin' && x.id !== u.id).length + (role === 'admin' && active ? 1 : 0);
  need(adminsLeft >= 1, 'Musi pozostać co najmniej jeden aktywny administrator');
  u.name = str(c.body.name, 100) || u.name; u.role = role; u.active = active;
  if (c.body.password) { auth.checkPasswordStrength(c.body.password); u.passwordHash = auth.hashPassword(c.body.password); }
  if (c.body.password || !active) sessions.destroyUser(u.id);
  c.audit('Edycja użytkownika', 'user', u.id, `${u.login} (${u.role}${u.active ? '' : ', zablokowany'}${c.body.password ? ', nowe hasło' : ''})`);
  return publicUser(u);
});
const intParam = (v, def, min, max) => { const n = Math.trunc(Number(v)); return v && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
route('GET', 'audit', 'admin', (c) => c.store.auditList({ limit: intParam(c.query.get('limit'), 200, 1, 500), offset: intParam(c.query.get('offset'), 0, 0, 1e9), q: str(c.query.get('q'), 100) }));
route('GET', 'export', 'admin', (c) => { c.audit('Eksport danych', 'system'); return L.exportData(c.db); });
route('POST', 'import', 'admin', (c) => { const f = c.store.backup(Infinity, true); L.importData(c.db, c.body); c.audit('Import danych z pliku', 'system', null, f ? 'kopia: ' + path.basename(f) : ''); return { ok: true }; });
route('POST', 'backup', 'admin', (c) => { const f = c.store.backup(30, true); c.audit('Ręczna kopia zapasowa', 'system', null, f && path.basename(f)); return { file: f && path.basename(f) }; });
route('POST', 'seed', 'admin', (c) => { L.seed(c.db, c.user); c.audit('Wczytanie danych przykładowych', 'system'); return { ok: true }; });

function matchRoute(method, parts) {
  let pathMatched = false;
  for (const r of routes) {
    if (r.parts.length !== parts.length) continue;
    const params = {};
    if (!r.parts.every((p, i) => (p.startsWith(':') ? ((params[p.slice(1)] = parts[i]), true) : p === parts[i]))) continue;
    pathMatched = true;
    if (r.method === method) return { r, params };
  }
  throw new ApiError(pathMatched ? 405 : 404, pathMatched ? 'Niedozwolona metoda' : 'Nieznany adres API');
}

async function handleApi(req, res, url) {
  const parts = url.pathname.slice(5).split('/').filter(Boolean).map(decode);
  const { r, params } = matchRoute(req.method, parts);
  const ip = clientIp(req);
  const mutating = req.method !== 'GET' && req.method !== 'HEAD';

  // Ochrona CSRF: wymagany własny nagłówek (wymusza preflight CORS) + zgodność Origin
  if (mutating) {
    need(req.headers['x-requested-with'] === 'fetch', 'Brak nagłówka zabezpieczającego', 403);
    if (req.headers.origin) {
      let host = '';
      try { host = new URL(req.headers.origin).host; } catch { /* ignore */ }
      need(host === req.headers.host, 'Niedozwolone źródło żądania', 403);
    }
  }

  const token = parseCookies(req).sid;
  const authorize = () => {
    const session = sessions.check(token);
    const user = session ? store.db.users.find((u) => u.id === session.userId && u.active) : null;
    if (session && !user) sessions.destroy(token);
    if (r.role !== 'public') {
      need(user, 'Zaloguj się ponownie', 401);
      need(r.role !== 'admin' || user.role === 'admin', 'Brak uprawnień (wymagany administrator)', 403);
    }
    return { session, user };
  };
  // Najpierw uprawnienia, potem treść (nie czytamy dużych danych od niezalogowanych). W trakcie czytania inne
  // żądanie mogło podmienić store.db albo zakończyć sesję, więc stan pobieramy dopiero po nim; dalej jest już synchronicznie.
  let { session, user } = authorize();
  let body = {};
  if (mutating) {
    body = await readBody(req, parts[0] === 'import' ? 50e6 : 1e6);
    const renewed = session?.renewed;
    ({ session, user } = authorize());
    if (session && renewed) session.renewed = true;
  }
  const db = store.db;

  const headers = {};
  const audits = [];
  const c = {
    req, db, store, ip, params, query: url.searchParams, user, session, token,
    body,
    setCookie: (v) => { headers['Set-Cookie'] = v; },
    login: (u) => { if (token) sessions.destroy(token); headers['Set-Cookie'] = sessionCookie(req, sessions.create(u.id, ip), auth.SESSION_TTL_MS / 1000); },
    audit: (action, entity, entityId, details) => audits.push({ action, entity, entityId, details }),
  };
  if (session?.renewed && user && !headers['Set-Cookie']) headers['Set-Cookie'] = sessionCookie(req, token, auth.SESSION_TTL_MS / 1000);

  let result;
  try {
    L.refreshStatuses(db);
    result = r.handler(c);
    store.commit();
  } catch (e) {
    store.rollback();
    // nieudane logowania zapisujemy mimo błędu
    for (const a of audits.filter((x) => x.action === 'Nieudane logowanie')) store.audit({ ...a, userName: null, ip });
    throw e;
  }
  const who = c.user || user;
  for (const a of audits) store.audit({ ...a, userId: who?.id, userName: who?.name, ip });
  send(res, req, 200, result, headers);
}

// ---------- Pliki statyczne ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
function serveStatic(req, res, url) {
  let rel = decode(url.pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { ...securityHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Nie znaleziono');
  }
  res.writeHead(200, { ...securityHeaders(req), 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res, url);
  } catch (e) {
    if (res.headersSent) return res.destroy();
    if (e instanceof ApiError) return send(res, req, e.status, { error: e.message }, e.status === 413 ? { Connection: 'close' } : {});
    console.error(new Date().toISOString(), req.method, url.pathname, e);
    send(res, req, 500, { error: 'Wewnętrzny błąd serwera' });
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;

// ---------- Start, kopie zapasowe, zamykanie ----------
function dailyJobs() {
  try { const f = store.backup(30); if (f) console.log('Kopia zapasowa:', f); } catch (e) { console.error('Błąd kopii zapasowej:', e.message); }
  sessions.purge();
  limiter.cleanup();
}
dailyJobs();
const timer = setInterval(dailyJobs, 60 * 60 * 1000);
timer.unref();

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${config.port} jest zajęty - aplikacja może już działać. Inny port ustawisz zmienną PORT.` : e);
  store.close();
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  const shown = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log(`\n  Leasing i Wypożyczalnia działa:  http://${shown}:${config.port}\n  Dane: ${store.file}\n  Zatrzymanie: Ctrl+C\n`);
  if (!store.db.users.length) console.log('  Pierwsze uruchomienie - otwórz stronę w przeglądarce i utwórz konto administratora.\n');
});
function shutdown() {
  server.close(() => { store.close(); process.exit(0); });
  setTimeout(() => { store.close(); process.exit(0); }, 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
