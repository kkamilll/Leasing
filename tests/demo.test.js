'use strict';
// Testy wersji demo: to samo API bez serwera, dane w pamięci przeglądarki.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDemoApi } = require('../demo/api');
const { localDate, today } = require('../lib/util');

function start() {
  const items = new Map();
  const storage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: (k) => items.delete(k) };
  const api = createDemoApi(storage);
  return { api, storage, call: (method, path, body) => api.handle(method, '/api/' + path, body) };
}

test('demo: działa bez logowania i ma dane przykładowe', () => {
  const { call } = start();
  assert.equal(call('GET', 'session').data.user.role, 'admin');
  const s = call('GET', 'state').data;
  assert.ok(s.customers.length && s.assets.length && s.rentals.length && s.leases.length);
  for (const p of ['dashboard', 'reports?year=' + today().slice(0, 4), 'audit?limit=300&q=', 'users', 'export']) assert.equal(call('GET', p).status, 200, p);
});

test('demo: wypożyczenie i zwrot zapisują się w przeglądarce', () => {
  const { call, storage } = start();
  const s = call('GET', 'state').data;
  const asset = s.assets.find((a) => a.status === 'available' && !s.rentals.some((r) => r.status === 'reserved' && r.items.some((i) => i.assetId === a.id)));
  const r = call('POST', 'rentals', { customerId: s.customers[0].id, items: [{ assetId: asset.id }], startDate: today(), plannedReturn: localDate(2) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(call('POST', `rentals/${r.data.id}/return`, {}).data.total, asset.dailyRate);
  const reopened = createDemoApi(storage);
  assert.equal(reopened.handle('GET', '/api/state').data.rentals.find((x) => x.id === r.data.id).status, 'returned');
  assert.equal(call('GET', 'audit?q=zwrotu').data.length, 1);
});

test('demo: błąd niczego nie zapisuje, konta i kopie są wyłączone', () => {
  const { call } = start();
  const before = call('GET', 'state').data;
  assert.equal(call('POST', 'customers', { name: '' }).status, 400);
  assert.equal(call('POST', 'import', { foo: 1 }).status, 400);
  assert.equal(call('GET', 'nie-ma').status, 404);
  for (const p of ['users', 'password', 'backup', 'logout']) assert.equal(call('POST', p, {}).status, 403, p);
  assert.deepEqual(call('GET', 'state').data, before);
});

test('demo: przywracanie danych, także po uszkodzeniu zapisu', () => {
  const { api, call, storage } = start();
  const count = call('GET', 'state').data.customers.length;
  call('POST', 'customers', { name: 'Nowy' });
  assert.equal(call('GET', 'state').data.customers.length, count + 1);
  api.reset();
  assert.equal(call('GET', 'state').data.customers.length, count);
  storage.setItem('leasing_demo', '{zle');
  assert.equal(call('GET', 'state').data.customers.length, count);
});

test('demo: eksport można wczytać z powrotem', () => {
  const { call } = start();
  const { data } = call('GET', 'export');
  assert.equal(call('POST', 'import', structuredClone(data)).status, 200);
  assert.deepEqual(call('GET', 'export').data.rentals, data.rentals);
});
