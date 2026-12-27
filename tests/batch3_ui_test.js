// batch3_ui_test.js — v2 Batch 3 UI tests for Factory Protocol (Rail Network):
//   1. Rail section visibility: hidden on fresh save (no depots); shown when a
//      depot is owned; header 'Rail Network — X/Y lines'; empty hint; Add
//      button enabled/disabled vs getMaxRailLines().
//   2. Per-line rows: ore name (RESOURCE_DEFS), trains count, −/+ buttons,
//      capacity/used rate text, utilization bar width + green/amber/red
//      colors (saturated forces red), zero-capacity → 0%, remove (×) with
//      confirm modal (same destructive-action pattern as reset/prestige).
//   3. Add Rail Line modal: ore <select> = discovered AND drill-producible
//      only; Create → sim.createRailLine(ore); false → inline error; Cancel.
//   4. −/+ call sim.setRailLineTrains(index, count) with fresh indices even
//      after removals re-key rows; remove calls sim.removeRailLine(index).
//   5. Train split text: 'X assigned / Y unassigned' + unassigned +25% hint
//      when rail lines exist; legacy text otherwise.
//   6. Corrupt st.railLines / missing-or-throwing APIs → guards, no crash.
//   7. 300-tick soak across tabs with depots + trains + lines live.
// Harness: node-html-parser patched minimal DOM (same approach as
// dom_test/wall_test/v2_ui_test/batch2_ui_test) with listener capture + fire().
// Runs against the REAL sim APIs when the concurrent sim.js batch-3 changes
// have landed; otherwise installs contract-shaped mocks (flagged in output).
const fs = require('fs');
const hmp = require('C:/Users/Bits/Downloads/engame/node_modules/node-html-parser');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js/main.js use ----
function patchEl(el) {
  if (!el || el._patched) return el;
  el._patched = true;

  if (el.style === undefined) el.style = {};
  // Listener-capturing addEventListener (dom_test.js used a no-op; we need clicks)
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

  // Live classList: node-html-parser caches a DOMTokenList at parse time and
  // the className setter below writes the attribute behind its back, so the
  // next toggle()/add() write-back CLOBBERS a className assigned after
  // creation. Rebuild it as an attribute-backed view (batch2_ui_test pattern).
  Object.defineProperty(el, 'classList', {
    configurable: true,
    get() {
      const attr = (this.attributes && this.attributes.class) || '';
      const list = attr.trim() ? attr.trim().split(/\s+/) : [];
      const write = () => this.setAttribute('class', list.join(' '));
      return {
        contains(c) { return list.includes(c); },
        add(...cs) { for (const c of cs) if (c && !list.includes(c)) list.push(c); write(); },
        remove(...cs) {
          const nl = list.filter(c => !cs.includes(c));
          if (nl.length !== list.length) { list.length = 0; list.push(...nl); write(); }
        },
        toggle(c, force) {
          const has = list.includes(c);
          const want = force === undefined ? !has : !!force;
          if (want && !has) list.push(c);
          else if (!want && has) { const i = list.indexOf(c); if (i >= 0) list.splice(i, 1); }
          if (want !== has) write();
          return want;
        },
        get value() { return list.join(' '); },
        get length() { return list.length; }
      };
    }
  });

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
const html = fs.readFileSync(require('path').join(__dirname, '../public/index.html'), 'utf8');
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

// ---- Load sim + ui (both UMD; ui picks up global FactorySim) ----
const Sim = require('../public/sim.js');
global.FactorySim = Sim;
const FactoryUI = require('../public/ui.js');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('ok   ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
};

const BAD = /NaN|undefined|Infinity|\[object Object\]/;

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

// Find descendants carrying a class (reads the class ATTRIBUTE)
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

// Find descendants by tag name (case-insensitive)
function findByTag(root, tag, out = []) {
  for (const c of root.childNodes || []) {
    if (!c || c.nodeType !== 1) continue;
    if (String(c.tagName || '').toLowerCase() === tag) out.push(c);
    findByTag(c, tag, out);
  }
  return out;
}

const sim = new Sim.FactorySimulation(null);
const st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }

// Which contract APIs has the concurrent sim.js agent landed?
const REAL = {
  depotDef: !!Sim.BUILDING_DEFS.trainDepot,
  maxLines: typeof sim.getMaxRailLines === 'function',
  getLines: typeof sim.getRailLines === 'function',
  create: typeof sim.createRailLine === 'function',
  remove: typeof sim.removeRailLine === 'function',
  setTrains: typeof sim.setRailLineTrains === 'function',
  assigned: typeof sim.getAssignedTrains === 'function',
  stateField: Array.isArray(st.railLines)
};
console.log('sim batch-3 API status: ' + JSON.stringify(REAL) + '\n');

// ---- Contract-shaped mocks for anything the sim side hasn't landed yet ----
const MOCKED = [];
if (!REAL.depotDef) {
  Sim.BUILDING_DEFS.trainDepot = {
    name: 'Train Depot', tab: 'logistics',
    desc: 'Docks rail lines that haul ore by train.',
    cost: { ironPlate: 30, steelPlate: 20, ironGear: 10 },
    unlockFn: () => true, role: 'depot', kwDraw: 0
  };
  MOCKED.push('BUILDING_DEFS.trainDepot');
}
if (!REAL.stateField) { st.railLines = []; MOCKED.push('st.railLines'); }
if (!REAL.maxLines) {
  sim.getMaxRailLines = () => {
    const owned = (st.buildings && st.buildings.trainDepot) || 0;
    const active = st.activeBuildings && st.activeBuildings.trainDepot;
    return active === undefined ? owned : Math.max(0, Math.min(owned, active));
  };
  MOCKED.push('sim.getMaxRailLines');
}
if (!REAL.getLines) {
  sim.getRailLines = () => (Array.isArray(st.railLines) ? st.railLines : []).map((l) => ({
    ore: l && l.ore,
    trains: l && l.trains,
    capacityPerSec: 1.0 * ((l && Number(l.trains)) || 0),
    usedPerSec: 0.4 * ((l && Number(l.trains)) || 0),
    utilization: 0.4,
    saturated: false
  }));
  MOCKED.push('sim.getRailLines');
}
if (!REAL.create) {
  sim.createRailLine = (ore) => {
    if (typeof ore !== 'string' || !ore) return false;
    if (!Array.isArray(st.railLines)) st.railLines = [];
    if (st.railLines.some((l) => l && l.ore === ore)) return false; // one line per ore
    if (st.railLines.length >= sim.getMaxRailLines()) return false;
    st.railLines.push({ ore, trains: 1 });
    return true;
  };
  MOCKED.push('sim.createRailLine');
}
if (!REAL.remove) {
  sim.removeRailLine = (i) => {
    if (!Array.isArray(st.railLines) || !Number.isInteger(i) || i < 0 || i >= st.railLines.length) return false;
    st.railLines.splice(i, 1);
    return true;
  };
  MOCKED.push('sim.removeRailLine');
}
if (!REAL.setTrains) {
  sim.setRailLineTrains = (i, n) => {
    if (!Array.isArray(st.railLines) || !Number.isInteger(i) || i < 0 || i >= st.railLines.length) return false;
    const line = st.railLines[i];
    if (!line || typeof line.ore !== 'string') return false;
    const cnt = Number(n);
    if (!Number.isFinite(cnt) || cnt < 0 || cnt > 8) return false;
    line.trains = Math.floor(cnt);
    return true;
  };
  MOCKED.push('sim.setRailLineTrains');
}
if (!REAL.assigned) {
  sim.getAssignedTrains = () => (Array.isArray(st.railLines) ? st.railLines : [])
    .reduce((s, l) => s + ((l && Number(l.trains)) || 0), 0);
  MOCKED.push('sim.getAssignedTrains');
}
if (MOCKED.length) console.log('mocked (contract-shaped): ' + MOCKED.join(', ') + '\n');

// Shadow/restore helper for instance-level method spying (batch2 pattern)
function shadowMethod(name, fn) {
  const hadOwn = Object.prototype.hasOwnProperty.call(sim, name);
  const orig = sim[name];
  sim[name] = fn;
  return () => { if (hadOwn) sim[name] = orig; else delete sim[name]; };
}

// Find a modal footer button by its label text
function footerBtn(label) {
  return findByTag(ui._el['modal-footer'], 'button').find(b => b.textContent === label) || null;
}
function modalSelect() { return findByTag(ui._el['modal-body'], 'select')[0] || null; }
function modalErr() { return findWithClass(ui._el['modal-body'], 'fp-modal-err')[0] || null; }
const modalOpen = () => !ui._el['modal-backdrop'].classList.contains('hidden');

// Rail-section helpers
const railSection = () => ui._el['rail-section'];
const railList = () => ui._el['rail-lines-list'];
const railRowCount = () => ui._cache.railLines.size;
const railRow = (ore) => ui._cache.railLines.get('ore:' + ore) || null;
const railHidden = () => railSection().classList.contains('hidden');
const barColor = (bar) => {
  if (bar.classList.contains('fp-progress-red')) return 'red';
  if (bar.classList.contains('fp-progress-amber')) return 'amber';
  if (bar.classList.contains('fp-progress-green')) return 'green';
  return 'none';
};

// Seed a plausible mid-game state (depot + trains + discovered ores)
function seedFactory() {
  st.discovered.ironOre = true;
  st.discovered.copperOre = true;
  st.discovered.coal = true;
  st.discovered.stone = true;
  st.discovered.ironPlate = true; // non-drill resource — must NOT be offered
  st.buildings.trainDepot = 1;
  st.activeBuildings.trainDepot = 1;
  st.buildings.cargoTrain = 4;
  st.activeBuildings.cargoTrain = 4;
  st.resources.ironOre = 500;
  st.resources.copperOre = 500;
  st.resources.coal = 500;
  st.resources.stone = 500;
}

try { ui.render(); check('initial render() clean', true); }
catch (e) { check('initial render() clean', false, e.stack); process.exit(1); }

// =========================================================================
// PHASE 0 — fresh save (no depots, no lines): section hidden, all tabs clean
// =========================================================================
console.log('--- Phase 0: fresh-save hygiene ---');

check('rail-section element collected', !!railSection());
check('rail-lines-list element collected', !!railList());
check('btn-add-rail-line element collected', !!ui._el['btn-add-rail-line']);
check('section hidden on fresh save (no depots)', railHidden(),
  'hidden=' + railHidden() + ' depots=' + (st.buildings.trainDepot || 0));

let threw = null;
try {
  for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
    ui.switchTab(t);
  }
} catch (e) { threw = e; }
check('all tabs render on fresh save', !threw, threw && threw.message);
check('section still hidden after full tab sweep', railHidden());

let gridGarbage = [];
for (const g of [ui._cache.logistics, ui._cache.resources, ui._cache.buildings, ui._cache.railLines]) {
  for (const [key, entry] of g.entries()) {
    const txt = allText(entry.el || entry);
    if (BAD.test(txt)) gridGarbage.push(key + ': ' + txt.slice(0, 60));
  }
}
check('no NaN/undefined garbage in grids on fresh save', gridGarbage.length === 0, gridGarbage.join(' | '));
ui.closeModal();

// =========================================================================
// PHASE 1 — depot owned: section visible, header, empty hint, Add gating
// =========================================================================
console.log('\n--- Phase 1: visibility + header + Add gating ---');

seedFactory();
st.railLines = [];
ui.switchTab('logistics');
ui.render();

check('section visible once a depot is owned', !railHidden());
check('header count element collected', !!ui._el['rail-line-count']);
check('empty hint visible with 0 lines', !ui._el['rail-empty-msg'].classList.contains('hidden'));
check('no rows rendered with 0 lines', railRowCount() === 0);

// Deterministic header assertions via a fixed max (shadow is safe: the sim's
// own render path has no reason to call the brand-new getMaxRailLines).
const rMax2 = shadowMethod('getMaxRailLines', () => 2);
ui.render();
check('header shows X/Y lines (0/2)', ui._el['rail-line-count'].textContent === '0/2',
  ui._el['rail-line-count'].textContent);
check('header text reads Rail Network — X/Y lines',
  /Rail Network — 0\/2 lines/.test(allText(railSection())), allText(railSection()).slice(0, 60));

const addBtn = ui._el['btn-add-rail-line'];
check('Add button enabled under the cap', addBtn.disabled === false &&
  !addBtn.classList.contains('kg-btn-disabled'), 'disabled=' + addBtn.disabled);

// At the cap: disabled (visual class + semantic property)
st.railLines = [{ ore: 'ironOre', trains: 1 }, { ore: 'copperOre', trains: 1 }];
ui.render();
check('header 2/2 at cap', ui._el['rail-line-count'].textContent === '2/2',
  ui._el['rail-line-count'].textContent);
check('Add button disabled at cap', addBtn.disabled === true &&
  addBtn.classList.contains('kg-btn-disabled'), 'disabled=' + addBtn.disabled);
check('empty hint hidden with lines', railSection() &&
  ui._el['rail-empty-msg'].classList.contains('hidden'));
rMax2();

// =========================================================================
// PHASE 2 — Add Rail Line modal: ore list, create success / rejection
// =========================================================================
console.log('\n--- Phase 2: add-line modal ---');

st.railLines = [];
ui.render();
addBtn.fire('click');
check('Add button click opens modal', modalOpen());
check('modal title is Add Rail Line', ui._el['modal-title'].textContent === 'Add Rail Line',
  ui._el['modal-title'].textContent);

let sel = modalSelect();
check('modal has exactly one select', findByTag(ui._el['modal-body'], 'select').length === 1);
let opts = findByTag(sel, 'option');
let optVals = opts.map(o => o.value);
// seedFactory discovers ironOre/copperOre/coal/stone (+ironPlate, a non-drill
// resource). Drill-def order: burnerIronDrill→ironOre, burnerCoalDrill→coal,
// burnerCopperDrill→copperOre, burnerStoneDrill→stone.
check('ore options = discovered drill/edrill ores only',
  JSON.stringify(optVals) === JSON.stringify(['ironOre', 'coal', 'copperOre', 'stone']),
  optVals.join(','));
check('non-drill discovered resources excluded (ironPlate)', !optVals.includes('ironPlate'));
check('undiscovered drill ores excluded (uraniumOre, tungstenOre)',
  !optVals.includes('uraniumOre') && !optVals.includes('tungstenOre'));
check('option labels use RESOURCE_DEFS names',
  opts[0].textContent === 'Iron Ore' && opts[1].textContent === 'Coal' &&
  opts[2].textContent === 'Copper Ore' && opts[3].textContent === 'Stone',
  opts.map(o => o.textContent).join(','));
check('select defaults to first option', sel.value === 'ironOre', sel.value);
check('modal has no garbage', !BAD.test(allText(ui._el['modal-body'])) &&
  !BAD.test(allText(ui._el['modal-footer'])) && !BAD.test(ui._el['modal-title'].textContent));

// Cancel closes
footerBtn('Cancel').fire('click');
check('Cancel closes modal', !modalOpen());

// Create success (spy records args + delegates to the installed impl — real
// sim API when landed, contract mock otherwise). The real API pushes
// { ore, trains: 0 }, so assertions are ore/length-based, not trains-based.
const createCalls = [];
const origCreate = sim.createRailLine;
const rCreate = shadowMethod('createRailLine', function (ore) {
  createCalls.push(ore);
  return (typeof origCreate === 'function') ? origCreate.call(sim, ore) : false;
});
addBtn.fire('click');
sel = modalSelect();
sel.value = 'coal';
footerBtn('Create').fire('click');
check('createRailLine called with selected ore', createCalls.length === 1 && createCalls[0] === 'coal',
  JSON.stringify(createCalls));
check('successful create closes modal', !modalOpen());
check('line appended to st.railLines', Array.isArray(st.railLines) && st.railLines.length === 1 &&
  st.railLines[0].ore === 'coal', JSON.stringify(st.railLines));
ui.render();
check('new line renders a row', !!railRow('coal'));
check('new line row count numeric (no garbage)', !!railRow('coal') &&
  /^\d+$/.test(railRow('coal').countEl.textContent),
  railRow('coal') && railRow('coal').countEl.textContent);
check('new line rate text well-formed', !!railRow('coal') && !BAD.test(railRow('coal').rateEl.textContent),
  railRow('coal') && railRow('coal').rateEl.textContent);
rCreate();

// Create rejection (false) → inline error, modal stays open
const rReject = shadowMethod('createRailLine', () => false);
addBtn.fire('click');
footerBtn('Create').fire('click');
check('rejected create keeps modal open', modalOpen());
let err = modalErr();
check('inline error visible on rejection', !!err && !err.classList.contains('hidden') &&
  err.textContent.length > 0, err && err.textContent);
check('rejection error has no garbage', err && !BAD.test(err.textContent));
check('rejected create changed no state', st.railLines.length === 1, JSON.stringify(st.railLines));
footerBtn('Cancel').fire('click');
rReject();

// Create with the API missing entirely → "not available" inline error
const rMissing = shadowMethod('createRailLine', undefined);
addBtn.fire('click');
footerBtn('Create').fire('click');
err = modalErr();
check('create without API shows inline error',
  !!err && !err.classList.contains('hidden') && /not available/i.test(err.textContent),
  err && err.textContent);
check('modal stays open on API-missing create', modalOpen());
footerBtn('Cancel').fire('click');
rMissing();

// No discoverable ores → empty note + disabled Create
const savedDisc = st.discovered;
st.discovered = {};
ui.render();
addBtn.fire('click');
opts = findByTag(modalSelect(), 'option');
check('no options with nothing discovered', opts.length === 0, 'opts=' + opts.length);
check('empty-ore note shown', allText(ui._el['modal-body']).includes('No drillable ore deposits'),
  allText(ui._el['modal-body']).slice(0, 80));
check('Create disabled with no options', footerBtn('Create').disabled === true);
check('no garbage in empty modal', !BAD.test(allText(ui._el['modal-body'])));
footerBtn('Cancel').fire('click');
st.discovered = savedDisc;
ui.closeModal();

// =========================================================================
// PHASE 3 — row rendering: names, counts, rates, bar widths/colors
// =========================================================================
console.log('\n--- Phase 3: row rendering ---');

// Fixed telemetry via shadow → deterministic widths/colors regardless of the
// real sim's production math.
const FIXED_LINES = [
  { ore: 'ironOre', trains: 3, capacityPerSec: 2.5, usedPerSec: 1.0, utilization: 40, saturated: false }, // 40% green
  { ore: 'copperOre', trains: 1, capacityPerSec: 1.0, usedPerSec: 0.9, utilization: 90, saturated: false }, // 90% red
  { ore: 'coal', trains: 2, capacityPerSec: 0.8, usedPerSec: 0.2, utilization: 0.25, saturated: true },    // saturated → red at 25%
  { ore: 'stone', trains: 0, capacityPerSec: 0, usedPerSec: 0, utilization: undefined, saturated: false }, // 0% (zero cap)
  { ore: 'mysteryOre', trains: 1, capacityPerSec: 1.0, usedPerSec: 0.5, utilization: 50, saturated: false }, // 50% boundary → green
  { ore: 'uraniumOre', trains: 1, capacityPerSec: 2.0, usedPerSec: 1.4, utilization: 70, saturated: false }  // 70% amber
];
const rFixed = shadowMethod('getRailLines', () => FIXED_LINES.map(l => ({ ...l })));
const rMax6 = shadowMethod('getMaxRailLines', () => 6);
ui.render();

check('6 rows rendered', railRowCount() === 6, 'rows=' + railRowCount());
check('header 6/6', ui._el['rail-line-count'].textContent === '6/6',
  ui._el['rail-line-count'].textContent);
check('Add disabled at 6/6', addBtn.disabled === true);

const expectations = [
  ['ironOre', 'Iron Ore', '3', '2.5/s · 1.0/s (40%)', '40.0%', 'green'],
  ['copperOre', 'Copper Ore', '1', '1.0/s · 0.9/s (90%)', '90.0%', 'red'],
  ['coal', 'Coal', '2', '0.8/s · 0.2/s (25%)', '25.0%', 'red'],       // saturated forces red
  ['stone', 'Stone', '0', '0.0/s · 0.0/s (0%)', '0.0%', 'green'],      // zero capacity → 0%
  ['mysteryOre', 'mysteryOre', '1', '1.0/s · 0.5/s (50%)', '50.0%', 'green'], // unknown key fallback
  ['uraniumOre', 'Uranium Ore', '1', '2.0/s · 1.4/s (70%)', '70.0%', 'amber']
];
for (const [ore, name, count, rate, width, color] of expectations) {
  const row = railRow(ore);
  if (!row) { check(`row ${ore} exists`, false); continue; }
  check(`row ${ore}: ore name`, row.oreEl.textContent === name, row.oreEl.textContent);
  check(`row ${ore}: train count`, row.countEl.textContent === count, row.countEl.textContent);
  check(`row ${ore}: rate text`, row.rateEl.textContent === rate, row.rateEl.textContent);
  check(`row ${ore}: bar width ${width}`, row.bar.style.width === width, row.bar.style.width);
  check(`row ${ore}: bar color ${color}`, barColor(row.bar) === color, barColor(row.bar));
}
check('saturated row forced red despite 25%', barColor(railRow('coal').bar) === 'red');
check('no garbage in rail section', !BAD.test(allText(railSection())),
  allText(railSection()).slice(0, 120));

// Fraction-vs-percent utilization tolerance (cap 0 path)
const rFrac = shadowMethod('getRailLines', () => [
  { ore: 'ironOre', trains: 1, capacityPerSec: 0, usedPerSec: 0, utilization: 0.65, saturated: false },
  { ore: 'copperOre', trains: 1, capacityPerSec: 0, usedPerSec: 0, utilization: 30, saturated: false }
]);
ui.render();
check('fraction utilization 0.65 → 65% amber (cap 0 fallback)',
  railRow('ironOre').bar.style.width === '65.0%' && barColor(railRow('ironOre').bar) === 'amber',
  railRow('ironOre').bar.style.width + ' ' + barColor(railRow('ironOre').bar));
check('percent utilization 30 → 30% green (cap 0 fallback)',
  railRow('copperOre').bar.style.width === '30.0%' && barColor(railRow('copperOre').bar) === 'green',
  railRow('copperOre').bar.style.width + ' ' + barColor(railRow('copperOre').bar));
rFrac();
rFixed();

// Color clears correctly when load drops (regression: batch-1 hardening)
const rCalm = shadowMethod('getRailLines', () => [
  { ore: 'ironOre', trains: 1, capacityPerSec: 2.0, usedPerSec: 0.2, utilization: 10, saturated: false }
]);
ui.render();
check('calm line green', barColor(railRow('ironOre').bar) === 'green');
rCalm();
const rHot = shadowMethod('getRailLines', () => [
  { ore: 'ironOre', trains: 1, capacityPerSec: 2.0, usedPerSec: 1.9, utilization: 95, saturated: false }
]);
ui.render();
check('hot line red', barColor(railRow('ironOre').bar) === 'red');
rHot();
rFixed();
rMax6();
ui.render();

// =========================================================================
// PHASE 4 — −/+ train buttons call setRailLineTrains with the right args
// =========================================================================
console.log('\n--- Phase 4: −/+ train buttons ---');

rFixed(); // release the fixed shadow; rows now follow st.railLines
// Spy records args + delegates to the installed impl (real sim clamps to
// [0, owned cargo trains − other-line assignments] and no-ops on unchanged).
const setCalls = [];
const origSet = sim.setRailLineTrains;
const rSet = shadowMethod('setRailLineTrains', function (i, n) {
  setCalls.push([i, n]);
  return (typeof origSet === 'function') ? origSet.call(sim, i, n) : false;
});

st.railLines = [{ ore: 'ironOre', trains: 3 }];
ui.render();
let row = railRow('ironOre');
check('single row rendered from st.railLines', !!row && row.countEl.textContent === '3',
  row && row.countEl.textContent);

row.downBtn.fire('click');
check('− calls setRailLineTrains(0, 2)', setCalls.length === 1 &&
  setCalls[0][0] === 0 && setCalls[0][1] === 2, JSON.stringify(setCalls));
check('− mutated st.railLines[0].trains to 2', st.railLines[0].trains === 2);
row = railRow('ironOre');
check('row count re-rendered to 2', row.countEl.textContent === '2', row.countEl.textContent);

row.upBtn.fire('click');
check('+ calls setRailLineTrains(0, 3)', setCalls.length === 2 &&
  setCalls[0][0] === 0 && setCalls[0][1] === 2 &&
  setCalls[1][0] === 0 && setCalls[1][1] === 3, JSON.stringify(setCalls));
check('+ mutated trains back to 3', st.railLines[0].trains === 3);

// Floor at 0
st.railLines = [{ ore: 'ironOre', trains: 0 }];
ui.render();
row = railRow('ironOre');
row.downBtn.fire('click');
check('− at 0 calls setRailLineTrains(0, 0) (no negative)',
  setCalls[setCalls.length - 1][0] === 0 && setCalls[setCalls.length - 1][1] === 0,
  JSON.stringify(setCalls[setCalls.length - 1]));

// Corrupt trains value normalizes to 0, no crash, no garbage
st.railLines = [{ ore: 'ironOre', trains: 'abc' }];
ui.render();
row = railRow('ironOre');
check('corrupt trains shows 0', row.countEl.textContent === '0', row.countEl.textContent);
check('corrupt trains row has no garbage', !BAD.test(allText(row.el)));
row.downBtn.fire('click');
check('− on corrupt trains calls (0, 0)',
  setCalls[setCalls.length - 1][0] === 0 && setCalls[setCalls.length - 1][1] === 0,
  JSON.stringify(setCalls[setCalls.length - 1]));
rSet();

// =========================================================================
// PHASE 5 — remove (×) with confirm modal; index freshness after removal
// =========================================================================
console.log('\n--- Phase 5: remove line + confirm ---');

const remCalls = [];
const origRem = sim.removeRailLine;
const rRem = shadowMethod('removeRailLine', function (i) {
  remCalls.push(i);
  return (typeof origRem === 'function') ? origRem.call(sim, i) : false;
});
const rSet2Calls = [];
const rSet2 = shadowMethod('setRailLineTrains', function (i, n) {
  rSet2Calls.push([i, n]);
  if (Array.isArray(st.railLines) && st.railLines[i]) { st.railLines[i].trains = Number(n); return true; }
  return false;
});
const rMax6b = shadowMethod('getMaxRailLines', () => 6); // deterministic header denominators

st.railLines = [
  { ore: 'ironOre', trains: 2 },
  { ore: 'copperOre', trains: 1 },
  { ore: 'coal', trains: 1 }
];
ui.render();
check('3 rows rendered', railRowCount() === 3, 'rows=' + railRowCount());

// Cancel leaves everything untouched
railRow('copperOre').removeBtn.fire('click');
check('× opens confirm modal', modalOpen());
check('confirm title', ui._el['modal-title'].textContent === 'Remove Rail Line',
  ui._el['modal-title'].textContent);
check('confirm body names the ore + train count',
  allText(ui._el['modal-body']).includes('Copper Ore') &&
  allText(ui._el['modal-body']).includes('1 train'), allText(ui._el['modal-body']));
check('confirm has danger-styled Remove button',
  !!footerBtn('Remove') && footerBtn('Remove').className.includes('kg-btn-danger'));
footerBtn('Cancel').fire('click');
check('Cancel closes confirm, no removal', !modalOpen() && remCalls.length === 0 &&
  st.railLines.length === 3);

// Confirm removes the right index
railRow('copperOre').removeBtn.fire('click');
footerBtn('Remove').fire('click');
check('Remove calls removeRailLine(1)', remCalls.length === 1 && remCalls[0] === 1,
  JSON.stringify(remCalls));
check('confirm closes after remove', !modalOpen());
check('st.railLines shrunk to 2 (iron, coal)', st.railLines.length === 2 &&
  st.railLines[0].ore === 'ironOre' && st.railLines[1].ore === 'coal',
  JSON.stringify(st.railLines));
ui.render();
check('row removed from cache', railRowCount() === 2 && !railRow('copperOre'));
check('header 2/6 after removal', ui._el['rail-line-count'].textContent === '2/6',
  ui._el['rail-line-count'].textContent);

// Index freshness: remove line 0 (iron) → coal re-keys to index 1; its
// − button must target the NEW index, never a stale one.
railRow('ironOre').removeBtn.fire('click');
footerBtn('Remove').fire('click');
ui.render();
check('1 row left (coal)', railRowCount() === 1 && !!railRow('coal'),
  'rows=' + railRowCount());
const coalRow = railRow('coal');
check('coal row data-rail-idx refreshed to 0', coalRow.downBtn.getAttribute('data-rail-idx') === '0',
  String(coalRow.downBtn.getAttribute('data-rail-idx')));
coalRow.downBtn.fire('click');
check('− on re-keyed row targets index 0 (coal)',
  rSet2Calls.length === 1 && rSet2Calls[0][0] === 0 && rSet2Calls[0][1] === 0,
  JSON.stringify(rSet2Calls));
check('coal trains set to 0', st.railLines[0].ore === 'coal' && st.railLines[0].trains === 0,
  JSON.stringify(st.railLines));

// Removing the last line (depot still owned): section stays, Add re-enabled
st.railLines = [];
ui.render();
check('last line removed: section stays (depot owned)', !railHidden());
check('last line removed: header 0/6', ui._el['rail-line-count'].textContent === '0/6',
  ui._el['rail-line-count'].textContent);
check('last line removed: empty hint back', !ui._el['rail-empty-msg'].classList.contains('hidden'));
check('last line removed: Add re-enabled', addBtn.disabled === false);
rRem();
rSet2();
rMax6b();

// =========================================================================
// PHASE 6 — train split display in #train-rate-text
// NOTE: the live sim may call getAssignedTrains internally during renders
// (getBuildingRates → trainMult), so hostile API variants (missing / throwing)
// are exercised through ui._getTrainSplit directly — a hostile render shadow
// would break the sim's own internal callers, which cannot happen in
// production (old sims simply lack the API everywhere at once).
// =========================================================================
console.log('\n--- Phase 6: train split text ---');

st.railLines = [];
ui.render();
let trainText = ui._el['train-rate-text'].textContent;
check('no lines: legacy text (no split)', trainText === '4/4 Trains (+100% ore haul)', trainText);

st.railLines = [{ ore: 'ironOre', trains: 2 }, { ore: 'copperOre', trains: 1 }];
// Numeric shadow is render-safe: any sim-internal caller sees the same value.
const rAssigned2 = shadowMethod('getAssignedTrains', () => 2);
ui.render();
trainText = ui._el['train-rate-text'].textContent;
check('lines + assigned=2: split text', trainText === '4/4 Trains · 2 assigned / 2 unassigned (+50% ore haul)',
  trainText);
rAssigned2();

// Real-API integration: getAssignedTrains = sum of line trains (3)
ui.render();
trainText = ui._el['train-rate-text'].textContent;
check('real getAssignedTrains integration (sum 3 → 3/1)',
  trainText === '4/4 Trains · 3 assigned / 1 unassigned (+25% ore haul)', trainText);

// Hostile variants via the helper directly (no render)
const splitMissing = shadowMethod('getAssignedTrains', undefined);
let split = null;
try { split = ui._getTrainSplit(st, 4); } catch (e) { split = 'THREW: ' + e.message; }
check('helper: getAssignedTrains missing → fallback sum (3/1)',
  !!split && split.assigned === 3 && split.unassigned === 1, JSON.stringify(split));
splitMissing();

const splitNonFn = shadowMethod('getAssignedTrains', null);
split = null;
try { split = ui._getTrainSplit(st, 4); } catch (e) { split = 'THREW: ' + e.message; }
check('helper: non-function getAssignedTrains → fallback sum (3/1)',
  !!split && split.assigned === 3 && split.unassigned === 1, JSON.stringify(split));
splitNonFn();

const splitBig = shadowMethod('getAssignedTrains', () => 99);
split = ui._getTrainSplit(st, 4);
check('helper: over-report clamps to active (4/0)',
  !!split && split.assigned === 4 && split.unassigned === 0, JSON.stringify(split));
splitBig();

const splitThrow = shadowMethod('getAssignedTrains', () => { throw new Error('x'); });
split = null;
try { split = ui._getTrainSplit(st, 4); } catch (e) { split = 'THREW: ' + e.message; }
check('helper: throwing getAssignedTrains → 0 assigned',
  !!split && split.assigned === 0 && split.unassigned === 4, JSON.stringify(split));
splitThrow();

const splitNaN = shadowMethod('getAssignedTrains', () => NaN);
split = ui._getTrainSplit(st, 4);
check('helper: NaN getAssignedTrains → 0 assigned',
  !!split && split.assigned === 0 && split.unassigned === 4, JSON.stringify(split));
splitNaN();

const savedRL = st.railLines;
st.railLines = [];
split = null;
try { split = ui._getTrainSplit(st, 4); } catch (e) { split = 'THREW: ' + e.message; }
check('helper: no lines → null (legacy mode)', split === null, JSON.stringify(split));
st.railLines = savedRL;

// Split text has no garbage with real-ish state
ui.render();
check('split text no garbage', !BAD.test(ui._el['train-rate-text'].textContent),
  ui._el['train-rate-text'].textContent);

// =========================================================================
// PHASE 7 — corrupt st.railLines + missing/throwing APIs: guards, no crash
// =========================================================================
console.log('\n--- Phase 7: corrupt state guards ---');

// (a) UI-only worst-case guards: full garbage (null/undefined entries, string
// trains) straight through the normalization + section-render helpers. The
// live sim's own getAssignedTrains/getRailLines are not null-hardened against
// direct state mutation (production saves are sanitized by importState), so
// the worst-case corruption is exercised here without routing it through
// sim-internal render callers.
const FULL_GARBAGE = [
  null, undefined, 42, 'junk',
  { ore: null, trains: 2 },
  { trains: 2 },
  { ore: 'ironOre', trains: 'abc' },
  { ore: '', trains: 1 },
  [1, 2],
  { ore: 'stone', trains: 1.7 }
];
st.railLines = FULL_GARBAGE;
let helperThrew = null;
try {
  ui._getRailLinesSafe(st);
  ui._renderRailSection(st);
} catch (e) { helperThrew = e; }
check('_getRailLinesSafe/_renderRailSection survive full garbage', !helperThrew,
  helperThrew && helperThrew.message);
check('full garbage normalizes to 2 valid rows (ironOre 0, stone 1)',
  railRowCount() === 2 &&
  !!railRow('ironOre') && railRow('ironOre').countEl.textContent === '0' &&
  !!railRow('stone') && railRow('stone').countEl.textContent === '1',
  'rows=' + railRowCount() + ' keys=' + [...ui._cache.railLines.keys()].join(','));
check('full-garbage section has no NaN/undefined garbage', !BAD.test(allText(railSection())),
  allText(railSection()).slice(0, 120));

// (b) Full-tab render with sim-safe corruption (numeric/undefined trains
// only — no null entries, no string trains that would poison the sim's own
// arithmetic): every tab renders, garbage entries are filtered, no NaN leaks.
st.railLines = [
  42, 'junk',
  { ore: null, trains: 2 },
  { trains: 2 },
  { ore: '', trains: 1 },
  [1, 2],
  { ore: 'ironOre', trains: 2.5 },
  { ore: 'stone', trains: 1.7 }
];
let corruptThrew = null;
try {
  for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
    ui.switchTab(t);
  }
} catch (e) { corruptThrew = e; }
check('all tabs render with sim-safe corrupt railLines', !corruptThrew, corruptThrew && corruptThrew.message);
ui.switchTab('logistics');
ui.render();
check('only well-formed entries render (ironOre + stone)', railRowCount() === 2,
  'rows=' + railRowCount() + ' keys=' + [...ui._cache.railLines.keys()].join(','));
check('fractional trains floored (ironOre 2.5 → 2)', railRow('ironOre') &&
  railRow('ironOre').countEl.textContent === '2', railRow('ironOre') && railRow('ironOre').countEl.textContent);
check('stone trains floored (1.7 → 1)', railRow('stone') &&
  railRow('stone').countEl.textContent === '1', railRow('stone') && railRow('stone').countEl.textContent);
check('corrupt-state section has no garbage', !BAD.test(allText(railSection())),
  allText(railSection()).slice(0, 120));

let corruptGarbage = [];
for (const g of [ui._cache.logistics, ui._cache.resources, ui._cache.buildings, ui._cache.railLines]) {
  for (const [key, entry] of g.entries()) {
    const txt = allText(entry.el || entry);
    if (BAD.test(txt)) corruptGarbage.push(key + ': ' + txt.slice(0, 60));
  }
}
check('no NaN/undefined garbage in grids with corrupt railLines', corruptGarbage.length === 0,
  corruptGarbage.join(' | '));

// (c) Non-array / missing st.railLines
st.railLines = 'garbage';
try { ui.render(); check('string railLines: no crash', true); }
catch (e) { check('string railLines: no crash', false, e.message); }
check('string railLines: 0 rows', railRowCount() === 0);

// Non-array OBJECT railLines: the UI's own guards must survive (direct helper
// + section render). A full-tab render crash here would originate INSIDE the
// sim (getBuildingRates → getAssignedTrains for..of a non-iterable) — the sim
// is read-only for this batch and importState always sanitizes railLines to an
// array in production, so that path is reported, not failed.
st.railLines = { 0: { ore: 'ironOre', trains: 1 } };
let objHelperThrew = null;
try {
  ui._getRailLinesSafe(st);
  ui._renderRailSection(st);
} catch (e) { objHelperThrew = e; }
check('object railLines: UI helpers survive', !objHelperThrew, objHelperThrew && objHelperThrew.message);
check('object railLines: UI sees 0 rows (non-array filtered)', railRowCount() === 0);
try {
  ui.render();
  console.log('note: object railLines — full render survived (sim hardened)');
} catch (e) {
  console.log('note: object railLines — full render crashed inside sim (' + e.message +
    '); sim.getAssignedTrains/getRailLines assume Array (importState sanitizes in production)');
}

delete st.railLines;
try { ui.render(); check('missing railLines: no crash', true); }
catch (e) { check('missing railLines: no crash', false, e.message); }
check('missing railLines: 0 rows', railRowCount() === 0);

// Throwing / non-array getRailLines and garbage getMaxRailLines. Only when the
// real sim hasn't landed these APIs: once real, sim internals may call them
// during renders and an hostile shadow would break the sim, not the UI.
if (!REAL.getLines) {
  const rThrow = shadowMethod('getRailLines', () => { throw new Error('x'); });
  st.railLines = [{ ore: 'ironOre', trains: 1 }];
  try { ui.render(); check('throwing getRailLines: no crash (falls back to st.railLines)', true); }
  catch (e) { check('throwing getRailLines: no crash', false, e.message); }
  check('throwing getRailLines: fallback row rendered', !!railRow('ironOre'));
  rThrow();

  const rNonArray = shadowMethod('getRailLines', () => ({ nope: true }));
  try { ui.render(); check('non-array getRailLines: falls back to st.railLines', !!railRow('ironOre')); }
  catch (e) { check('non-array getRailLines: no crash', false, e.message); }
  rNonArray();

  // Helper-level guards (direct calls, no render)
  let helperRes = 'THREW';
  try { helperRes = JSON.stringify(ui._getRailLinesSafe(null)); }
  catch (e) { helperRes = 'THREW: ' + e.message; }
  check('_getRailLinesSafe(null) → []', helperRes === '[]', helperRes);
  // Null-state guard: must not throw; value follows whatever the installed
  // getMaxRailLines reports (mock reads live state), so only finiteness is checked.
  let maxHelper = 'THREW';
  try { maxHelper = String(ui._getMaxRailLinesSafe(null)); }
  catch (e) { maxHelper = 'THREW: ' + e.message; }
  check('_getMaxRailLinesSafe(null) does not throw',
    !maxHelper.startsWith('THREW') && Number.isFinite(Number(maxHelper)), maxHelper);
  helperRes = 'THREW';
  try { helperRes = JSON.stringify(ui._getRailOreOptions(null)); }
  catch (e) { helperRes = 'THREW: ' + e.message; }
  check('_getRailOreOptions(null) → []', helperRes === '[]', helperRes);
} else {
  console.log('note: real getRailLines landed — hostile-shadow guard sub-tests skipped (sim-internal callers)');
}

if (!REAL.maxLines) {
  st.buildings.trainDepot = 1;
  st.activeBuildings.trainDepot = 1;
  for (const [label, fn] of [['NaN', () => NaN], ['negative', () => -5], ['throwing', () => { throw new Error('x'); }]]) {
    const r = shadowMethod('getMaxRailLines', fn);
    ui.render();
    check(`getMaxRailLines ${label} falls back to owned depot count (x/1)`,
      /\/1$/.test(ui._el['rail-line-count'].textContent),
      ui._el['rail-line-count'].textContent);
    r();
  }
} else {
  console.log('note: real getMaxRailLines landed — hostile-shadow sub-tests skipped');
}

// =========================================================================
// PHASE 8 — section hides when depots AND lines are gone
// =========================================================================
console.log('\n--- Phase 8: hide on depot removal ---');

st.railLines = [];
st.buildings.trainDepot = 1;
st.activeBuildings.trainDepot = 1;
ui.render();
check('depot owned, 0 lines: visible', !railHidden());

st.buildings.trainDepot = 0;
st.activeBuildings.trainDepot = 0;
ui.render();
check('no depots, no lines: hidden', railHidden());

// Leftover lines without a depot (corrupt/legacy save): still visible so the
// player can clean up; removing the last line then hides the section.
st.railLines = [{ ore: 'ironOre', trains: 1 }];
ui.render();
check('leftover line without depot: visible for cleanup', !railHidden());
const rRem2Calls = [];
const origRem2 = sim.removeRailLine;
const rRem2 = shadowMethod('removeRailLine', function (i) {
  rRem2Calls.push(i);
  return (typeof origRem2 === 'function') ? origRem2.call(sim, i) : false;
});
railRow('ironOre').removeBtn.fire('click');
footerBtn('Remove').fire('click');
check('cleanup removal called removeRailLine(0)', rRem2Calls.length === 1 && rRem2Calls[0] === 0,
  JSON.stringify(rRem2Calls));
check('removing last line (no depots) hides section on next render', railHidden());
rRem2();

// Restore mid-game state for the soak
seedFactory();
st.tech.railway = true; // unlock depot/cargoTrain rows like a real mid-game save
st.railLines = [{ ore: 'ironOre', trains: 2 }, { ore: 'copperOre', trains: 2 }, { ore: 'coal', trains: 1 }];
ui.switchTab('logistics');
ui.render();

// =========================================================================
// PHASE 9 — soak: 300 ticks across tabs with depots + trains + lines live
// =========================================================================
console.log('\n--- Phase 9: soak ---');

st.buildings.trainDepot = 2;
st.activeBuildings.trainDepot = 2;
st.buildings.cargoTrain = 6;
st.activeBuildings.cargoTrain = 6;
// Iron drills feeding the ironOre rail line exercise the live sim's rail
// telemetry (EMA inflow, capacity throttle, saturation watch) end-to-end.
st.buildings.burnerIronDrill = 2;
st.activeBuildings.burnerIronDrill = 2;
st.resources.ironPlate = 800;
st.resources.steelPlate = 400;
st.resources.ironGear = 200;
st.resources.coal = 500;
st.resources.ironOre = 500;

let soakThrew = null;
try {
  for (let i = 0; i < 300; i++) {
    sim.stepSingleTick();
    if (i % 25 === 0) {
      ui.switchTab(['factory', 'logistics', 'defense', 'science', 'handcraft', 'logistics'][Math.floor(i / 25) % 6]);
    }
  }
  ui.switchTab('logistics');
  ui.render();
} catch (e) { soakThrew = e; }
check('300 ticks + tab cycling with rail state live', !soakThrew, soakThrew && soakThrew.stack);

// Post-soak hygiene
check('section visible post-soak (depots owned)', !railHidden());
const headerTxt = ui._el['rail-line-count'].textContent;
check('header well-formed post-soak (X/Y)', /^\d+\/\d+$/.test(headerTxt), headerTxt);
check('section has no garbage post-soak', !BAD.test(allText(railSection())),
  allText(railSection()).slice(0, 120));

let soakGarbage = [];
for (const g of [ui._cache.railLines, ui._cache.logistics, ui._cache.resources, ui._cache.buildings, ui._cache.defense]) {
  for (const [key, entry] of g.entries()) {
    const txt = allText(entry.el || entry);
    if (BAD.test(txt)) soakGarbage.push(key + ': ' + txt.slice(0, 60));
  }
}
check('no NaN/undefined garbage in grids after soak', soakGarbage.length === 0, soakGarbage.join(' | '));
check('train-rate-text well-formed post-soak',
  !BAD.test(ui._el['train-rate-text'].textContent), ui._el['train-rate-text'].textContent);

// Soft integration probe (informational only — never fails the suite): with
// the real APIs landed, verify seeded state round-trips through them.
if (REAL.getLines && REAL.maxLines && REAL.assigned) {
  console.log('\nreal-API probe: max=' + sim.getMaxRailLines() +
    ' lines=' + JSON.stringify(sim.getRailLines()) +
    ' assigned=' + sim.getAssignedTrains());
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);