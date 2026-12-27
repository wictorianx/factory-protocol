// ID cross-check: every id ui.js collects/uses must exist in index.html, and
// every id in index.html collected by ui.js must be valid. Two-directional.
const fs = require('fs');

const html = fs.readFileSync(require('path').join(__dirname, '../public/index.html'), 'utf8');
const ui = fs.readFileSync(require('path').join(__dirname, '../public/ui.js'), 'utf8');

// 1. All ids present in index.html
const htmlIds = new Set();
for (const m of html.matchAll(/\sid="([^"]+)"/g)) htmlIds.add(m[1]);

// 2. Ids ui.js collects in _collectElements (string literals inside the ids array)
const collectMatch = ui.match(/_collectElements\(\)\s*\{[\s\S]*?const ids = \[([\s\S]*?)\];/);
if (!collectMatch) { console.error('FAIL: could not locate _collectElements ids array'); process.exit(1); }
const collectedIds = [...collectMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]);

// 3. All this._el['...'] usages anywhere in ui.js
const elUses = new Set();
for (const m of ui.matchAll(/this\._el\['([^']+)'\]/g)) elUses.add(m[1]);

let fail = 0;
const err = (msg) => { console.log('FAIL ' + msg); fail++; };

for (const id of collectedIds) {
  if (!htmlIds.has(id)) err(`collected id '${id}' (in _collectElements) missing from index.html`);
}
for (const id of elUses) {
  if (!htmlIds.has(id)) err(`this._el['${id}'] usage has no matching id in index.html`);
  if (!collectedIds.includes(id)) err(`this._el['${id}'] used but not collected in _collectElements`);
}
// Duplicate ids in HTML would break getElementById semantics
const seen = new Set();
for (const m of html.matchAll(/\sid="([^"]+)"/g)) {
  if (seen.has(m[1])) err(`duplicate id '${m[1]}' in index.html`);
  seen.add(m[1]);
}

// Informational: html ids never collected by ui.js (dead-element sweep).
// Allowlist = intentional CSS/debug hooks that ui.js must not touch.
const ALLOWED_UNCOLLECTED = new Set(['queue-box']); // styled via .fp-queue-box hook
const collectedSet = new Set(collectedIds);
const mainSrc = (() => {
  try { return require('fs').readFileSync(require('path').join(__dirname, '../public/main.js'), 'utf8'); } catch (_) { return ''; }
})();
for (const id of htmlIds) {
  if (!collectedSet.has(id) && !ALLOWED_UNCOLLECTED.has(id) && !mainSrc.includes(`'${id}'`)) {
    console.log(`WARN uncollected html id '${id}' (never referenced by ui.js/main.js)`);
  }
}

console.log(`checked: ${collectedIds.length} collected ids, ${elUses.size} this._el[...] usages, ${htmlIds.size} html ids`);
if (fail === 0) console.log('ALL ID REFERENCES OK');
else { console.log(fail + ' problem(s) found'); process.exit(1); }