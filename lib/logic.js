'use strict';
const { ApiError, need, uid, nowIso, round2, today, localDate, isDate, daysBetween, addDays, addMonths, str, num } = require('./util');

const DEFAULT_SETTINGS = {
  lateSurchargePct: 50,
  company: { name: 'Wypożyczalnia i Leasing Sprzętu', address: '', taxId: '', phone: '', email: '', bank: '' },
};

// ---------- Pomocnicze ----------
function find(db, col, id) {
  const item = db[col].find((x) => x.id === id);
  if (!item) throw new ApiError(404, 'Nie znaleziono rekordu');
  return item;
}
function nextNumber(db, prefix, date = today()) {
  const year = date.slice(0, 4);
  const key = `${prefix}-${year}`;
  db.counters[key] = (db.counters[key] || 0) + 1;
  return `${prefix}/${year}/${String(db.counters[key]).padStart(4, '0')}`;
}
const isRecord = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const OPEN = ['reserved', 'active', 'overdue'];
const isOpen = (r) => OPEN.includes(r.status);
const isOut = (r) => r.status === 'active' || r.status === 'overdue';
const rateSum = (r) => round2(r.items.reduce((s, i) => s + i.dailyRate, 0));

// ---------- Klienci ----------
function cleanCustomer(b) {
  const name = str(b.name, 200);
  need(name, 'Podaj nazwę / imię i nazwisko klienta');
  const email = str(b.email, 200);
  need(!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Nieprawidłowy adres e-mail');
  return {
    name, type: b.type === 'company' ? 'company' : 'person',
    taxId: str(b.taxId, 30), idDocument: str(b.idDocument, 50), phone: str(b.phone, 50), email,
    address: str(b.address, 300), notes: str(b.notes, 2000),
    blocked: !!b.blocked, blockReason: b.blocked ? str(b.blockReason, 300) : '',
  };
}

// ---------- Sprzęt ----------
function cleanAsset(b) {
  const name = str(b.name, 200);
  need(name, 'Podaj nazwę sprzętu');
  const inspectionDate = str(b.inspectionDate, 10);
  need(!inspectionDate || isDate(inspectionDate), 'Nieprawidłowa data przeglądu');
  return {
    name, category: str(b.category, 100), serial: str(b.serial, 100),
    dailyRate: round2(num(b.dailyRate, 'stawka dzienna', { max: 1e7 })),
    value: round2(num(b.value, 'wartość', { max: 1e10 })),
    inspectionDate, notes: str(b.notes, 2000),
  };
}
function createAsset(db, b) {
  const a = { id: uid(), ...cleanAsset(b), status: 'available', createdAt: nowIso() };
  db.assets.push(a);
  return a;
}
function updateAsset(db, id, b) {
  const a = find(db, 'assets', id);
  Object.assign(a, cleanAsset(b));
  if (['available', 'service'].includes(b.status)) {
    need(['available', 'service'].includes(a.status), 'Status można zmienić tylko dla sprzętu, który jest na miejscu');
    a.status = b.status;
  }
  return a;
}

// ---------- Kolizje terminów ----------
/** Zakres [start, end) zajęty przez wypożyczenie; przeterminowane blokuje co najmniej do jutra. */
function busyRange(r) {
  let end = r.plannedReturn;
  if (isOut(r) && end <= today()) end = addDays(today(), 1);
  if (end <= r.startDate) end = addDays(r.startDate, 1);
  return [r.startDate, end];
}
function conflicts(db, assetId, from, to, excludeId) {
  if (to <= from) to = addDays(from, 1);
  return db.rentals.filter((r) => r.id !== excludeId && isOpen(r) && r.items.some((i) => i.assetId === assetId))
    .filter((r) => { const [s, e] = busyRange(r); return from < e && s < to; });
}
function assertAssetFree(db, asset, from, to, excludeId, mustBeOnSite) {
  need(!['leased', 'sold'].includes(asset.status), `„${asset.name}” jest ${asset.status === 'leased' ? 'w leasingu' : 'sprzedany'}`);
  if (mustBeOnSite) need(asset.status === 'available', `„${asset.name}” nie jest teraz dostępny (status: ${asset.status === 'rented' ? 'wypożyczony' : 'serwis'})`);
  const c = conflicts(db, asset.id, from, to, excludeId);
  need(!c.length, `„${asset.name}” jest zajęty w tym terminie (${c.map((r) => r.number).join(', ')})`);
}

// ---------- Wypożyczenia ----------
function refreshStatuses(db) {
  const t = today();
  for (const r of db.rentals) if (isOut(r)) r.status = r.plannedReturn < t ? 'overdue' : 'active';
}

function rentalCalc(db, r, end) {
  const days = Math.max(1, daysBetween(r.startDate, end));
  const lateDays = Math.max(0, daysBetween(r.plannedReturn, end));
  const rate = rateSum(r);
  const gross = days * rate;
  const discount = round2(gross * (r.discountPct || 0) / 100);
  const base = round2(gross - discount);
  const lateFee = round2(lateDays * rate * (db.settings.lateSurchargePct / 100));
  return { days, lateDays, rate, gross: round2(gross), discount, base, lateFee };
}

const MAX_RENTAL_DAYS = 3660;
function assertNotBlocked(customer) {
  need(!customer?.blocked, `Klient jest zablokowany${customer?.blockReason ? ': ' + customer.blockReason : ''}`);
}
function createRental(db, b, user) {
  const customer = find(db, 'customers', b.customerId);
  assertNotBlocked(customer);
  const reservation = !!b.reservation;
  const startDate = b.startDate || today();
  need(isDate(startDate) && isDate(b.plannedReturn), 'Podaj prawidłowe daty');
  need(b.plannedReturn >= startDate, 'Data zwrotu nie może być wcześniejsza niż data wydania');
  need(daysBetween(startDate, b.plannedReturn) <= MAX_RENTAL_DAYS, 'Zbyt długi okres wypożyczenia');
  if (!reservation) need(startDate <= today(), 'Dla przyszłej daty wydania utwórz rezerwację');
  need(Array.isArray(b.items) && b.items.length >= 1 && b.items.length <= 50 && b.items.every(isRecord), 'Wybierz co najmniej jeden sprzęt');
  const ids = b.items.map((i) => i.assetId);
  need(new Set(ids).size === ids.length, 'Ten sam sprzęt wybrano kilka razy');
  const items = b.items.map((i) => {
    const asset = find(db, 'assets', i.assetId);
    assertAssetFree(db, asset, startDate, b.plannedReturn, null, !reservation);
    const rate = i.dailyRate === undefined || i.dailyRate === '' || i.dailyRate === null ? asset.dailyRate : num(i.dailyRate, 'stawka', { max: 1e7 });
    return { assetId: asset.id, name: asset.name, dailyRate: round2(rate) };
  });
  const r = {
    id: uid(), number: nextNumber(db, 'WYP', startDate), customerId: customer.id, items,
    startDate, plannedReturn: b.plannedReturn,
    deposit: round2(num(b.deposit, 'kaucja', { max: 1e9 })),
    discountPct: num(b.discountPct, 'rabat', { max: 100 }),
    status: reservation ? 'reserved' : 'active', notes: str(b.notes, 2000),
    createdAt: nowIso(), createdBy: user?.name || null, issuedAt: reservation ? null : nowIso(),
    returnDate: null, damageFee: 0, lateFee: 0, baseAmount: 0, total: 0, settlement: 0,
    paid: false, paidDate: null, paidMethod: null, returnNotes: '',
  };
  if (!reservation) for (const i of items) find(db, 'assets', i.assetId).status = 'rented';
  db.rentals.push(r);
  refreshStatuses(db);
  return r;
}

function issueRental(db, id, b) {
  const r = find(db, 'rentals', id);
  need(r.status === 'reserved', 'Można wydać tylko zarezerwowany sprzęt');
  assertNotBlocked(db.customers.find((c) => c.id === r.customerId));
  const startDate = b.startDate || today();
  need(isDate(startDate) && startDate <= today(), 'Data wydania nie może być w przyszłości');
  need(r.plannedReturn >= startDate, 'Planowany zwrot jest wcześniejszy niż data wydania - najpierw zmień termin');
  for (const i of r.items) assertAssetFree(db, find(db, 'assets', i.assetId), startDate, r.plannedReturn, r.id, true);
  r.startDate = startDate;
  r.status = 'active';
  r.issuedAt = nowIso();
  if (b.deposit !== undefined && b.deposit !== '') r.deposit = round2(num(b.deposit, 'kaucja', { max: 1e9 }));
  for (const i of r.items) find(db, 'assets', i.assetId).status = 'rented';
  refreshStatuses(db);
  return r;
}

function cancelRental(db, id, b) {
  const r = find(db, 'rentals', id);
  need(r.status === 'reserved', 'Anulować można tylko rezerwację');
  r.status = 'cancelled';
  r.cancelledAt = nowIso();
  r.returnNotes = str(b.reason, 500);
  return r;
}

function extendRental(db, id, b) {
  const r = find(db, 'rentals', id);
  need(isOpen(r), 'Nie można zmienić terminu zakończonego wypożyczenia');
  need(isDate(b.plannedReturn) && b.plannedReturn >= r.startDate, 'Nieprawidłowa nowa data zwrotu');
  need(daysBetween(r.startDate, b.plannedReturn) <= MAX_RENTAL_DAYS, 'Zbyt długi okres wypożyczenia');
  for (const i of r.items) {
    const c = conflicts(db, i.assetId, r.startDate, b.plannedReturn, r.id);
    need(!c.length, `„${i.name}” ma kolejną rezerwację w tym terminie (${c.map((x) => x.number).join(', ')})`);
  }
  r.plannedReturn = b.plannedReturn;
  refreshStatuses(db);
  return r;
}

function returnRental(db, id, b) {
  const r = find(db, 'rentals', id);
  need(isOut(r), 'To wypożyczenie nie jest wydane');
  const returnDate = b.returnDate || today();
  need(isDate(returnDate) && returnDate >= r.startDate, 'Data zwrotu nie może być wcześniejsza niż data wydania');
  need(returnDate <= today(), 'Data zwrotu nie może być w przyszłości');
  const damaged = new Set(Array.isArray(b.damaged) ? b.damaged : []);
  const c = rentalCalc(db, r, returnDate);
  r.returnDate = returnDate;
  r.items.forEach((i) => { i.condition = damaged.has(i.assetId) ? 'damaged' : 'ok'; });
  r.condition = damaged.size ? 'damaged' : 'ok';
  r.damageFee = round2(num(b.damageFee, 'opłata za uszkodzenia', { max: 1e9 }));
  r.lateFee = b.waiveLateFee ? 0 : c.lateFee;
  r.baseAmount = c.base;
  r.days = c.days;
  r.total = round2(c.base + r.lateFee + r.damageFee);
  r.settlement = round2(r.total - r.deposit); // >0 klient dopłaca, <0 zwrot kaucji
  r.returnNotes = str(b.returnNotes, 2000);
  r.status = 'returned';
  for (const i of r.items) {
    const a = db.assets.find((x) => x.id === i.assetId);
    if (a && a.status === 'rented') a.status = i.condition === 'damaged' ? 'service' : 'available';
  }
  return r;
}

function setRentalPaid(db, id, b) {
  const r = find(db, 'rentals', id);
  need(r.status === 'returned', 'Rozliczyć można tylko zwrócone wypożyczenie');
  r.paid = !!b.paid;
  r.paidDate = r.paid ? (isDate(b.paidDate) ? b.paidDate : today()) : null;
  r.paidMethod = r.paid ? (['cash', 'card', 'transfer'].includes(b.method) ? b.method : 'cash') : null;
  return r;
}

function updateRental(db, id, b) {
  const r = find(db, 'rentals', id);
  if (b.notes !== undefined) r.notes = str(b.notes, 2000);
  if (r.status === 'reserved' && b.deposit !== undefined) r.deposit = round2(num(b.deposit, 'kaucja', { max: 1e9 }));
  return r;
}

function deleteRental(db, id) {
  const r = find(db, 'rentals', id);
  if (isOut(r)) for (const i of r.items) { const a = db.assets.find((x) => x.id === i.assetId); if (a && a.status === 'rented') a.status = 'available'; }
  db.rentals = db.rentals.filter((x) => x !== r);
  return r;
}

// ---------- Leasing ----------
function leaseSchedule({ startDate, months, value, initialPayment, buyoutPct, interestRate }) {
  const financed = value - initialPayment;
  const residual = value * (buyoutPct / 100);
  need(financed > residual, 'Wpłata własna i wykup przekraczają wartość przedmiotu');
  const r = interestRate / 100 / 12;
  const pay = round2(r === 0 ? (financed - residual) / months : ((financed - residual / Math.pow(1 + r, months)) * r) / (1 - Math.pow(1 + r, -months)));
  const installments = [];
  for (let n = 1; n <= months; n++) installments.push({ n, dueDate: addMonths(startDate, n), amount: pay, paidDate: null });
  return { installment: pay, residual: round2(residual), installments, financed: round2(financed), totalCost: round2(initialPayment + pay * months + residual) };
}
function leaseParams(b, assetValue) {
  const p = {
    startDate: b.startDate || today(),
    months: num(b.months, 'okres', { min: 1, max: 120, def: NaN }),
    value: num(b.value, 'wartość', { min: 0.01, max: 1e10, def: assetValue ?? NaN }),
    initialPayment: num(b.initialPayment, 'wpłata własna', { max: 1e10 }),
    buyoutPct: num(b.buyoutPct, 'wykup', { max: 99 }),
    interestRate: num(b.interestRate, 'oprocentowanie', { max: 100 }),
  };
  need(isDate(p.startDate), 'Nieprawidłowa data rozpoczęcia');
  need(Number.isInteger(p.months), 'Okres leasingu: 1–120 pełnych miesięcy');
  need(p.value > 0, 'Podaj wartość przedmiotu');
  need(p.initialPayment < p.value, 'Wpłata własna musi być mniejsza niż wartość');
  return p;
}
function createLease(db, b, user) {
  const customer = find(db, 'customers', b.customerId);
  assertNotBlocked(customer);
  const asset = find(db, 'assets', b.assetId);
  need(asset.status === 'available', `„${asset.name}” nie jest dostępny`);
  need(!db.rentals.some((r) => isOpen(r) && r.items.some((i) => i.assetId === asset.id)), `„${asset.name}” ma otwarte rezerwacje - najpierw je anuluj`);
  const p = leaseParams(b, asset.value);
  const s = leaseSchedule(p);
  const lease = {
    id: uid(), number: nextNumber(db, 'LEA', p.startDate), customerId: customer.id, assetId: asset.id, assetName: asset.name,
    ...p, value: round2(p.value), initialPayment: round2(p.initialPayment),
    installment: s.installment, buyoutValue: s.residual, installments: s.installments,
    status: 'active', endDate: null, endType: null, notes: str(b.notes, 2000), createdAt: nowIso(), createdBy: user?.name || null,
  };
  asset.status = 'leased';
  db.leases.push(lease);
  return lease;
}
function payInstallment(db, id, n, b) {
  const l = find(db, 'leases', id);
  const inst = l.installments.find((i) => i.n === Number(n));
  need(inst, 'Nie ma takiej raty');
  if (b.unpay) inst.paidDate = null;
  else { need(l.status === 'active', 'Umowa jest zakończona'); inst.paidDate = isDate(b.paidDate) ? b.paidDate : today(); }
  return { lease: l, inst };
}
function endLease(db, id, b) {
  const l = find(db, 'leases', id);
  need(l.status === 'active', 'Umowa jest już zakończona');
  need(['buyout', 'return', 'terminate'].includes(b.type), 'Nieprawidłowy sposób zakończenia');
  const date = b.date || today();
  need(isDate(date), 'Nieprawidłowa data');
  l.status = b.type === 'terminate' ? 'terminated' : 'finished';
  l.endType = b.type;
  l.endDate = date;
  l.endNotes = str(b.notes, 2000);
  const a = db.assets.find((x) => x.id === l.assetId);
  if (a) {
    if (b.type === 'buyout') { a.status = 'sold'; a.notes = (a.notes ? a.notes + '\n' : '') + `Wykupiony w ramach ${l.number} (${date})`; }
    else a.status = b.condition === 'damaged' ? 'service' : 'available';
  }
  return l;
}
function updateLease(db, id, b) { const l = find(db, 'leases', id); if (b.notes !== undefined) l.notes = str(b.notes, 2000); return l; }
function deleteLease(db, id) {
  const l = find(db, 'leases', id);
  if (l.status === 'active') { const a = db.assets.find((x) => x.id === l.assetId); if (a && a.status === 'leased') a.status = 'available'; }
  db.leases = db.leases.filter((x) => x !== l);
  return l;
}

// ---------- Usuwanie klientów / sprzętu ----------
function deleteCustomer(db, id) {
  const c = find(db, 'customers', id);
  need(!db.rentals.some((r) => r.customerId === id) && !db.leases.some((l) => l.customerId === id), 'Klient ma historię wypożyczeń/leasingu - zamiast usuwać, zablokuj go');
  db.customers = db.customers.filter((x) => x !== c);
  return c;
}
function deleteAsset(db, id) {
  const a = find(db, 'assets', id);
  need(!db.rentals.some((r) => r.items.some((i) => i.assetId === id)) && !db.leases.some((l) => l.assetId === id), 'Sprzęt ma historię - nie można go usunąć');
  db.assets = db.assets.filter((x) => x !== a);
  return a;
}

// ---------- Ustawienia ----------
function updateSettings(db, b) {
  const s = db.settings;
  if (b.lateSurchargePct !== undefined) s.lateSurchargePct = num(b.lateSurchargePct, 'dopłata za spóźnienie', { max: 500 });
  if (isRecord(b.company)) for (const k of Object.keys(s.company)) if (b.company[k] !== undefined) s.company[k] = str(b.company[k], 300);
  return s;
}

// ---------- Pulpit i raporty ----------
function dashboard(db) {
  const t = today();
  const in7 = localDate(7);
  const in30 = localDate(30);
  const month = t.slice(0, 7);
  const out = db.rentals.filter(isOut);
  const activeLeases = db.leases.filter((l) => l.status === 'active');
  const unpaid = [];
  for (const l of activeLeases) for (const i of l.installments) if (!i.paidDate && i.dueDate <= in7) unpaid.push({ leaseId: l.id, number: l.number, customerId: l.customerId, ...i });
  unpaid.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const rentRev = db.rentals.filter((r) => r.status === 'returned' && r.returnDate.startsWith(month)).reduce((s, r) => s + r.total, 0);
  const leaseRev = db.leases.flatMap((l) => l.installments).filter((i) => i.paidDate && i.paidDate.startsWith(month)).reduce((s, i) => s + i.amount, 0);
  const count = (st) => db.assets.filter((a) => a.status === st).length;
  return {
    counts: {
      assets: db.assets.length, available: count('available'), rented: count('rented'), leased: count('leased'), service: count('service'),
      customers: db.customers.length, openRentals: out.length, overdue: out.filter((r) => r.status === 'overdue').length,
      reservations: db.rentals.filter((r) => r.status === 'reserved').length,
      activeLeases: activeLeases.length, overdueInstallments: unpaid.filter((i) => i.dueDate < t).length,
      unsettled: db.rentals.filter((r) => r.status === 'returned' && !r.paid && r.settlement > 0).length,
    },
    revenueMonth: { rentals: round2(rentRev), leases: round2(leaseRev) },
    dueReturns: out.filter((r) => r.plannedReturn <= in7).sort((a, b) => a.plannedReturn.localeCompare(b.plannedReturn)),
    toIssue: db.rentals.filter((r) => r.status === 'reserved' && r.startDate <= in7).sort((a, b) => a.startDate.localeCompare(b.startDate)),
    unpaidInstallments: unpaid,
    inspections: db.assets.filter((a) => a.inspectionDate && a.inspectionDate <= in30 && a.status !== 'sold').sort((a, b) => a.inspectionDate.localeCompare(b.inspectionDate)),
  };
}

function reports(db, year) {
  year = /^\d{4}$/.test(String(year)) ? String(year) : today().slice(0, 4);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `${year}-${String(i + 1).padStart(2, '0')}`, rentals: 0, rentalCount: 0, leases: 0, damage: 0, late: 0 }));
  const idx = (d) => (d && d.startsWith(year) ? Number(d.slice(5, 7)) - 1 : -1);
  const perCustomer = new Map();
  for (const r of db.rentals) {
    const i = idx(r.returnDate);
    if (r.status !== 'returned' || i < 0) continue;
    months[i].rentals += r.total; months[i].rentalCount++; months[i].damage += r.damageFee; months[i].late += r.lateFee;
    perCustomer.set(r.customerId, (perCustomer.get(r.customerId) || 0) + r.total);
  }
  for (const l of db.leases) for (const inst of l.installments) {
    const i = idx(inst.paidDate);
    if (i >= 0) { months[i].leases += inst.amount; perCustomer.set(l.customerId, (perCustomer.get(l.customerId) || 0) + inst.amount); }
  }
  months.forEach((m) => { for (const k of ['rentals', 'leases', 'damage', 'late']) m[k] = round2(m[k]); m.total = round2(m.rentals + m.leases); });

  // Wykorzystanie sprzętu: dni wydania w roku / dni roku (do dziś)
  const yStart = `${year}-01-01`;
  const yEndFull = `${Number(year) + 1}-01-01`;
  const yEnd = yEndFull < addDays(today(), 1) ? yEndFull : addDays(today(), 1);
  const span = Math.max(1, daysBetween(yStart, yEnd));
  const assets = db.assets.map((a) => {
    let days = 0; let revenue = 0;
    for (const r of db.rentals) {
      if (!['active', 'overdue', 'returned'].includes(r.status)) continue;
      const item = r.items.find((x) => x.assetId === a.id);
      if (!item) continue;
      const s = r.startDate > yStart ? r.startDate : yStart;
      const endRaw = r.returnDate || addDays(today(), 1);
      const e = endRaw < yEnd ? endRaw : yEnd;
      if (e > s) days += daysBetween(s, e);
      if (r.status === 'returned' && idx(r.returnDate) >= 0) {
        const share = rateSum(r) ? item.dailyRate / rateSum(r) : 1 / r.items.length;
        revenue += r.baseAmount * share;
      }
    }
    return { id: a.id, name: a.name, category: a.category, status: a.status, days, utilization: round2((days / span) * 100), revenue: round2(revenue) };
  }).sort((a, b) => b.revenue - a.revenue);
  const customers = [...perCustomer].map(([id, total]) => ({ id, name: db.customers.find((c) => c.id === id)?.name || '-', total: round2(total) }))
    .sort((a, b) => b.total - a.total).slice(0, 10);
  const total = months.reduce((s, m) => s + m.total, 0);
  return { year, months, assets, customers, total: round2(total) };
}

// ---------- Eksport / import / migracja ----------
function exportData(db) {
  return { app: 'leasing-wypozyczalnia', version: 2, exportedAt: nowIso(), settings: db.settings, counters: db.counters,
    customers: db.customers, assets: db.assets, rentals: db.rentals, leases: db.leases };
}
/** Uzupełnia dane ze starszej wersji (wypożyczenie z jednym assetId). */
function migrateRental(r, assets) {
  if (!Array.isArray(r.items)) {
    const a = assets.find((x) => x.id === r.assetId);
    r.items = [{ assetId: r.assetId, name: a?.name || '', dailyRate: r.dailyRate || 0, ...(r.condition ? { condition: r.condition } : {}) }];
    delete r.assetId; delete r.dailyRate;
  }
  r.discountPct ??= 0; r.baseAmount ??= Math.max(0, round2((r.total || 0) - (r.lateFee || 0) - (r.damageFee || 0)));
  r.settlement ??= round2((r.total || 0) - (r.deposit || 0));
  return r;
}
// Import przyjmuje plik z zewnątrz, więc każde pole używane przez aplikację jest sprawdzane.
const ID_RE = /^[\w-]{1,64}$/;
const MAX_MONEY = 1e13;
const oneOf = (v, allowed, label) => { need(allowed.includes(v), `Uszkodzone dane w pliku: ${label}`); return v; };
const reqDate = (v, label) => { need(isDate(v), `Uszkodzone dane w pliku: ${label}`); return v; };
const optDate = (v, label) => (v === undefined || v === null || v === '' ? null : reqDate(v, label));
const timestamp = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : nowIso());
const reqId = (v) => { need(typeof v === 'string' && ID_RE.test(v), 'Uszkodzone dane w pliku: identyfikator'); return v; };
const money = (v, label, min = 0) => num(v, label, { min, max: MAX_MONEY });

function importCustomer(c) {
  return { ...c, ...cleanCustomer({ ...c, email: '' }), email: str(c.email, 200), createdAt: timestamp(c.createdAt) };
}
function importAsset(a) {
  return { ...a, ...cleanAsset(a), status: oneOf(a.status, ['available', 'rented', 'leased', 'service', 'sold'], 'status sprzętu'), createdAt: timestamp(a.createdAt) };
}
function importRental(raw, assets) {
  const r = migrateRental({ ...raw }, assets);
  need(r.items.length >= 1 && r.items.every(isRecord), 'Uszkodzone dane w pliku: pozycje wypożyczenia');
  const status = oneOf(r.status, [...OPEN, 'returned', 'cancelled'], 'status wypożyczenia');
  const out = {
    ...r, number: str(r.number, 50), customerId: reqId(r.customerId), status,
    items: r.items.map((i) => ({ ...i, assetId: reqId(i.assetId), name: str(i.name, 200), dailyRate: money(i.dailyRate, 'stawka') })),
    startDate: reqDate(r.startDate, 'data wydania'), plannedReturn: reqDate(r.plannedReturn, 'planowany zwrot'),
    returnDate: status === 'returned' ? reqDate(r.returnDate, 'data zwrotu') : optDate(r.returnDate, 'data zwrotu'),
    deposit: money(r.deposit, 'kaucja'), discountPct: num(r.discountPct, 'rabat', { max: 100 }),
    damageFee: money(r.damageFee, 'uszkodzenia'), lateFee: money(r.lateFee, 'spóźnienie'), baseAmount: money(r.baseAmount, 'wynajem'),
    total: money(r.total, 'należność'), settlement: money(r.settlement, 'rozliczenie', -MAX_MONEY),
    paid: !!r.paid, paidDate: optDate(r.paidDate, 'data rozliczenia'),
    notes: str(r.notes, 2000), returnNotes: str(r.returnNotes, 2000), createdAt: timestamp(r.createdAt),
  };
  if (r.days !== undefined) out.days = num(r.days, 'liczba dni');
  return out;
}
function importLease(l) {
  need(Array.isArray(l.installments) && l.installments.length >= 1 && l.installments.length <= 120 && l.installments.every(isRecord), 'Uszkodzone dane w pliku: harmonogram');
  return {
    ...l, number: str(l.number, 50), customerId: reqId(l.customerId), assetId: reqId(l.assetId), assetName: str(l.assetName, 200),
    status: oneOf(l.status, ['active', 'finished', 'terminated'], 'status umowy'),
    startDate: reqDate(l.startDate, 'data umowy'), endDate: optDate(l.endDate, 'data zakończenia'),
    months: num(l.months, 'okres', { min: 1, max: 120, def: l.installments.length }),
    value: money(l.value, 'wartość'), initialPayment: money(l.initialPayment, 'wpłata własna'),
    installment: money(l.installment, 'rata'), buyoutValue: money(l.buyoutValue, 'wykup'),
    buyoutPct: num(l.buyoutPct, 'wykup', { max: 100 }), interestRate: num(l.interestRate, 'oprocentowanie', { max: 100 }),
    installments: l.installments.map((i, k) => ({
      ...i, n: num(i.n, 'numer raty', { min: 1, max: 120, def: k + 1 }), dueDate: reqDate(i.dueDate, 'termin raty'),
      amount: money(i.amount, 'kwota raty'), paidDate: optDate(i.paidDate, 'data wpłaty'),
    })),
    notes: str(l.notes, 2000), createdAt: timestamp(l.createdAt),
  };
}
/** Liczniki z pliku, podniesione co najmniej do najwyższego użytego numeru, żeby numery się nie powtórzyły. */
function importCounters(raw, records) {
  const counters = {};
  for (const [k, v] of Object.entries(isRecord(raw) ? raw : {})) if (/^(WYP|LEA)-\d{4}$/.test(k) && Number.isSafeInteger(v) && v >= 0) counters[k] = v;
  for (const { number } of records) {
    const m = /^(WYP|LEA)\/(\d{4})\/(\d{1,9})$/.exec(number);
    if (m) counters[`${m[1]}-${m[2]}`] = Math.max(counters[`${m[1]}-${m[2]}`] || 0, Number(m[3]));
  }
  return counters;
}
function importData(db, data) {
  need(data && ['customers', 'assets', 'rentals', 'leases'].every((k) => Array.isArray(data[k])), 'Plik nie wygląda na kopię danych aplikacji');
  const ok = (arr) => arr.every((x) => isRecord(x) && typeof x.id === 'string' && ID_RE.test(x.id)) && new Set(arr.map((x) => x.id)).size === arr.length;
  need(ok(data.customers) && ok(data.assets) && ok(data.rentals) && ok(data.leases), 'Uszkodzone rekordy w pliku');
  db.customers = data.customers.map(importCustomer);
  db.assets = data.assets.map(importAsset);
  db.rentals = data.rentals.map((r) => importRental(r, data.assets));
  db.leases = data.leases.map(importLease);
  if (isRecord(data.settings)) updateSettings(db, data.settings);
  db.counters = importCounters(data.counters, [...db.rentals, ...db.leases]);
  refreshStatuses(db);
}

// ---------- Dane przykładowe ----------
function seed(db, user) {
  need(!db.customers.length && !db.assets.length, 'Dane przykładowe można wczytać tylko do pustej bazy');
  const t = today();
  const c = [
    { name: 'Jan Kowalski', type: 'person', taxId: '85010112345', idDocument: 'ABC123456', phone: '600 100 200', email: 'jan.kowalski@example.com', address: 'ul. Lipowa 5, 30-001 Kraków' },
    { name: 'Budmax Sp. z o.o.', type: 'company', taxId: '6781234567', phone: '12 345 67 89', email: 'biuro@budmax.example', address: 'ul. Przemysłowa 12, 32-020 Wieliczka' },
    { name: 'Anna Nowak', type: 'person', taxId: '90020254321', idDocument: 'XYZ987654', phone: '501 222 333', email: 'anna.nowak@example.com', address: 'os. Słoneczne 3/14, 31-900 Kraków' },
  ].map((x) => { const r = { id: uid(), ...cleanCustomer(x), createdAt: nowIso() }; db.customers.push(r); return r; });
  const a = [
    { name: 'Koparka Volvo EC140', category: 'Maszyny budowlane', serial: 'VLV-140-2291', dailyRate: 850, value: 420000, inspectionDate: localDate(20) },
    { name: 'Zagęszczarka Wacker DPU', category: 'Maszyny budowlane', serial: 'WCK-5530', dailyRate: 120, value: 18000 },
    { name: 'Rusztowanie 100 m²', category: 'Rusztowania', serial: 'RSZ-01', dailyRate: 90, value: 15000 },
    { name: 'Toyota Proace (dostawczy)', category: 'Pojazdy', serial: 'KR 4521X', dailyRate: 280, value: 145000, inspectionDate: localDate(12) },
    { name: 'Agregat prądotwórczy 6 kW', category: 'Elektronarzędzia', serial: 'AGR-6K-77', dailyRate: 110, value: 9000 },
    { name: 'Młot wyburzeniowy Hilti', category: 'Elektronarzędzia', serial: 'HLT-TE1000', dailyRate: 75, value: 7500 },
    { name: 'Piła do betonu Husqvarna', category: 'Elektronarzędzia', serial: 'HSQ-K770', dailyRate: 95, value: 6500 },
  ].map((x) => createAsset(db, x));
  createRental(db, { customerId: c[0].id, items: [{ assetId: a[1].id }, { assetId: a[6].id }], startDate: localDate(-5), plannedReturn: localDate(2), deposit: 800 }, user);
  createRental(db, { customerId: c[2].id, items: [{ assetId: a[5].id }], startDate: localDate(-6), plannedReturn: localDate(-2), deposit: 300 }, user);
  const done = createRental(db, { customerId: c[1].id, items: [{ assetId: a[4].id }], startDate: localDate(-20), plannedReturn: localDate(-12), deposit: 400 }, user);
  returnRental(db, done.id, { returnDate: localDate(-11) });
  createRental(db, { customerId: c[1].id, items: [{ assetId: a[2].id }], startDate: localDate(3), plannedReturn: localDate(17), deposit: 500, reservation: true, discountPct: 10 }, user);
  const l = createLease(db, { customerId: c[1].id, assetId: a[0].id, startDate: addMonths(t, -3), months: 36, value: 420000, initialPayment: 42000, buyoutPct: 10, interestRate: 8.5 }, user);
  l.installments[0].paidDate = l.installments[0].dueDate;
  l.installments[1].paidDate = l.installments[1].dueDate;
}

module.exports = {
  DEFAULT_SETTINGS, find, refreshStatuses, rentalCalc, cleanCustomer, createAsset, updateAsset, deleteAsset, deleteCustomer,
  createRental, issueRental, cancelRental, extendRental, returnRental, setRentalPaid, updateRental, deleteRental,
  leaseParams, leaseSchedule, createLease, payInstallment, endLease, updateLease, deleteLease,
  updateSettings, dashboard, reports, exportData, importData, seed,
};
