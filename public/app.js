'use strict';
// ================= Narzędzia =================
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' }).format(Number(n) || 0);
const fmtDate = (d) => (d ? new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('pl-PL') : '-');
const fmtDateTime = (d) => (d ? new Date(d).toLocaleString('pl-PL') : '-');
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const MONTHS = ['Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec', 'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'];

class AuthError extends Error {}
async function api(path, method = 'GET', body) {
  const headers = { 'X-Requested-With': 'fetch' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !['login', 'session', 'setup'].includes(path)) { showAuth('Sesja wygasła - zaloguj się ponownie.'); throw new AuthError(data.error); }
  if (!res.ok) throw new Error(data.error || 'Błąd ' + res.status);
  return data;
}

let toastTimer;
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show' + (error ? ' error' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), 3200);
}

// ================= Stan =================
const emptyState = () => ({ customers: [], assets: [], rentals: [], leases: [], settings: { company: {} }, user: null });
let S = emptyState();
let users = []; // lista kont, tylko dla administratora
let renderSeq = 0;
const ui = { rentTab: 'out', rentQ: '', assetQ: '', assetStatus: '', custQ: '', leaseTab: 'active', leaseQ: '', retTab: 'pending', resQ: '', year: today().slice(0, 4), calStart: today(), calDays: 31, auditQ: '' };
const byId = (col, id) => S[col].find((x) => x.id === id);
const custName = (id) => byId('customers', id)?.name || '(usunięty klient)';
const assetName = (id) => byId('assets', id)?.name || '(usunięty sprzęt)';
const itemsText = (r) => r.items.map((i) => byId('assets', i.assetId)?.name || i.name).join(', ');
const rateSum = (r) => r.items.reduce((s, i) => s + i.dailyRate, 0);
const isAdmin = () => S.user?.role === 'admin';
const isOut = (r) => r.status === 'active' || r.status === 'overdue';

async function reload() {
  S = await api('state');
  const t = today();
  const out = S.rentals.filter(isOut);
  const lateInst = S.leases.filter((l) => l.status === 'active').reduce((s, l) => s + l.installments.filter((i) => !i.paidDate && i.dueDate < t).length, 0);
  $('#b-rent').textContent = out.length || '';
  $('#b-res').textContent = S.rentals.filter((r) => r.status === 'reserved').length || '';
  $('#b-ret').textContent = out.filter((r) => r.status === 'overdue').length || '';
  $('#b-lease').textContent = lateInst || '';
  $('#user-name').textContent = S.user.name;
  $('#user-role').textContent = S.user.role === 'admin' ? 'Administrator' : 'Pracownik';
  $('#company-name').textContent = S.settings.company.name || 'i Wypożyczalnia';
  document.body.classList.toggle('is-admin', isAdmin());
}

// ================= Słowniki =================
const ASSET_STATUS = { available: ['Dostępny', 'ok'], rented: ['Wypożyczony', 'info'], leased: ['W leasingu', 'info'], service: ['Serwis', 'warn'], sold: ['Sprzedany', 'gray'] };
const RENTAL_STATUS = { reserved: ['Rezerwacja', 'warn'], active: ['Wydane', 'info'], overdue: ['Po terminie', 'bad'], returned: ['Zwrócone', 'gray'], cancelled: ['Anulowane', 'gray'] };
const LEASE_STATUS = { active: ['Aktywna', 'info'], finished: ['Zakończona', 'gray'], terminated: ['Rozwiązana', 'bad'] };
const END_TYPE = { buyout: 'Wykup', return: 'Zwrot przedmiotu', terminate: 'Rozwiązanie umowy' };
const PAY_METHOD = { cash: 'gotówka', card: 'karta', transfer: 'przelew' };
const pill = (map, k) => `<span class="pill ${map[k]?.[1] || 'gray'}">${esc(map[k]?.[0] || k)}</span>`;

// ================= Logowanie =================
function showAuth(message = '') {
  // po wylogowaniu dane klientów nie mogą zostać na stronie
  S = emptyState(); users = []; renderSeq++;
  $('#view').innerHTML = ''; $('#actions').innerHTML = '';
  document.body.classList.remove('loading');
  document.body.classList.add('auth-mode');
  if (modal.open) modal.close();
  $('#auth').hidden = false;
  $('#auth-body').innerHTML = `<h2>Logowanie</h2><p class="muted">Zaloguj się, aby kontynuować.</p>
    <form class="form" id="login-form">
      ${field('Login', '<input name="login" autocomplete="username" required autofocus>')}
      ${field('Hasło', '<input name="password" type="password" autocomplete="current-password" required>')}
      <button class="primary">Zaloguj</button>
    </form><div class="error-box" id="auth-error">${esc(message)}</div>`;
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try { await api('login', 'POST', f); await startApp(); } catch (err) { $('#auth-error').textContent = err.message; }
  };
}
function showSetup(allowed) {
  document.body.classList.remove('loading');
  document.body.classList.add('auth-mode');
  $('#auth').hidden = false;
  $('#auth-body').innerHTML = allowed ? `<h2>Pierwsze uruchomienie</h2><p class="muted">Utwórz konto administratora. Kolejnych pracowników dodasz później w zakładce „Użytkownicy”.</p>
    <form class="form" id="setup-form">
      ${field('Imię i nazwisko', '<input name="name" required>')}
      ${field('Login', '<input name="login" autocomplete="username" required pattern="[a-zA-Z0-9._\\-]{3,50}" title="3–50 znaków: litery, cyfry, . _ -">')}
      ${field('Hasło (min. 8 znaków, litery i cyfry)', '<input name="password" type="password" autocomplete="new-password" required minlength="8">')}
      ${field('Powtórz hasło', '<input name="password2" type="password" autocomplete="new-password" required minlength="8">')}
      <button class="primary">Utwórz konto i zacznij</button>
    </form><div class="error-box" id="auth-error"></div>`
    : `<h2>Aplikacja nie jest skonfigurowana</h2><p>Pierwsze konto administratora można utworzyć tylko na komputerze, na którym działa serwer, albo przez zmienne <code>ADMIN_LOGIN</code> i <code>ADMIN_PASSWORD</code>.</p>`;
  if (!allowed) return;
  $('#setup-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (f.password !== f.password2) { $('#auth-error').textContent = 'Hasła nie są takie same'; return; }
    try { await api('setup', 'POST', f); await startApp(); } catch (err) { $('#auth-error').textContent = err.message; }
  };
}
async function startApp() {
  await reload();
  $('#auth').hidden = true;
  document.body.classList.remove('auth-mode', 'loading');
  await render();
}
$('#btn-logout').onclick = async () => { try { await api('logout', 'POST', {}); } catch { /* ignore */ } showAuth(); location.hash = ''; };
$('#btn-password').onclick = () => openModal({
  title: 'Zmiana hasła',
  body: `<div class="form">${field('Obecne hasło', '<input type="password" name="current" required autocomplete="current-password">', true)}
    ${field('Nowe hasło (min. 8 znaków, litery i cyfry)', '<input type="password" name="password" required minlength="8" autocomplete="new-password">')}
    ${field('Powtórz nowe hasło', '<input type="password" name="password2" required minlength="8" autocomplete="new-password">')}</div>
    <p class="muted">Po zmianie hasła wszystkie inne sesje zostaną wylogowane.</p>`,
  buttons: [{ label: 'Zmień hasło', cls: 'primary', onClick: async (f) => {
    if (f.password !== f.password2) return toast('Hasła nie są takie same', true);
    await api('password', 'POST', f); closeModal(); toast('Hasło zmienione');
  } }],
});

// ================= Modal =================
const modal = $('#modal');
let modalHandlers = [];
function openModal({ title, body, buttons = [], wide = false, onInput, onClick }) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = body;
  modal.style.width = wide ? 'min(980px, 96vw)' : '';
  modalHandlers = buttons;
  $('#modal-footer').innerHTML = buttons.map((b, i) => `<button type="button" class="${b.cls || ''}" data-btn="${i}">${esc(b.label)}</button>`).join('')
    + '<button type="button" data-close>Zamknij</button>';
  $('#modal-body').oninput = onInput || null;
  $('#modal-body').onchange = onInput || null;
  $('#modal-body').onclick = onClick || null;
  if (!modal.open) modal.showModal();
  if (onInput) onInput();
  const first = $('#modal-body input:not([type=hidden]):not([type=checkbox]), #modal-body select');
  if (first) first.focus();
}
function closeModal() { modal.close(); }
modal.addEventListener('click', async (e) => {
  if (e.target.closest('[data-close]')) return closeModal();
  const b = e.target.closest('[data-btn]');
  if (!b) return;
  const h = modalHandlers[+b.dataset.btn];
  if (h.validate !== false) {
    const invalid = $$('#modal-body input, #modal-body select, #modal-body textarea').find((el) => !el.checkValidity());
    if (invalid) { invalid.reportValidity(); return; }
  }
  b.disabled = true;
  try { await h.onClick(formData()); } catch (err) { if (!(err instanceof AuthError)) toast(err.message, true); } finally { b.disabled = false; }
});
$('#modal-form').addEventListener('submit', (e) => e.preventDefault());
function formData() {
  const o = {};
  $$('#modal-body [name]').forEach((el) => { o[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
  return o;
}
const field = (label, html, full = false) => `<div class="${full ? 'full' : ''}"><label>${esc(label)}</label>${html}</div>`;
const input = (name, value = '', attrs = '') => `<input name="${name}" value="${esc(value)}" ${attrs}>`;
const select = (name, options, value, attrs = '') => `<select name="${name}" ${attrs}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const textarea = (name, value = '', attrs = '') => `<textarea name="${name}" maxlength="2000" ${attrs}>${esc(value)}</textarea>`;

/** Wykonuje akcję, odświeża dane i widok. Zwraca true przy sukcesie. */
async function act(fn, okMsg) {
  try { await fn(); await reload(); await render(); if (okMsg) toast(okMsg); return true; }
  catch (e) { if (!(e instanceof AuthError)) toast(e.message, true); return false; }
}
function confirmAction(msg, fn, okMsg) {
  openModal({ title: 'Potwierdź', body: `<p>${esc(msg)}</p>`, buttons: [{ label: 'Tak, wykonaj', cls: 'primary', onClick: async () => { if (await act(fn, okMsg)) closeModal(); } }] });
}

// ================= Tabele i eksport =================
function table(cols, rows, emptyMsg = 'Brak danych', rowCls) {
  if (!rows.length) return `<div class="table-wrap"><div class="empty">${esc(emptyMsg)}</div></div>`;
  return `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th class="${c.cls || ''}">${esc(c.h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr class="${rowCls ? rowCls(r) : ''}">${cols.map((c) => `<td class="${c.cls || ''}">${c.f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const match = (q, ...vals) => !q || vals.join(' ').toLowerCase().includes(q.toLowerCase());
function exportCsv(name, cols, rows) {
  const strip = (h) => { const d = document.createElement('div'); d.innerHTML = h; return d.textContent.trim(); };
  const safe = (v) => (/^[=+\-@\t\r]/.test(v) ? "'" + v : v); // ochrona przed wstrzyknięciem formuł w Excelu
  const csv = [cols.filter((c) => c.h).map((c) => c.h), ...rows.map((r) => cols.filter((c) => c.h).map((c) => safe(strip(c.f(r)))))]
    .map((line) => line.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  download(name + '-' + today() + '.csv', '﻿' + csv, 'text/csv');
}
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ================= Kalkulacje (podgląd, serwer liczy ostatecznie) =================
function rentalCalc(r, end) {
  const days = Math.max(1, daysBetween(r.startDate, end));
  const lateDays = Math.max(0, daysBetween(r.plannedReturn, end));
  const rate = rateSum(r);
  const gross = days * rate;
  const discount = gross * (r.discountPct || 0) / 100;
  const base = gross - discount;
  const lateFee = lateDays * rate * ((S.settings.lateSurchargePct ?? 50) / 100);
  return { days, lateDays, rate, gross, discount, base, lateFee };
}
function busyRange(r) {
  let end = r.plannedReturn;
  if (isOut(r) && end <= today()) end = addDays(today(), 1);
  if (end <= r.startDate) end = addDays(r.startDate, 1);
  return [r.startDate, end];
}
const dueText = (date) => { const t = today(); return date < t ? `<span style="color:var(--bad)">spóźnienie ${daysBetween(date, t)} dni</span>` : date === t ? 'dziś' : `za ${daysBetween(t, date)} dni`; };

// ================= Przypomnienia (e-mail / telefon) =================
function contactLinks(customerId, subject, text) {
  const c = byId('customers', customerId);
  if (!c) return '';
  const company = S.settings.company.name || 'Wypożyczalnia';
  const body = `Dzień dobry,\n\n${text}\n\nPozdrawiamy,\n${company}${S.settings.company.phone ? '\ntel. ' + S.settings.company.phone : ''}`;
  return [
    c.email ? `<a class="link" href="mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}">e-mail</a>` : '',
    c.phone ? `<a class="link" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${esc(c.phone)}</a>` : '',
  ].filter(Boolean).join(' · ');
}
const rentalReminder = (r) => contactLinks(r.customerId, `Przypomnienie o zwrocie - ${r.number}`,
  `przypominamy, że termin zwrotu sprzętu (${itemsText(r)}) w ramach wypożyczenia ${r.number} ${r.plannedReturn < today() ? 'minął' : 'przypada'} ${fmtDate(r.plannedReturn)}. Prosimy o zwrot lub kontakt w celu przedłużenia.`);

// ================= Widoki =================
const views = {};
let route = 'pulpit';

// Widok pobierający dane sprawdza po odpowiedzi `stale()`: użytkownik mógł już przejść gdzie indziej.
views.pulpit = async (stale) => {
  const d = await api('dashboard');
  if (stale()) return;
  setHeader('Pulpit', [['+ Wypożyczenie', 'primary', () => newRental()], ['+ Rezerwacja', '', () => newRental({ reservation: true })], ['+ Umowa leasingu', '', () => newLease()]]);
  const c = d.counts;
  const t = today();
  let html = '';
  if (!c.assets && !c.customers) {
    html += `<div class="panel"><h3>Witaj! Baza jest pusta.</h3><p class="muted">Zacznij od dodania sprzętu i klientów${isAdmin() ? ' albo wczytaj dane przykładowe, żeby zobaczyć, jak działa aplikacja' : ''}.</p>
      ${isAdmin() ? '<button class="primary" id="seed">Wczytaj dane przykładowe</button> ' : ''}<button id="go-assets">Dodaj sprzęt</button></div>`;
  }
  html += `<div class="grid">
    <div class="stat"><div class="label">Wydane wypożyczenia</div><div class="value">${c.openRentals}</div><div class="sub">${c.rented} szt. sprzętu u klientów</div></div>
    <div class="stat ${c.overdue ? 'alert' : ''}"><div class="label">Po terminie zwrotu</div><div class="value">${c.overdue}</div><div class="sub">wymagają kontaktu</div></div>
    <div class="stat"><div class="label">Rezerwacje</div><div class="value">${c.reservations}</div><div class="sub">${d.toIssue.length} do wydania w 7 dni</div></div>
    <div class="stat ${c.overdueInstallments ? 'alert' : ''}"><div class="label">Leasing</div><div class="value">${c.activeLeases}</div><div class="sub">${c.overdueInstallments} zaległych rat</div></div>
    <div class="stat"><div class="label">Sprzęt dostępny</div><div class="value">${c.available} / ${c.assets}</div><div class="sub">${c.service} w serwisie</div></div>
    <div class="stat"><div class="label">Przychód w tym miesiącu</div><div class="value">${money(d.revenueMonth.rentals + d.revenueMonth.leases)}</div><div class="sub">wyp. ${money(d.revenueMonth.rentals)} · raty ${money(d.revenueMonth.leases)}</div></div>
  </div>`;
  if (c.unsettled) html += `<div class="note">${c.unsettled} zwróconych wypożyczeń czeka na rozliczenie dopłaty - <a class="link" href="#/zwroty" data-set="retTab:done">zobacz</a>.</div>`;
  html += `<div class="grid2">
  <div class="panel"><h3>Zwroty - po terminie i w ciągu 7 dni</h3>${table([
    { h: 'Termin', f: (r) => `${fmtDate(r.plannedReturn)}<div class="muted">${dueText(r.plannedReturn)}</div>` },
    { h: 'Wypożyczenie', f: (r) => `${esc(itemsText(r))}<div class="muted">${esc(custName(r.customerId))} · ${rentalReminder(r)}</div>` },
    { h: '', cls: 'actions', f: (r) => `<button class="small primary" data-return="${r.id}">Przyjmij zwrot</button>` },
  ], d.dueReturns, 'Brak zwrotów w najbliższym tygodniu')}</div>
  <div class="panel"><h3>Rezerwacje do wydania (7 dni)</h3>${table([
    { h: 'Od', f: (r) => `${fmtDate(r.startDate)}<div class="muted">${r.startDate < t ? '<span style="color:var(--bad)">opóźnione</span>' : r.startDate === t ? 'dziś' : `za ${daysBetween(t, r.startDate)} dni`}</div>` },
    { h: 'Rezerwacja', f: (r) => `${esc(itemsText(r))}<div class="muted">${esc(custName(r.customerId))}</div>` },
    { h: '', cls: 'actions', f: (r) => `<button class="small primary" data-issue="${r.id}" ${r.startDate > t ? 'disabled title="Wydanie możliwe od dnia rozpoczęcia"' : ''}>Wydaj</button>` },
  ], d.toIssue, 'Brak rezerwacji na najbliższy tydzień')}</div>
  <div class="panel"><h3>Raty leasingowe - zaległe i na 7 dni</h3>${table([
    { h: 'Termin', f: (i) => `${fmtDate(i.dueDate)}${i.dueDate < t ? '<div class="muted" style="color:var(--bad)">zaległa</div>' : ''}` },
    { h: 'Umowa', f: (i) => `${esc(i.number)} · rata ${i.n}<div class="muted">${esc(custName(i.customerId))} · ${contactLinks(i.customerId, `Rata leasingowa - ${i.number}`, `przypominamy o płatności raty nr ${i.n} w kwocie ${money(i.amount)} do umowy ${i.number}, z terminem ${fmtDate(i.dueDate)}.`)}</div>` },
    { h: 'Kwota', cls: 'num', f: (i) => money(i.amount) },
    { h: '', cls: 'actions', f: (i) => `<button class="small" data-pay="${i.leaseId}:${i.n}">Opłacona</button>` },
  ], d.unpaidInstallments, 'Brak rat do zapłaty')}</div>
  <div class="panel"><h3>Przeglądy techniczne (30 dni)</h3>${table([
    { h: 'Termin', f: (a) => `${fmtDate(a.inspectionDate)}<div class="muted">${dueText(a.inspectionDate)}</div>` },
    { h: 'Sprzęt', f: (a) => `${esc(a.name)}<div class="muted">${esc(a.serial)}</div>` },
    { h: 'Status', f: (a) => pill(ASSET_STATUS, a.status) },
    { h: '', cls: 'actions', f: (a) => `<button class="small" data-edit-asset="${a.id}">Edytuj</button>` },
  ], d.inspections, 'Brak zbliżających się przeglądów')}</div></div>`;
  $('#view').innerHTML = html;
  $('#seed')?.addEventListener('click', () => act(() => api('seed', 'POST', {}), 'Wczytano dane przykładowe'));
  $('#go-assets')?.addEventListener('click', () => { location.hash = '#/sprzet'; });
};

function rentalCols(withActions = true) {
  return [
    { h: 'Numer', f: (r) => `<strong>${esc(r.number)}</strong>` },
    { h: 'Klient', f: (r) => esc(custName(r.customerId)) },
    { h: 'Sprzęt', f: (r) => `${esc(itemsText(r))}${r.items.length > 1 ? `<div class="muted">${r.items.length} pozycje</div>` : ''}` },
    { h: 'Od', f: (r) => fmtDate(r.startDate) },
    { h: 'Do (plan)', f: (r) => fmtDate(r.plannedReturn) },
    { h: 'Zwrócono', f: (r) => fmtDate(r.returnDate) },
    { h: 'Stawka/dzień', cls: 'num', f: (r) => money(rateSum(r)) + (r.discountPct ? `<div class="muted">rabat ${r.discountPct}%</div>` : '') },
    { h: 'Kaucja', cls: 'num', f: (r) => money(r.deposit) },
    { h: 'Należność', cls: 'num', f: (r) => (r.status === 'returned' ? money(r.total) : isOut(r) ? `<span class="muted">~${money(rentalCalc(r, today()).base)}</span>` : `<span class="muted">~${money(rentalCalc(r, r.plannedReturn).base)}</span>`) },
    { h: 'Status', f: (r) => pill(RENTAL_STATUS, r.status) },
    ...(withActions ? [{ h: '', cls: 'actions', f: rentalActions }] : []),
  ];
}
function rentalActions(r) {
  let h = '';
  if (r.status === 'reserved') h += `<button class="small primary" data-issue="${r.id}" ${r.startDate > today() ? 'disabled title="Wydanie możliwe od dnia rozpoczęcia"' : ''}>Wydaj</button>`;
  if (isOut(r)) h += `<button class="small primary" data-return="${r.id}">Zwrot</button>`;
  if (['reserved', 'active', 'overdue'].includes(r.status)) h += `<button class="small" data-extend="${r.id}">Termin</button>`;
  return h + `<button class="small" data-rental="${r.id}">Szczegóły</button>`;
}

views.wypozyczenia = () => {
  const t = ui.rentTab;
  const rows = S.rentals
    .filter((r) => t === 'all' || (t === 'out' && isOut(r)) || (t === 'overdue' && r.status === 'overdue') || (t === 'returned' && r.status === 'returned') || (t === 'cancelled' && r.status === 'cancelled'))
    .filter((r) => match(ui.rentQ, r.number, custName(r.customerId), itemsText(r), r.notes))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const cols = rentalCols();
  setHeader('Wypożyczenia', [['+ Nowe wypożyczenie', 'primary', () => newRental()], ['Eksport CSV', '', () => exportCsv('wypozyczenia', cols, rows)]]);
  $('#view').innerHTML = `<div class="toolbar">
    ${tabs('rentTab', [['out', 'Wydane'], ['overdue', 'Po terminie'], ['returned', 'Zakończone'], ['cancelled', 'Anulowane'], ['all', 'Wszystkie']])}
    <input type="search" placeholder="Szukaj: numer, klient, sprzęt…" value="${esc(ui.rentQ)}" data-q="rentQ">
  </div>${table(cols, rows, 'Brak wypożyczeń')}`;
};

views.rezerwacje = () => {
  const rows = S.rentals.filter((r) => r.status === 'reserved').filter((r) => match(ui.resQ, r.number, custName(r.customerId), itemsText(r)))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  const cols = rentalCols();
  setHeader('Rezerwacje', [['+ Nowa rezerwacja', 'primary', () => newRental({ reservation: true })], ['Eksport CSV', '', () => exportCsv('rezerwacje', cols, rows)]]);
  $('#view').innerHTML = `<div class="toolbar"><input type="search" placeholder="Szukaj…" value="${esc(ui.resQ)}" data-q="resQ"></div>
    ${table(cols, rows, 'Brak rezerwacji')}`;
};

views.zwroty = () => {
  setHeader('Zwroty', []);
  let html = `<div class="toolbar">${tabs('retTab', [['pending', 'Oczekujące na zwrot'], ['done', 'Historia i rozliczenia']])}</div>`;
  if (ui.retTab === 'pending') {
    const rows = S.rentals.filter(isOut).sort((a, b) => a.plannedReturn.localeCompare(b.plannedReturn));
    html += table([
      { h: 'Termin zwrotu', f: (r) => `<strong>${fmtDate(r.plannedReturn)}</strong><div class="muted">${dueText(r.plannedReturn)}</div>` },
      { h: 'Numer', f: (r) => esc(r.number) },
      { h: 'Klient', f: (r) => `${esc(custName(r.customerId))}<div class="muted">${rentalReminder(r)}</div>` },
      { h: 'Sprzęt', f: (r) => esc(itemsText(r)) },
      { h: 'Kaucja', cls: 'num', f: (r) => money(r.deposit) },
      { h: 'Należność na dziś', cls: 'num', f: (r) => { const c = rentalCalc(r, today()); return money(c.base + c.lateFee); } },
      { h: '', cls: 'actions', f: (r) => `<button class="small primary" data-return="${r.id}">Przyjmij zwrot</button><button class="small" data-extend="${r.id}">Przedłuż</button>` },
    ], rows, 'Wszystko zwrócone 🎉');
  } else {
    const rows = S.rentals.filter((r) => r.status === 'returned').sort((a, b) => b.returnDate.localeCompare(a.returnDate) || b.number.localeCompare(a.number));
    html += table([
      { h: 'Zwrócono', f: (r) => fmtDate(r.returnDate) },
      { h: 'Numer', f: (r) => esc(r.number) },
      { h: 'Klient', f: (r) => esc(custName(r.customerId)) },
      { h: 'Sprzęt', f: (r) => esc(itemsText(r)) },
      { h: 'Stan', f: (r) => (r.condition === 'damaged' ? '<span class="pill warn">Uszkodzenia</span>' : '<span class="pill ok">OK</span>') },
      { h: 'Należność', cls: 'num', f: (r) => money(r.total) },
      { h: 'Kaucja', cls: 'num', f: (r) => money(r.deposit) },
      { h: 'Rozliczenie', cls: 'num', f: (r) => settlementText(r) },
      { h: 'Rozliczone', f: (r) => (r.paid ? `<span class="pill ok">${fmtDate(r.paidDate)} · ${PAY_METHOD[r.paidMethod] || ''}</span> <button class="small" data-unsettle="${r.id}">Cofnij</button>` : `<button class="small primary" data-settle="${r.id}">Rozlicz</button>`) },
      { h: '', cls: 'actions', f: (r) => `<button class="small" data-rental="${r.id}">Szczegóły</button>` },
    ], rows, 'Brak zwrotów');
  }
  $('#view').innerHTML = html;
};
const settlementText = (r) => { const s = r.total - r.deposit; return s > 0 ? `<span style="color:var(--bad)">dopłata ${money(s)}</span>` : s < 0 ? `<span style="color:var(--ok)">zwrot ${money(-s)}</span>` : '0 zł'; };

views.kalendarz = () => {
  setHeader('Kalendarz dostępności', [['+ Rezerwacja', 'primary', () => newRental({ reservation: true })]]);
  const start = ui.calStart; const n = ui.calDays; const t = today();
  const days = Array.from({ length: n }, (_, i) => addDays(start, i));
  const assets = S.assets.filter((a) => a.status !== 'sold').sort((a, b) => (a.category || '').localeCompare(b.category || '', 'pl') || a.name.localeCompare(b.name, 'pl'));
  const open = S.rentals.filter((r) => ['reserved', 'active', 'overdue'].includes(r.status));
  const rowsHtml = assets.map((a) => {
    const rs = open.filter((r) => r.items.some((i) => i.assetId === a.id)).map((r) => ({ r, range: busyRange(r) }));
    const lease = S.leases.find((l) => l.status === 'active' && l.assetId === a.id);
    const cells = days.map((d) => {
      const hit = rs.find(({ range }) => d >= range[0] && d < range[1]);
      const cls = ['c', d === t ? 'today' : ''];
      let title = '';
      if (hit) { cls.push('busy-' + (hit.r.status === 'reserved' ? 'reserved' : hit.r.status)); title = `${hit.r.number} · ${custName(hit.r.customerId)} (${fmtDate(hit.r.startDate)} - ${fmtDate(hit.r.plannedReturn)})`; }
      else if (lease) { cls.push('leased'); title = `Leasing ${lease.number}`; }
      else if (a.status === 'service' && d === t) { cls.push('service'); title = 'Serwis'; }
      return `<td class="${cls.join(' ')}" title="${esc(title)}" ${hit ? `data-rental="${hit.r.id}"` : ''}></td>`;
    }).join('');
    return `<tr><td class="name" title="${esc(a.name)}">${esc(a.name)}<div class="muted">${esc(a.category)}</div></td>${cells}</tr>`;
  }).join('');
  const head = days.map((d) => { const wd = new Date(d + 'T00:00:00').getDay(); return `<th class="day ${wd === 0 || wd === 6 ? 'we' : ''} ${d === t ? 'today' : ''}">${d.slice(8)}<div class="muted">${d.slice(5, 7)}</div></th>`; }).join('');
  $('#view').innerHTML = `<div class="toolbar">
      <button data-cal="-${n}">◀</button><button data-cal="today">Dziś</button><button data-cal="${n}">▶</button>
      <input type="date" value="${start}" data-q="calStart" style="width:auto">
      ${tabs('calDays', [[14, '2 tygodnie'], [31, 'Miesiąc'], [62, '2 miesiące']])}
    </div>
    <div class="legend"><span><i style="background:#93c5fd"></i>Wydane</span><span><i style="background:#fca5a5"></i>Po terminie</span><span><i style="background:#fde68a"></i>Rezerwacja</span><span><i style="background:#e2e8f0"></i>Leasing</span><span><i style="background:#fed7aa"></i>Serwis</span><span>Kliknij pole, aby zobaczyć szczegóły</span></div>
    ${assets.length ? `<div class="table-wrap"><table class="cal"><thead><tr><th>Sprzęt</th>${head}</tr></thead><tbody>${rowsHtml}</tbody></table></div>` : '<div class="table-wrap"><div class="empty">Brak sprzętu</div></div>'}`;
};

views.leasing = () => {
  const t = today();
  const rows = S.leases
    .filter((l) => ui.leaseTab === 'all' || (ui.leaseTab === 'active' ? l.status === 'active' : l.status !== 'active'))
    .filter((l) => match(ui.leaseQ, l.number, custName(l.customerId), assetName(l.assetId)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const cols = [
    { h: 'Numer', f: (l) => `<strong>${esc(l.number)}</strong>` },
    { h: 'Leasingobiorca', f: (l) => esc(custName(l.customerId)) },
    { h: 'Przedmiot', f: (l) => esc(byId('assets', l.assetId)?.name || l.assetName) },
    { h: 'Start', f: (l) => fmtDate(l.startDate) },
    { h: 'Wartość', cls: 'num', f: (l) => money(l.value) },
    { h: 'Rata', cls: 'num', f: (l) => money(l.installment) },
    { h: 'Spłacono', f: (l) => { const p = l.installments.filter((i) => i.paidDate).length; return `${p} / ${l.months}<div class="progress"><span style="width:${(p / l.months) * 100}%"></span></div>`; } },
    { h: 'Zaległe', f: (l) => { const n = l.status === 'active' ? l.installments.filter((i) => !i.paidDate && i.dueDate < t).length : 0; return n ? `<span class="pill bad">${n}</span>` : '-'; } },
    { h: 'Status', f: (l) => pill(LEASE_STATUS, l.status) },
    { h: '', cls: 'actions', f: (l) => `<button class="small primary" data-lease="${l.id}">Harmonogram</button>` },
  ];
  setHeader('Leasing', [['+ Nowa umowa', 'primary', () => newLease()], ['Kalkulator', '', () => newLease({ calcOnly: true })], ['Eksport CSV', '', () => exportCsv('leasing', cols, rows)]]);
  $('#view').innerHTML = `<div class="toolbar">${tabs('leaseTab', [['active', 'Aktywne'], ['ended', 'Zakończone'], ['all', 'Wszystkie']])}
    <input type="search" placeholder="Szukaj: numer, klient, przedmiot…" value="${esc(ui.leaseQ)}" data-q="leaseQ"></div>${table(cols, rows, 'Brak umów leasingowych')}`;
};

views.sprzet = () => {
  const t = today();
  const rows = S.assets.filter((a) => (!ui.assetStatus || a.status === ui.assetStatus) && match(ui.assetQ, a.name, a.category, a.serial))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const cols = [
    { h: 'Nazwa', f: (a) => `<strong>${esc(a.name)}</strong><div class="muted">${esc(a.category)}</div>` },
    { h: 'Nr seryjny / rej.', f: (a) => esc(a.serial) },
    { h: 'Stawka/dzień', cls: 'num', f: (a) => money(a.dailyRate) },
    { h: 'Wartość', cls: 'num', f: (a) => money(a.value) },
    { h: 'Przegląd', f: (a) => (a.inspectionDate ? `${fmtDate(a.inspectionDate)}${a.inspectionDate < t ? ' <span class="pill bad">po terminie</span>' : ''}` : '-') },
    { h: 'Status', f: (a) => pill(ASSET_STATUS, a.status) },
    { h: 'Gdzie jest / najbliższa rezerwacja', f: (a) => {
      const r = S.rentals.find((x) => isOut(x) && x.items.some((i) => i.assetId === a.id));
      const l = S.leases.find((x) => x.assetId === a.id && x.status === 'active');
      const res = S.rentals.filter((x) => x.status === 'reserved' && x.items.some((i) => i.assetId === a.id)).sort((x, y) => x.startDate.localeCompare(y.startDate))[0];
      return esc(r ? `${custName(r.customerId)} (do ${fmtDate(r.plannedReturn)})` : l ? `${custName(l.customerId)} (${l.number})` : '-')
        + (res ? `<div class="muted">rez. od ${fmtDate(res.startDate)}</div>` : '');
    } },
    { h: '', cls: 'actions', f: (a) => `${a.status === 'available' ? `<button class="small primary" data-rent-asset="${a.id}">Wypożycz</button>` : ''}<button class="small" data-asset="${a.id}">Historia</button><button class="small" data-edit-asset="${a.id}">Edytuj</button><button class="small danger admin-only" data-del-asset="${a.id}">Usuń</button>` },
  ];
  setHeader('Sprzęt', [['+ Dodaj sprzęt', 'primary', () => editAsset()], ['Eksport CSV', '', () => exportCsv('sprzet', cols, rows)]]);
  $('#view').innerHTML = `<div class="toolbar"><input type="search" placeholder="Szukaj: nazwa, kategoria, nr…" value="${esc(ui.assetQ)}" data-q="assetQ">
    <select data-q="assetStatus">${[['', 'Wszystkie statusy'], ...Object.entries(ASSET_STATUS).map(([k, v]) => [k, v[0]])].map(([k, l]) => `<option value="${k}" ${ui.assetStatus === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    ${table(cols, rows, 'Brak sprzętu - dodaj pierwszą pozycję')}`;
};

views.klienci = () => {
  const rows = S.customers.filter((c) => match(ui.custQ, c.name, c.taxId, c.phone, c.email, c.address, c.idDocument)).sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const cols = [
    { h: 'Nazwa', f: (c) => `<strong>${esc(c.name)}</strong> ${c.blocked ? '<span class="pill bad">zablokowany</span>' : ''}<div class="muted">${c.type === 'company' ? 'Firma' : 'Osoba prywatna'}</div>` },
    { h: 'NIP / PESEL', f: (c) => esc(c.taxId) },
    { h: 'Telefon', f: (c) => (c.phone ? `<a class="link" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${esc(c.phone)}</a>` : '') },
    { h: 'E-mail', f: (c) => (c.email ? `<a class="link" href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '') },
    { h: 'Wypożyczenia', cls: 'num', f: (c) => { const all = S.rentals.filter((r) => r.customerId === c.id); const open = all.filter(isOut).length; return `${all.length}${open ? ` <span class="pill info">${open} wydane</span>` : ''}`; } },
    { h: 'Leasingi', cls: 'num', f: (c) => S.leases.filter((l) => l.customerId === c.id).length },
    { h: '', cls: 'actions', f: (c) => `<button class="small" data-cust="${c.id}">Historia</button><button class="small" data-edit-cust="${c.id}">Edytuj</button><button class="small danger admin-only" data-del-cust="${c.id}">Usuń</button>` },
  ];
  setHeader('Klienci', [['+ Dodaj klienta', 'primary', () => editCustomer()], ['Eksport CSV', '', () => exportCsv('klienci', cols, rows)]]);
  $('#view').innerHTML = `<div class="toolbar"><input type="search" placeholder="Szukaj: nazwa, NIP, telefon, dokument…" value="${esc(ui.custQ)}" data-q="custQ"></div>${table(cols, rows, 'Brak klientów')}`;
};

views.raporty = async (stale) => {
  const d = await api('reports?year=' + encodeURIComponent(ui.year));
  if (stale()) return;
  const monthCols = [
    { h: 'Miesiąc', f: (m) => m.label || MONTHS[Number(m.month.slice(5)) - 1] },
    { h: 'Zwroty (szt.)', cls: 'num', f: (m) => m.rentalCount },
    { h: 'Wypożyczenia', cls: 'num', f: (m) => money(m.rentals) },
    { h: 'w tym spóźnienia', cls: 'num', f: (m) => money(m.late) },
    { h: 'w tym uszkodzenia', cls: 'num', f: (m) => money(m.damage) },
    { h: 'Raty leasingowe', cls: 'num', f: (m) => money(m.leases) },
    { h: 'Razem', cls: 'num', f: (m) => `<strong>${money(m.total)}</strong>` },
  ];
  const sum = (k) => d.months.reduce((s, m) => s + m[k], 0);
  const totalRow = { label: 'Razem rok', rentalCount: sum('rentalCount'), rentals: sum('rentals'), late: sum('late'), damage: sum('damage'), leases: sum('leases'), total: sum('total'), month: '' };
  const assetCols = [
    { h: 'Sprzęt', f: (a) => `${esc(a.name)}<div class="muted">${esc(a.category)}</div>` },
    { h: 'Status', f: (a) => pill(ASSET_STATUS, a.status) },
    { h: 'Dni wydania', cls: 'num', f: (a) => a.days },
    { h: 'Wykorzystanie', cls: 'num', f: (a) => `${a.utilization.toLocaleString('pl-PL')}%` },
    { h: 'Przychód z wynajmu', cls: 'num', f: (a) => money(a.revenue) },
  ];
  const custCols = [{ h: 'Klient', f: (c) => esc(c.name) }, { h: 'Przychód', cls: 'num', f: (c) => money(c.total) }];
  const years = []; for (let y = Number(today().slice(0, 4)); y >= Number(today().slice(0, 4)) - 5; y--) years.push(String(y));
  setHeader('Raporty', [['Eksport miesięcy (CSV)', '', () => exportCsv(`raport-${d.year}`, monthCols, [...d.months, totalRow])], ['Eksport sprzętu (CSV)', '', () => exportCsv(`wykorzystanie-${d.year}`, assetCols, d.assets)], ['Drukuj', '', () => window.print()]]);
  $('#view').innerHTML = `<div class="toolbar"><label style="margin:0">Rok</label><select data-q="year">${years.map((y) => `<option ${y === ui.year ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
    <div class="grid"><div class="stat"><div class="label">Przychód ${d.year}</div><div class="value">${money(d.total)}</div></div>
      <div class="stat"><div class="label">Wypożyczenia</div><div class="value">${money(totalRow.rentals)}</div><div class="sub">${totalRow.rentalCount} zakończonych</div></div>
      <div class="stat"><div class="label">Raty leasingowe</div><div class="value">${money(totalRow.leases)}</div></div></div>
    <div class="panel"><h3>Przychody miesięcznie (wg daty zwrotu / zapłaty raty)</h3>${table(monthCols, [...d.months, totalRow], '', (m) => (m.label ? 'total-row' : ''))}</div>
    <div class="grid2"><div class="panel"><h3>Wykorzystanie sprzętu</h3>${table(assetCols, d.assets, 'Brak sprzętu')}</div>
    <div class="panel"><h3>Najlepsi klienci</h3>${table(custCols, d.customers, 'Brak danych za ten rok')}</div></div>`;
};

views.uzytkownicy = async (stale) => {
  if (!isAdmin()) return views.pulpit(stale);
  const list = await api('users');
  if (stale()) return;
  users = list;
  setHeader('Użytkownicy', [['+ Dodaj użytkownika', 'primary', () => editUser()]]);
  $('#view').innerHTML = table([
    { h: 'Imię i nazwisko', f: (u) => `<strong>${esc(u.name)}</strong>${u.id === S.user.id ? ' <span class="muted">(Ty)</span>' : ''}` },
    { h: 'Login', f: (u) => esc(u.login) },
    { h: 'Rola', f: (u) => (u.role === 'admin' ? '<span class="pill info">Administrator</span>' : '<span class="pill gray">Pracownik</span>') },
    { h: 'Status', f: (u) => (u.active ? '<span class="pill ok">aktywny</span>' : '<span class="pill bad">zablokowany</span>') },
    { h: 'Ostatnie logowanie', f: (u) => fmtDateTime(u.lastLogin) },
    { h: '', cls: 'actions', f: (u) => `<button class="small" data-edit-user="${u.id}">Edytuj</button>` },
  ], users) + `<p class="muted">Pracownik może obsługiwać wypożyczenia, zwroty, leasing, sprzęt i klientów. Administrator dodatkowo usuwa rekordy, zarządza użytkownikami, ustawieniami i kopiami zapasowymi.</p>`;
};

views.dziennik = async (stale) => {
  if (!isAdmin()) return views.pulpit(stale);
  const rows = await api('audit?limit=300&q=' + encodeURIComponent(ui.auditQ));
  if (stale()) return;
  setHeader('Dziennik zmian', []);
  $('#view').innerHTML = `<div class="toolbar"><input type="search" placeholder="Szukaj: użytkownik, akcja, numer…" value="${esc(ui.auditQ)}" data-q="auditQ" data-lazy="1"></div>
    ${table([
      { h: 'Kiedy', f: (a) => fmtDateTime(a.ts) },
      { h: 'Kto', f: (a) => esc(a.user_name || '-') },
      { h: 'Akcja', f: (a) => (a.action === 'Nieudane logowanie' ? `<span class="pill bad">${esc(a.action)}</span>` : esc(a.action)) },
      { h: 'Szczegóły', f: (a) => esc(a.details || '') },
      { h: 'IP', f: (a) => `<span class="muted">${esc(a.ip || '')}</span>` },
    ], rows, 'Brak wpisów')}<p class="muted">Pokazano do 300 najnowszych wpisów.</p>`;
};

views.ustawienia = (stale) => {
  if (!isAdmin()) return views.pulpit(stale);
  setHeader('Ustawienia', []);
  const co = S.settings.company;
  $('#view').innerHTML = `<div class="panel"><h3>Dane firmy (na wydrukach i w przypomnieniach)</h3><div class="form" id="company-form" style="max-width:760px">
      ${field('Nazwa firmy', `<input data-co="name" value="${esc(co.name)}">`, true)}
      ${field('Adres', `<input data-co="address" value="${esc(co.address)}">`, true)}
      ${field('NIP', `<input data-co="taxId" value="${esc(co.taxId)}">`)}
      ${field('Telefon', `<input data-co="phone" value="${esc(co.phone)}">`)}
      ${field('E-mail', `<input data-co="email" value="${esc(co.email)}">`)}
      ${field('Nr konta bankowego', `<input data-co="bank" value="${esc(co.bank)}">`)}
      ${field('Dopłata za każdy dzień spóźnienia (% stawki dziennej)', `<input type="number" min="0" max="500" id="late" value="${S.settings.lateSurchargePct ?? 50}">`)}
      <div class="full"><button class="primary" id="save-set">Zapisz ustawienia</button></div></div>
      <p class="muted">Za dni po terminie klient płaci normalną stawkę + dopłatę. Przykład: 50% → dzień spóźnienia kosztuje 150% stawki.</p></div>
    <div class="panel"><h3>Kopie zapasowe</h3>
      <p class="muted">Baza danych to plik <code>data/leasing.sqlite</code>. Serwer automatycznie robi codzienną kopię do <code>data/backup/</code> (ostatnie 30 dni). Dla pełnego bezpieczeństwa kopiuj też ten folder na inny dysk lub do chmury.</p>
      <button id="backup-now">Zrób kopię teraz (na serwerze)</button>
      <button id="export">Pobierz dane (JSON)</button>
      <button id="import">Przywróć z pliku JSON…</button>
      <input type="file" id="import-file" accept=".json,application/json" hidden></div>`;
  $('#save-set').onclick = () => {
    const company = {}; $$('[data-co]').forEach((el) => { company[el.dataset.co] = el.value; });
    act(() => api('settings', 'PUT', { lateSurchargePct: $('#late').value, company }), 'Zapisano ustawienia');
  };
  $('#backup-now').onclick = () => act(async () => { const r = await api('backup', 'POST', {}); toast('Kopia: ' + (r.file || 'utworzona')); });
  $('#export').onclick = async () => { try { const data = await api('export'); download(`leasing-dane-${today()}.json`, JSON.stringify(data, null, 2), 'application/json'); } catch (e) { toast(e.message, true); } };
  $('#import').onclick = () => $('#import-file').click();
  $('#import-file').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let data; try { data = JSON.parse(await f.text()); } catch { return toast('Nieprawidłowy plik', true); }
    confirmAction('Przywrócenie ZASTĄPI wszystkich klientów, sprzęt, wypożyczenia i umowy danymi z pliku. Konta użytkowników zostaną bez zmian, a obecna baza trafi do kopii w data/backup. Kontynuować?', () => api('import', 'POST', data), 'Przywrócono dane');
  };
};

// ================= Formularze: wypożyczenia =================
const customerOptions = () => [['', '- wybierz klienta -'], ...S.customers.filter((c) => !c.blocked).sort((a, b) => a.name.localeCompare(b.name, 'pl')).map((c) => [c.id, c.name + (c.taxId ? ` (${c.taxId})` : '')])];
function assetOptions(reservation, selected, exclude = []) {
  const ok = S.assets.filter((a) => ((reservation ? !['leased', 'sold'].includes(a.status) : a.status === 'available') && !exclude.includes(a.id)) || a.id === selected)
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const nextRes = (id) => S.rentals.filter((r) => r.status === 'reserved' && r.items.some((i) => i.assetId === id)).map((r) => r.startDate).sort()[0];
  return [['', '- wybierz sprzęt -'], ...ok.map((a) => { const nr = nextRes(a.id); return [a.id, `${a.name}${a.serial ? ' · ' + a.serial : ''} - ${money(a.dailyRate)}/dzień${a.status !== 'available' ? ' (teraz: ' + ASSET_STATUS[a.status][0].toLowerCase() + ')' : ''}${nr ? ' - zarezerwowany od ' + fmtDate(nr) : ''}`]; })];
}

function newRental({ reservation = false, assetId = '' } = {}) {
  if (!S.customers.some((c) => !c.blocked)) return toast('Najpierw dodaj klienta', true);
  const t = today();
  let items = [{ assetId, dailyRate: '' }];
  const renderItems = () => {
    const res = $('#modal-body [name=reservation]')?.checked ?? reservation;
    $('#items').innerHTML = `<table class="items-table">${items.map((it, i) => `<tr>
      <td>${select('item_asset_' + i, assetOptions(res, it.assetId, items.filter((_, j) => j !== i).map((x) => x.assetId)), it.assetId, 'required')}</td>
      <td><input name="item_rate_${i}" type="number" min="0" step="0.01" placeholder="stawka" value="${esc(it.dailyRate)}" title="Stawka dzienna (puste = cennik)"></td>
      <td>${items.length > 1 ? `<button type="button" class="small danger" data-remove-item="${i}">✕</button>` : ''}</td></tr>`).join('')}</table>
      <button type="button" class="small" data-add-item>+ Dodaj kolejny sprzęt</button>`;
  };
  const readItems = () => { const f = formData(); items = items.map((_, i) => ({ assetId: f['item_asset_' + i] || '', dailyRate: f['item_rate_' + i] ?? '' })); };
  openModal({
    title: reservation ? 'Nowa rezerwacja' : 'Nowe wypożyczenie',
    wide: true,
    body: `<div class="form">
      ${field('Klient *', select('customerId', customerOptions(), '', 'required'))}
      <div><label>&nbsp;</label><label class="check"><input type="checkbox" name="reservation" ${reservation ? 'checked' : ''}> Rezerwacja (wydanie w przyszłości)</label></div>
      ${field('Sprzęt *', '<div id="items"></div>', true)}
      ${field('Data wydania *', input('startDate', reservation ? addDays(t, 1) : t, 'type="date" required'))}
      ${field('Planowany zwrot *', input('plannedReturn', addDays(t, reservation ? 8 : 7), 'type="date" required'))}
      ${field('Kaucja (zł)', input('deposit', '0', 'type="number" min="0" step="0.01"'))}
      ${field('Rabat (%)', input('discountPct', '0', 'type="number" min="0" max="100" step="0.1"'))}
      ${field('Uwagi', textarea('notes'), true)}
      <div class="full summary" id="calc"></div></div>`,
    onClick: (e) => {
      const add = e.target.closest('[data-add-item]'); const rm = e.target.closest('[data-remove-item]');
      if (!add && !rm) return;
      readItems();
      if (add) items.push({ assetId: '', dailyRate: '' }); else items.splice(+rm.dataset.removeItem, 1);
      renderItems(); recalc();
    },
    onInput: (e) => {
      if (e?.target?.name === 'reservation') { readItems(); renderItems(); }
      if (e?.type === 'change' && e.target.name?.startsWith('item_asset_')) { readItems(); renderItems(); }
      recalc();
    },
    buttons: [{ label: reservation ? 'Zarezerwuj' : 'Zapisz', cls: 'primary', onClick: async (f) => {
      readItems();
      const body = { customerId: f.customerId, reservation: f.reservation, startDate: f.startDate, plannedReturn: f.plannedReturn, deposit: f.deposit, discountPct: f.discountPct, notes: f.notes, items };
      if (await act(() => api('rentals', 'POST', body), f.reservation ? 'Utworzono rezerwację' : 'Sprzęt wydany')) closeModal();
    } }],
  });
  function recalc() {
    const f = formData();
    const res = f.reservation;
    $$('#modal-footer [data-btn="0"]').forEach((b) => { b.textContent = res ? 'Zarezerwuj' : 'Wydaj sprzęt'; });
    $('#modal-title').textContent = res ? 'Nowa rezerwacja' : 'Nowe wypożyczenie';
    if (!f.startDate || !f.plannedReturn) return;
    const rows = items.map((_, i) => { const a = byId('assets', f['item_asset_' + i]); const rate = f['item_rate_' + i] !== '' && f['item_rate_' + i] !== undefined ? Number(f['item_rate_' + i]) : a?.dailyRate || 0; return { a, rate }; });
    const rate = rows.reduce((s, r) => s + r.rate, 0);
    const days = Math.max(1, daysBetween(f.startDate, f.plannedReturn));
    const disc = days * rate * (Number(f.discountPct) || 0) / 100;
    const warn = !res && f.startDate > t ? '<div style="color:var(--bad)">Data wydania jest w przyszłości - zaznacz „Rezerwacja”.</div>' : '';
    $('#calc').innerHTML = `${warn}<div><span>Okres</span><span>${days} dni × ${money(rate)}/dzień</span></div>${disc ? `<div><span>Rabat ${f.discountPct}%</span><span>− ${money(disc)}</span></div>` : ''}<div class="total"><span>Szacowana należność</span><span>${money(days * rate - disc)}</span></div>`;
  }
  renderItems(); recalc();
}

function issueRental(id) {
  const r = byId('rentals', id);
  openModal({
    title: `Wydanie sprzętu - ${r.number}`,
    body: `<dl class="kv"><dt>Klient</dt><dd>${esc(custName(r.customerId))}</dd><dt>Sprzęt</dt><dd>${esc(itemsText(r))}</dd><dt>Termin zwrotu</dt><dd>${fmtDate(r.plannedReturn)}</dd></dl>
      <div class="form">${field('Data wydania', input('startDate', today(), `type="date" required max="${today()}"`))}${field('Pobrana kaucja (zł)', input('deposit', r.deposit, 'type="number" min="0" step="0.01"'))}</div>`,
    buttons: [{ label: 'Wydaj sprzęt', cls: 'primary', onClick: async (f) => { if (await act(() => api(`rentals/${id}/issue`, 'POST', f), 'Sprzęt wydany')) closeModal(); } }],
  });
}

function returnRental(id) {
  const r = byId('rentals', id);
  openModal({
    title: `Przyjęcie zwrotu - ${r.number}`,
    body: `<dl class="kv"><dt>Klient</dt><dd>${esc(custName(r.customerId))}</dd>
      <dt>Wydano / plan</dt><dd>${fmtDate(r.startDate)} → ${fmtDate(r.plannedReturn)}</dd></dl>
      <div class="form">
      ${field('Data zwrotu *', input('returnDate', today(), `type="date" required min="${r.startDate}" max="${today()}"`))}
      <div><label>&nbsp;</label><label class="check"><input type="checkbox" name="waiveLateFee"> Anuluj dopłatę za spóźnienie</label></div>
      ${field('Stan sprzętu - zaznacz uszkodzone (trafią do serwisu)', r.items.map((i) => `<label class="check"><input type="checkbox" name="dmg:${i.assetId}"> ${esc(byId('assets', i.assetId)?.name || i.name)}</label>`).join(''), true)}
      ${field('Opłata za uszkodzenia / braki (zł)', input('damageFee', '0', 'type="number" min="0" step="0.01"'))}
      ${field('Uwagi do zwrotu', textarea('returnNotes', '', 'placeholder="np. brak akcesoriów, zarysowania…"'), true)}
      <div class="full summary" id="calc"></div></div>`,
    onInput: () => {
      const f = formData(); if (!f.returnDate) return;
      const c = rentalCalc(r, f.returnDate);
      const late = f.waiveLateFee ? 0 : c.lateFee;
      const total = c.base + late + Number(f.damageFee || 0);
      const s = total - r.deposit;
      $('#calc').innerHTML = `<div><span>Wynajem: ${c.days} dni × ${money(c.rate)}</span><span>${money(c.gross)}</span></div>
        ${c.discount ? `<div><span>Rabat ${r.discountPct}%</span><span>− ${money(c.discount)}</span></div>` : ''}
        <div><span>Dopłata za spóźnienie (${c.lateDays} dni)${f.waiveLateFee ? ' - anulowana' : ''}</span><span>${money(late)}</span></div>
        <div><span>Uszkodzenia</span><span>${money(f.damageFee)}</span></div>
        <div class="total"><span>Razem należność</span><span>${money(total)}</span></div>
        <div><span>Pobrana kaucja</span><span>− ${money(r.deposit)}</span></div>
        <div class="total"><span>${s > 0 ? 'Klient dopłaca' : 'Do zwrotu klientowi'}</span><span style="color:${s > 0 ? 'var(--bad)' : 'var(--ok)'}">${money(Math.abs(s))}</span></div>`;
    },
    buttons: [{ label: 'Zatwierdź zwrot', cls: 'primary', onClick: async (f) => {
      const damaged = Object.keys(f).filter((k) => k.startsWith('dmg:') && f[k]).map((k) => k.slice(4));
      const body = { returnDate: f.returnDate, waiveLateFee: f.waiveLateFee, damageFee: f.damageFee, returnNotes: f.returnNotes, damaged };
      if (await act(() => api(`rentals/${id}/return`, 'POST', body), 'Zwrot przyjęty')) { closeModal(); settleRental(id, true); }
    } }],
  });
}

function settleRental(id, afterReturn = false) {
  const r = byId('rentals', id);
  if (!r) return;
  const s = r.total - r.deposit;
  openModal({
    title: `Rozliczenie - ${r.number}`,
    body: `${afterReturn ? '<p><span class="pill ok">Zwrot przyjęty.</span> Czy rozliczenie z klientem zostało już wykonane?</p>' : ''}
      <div class="summary"><div><span>Należność</span><span>${money(r.total)}</span></div><div><span>Kaucja</span><span>− ${money(r.deposit)}</span></div>
      <div class="total"><span>${s > 0 ? 'Klient dopłaca' : 'Zwrot dla klienta'}</span><span>${money(Math.abs(s))}</span></div></div>
      <div class="form" style="margin-top:12px">${field('Data rozliczenia', input('paidDate', today(), 'type="date" required'))}${field('Forma', select('method', [['cash', 'Gotówka'], ['card', 'Karta'], ['transfer', 'Przelew']], 'cash'))}</div>`,
    buttons: [
      { label: 'Drukuj protokół zwrotu', onClick: () => printRental(byId('rentals', id)) },
      { label: 'Rozliczone', cls: 'primary', onClick: async (f) => { if (await act(() => api(`rentals/${id}/paid`, 'POST', { paid: true, paidDate: f.paidDate, method: f.method }), 'Rozliczono')) closeModal(); } },
    ],
  });
}

function extendRental(id) {
  const r = byId('rentals', id);
  const base = r.plannedReturn > today() ? r.plannedReturn : today();
  openModal({
    title: `Zmiana terminu zwrotu - ${r.number}`,
    body: `<p>Obecny termin zwrotu: <strong>${fmtDate(r.plannedReturn)}</strong></p><div class="form">${field('Nowy termin zwrotu *', input('plannedReturn', addDays(base, 7), `type="date" required min="${r.startDate}"`))}</div>
      <p class="muted">System sprawdzi, czy sprzęt nie jest zarezerwowany przez kogoś innego w nowym terminie.</p>`,
    buttons: [{ label: 'Zapisz termin', cls: 'primary', onClick: async (f) => { if (await act(() => api(`rentals/${id}/extend`, 'POST', f), 'Zmieniono termin')) closeModal(); } }],
  });
}

function rentalDetails(id) {
  const r = byId('rentals', id);
  const c = byId('customers', r.customerId);
  const live = isOut(r) ? rentalCalc(r, today()) : null;
  const buttons = [];
  if (isAdmin()) buttons.push({ label: 'Usuń', cls: 'danger', validate: false, onClick: () => confirmAction(`Usunąć ${r.number}? Tej operacji nie można cofnąć.`, () => api(`rentals/${id}`, 'DELETE'), 'Usunięto') });
  if (r.status === 'reserved') buttons.push({ label: 'Anuluj rezerwację', cls: 'danger', validate: false, onClick: () => confirmAction(`Anulować rezerwację ${r.number}?`, () => api(`rentals/${id}/cancel`, 'POST', {}), 'Anulowano rezerwację') });
  if (r.status === 'returned' && !r.paid) buttons.push({ label: 'Rozlicz', onClick: () => settleRental(id) });
  if (r.status !== 'cancelled') buttons.push({ label: 'Drukuj protokół', onClick: () => printRental(r) });
  buttons.push({ label: 'Zapisz uwagi', cls: 'primary', onClick: async (f) => { if (await act(() => api(`rentals/${id}`, 'PUT', { notes: f.notes }), 'Zapisano')) closeModal(); } });
  openModal({
    title: `${r.status === 'reserved' ? 'Rezerwacja' : 'Wypożyczenie'} ${r.number}`, wide: true,
    body: `<dl class="kv">
      <dt>Status</dt><dd>${pill(RENTAL_STATUS, r.status)}</dd>
      <dt>Klient</dt><dd>${esc(c?.name)}<div class="muted">${[c?.phone, c?.email].filter(Boolean).map(esc).join(' · ')}</div></dd>
      <dt>Okres</dt><dd>${fmtDate(r.startDate)} → ${fmtDate(r.plannedReturn)} (plan)</dd>
      <dt>Kaucja</dt><dd>${money(r.deposit)}</dd>
      ${r.discountPct ? `<dt>Rabat</dt><dd>${r.discountPct}%</dd>` : ''}
      <dt>Utworzył(a)</dt><dd>${esc(r.createdBy || '-')} · ${fmtDateTime(r.createdAt)}</dd>
      ${r.status === 'returned' ? `<dt>Zwrócono</dt><dd>${fmtDate(r.returnDate)} (${r.days ?? ''} dni)</dd>
        <dt>Wynajem</dt><dd>${money(r.baseAmount)}</dd><dt>Spóźnienie</dt><dd>${money(r.lateFee)}</dd><dt>Uszkodzenia</dt><dd>${money(r.damageFee)}</dd>
        <dt>Razem</dt><dd><strong>${money(r.total)}</strong></dd><dt>Rozliczenie</dt><dd>${settlementText(r)} ${r.paid ? `<span class="pill ok">rozliczone ${fmtDate(r.paidDate)}, ${PAY_METHOD[r.paidMethod] || ''}</span>` : '<span class="pill warn">nierozliczone</span>'}</dd>
        <dt>Uwagi do zwrotu</dt><dd>${esc(r.returnNotes) || '-'}</dd>`
        : live ? `<dt>Należność na dziś</dt><dd>${money(live.base + live.lateFee)} <span class="muted">(${live.days} dni${live.lateDays ? `, ${live.lateDays} po terminie` : ''})</span></dd>` : ''}
      ${r.status === 'cancelled' ? `<dt>Anulowano</dt><dd>${fmtDateTime(r.cancelledAt)}</dd>` : ''}
    </dl>
    ${table([{ h: 'Sprzęt', f: (i) => esc(byId('assets', i.assetId)?.name || i.name) }, { h: 'Nr', f: (i) => esc(byId('assets', i.assetId)?.serial || '') }, { h: 'Stawka/dzień', cls: 'num', f: (i) => money(i.dailyRate) }, { h: 'Stan przy zwrocie', f: (i) => (i.condition === 'damaged' ? '<span class="pill warn">uszkodzony</span>' : i.condition === 'ok' ? '<span class="pill ok">OK</span>' : '-') }], r.items)}
    <div style="margin-top:12px">${field('Uwagi', textarea('notes', r.notes))}</div>`,
    buttons,
  });
}

// ================= Wydruki =================
function printDoc(title, inner) {
  const co = S.settings.company;
  const w = window.open('', '_blank');
  if (!w) return toast('Przeglądarka zablokowała okno wydruku', true);
  w.document.write(`<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font:13px Arial,sans-serif;padding:32px;max-width:780px;margin:auto;color:#111}h1{font-size:19px;margin:18px 0 12px}
    table{width:100%;border-collapse:collapse;margin:8px 0}td,th{padding:5px 6px;border-bottom:1px solid #ddd;text-align:left}th{background:#f3f4f6}
    .r{text-align:right}.head{display:flex;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:10px}.muted{color:#555}
    .sig{display:flex;justify-content:space-between;margin-top:70px}.sig div{border-top:1px solid #000;width:40%;text-align:center;padding-top:4px}
    @media print{body{padding:0}}</style></head><body>
    <div class="head"><div><strong>${esc(co.name || 'Wypożyczalnia')}</strong><br>${esc(co.address)}<br>${co.taxId ? 'NIP: ' + esc(co.taxId) : ''}</div>
    <div class="r muted">${esc(co.phone)}<br>${esc(co.email)}<br>${co.bank ? 'Konto: ' + esc(co.bank) : ''}</div></div>${inner}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}
function printRental(r) {
  const c = byId('customers', r.customerId);
  const ret = r.status === 'returned';
  printDoc(r.number, `<h1>${ret ? 'Protokół zwrotu sprzętu' : r.status === 'reserved' ? 'Potwierdzenie rezerwacji' : 'Protokół wydania sprzętu'} nr ${esc(r.number)}</h1>
    <table><tr><td style="width:180px">Klient</td><td><b>${esc(c?.name)}</b><br>${esc(c?.address)}<br>${c?.taxId ? (c.type === 'company' ? 'NIP: ' : 'PESEL: ') + esc(c.taxId) : ''}${c?.idDocument ? ' · dokument: ' + esc(c.idDocument) : ''}<br>${esc(c?.phone)}</td></tr>
    <tr><td>Okres</td><td>${fmtDate(r.startDate)} - ${fmtDate(r.plannedReturn)} (planowany zwrot)</td></tr>
    <tr><td>Kaucja</td><td>${money(r.deposit)}</td></tr>${r.discountPct ? `<tr><td>Rabat</td><td>${r.discountPct}%</td></tr>` : ''}</table>
    <table><tr><th>Sprzęt</th><th>Nr seryjny</th><th class="r">Stawka/dzień</th>${ret ? '<th>Stan</th>' : ''}</tr>
    ${r.items.map((i) => { const a = byId('assets', i.assetId); return `<tr><td>${esc(a?.name || i.name)}</td><td>${esc(a?.serial || '')}</td><td class="r">${money(i.dailyRate)}</td>${ret ? `<td>${i.condition === 'damaged' ? 'uszkodzony' : 'sprawny'}</td>` : ''}</tr>`; }).join('')}</table>
    ${ret ? `<table><tr><td>Data zwrotu</td><td>${fmtDate(r.returnDate)} (${r.days ?? ''} dni)</td></tr><tr><td>Wynajem</td><td>${money(r.baseAmount)}</td></tr>
      <tr><td>Opłata za spóźnienie</td><td>${money(r.lateFee)}</td></tr><tr><td>Uszkodzenia / braki</td><td>${money(r.damageFee)}</td></tr>
      <tr><td><b>Razem</b></td><td><b>${money(r.total)}</b></td></tr>
      <tr><td>Rozliczenie z kaucją</td><td>${r.total - r.deposit > 0 ? 'Klient dopłaca ' + money(r.total - r.deposit) : 'Zwrot dla klienta ' + money(r.deposit - r.total)}</td></tr>
      ${r.returnNotes ? `<tr><td>Uwagi</td><td>${esc(r.returnNotes)}</td></tr>` : ''}</table>`
      : `<p class="muted">Klient potwierdza odbiór sprawnego, kompletnego sprzętu i zobowiązuje się zwrócić go w terminie. Za każdy dzień opóźnienia naliczana jest stawka dzienna powiększona o ${S.settings.lateSurchargePct}%.</p>`}
    ${r.notes ? `<p>Uwagi: ${esc(r.notes)}</p>` : ''}<div class="sig"><div>${ret ? 'Przyjmujący' : 'Wydający'}</div><div>Klient</div></div>`);
}
function printLease(l) {
  const c = byId('customers', l.customerId); const a = byId('assets', l.assetId);
  printDoc(l.number, `<h1>Harmonogram spłat - umowa leasingu ${esc(l.number)}</h1>
    <table><tr><td style="width:200px">Leasingobiorca</td><td><b>${esc(c?.name)}</b><br>${esc(c?.address)}<br>${c?.taxId ? 'NIP/PESEL: ' + esc(c.taxId) : ''}</td></tr>
    <tr><td>Przedmiot</td><td>${esc(a?.name || l.assetName)} ${a?.serial ? '(' + esc(a.serial) + ')' : ''}</td></tr>
    <tr><td>Wartość / wpłata własna</td><td>${money(l.value)} / ${money(l.initialPayment)}</td></tr>
    <tr><td>Okres / oprocentowanie</td><td>${l.months} mies. / ${l.interestRate}% rocznie</td></tr>
    <tr><td>Rata / wykup</td><td><b>${money(l.installment)}</b> / ${money(l.buyoutValue)} (${l.buyoutPct}%)</td></tr></table>
    <table><tr><th>Nr</th><th>Termin</th><th class="r">Kwota</th><th>Zapłacono</th></tr>
    ${l.installments.map((i) => `<tr><td>${i.n}</td><td>${fmtDate(i.dueDate)}</td><td class="r">${money(i.amount)}</td><td>${i.paidDate ? fmtDate(i.paidDate) : ''}</td></tr>`).join('')}
    <tr><td></td><td><b>Suma rat</b></td><td class="r"><b>${money(l.installment * l.months)}</b></td><td></td></tr></table>`);
}

// ================= Formularze: leasing =================
function newLease({ calcOnly = false } = {}) {
  if (!calcOnly && !S.customers.some((c) => !c.blocked)) return toast('Najpierw dodaj klienta', true);
  if (!calcOnly && !S.assets.some((a) => a.status === 'available')) return toast('Brak dostępnego sprzętu', true);
  let timer;
  openModal({
    title: calcOnly ? 'Kalkulator leasingu' : 'Nowa umowa leasingu', wide: true,
    body: `<div class="form">
      ${calcOnly ? '' : field('Leasingobiorca *', select('customerId', customerOptions(), '', 'required'))}
      ${calcOnly ? '' : field('Przedmiot leasingu *', select('assetId', [['', '- wybierz -'], ...S.assets.filter((a) => a.status === 'available').map((a) => [a.id, `${a.name} - ${money(a.value)}`])], '', 'required'))}
      ${field('Wartość przedmiotu (zł) *', input('value', '', 'type="number" min="1" step="0.01" required'))}
      ${field('Data rozpoczęcia *', input('startDate', today(), 'type="date" required'))}
      ${field('Okres (miesiące) *', input('months', '36', 'type="number" min="1" max="120" step="1" required'))}
      ${field('Wpłata własna (zł)', input('initialPayment', '0', 'type="number" min="0" step="0.01"'))}
      ${field('Wykup (% wartości)', input('buyoutPct', '1', 'type="number" min="0" max="99" step="0.1"'))}
      ${field('Oprocentowanie roczne (%)', input('interestRate', '8', 'type="number" min="0" max="100" step="0.01"'))}
      ${calcOnly ? '' : field('Uwagi', textarea('notes'), true)}
      <div class="full summary" id="calc">Uzupełnij dane, aby zobaczyć ratę.</div></div>`,
    onInput: (e) => {
      if (e && e.target.name === 'assetId') { const a = byId('assets', e.target.value); if (a && a.value) $('[name=value]').value = a.value; }
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const f = formData();
        if (!(Number(f.value) > 0 && Number(f.months) >= 1)) return;
        try {
          const p = await api('leases/preview', 'POST', f);
          $('#calc').innerHTML = `<div><span>Kwota finansowana</span><span>${money(p.financed)}</span></div>
            <div class="total"><span>Rata miesięczna (${f.months} rat)</span><span>${money(p.installment)}</span></div>
            <div><span>Suma rat</span><span>${money(p.installment * f.months)}</span></div><div><span>Wykup</span><span>${money(p.residual)}</span></div>
            <div class="total"><span>Całkowity koszt (wpłata + raty + wykup)</span><span>${money(p.totalCost)}</span></div>
            <div><span>Koszt finansowania ponad wartość</span><span>${money(p.totalCost - Number(f.value))}</span></div>`;
        } catch (err) { if (!(err instanceof AuthError)) $('#calc').textContent = err.message; }
      }, 250);
    },
    buttons: calcOnly ? [] : [{ label: 'Zawrzyj umowę', cls: 'primary', onClick: async (f) => { if (await act(() => api('leases', 'POST', f), 'Utworzono umowę leasingu')) closeModal(); } }],
  });
}

function leaseDetails(id) {
  const l = byId('leases', id);
  const t = today();
  const paid = l.installments.filter((i) => i.paidDate);
  const rows = l.installments.map((i) => `<tr><td>${i.n}</td><td>${fmtDate(i.dueDate)}</td><td class="num">${money(i.amount)}</td>
    <td>${i.paidDate ? `<span class="pill ok">zapłacono ${fmtDate(i.paidDate)}</span>` : i.dueDate < t ? '<span class="pill bad">zaległa</span>' : '<span class="pill gray">oczekuje</span>'}</td>
    <td class="actions">${i.paidDate ? `<button class="small" data-pay="${l.id}:${i.n}" data-unpay="1">Cofnij</button>` : l.status === 'active' ? `<button class="small" data-pay="${l.id}:${i.n}">Opłacona</button>` : ''}</td></tr>`).join('');
  const buttons = [];
  if (isAdmin()) buttons.push({ label: 'Usuń umowę', cls: 'danger', onClick: () => confirmAction(`Usunąć umowę ${l.number} wraz z harmonogramem?`, () => api(`leases/${id}`, 'DELETE'), 'Usunięto umowę') });
  buttons.push({ label: 'Drukuj', onClick: () => printLease(l) });
  buttons.push({ label: 'CSV', onClick: () => download(`${l.number.replace(/\//g, '-')}.csv`, '﻿Nr;Termin;Kwota;Zapłacono\r\n' + l.installments.map((i) => `${i.n};${i.dueDate};${String(i.amount).replace('.', ',')};${i.paidDate || ''}`).join('\r\n'), 'text/csv') });
  if (l.status === 'active') buttons.push({ label: 'Zakończ umowę…', cls: 'primary', onClick: () => endLease(id) });
  openModal({
    title: `Umowa ${l.number}`, wide: true,
    body: `<dl class="kv">
      <dt>Status</dt><dd>${pill(LEASE_STATUS, l.status)} ${l.endType ? `- ${END_TYPE[l.endType]} ${fmtDate(l.endDate)}` : ''}</dd>
      <dt>Leasingobiorca</dt><dd>${esc(custName(l.customerId))} <span class="muted">${contactLinks(l.customerId, `Umowa leasingu ${l.number}`, `w nawiązaniu do umowy leasingu ${l.number}:`)}</span></dd>
      <dt>Przedmiot</dt><dd>${esc(byId('assets', l.assetId)?.name || l.assetName)}</dd>
      <dt>Wartość / wpłata</dt><dd>${money(l.value)} / ${money(l.initialPayment)}</dd>
      <dt>Okres / oprocentowanie</dt><dd>${l.months} mies. / ${l.interestRate}% rocznie</dd>
      <dt>Rata</dt><dd><strong>${money(l.installment)}</strong></dd><dt>Wykup</dt><dd>${money(l.buyoutValue)} (${l.buyoutPct}%)</dd>
      <dt>Spłacono</dt><dd>${paid.length} z ${l.months} rat - ${money(paid.reduce((s, i) => s + i.amount, 0))}, pozostało ${money(l.installments.filter((i) => !i.paidDate).reduce((s, i) => s + i.amount, 0))}</dd>
      ${l.notes ? `<dt>Uwagi</dt><dd>${esc(l.notes)}</dd>` : ''}${l.endNotes ? `<dt>Uwagi do zakończenia</dt><dd>${esc(l.endNotes)}</dd>` : ''}</dl>
      <div class="table-wrap"><table><thead><tr><th>Nr</th><th>Termin</th><th class="num">Kwota</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`,
    buttons,
  });
}

function endLease(id) {
  const l = byId('leases', id);
  const unpaid = l.installments.filter((i) => !i.paidDate).length;
  openModal({
    title: `Zakończenie umowy ${l.number}`,
    body: `${unpaid ? `<div class="note">Uwaga: ${unpaid} rat nie jest oznaczonych jako opłacone.</div>` : ''}<div class="form">
      ${field('Sposób zakończenia', select('type', [['buyout', `Wykup przez klienta (${money(l.buyoutValue)})`], ['return', 'Zwrot przedmiotu do firmy'], ['terminate', 'Rozwiązanie umowy (przedmiot wraca)']], 'buyout'))}
      ${field('Data', input('date', today(), 'type="date" required'))}
      ${field('Stan przedmiotu (przy zwrocie)', select('condition', [['ok', 'Sprawny'], ['damaged', 'Uszkodzony → serwis']], 'ok'))}
      ${field('Uwagi', textarea('notes'), true)}</div>`,
    buttons: [{ label: 'Zakończ', cls: 'primary', onClick: async (f) => { if (await act(() => api(`leases/${id}/end`, 'POST', f), 'Umowa zakończona')) closeModal(); } }],
  });
}

// ================= Formularze: sprzęt, klienci, użytkownicy =================
function editAsset(id) {
  const a = id ? byId('assets', id) : {};
  const cats = [...new Set(S.assets.map((x) => x.category).filter(Boolean))];
  openModal({
    title: id ? 'Edycja sprzętu' : 'Nowy sprzęt',
    body: `<div class="form">
      ${field('Nazwa *', input('name', a.name, 'required maxlength="200"'), true)}
      ${field('Kategoria', input('category', a.category, 'list="cats" maxlength="100"') + `<datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>`)}
      ${field('Nr seryjny / rejestracyjny', input('serial', a.serial, 'maxlength="100"'))}
      ${field('Stawka dzienna (zł)', input('dailyRate', a.dailyRate ?? '', 'type="number" min="0" step="0.01"'))}
      ${field('Wartość (zł)', input('value', a.value ?? '', 'type="number" min="0" step="0.01"'))}
      ${field('Termin przeglądu / ubezpieczenia', input('inspectionDate', a.inspectionDate || '', 'type="date"'))}
      ${id && ['available', 'service'].includes(a.status) ? field('Status', select('status', [['available', 'Dostępny'], ['service', 'Serwis / naprawa']], a.status)) : ''}
      ${field('Uwagi', textarea('notes', a.notes), true)}</div>`,
    buttons: [{ label: 'Zapisz', cls: 'primary', onClick: async (f) => { if (await act(() => api(id ? `assets/${id}` : 'assets', id ? 'PUT' : 'POST', f), 'Zapisano')) closeModal(); } }],
  });
}

function assetHistory(id) {
  const a = byId('assets', id);
  const rentals = S.rentals.filter((r) => r.items.some((i) => i.assetId === id)).sort((x, y) => y.startDate.localeCompare(x.startDate));
  const leases = S.leases.filter((l) => l.assetId === id);
  const revenue = rentals.filter((r) => r.status === 'returned').reduce((s, r) => { const it = r.items.find((i) => i.assetId === id); const rs = rateSum(r); return s + (rs ? r.baseAmount * it.dailyRate / rs : 0); }, 0);
  openModal({
    title: a.name, wide: true,
    body: `<dl class="kv"><dt>Status</dt><dd>${pill(ASSET_STATUS, a.status)}</dd><dt>Nr</dt><dd>${esc(a.serial || '-')}</dd><dt>Przychód z wynajmu</dt><dd>${money(revenue)}</dd>
      ${a.notes ? `<dt>Uwagi</dt><dd style="white-space:pre-line">${esc(a.notes)}</dd>` : ''}</dl>
      <h3>Wypożyczenia i rezerwacje</h3>${table([
        { h: 'Numer', f: (r) => esc(r.number) }, { h: 'Klient', f: (r) => esc(custName(r.customerId)) },
        { h: 'Okres', f: (r) => `${fmtDate(r.startDate)} - ${fmtDate(r.returnDate || r.plannedReturn)}` },
        { h: 'Stan przy zwrocie', f: (r) => { const it = r.items.find((i) => i.assetId === id); return it.condition === 'damaged' ? '<span class="pill warn">uszkodzony</span>' : it.condition === 'ok' ? 'OK' : '-'; } },
        { h: 'Status', f: (r) => pill(RENTAL_STATUS, r.status) },
      ], rentals, 'Brak historii')}
      ${leases.length ? `<h3 style="margin-top:16px">Leasing</h3>${table([{ h: 'Numer', f: (l) => esc(l.number) }, { h: 'Klient', f: (l) => esc(custName(l.customerId)) }, { h: 'Status', f: (l) => pill(LEASE_STATUS, l.status) }], leases)}` : ''}`,
  });
}

function editCustomer(id) {
  const c = id ? byId('customers', id) : { type: 'person' };
  openModal({
    title: id ? 'Edycja klienta' : 'Nowy klient',
    body: `<div class="form">
      ${field('Typ', select('type', [['person', 'Osoba prywatna'], ['company', 'Firma']], c.type))}
      ${field('NIP / PESEL', input('taxId', c.taxId, 'maxlength="30"'))}
      ${field('Imię i nazwisko / nazwa firmy *', input('name', c.name, 'required maxlength="200"'), true)}
      ${field('Telefon', input('phone', c.phone, 'type="tel" maxlength="50"'))}
      ${field('E-mail', input('email', c.email, 'type="email" maxlength="200"'))}
      ${field('Adres', input('address', c.address, 'maxlength="300"'), true)}
      ${field('Nr dowodu / dokumentu', input('idDocument', c.idDocument, 'maxlength="50"'))}
      <div><label>&nbsp;</label><label class="check"><input type="checkbox" name="blocked" ${c.blocked ? 'checked' : ''}> Zablokuj klienta (bez nowych wypożyczeń)</label></div>
      ${field('Powód blokady', input('blockReason', c.blockReason, 'maxlength="300"'), true)}
      ${field('Uwagi', textarea('notes', c.notes), true)}</div>`,
    buttons: [{ label: 'Zapisz', cls: 'primary', onClick: async (f) => { if (await act(() => api(id ? `customers/${id}` : 'customers', id ? 'PUT' : 'POST', f), 'Zapisano')) closeModal(); } }],
  });
}

function customerHistory(id) {
  const c = byId('customers', id);
  const rentals = S.rentals.filter((r) => r.customerId === id).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const leases = S.leases.filter((l) => l.customerId === id);
  const total = rentals.filter((r) => r.status === 'returned').reduce((s, r) => s + r.total, 0);
  const unsettled = rentals.filter((r) => r.status === 'returned' && !r.paid && r.settlement > 0).reduce((s, r) => s + r.settlement, 0);
  openModal({
    title: c.name, wide: true,
    body: `${c.blocked ? `<div class="note">Klient zablokowany${c.blockReason ? ': ' + esc(c.blockReason) : ''}</div>` : ''}
      <dl class="kv"><dt>Kontakt</dt><dd>${esc([c.phone, c.email].filter(Boolean).join(' · ') || '-')}</dd><dt>Adres</dt><dd>${esc(c.address || '-')}</dd>
      <dt>${c.type === 'company' ? 'NIP' : 'PESEL'}</dt><dd>${esc(c.taxId || '-')}</dd><dt>Dokument</dt><dd>${esc(c.idDocument || '-')}</dd>
      <dt>Obrót z wypożyczeń</dt><dd>${money(total)}</dd>${unsettled ? `<dt>Nierozliczone dopłaty</dt><dd style="color:var(--bad)">${money(unsettled)}</dd>` : ''}
      ${c.notes ? `<dt>Uwagi</dt><dd>${esc(c.notes)}</dd>` : ''}</dl>
      <h3>Wypożyczenia</h3>${table([
        { h: 'Numer', f: (r) => esc(r.number) }, { h: 'Sprzęt', f: (r) => esc(itemsText(r)) },
        { h: 'Okres', f: (r) => `${fmtDate(r.startDate)} - ${fmtDate(r.returnDate || r.plannedReturn)}` },
        { h: 'Kwota', cls: 'num', f: (r) => (r.status === 'returned' ? money(r.total) : '-') }, { h: 'Status', f: (r) => pill(RENTAL_STATUS, r.status) },
        { h: '', cls: 'actions', f: (r) => `<button class="small" data-rental="${r.id}">Szczegóły</button>` },
      ], rentals, 'Brak wypożyczeń')}
      <h3 style="margin-top:16px">Leasing</h3>${table([
        { h: 'Numer', f: (l) => esc(l.number) }, { h: 'Przedmiot', f: (l) => esc(byId('assets', l.assetId)?.name || l.assetName) },
        { h: 'Rata', cls: 'num', f: (l) => money(l.installment) }, { h: 'Spłacono', f: (l) => `${l.installments.filter((i) => i.paidDate).length}/${l.months}` },
        { h: 'Status', f: (l) => pill(LEASE_STATUS, l.status) },
      ], leases, 'Brak umów')}`,
  });
}

function editUser(id) {
  const u = id ? users.find((x) => x.id === id) : { role: 'staff', active: true };
  openModal({
    title: id ? `Użytkownik: ${u.login}` : 'Nowy użytkownik',
    body: `<div class="form">
      ${field('Imię i nazwisko *', input('name', u.name, 'required maxlength="100"'))}
      ${id ? field('Login', `<input value="${esc(u.login)}" disabled>`) : field('Login *', input('login', '', 'required pattern="[a-zA-Z0-9._\\-]{3,50}" title="3–50 znaków: litery, cyfry, . _ -" autocomplete="off"'))}
      ${field('Rola', select('role', [['staff', 'Pracownik'], ['admin', 'Administrator']], u.role))}
      ${id ? `<div><label>&nbsp;</label><label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Konto aktywne</label></div>` : ''}
      ${field(id ? 'Nowe hasło (zostaw puste, aby nie zmieniać)' : 'Hasło * (min. 8 znaków, litery i cyfry)', `<input type="password" name="password" minlength="8" autocomplete="new-password" ${id ? '' : 'required'}>`, true)}</div>`,
    buttons: [{ label: 'Zapisz', cls: 'primary', onClick: async (f) => { if (await act(() => api(id ? `users/${id}` : 'users', id ? 'PUT' : 'POST', f), 'Zapisano użytkownika')) closeModal(); } }],
  });
}

// ================= Routing i zdarzenia =================
function tabs(key, items) {
  return `<div class="tabs">${items.map(([v, l]) => `<button data-tab="${key}:${v}" class="${String(ui[key]) === String(v) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
}
function setHeader(title, actions) {
  $('#title').textContent = title;
  document.title = title + ' - Leasing i Wypożyczalnia';
  const box = $('#actions'); box.innerHTML = '';
  actions.forEach(([label, cls, fn]) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = fn; box.appendChild(b); });
}

async function render() {
  if (!S.user) return;
  route = (location.hash.replace(/^#\/?/, '') || 'pulpit').split('/')[0];
  if (!Object.hasOwn(views, route)) route = 'pulpit';
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
  const focused = document.activeElement?.dataset?.q;
  const seq = ++renderSeq;
  try { await views[route](() => seq !== renderSeq); } catch (e) { if (!(e instanceof AuthError) && seq === renderSeq) $('#view').innerHTML = `<div class="panel">Błąd: ${esc(e.message)}</div>`; }
  if (focused) { const el = $(`[data-q="${focused}"]`); if (el) { el.focus(); if (el.type === 'search') el.setSelectionRange(el.value.length, el.value.length); } }
}

document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-set]');
  if (link) { const [k, v] = link.dataset.set.split(':'); ui[k] = v; }
  const t = e.target.closest('button, td[data-rental]');
  if (!t || t.disabled) return;
  const d = t.dataset;
  if (d.tab) { const [k, v] = d.tab.split(':'); ui[k] = isNaN(v) ? v : Number(v); render(); }
  else if (d.cal) { ui.calStart = d.cal === 'today' ? today() : addDays(ui.calStart, Number(d.cal)); render(); }
  else if (d.return) returnRental(d.return);
  else if (d.issue) issueRental(d.issue);
  else if (d.extend) extendRental(d.extend);
  else if (d.rental) rentalDetails(d.rental);
  else if (d.settle) settleRental(d.settle);
  else if (d.unsettle) act(() => api(`rentals/${d.unsettle}/paid`, 'POST', { paid: false }), 'Cofnięto rozliczenie');
  else if (d.lease) leaseDetails(d.lease);
  else if (d.cust) customerHistory(d.cust);
  else if (d.asset) assetHistory(d.asset);
  else if (d.editAsset) editAsset(d.editAsset);
  else if (d.editCust) editCustomer(d.editCust);
  else if (d.editUser) editUser(d.editUser);
  else if (d.rentAsset) newRental({ assetId: d.rentAsset });
  else if (d.delAsset) confirmAction(`Usunąć „${assetName(d.delAsset)}”?`, () => api(`assets/${d.delAsset}`, 'DELETE'), 'Usunięto');
  else if (d.delCust) confirmAction(`Usunąć klienta „${custName(d.delCust)}”?`, () => api(`customers/${d.delCust}`, 'DELETE'), 'Usunięto');
  else if (d.pay) {
    const [lid, n] = d.pay.split(':');
    const inModal = modal.open && t.closest('dialog');
    act(() => api(`leases/${lid}/pay/${n}`, 'POST', { unpay: !!d.unpay }), d.unpay ? 'Cofnięto płatność' : 'Rata oznaczona jako opłacona')
      .then((ok) => { if (ok && inModal) leaseDetails(lid); });
  }
});
let qTimer;
document.addEventListener('input', (e) => {
  const k = e.target.dataset?.q;
  if (!k) return;
  ui[k] = e.target.value || (k === 'calStart' ? today() : '');
  clearTimeout(qTimer);
  qTimer = setTimeout(render, e.target.dataset.lazy ? 300 : 0);
});
window.addEventListener('hashchange', () => { if (modal.open) modal.close(); render(); });

(async () => {
  try {
    const s = await api('session');
    if (s.needsSetup) return showSetup(s.setupAllowed);
    if (!s.user) return showAuth();
    await startApp();
  } catch (e) {
    document.body.classList.remove('loading');
    $('#view').innerHTML = `<div class="panel">Nie można połączyć się z serwerem: ${esc(e.message)}</div>`;
  }
})();
