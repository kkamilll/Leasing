'use strict';
// Trasy API z logiką biznesową, wspólne dla serwera i wersji demo w przeglądarce.
// Dlatego nie używają modułów Node.js; logowanie, konta i kopie zapasowe są w server.js.
const { ApiError, uid, nowIso, str } = require('./util');
const L = require('./logic');

// role: 'public' | 'staff' (każdy zalogowany) | 'admin'
const routes = [];
const route = (method, pattern, role, handler) => routes.push({ method, parts: pattern.split('/').filter(Boolean), role, handler });

route('GET', 'state', 'staff', ({ db, user }) => ({
  user: { id: user.id, login: user.login, name: user.name, role: user.role },
  settings: db.settings, customers: db.customers, assets: db.assets, rentals: db.rentals, leases: db.leases,
}));
route('GET', 'dashboard', 'staff', (c) => L.dashboard(c.db));
route('GET', 'reports', 'staff', (c) => L.reports(c.db, c.query.get('year')));

// Klienci
route('POST', 'customers', 'staff', (c) => { const x = { id: uid(), ...L.cleanCustomer(c.body), createdAt: nowIso() }; c.db.customers.push(x); c.audit('Dodanie klienta', 'customer', x.id, x.name); return x; });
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
const intParam = (v, def, min, max) => { const n = Math.trunc(Number(v)); return v && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
route('GET', 'audit', 'admin', (c) => c.store.auditList({ limit: intParam(c.query.get('limit'), 200, 1, 500), offset: intParam(c.query.get('offset'), 0, 0, 1e9), q: str(c.query.get('q'), 100) }));
route('GET', 'export', 'admin', (c) => { c.audit('Eksport danych', 'system'); return L.exportData(c.db); });
route('POST', 'import', 'admin', (c) => { const f = c.store.backup(Infinity, true); L.importData(c.db, c.body); c.audit('Import danych z pliku', 'system', null, f ? 'kopia: ' + f.split(/[\\/]/).pop() : ''); return { ok: true }; });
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

module.exports = { route, matchRoute };
