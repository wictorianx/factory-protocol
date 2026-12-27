// v2_ui_test.js — v2 UI feature tests for Factory Protocol:
//   1. Achievements panel (header button count, modal grid, earned/locked styling, stats section)
//   2. Prestige UI (hide-safe API guard, points/multiplier text, disabled state, confirm flow)
//   3. Offline summary modal (gains list, cap note, 50% rate note)
//   4. Hotkey A via the REAL main.js bootstrap (opens/closes achievements modal)
//   5. CSS class existence for new achievement styles
// Harness: node-html-parser patched minimal DOM (same approach as dom_test/edge_test),
// with listener recording + fire() so click flows can be exercised.
// Runs against the REAL sim APIs when sim.js v2 has landed; otherwise installs
// contract-shaped mocks (flagged in output).
const fs = require('fs');
const hmp = require('C:/Users/Bits/Downloads/engame/node_modules/node-html-parser');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js/main.js use ----
function patchEl(el) {
  if (!el || el._patched) return el;
  el._patched = true;

  if (el.style === undefined) el.style = {};
  el._listeners = {};
  el.addEventListener = function (type, fn) {
    (el._listeners[type] = el._listeners[type] || []).push(fn);
  };
  el.removeEventListener = function () {};
  el.fire = function (type, ev) {
    for (const fn of el._listeners[type] || []) fn(ev || { target: el, stopPropagation() {} });
  };
  if (typeof el.focus !== 'function') el.focus = function () {};
  if (typeof el.closest !== 'function') el.closest = function () { return null; };

  if (!('className' in el)) {
    Object.defineProperty(el, 'className', {
      get() { return (this.attributes && this.attributes.class) || ''; },
      set(v) { this.setAttribute('class', v); },
      configurable: true
    });
  }
  if (!('dataset' in el)) {
    Object.defineProperty(el, 'dataset', {
      get() {
        const d = {};
        for (const [k, v] of Object.entries(this.attributes || {})) {
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
            d[camel] = v;
          }
        }
        return d;
      },
      configurable: true
    });
  }
  if (!('children' in el)) {
    Object.defineProperty(el, 'children', {
      get() { return (this.childNodes || []).filter(n => n && typeof n.getAttribute === 'function'); },
      configurable: true
    });
  }
  if (typeof el.append !== 'function') {
    el.append = function (...nodes) { for (const n of nodes) this.appendChild(n); };
  }
  const origAppendChild = el.appendChild;
  el.appendChild = function (node) {
    if (node && node._isFragment) { for (const c of node._children.splice(0)) this.appendChild(c); return node; }
    return origAppendChild.call(this, node);
  };
  if (typeof el.insertBefore !== 'function') {
    el.insertBefore = function (node, ref) {
      if (node && node._isFragment) { for (const c of node._children.splice(0)) this.insertBefore(c, ref); return node; }
      if (node.parentNode && node.parentNode.childNodes) {
        const i = node.parentNode.childNodes.indexOf(node);
        if (i >= 0) node.parentNode.childNodes.splice(i, 1);
      }
      node.parentNode = this;
      if (ref == null) this.childNodes.push(node);
      else {
        const rIdx = this.childNodes.indexOf(ref);
        if (rIdx >= 0) this.childNodes.splice(rIdx, 0, node); else this.childNodes.push(node);
      }
      return node;
    };
  }
  if (typeof el.remove !== 'function') {
    el.remove = function () {
      if (this.parentNode && this.parentNode.childNodes) {
        const i = this.parentNode.childNodes.indexOf(this);
        if (i >= 0) this.parentNode.childNodes.splice(i, 1);
        this.parentNode = null;
      }
    };
  }
  return el;
}

function patchTree(root) {
  patchEl(root);
  for (const child of root.childNodes || []) {
    if (child && typeof child.getAttribute === 'function') patchTree(child);
  }
  return root;
}

// ---- Build document from real index.html (recording document-level listeners) ----
const html = fs.readFileSync(require('path').join(__dirname, '../public/index.html'), 'utf8');
const doc = patchTree(hmp.parse(html));

const docListeners = {};
doc.addEventListener = function (type, fn) {
  (docListeners[type] = docListeners[type] || []).push(fn);
};
doc.contains = function () { return true; };
doc.createElement = function (tag) {
  const root = hmp.parse('<body><' + tag + '></' + tag + '></body>');
  const el = root.querySelector(tag);
  return patchEl(el);
};
doc.createDocumentFragment = function () {
  return { _isFragment: true, _children: [], appendChild(c) { this._children.push(c); } };
};

global.document = doc;
global.window = { innerWidth: 1400, innerHeight: 900, addEventListener: function () {} };

// ---- Load sim + ui (both UMD; ui picks up global FactorySim) ----
const Sim = require('../public/sim.js');
global.FactorySim = Sim;
const FactoryUI = require('../public/ui.js');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('ok   ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
};

const BAD = /NaN|undefined|Infinity|null|\[object Object\]/;

// Concatenated text of an element subtree
function allText(el) {
  const out = [];
  const walk = (n) => {
    for (const c of n.childNodes || []) {
      if (!c) continue;
      if (c.nodeType === 3) { out.push(c.rawText || ''); continue; }
      if (c.nodeType === 1) walk(c);
    }
  };
  walk(el);
  return out.join('');
}

// Scan modal chrome for NaN/undefined garbage (edge_test pattern)
const modalHits = () => {
  const out = [];
  for (const id of ['modal-title', 'modal-body', 'modal-footer']) {
    const el = ui._el[id];
    const stack = [el];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.childNodes || []) {
        if (!c) continue;
        if (c.nodeType === 3) { if (BAD.test(c.rawText || '')) out.push(id + ': ' + (c.rawText || '').slice(0, 60)); continue; }
        if (c.nodeType === 1) stack.push(c);
      }
    }
  }
  return out;
};

// Find descendants carrying a class (reads the class ATTRIBUTE — safe for
// elements whose className was assigned as a string by the modal builders)
function findWithClass(root, cls) {
  const out = [];
  const walk = (n) => {
    for (const c of n.childNodes || []) {
      if (!c || c.nodeType !== 1) continue;
      const attr = (c.getAttribute && c.getAttribute('class')) || '';
      if (attr.split(/\s+/).includes(cls)) out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

const sim = new Sim.FactorySimulation(null);
const st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }

// Which contract APIs has the concurrent sim.js agent landed?
const REAL = {
  ach: typeof sim.getAchievementList === 'function',
  prestige: typeof sim.canPrestige === 'function' &&
            typeof sim.prestigePointsAvailable === 'function' &&
            typeof sim.doPrestige === 'function',
  mult: typeof sim.getProductionMult === 'function',
  offline: typeof sim.applyOfflineProgress === 'function'
};
console.log('sim API status: ' + JSON.stringify(REAL) + '\n');

// =========================================================================
// PHASE 1 — ACHIEVEMENTS PANEL
// =========================================================================
console.log('--- Phase 1: achievements ---');

let MOCK_ACH_EARNED = 3;
if (!REAL.ach) {
  // Contract-shaped mock: 15 achievements, first 3 earned with timestamps
  const MOCK_ACH = [];
  for (let i = 0; i < 15; i++) {
    MOCK_ACH.push({
      id: 'mock_ach_' + i,
      name: 'Mock Achievement ' + i,
      desc: 'Mock description ' + i,
      earned: i < MOCK_ACH_EARNED,
      earnedAt: i < MOCK_ACH_EARNED ? (Date.now() - (i + 1) * 86400000) : 0
    });
  }
  sim.getAchievementList = () => MOCK_ACH.map(a => ({ ...a }));
}

const achList = sim.getAchievementList();
check('achievement list available', Array.isArray(achList) && achList.length > 0, String(achList && achList.length));
if (!REAL.ach) check('mock fixture has 15 entries', achList.length === 15, String(achList.length));
else console.log('note: real sim achievement count = ' + achList.length);

// Header button: visible + 🏆 N/M count
ui.render();
const achBtn = ui._el['btn-achievements'];
const achEarned = achList.filter(a => a && a.earned).length;
check('btn-achievements visible after render', !achBtn.classList.contains('hidden'));
check('button shows 🏆 N/M', achBtn.textContent === `🏆 ${achEarned}/${achList.length}`, achBtn.textContent);

// Open via the header button click
achBtn.fire('click');
check('modal opened by button click', !ui._el['modal-backdrop'].classList.contains('hidden'));
check('modal title has earned count', ui._el['modal-title'].textContent === `Achievements — ${achEarned}/${achList.length} Earned`, ui._el['modal-title'].textContent);

const grids = findWithClass(ui._el['modal-body'], 'fp-ach-grid');
check('achievement grid rendered', grids.length === 1, String(grids.length));
const items = grids.length ? (grids[0].children || []) : [];
check('grid entry count matches list', items.length === achList.length, items.length + '/' + achList.length);

// Per-entry styling: earned bright class + date, locked dim + desc
let classOk = true, dateOk = true, descOk = true, nameOk = true;
achList.forEach((a, i) => {
  const it = items[i];
  if (!it) { classOk = false; return; }
  const attr = it.getAttribute('class') || '';
  if (attr.includes('fp-ach-item-earned') !== !!a.earned) classOk = false;
  const spans = it.children || [];
  const name = spans[0], meta = spans[1];
  if (name && !name.textContent.includes(a.name || a.id || 'Achievement')) nameOk = false;
  if (!meta) return;
  if (a.earned) {
    const ts = Number(a.earnedAt);
    const expect = (Number.isFinite(ts) && ts > 0) ? new Date(ts).toLocaleDateString() : 'Earned';
    if (meta.textContent !== expect) dateOk = false;
    if (!REAL.ach && !meta.getAttribute('class').includes('text-amber')) dateOk = false;
  } else {
    if (meta.textContent !== (a.desc || '')) descOk = false;
    if (!REAL.ach && !meta.getAttribute('class').includes('text-muted')) descOk = false;
  }
});
check('earned items carry fp-ach-item-earned, locked do not', classOk);
check('item names rendered', nameOk);
check('earned items show unlock date (amber)', dateOk);
check('locked items show desc (muted)', descOk);
if (!REAL.ach) {
  check('locked name prefixed with 🔒', (items[MOCK_ACH_EARNED].children[0].textContent || '').includes('🔒'));
  check('earned name prefixed with 🏆', (items[0].children[0].textContent || '').includes('🏆'));
}
check('achievements modal clean (no garbage)', modalHits().length === 0, modalHits().join(' | '));
ui.closeModal();

// Stats section with known values
st.stats = {
  platesProduced: 1234567, wavesRepelled: 42, wavesBreached: 7,
  nestsDestroyed: 5, beltRepairs: 3, wallRepairs: 9, techsCompleted: 21
};
ui.openAchievementsModal();
const statSecs = findWithClass(ui._el['modal-body'], 'fp-sub-section');
check('stats section rendered', statSecs.length === 1, String(statSecs.length));
if (statSecs.length) {
  const statText = allText(statSecs[0]);
  check('stats heading present', statText.includes('Statistics'));
  for (const label of ['Techs Completed', 'Waves Repelled', 'Waves Breached', 'Nests Destroyed', 'Belt Repairs', 'Wall Repairs', 'Plates Produced']) {
    check('stats has "' + label + '"', statText.includes(label));
  }
  const rows = (statSecs[0].children || []).slice(1); // skip heading
  const pairs = rows.map(r => (r.children || []).map(s => s.textContent));
  const expectPairs = [
    ['Techs Completed', '21'], ['Waves Repelled', '42'], ['Waves Breached', '7'],
    ['Nests Destroyed', '5'], ['Belt Repairs', '3'], ['Wall Repairs', '9'],
    ['Plates Produced', (1234567).toLocaleString()]
  ];
  let pairsOk = pairs.length === expectPairs.length;
  if (pairsOk) {
    for (let i = 0; i < expectPairs.length; i++) {
      if (!pairs[i] || pairs[i][0] !== expectPairs[i][0] || pairs[i][1] !== expectPairs[i][1]) {
        pairsOk = false;
        console.log('   pair mismatch @' + i + ': ' + JSON.stringify(pairs[i]) + ' vs ' + JSON.stringify(expectPairs[i]));
      }
    }
  }
  check('stat label/value pairs exact', pairsOk, JSON.stringify(pairs));
  check('stats section clean', modalHits().length === 0, modalHits().join(' | '));
}
ui.closeModal();

// Fresh-save hygiene: no st.stats at all -> zeros, no garbage
delete st.stats;
ui.openAchievementsModal();
const statSecs2 = findWithClass(ui._el['modal-body'], 'fp-sub-section');
check('stats render zeros without st.stats', statSecs2.length === 1 && allText(statSecs2[0]).includes('0'));
check('no-garbage stats render (fresh)', modalHits().length === 0, modalHits().join(' | '));
ui.closeModal();

// Hotkey help lists the new A binding
ui.openHotkeysModal();
check('hotkey help lists A', allText(ui._el['modal-body']).includes('Toggle achievements & statistics'));
ui.closeModal();

// =========================================================================
// PHASE 2 — PRESTIGE UI
// =========================================================================
console.log('--- Phase 2: prestige ---');

// 2a: hide-safe when the API is missing
const stash = {
  can: sim.canPrestige, avail: sim.prestigePointsAvailable,
  mult: sim.getProductionMult, dp: sim.doPrestige
};
// Shadow the class-prototype methods with own `undefined` props so the UI's
// typeof guards see them as missing (a bare `delete` cannot remove prototype
// methods, and sim.js v2 defines these on FactorySimulation.prototype).
sim.canPrestige = undefined;
sim.prestigePointsAvailable = undefined;
ui.switchTab('space'); // renders with API absent
check('prestige section hidden when API missing', ui._el['prestige-section'].classList.contains('hidden'));
check('hidden prestige block text is clean', !BAD.test(allText(ui._el['prestige-section'])));
// Un-shadow: remove the own props so the prototype methods surface again
delete sim.canPrestige;
delete sim.prestigePointsAvailable;

let prestigeCalls = 0;
let usingMockPrestige = false;
let multMocked = false;

function installMockPrestige() {
  usingMockPrestige = true;
  sim.canPrestige = function () { return ((this.state && this.state.rocketsLaunched) || 0) >= 1; };
  sim.prestigePointsAvailable = function () { return ((this.state && this.state.rocketsLaunched) || 0) >= 1 ? 3 : 0; };
  if (!REAL.mult) {
    multMocked = true;
    sim.getProductionMult = function () { return 1.3; };
  }
  sim.doPrestige = function () {
    prestigeCalls++;
    const s = this.state;
    s.prestigeCount = (s.prestigeCount || 0) + 1;
    s.prestigePoints = (s.prestigePoints || 0) + 3;
    s.rocketsLaunched = 0;
    return true;
  };
}

if (!REAL.prestige) {
  installMockPrestige();
} else {
  // Real API: restore, wrap doPrestige with a counting spy that delegates
  sim.canPrestige = stash.can;
  sim.prestigePointsAvailable = stash.avail;
  sim.getProductionMult = stash.mult;
  const realDp = stash.dp;
  sim.doPrestige = function () { prestigeCalls++; return realDp.call(this); };
  // Prep state generously so the real canPrestige() can pass
  st.rocketsLaunched = Math.max(1, st.rocketsLaunched || 0);
  st.stats = st.stats || {};
  st.stats.platesProduced = Math.max(st.stats.platesProduced || 0, 1000000);
  st.stats.wavesRepelled = Math.max(st.stats.wavesRepelled || 0, 20);
  st.stats.nestsDestroyed = Math.max(st.stats.nestsDestroyed || 0, 5);
  st.stats.techsCompleted = Math.max(st.stats.techsCompleted || 0, 10);
  if (!sim.canPrestige()) {
    console.log('note: real canPrestige() still false after prep — falling back to mock');
    sim.doPrestige = stash.dp;
    installMockPrestige();
  }
}

// 2b: fresh state (prestige fields absent) renders clean defaults
delete st.prestigePoints;
delete st.prestigeCount;
ui.render();
check('prestige section visible when API present', !ui._el['prestige-section'].classList.contains('hidden'));
check('fresh: points 0', ui._el['prestige-points'].textContent === '0', ui._el['prestige-points'].textContent);
const expMult = Number(sim.getProductionMult());
check('fresh: mult text +X% from getProductionMult', ui._el['prestige-mult'].textContent === `+${Math.round((expMult - 1) * 100)}%`, ui._el['prestige-mult'].textContent);
if (multMocked) check('mock mult renders +30%', ui._el['prestige-mult'].textContent === '+30%', ui._el['prestige-mult'].textContent);
const expAvail = Math.floor(Number(sim.prestigePointsAvailable()) || 0);
check('fresh: avail text +N', ui._el['prestige-avail'].textContent === `+${expAvail}`, ui._el['prestige-avail'].textContent);
check('fresh: ascension row hidden at 0', ui._el['prestige-count-row'].classList.contains('hidden'));

// 2c: explicit mock values
st.prestigePoints = 5;
st.prestigeCount = 2;
ui.render();
check('points 5', ui._el['prestige-points'].textContent === '5', ui._el['prestige-points'].textContent);
check('ascension row visible with count', !ui._el['prestige-count-row'].classList.contains('hidden'));
check('ascension count 2', ui._el['prestige-count'].textContent === '2', ui._el['prestige-count'].textContent);
check('prestige block clean', !BAD.test(allText(ui._el['prestige-section'])));

const pBtn = ui._el['btn-prestige'];
const canNow = !!sim.canPrestige();
check('btn disabled state tracks canPrestige()', pBtn.disabled === !canNow, String(pBtn.disabled));
if (canNow) {
  check('enabled btn not kg-btn-disabled', !pBtn.classList.contains('kg-btn-disabled'));
  check('enabled btn title explains reward', String(pBtn.title).includes('Reset your factory'), String(pBtn.title));
}

// 2d: deterministic disabled-state check
const savedCan = sim.canPrestige;
sim.canPrestige = () => false;
ui.render();
check('btn disabled when !canPrestige()', pBtn.disabled === true && pBtn.classList.contains('kg-btn-disabled'));
check('disabled tooltip explains requirement (1 rocket + 1 point)', pBtn.title === 'Requires: 1 rocket launched + 1 prestige point', String(pBtn.title));
sim.canPrestige = savedCan;
ui.render();

// 2e: confirm modal flow — open, cancel, then confirm
if (!sim.canPrestige()) st.rocketsLaunched = Math.max(1, st.rocketsLaunched || 0);
ui.render();
const availNow = Math.floor(Number(sim.prestigePointsAvailable()) || 0);
pBtn.fire('click');
check('confirm modal opens from prestige button', ui.isModalOpen() && ui._el['modal-title'].textContent === 'New Escape Pod', ui._el['modal-title'].textContent);
const confirmBody = allText(ui._el['modal-body']);
check('confirm text: reset warning', confirmBody.includes('Reset your entire factory?'));
check('confirm text: achievements kept', confirmBody.includes('You keep achievements'));
check('confirm text: +N points (+10% each)', confirmBody.includes(`gain +${availNow} permanent points (+10% each)`), confirmBody.slice(0, 140));
check('confirm text: cannot be undone', confirmBody.includes('This cannot be undone.'));
check('confirm modal clean', modalHits().length === 0, modalHits().join(' | '));

const footKids = ui._el['modal-footer'].children || [];
const cancelBtn = footKids.find(b => b.textContent === 'Cancel');
const confirmBtn1 = footKids.find(b => b.textContent === 'Confirm');
check('footer has Confirm + Cancel', !!confirmBtn1 && !!cancelBtn);
const callsBefore = prestigeCalls;
cancelBtn.fire('click');
check('Cancel closes modal without prestige', ui._el['modal-backdrop'].classList.contains('hidden') && prestigeCalls === callsBefore);

pBtn.fire('click');
const confirmBtn2 = (ui._el['modal-footer'].children || []).find(b => b.textContent === 'Confirm');
check('confirm button re-created on reopen', !!confirmBtn2);
confirmBtn2.fire('click');
check('Confirm calls doPrestige exactly once', prestigeCalls === callsBefore + 1, String(prestigeCalls));
check('Confirm closes modal', ui._el['modal-backdrop'].classList.contains('hidden'));
if (usingMockPrestige) {
  // mock doPrestige resets rocketsLaunched -> space tab hides -> UI falls back
  check('tab falls back to factory when reset hides space tab', ui.activeTab === 'factory', ui.activeTab);
}
check('post-prestige render clean', (() => {
  try { ui.render(); return !BAD.test(allText(ui._el['prestige-section'])) && modalHits().length === 0; }
  catch (e) { console.log('   ' + e.message); return false; }
})());

// =========================================================================
// PHASE 3 — OFFLINE SUMMARY MODAL
// =========================================================================
console.log('--- Phase 3: offline summary ---');

ui.showOfflineSummary({
  elapsedSec: 40000,   // 11h 6m 40s
  cappedSec: 28800,    // 8h cap hit
  gains: { ironPlate: 1234, coal: 56.5, mysteryRes: 7 }
});
check('offline modal opens', !ui._el['modal-backdrop'].classList.contains('hidden'));
check('offline modal title', ui._el['modal-title'].textContent === 'While You Were Away', ui._el['modal-title'].textContent);
const offText = allText(ui._el['modal-body']);
check('elapsed formatted (11h 6m)', offText.includes('While you were away (11h 6m):'), offText.slice(0, 90));
check('iron gain: name resolved + compact qty', offText.includes('Iron Plate') && offText.includes('+1.2k'));
check('coal gain: fractional qty', offText.includes('Coal') && offText.includes('+56.5'));
check('unknown res key falls back to raw key', offText.includes('mysteryRes') && offText.includes('+7'));
check('cap note rendered (capped at 8h)', offText.includes('capped at 8h'), offText);
check('50% offline rate note', offText.includes('50% offline rate'));
check('offline modal clean', modalHits().length === 0, modalHits().join(' | '));
const offFoot = ui._el['modal-footer'].children || [];
check('offline footer has single Collect button', offFoot.length === 1 && offFoot[0].textContent === 'Collect');
offFoot[0].fire('click');
check('Collect closes modal', ui._el['modal-backdrop'].classList.contains('hidden'));

ui.showOfflineSummary({ elapsedSec: 600, cappedSec: 600, gains: { ironPlate: 5 } });
check('no cap note when uncapped', !allText(ui._el['modal-body']).includes('capped at'));
ui.showOfflineSummary({ elapsedSec: 100, cappedSec: 100, gains: {} });
check('empty gains message', allText(ui._el['modal-body']).includes('No resources produced while away.'));
ui.showOfflineSummary({ elapsedSec: 60, cappedSec: 60 });
check('missing gains object tolerated', allText(ui._el['modal-body']).includes('No resources produced'));
ui.closeModal();
ui.showOfflineSummary(null);
check('null report does not open modal', ui._el['modal-backdrop'].classList.contains('hidden'));

// Real sim (if landed): applyOfflineProgress must be callable on a fresh state
if (REAL.offline) {
  const sim2 = new Sim.FactorySimulation(null);
  let rep, repErr = null;
  try { rep = sim2.applyOfflineProgress(); } catch (e) { repErr = e; }
  check('real applyOfflineProgress callable on fresh sim', !repErr, repErr && repErr.message);
  check('real report null or contract-shaped', rep == null || (typeof rep === 'object' && 'elapsedSec' in rep && 'gains' in rep), JSON.stringify(rep));
  if (rep) {
    ui.showOfflineSummary(rep);
    check('real report renders clean', modalHits().length === 0, modalHits().join(' | '));
    ui.closeModal();
  }
}

// =========================================================================
// PHASE 4 — HOTKEY A (through the real main.js bootstrap)
// Boots main.js from a 5-minute-old save: exercises load -> applyOfflineProgress
// (null: no telemetry yet) -> legacy simulateOffline fallback -> no modal -> A key.
// =========================================================================
console.log('--- Phase 4: hotkey A via main.js ---');

const simPre = new Sim.FactorySimulation(null);
const preSt = simPre.state;
preSt.buildings.miningDrill = 2; preSt.activeBuildings.miningDrill = 2;
preSt.discovered.ironOre = true; preSt.discovered.coal = true;
preSt.resources.ironOre = 300; preSt.resources.coal = 300;
const oldSave = simPre.exportState();
oldSave.lastSaveTime = Date.now() - 330 * 1000; // away ~5.5 min (mins=5 stays deterministic)

global.window.FactorySim = Sim;
global.window.FactoryUI = FactoryUI;
global.localStorage = { getItem: () => JSON.stringify(oldSave), setItem: () => {}, removeItem: () => {} };
global.requestAnimationFrame = () => 0;
const realSetInterval = global.setInterval;
global.setInterval = () => 0; // suppress autosave timer
global.document.readyState = 'loading';

try {
  require('../public/main.js');
  for (const fn of docListeners['DOMContentLoaded'] || []) fn({});
} catch (e) {
  check('main.js bootstrap runs', false, e.message);
}
global.setInterval = realSetInterval;

const fg = global.window.factoryGame;
check('main.js bootstrapped (window.factoryGame)', !!fg && !!fg.ui && !!fg.sim);
if (fg && fg.sim && fg.ui) {
  // Exactly one offline path may fire for the old save: the v2 report modal
  // (if applyOfflineProgress can produce gains at boot) XOR the legacy
  // simulateOffline catch-up log. Currently the sim gates on live telemetry
  // (empty at boot) -> v2 null -> legacy fallback ran.
  const legacyRan = (fg.sim.state.logs || []).some(l => String(l.text).includes('Offline shift simulated'));
  const v2ModalOpen = fg.ui.isModalOpen() && fg.ui._el['modal-title'].textContent === 'While You Were Away';
  check('boot offline path: v2 modal XOR legacy catch-up', legacyRan !== v2ModalOpen, `legacy=${legacyRan} modal=${v2ModalOpen}`);
  if (legacyRan) {
    check('legacy fallback logged 5m catch-up', (fg.sim.state.logs || []).some(l => /Offline shift simulated \(5m/.test(String(l.text))));
  }
}
if (fg && fg.ui) {
  const ui2 = fg.ui;
  if (ui2.isModalOpen()) ui2.closeModal(); // e.g. unexpected offline modal — don't skew hotkey assertions
  const keydowns = docListeners['keydown'] || [];
  check('keydown listener registered by main.js', keydowns.length >= 1, String(keydowns.length));
  const press = (key) => {
    for (const fn of keydowns) {
      fn({ key, code: '', target: { tagName: 'BODY' }, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
    }
  };

  press('a');
  check('A opens achievements modal', ui2.isModalOpen() && String(ui2._el['modal-title'].textContent).startsWith('Achievements'), ui2._el['modal-title'].textContent);
  press('a');
  check('A again closes modal (toggle)', !ui2.isModalOpen());

  // Toggle interaction with another open modal
  ui2.openHotkeysModal();
  press('a');
  check('A closes an already-open modal', !ui2.isModalOpen());
  press('a');
  check('A reopens achievements after toggle-close', ui2.isModalOpen() && String(ui2._el['modal-title'].textContent).startsWith('Achievements'));
  ui2.closeModal();
}

// =========================================================================
// PHASE 5 — CSS classes for new panels
// =========================================================================
console.log('--- Phase 5: css classes ---');
const css = fs.readFileSync(require('path').join(__dirname, '../public/styles.css'), 'utf8');
for (const cls of ['fp-ach-grid', 'fp-ach-item', 'fp-ach-item-earned', 'fp-ach-name', 'fp-ach-meta']) {
  check('CSS .' + cls + ' defined', new RegExp('\\.' + cls + '(?![\\w-])').test(css));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);