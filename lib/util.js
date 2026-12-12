'use strict';
const crypto = require('crypto');

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const need = (cond, msg, status = 400) => { if (!cond) throw new ApiError(status, msg); };

const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Data lokalna YYYY-MM-DD przesunięta o offsetDays dni. */
function localDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}
const today = () => localDate();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s) => typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
const toUtc = (s) => Date.parse(s + 'T00:00:00Z');
const daysBetween = (a, b) => Math.round((toUtc(b) - toUtc(a)) / 86400000);
function addDays(s, n) {
  const d = new Date(toUtc(s)); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
function addMonths(s, m) {
  const [y, mo, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, mo - 1 + m, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** Przycina tekst i ogranicza długość. */
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
/** Liczba >= 0 (lub w zakresie), z komunikatem błędu. */
function num(v, label, { min = 0, max = 1e10, def = 0 } = {}) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  need(Number.isFinite(n) && n >= min && n <= max, `Nieprawidłowa wartość: ${label}`);
  return n;
}

module.exports = { ApiError, need, uid, nowIso, round2, localDate, today, isDate, daysBetween, addDays, addMonths, str, num };
