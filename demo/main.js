'use strict';
// Start demo: żądania do /api/ obsługuje przeglądarka zamiast serwera.
const { createDemoApi } = require('./api');

const memory = new Map();
const memoryStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) };
function browserStorage() {
  try { localStorage.getItem('leasing_demo'); return localStorage; } catch { return memoryStorage; } // zablokowana pamięć strony
}
const api = createDemoApi(browserStorage());

const realFetch = window.fetch.bind(window);
window.fetch = async (url, options = {}) => {
  if (typeof url !== 'string' || !url.startsWith('/api/')) return realFetch(url, options);
  const { status, data } = api.handle(options.method || 'GET', url, options.body ? JSON.parse(options.body) : {});
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
};

const bar = document.createElement('div');
bar.className = 'demo-bar';
const text = document.createElement('span');
text.textContent = 'Demo na fikcyjnych danych. Nie wpisuj prawdziwych, wszystko zostaje tylko w tej przeglądarce.';
const reset = document.createElement('button');
reset.type = 'button';
reset.textContent = 'Przywróć dane przykładowe';
reset.addEventListener('click', () => { api.reset(); location.reload(); });
bar.append(text, reset);
document.querySelector('#main').prepend(bar);
