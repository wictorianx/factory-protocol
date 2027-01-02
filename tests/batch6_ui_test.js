// batch6_ui_test.js — Batch 6: UI readability overhaul — machine-family
// section headers in building grids.
//
// Covers:
//   0. Family-name parser vs EVERY real BUILDING_DEFS name (hardcoded fact
//      table + exhaustive unclassified-name sweep) + memoization + speed hints.
//   1. Fresh-save render (empty grids, no headers, clean on all 6 tabs).
//   2. Family headers appear only for adjacent runs of 2+ rows; singleton
//      rows keep their full names so a neighboring grid item is never
//      misrepresented as part of that family.
//   3. Full-unlock factory grid: headers at contiguous run starts with correct
//      labels/counts, product short titles, NO reordering (positional
//      identity vs a test-local oracle), tooltips/aria keep full names,
//      false-positive exclusions ("Nuclear Reactor (40 MW)").
//   4. Sub-tab filtered renders (Extraction/Smelting/Crafting/Power).
//   5. Defense / Logistics / Space tabs (singleton rows, multi-run families,
//      end-of-grid runs).
//   6. Zero-layout-shift invariant: fixed 34px rows pinned in CSS + zero
//      reconcile churn (identical DOM node sequence) across a status change
//      WITHIN a family group.
//   7. Hide/show-hidden flow re-runs headers with updated counts.
//   8. 300-tick soak visiting all tabs + garbage scan (no NaN/undefined/...).
//   9. No ID drift (runs tests/id_crosscheck.js as a subprocess).
//
// The patched DOM (node-html-parser) has no layout engine, so "row heights
// are 34px before/after a status change" is verified structurally: (a) the
// CSS source pins .fp-bld-row to height/min-height/max-height 34px (and the
// 20px header cannot touch rows — it is a separate node), and (b) a status
// change within a group produces ZERO structural churn (same node objects in
// the same positions), which is the DOM-level precondition for zero vertical
// shift under fixed heights.
// Harness: node-html-parser patched minimal DOM (same approach as dom_test/edge_test).
const fs = require('fs');
const path = require('path');
const hmp = require('node-html-parser');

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
const HTML_PATH = path.join(__dirname, '../public/index.html');
const CSS_PATH = path.join(__dirname, '../public/styles.css');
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

const BAD = /NaN|undefined|Infinity|null|\[object Object\]/;
const allText = (el) => {
  if (!el) return '';
  let out = el.textContent || '';
  for (const c of el.childNodes || []) {
    if (c && c.nodeType !== 1) out += ' ' + (c.rawText || '');
  }
  return out;
};

// Walk every text node, title attribute and inline style value in the doc.
function collectGarbage(root) {
  const hits = [];
  const walk = (el, pathStr) => {
    for (const node of el.childNodes || []) {
      if (!node) continue;
      if (node.nodeType === 3) {
        const t = node.rawText || '';
        if (BAD.test(t)) hits.push(pathStr + ' text: "' + t.trim().slice(0, 70) + '"');
        continue;
      }
      if (node.nodeType !== 1) continue;
      const id = (node.getAttribute && node.getAttribute('id')) || '';
      const here = pathStr + (id ? '#' + id : '');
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

// =========================================================================
// Test-local oracle for the documented batch-6 rules — written independently
// of ui.js. Phase 0's hardcoded fact table pins the parser semantics; this
// oracle recomputes run structure from LIVE defs order (robust to concurrent
// sim.js edits that preserve names/structure) so the positional grid checks
// never encode a stale row order.
// =========================================================================
const TEST_KNOWN_FAMILIES = new Set([
  'Burner Drill', 'Stone Furnace', 'Steel Furnace', 'Electric Furnace',
  'Electric Drill', 'Chemical Plant', 'Centrifuge'
]);
function oracleParseFamily(name) {
  if (typeof name !== 'string') return null;
  const m = /^(.+?) \((.+)\)$/.exec(name);
  if (!m) return null;
  const family = m[1];
  const product = m[2];
  if (/^[0-9]/.test(product)) return null;             // "40 MW" spec, not a product
  if (/[0-9]$/.test(family) || TEST_KNOWN_FAMILIES.has(family)) return { family, product };
  return null;
}
const oracleHintCache = new Map();
function oracleSpeedHint(family) {
  if (oracleHintCache.has(family)) return oracleHintCache.get(family);
  let hint = null;
  let uniform = null;
  let mixed = false;
  for (const def of Object.values(Sim.BUILDING_DEFS)) {
    const fam = oracleParseFamily(def && def.name);
    if (!fam || fam.family !== family) continue;
    const milli = (def && typeof def.speedMilli === 'number' && Number.isFinite(def.speedMilli))
      ? def.speedMilli : null;
    if (milli === null) { mixed = true; break; }
    if (uniform === null) uniform = milli;
    else if (uniform !== milli) { mixed = true; break; }
  }
  if (!mixed && uniform !== null && uniform !== 1000) {
    hint = `${Number((uniform / 1000).toFixed(2))}×`;
  }
  oracleHintCache.set(family, hint);
  return hint;
}
// Expected interleaved grid items for a visible [{ key, def }] list.
function oracleGridItems(visibleBlds) {
  const famOf = visibleBlds.map(({ def }) => oracleParseFamily(def && def.name));
  const out = [];
  const occ = new Map();
  let i = 0;
  while (i < visibleBlds.length) {
    const f = famOf[i];
    if (!f) {
      out.push({ isHeader: false, key: visibleBlds[i].key, title: visibleBlds[i].def.name });
      i++;
      continue;
    }
    let j = i;
    while (j < visibleBlds.length && famOf[j] && famOf[j].family === f.family) j++;
    const runLen = j - i;
    if (runLen >= 2) {
      const o = occ.get(f.family) || 0;
      occ.set(f.family, o + 1);
      const hint = oracleSpeedHint(f.family);
      const meta = [];
      if (runLen >= 2) meta.push(`×${runLen}`);
      if (hint) meta.push(hint);
      out.push({ isHeader: true, key: `hdr:${f.family}::${o}`, label: f.family, meta: meta.join(' · ') });
    }
    for (let k = i; k < j; k++) {
      out.push({
        isHeader: false,
        key: visibleBlds[k].key,
        title: runLen >= 2 ? famOf[k].product : visibleBlds[k].def.name
      });
    }
    i = j;
  }
  return out;
}

// Positional identity: every DOM child is exactly the expected (header|row)
// cache node, with the expected label/meta/title text. Also proves no
// reordering (rows sit at the getUnlockedBuildings positions, headers
// interleaved).
function assertGridMatchesOracle(checkFn, label, grid, rowCache, headerCache, visibleBlds) {
  const expected = oracleGridItems(visibleBlds);
  const children = grid.children;
  if (children.length !== expected.length) {
    checkFn(`${label}: grid child count`, false,
      `${children.length} DOM children vs ${expected.length} expected`);
    return;
  }
  let bad = null;
  for (let i = 0; i < expected.length && !bad; i++) {
    const exp = expected[i];
    if (exp.isHeader) {
      const entry = headerCache.get(exp.key);
      if (!entry) { bad = `child[${i}]: expected header ${exp.key} (missing from cache)`; continue; }
      if (children[i] !== entry.el) { bad = `child[${i}]: expected header ${exp.key} at DOM position`; continue; }
      if (entry.labelEl.textContent !== exp.label) { bad = `header ${exp.key} label "${entry.labelEl.textContent}" != "${exp.label}"`; continue; }
      if (entry.metaEl.textContent !== exp.meta) { bad = `header ${exp.key} meta "${entry.metaEl.textContent}" != "${exp.meta}"`; continue; }
    } else {
      const entry = rowCache.get(exp.key);
      if (!entry) { bad = `child[${i}]: expected row ${exp.key} (missing from cache)`; continue; }
      if (children[i] !== entry.el) { bad = `child[${i}]: expected row ${exp.key} at DOM position`; continue; }
      if (entry.nameEl.textContent !== exp.title) { bad = `row ${exp.key} title "${entry.nameEl.textContent}" != "${exp.title}"`; continue; }
    }
  }
  checkFn(`${label}: grid matches oracle (order + headers + titles)`, !bad, bad || '');
}

// Every header node in the DOM must sit above exactly its labeled run: the
// contiguous rows after it whose building shares the header's family (a run
// is usually followed by rows of OTHER families/non-family buildings, so the
// count is family-scoped, not "rows until a non-row"). Run length = the "×N"
// meta; each header therefore has at least two family rows above the next
// separator.
function checkHeaderRunLengths(checkFn, label, gridEl, rowCache, headerCache) {
  const keyOfEl = new Map();
  for (const [key, entry] of rowCache.entries()) keyOfEl.set(entry.el, key);
  const kids = gridEl.children;
  let bad = null;
  for (let i = 0; i < kids.length && !bad; i++) {
    const cls = kids[i].getAttribute('class') || '';
    if (!cls.includes('fp-bld-header')) continue;
    let hKey = null;
    for (const [k, e] of headerCache.entries()) {
      if (e.el === kids[i]) { hKey = k; break; }
    }
    if (!hKey) { bad = `header DOM node at ${i} not found in cache`; break; }
    const fam = hKey.slice(4, hKey.lastIndexOf('::')); // hdr:<family>::<runIdx>
    const meta = headerCache.get(hKey).metaEl.textContent;
    const m = meta.match(/^×(\d+)/);
    const expectedLen = m ? parseInt(m[1], 10) : 1;
    let rows = 0;
    for (let j = i + 1; j < kids.length; j++) {
      const c2 = kids[j].getAttribute('class') || '';
      if (!c2.includes('fp-bld-row')) break;
      const bKey = keyOfEl.get(kids[j]);
      const bDef = bKey ? Sim.BUILDING_DEFS[bKey] : null;
      const bFam = bDef ? oracleParseFamily(bDef.name) : null;
      if (!bFam || bFam.family !== fam) break;
      rows++;
    }
    if (rows !== expectedLen) bad = `header ${hKey} (meta "${meta || 'empty'}") run = ${rows} rows, expected ${expectedLen}`;
  }
  checkFn(`${label}: every header's run has exactly its labeled length`, !bad, bad || '');
}

const sim = new Sim.FactorySimulation(null);
const st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }

// =========================================================================
// PHASE 0 — family parser vs every real BUILDING_DEFS name
// =========================================================================
console.log('--- Phase 0: family parsing (all real defs) ---');

// Hardcoded fact table: EVERY current building key -> [family, product] or
// listed as non-family. A new/renamed def that lands unclassified FAILS here
// (names are contract) — update this table consciously when defs change.
const FAMILY_FACTS = {
  burnerIronDrill: ['Burner Drill', 'Iron'],
  burnerCoalDrill: ['Burner Drill', 'Coal'],
  burnerCopperDrill: ['Burner Drill', 'Copper'],
  burnerStoneDrill: ['Burner Drill', 'Stone'],
  stoneFurnaceIron: ['Stone Furnace', 'Iron'],
  stoneFurnaceCopper: ['Stone Furnace', 'Copper'],
  stoneFurnaceBrick: ['Stone Furnace', 'Brick'],
  stoneFurnaceSteel: ['Stone Furnace', 'Steel'],
  steelFurnaceIron: ['Steel Furnace', 'Iron'],
  steelFurnaceCopper: ['Steel Furnace', 'Copper'],
  steelFurnaceBrick: ['Steel Furnace', 'Brick'],
  steelFurnaceSteel: ['Steel Furnace', 'Steel'],
  electricFurnaceIron: ['Electric Furnace', 'Iron'],
  electricFurnaceCopper: ['Electric Furnace', 'Copper'],
  electricFurnaceBrick: ['Electric Furnace', 'Brick'],
  electricFurnaceSteel: ['Electric Furnace', 'Steel'],
  assemblerGear: ['Assembler 1', 'Iron Gear'],
  assemblerPipe: ['Assembler 1', 'Pipe'],
  assemblerCable: ['Assembler 1', 'Copper Cable'],
  assemblerCircuit: ['Assembler 1', 'Green Circuit'],
  assemblerRedSci: ['Assembler 1', 'Red Science'],
  assemblerGreenSci: ['Assembler 1', 'Green Science'],
  assemblerGear2: ['Assembler 2', 'Iron Gear'],
  assemblerPipe2: ['Assembler 2', 'Pipe'],
  assemblerCable2: ['Assembler 2', 'Copper Cable'],
  assemblerCircuit2: ['Assembler 2', 'Green Circuit'],
  assemblerRedSci2: ['Assembler 2', 'Red Science'],
  assemblerGreenSci2: ['Assembler 2', 'Green Science'],
  assemblerRedCircuit: ['Assembler 2', 'Red Circuit'],
  assemblerEngine: ['Assembler 2', 'Engine Unit'],
  assemblerBlueSci: ['Assembler 2', 'Blue Science'],
  assemblerBlueCircuit: ['Assembler 2', 'Blue Circuit'],
  assemblerLDS: ['Assembler 2', 'Low Density Str.'],
  assemblerPurpleSci: ['Assembler 2', 'Purple Science'],
  assemblerYellowSci: ['Assembler 2', 'Yellow Science'],
  electricIronDrill: ['Electric Drill', 'Iron'],
  electricCopperDrill: ['Electric Drill', 'Copper'],
  electricCoalDrill: ['Electric Drill', 'Coal'],
  electricStoneDrill: ['Electric Drill', 'Stone'],
  electricUraniumDrill: ['Electric Drill', 'Uranium'],
  chemPlastic: ['Chemical Plant', 'Plastic'],
  chemSulfur: ['Chemical Plant', 'Sulfur'],
  chemBattery: ['Chemical Plant', 'Battery'],
  centrifuge: ['Centrifuge', 'Fuel Cell'],
  assemblerAmmo: ['Assembler 1', 'Firearm Mag'],
  assemblerAmmo2: ['Assembler 2', 'Firearm Mag'],
  assemblerPiercingAmmo: ['Assembler 2', 'Piercing Mag'],
  assemblerCannonShell: ['Assembler 2', 'Cannon Shell'],
  assemblerMetallurgicSci: ['Assembler 2', 'Metallurgic Sci'],
  assemblerSuperconductor: ['Assembler 2', 'Superconductor'],
  assemblerElectromagneticSci: ['Assembler 2', 'Electromagnetic Sci'],
  assemblerAgriculturalSci: ['Assembler 2', 'Agricultural Sci'],
  assemblerCryogenicSci: ['Assembler 2', 'Cryogenic Sci']
};
const NON_FAMILY_KEYS = [
  'steamPowerUnit', 'lab', 'pumpjack', 'rocketSilo', 'solarPanel', 'accumulator',
  'nuclearReactor', 'ironChest', 'steelWarehouse', 'storageTank',
  'radar', 'scrubber', 'requesterStation', 'cargoTrain', 'trainDepot',
  'busLane', 'busUpgrade', 'busUpgrade2',
  'gunTurret', 'laserTurret', 'artilleryTurret', 'stoneWall', 'steelWall',
  'spacePlatformHub', 'asteroidCollector', 'spaceLab', 'asteroidCrusher',
  'bigMiningDrill', 'foundry', 'scrapCollector', 'recycler', 'yumakoHarvester',
  'biochamber', 'lithiumExtractor', 'cryogenicPlant', 'fusionReactor'
];

let parseBad = null;
let unclassified = [];
const parsedNames = new Set();
for (const [key, def] of Object.entries(Sim.BUILDING_DEFS)) {
  const got = ui._parseBuildingFamily(def.name);
  if (FAMILY_FACTS[key]) {
    const [fam, prod] = FAMILY_FACTS[key];
    if (!got) { parseBad = `${key} "${def.name}": expected family "${fam}", got null`; break; }
    if (got.family !== fam || got.product !== prod) {
      parseBad = `${key} "${def.name}": got ${JSON.stringify(got)}, expected {family:"${fam}", product:"${prod}"}`;
      break;
    }
    if (def.name !== `${fam} (${prod})`) { parseBad = `${key}: name does not round-trip from family+product`; break; }
    parsedNames.add(def.name);
  } else if (NON_FAMILY_KEYS.includes(key)) {
    if (got !== null) { parseBad = `${key} "${def.name}": expected NO family, got ${JSON.stringify(got)}`; break; }
  } else {
    unclassified.push(`${key} ("${def.name}")`);
  }
}
check('every BUILDING_DEFS name classified by the fact table', unclassified.length === 0, unclassified.join(', '));
check('fact table has 53 family + 36 non-family = all 89 defs',
  Object.keys(FAMILY_FACTS).length === 53 && NON_FAMILY_KEYS.length === 36 &&
  Object.keys(Sim.BUILDING_DEFS).length === 89,
  `facts=${Object.keys(FAMILY_FACTS).length} non=${NON_FAMILY_KEYS.length} defs=${Object.keys(Sim.BUILDING_DEFS).length}`);
check('all family names parse to the documented family+product', !parseBad, parseBad || '');
check('fact table covers every def (no stale keys)',
  Object.keys(FAMILY_FACTS).every(k => Sim.BUILDING_DEFS[k]) &&
  NON_FAMILY_KEYS.every(k => Sim.BUILDING_DEFS[k]));

// Known false positive: "Nuclear Reactor (40 MW)" is a spec, not a product.
check('"Nuclear Reactor (40 MW)" is NOT grouped (spec parenthetical)',
  ui._parseBuildingFamily('Nuclear Reactor (40 MW)') === null);
check('"Boiler + 2 Steam Engines" is NOT grouped (no parenthetical)',
  ui._parseBuildingFamily('Boiler + 2 Steam Engines') === null);
// Non-parenthetical single words never group.
check('plain names never group', ['Lab', 'Pumpjack', 'Radar', 'Foundry', 'Recycler', 'Biochamber']
  .every(n => ui._parseBuildingFamily(n) === null));

// Exhaustive rule sweep over every def name.
let sweepBad = null;
for (const def of Object.values(Sim.BUILDING_DEFS)) {
  const got = ui._parseBuildingFamily(def.name);
  if (!got) continue;
  const okShape = got.family.length > 0 && got.product.length > 0
    && !/^[0-9]/.test(got.product)
    && (/[0-9]$/.test(got.family) || TEST_KNOWN_FAMILIES.has(got.family))
    && def.name === `${got.family} (${got.product})`;
  if (!okShape) { sweepBad = `"${def.name}" -> ${JSON.stringify(got)}`; break; }
}
check('every parsed name satisfies the documented rule (digit-suffix OR known family, non-spec product)', !sweepBad, sweepBad || '');

// Memoization: parse-once-per-def (same object identity on repeat calls,
// cache size frozen at the unique-name count).
const memoA = ui._parseBuildingFamily('Assembler 1 (Iron Gear)');
const memoB = ui._parseBuildingFamily('Assembler 1 (Iron Gear)');
check('parse results are memoized (identity-stable)', memoA === memoB && !!memoA);
const cacheSizeAfterAll = ui._familyParseCache.size;
for (const def of Object.values(Sim.BUILDING_DEFS)) ui._parseBuildingFamily(def.name);
check('parse cache holds every unique def name and stops growing',
  ui._familyParseCache.size === cacheSizeAfterAll && cacheSizeAfterAll >= 53,
  String(ui._familyParseCache.size));

// Speed hints (read-only from BUILDING_DEFS; values documented in progress.md).
check('Assembler 1 hint 0.5×', ui._getFamilySpeedHint('Assembler 1') === '0.5×', String(ui._getFamilySpeedHint('Assembler 1')));
check('Assembler 2 hint 0.75×', ui._getFamilySpeedHint('Assembler 2') === '0.75×', String(ui._getFamilySpeedHint('Assembler 2')));
check('Steel/Electric Furnace hint 2×',
  ui._getFamilySpeedHint('Steel Furnace') === '2×' && ui._getFamilySpeedHint('Electric Furnace') === '2×');
check('1× families get no hint (Stone Furnace, Chemical Plant, Centrifuge)',
  ui._getFamilySpeedHint('Stone Furnace') === null && ui._getFamilySpeedHint('Chemical Plant') === null && ui._getFamilySpeedHint('Centrifuge') === null);
check('speed-less families get no hint (Burner/Electric Drill)',
  ui._getFamilySpeedHint('Burner Drill') === null && ui._getFamilySpeedHint('Electric Drill') === null);
let hintShapeBad = null;
for (const fam of ['Assembler 1', 'Assembler 2', 'Burner Drill', 'Stone Furnace', 'Steel Furnace', 'Electric Furnace', 'Electric Drill', 'Chemical Plant', 'Centrifuge']) {
  const h = ui._getFamilySpeedHint(fam);
  if (h !== null && !/^\d+(\.\d+)?×$/.test(h)) { hintShapeBad = `${fam}: "${h}"`; break; }
}
check('every hint is null or a clean "N×" string', !hintShapeBad, hintShapeBad || '');
check('speed hints memoized', ui._getFamilySpeedHint('Assembler 2') === ui._getFamilySpeedHint('Assembler 2'));

// =========================================================================
// PHASE 1 — fresh save (nothing unlocked, all tabs clean)
// =========================================================================
console.log('\n--- Phase 1: fresh save ---');
try { ui.render(); check('A: initial render() clean', true); }
catch (e) { check('A: initial render() clean', false, e.message); process.exit(1); }

check('A: factory grid empty (nothing unlocked)', ui._cache.buildings.size === 0, String(ui._cache.buildings.size));
check('A: no headers on fresh save', ui._cache.buildingHeaders.size === 0);
check('A: buildings-grid has no DOM children', ui._el['buildings-grid'].children.length === 0);

let freshErr = null;
try { for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) ui.switchTab(t); }
catch (e) { freshErr = e; }
check('A: all 6 tabs render on fresh save', !freshErr, freshErr && freshErr.message);
// busLane is ALWAYS unlocked by getUnlockedBuildings — the only fresh-save
// row; it has no family, so every grid stays headerless.
check('A: logistics grid = busLane only; defense/space empty; all headerless',
  ui._cache.logistics.size === 1 && ui._cache.logistics.has('busLane') &&
  ui._cache.logisticsHeaders.size === 0 &&
  ui._cache.defense.size === 0 && ui._cache.defenseHeaders.size === 0 &&
  ui._cache.space.size === 0 && ui._cache.spaceHeaders.size === 0,
  `log=${ui._cache.logistics.size} def=${ui._cache.defense.size} space=${ui._cache.space.size}`);
let hits = collectGarbage(doc);
check('A: no NaN/undefined garbage (fresh, all tabs)', hits.length === 0, hits.slice(0, 5).join(' | '));

// =========================================================================
// PHASE 2 — singleton rows stay ungrouped (early game)
// =========================================================================
// Rule: only a contiguous run with at least two family members gets a header.
// Scenario uses the two burner drills: they are adjacent in BUILDING_DEFS
// order and share the `ironPlate >= 1` unlock gate (discovered.copperPlate
// would drag burnerCopperDrill in between and split the run — avoided).
console.log('\n--- Phase 2: singleton rows stay ungrouped ---');
ui.switchTab('factory');
st.discovered.ironPlate = true;   // unlocks Stone Furnace (Iron) only
ui.render();
check('B: lone family row renders with FULL name (no header chrome)',
  ui._cache.buildings.size === 1 && ui._cache.buildingHeaders.size === 0 &&
  ui._cache.buildings.get('stoneFurnaceIron').nameEl.textContent === 'Stone Furnace (Iron)',
  `rows=${ui._cache.buildings.size} hdrs=${ui._cache.buildingHeaders.size}`);
check('B: grid DOM = 1 row, no header node',
  ui._el['buildings-grid'].children.length === 1 &&
  (ui._el['buildings-grid'].children[0].getAttribute('class') || '').includes('fp-bld-row'));

st.resources.ironPlate = 1;       // unlocks Burner Drill (Iron) + (Coal) — a contiguous 2-run
ui.render();
const bHdr = ui._cache.buildingHeaders.get('hdr:Burner Drill::0');
check('B: header appears once the family has 2 members',
  !!bHdr && bHdr.labelEl.textContent === 'Burner Drill' && bHdr.metaEl.textContent === '×2',
  bHdr && `${bHdr.labelEl.textContent} / ${bHdr.metaEl.textContent}`);
check('B: run rows shorten to products',
  ui._cache.buildings.get('burnerIronDrill').nameEl.textContent === 'Iron' &&
  ui._cache.buildings.get('burnerCoalDrill').nameEl.textContent === 'Coal');
check('B: the lone suppressed row keeps its FULL name next to the run',
  ui._cache.buildings.get('stoneFurnaceIron').nameEl.textContent === 'Stone Furnace (Iron)' &&
  ui._cache.buildingHeaders.size === 1,
  `rows=${ui._cache.buildings.size} hdrs=${ui._cache.buildingHeaders.size}`);
check('B: DOM order = [hdr, Iron, Coal, full-name lone row] (defs order kept)',
  ui._el['buildings-grid'].children.length === 4 &&
  ui._el['buildings-grid'].children[0] === bHdr.el &&
  ui._el['buildings-grid'].children[1] === ui._cache.buildings.get('burnerIronDrill').el &&
  ui._el['buildings-grid'].children[2] === ui._cache.buildings.get('burnerCoalDrill').el &&
  ui._el['buildings-grid'].children[3] === ui._cache.buildings.get('stoneFurnaceIron').el);
// Tooltip + aria keep the FULL name even for shortened rows.
const bTT = ui._tooltipMap.get(ui._cache.buildings.get('burnerIronDrill').btn);
check('B: tooltip keeps the full original name', bTT && /^Burner Drill \(Iron\)/.test(bTT.title), bTT && bTT.title);
check('B: buy button aria-label keeps the full name',
  ui._cache.buildings.get('burnerIronDrill').btn.getAttribute('aria-label') === 'Burner Drill (Iron)');

// A boiler unlocks beside the copper furnace. Neither isolated furnace should
// receive a family header that visually appears to include the boiler.
st.buildings.stoneFurnaceCopper = 1;
st.activeBuildings.stoneFurnaceCopper = 1;
st.buildings.stoneFurnaceIron = 1;
st.activeBuildings.stoneFurnaceIron = 1;
Object.assign(st.resources, { stone: 10, ironGear: 20, pipe: 20, ironPlate: 30 });
ui.render();
const boilerRow = ui._cache.buildings.get('steamPowerUnit');
check('B: boiler unlocks after both stone furnaces are owned', !!boilerRow);
check('B: isolated stone furnaces keep full names without misleading headers',
  ui._cache.buildings.get('stoneFurnaceIron').nameEl.textContent === 'Stone Furnace (Iron)' &&
  ui._cache.buildings.get('stoneFurnaceCopper').nameEl.textContent === 'Stone Furnace (Copper)' &&
  !ui._cache.buildingHeaders.has('hdr:Stone Furnace::0'),
  [...ui._cache.buildingHeaders.keys()].join(', '));
if (boilerRow) boilerRow.btn.fire('click');
check('B: building the boiler updates its owned count and active slider',
  !!boilerRow &&
  sim.state.buildings.steamPowerUnit === 1 &&
  ui._cache.buildings.get('steamPowerUnit').countEl.textContent === '(1)' &&
  !ui._cache.buildings.get('steamPowerUnit').slider.classList.contains('hidden'));

// =========================================================================
// PHASE 3 — full unlock: factory grid headers, order, titles, tooltips
// =========================================================================
console.log('\n--- Phase 3: full-unlock factory grid ---');
for (const k of Object.keys(Sim.TECH_DEFS)) st.tech[k] = true;
for (const k of Object.keys(Sim.BUILDING_DEFS)) {
  if (k === 'busLane' || k === 'busUpgrade' || k === 'busUpgrade2') continue;
  st.buildings[k] = 5;
  st.activeBuildings[k] = 5;
}
st.beltTier = 2;
st.busLanes = 4;
ui.switchTab('factory');
ui.switchFactorySubTab('all');

const unlockedFactory = sim.getUnlockedBuildings('factory');
check('C: 52 factory buildings unlocked at max', unlockedFactory.length === 52, String(unlockedFactory.length));
check('C: row cache stays rows-only (size == unlocked count)',
  ui._cache.buildings.size === unlockedFactory.length,
  `${ui._cache.buildings.size}/${unlockedFactory.length}`);
assertGridMatchesOracle(check, 'C: factory/all', ui._el['buildings-grid'],
  ui._cache.buildings, ui._cache.buildingHeaders, unlockedFactory);

// Hardcoded structural anchors (independent of the oracle).
const hdrKeys = [...ui._cache.buildingHeaders.keys()];
check('C: header keys use the hdr:<family>::<runIdx> shape', hdrKeys.length > 0 && hdrKeys.every(k => /^hdr:.+::\d+$/.test(k)), hdrKeys.join(', '));
const hdrFamilies = new Set(hdrKeys.map(k => k.slice(4, k.lastIndexOf('::'))));
check('C: only families with adjacent runs get headers',
  ['Burner Drill', 'Stone Furnace', 'Steel Furnace', 'Electric Furnace', 'Assembler 1', 'Assembler 2', 'Electric Drill', 'Chemical Plant']
    .every(f => hdrFamilies.has(f)) && hdrFamilies.size === 8,
  [...hdrFamilies].join(', '));
check('C: "Nuclear Reactor (40 MW)" row keeps its full name, never grouped',
  ui._cache.buildings.get('nuclearReactor').nameEl.textContent === 'Nuclear Reactor (40 MW)' &&
  !hdrKeys.some(k => k.includes('Nuclear Reactor')));
const am2Count = unlockedFactory.filter(({ def }) => /^Assembler 2 \(/.test(def.name)).length;
const am1Count = unlockedFactory.filter(({ def }) => /^Assembler 1 \(/.test(def.name)).length;
check('C: Assembler 1 has 5 factory rows, Assembler 2 has 12', am1Count === 5 && am2Count === 12, `AM1=${am1Count} AM2=${am2Count}`);

// No reordering: row cache keys appear in the DOM in getUnlockedBuildings order.
{
  const rowKeys = unlockedFactory.map(({ key }) => key);
  let orderBad = null;
  let lastIdx = -1;
  for (const key of rowKeys) {
    const el = ui._cache.buildings.get(key).el;
    const idx = ui._el['buildings-grid'].children.indexOf(el);
    if (idx < 0) { orderBad = `${key} missing from DOM`; break; }
    if (idx < lastIdx) { orderBad = `${key} out of order (${idx} < ${lastIdx})`; break; }
    lastIdx = idx;
  }
  check('C: rows keep getUnlockedBuildings order (headers interleaved, no re-sort)', !orderBad, orderBad || '');
}

checkHeaderRunLengths(check, 'C: factory/all', ui._el['buildings-grid'], ui._cache.buildings, ui._cache.buildingHeaders);

// Tooltip + aria keep full names for grouped rows.
{
  const gearEntry = ui._cache.buildings.get('assemblerGear');
  const tt = ui._tooltipMap.get(gearEntry.btn);
  check('C: grouped row shows product title', gearEntry.nameEl.textContent === 'Iron Gear', gearEntry.nameEl.textContent);
  check('C: tooltip keeps FULL name + count', tt && tt.title === 'Assembler 1 (Iron Gear) (5)', tt && tt.title);
  check('C: tooltip keeps the def desc', tt && tt.desc === Sim.BUILDING_DEFS.assemblerGear.desc);
  check('C: buy button aria-label keeps FULL name', gearEntry.btn.getAttribute('aria-label') === 'Assembler 1 (Iron Gear)');
  const nukeTT = ui._tooltipMap.get(ui._cache.buildings.get('nuclearReactor').btn);
  check('C: non-family tooltip unchanged', nukeTT && nukeTT.title === 'Nuclear Reactor (40 MW) (5)', nukeTT && nukeTT.title);
}

// Re-render with no state change -> zero churn, stable header keys.
{
  const before = ui._el['buildings-grid'].children.slice();
  ui.render();
  const after = ui._el['buildings-grid'].children;
  check('C: idempotent re-render keeps every DOM node identity',
    before.length === after.length && before.every((n, i) => n === after[i]));
}

// =========================================================================
// PHASE 4 — sub-tab filtered renders
// =========================================================================
console.log('\n--- Phase 4: sub-tab filters ---');
function visibleFactory() {
  return sim.getUnlockedBuildings('factory').filter(({ key, def }) =>
    (ui.factorySubTab === 'all' || def.cat === ui.factorySubTab) &&
    (ui.showHidden || !st.hiddenBuildings[key]));
}

ui.switchFactorySubTab('smelt');
{
  const vis = visibleFactory();
  check('D: smelt view = 12 furnace rows', vis.length === 12, String(vis.length));
  assertGridMatchesOracle(check, 'D: factory/smelt', ui._el['buildings-grid'],
    ui._cache.buildings, ui._cache.buildingHeaders, vis);
  check('D: smelt view shows only furnace families',
    ui._cache.buildingHeaders.size === 3 &&
    ['hdr:Stone Furnace::0', 'hdr:Steel Furnace::0', 'hdr:Electric Furnace::0'].every(k => ui._cache.buildingHeaders.has(k)),
    [...ui._cache.buildingHeaders.keys()].join(', '));
}

ui.switchFactorySubTab('extract');
{
  const vis = visibleFactory();
  check('D: extract view = 10 rows (4 burner + 5 electric drills + pumpjack)', vis.length === 10, String(vis.length));
  assertGridMatchesOracle(check, 'D: factory/extract', ui._el['buildings-grid'],
    ui._cache.buildings, ui._cache.buildingHeaders, vis);
  check('D: extract view shows Burner + Electric Drill families only',
    ui._cache.buildingHeaders.size === 2 &&
    ui._cache.buildingHeaders.get('hdr:Burner Drill::0').labelEl.textContent === 'Burner Drill' &&
    ui._cache.buildingHeaders.get('hdr:Electric Drill::0').labelEl.textContent === 'Electric Drill',
    [...ui._cache.buildingHeaders.keys()].join(', '));
  check('D: Pumpjack stays a full-name ungrouped row',
    ui._cache.buildings.get('pumpjack').nameEl.textContent === 'Pumpjack');
}

ui.switchFactorySubTab('craft');
{
  const vis = visibleFactory();
  check('D: craft view = 23 rows', vis.length === 23, String(vis.length));
  assertGridMatchesOracle(check, 'D: factory/craft', ui._el['buildings-grid'],
    ui._cache.buildings, ui._cache.buildingHeaders, vis);
  check('D: craft view headers = grouped AM1, AM2×2 runs, and Chem',
    ui._cache.buildingHeaders.size === 4 &&
    ['hdr:Assembler 1::0', 'hdr:Assembler 2::0', 'hdr:Chemical Plant::0', 'hdr:Assembler 2::1']
      .every(k => ui._cache.buildingHeaders.has(k)),
    [...ui._cache.buildingHeaders.keys()].join(', '));
}

ui.switchFactorySubTab('power');
{
  const vis = visibleFactory();
  check('D: power view = 7 rows, zero families -> zero headers', vis.length === 7 && ui._cache.buildingHeaders.size === 0,
    `rows=${vis.length} hdrs=${ui._cache.buildingHeaders.size}`);
  assertGridMatchesOracle(check, 'D: factory/power', ui._el['buildings-grid'],
    ui._cache.buildings, ui._cache.buildingHeaders, vis);
  check('D: stale header NODES removed from DOM when filter drops all families',
    ui._el['buildings-grid'].children.every(c => (c.getAttribute('class') || '').includes('fp-bld-row')) &&
    ui._el['buildings-grid'].children.length === 7);
  check('D: power rows all keep full names',
    ['steamPowerUnit', 'solarPanel', 'accumulator', 'nuclearReactor', 'ironChest', 'steelWarehouse', 'storageTank']
      .every(k => ui._cache.buildings.get(k).nameEl.textContent === Sim.BUILDING_DEFS[k].name));
}
ui.switchFactorySubTab('all');

// =========================================================================
// PHASE 5 — defense / logistics / space tabs
// =========================================================================
console.log('\n--- Phase 5: other tab grids ---');

ui.switchTab('defense');
{
  const vis = sim.getUnlockedBuildings('defense');
  check('E: defense = 9 rows', vis.length === 9, String(vis.length));
  assertGridMatchesOracle(check, 'E: defense', ui._el['defense-grid'],
    ui._cache.defense, ui._cache.defenseHeaders, vis);
  // Singleton assembler rows stay full-name; the Assembler 2 run still gets a
  // header because it has adjacent members.
  const a1 = ui._cache.defenseHeaders.get('hdr:Assembler 1::0');
  const a2 = ui._cache.defenseHeaders.get('hdr:Assembler 2::0');
  check('E: single-member Assembler 1 stays a full-name row without a header',
    !a1 && ui._cache.defense.get('assemblerAmmo').nameEl.textContent === 'Assembler 1 (Firearm Mag)');
  check('E: Assembler 2 defense run ×3 with 0.75× hint',
    !!a2 && a2.labelEl.textContent === 'Assembler 2' && a2.metaEl.textContent === '×3 · 0.75×',
    a2 && `${a2.labelEl.textContent} / ${a2.metaEl.textContent}`);
  check('E: singleton ammo stays full-name; grouped Assembler 2 ammo shortens',
    ui._cache.defense.get('assemblerAmmo').nameEl.textContent === 'Assembler 1 (Firearm Mag)' &&
    ui._cache.defense.get('assemblerPiercingAmmo').nameEl.textContent === 'Piercing Mag' &&
    ui._cache.defense.get('assemblerCannonShell').nameEl.textContent === 'Cannon Shell');
  check('E: turrets/walls stay full names, no headers around them',
    ['gunTurret', 'laserTurret', 'artilleryTurret', 'stoneWall', 'steelWall']
      .every(k => ui._cache.defense.get(k).nameEl.textContent === Sim.BUILDING_DEFS[k].name) &&
    ui._cache.defenseHeaders.size === 1);
  checkHeaderRunLengths(check, 'E: defense', ui._el['defense-grid'], ui._cache.defense, ui._cache.defenseHeaders);
}

ui.switchTab('logistics');
{
  const vis = sim.getUnlockedBuildings('logistics');
  check('E: logistics = 10 rows', vis.length === 10, String(vis.length));
  assertGridMatchesOracle(check, 'E: logistics', ui._el['logistics-grid'],
    ui._cache.logistics, ui._cache.logisticsHeaders, vis);
  // Single-member runs stay full-name rows even on larger tabs.
  const l1 = ui._cache.logisticsHeaders.get('hdr:Assembler 1::0');
  const l2 = ui._cache.logisticsHeaders.get('hdr:Assembler 2::0');
  check('E: logistics singleton assembler rows stay ungrouped',
    !l1 && !l2 &&
    ui._cache.logistics.get('assemblerGreenSci').nameEl.textContent === 'Assembler 1 (Green Science)' &&
    ui._cache.logistics.get('assemblerGreenSci2').nameEl.textContent === 'Assembler 2 (Green Science)',
    `${l1 && l1.metaEl.textContent} / ${l2 && l2.metaEl.textContent}`);
  check('E: radar/scrubber/requester/trains/bus rows stay full names',
    ['radar', 'scrubber', 'requesterStation', 'cargoTrain', 'trainDepot', 'busLane', 'busUpgrade', 'busUpgrade2']
      .every(k => ui._cache.logistics.get(k).nameEl.textContent === Sim.BUILDING_DEFS[k].name));
  checkHeaderRunLengths(check, 'E: logistics', ui._el['logistics-grid'], ui._cache.logistics, ui._cache.logisticsHeaders);
}

ui.switchTab('space');
{
  const vis = sim.getUnlockedBuildings('space');
  check('E: space = 18 rows', vis.length === 18, String(vis.length));
  assertGridMatchesOracle(check, 'E: space', ui._el['space-grid'],
    ui._cache.space, ui._cache.spaceHeaders, vis);
  // Assembler 2 forms 4 separate runs here. Only Superconductor +
  // Electromagnetic Sci are adjacent, so only that pair gets a header.
  check('E: only the adjacent Assembler 2 pair gets a header',
    ui._cache.spaceHeaders.size === 1 &&
    ui._cache.spaceHeaders.has('hdr:Assembler 2::0'),
    [...ui._cache.spaceHeaders.keys()].join(', '));
  check('E: grouped Assembler 2 pair shows its count and speed hint',
    ui._cache.spaceHeaders.get('hdr:Assembler 2::0').metaEl.textContent === '×2 · 0.75×',
    ui._cache.spaceHeaders.get('hdr:Assembler 2::0').metaEl.textContent);
  check('E: adjacent Assembler 2 buildings share one ×2 run',
    ui._cache.space.get('assemblerSuperconductor').nameEl.textContent === 'Superconductor' &&
    ui._cache.space.get('assemblerElectromagneticSci').nameEl.textContent === 'Electromagnetic Sci');
  checkHeaderRunLengths(check, 'E: space', ui._el['space-grid'], ui._cache.space, ui._cache.spaceHeaders);
  check('E: space planet buildings stay full names',
    ['bigMiningDrill', 'foundry', 'scrapCollector', 'recycler', 'yumakoHarvester', 'biochamber', 'lithiumExtractor', 'cryogenicPlant', 'fusionReactor']
      .every(k => ui._cache.space.get(k).nameEl.textContent === Sim.BUILDING_DEFS[k].name));
  check('E: singleton end-of-grid Assembler 2 row keeps its full name',
    ui._cache.space.get('assemblerCryogenicSci').nameEl.textContent === 'Assembler 2 (Cryogenic Sci)');
}

// =========================================================================
// PHASE 6 — zero-layout-shift invariant (34px rows + zero churn on status change)
// =========================================================================
console.log('\n--- Phase 6: zero-shift invariant ---');
{
  // (a) CSS pins: rows fixed 34px; headers are separate 20px nodes.
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const rowBlock = css.match(/\.fp-bld-row\s*\{[^}]*\}/);
  check('F: .fp-bld-row pinned to 34px (height/min/max)',
    !!rowBlock && /height:\s*34px/.test(rowBlock[0]) && /min-height:\s*34px/.test(rowBlock[0]) && /max-height:\s*34px/.test(rowBlock[0]),
    rowBlock && rowBlock[0].replace(/\s+/g, ' ').slice(0, 120));
  const hdrBlock = css.match(/\.fp-bld-header\s*\{[^}]*\}/);
  check('F: .fp-bld-header is a separate 20px full-span node',
    !!hdrBlock && /height:\s*20px/.test(hdrBlock[0]) && /min-height:\s*20px/.test(hdrBlock[0]) && /grid-column:\s*1 \/ -1/.test(hdrBlock[0]));
  check('F: header sub-elements styled',
    /\.fp-bld-header-label\s*\{/.test(css) && /\.fp-bld-header-meta\s*\{/.test(css));
}

ui.switchTab('factory');
ui.switchFactorySubTab('all');
{
  // (b) Structural zero-churn: a status change WITHIN the Assembler 1 group
  // must not insert/remove/move any DOM node (fixed heights + identical node
  // sequence = zero vertical shift). The flip is driven through
  // st.activeBuildings (read directly by getActiveBuildingCount -> the 'off'
  // status), so it is deterministic without stepping the sim.
  ui.render();
  const grid = ui._el['buildings-grid'];
  const gearEntry = ui._cache.buildings.get('assemblerGear');
  const before = grid.children.slice();
  const labelBefore = gearEntry.sliderLabel.textContent;
  const mutedBefore = gearEntry.slider.classList.contains('fp-slider-muted');
  const hdrBefore = grid.children.filter(c => (c.getAttribute('class') || '').includes('fp-bld-header')).length;

  st.activeBuildings.assemblerGear = 0;   // -> status 'off' (muted), fill 0%
  ui.render();
  const after = grid.children;
  const labelAfter = gearEntry.sliderLabel.textContent;

  check('F: status change within group actually happened (slider text flipped)',
    labelBefore !== labelAfter && /off/.test(labelAfter),
    JSON.stringify({ before: labelBefore, after: labelAfter }));
  check('F: muted tone applied to the flipped row', gearEntry.slider.classList.contains('fp-slider-muted') && !mutedBefore);
  check('F: zero structural churn across the status change (same nodes, same positions)',
    before.length === after.length && before.every((n, i) => n === after[i]),
    `${before.length} vs ${after.length} children`);
  check('F: header count unchanged by the status change', hdrBefore === after.filter(c => (c.getAttribute('class') || '').includes('fp-bld-header')).length && hdrBefore > 0,
    `${hdrBefore} headers`);
  check('F: every child is still a fixed-height fp-bld-row or fp-bld-header',
    after.every(c => {
      const cls = c.getAttribute('class') || '';
      return cls.includes('fp-bld-row') || cls.includes('fp-bld-header');
    }));
  check('F: flipped row keeps its short product title (no rename churn)',
    gearEntry.nameEl.textContent === 'Iron Gear');
  // restore
  st.activeBuildings.assemblerGear = 5;
  ui.render();
  check('F: restoring active count restores the row without churn',
    grid.children.length === before.length && grid.children.every((n, i) => n === before[i]));
}

// =========================================================================
// PHASE 7 — hide / show-hidden flow re-runs header counts
// =========================================================================
console.log('\n--- Phase 7: hide/show flow ---');
{
  st.hiddenBuildings.assemblerGear = true;
  ui.render();
  const vis = visibleFactory();
  check('G: hidden member removed from rows (51 left)', ui._cache.buildings.size === 51, String(ui._cache.buildings.size));
  assertGridMatchesOracle(check, 'G: factory with hidden member', ui._el['buildings-grid'],
    ui._cache.buildings, ui._cache.buildingHeaders, vis);
  const a1 = ui._cache.buildingHeaders.get('hdr:Assembler 1::0');
  check('G: Assembler 1 header re-runs at ×4', !!a1 && a1.metaEl.textContent === '×4 · 0.5×',
    a1 && a1.metaEl.textContent);

  ui.showHidden = true;
  ui.render();
  check('G: show-hidden restores the row and the ×5 count',
    ui._cache.buildings.size === 52 &&
    ui._cache.buildingHeaders.get('hdr:Assembler 1::0').metaEl.textContent === '×5 · 0.5×',
    String(ui._cache.buildings.size));
  ui.showHidden = false;
  st.hiddenBuildings.assemblerGear = false;
  ui.render();
}

// =========================================================================
// PHASE 8 — 300-tick soak, all tabs, garbage scan
// =========================================================================
console.log('\n--- Phase 8: 300-tick soak ---');
{
  const TABS = ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space'];
  let soakErr = null;
  try {
    for (let i = 0; i < 300; i++) {
      sim.stepSingleTick();
      if (i % 30 === 29) for (const t of TABS) ui.switchTab(t);
    }
  } catch (e) { soakErr = e; }
  check('H: 300 ticks at max state without throwing', !soakErr, soakErr && soakErr.message);

  ui.switchTab('factory');
  ui.switchFactorySubTab('all');
  assertGridMatchesOracle(check, 'H: factory grid after soak', ui._el['buildings-grid'],
    ui._cache.buildings, ui._cache.buildingHeaders, visibleFactory());
  for (const t of TABS) ui.switchTab(t);

  hits = collectGarbage(doc);
  check('H: no NaN/undefined garbage after soak (all tabs)', hits.length === 0, hits.slice(0, 5).join(' | '));

  // Direct header-entry scan (labels + meta format).
  let hdrBad = null;
  for (const map of [ui._cache.buildingHeaders, ui._cache.logisticsHeaders, ui._cache.defenseHeaders, ui._cache.spaceHeaders]) {
    for (const [key, e] of map.entries()) {
      if (BAD.test(e.labelEl.textContent) || BAD.test(e.metaEl.textContent)) { hdrBad = `${key}: ${e.labelEl.textContent}|${e.metaEl.textContent}`; break; }
      // meta: "" | "×N" | "N×" (hint-only single) | "×N · N×"
      if (!/^(×\d+( · \d+(\.\d+)?×)?|\d+(\.\d+)?×)?$/.test(e.metaEl.textContent)) { hdrBad = `${key}: bad meta "${e.metaEl.textContent}"`; break; }
    }
    if (hdrBad) break;
  }
  check('H: every header label/meta is clean, well-formed text', !hdrBad, hdrBad || '');
}

// =========================================================================
// PHASE 9 — no ID drift (id_crosscheck as a subprocess)
// =========================================================================
console.log('\n--- Phase 9: ID cross-check ---');
{
  const { spawnSync } = require('child_process');
  const res = spawnSync(process.execPath, [path.join(__dirname, 'id_crosscheck.js')], {
    cwd: __dirname, encoding: 'utf8', timeout: 60000
  });
  check('I: id_crosscheck passes (no ID drift from batch 6)', res.status === 0,
    ((res.stdout || '') + (res.stderr || '')).trim().split('\n').slice(-2).join(' | '));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);