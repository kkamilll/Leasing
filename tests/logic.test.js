'use strict';
// Testy jednostkowe dat i logiki biznesowej (bez serwera).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib/logic');
const { isDate, addDays, addMonths, daysBetween, localDate, today, round2 } = require('../lib/util');

const emptyDb = () => ({ settings: { lateSurchargePct: 50, company: { name: '' } }, counters: {}, users: [], customers: [], assets: [], rentals: [], leases: [] });
function sampleDb() {
  const db = emptyDb();
  db.customers.push({ id: 'k1', name: 'Klient', createdAt: '2026-01-01T00:00:00.000Z' });
  const asset = L.createAsset(db, { name: 'Koparka', dailyRate: 100, value: 12000 });
  return { db, asset };
}

test('daty: tylko istniejące w kalendarzu', () => {
  assert.equal(isDate('2028-02-29'), true);
  for (const d of ['2026-02-29', '2026-02-31', '2026-04-31', '2026-13-01', '2026-1-1', '', null, 5]) assert.equal(isDate(d), false, String(d));
});

test('daty: koniec miesiąca, przełom roku i zmiana czasu', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2);
  assert.equal(localDate(200), addDays(today(), 200));
});

test('rabat i dopłata za spóźnienie', () => {
  const db = emptyDb();
  const r = { items: [{ dailyRate: 100 }, { dailyRate: 50 }], startDate: '2026-05-01', plannedReturn: '2026-05-05', discountPct: 10 };
  const c = L.rentalCalc(db, r, '2026-05-07');
  assert.deepEqual([c.days, c.lateDays, c.gross, c.discount, c.base, c.lateFee], [6, 2, 900, 90, 810, 150]);
  assert.equal(L.rentalCalc(db, r, '2026-05-01').days, 1, 'zwrot tego samego dnia to jeden dzień');
});

test('harmonogram leasingu spłaca wartość przedmiotu co do grosza', () => {
  const p = { startDate: '2026-01-31', months: 24, value: 80000, initialPayment: 8000, buyoutPct: 5, interestRate: 9 };
  const s = L.leaseSchedule(p);
  let left = p.value - p.initialPayment;
  for (const i of s.installments) left = left * (1 + 0.09 / 12) - i.amount;
  assert.ok(Math.abs(left - s.residual) < 0.2, 'pozostało ' + left);
  assert.equal(s.installments[0].dueDate, '2026-02-28');
  assert.equal(s.totalCost, round2(8000 + s.installment * 24 + 4000));
  assert.throws(() => L.leaseSchedule({ ...p, initialPayment: 77000 }), /przekraczają/);
});

test('zablokowany klient nie odbierze sprzętu z wcześniejszej rezerwacji', () => {
  const { db, asset } = sampleDb();
  const r = L.createRental(db, { customerId: 'k1', items: [{ assetId: asset.id }], startDate: today(), plannedReturn: localDate(3), reservation: true });
  db.customers[0].blocked = true;
  assert.throws(() => L.issueRental(db, r.id, {}), /zablokowany/);
  db.customers[0].blocked = false;
  assert.equal(L.issueRental(db, r.id, {}).status, 'active');
  assert.equal(asset.status, 'rented');
});

test('termin: nie można podać nieistniejącej daty ani przedłużyć bez końca', () => {
  const { db, asset } = sampleDb();
  const r = L.createRental(db, { customerId: 'k1', items: [{ assetId: asset.id }], plannedReturn: localDate(3) });
  assert.throws(() => L.extendRental(db, r.id, { plannedReturn: '2099-02-31' }), /Nieprawidłowa/);
  assert.throws(() => L.extendRental(db, r.id, { plannedReturn: localDate(4000) }), /Zbyt długi/);
});

test('eksport i import zachowują komplet danych', () => {
  const db = emptyDb();
  L.seed(db, { name: 'Szef' });
  const copy = JSON.parse(JSON.stringify(L.exportData(db)));
  const target = emptyDb();
  L.importData(target, structuredClone(copy));
  for (const k of ['customers', 'assets', 'rentals', 'leases', 'counters', 'settings']) assert.deepEqual(target[k], copy[k], k);
});

test('import bez liczników nie powtarza numerów dokumentów', () => {
  const { db, asset } = sampleDb();
  const first = L.createRental(db, { customerId: 'k1', items: [{ assetId: asset.id }], plannedReturn: localDate(1) });
  L.returnRental(db, first.id, {});
  const data = L.exportData(db); delete data.counters;
  const target = emptyDb();
  L.importData(target, structuredClone(data));
  const next = L.createRental(target, { customerId: 'k1', items: [{ assetId: asset.id }], plannedReturn: localDate(1) });
  assert.notEqual(next.number, first.number);
});

test('import starszego formatu z jednym sprzętem w wypożyczeniu', () => {
  const db = emptyDb();
  L.importData(db, {
    customers: [{ id: 'k1', name: 'Klient' }], assets: [{ id: 'a1', name: 'Agregat', dailyRate: 50, status: 'rented' }], leases: [],
    rentals: [{ id: 'r1', number: 'WYP/2025/0001', customerId: 'k1', assetId: 'a1', dailyRate: 50, startDate: '2025-01-01', plannedReturn: '2025-01-05', status: 'active' }],
  });
  assert.deepEqual(db.rentals[0].items, [{ assetId: 'a1', name: 'Agregat', dailyRate: 50 }]);
  assert.equal(db.rentals[0].status, 'overdue');
  assert.equal(L.returnRental(db, 'r1', { returnDate: '2025-01-05' }).total, 200);
});
