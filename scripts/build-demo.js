'use strict';
// Buduje demo na GitHub Pages: interfejs z public/ i API działające w przeglądarce (dist/).
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const MODULES = ['lib/util.js', 'lib/logic.js', 'lib/routes.js', 'demo/api.js', 'demo/main.js'];
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function replaceOnce(text, search, replacement) {
  if (text.split(search).length !== 2) throw new Error(`public/index.html: oczekiwano dokładnie jednego „${search}”`);
  return text.replace(search, () => replacement);
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'public'), DIST, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'demo/demo.css'), path.join(DIST, 'demo.css'));
fs.writeFileSync(path.join(DIST, '.nojekyll'), '');

// Moduły CommonJS w jednym pliku; w require() liczy się sama nazwa pliku.
const bundle = MODULES.map((f) => `define(${JSON.stringify(path.basename(f, '.js'))}, function (require, module) {\n${read(f)}\n});`).join('\n');
fs.writeFileSync(path.join(DIST, 'demo.js'), `(function () {
const loaded = {};
const load = (name) => loaded[name.split('/').pop()];
function define(name, body) { const module = { exports: {} }; body(load, module); loaded[name] = module.exports; }
${bundle}
})();
`);

let html = read('public/index.html');
html = replaceOnce(html, '<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${CSP}">`);
html = replaceOnce(html, 'href="/favicon.svg"', 'href="favicon.svg"');
html = replaceOnce(html, '<link rel="stylesheet" href="/style.css">', '<link rel="stylesheet" href="style.css">\n  <link rel="stylesheet" href="demo.css">');
html = replaceOnce(html, '<script src="/app.js"></script>', '<script src="demo.js"></script>\n  <script src="app.js"></script>');
fs.writeFileSync(path.join(DIST, 'index.html'), html);
console.log('Demo gotowe w katalogu dist/');
