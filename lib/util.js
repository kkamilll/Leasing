'use strict';
// Ten plik działa też w przeglądarce (demo), więc nie używa modułów Node.js.
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const need = (cond, msg, status = 400) => { if (!cond) throw new ApiError(status, msg); };

const uid = () => globalThis.crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Dzisiejsza data lokalna YYYY-MM-DD. */
function today() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}
/** Data lokalna przesunięta o offsetDays dni (liczona na kalendarzu, więc odporna na zmianę czasu). */
const localDate = (offsetDays = 0) => addDays(today(), offsetDays);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Sprawdza, czy data istnieje w kalendarzu (Date.parse przyjmuje np. 31 lutego). */
const isDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
};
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

/** Przycina tekst i ogranicza długość; wartości inne niż tekst i liczba dają pusty tekst. */
const str = (v, max = 500) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
/** Liczba >= 0 (lub w zakresie), z komunikatem błędu. */
function num(v, label, { min = 0, max = 1e10, def = 0 } = {}) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  need(Number.isFinite(n) && n >= min && n <= max, `Nieprawidłowa wartość: ${label}`);
  return n;
}

module.exports = { ApiError, need, uid, nowIso, round2, localDate, today, isDate, daysBetween, addDays, addMonths, str, num };
