// edge_test.js — Edge-case render audit for Factory Protocol UI layer.
// Covers: fresh save (zero everything) + max save (late game, everything owned),
// a 600-tick soak at max, wipe (importState(getInitialState())), and a legacy/junk
// save — across ALL 6 tabs — scanning every rendered text node, title attribute
// and inline style for NaN/undefined/Infinity garbage. Also verifies tooltip
// resource-name resolution (cannonShell), scaled busLane costs, grid discoverability
// of every sprint building, and HTML placeholder/render format consistency.
// Harness: node-html-parser patched minimal DOM (same approach as dom_test/wall_test).
const fs = require('fs');
const hmp = require('C:/Users/Bits/Downloads/engame/node_modules/node-html-parser');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js uses ----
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

// ---- Build document from real index.html ----
const HTML_PATH = require('path').join(__dirname, '../public/index.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');
const doc = patchTree(hmp.parse(html));

doc.addEventListener = function () {};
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

const Sim = require('../public/sim.js');
global.FactorySim = Sim;
const FactoryUI = require('../public/ui.js');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('ok   ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
};

const TABS = ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space'];
const BAD = /NaN|undefined|Infinity|null|\[object Object\]/;

// Scan every text node, title attribute and inline style value in the document.
function collectGarbage(root) {
  const hits = [];
  const walk = (el, path) => {
    for (const node of el.childNodes || []) {
      if (!node) continue;
      if (node.nodeType === 3) {
        const t = node.rawText || '';
        if (BAD.test(t)) hits.push(path + ' text: "' + t.trim().slice(0, 70) + '"');
        continue;
      }
      if (node.nodeType !== 1) continue;
      const id = (node.getAttribute && node.getAttribute('id')) || '';
      const here = path + (id ? '#' + id : '');
      const title = node.getAttribute ? node.getAttribute('title') : null;
      if (title && BAD.test(title)) hits.push(here + ' [title]: "' + title + '"');
      const stl = node.style;
      if (stl && typeof stl === 'object') {
        for (const [k, v] of Object.entries(stl)) {
          if (typeof v === 'string' && BAD.test(v)) hits.push(here + ' [style.' + k + ']: "' + v + '"');
        }
      }
      walk(node, here);
    }
  };
  walk(root, '');
  return hits;
}

// Visit every tab (forces each view to render under the current state), then scan.
function visitAllAndScan(ui) {
  for (const t of TABS) ui.switchTab(t);
  return collectGarbage(doc);
}

const sim = new Sim.FactorySimulation(null);
const st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }

// =========================================================================
// PHASE A — FRESH SAVE (zero everything)
// =========================================================================
console.log('--- Phase A: fresh save ---');
try { ui.render(); check('A: initial render() clean', true); }
catch (e) { check('A: initial render() clean', false, e.message); process.exit(1); }

let hits = visitAllAndScan(ui);
check('A: no NaN/undefined garbage across all 6 tabs (fresh)', hits.length === 0, hits.slice(0, 5).join(' | '));

check('A: ledger empty (nothing discovered)', ui._cache.resources.size === 0, String(ui._cache.resources.size));
check('A: wall section hidden', ui._el['def-walls-section'].classList.contains('hidden'));
check('A: belt-damage section hidden', ui._el['belt-damage-section'].classList.contains('hidden'));
check('A: repair wrap hidden', ui._el['btn-repair-wrap'].classList.contains('hidden'));
check('A: top-damaged hidden', ui._el['top-damaged'].classList.contains('hidden'));
check('A: artillery section hidden', ui._el['def-artillery-section'].classList.contains('hidden'));
check('A: turret line 0/0 format', ui._el['def-turret-val'].textContent === '0/0 Gun Turrets · 0/0 Laser Turrets', ui._el['def-turret-val'].textContent);
check('A: radar line matches getRadarScanCost (45 at R=0)', ui._el['radar-scan-text'].textContent === '0.0 / 45 (R=0)', ui._el['radar-scan-text'].textContent);
check('A: train line 0/0 format', ui._el['train-rate-text'].textContent === '0/0 Trains (+0% ore haul)', ui._el['train-rate-text'].textContent);
check('A: manual mining available', ui._cache.manuals.size >= 1, String(ui._cache.manuals.size));

// HTML placeholders must match what the fresh render produces (label consistency)
const placeholderOf = (id) => {
  const m = html.match(new RegExp('id="' + id + '"[^>]*>([^<]*)<'));
  return m ? m[1].trim() : null;
};
check('A: index.html radar placeholder matches render', placeholderOf('radar-scan-text') === ui._el['radar-scan-text'].textContent, placeholderOf('radar-scan-text'));
check('A: index.html turret placeholder matches render', placeholderOf('def-turret-val') === ui._el['def-turret-val'].textContent, placeholderOf('def-turret-val'));
check('A: index.html train placeholder matches render', placeholderOf('train-rate-text') === ui._el['train-rate-text'].textContent, placeholderOf('train-rate-text'));
check('A: index.html space platform placeholder matches render', placeholderOf('space-platform-status') === ui._el['space-platform-status'].textContent, placeholderOf('space-platform-status'));

// =========================================================================
// PHASE B — MAX SAVE (late game, everything owned)
// =========================================================================
console.log('--- Phase B: max save ---');
const { RESOURCE_DEFS, BUILDING_DEFS, TECH_DEFS, INFINITE_TECH_DEFS } = Sim;

for (const k of Object.keys(TECH_DEFS)) st.tech[k] = true;
for (const k of Object.keys(BUILDING_DEFS)) {
  // busLane/busUpgrade/busUpgrade2 never accumulate in state.buildings during
  // real play (their live counts live in state.busLanes / state.beltTier).
  if (k === 'busLane' || k === 'busUpgrade' || k === 'busUpgrade2') continue;
  st.buildings[k] = 5;
  st.activeBuildings[k] = 5;
}
st.beltTier = 2;
st.busLanes = 4;
st.busAlloc = { ore: 1 };
for (const k of Object.keys(RESOURCE_DEFS)) {
  st.discovered[k] = true;
  st.resources[k] = sim.getStorageCap(k);
}
st.resources.cannonShell = 600; // stocked but not full (shell-row assertions)
st.wallHP = 3400;
st.nests = 12;
st.nestKillProgress = 2;
st.damageLevel = 65;
st.damaged = true;
st.evolution = 0.95;
st.waveProgress = 87.4;
st.rocketsLaunched = 7;
for (const k of Object.keys(INFINITE_TECH_DEFS)) st.infiniteTech[k] = k === 'miningProd' ? 12 : 3;
st.activeResearch = 'inf:miningProd';
st.researchProgressSec = 17;
st.researchQueue = ['redScience', 'inf:labSpeed', 'greenScience'];
st.handcraftQueue = [
  { recipe: 'cannonShell', count: 3 },
  { recipe: 'greenScience', count: 5 },
  { buildAfter: { bKey: 'lab', buildId: 1 } },
  { buildAfter: { busLane: true } }
];
st.handcraftProgress = 400000;
st.minReserve = { ironPlate: 100, coal: 250 };
st.sectorRadius = 4;
st.radarScanProgress = 12.3;
st.logs = [
  { text: 'combat log line', type: 'combat' },
  { text: 'tech log line', type: 'tech' },
  { text: 'good log line', type: 'good' },
  { text: 'info log line', type: 'info' }
];
sim.logVersion += 1;

try { ui.render(); check('B: render() clean at max state', true); }
catch (e) { check('B: render() clean at max state', false, e.message); }

hits = visitAllAndScan(ui);
check('B: no NaN/undefined garbage across all 6 tabs (max)', hits.length === 0, hits.slice(0, 5).join(' | '));

// --- Ledger completeness (checklist item 2) ---
const resKeyCount = Object.keys(RESOURCE_DEFS).length;
check('B: ledger row for every discovered resource', ui._cache.resources.size === resKeyCount,
  ui._cache.resources.size + '/' + resKeyCount);
for (const rk of ['cannonShell', 'asteroidChunk', 'holmiumPlate']) {
  check('B: ledger has ' + rk, ui._cache.resources.has(rk));
}
const shellRow = ui._cache.resources.get('cannonShell');
check('B: cannonShell ledger name resolved', shellRow && shellRow.nameEl.textContent === 'Cannon Shell',
  shellRow && shellRow.nameEl.textContent);
// cap = inter base 1000 + 5 ironChest x1000 + 5 steelWarehouse x5000 = 31000
check('B: cannonShell ledger amt/cap format', shellRow && shellRow.amtEl.textContent === '600/31.0k',
  shellRow && shellRow.amtEl.textContent);

// --- Sprint building discoverability (checklist item 1) ---
ui.switchTab('logistics');
const logCache = ui._cache.logistics;
for (const k of ['scrubber', 'busLane', 'busUpgrade', 'busUpgrade2', 'assemblerGreenSci', 'assemblerGreenSci2']) {
  check('B: logistics grid has ' + k, logCache.has(k));
}
ui.switchTab('defense');
const defCache = ui._cache.defense;
for (const k of ['assemblerCannonShell', 'artilleryTurret', 'stoneWall', 'steelWall']) {
  check('B: defense grid has ' + k, defCache.has(k));
}
ui.switchTab('space');
check('B: space grid has asteroidCrusher', ui._cache.space.has('asteroidCrusher'));
ui.switchTab('handcraft');
check('B: handcraft grid has cannonShell', ui._cache.pocket.has('cannonShell'));

// --- Lane/upgrade button live counts + scaled tooltip costs ---
ui.switchTab('logistics');
const laneEntry = ui._cache.logistics.get('busLane');
check('B: busLane button shows live lane count (4)', laneEntry && laneEntry.countEl.textContent === '(4)',
  laneEntry && laneEntry.countEl.textContent);
const upEntry = ui._cache.logistics.get('busUpgrade');
check('B: busUpgrade button shows upgraded (1) at tier 2', upEntry && upEntry.countEl.textContent === '(1)',
  upEntry && upEntry.countEl.textContent);

const laneTT = ui._tooltipMap.get(laneEntry.btn);
check('B: busLane tooltip title has live count', laneTT && laneTT.title === 'Main Bus Lane (4)', laneTT && laneTT.title);
check('B: busLane tooltip cost scaled by lanes (80/60)',
  laneTT && laneTT.costs && laneTT.costs.ironPlate === 80 && laneTT.costs.ironGear === 60,
  JSON.stringify(laneTT && laneTT.costs));
ui._renderTooltipContent(laneTT);
const ttRows = () => (ui._el['tt-costs'].childNodes || []).filter(n => n && n.nodeType === 1).map(n => n.textContent);
const laneRows = ttRows();
check('B: busLane tooltip renders Iron Plate / 80', laneRows.some(t => /^Iron Plate:\d+ \/ 80$/.test(t)), laneRows.join(' | ').slice(0, 140));
check('B: busLane tooltip renders Iron Gear / 60', laneRows.some(t => /^Iron Gear:\d+ \/ 60$/.test(t)), laneRows.join(' | ').slice(0, 140));

// --- Artillery tooltip: cannonShell must resolve to its display name ---
ui.switchTab('defense');
const artEntry = ui._cache.defense.get('artilleryTurret');
const artTT = ui._tooltipMap.get(artEntry.btn);
check('B: artillery tooltip title', artTT && artTT.title === 'Artillery Turret (5)', artTT && artTT.title);
ui._renderTooltipContent(artTT);
const artCostText = ui._el['tt-costs'].textContent;
check('B: artillery tooltip resolves "Cannon Shell" name', artCostText.includes('Cannon Shell'), artCostText.slice(0, 160));
check('B: artillery tooltip never shows raw key cannonShell', !artCostText.includes('cannonShell'), artCostText.slice(0, 160));
check('B: artillery tooltip expands raw cost (handcraftable shells)', artCostText.includes('Total raw (handcraftable):'), artCostText.slice(0, 160));
check('B: artillery raw cost lists Steel Plate + Coal', /Steel Plate:/.test(artCostText) && /Coal:/.test(artCostText), artCostText.slice(0, 200));

// --- Resource tooltip for cannonShell ---
ui._renderTooltipContent({ kind: 'resource', resKey: 'cannonShell', name: 'Cannon Shell' });
check('B: cannonShell resource tooltip title', ui._el['tt-title'].textContent === 'Cannon Shell', ui._el['tt-title'].textContent);
check('B: cannonShell resource tooltip stored line', /Stored: 600\.0 \/ 31\.0k/.test(ui._el['tt-desc'].textContent), ui._el['tt-desc'].textContent);

// --- Defense panel values at max ---
ui.switchTab('defense');
check('B: artillery active/owned', ui._el['def-artillery-val'].textContent === '5/5 Artillery Turrets', ui._el['def-artillery-val'].textContent);
check('B: shell stock line (cap inflated by chests/warehouses)', ui._el['def-shell-val'].textContent === '600 / 31000', ui._el['def-shell-val'].textContent);
check('B: wall integrity 3400/12000 amber', ui._el['def-wall-val'].textContent === '3400 / 12000' &&
  ui._el['def-wall-val'].classList.contains('text-amber'), ui._el['def-wall-val'].textContent);
check('B: wall bar 28.3%', ui._el['def-wall-bar'].style.width === '28.3%', ui._el['def-wall-bar'].style.width);
check('B: nests 12 active amber', ui._el['def-nest-val'].textContent === '12 active' &&
  ui._el['def-nest-val'].classList.contains('text-amber'), ui._el['def-nest-val'].textContent);
check('B: belt damage 35% + repair visible', ui._el['belt-damage-val'].textContent === '35%' &&
  !ui._el['belt-damage-section'].classList.contains('hidden') &&
  !ui._el['btn-repair-wrap'].classList.contains('hidden'), ui._el['belt-damage-val'].textContent);
check('B: top bar evo 95.00%', ui._el['top-evo-val'].textContent === '95.00%', ui._el['top-evo-val'].textContent);
check('B: top bar damaged 35%', ui._el['top-damaged-val'].textContent === '35%', ui._el['top-damaged-val'].textContent);
check('B: top bar rockets 7', ui._el['top-rockets-val'].textContent === '7', ui._el['top-rockets-val'].textContent);

// --- Logistics / science / space panels at max ---
ui.switchTab('logistics');
check('B: bus lane count line', ui._el['bus-lane-count'].textContent === '4x Express Transport Belt', ui._el['bus-lane-count'].textContent);
check('B: bus throughput 180/s', ui._el['bus-throughput-text'].textContent.indexOf('180/s') === 0, ui._el['bus-throughput-text'].textContent);
ui.switchTab('science');
check('B: active infinite tech name+level', ui._el['active-tech-name'].textContent === 'Mining Productivity (Lvl 13)', ui._el['active-tech-name'].textContent);
check('B: active infinite tech pct', ui._el['active-tech-progress'].textContent === '18%', ui._el['active-tech-progress'].textContent);
check('B: research queue chips rendered', ui._cache.resQueue.size === 3, String(ui._cache.resQueue.size));
ui.switchTab('space');
check('B: space rockets', ui._el['space-rockets'].textContent === '7', ui._el['space-rockets'].textContent);
check('B: platform status deployed', /Deployed — 5 hub\(s\) live/.test(ui._el['space-platform-status'].textContent), ui._el['space-platform-status'].textContent);
ui.switchTab('factory');
check('B: queue head label + more', ui._el['queue-head-label'].textContent === 'Cannon Shell x3 (+3 more)', ui._el['queue-head-label'].textContent);
check('B: queue head pct', ui._el['queue-head-pct'].textContent === '83%', ui._el['queue-head-pct'].textContent);
check('B: factory grid = every unlocked factory building',
  ui._cache.buildings.size === sim.getUnlockedBuildings('factory').length,
  ui._cache.buildings.size + '/' + sim.getUnlockedBuildings('factory').length);

// =========================================================================
// PHASE C — 600-tick soak at max state, then rescan all tabs
// =========================================================================
console.log('--- Phase C: 600-tick soak at max ---');
let soakErr = null;
try { for (let i = 0; i < 600; i++) sim.stepSingleTick(); } catch (e) { soakErr = e; }
check('C: 600 ticks at max state without throwing', !soakErr, soakErr && soakErr.message);
hits = visitAllAndScan(ui);
check('C: no garbage after soak across all 6 tabs', hits.length === 0, hits.slice(0, 5).join(' | '));

// =========================================================================
// PHASE D — Modals at max state
// =========================================================================
console.log('--- Phase D: modals ---');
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
try {
  ui.openResourceModal('cannonShell');
  check('D: resource modal title', ui._el['modal-title'].textContent === 'Cannon Shell — Storage & Reserve', ui._el['modal-title'].textContent);
  check('D: resource modal clean', modalHits().length === 0, modalHits().join(' | '));
  ui.closeModal();
} catch (e) { check('D: resource modal opens clean', false, e.message); }
try {
  ui.openHotkeysModal();
  check('D: hotkeys modal clean', modalHits().length === 0, modalHits().join(' | '));
  ui.closeModal();
} catch (e) { check('D: hotkeys modal opens clean', false, e.message); }
try {
  ui.openExportModal();
  check('D: export modal clean', modalHits().length === 0, modalHits().join(' | '));
  ui.closeModal();
} catch (e) { check('D: export modal opens clean', false, e.message); }
try {
  ui.openResetModal();
  check('D: reset modal clean', modalHits().length === 0, modalHits().join(' | '));
  ui.closeModal();
} catch (e) { check('D: reset modal opens clean', false, e.message); }

// =========================================================================
// PHASE E — Wipe path (importState(getInitialState()))
// =========================================================================
console.log('--- Phase E: wipe ---');
try {
  sim.importState(sim.getInitialState());
  hits = visitAllAndScan(ui);
  check('E: no garbage after wipe across all 6 tabs', hits.length === 0, hits.slice(0, 5).join(' | '));
  check('E: ledger emptied by reconcile', ui._cache.resources.size === 0, String(ui._cache.resources.size));
  check('E: wall section hidden after wipe', ui._el['def-walls-section'].classList.contains('hidden'));
  check('E: belt sections hidden after wipe',
    ui._el['belt-damage-section'].classList.contains('hidden') && ui._el['btn-repair-wrap'].classList.contains('hidden'));
  check('E: bus lane count back to 1x', ui._el['bus-lane-count'].textContent === '1x Transport Belt', ui._el['bus-lane-count'].textContent);
  check('E: factory grid reconciled down', ui._cache.buildings.size === sim.getUnlockedBuildings('factory').length,
    ui._cache.buildings.size + '/' + sim.getUnlockedBuildings('factory').length);
} catch (e) { check('E: wipe renders clean', false, e.stack); }

// =========================================================================
// PHASE F — Legacy / junk save (missing + invalid sprint fields)
// =========================================================================
console.log('--- Phase F: legacy junk save ---');
try {
  sim.importState({
    buildings: { stoneWall: 2 },
    wallHP: 'abc',        // non-numeric -> migrates to 0
    nests: 99,            // over cap -> clamps to 12
    damageLevel: -5,      // negative -> clamps to 0
    beltTier: 7,          // beyond BELT_TIERS -> UI must fall back safely
    busLanes: 0,          // falsy -> treated as 1
    resources: { ironPlate: 10 },
    discovered: { ironPlate: true },
    tech: { military: true }
  });
  check('F: damageLevel clamped to 0', sim.state.damageLevel === 0, String(sim.state.damageLevel));
  check('F: damaged re-synced false', sim.state.damaged === false, String(sim.state.damaged));
  check('F: wallHP sanitized to 0', sim.state.wallHP === 0, String(sim.state.wallHP));
  check('F: nests clamped to 12', sim.state.nests === 12, String(sim.state.nests));

  hits = visitAllAndScan(ui);
  check('F: no garbage across all 6 tabs (junk save)', hits.length === 0, hits.slice(0, 5).join(' | '));
  check('F: wall section visible via owned walls, 0/800 red',
    !ui._el['def-walls-section'].classList.contains('hidden') &&
    ui._el['def-wall-val'].textContent === '0 / 800' &&
    ui._el['def-wall-val'].classList.contains('text-red'), ui._el['def-wall-val'].textContent);
  check('F: belt sections hidden (damage 0, not damaged)',
    ui._el['belt-damage-section'].classList.contains('hidden') && ui._el['btn-repair-wrap'].classList.contains('hidden'));
  // importState sanitizers: beltTier clamps to [0, BELT_TIERS.length-1] = 2,
  // busLanes clamps to >= 1 — UI must render the migrated values cleanly.
  check('F: beltTier 7 clamped to 2 on import', sim.state.beltTier === 2, String(sim.state.beltTier));
  check('F: beltTier 7 renders clamped Express tier name',
    ui._el['bus-lane-count'].textContent === '1x Express Transport Belt', ui._el['bus-lane-count'].textContent);
  check('F: busLanes 0 clamped to 1 on import', sim.state.busLanes === 1, String(sim.state.busLanes));
  ui.switchTab('logistics');
  const laneEntry2 = ui._cache.logistics.get('busLane');
  const laneTT2 = laneEntry2 && ui._tooltipMap.get(laneEntry2.btn);
  check('F: busLanes 1 -> tooltip uses base cost (20/15)',
    laneTT2 && laneTT2.costs && laneTT2.costs.ironPlate === 20 && laneTT2.costs.ironGear === 15,
    JSON.stringify(laneTT2 && laneTT2.costs));
  check('F: busLanes 1 -> button shows (1) live lane count',
    laneEntry2 && laneEntry2.countEl.textContent === '(1)', laneEntry2 && laneEntry2.countEl.textContent);
} catch (e) { check('F: junk save renders clean', false, e.stack); }

// =========================================================================
// PHASE G — CSS class audit (classes toggled by ui.js must exist)
// =========================================================================
console.log('--- Phase G: css classes ---');
const css = fs.readFileSync(require('path').join(__dirname, '../public/styles.css'), 'utf8');
for (const cls of ['fp-progress-amber', 'text-main', 'fp-progress-red', 'fp-progress-green', 'fp-slider-muted', 'fp-item-hidden']) {
  check('G: .' + cls + ' defined in styles.css', new RegExp('\\.' + cls + '(?![\\w-])').test(css));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
