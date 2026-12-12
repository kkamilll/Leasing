'use strict';
// Magazyn danych: SQLite (wbudowany w Node 22+).
// Dane trzymane są w pamięci, a po każdym żądaniu zmienione rekordy zapisywane są
// w jednej transakcji. Błąd w trakcie żądania = wycofanie zmian (rollback).
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const COLLECTIONS = ['users', 'customers', 'assets', 'rentals', 'leases'];
const META = ['settings', 'counters'];

const DEFAULT_SETTINGS = {
  lateSurchargePct: 50,
  company: { name: 'Wypożyczalnia i Leasing Sprzętu', address: '', taxId: '', phone: '', email: '', bank: '' },
};

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'leasing.sqlite');
    this.sql = new DatabaseSync(this.file);
    this.sql.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (col, id));
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL, ip TEXT);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id TEXT, user_name TEXT,
        action TEXT NOT NULL, entity TEXT, entity_id TEXT, details TEXT, ip TEXT);
      CREATE INDEX IF NOT EXISTS audit_ts ON audit (ts);
    `);
    this.stmt = {
      put: this.sql.prepare('INSERT INTO docs (col, id, data) VALUES (?, ?, ?) ON CONFLICT (col, id) DO UPDATE SET data = excluded.data'),
      del: this.sql.prepare('DELETE FROM docs WHERE col = ? AND id = ?'),
      all: this.sql.prepare('SELECT col, id, data FROM docs'),
      audit: this.sql.prepare('INSERT INTO audit (ts, user_id, user_name, action, entity, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    };
    this.load();
  }

  load() {
    this.persisted = new Map(); // `${col}\0${id}` -> JSON
    for (const row of this.stmt.all.all()) this.persisted.set(row.col + '\0' + row.id, row.data);
    this.rebuild();
  }

  /** Odtwarza obiekt `db` w pamięci z ostatnio zapisanego stanu. */
  rebuild() {
    const db = { settings: structuredClone(DEFAULT_SETTINGS), counters: {} };
    for (const c of COLLECTIONS) db[c] = [];
    for (const [key, data] of this.persisted) {
      const [col, id] = key.split('\0');
      if (col === 'meta') db[id] = META.includes(id) ? JSON.parse(data) : undefined;
      else if (db[col]) db[col].push(JSON.parse(data));
    }
    db.settings = { ...structuredClone(DEFAULT_SETTINGS), ...db.settings, company: { ...DEFAULT_SETTINGS.company, ...(db.settings.company || {}) } };
    if (!db.settings.company.name) db.settings.company.name = DEFAULT_SETTINGS.company.name;
    for (const c of COLLECTIONS) db[c].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    this.db = db;
  }

  /** Zapisuje różnice między pamięcią a bazą w jednej transakcji. */
  commit() {
    const ops = [];
    const seen = new Set();
    const check = (col, id, obj) => {
      const key = col + '\0' + id;
      seen.add(key);
      const s = JSON.stringify(obj);
      if (this.persisted.get(key) !== s) ops.push(['put', col, id, s, key]);
    };
    for (const c of COLLECTIONS) for (const rec of this.db[c]) check(c, rec.id, rec);
    for (const m of META) check('meta', m, this.db[m]);
    for (const key of this.persisted.keys()) if (!seen.has(key)) { const [col, id] = key.split('\0'); ops.push(['del', col, id, null, key]); }
    if (!ops.length) return 0;
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      for (const [op, col, id, s] of ops) op === 'put' ? this.stmt.put.run(col, id, s) : this.stmt.del.run(col, id);
      this.sql.exec('COMMIT');
    } catch (e) {
      this.sql.exec('ROLLBACK');
      this.rebuild();
      throw e;
    }
    for (const [op, , , s, key] of ops) op === 'put' ? this.persisted.set(key, s) : this.persisted.delete(key);
    return ops.length;
  }

  rollback() { this.rebuild(); }

  audit(entry) {
    this.stmt.audit.run(new Date().toISOString(), entry.userId || null, entry.userName || null, entry.action,
      entry.entity || null, entry.entityId || null, entry.details ? String(entry.details).slice(0, 1000) : null, entry.ip || null);
  }
  auditList({ limit = 200, offset = 0, q = '' } = {}) {
    const like = '%' + q + '%';
    return this.sql.prepare(`SELECT * FROM audit WHERE ? = '' OR user_name LIKE ? OR action LIKE ? OR details LIKE ? OR entity_id LIKE ?
      ORDER BY id DESC LIMIT ? OFFSET ?`).all(q, like, like, like, like, limit, offset);
  }

  /**
   * Kopia zapasowa całej bazy (bezpieczna w trakcie pracy).
   * Codzienna: leasing-RRRR-MM-DD.sqlite, zachowywane `keep` najnowszych.
   * Ręczna (manual=true): leasing-reczna-<data-czas>.sqlite, nie jest usuwana automatycznie.
   */
  backup(keep = 30, manual = false) {
    const dir = path.join(this.dataDir, 'backup');
    fs.mkdirSync(dir, { recursive: true });
    const iso = new Date().toISOString();
    const file = path.join(dir, manual ? `leasing-reczna-${iso.slice(0, 19).replace(/[T:]/g, '-')}.sqlite` : `leasing-${iso.slice(0, 10)}.sqlite`);
    if (fs.existsSync(file)) return null;
    this.sql.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const old = fs.readdirSync(dir).filter((f) => /^leasing-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort().reverse().slice(keep);
    for (const f of old) fs.unlinkSync(path.join(dir, f));
    return file;
  }

  close() { try { this.sql.close(); } catch { /* ignore */ } }
}

module.exports = { Store, COLLECTIONS, DEFAULT_SETTINGS };
