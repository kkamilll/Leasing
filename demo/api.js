'use strict';
// API wersji demo: te same trasy i logika co na serwerze, dane w pamięci przeglądarki, bez logowania.
const { ApiError } = require('../lib/util');
const L = require('../lib/logic');
const { matchRoute } = require('../lib/routes');

const KEY = 'leasing_demo';
const USER = { id: 'demo', login: 'demo', name: 'Użytkownik demo', role: 'admin', active: true };
const DISABLED = /^(login|logout|setup|password|backup|users)(\/|$)/;

function sampleData() {
  const db = { settings: structuredClone(L.DEFAULT_SETTINGS), counters: {}, customers: [], assets: [], rentals: [], leases: [], audit: [] };
  L.seed(db, USER);
  return db;
}

function createDemoApi(storage) {
  // Odczyt przy każdym żądaniu: kilka kart nie nadpisuje sobie danych, a błąd niczego nie zapisuje.
  function load() {
    try {
      const db = JSON.parse(storage.getItem(KEY));
      if (db && ['customers', 'assets', 'rentals', 'leases', 'audit'].every((k) => Array.isArray(db[k])) && db.settings?.company && db.counters) return db;
    } catch { /* uszkodzone dane: zaczynamy od przykładowych */ }
    const db = sampleData();
    save(db);
    return db;
  }
  function save(db) {
    try { storage.setItem(KEY, JSON.stringify(db)); } catch { throw new ApiError(507, 'Brak miejsca w pamięci przeglądarki'); }
  }

  function run(method, address, body) {
    const url = new URL(address, 'http://demo');
    const path = url.pathname.replace(/^\/api\//, '');
    if (method === 'GET' && path === 'session') return { user: USER, needsSetup: false, setupAllowed: false };
    if (method === 'GET' && path === 'users') return [USER];
    if (DISABLED.test(path)) throw new ApiError(403, 'Ta funkcja jest wyłączona w demo');

    const { r, params } = matchRoute(method, path.split('/').filter(Boolean).map(decodeURIComponent));
    const db = load();
    L.refreshStatuses(db);
    const store = {
      backup: () => null,
      auditList: ({ limit, offset, q }) => db.audit
        .filter((a) => [a.user_name, a.action, a.details].join(' ').toLowerCase().includes(q.toLowerCase())).slice(offset, offset + limit),
    };
    const audit = (action, entity, id, details) => {
      db.audit.unshift({ ts: new Date().toISOString(), user_name: USER.name, action, details: details || null, ip: null });
      db.audit.length = Math.min(db.audit.length, 300);
    };
    const result = r.handler({ db, store, params, query: url.searchParams, user: USER, body, audit });
    save(db);
    return result;
  }

  return {
    /** Zwraca { status, data } jak serwer. */
    handle(method, address, body = {}) {
      try { return { status: 200, data: run(method, address, body) }; }
      catch (e) {
        if (e instanceof ApiError) return { status: e.status, data: { error: e.message } };
        console.error(e);
        return { status: 500, data: { error: 'Wewnętrzny błąd demo' } };
      }
    },
    reset: () => storage.removeItem(KEY),
  };
}

module.exports = { createDemoApi };
