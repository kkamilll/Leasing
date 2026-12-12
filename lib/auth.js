'use strict';
const crypto = require('crypto');
const { need, uid, nowIso, str } = require('./util');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 h bezczynności
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const [, saltB64, hashB64] = stored.split('$');
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return crypto.timingSafeEqual(expected, actual);
}
// Hash używany, gdy login nie istnieje — żeby czas odpowiedzi nie zdradzał, czy konto istnieje.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

function checkPasswordStrength(pw) {
  need(typeof pw === 'string' && pw.length >= 8, 'Hasło musi mieć co najmniej 8 znaków');
  need(pw.length <= 200, 'Hasło jest za długie');
  need(/[a-zA-Ząćęłńóśźż]/.test(pw) && /[0-9]/.test(pw), 'Hasło musi zawierać litery i cyfry');
}

const publicUser = (u) => u && { id: u.id, login: u.login, name: u.name, role: u.role, active: u.active, createdAt: u.createdAt, lastLogin: u.lastLogin || null };

function createUser(db, b) {
  const login = str(b.login, 50).toLowerCase();
  need(/^[a-z0-9._-]{3,50}$/.test(login), 'Login: 3–50 znaków (litery, cyfry, . _ -)');
  need(!db.users.some((u) => u.login === login), 'Taki login już istnieje');
  checkPasswordStrength(b.password);
  const user = {
    id: uid(), login, name: str(b.name, 100) || login, role: b.role === 'admin' ? 'admin' : 'staff',
    active: true, passwordHash: hashPassword(b.password), createdAt: nowIso(),
  };
  db.users.push(user);
  return user;
}

// ---------- Sesje ----------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

class Sessions {
  constructor(store) {
    this.store = store;
    this.q = {
      insert: store.sql.prepare('INSERT INTO sessions (token_hash, user_id, expires, created, ip) VALUES (?, ?, ?, ?, ?)'),
      get: store.sql.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
      touch: store.sql.prepare('UPDATE sessions SET expires = ? WHERE token_hash = ?'),
      del: store.sql.prepare('DELETE FROM sessions WHERE token_hash = ?'),
      delUser: store.sql.prepare('DELETE FROM sessions WHERE user_id = ?'),
      delUserExcept: store.sql.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?'),
      purge: store.sql.prepare('DELETE FROM sessions WHERE expires < ?'),
    };
  }
  create(userId, ip) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.q.insert.run(sha256(token), userId, Date.now() + SESSION_TTL_MS, Date.now(), ip || null);
    return token;
  }
  /** Zwraca { userId, tokenHash, renewed } albo null. Przedłuża sesję przy aktywności. */
  check(token) {
    if (!token || token.length > 100) return null;
    const h = sha256(token);
    const row = this.q.get.get(h);
    if (!row) return null;
    if (row.expires < Date.now()) { this.q.del.run(h); return null; }
    let renewed = false;
    if (row.expires - Date.now() < SESSION_TTL_MS / 2) { this.q.touch.run(Date.now() + SESSION_TTL_MS, h); renewed = true; }
    return { userId: row.user_id, tokenHash: h, renewed };
  }
  destroy(token) { if (token) this.q.del.run(sha256(token)); }
  destroyUser(userId, exceptTokenHash) {
    if (exceptTokenHash) this.q.delUserExcept.run(userId, exceptTokenHash); else this.q.delUser.run(userId);
  }
  purge() { this.q.purge.run(Date.now()); }
}

// ---------- Ograniczenie prób logowania ----------
class LoginLimiter {
  constructor({ maxFails = 5, windowMs = 15 * 60 * 1000 } = {}) { this.maxFails = maxFails; this.windowMs = windowMs; this.map = new Map(); }
  key(ip, login) { return ip + '|' + String(login).toLowerCase(); }
  blocked(ip, login) {
    const now = Date.now();
    for (const k of [this.key(ip, login), 'ip|' + ip]) {
      const e = this.map.get(k);
      const limit = k.startsWith('ip|') ? this.maxFails * 4 : this.maxFails;
      if (e && e.until > now && e.count >= limit) return Math.ceil((e.until - now) / 60000);
    }
    return 0;
  }
  fail(ip, login) {
    const now = Date.now();
    for (const k of [this.key(ip, login), 'ip|' + ip]) {
      const e = this.map.get(k);
      if (!e || e.until < now) this.map.set(k, { count: 1, until: now + this.windowMs });
      else e.count++;
    }
  }
  success(ip, login) { this.map.delete(this.key(ip, login)); }
  cleanup() { const now = Date.now(); for (const [k, e] of this.map) if (e.until < now) this.map.delete(k); }
}

module.exports = { hashPassword, verifyPassword, DUMMY_HASH, checkPasswordStrength, publicUser, createUser, Sessions, LoginLimiter, SESSION_TTL_MS };
