// batch2_ui_test.js — v2 Batch 2 UI tests for Factory Protocol:
//   1. Requester Station config: ⚙ affordance on owned rows, config modal
//      (prefill, producible-resource options, save → setRequesterConfig with
//      parsed numbers, inline error on false/invalid, cancel), row label
//      '→ <Resource Name> (<target>)', buy button still buys.
//   2. Dynamic wall repair label (sim.getWallRepairCost contract + 50 fallback).
//   3. Oil overflow indicator (tel.oilOverflow → amber ⚠ on the crudeOil
//      ledger row; appears/disappears; composes with [R] reserve marker).
//   4. Hygiene: all tabs render clean on a fresh save with requesterConfig
//      absent; sim-lag guards (requester APIs missing entirely).
// Harness: node-html-parser patched minimal DOM (same approach as
// dom_test/wall_test/v2_ui_test) with listener capture + fire().
// Runs against the REAL sim APIs when the concurrent sim.js batch-2 changes
// have landed; otherwise installs contract-shaped mocks (flagged in output).
const fs = require('fs');
const hmp = require('node-html-parser');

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

  // Live classList: node-html-parser caches a DOMTokenList at parse time
  // (main.js: `new DOMTokenList(keyAttrs.class ? ... : [], ...)`) and the
  // className setter below writes the attribute behind its back, so the next
  // toggle()/add() write-back CLOBBERS a className assigned after creation.
  // Browsers keep classList synced with the class attribute at all times —
  // rebuild it as an attribute-backed view so dynamic elements behave.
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
  reqDef: !!Sim.BUILDING_DEFS.requesterStation,
  getCfg: typeof sim.getRequesterConfig === 'function',
  setCfg: typeof sim.setRequesterConfig === 'function',
  recipe: typeof sim.getRequesterRecipe === 'function',
  wallCost: typeof sim.getWallRepairCost === 'function',
  oilOverflow: 'oilOverflow' in sim.telemetry
};
console.log('sim batch-2 API status: ' + JSON.stringify(REAL) + '\n');

// ---- Contract-shaped mocks for anything the sim side hasn't landed yet ----
const MOCKED = [];
if (!REAL.reqDef) {
  Sim.BUILDING_DEFS.requesterStation = {
    name: 'Requester Station', tab: 'logistics',
    desc: 'Auto-requests items from the main bus into local storage.',
    cost: { ironPlate: 10, greenCircuit: 5 },
    unlockFn: () => true, role: 'requester', kwDraw: 30
  };
  MOCKED.push('BUILDING_DEFS.requesterStation');
}
if (!st.requesterConfig) { st.requesterConfig = {}; MOCKED.push('st.requesterConfig'); }
if (!REAL.getCfg) {
  sim.getRequesterConfig = (b) => (st.requesterConfig && st.requesterConfig[b]) || null;
  MOCKED.push('sim.getRequesterConfig');
}
if (!REAL.setCfg) {
  sim.setRequesterConfig = (b, r, t) => {
    if (!r || !Number.isFinite(t) || t < 1) return false;
    if (!st.requesterConfig) st.requesterConfig = {};
    st.requesterConfig[b] = { resource: r, target: t };
    return true;
  };
  MOCKED.push('sim.setRequesterConfig');
}
if (!REAL.recipe) {
  sim.getRequesterRecipe = (b) => {
    const c = st.requesterConfig && st.requesterConfig[b];
    return (c && c.resource) ? c.resource : null;
  };
  MOCKED.push('sim.getRequesterRecipe');
}
if (MOCKED.length) console.log('mocked (contract-shaped): ' + MOCKED.join(', ') + '\n');

// Shadow/restore helper for instance-level method spying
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
// The single select / number input inside the open modal body
function modalSelect() { return findByTag(ui._el['modal-body'], 'select')[0] || null; }
function modalInput() { return findByTag(ui._el['modal-body'], 'input')[0] || null; }
function modalErr() { return findWithClass(ui._el['modal-body'], 'fp-modal-err')[0] || null; }
const modalOpen = () => !ui._el['modal-backdrop'].classList.contains('hidden');

try { ui.render(); check('initial render() clean', true); }
catch (e) { check('initial render() clean', false, e.message); process.exit(1); }

// =========================================================================
// PHASE 0 — fresh save, requesterConfig ABSENT: every tab must render clean
// =========================================================================
console.log('--- Phase 0: fresh-save hygiene (requesterConfig absent) ---');

delete st.requesterConfig; // simulate a save from before batch 2
let threw = null;
try {
  for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
    ui.switchTab(t);
  }
} catch (e) { threw = e; }
check('all tabs render with requesterConfig absent', !threw, threw && threw.message);

let gridGarbage = [];
for (const g of [ui._cache.logistics, ui._cache.resources, ui._cache.buildings]) {
  for (const [key, entry] of g.entries()) {
    const txt = allText(entry.el || entry);
    if (BAD.test(txt)) gridGarbage.push(key + ': ' + txt.slice(0, 60));
  }
}
check('no NaN/undefined garbage in grids on fresh save', gridGarbage.length === 0, gridGarbage.join(' | '));
ui.closeModal();

// =========================================================================
// PHASE 0.5 — shared quantity and global resource reserve controls
// =========================================================================
console.log('\n--- Phase 0.5: shared controls ---');

check('fresh save displays default reserve of 5',
  sim.state.globalMinReserve === 5 && ui._el['btn-global-reserve'].textContent === 'Default reserve: 5');
ui._el['btn-global-reserve'].fire('click');
check('global reserve control opens its modal', modalOpen() &&
  ui._el['modal-title'].textContent === 'Global Resource Reserve');
modalInput().value = '';
footerBtn('Apply Default').fire('click');
check('empty global reserve reports validation and keeps modal open',
  modalOpen() && findWithClass(ui._el['modal-body'], 'text-red').length > 0);
modalInput().value = '12';
footerBtn('Apply Default').fire('click');
check('global reserve modal applies value and updates shared label',
  sim.state.globalMinReserve === 12 &&
  ui._el['btn-global-reserve'].textContent === 'Default reserve: 12' && !modalOpen());

ui.openResourceModal('ironPlate');
check('resource reserve input inherits global value', modalInput().value === '12');
modalInput().value = '';
footerBtn('Apply').fire('click');
check('empty resource reserve reports validation and keeps modal open',
  modalOpen() && findWithClass(ui._el['modal-body'], 'text-red').length > 0);
modalInput().value = '0';
footerBtn('Apply').fire('click');
check('resource zero is stored as an explicit override', sim.getMinReserve('ironPlate') === 0);
ui.openResourceModal('ironPlate');
footerBtn('Use Global (12)').fire('click');
check('Use Global clears override and inherits default', sim.getMinReserve('ironPlate') === 12);
sim.setGlobalMinReserve(5);
ui.render();

// =========================================================================
// PHASE 1 — row affordances: ⚙ visible only when owned; buy still buys
// =========================================================================
console.log('\n--- Phase 1: row affordances ---');

// Satisfy whatever unlock gate the (mock or real) def carries, generically.
const reqDefNow = Sim.BUILDING_DEFS.requesterStation;
if (reqDefNow.reqTech) st.tech[reqDefNow.reqTech] = true;
if (Array.isArray(reqDefNow.reqTechs)) reqDefNow.reqTechs.forEach(t => { st.tech[t] = true; });

// Unowned but unlocked: row present, ⚙ + label hidden, no garbage
ui.switchTab('logistics');
let reqEntry = ui._cache.logistics.get('requesterStation');
check('requesterStation row present in logistics grid (unlocked, unowned)', !!reqEntry);
if (reqEntry) {
  check('unowned row: no garbage in row text', !BAD.test(allText(reqEntry.el)), allText(reqEntry.el));
  check('unowned row: ⚙ hidden', reqEntry.cfgBtn.classList.contains('hidden'));
  check('unowned row: config label hidden', reqEntry.cfgEl.classList.contains('hidden'));
}

st.buildings.requesterStation = 1;
st.activeBuildings.requesterStation = 1;
ui.render();
reqEntry = ui._cache.logistics.get('requesterStation');
check('owned row: ⚙ visible', !!reqEntry && !reqEntry.cfgBtn.classList.contains('hidden'));
check('owned unconfigured row: config label hidden', !!reqEntry && reqEntry.cfgEl.classList.contains('hidden'));

// Buying still works as usual (main button), and does NOT open the modal
const buyCalls = [];
const restoreBuy = shadowMethod('buyBuilding', function (k, m) { buyCalls.push([k, m]); });
reqEntry.btn.fire('click');
restoreBuy();
check('buy button click calls sim.buyBuilding(requesterStation, 1)',
  buyCalls.length === 1 && buyCalls[0][0] === 'requesterStation' && buyCalls[0][1] === 1,
  JSON.stringify(buyCalls));
check('buy button click does NOT open config modal', !modalOpen());

// The shared quantity selector drives purchases on all building tabs.
st.buildings.stoneFurnaceIron = 1;
st.activeBuildings.stoneFurnaceIron = 1;
ui.render();
check('quantity selector is visible once two machines are owned',
  !ui._el['qty-bar'].classList.contains('hidden'));
ui.setBuyMultiplier(5);
const multiBuyCalls = [];
const restoreMultiBuy = shadowMethod('buyBuilding', function (k, m) { multiBuyCalls.push([k, m]); });
reqEntry.btn.fire('click');
check('logistics building buy uses shared 5x quantity',
  multiBuyCalls.length === 1 && multiBuyCalls[0][0] === 'requesterStation' && multiBuyCalls[0][1] === 5,
  JSON.stringify(multiBuyCalls));

st.tech.military = true;
ui.switchTab('defense');
check('shared quantity selector remains visible on defense tab',
  !ui._el['qty-bar'].classList.contains('hidden'));
const defenseEntry = ui._cache.defense.get('gunTurret');
check('defense building row is available for quantity test', !!defenseEntry);
multiBuyCalls.length = 0;
if (defenseEntry) defenseEntry.btn.fire('click');
check('defense building buy uses shared 5x quantity',
  multiBuyCalls.length === 1 && multiBuyCalls[0][0] === 'gunTurret' && multiBuyCalls[0][1] === 5,
  JSON.stringify(multiBuyCalls));
restoreMultiBuy();
ui.setBuyMultiplier(1);
ui.switchTab('logistics');

// ⚙ hidden again when not owned (row stays in grid: reqTech gate satisfied)
st.buildings.requesterStation = 0;
st.activeBuildings.requesterStation = 0;
ui.render();
reqEntry = ui._cache.logistics.get('requesterStation');
check('⚙ hidden when not owned', !!reqEntry && reqEntry.cfgBtn.classList.contains('hidden'));
st.buildings.requesterStation = 1;
st.activeBuildings.requesterStation = 1;
ui.render();

// Non-requester rows never show ⚙
const scrubEntry = ui._cache.logistics.get('scrubber');
if (scrubEntry) {
  check('non-requester row: ⚙ hidden', scrubEntry.cfgBtn.classList.contains('hidden'));
}

// =========================================================================
// PHASE 2 — owned row label shows the config (RESOURCE_DEFS names)
// =========================================================================
console.log('\n--- Phase 2: row config label ---');

st.requesterConfig = { requesterStation: { resource: 'ironPlate', target: 500 } };
ui.render();
reqEntry = ui._cache.logistics.get('requesterStation');
check('row label shows → Iron Plate (500)',
  reqEntry.cfgEl.textContent === '→ Iron Plate (500)', reqEntry.cfgEl.textContent);
check('row label visible when configured', !reqEntry.cfgEl.classList.contains('hidden'));
const ttData = ui._tooltipMap.get(reqEntry.btn);
check('tooltip mentions the request', !!ttData && /Iron Plate/.test(ttData.desc) && /500/.test(ttData.desc),
  ttData && ttData.desc);

// Unknown-resource fallback: raw key shown, no crash
st.requesterConfig.requesterStation = { resource: 'mysteryItem', target: 42 };
ui.render();
check('unknown resource falls back to raw key',
  reqEntry.cfgEl.textContent === '→ mysteryItem (42)', reqEntry.cfgEl.textContent);

// Malformed target (corrupt state): the sim read API rejects it (null) and the
// UI shape-guard hides the label instead of leaking garbage.
st.requesterConfig.requesterStation = { resource: 'ironPlate', target: 'abc' };
ui.render();
check('malformed target hides label (shape guard)',
  reqEntry.cfgEl.classList.contains('hidden'), reqEntry.cfgEl.textContent);

// Restore a sane config for the modal phases
st.requesterConfig.requesterStation = { resource: 'ironPlate', target: 500 };
ui.render();

// =========================================================================
// PHASE 3 — config modal: open, prefill, derived resource options
// =========================================================================
console.log('\n--- Phase 3: config modal ---');

reqEntry.cfgBtn.fire('click');
check('⚙ click opens modal', modalOpen());
check('modal title names the station', /Requester/i.test(ui._el['modal-title'].textContent),
  ui._el['modal-title'].textContent);

let sel = modalSelect();
let inp = modalInput();
check('modal has exactly one select', findByTag(ui._el['modal-body'], 'select').length === 1);
check('modal has exactly one input', findByTag(ui._el['modal-body'], 'input').length === 1);
check('select prefilled with configured resource', sel && sel.value === 'ironPlate', sel && sel.value);
check('input prefilled with configured target', inp && inp.value === '500', inp && inp.value);
check('input min is 1', inp && inp.min === '1', inp && inp.min);
check('status row present in modal', allText(ui._el['modal-body']).includes('Status:'));

// Recipe row (informational) when getRequesterRecipe returns a key
const recipeKey = (typeof sim.getRequesterRecipe === 'function')
  ? sim.getRequesterRecipe('requesterStation') : null;
if (recipeKey) {
  const expected = (Sim.RESOURCE_DEFS[recipeKey] && Sim.RESOURCE_DEFS[recipeKey].name) || recipeKey;
  check('recipe row shows current recipe', allText(ui._el['modal-body']).includes(expected),
    allText(ui._el['modal-body']).slice(0, 120));
} else {
  console.log('note: getRequesterRecipe returned null — recipe row skipped (informational)');
}

// Options derived from recipe outputs: craftables in, raw ores out
const opts = findByTag(sel, 'option');
const optVals = opts.map(o => o.value);
check('options include craftable outputs', ['ironPlate', 'copperPlate', 'steelPlate', 'ironGear', 'greenScience', 'blueScience']
  .every(k => optVals.includes(k)), optVals.slice(0, 8).join(','));
check('options exclude raw ores/fuels', ['ironOre', 'copperOre', 'coal', 'crudeOil', 'stone', 'uraniumOre']
  .every(k => !optVals.includes(k)));
check('options deduped', new Set(optVals).size === optVals.length);
const ironOpt = opts.find(o => o.value === 'ironPlate');
check('option labels use RESOURCE_DEFS names', ironOpt && ironOpt.textContent === 'Iron Plate',
  ironOpt && ironOpt.textContent);

// No garbage anywhere in the modal
check('modal has no NaN/undefined garbage', !BAD.test(allText(ui._el['modal-body'])) &&
  !BAD.test(allText(ui._el['modal-footer'])) && !BAD.test(ui._el['modal-title'].textContent));

// Cancel closes
footerBtn('Cancel').fire('click');
check('Cancel closes modal', !modalOpen());

// Unconfigured station: defaults (first option + 500 target)
delete st.requesterConfig.requesterStation;
reqEntry.cfgBtn.fire('click');
sel = modalSelect(); inp = modalInput();
const firstOpt = findByTag(sel, 'option')[0];
check('unconfigured: select defaults to first option', sel.value === (firstOpt && firstOpt.value), sel.value);
check('unconfigured: target defaults to 500', inp.value === '500', inp.value);
ui.closeModal();

// =========================================================================
// PHASE 4 — Save success: parsed numbers reach setRequesterConfig
// =========================================================================
console.log('\n--- Phase 4: save success ---');

st.requesterConfig.requesterStation = { resource: 'ironPlate', target: 500 };
ui.render();
reqEntry.cfgBtn.fire('click');

// Spy that records args AND delegates to the real/installed implementation
// (resolved off the instance: prototype method when sim.js landed, mock otherwise)
const setCalls = [];
const hadOwnSet = Object.prototype.hasOwnProperty.call(sim, 'setRequesterConfig');
const origSet = sim.setRequesterConfig;
sim.setRequesterConfig = function (b, r, t) {
  setCalls.push([b, r, t]);
  return (typeof origSet === 'function') ? origSet.call(sim, b, r, t) : true;
};
const restoreSet = () => { if (hadOwnSet) sim.setRequesterConfig = origSet; else delete sim.setRequesterConfig; };

sel = modalSelect(); inp = modalInput();
sel.value = 'copperPlate';
inp.value = '250';
footerBtn('Save').fire('click');

check('setRequesterConfig called once', setCalls.length === 1, JSON.stringify(setCalls));
check('called with (bKey, resource, parsed number target)',
  setCalls[0] && setCalls[0][0] === 'requesterStation' && setCalls[0][1] === 'copperPlate' &&
  setCalls[0][2] === 250 && typeof setCalls[0][2] === 'number',
  JSON.stringify(setCalls[0]) + ' types:' + (setCalls[0] ? [typeof setCalls[0][1], typeof setCalls[0][2]].join(',') : ''));
check('successful save closes modal', !modalOpen());
const savedCfg = (typeof sim.getRequesterConfig === 'function')
  ? sim.getRequesterConfig('requesterStation') : st.requesterConfig.requesterStation;
check('config persisted (resource copperPlate, target 250)',
  !!savedCfg && savedCfg.resource === 'copperPlate' && Number(savedCfg.target) === 250,
  JSON.stringify(savedCfg));
check('row label updates after save → Copper Plate (250)',
  reqEntry.cfgEl.textContent === '→ Copper Plate (250)', reqEntry.cfgEl.textContent);

restoreSet();

// =========================================================================
// PHASE 5 — Save rejection (sim returns false): inline error, modal stays open
// =========================================================================
console.log('\n--- Phase 5: save rejection ---');

const restoreReject = shadowMethod('setRequesterConfig', () => false);
reqEntry.cfgBtn.fire('click');
sel = modalSelect(); inp = modalInput();
sel.value = 'steelPlate';
inp.value = '100';
footerBtn('Save').fire('click');
check('rejected save keeps modal open', modalOpen());
let err = modalErr();
check('inline error visible on rejection', !!err && !err.classList.contains('hidden') &&
  err.textContent.length > 0, err && err.textContent);
check('rejected save error has no garbage', err && !BAD.test(err.textContent));
// config unchanged
const afterReject = (typeof sim.getRequesterConfig === 'function')
  ? sim.getRequesterConfig('requesterStation') : st.requesterConfig.requesterStation;
check('rejected save did not change config', !!afterReject && afterReject.resource === 'copperPlate',
  JSON.stringify(afterReject));
ui.closeModal();
restoreReject();

// =========================================================================
// PHASE 6 — Invalid input: client-side guard, sim never called
// =========================================================================
console.log('\n--- Phase 6: invalid input ---');

const invalidCalls = [];
const restoreInvalid = shadowMethod('setRequesterConfig', function (b, r, t) {
  invalidCalls.push([b, r, t]);
  return true;
});
reqEntry.cfgBtn.fire('click');
sel = modalSelect(); inp = modalInput();
const saveBtn = footerBtn('Save');

for (const [label, val] of [['zero', '0'], ['empty', ''], ['non-numeric', 'abc'], ['negative', '-5']]) {
  inp.value = val;
  saveBtn.fire('click');
  err = modalErr();
  check(`invalid target '${label}' shows error, modal stays open`,
    !!err && !err.classList.contains('hidden') && err.textContent.length > 0 && modalOpen(),
    `err='${err && err.textContent}' open=${modalOpen()}`);
}
check('invalid targets never reach setRequesterConfig', invalidCalls.length === 0,
  JSON.stringify(invalidCalls));

// Fixing the value and saving succeeds (same modal session)
inp.value = '75';
saveBtn.fire('click');
check('corrected target saves successfully', !modalOpen());
ui.closeModal();
restoreInvalid();

// =========================================================================
// PHASE 7 — dynamic wall repair label
// =========================================================================
console.log('\n--- Phase 7: wall repair label ---');

ui.switchTab('defense');
const wallBtn = ui._el['btn-wall-repair'];
check('btn-wall-repair exists', !!wallBtn);

// Mock the contract method → 73
const restoreWall = shadowMethod('getWallRepairCost', () => 73);
ui.render();
check('label shows mocked cost 73', wallBtn.textContent === 'Repair Walls (73 Steel Plates)',
  wallBtn.textContent);

// Non-integer → rounded
const restoreWall2 = shadowMethod('getWallRepairCost', () => 12.6);
ui.render();
check('non-integer cost rounds', wallBtn.textContent === 'Repair Walls (13 Steel Plates)',
  wallBtn.textContent);
restoreWall2();

// Garbage / non-positive → fallback 50
for (const [label, fn] of [['NaN', () => NaN], ['negative', () => -5], ['zero', () => 0], ['throwing', () => { throw new Error('x'); }]]) {
  const r = shadowMethod('getWallRepairCost', fn);
  ui.render();
  check(`cost ${label} falls back to 50`, wallBtn.textContent === 'Repair Walls (50 Steel Plates)',
    wallBtn.textContent);
  r();
}

// Method missing entirely → fallback 50
const restoreWallMissing = shadowMethod('getWallRepairCost', undefined);
ui.render();
check('missing getWallRepairCost falls back to 50',
  wallBtn.textContent === 'Repair Walls (50 Steel Plates)', wallBtn.textContent);
restoreWallMissing();
restoreWall();

// Label updates even with no walls owned (section hidden) — state stays fresh
st.buildings.stoneWall = 0; st.buildings.steelWall = 0; st.wallHP = 0;
const r73 = shadowMethod('getWallRepairCost', () => 91);
ui.render();
check('label dynamic even when walls section hidden',
  wallBtn.textContent === 'Repair Walls (91 Steel Plates)', wallBtn.textContent);
r73();

// Real-formula parity (only when sim.js has landed getWallRepairCost): the
// label must equal exactly what repairWalls() charges for the current walls.
if (REAL.wallCost) {
  st.buildings.steelWall = 1;
  st.activeBuildings.steelWall = 1;
  st.wallHP = 1000;
  ui.render();
  const realCost = sim.getWallRepairCost();
  check('label matches real getWallRepairCost (steel wall)',
    wallBtn.textContent === `Repair Walls (${realCost} Steel Plates)`,
    wallBtn.textContent + ' vs cost ' + realCost);
  st.buildings.stoneWall = 1;
  st.activeBuildings.stoneWall = 1;
  ui.render();
  const realCost2 = sim.getWallRepairCost();
  check('label tracks current cost after capacity change',
    wallBtn.textContent === `Repair Walls (${realCost2} Steel Plates)`,
    wallBtn.textContent + ' vs cost ' + realCost2);
  st.buildings.stoneWall = 0; st.buildings.steelWall = 0;
  st.activeBuildings.stoneWall = 0; st.activeBuildings.steelWall = 0;
  st.wallHP = 0;
  ui.render();
}

// =========================================================================
// PHASE 8 — oil overflow indicator on the crudeOil ledger row
// =========================================================================
console.log('\n--- Phase 8: oil overflow ---');

st.discovered.crudeOil = true;
st.resources.crudeOil = 2850;
ui.render();
let oilRow = ui._cache.resources.get('crudeOil');
check('crudeOil ledger row rendered', !!oilRow);
check('no ⚠ marker without oilOverflow', oilRow && !oilRow.nameEl.textContent.includes('⚠') &&
  !oilRow.nameEl.classList.contains('text-amber'), oilRow && oilRow.nameEl.textContent);

sim.telemetry.oilOverflow = true;
ui.render();
check('global reserve marker and ⚠ appear when oilOverflow true',
  oilRow.nameEl.textContent === 'Crude Oil [R] ⚠', oilRow.nameEl.textContent);
check('marker row is amber', oilRow.nameEl.classList.contains('text-amber'));

// Composes with the reserve [R] marker
st.minReserve.crudeOil = 100;
ui.render();
check('marker composes with [R]', oilRow.nameEl.textContent === 'Crude Oil [R] ⚠',
  oilRow.nameEl.textContent);
st.minReserve.crudeOil = 0;
ui.render();

// Only crudeOil is marked
st.discovered.ironPlate = true;
ui.render();
const ironRow = ui._cache.resources.get('ironPlate');
check('other resources never marked', ironRow && !ironRow.nameEl.textContent.includes('⚠') &&
  !ironRow.nameEl.classList.contains('text-amber'));

// Disappears when the flag clears
sim.telemetry.oilOverflow = false;
ui.render();
check('marker disappears when oilOverflow false',
  !oilRow.nameEl.textContent.includes('⚠') && !oilRow.nameEl.classList.contains('text-amber'),
  oilRow.nameEl.textContent);

// Field absent (sim lag) → no crash, no marker
delete sim.telemetry.oilOverflow;
try { ui.render(); check('no crash with tel.oilOverflow absent', true); }
catch (e) { check('no crash with tel.oilOverflow absent', false, e.message); }
check('no marker with field absent', !oilRow.nameEl.textContent.includes('⚠'));

// =========================================================================
// PHASE 9 — corrupt/missing state guards
// NOTE: getRequesterConfig is NOT shadowed to undefined during renders —
// sim.js getBuildingRates/getBuildingStatus/_stepProduction call
// this.getRequesterConfig internally, so shadowing it while rendering would
// break sim-internal calls (a state that cannot occur in production: old
// sims have no requester role at all). The UI-side typeof guard is exercised
// via a direct helper call instead; setRequesterConfig has no internal
// callers, so shadowing it during a modal save is safe.
// =========================================================================
console.log('\n--- Phase 9: corrupt/missing state guards ---');

// (a) requesterConfig null (corrupt / mid-migration state): all tabs render,
//     owned row hides its label.
st.requesterConfig = null;
let nullThrew = null;
try {
  for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
    ui.switchTab(t);
  }
} catch (e) { nullThrew = e; }
check('all tabs render with requesterConfig null', !nullThrew, nullThrew && nullThrew.message);
ui.switchTab('logistics');
reqEntry = ui._cache.logistics.get('requesterStation');
check('owned row hides label when requesterConfig null',
  !!reqEntry && reqEntry.cfgEl.classList.contains('hidden') && !reqEntry.cfgBtn.classList.contains('hidden'));

// (b) UI helper guards a missing API method + null state (direct call, no render)
const savedGetApi = sim.getRequesterConfig;
sim.getRequesterConfig = undefined;
let helperResult = 'THREW';
try { helperResult = ui._getRequesterConfig('requesterStation'); }
catch (e) { helperResult = 'THREW: ' + e.message; }
check('_getRequesterConfig guards missing API + null state', helperResult === null, String(helperResult));
sim.getRequesterConfig = savedGetApi;

// (c) Modal save with setRequesterConfig missing → inline "not available" error
const savedSetApi = sim.setRequesterConfig;
sim.setRequesterConfig = undefined;
st.requesterConfig = { requesterStation: { resource: 'ironPlate', target: 500 } };
ui.render();
reqEntry = ui._cache.logistics.get('requesterStation');
reqEntry.cfgBtn.fire('click');
check('modal opens without setRequesterConfig', modalOpen());
sel = modalSelect(); inp = modalInput();
check('modal prefills from state (select + 500)', !!sel && !!inp && inp.value === '500');
footerBtn('Save').fire('click');
err = modalErr();
check('save without API shows inline error',
  !!err && !err.classList.contains('hidden') && /not available/i.test(err.textContent),
  err && err.textContent);
check('modal stays open on API-missing save', modalOpen());
ui.closeModal();
sim.setRequesterConfig = savedSetApi;

// Restore sane state
st.requesterConfig = { requesterStation: { resource: 'ironPlate', target: 500 } };
ui.render();
check('render fine after restoring requester state', true);

// =========================================================================
// PHASE 10 — soak: ticks + every tab with requester/walls/overflow live
// =========================================================================
console.log('\n--- Phase 10: soak ---');

st.buildings.requesterStation = 1;
st.activeBuildings.requesterStation = 1;
st.buildings.stoneWall = 2;
st.wallHP = 700;
st.resources.ironPlate = 500;
st.resources.steelPlate = 500;
sim.telemetry.oilOverflow = true;
st.discovered.crudeOil = true;

let soakThrew = null;
try {
  for (let i = 0; i < 300; i++) sim.stepSingleTick();
  for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
    ui.switchTab(t);
  }
} catch (e) { soakThrew = e; }
check('300 ticks + all tabs render with batch-2 state', !soakThrew, soakThrew && soakThrew.message);

// Post-soak garbage scan across the grids that matter
const grids = [ui._cache.logistics, ui._cache.resources, ui._cache.buildings, ui._cache.defense];
let garbage = [];
for (const g of grids) {
  for (const [key, entry] of g.entries()) {
    const txt = allText(entry.el || entry);
    if (BAD.test(txt)) garbage.push(key + ': ' + txt.slice(0, 60));
  }
}
check('no NaN/undefined garbage in grids after soak', garbage.length === 0, garbage.join(' | '));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
