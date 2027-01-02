// batch5_ui_test.js — v2 Batch 5 UI tests for Factory Protocol:
//   1. Difficulty selector: row hidden while the sim API is absent; renders
//      the current tier name + color class for each of the 3 contract keys
//      (mocked getDifficultyInfo / DIFFICULTY_DEFS variants); evolution chip
//      visible only for non-normal tiers.
//   2. Difficulty modal: 3 radio-style tiers with name + desc + multipliers,
//      warning line, select + Apply calls sim.setDifficulty exactly once with
//      the chosen key, false result (or missing API) shows an inline error
//      and keeps the modal open.
//   3. Production sparklines: ring-buffer sampler pushes ~1 sample per 10
//      renders with finite values (tel.evolution contract + st.evolution
//      fallback), capped at 300; canvas draw path executes under a stubbed
//      recording 2d context (no NaN/undefined coords); visible-tab-only
//      drawing; power wrap gated on hasPower; failed getContext hides the
//      graph without crashing; clearGraphHistory empties the buffer.
//   4. History clearing: wipe flow (main.js onWipe wiring + functional
//      clearGraphHistory) and prestige confirm (doPrestige true clears,
//      false preserves).
//   5. 300-tick soak across all 6 tabs — no NaN/undefined garbage (edge_test
//      scan pattern) and no NaN in recorded canvas coordinates.
// Harness: node-html-parser patched minimal DOM (batch2/batch4 pattern:
// listener capture + fire(), live classList, timer interception). Canvas
// elements get a recording getContext stub (node-html-parser has no canvas).
// Contract mocks are installed for anything the concurrent sim.js batch-5
// changes haven't landed yet (flagged in output).
const fs = require('fs');
const path = require('path');
const hmp = require('../node_modules/node-html-parser');
const CSS_PATH = path.join(__dirname, '../public/styles.css');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js/main.js use ----
function patchEl(el) {
  if (!el || el._patched) return el;
  el._patched = true;

  if (el.style === undefined) el.style = {};
  // Listener-capturing addEventListener (needed for modal radios + buttons)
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
  // the className setter writes the attribute behind its back — rebuild it as
  // an attribute-backed view so dynamic elements behave (batch2 pattern).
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
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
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

// ---- Canvas stubs: node-html-parser has no <canvas> support, so every batch-5
// graph canvas gets a recording 2d context. Non-finite numeric coords are
// recorded in ctxBad so the soak can assert NaN-free drawing. ----
const GRAPH_CANVAS_IDS = ['graph-spm', 'graph-power', 'graph-pollution'];
const ctxCalls = {};
const ctxBad = {};
const ctxPts = {}; // polyline coordinates (moveTo/lineTo) per canvas
for (const id of GRAPH_CANVAS_IDS) { ctxCalls[id] = []; ctxBad[id] = []; ctxPts[id] = []; }

function makeCtxStub(id) {
  const calls = ctxCalls[id];
  const bad = ctxBad[id];
  const pts = ctxPts[id];
  const rec = (name) => function () {
    calls.push(name);
    if (name === 'moveTo' || name === 'lineTo') {
      pts.push([arguments[0], arguments[1]]);
    }
    for (let i = 0; i < arguments.length; i++) {
      const a = arguments[i];
      if (typeof a === 'number' && !Number.isFinite(a)) bad.push(name + ' arg' + i + '=' + a);
    }
  };
  return {
    strokeStyle: '', fillStyle: '', lineWidth: 1,
    setTransform: rec('setTransform'),
    clearRect: rec('clearRect'),
    beginPath: rec('beginPath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    stroke: rec('stroke'),
    fill: rec('fill'),
    closePath: rec('closePath')
  };
}
for (const id of GRAPH_CANVAS_IDS) {
  const el = doc.getElementById(id);
  if (el) el.getContext = function (kind) { return kind === '2d' ? makeCtxStub(id) : null; };
}
const clearCtx = (id) => { ctxCalls[id].length = 0; ctxBad[id].length = 0; ctxPts[id].length = 0; };

// ---- Timer interception: capture toast dismiss/exit handlers, never wait real time ----
const realSetTimeout = global.setTimeout;
const realClearTimeout = global.clearTimeout;
let pendingTimers = [];
global.setTimeout = function (fn, ms) { pendingTimers.push({ fn, ms, done: false }); return pendingTimers.length; };
global.clearTimeout = function (h) {
  if (typeof h === 'number' && pendingTimers[h - 1]) pendingTimers[h - 1].done = true;
};
function fireNext() {
  for (const t of pendingTimers) {
    if (t.done) continue;
    t.done = true;
    t.fn();
    return t;
  }
  return null;
}
function flushAll(max = 200) {
  let n = 0;
  while (n < max && fireNext()) n++;
  return n;
}
function resetTimers() { pendingTimers = []; }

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

// Scan every text node, title attribute and inline style value (edge_test pattern)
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

// Instance-level method shadow/restore (batch2/batch4 pattern). `sim` is
// declared below; this is only invoked after construction, so it is live.
function shadowMethod(name, fn) {
  const hadOwn = Object.prototype.hasOwnProperty.call(sim, name);
  const orig = sim[name];
  sim[name] = fn;
  return () => { if (hadOwn) sim[name] = orig; else delete sim[name]; };
}
// Simulate a missing API: own property set to a non-function value.
function hideMethod(name) { return shadowMethod(name, undefined); }

const sim = new Sim.FactorySimulation(null);
let st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }

const TABS = ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space'];

// Which contract APIs has the concurrent sim.js agent landed?
const REAL = {
  diffKey: 'difficulty' in st,
  getInfo: typeof sim.getDifficultyInfo === 'function',
  setDiff: typeof sim.setDifficulty === 'function',
  defs: !!Sim.DIFFICULTY_DEFS,
  telEvo: 'evolution' in sim.telemetry
};
console.log('sim batch-5 API status: ' + JSON.stringify(REAL) + '\n');

const diffRow = () => ui._el['def-difficulty-row'];
const diffVal = () => ui._el['def-difficulty-val'];
const diffChip = () => ui._el['def-diff-chip'];
const backdrop = () => ui._el['modal-backdrop'];
const modalBody = () => ui._el['modal-body'];
const modalFoot = () => ui._el['modal-footer'];
const isHidden = (el) => !!el && el.classList.contains('hidden');

// =========================================================================
// PHASE 0 — hygiene: fresh save renders everywhere, no garbage
// =========================================================================
console.log('--- Phase 0: fresh-save hygiene ---');

let threw = null;
try {
  ui.render();
  for (const t of TABS) ui.switchTab(t);
} catch (e) { threw = e; }
check('all tabs render on a fresh save', !threw, threw && threw.message);

let hits = collectGarbage(doc);
check('no NaN/undefined garbage across all 6 tabs (fresh)', hits.length === 0, hits.slice(0, 5).join(' | '));

// =========================================================================
// PHASE 1 — difficulty row hidden without the sim API
// =========================================================================
console.log('\n--- Phase 1: difficulty row hidden without API ---');

{
  const restore = hideMethod('getDifficultyInfo');
  ui.switchTab('defense');
  ui.render();
  check('row hidden when getDifficultyInfo absent', isHidden(diffRow()));
  check('evo chip hidden when getDifficultyInfo absent', isHidden(diffChip()));

  // Change button with no API must not open anything (early return)
  ui.closeModal();
  ui._el['btn-difficulty-change'].fire('click');
  check('openDifficultyModal no-ops without API', backdrop().classList.contains('hidden'));
  restore();
}
{
  // Shape-guard: API present but returning garbage → row still hidden
  const restore = shadowMethod('getDifficultyInfo', () => ({ nope: true }));
  ui.render();
  check('row hidden when getDifficultyInfo returns garbage', isHidden(diffRow()));
  restore();
}

// =========================================================================
// PHASE 2 — current tier name/color for each of the 3 keys (mocked)
// =========================================================================
console.log('\n--- Phase 2: tier name/color rendering (mocked API) ---');

const MOCK_DEFS = {
  normal: { key: 'normal', name: 'Normal', desc: 'Baseline biter pressure for a standard run.', evoMult: 1, waveMult: 1 },
  expert: { key: 'expert', name: 'Expert', desc: 'Faster evolution and stronger waves throughout.', evoMult: 1.5, waveMult: 1.5 },
  nightmare: { key: 'nightmare', name: 'Nightmare', desc: 'Relentless pressure for veteran commanders.', evoMult: 2.25, waveMult: 2.25 }
};
let mockKey = 'normal';
const restoreInfo = shadowMethod('getDifficultyInfo', () => Object.assign({}, MOCK_DEFS[mockKey]));

const hadDefs = Object.prototype.hasOwnProperty.call(Sim, 'DIFFICULTY_DEFS');
const origDefs = Sim.DIFFICULTY_DEFS;
Sim.DIFFICULTY_DEFS = MOCK_DEFS;

ui.switchTab('defense');

const EXPECT_COLOR = { normal: 'text-green', expert: 'text-amber', nightmare: 'text-red' };
for (const key of ['normal', 'expert', 'nightmare']) {
  mockKey = key;
  st.difficulty = key;
  ui.render();
  const val = diffVal();
  check(`row visible for '${key}'`, !isHidden(diffRow()));
  check(`row shows '${MOCK_DEFS[key].name}' for '${key}'`, val.textContent === MOCK_DEFS[key].name, val.textContent);
  const hasOnly = ['text-green', 'text-amber', 'text-red'].filter(c => val.classList.contains(c));
  check(`row has exactly one color class for '${key}' (${EXPECT_COLOR[key]})`,
    hasOnly.length === 1 && hasOnly[0] === EXPECT_COLOR[key], hasOnly.join(','));
  // Evolution chip: only for non-normal
  const chip = diffChip();
  if (key === 'normal') {
    check('chip hidden on normal', isHidden(chip));
  } else {
    check(`chip visible on ${key}`, !isHidden(chip));
    check(`chip shows name on ${key}`, chip.textContent === MOCK_DEFS[key].name, chip.textContent);
    check(`chip color ${EXPECT_COLOR[key]} on ${key}`, chip.classList.contains(EXPECT_COLOR[key]));
  }
}
mockKey = 'normal';
st.difficulty = 'normal';
ui.render();

// Variant: no DIFFICULTY_DEFS export (info-only sim) — row + chip still work
{
  // batch-6 note: sim.js now EXPORTS DIFFICULTY_DEFS, so the old
  // hadDefs-conditional restore would put the real defs back and silently
  // defeat this "without export" variant (the fallback checks below would
  // read the sim defs instead of the UI fallback). Always delete the export
  // here; MOCK_DEFS is restored at the end of the block.
  delete Sim.DIFFICULTY_DEFS;
  mockKey = 'expert';
  st.difficulty = 'expert';
  ui.render();
  check('row renders name/color without DIFFICULTY_DEFS export',
    diffVal().textContent === 'Expert' && diffVal().classList.contains('text-amber'), diffVal().textContent);
  check('tier fallback lists 3 contract keys without defs', (() => {
    const tiers = ui._getDifficultyTiers();
    return tiers.length === 3 &&
      tiers.map(t => t.key).join(',') === 'normal,expert,nightmare' &&
      tiers[1].name === 'Expert' && tiers[1].evoMult === 1.5 &&
      tiers[0].name === 'Normal' && tiers[0].evoMult === 1 &&
      tiers[2].name === 'Nightmare' && tiers[2].evoMult === 1;
  })(), JSON.stringify(ui._getDifficultyTiers()));
  // Modal still opens with the fallback list
  ui.openDifficultyModal();
  const opts = findWithClass(modalBody(), 'fp-diff-opt');
  check('modal lists 3 fallback tiers', opts.length === 3, String(opts.length));
  ui.closeModal();
  Sim.DIFFICULTY_DEFS = MOCK_DEFS;
}

// =========================================================================
// PHASE 3 — modal: 3 tiers with descs, radio selection, confirm wiring
// =========================================================================
console.log('\n--- Phase 3: difficulty modal ---');

mockKey = 'normal';
st.difficulty = 'normal';
ui.render();

let setDiffCalls = [];
let setDiffResult = true;
const restoreSet = shadowMethod('setDifficulty', (key) => {
  setDiffCalls.push(key);
  if (setDiffResult && MOCK_DEFS[key]) {
    mockKey = key;
    sim.state.difficulty = key;
  }
  return setDiffResult;
});

ui.openDifficultyModal();
check('modal title is Difficulty', ui._el['modal-title'].textContent === 'Difficulty', ui._el['modal-title'].textContent);

const optRows = findWithClass(modalBody(), 'fp-diff-opt');
check('modal lists 3 tiers', optRows.length === 3, String(optRows.length));

const radios = [];
const descsSeen = [];
for (const opt of optRows) {
  // node-html-parser has no property→attribute reflection, so ui.js's
  // `radio.type = 'radio'` is invisible to getAttribute — match the tag.
  const inp = (opt.childNodes || []).find(c => c && c.nodeType === 1 && c.rawTagName === 'input');
  if (inp) radios.push(inp);
  const meta = (opt.childNodes || []).find(c => c && c.nodeType === 1 && ((c.getAttribute && c.getAttribute('class')) || '').includes('fp-diff-opt-meta'));
  const desc = (opt.childNodes || []).find(c => c && c.nodeType === 1 && ((c.getAttribute && c.getAttribute('class')) || '').includes('fp-diff-opt-desc'));
  descsSeen.push({
    meta: meta ? meta.textContent : '',
    desc: desc ? desc.textContent : ''
  });
}
check('3 radio inputs rendered', radios.length === 3, String(radios.length));
check('every tier shows its desc', descsSeen.every((d, i) =>
  d.desc === MOCK_DEFS[['normal', 'expert', 'nightmare'][i]].desc),
  JSON.stringify(descsSeen.map(d => d.desc)));
check('every tier shows evo/wave multipliers',
  descsSeen[0].meta === 'evo ×1 · waves ×1' &&
  descsSeen[1].meta === 'evo ×1.5 · waves ×1.5' &&
  descsSeen[2].meta === 'evo ×2.25 · waves ×2.25',
  JSON.stringify(descsSeen.map(d => d.meta)));
check('warning line mentions immediate biter pressure',
  allText(modalBody()).includes('biter pressure immediately'), allText(modalBody()).slice(0, 120));
check('current tier pre-selected (normal)', radios[0] && radios[0].checked === true &&
  radios[1].checked === false && radios[2].checked === false,
  JSON.stringify(radios.map(r => r.checked)));
check('selected row highlighted', optRows[0].classList.contains('fp-diff-opt-selected') &&
  !optRows[1].classList.contains('fp-diff-opt-selected'));

// Select Expert via its radio change event
radios[1].fire('change', { target: radios[1] });
check('change moves selection: expert checked, normal cleared',
  radios[1].checked === true && radios[0].checked === false,
  JSON.stringify(radios.map(r => r.checked)));
check('change moves highlight to expert row',
  optRows[1].classList.contains('fp-diff-opt-selected') && !optRows[0].classList.contains('fp-diff-opt-selected'));

// Apply → setDifficulty called exactly once with 'expert'; modal closes
setDiffCalls = [];
const applyBtn = (modalFoot().childNodes || []).find(c => c && c.nodeType === 1 && allText(c) === 'Apply');
check('Apply button present', !!applyBtn);
applyBtn.fire('click');
check('setDifficulty called once with the selected key',
  setDiffCalls.length === 1 && setDiffCalls[0] === 'expert', JSON.stringify(setDiffCalls));
check('modal closed on success', backdrop().classList.contains('hidden'));
ui.render();
check('row reflects new tier after success',
  diffVal().textContent === 'Expert' && diffVal().classList.contains('text-amber') && !isHidden(diffRow()),
  diffVal().textContent);
check('chip now visible (expert)', !isHidden(diffChip()) && diffChip().textContent === 'Expert');

// =========================================================================
// PHASE 4 — rejected change → inline error, modal stays open
// =========================================================================
console.log('\n--- Phase 4: rejection → inline error ---');

setDiffResult = false;
setDiffCalls = [];
ui.openDifficultyModal();
{
  const rs = findWithClass(modalBody(), 'fp-diff-opt');
  const nightmareRadio = (rs[2].childNodes || []).find(c => c && c.nodeType === 1 && c.rawTagName === 'input');
  nightmareRadio.fire('change', { target: nightmareRadio });
  const ab = (modalFoot().childNodes || []).find(c => c && c.nodeType === 1 && allText(c) === 'Apply');
  ab.fire('click');
  check('setDifficulty called once (nightmare)', setDiffCalls.length === 1 && setDiffCalls[0] === 'nightmare',
    JSON.stringify(setDiffCalls));
  check('modal stays open on false result', !backdrop().classList.contains('hidden'));
  const err = (modalBody().childNodes || []).find(c => c && c.nodeType === 1 && ((c.getAttribute && c.getAttribute('class')) || '').includes('fp-modal-err'));
  check('inline error visible', !!err && !err.classList.contains('hidden') && err.textContent.length > 0,
    err && err.textContent);
  check('no garbage in error text', !!err && !BAD.test(err.textContent), err && err.textContent);
}
ui.closeModal();

// Missing setDifficulty API → same inline-error path
{
  const restoreSetDiff = hideMethod('setDifficulty');
  ui.openDifficultyModal();
  const ab = (modalFoot().childNodes || []).find(c => c && c.nodeType === 1 && allText(c) === 'Apply');
  ab.fire('click');
  check('missing setDifficulty → inline error, modal open',
    !backdrop().classList.contains('hidden') && allText(modalBody()).includes('not available'),
    allText(modalBody()).slice(0, 140));
  ui.closeModal();
  restoreSetDiff();
}
setDiffResult = true;
mockKey = 'normal';
sim.state.difficulty = 'normal';
ui.render();

// =========================================================================
// PHASE 5 — sparkline sampler + canvas draw path
// =========================================================================
console.log('\n--- Phase 5: sparkline sampler + canvas ---');

ui.clearGraphHistory();
check('clearGraphHistory empties buffer', ui._graphSamples.length === 0 && ui._graphRenderCount === 0);

// The single-column mobile grid must be allowed to shrink below its children's
// intrinsic width (the factory controls and graph row otherwise widen panels).
{
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const mobileLayout = css.match(/@media\s*\(max-width:\s*1080px\)\s*\{[^}]*\.fp-layout\s*\{[^}]*\}[^}]*\}/);
  check('mobile layout uses a shrinkable grid track and panels',
    !!mobileLayout &&
    /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(mobileLayout[0]) &&
    /\.fp-layout\s*>\s*\.kg-panel\s*\{\s*min-width:\s*0;/.test(mobileLayout[0]));
  const mobileButtons = css.match(/@media\s*\(max-width:\s*640px\)\s*\{[^}]*\.fp-btn-grid\s*\{[^}]*\}/);
  const buildingRows = css.match(/\.fp-manual-row,\s*\.fp-bld-row\s*\{[^}]*\}/);
  check('mobile building grid and slider rows can shrink without horizontal overflow',
    !!mobileButtons &&
    /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(mobileButtons[0]) &&
    !!buildingRows && /min-width:\s*0/.test(buildingRows[0]));
}

// Sampler cadence: 1 sample per 10 renders, finite values, st.evolution fallback
{
  const tel = sim.telemetry;
  const hadTelEvo = 'evolution' in tel;
  delete tel.evolution; // force the documented st.evolution fallback
  tel.spm = 5;
  tel.kwProduced = 100;
  tel.kwDemand = 50;
  tel.pollutionPerMin = 10;
  sim.state.evolution = 0.05;

  for (let i = 0; i < 25; i++) ui.render();
  check('sampler pushed 2 samples over 25 renders', ui._graphSamples.length === 2, String(ui._graphSamples.length));
  const s = ui._graphSamples[ui._graphSamples.length - 1];
  check('sample shape: spm/kwProduced/kwDemand/pollution/evolution',
    s && ['spm', 'kwProduced', 'kwDemand', 'pollution', 'evolution'].every(k => k in s), s && JSON.stringify(s));
  check('sample values match telemetry (evolution from st fallback ×100)',
    s.spm === 5 && s.kwProduced === 100 && s.kwDemand === 50 && s.pollution === 10 && s.evolution === 5,
    JSON.stringify(s));
  check('all sample values finite', ui._graphSamples.every(sm =>
    Object.values(sm).every(v => Number.isFinite(v))));

  // tel.evolution contract path wins when present
  tel.evolution = 0.123;
  ui.clearGraphHistory();
  for (let i = 0; i < 10; i++) ui.render();
  check('tel.evolution contract path sampled (0.123 → 12.3)',
    ui._graphSamples.length === 1 && ui._graphSamples[0].evolution === 12.3,
    JSON.stringify(ui._graphSamples[0]));
  if (hadTelEvo) tel.evolution = 0; else delete tel.evolution;
}

// Ring buffer caps at 300 (pre-fill to 299, then let one sampled render push
// past the cap — 3000 real renders would be needlessly slow for this check)
ui.clearGraphHistory();
for (let i = 0; i < 299; i++) {
  ui._graphSamples.push({ spm: 0, kwProduced: 0, kwDemand: 0, pollution: 0, evolution: 0 });
}
ui._graphRenderCount = 9; // next render hits the %10 sampling cadence
ui.render();
check('ring buffer capped at 300 samples', ui._graphSamples.length === 300, String(ui._graphSamples.length));
check('newest sample lands at buffer tail (FIFO)',
  ui._graphSamples[ui._graphSamples.length - 1].spm === sim.telemetry.spm,
  String(ui._graphSamples[ui._graphSamples.length - 1].spm));

// Draw path: science tab → SPM graph (≥2 samples → polyline + fill)
clearCtx('graph-spm');
ui.switchTab('science');
ui.render();
check('science draw: clearRect + beginPath + moveTo + lineTo + stroke',
  ['clearRect', 'beginPath', 'moveTo', 'lineTo', 'stroke'].every(c => ctxCalls['graph-spm'].includes(c)),
  ctxCalls['graph-spm'].slice(0, 12).join(','));
check('science draw: subtle fill for SPM series', ctxCalls['graph-spm'].includes('fill'));
check('science draw: no NaN/undefined canvas coords', ctxBad['graph-spm'].length === 0,
  ctxBad['graph-spm'].slice(0, 3).join(' | '));

// Factory tab → power graph (two series: produced filled + demand line), gated on hasPower
{
  st.buildings.steamPowerUnit = 0;
  sim.telemetry.kwDemand = 0;
  ui.switchTab('factory');
  ui.render();
  check('power wrap hidden without power sources', isHidden(ui._el['power-graph-wrap']));
  clearCtx('graph-power');
  ui.render();
  check('power wrap hidden → no draw calls', ctxCalls['graph-power'].length === 0, String(ctxCalls['graph-power'].length));

  st.buildings.steamPowerUnit = 1;
  ui.render();
  check('power wrap visible with steamPowerUnit', !isHidden(ui._el['power-graph-wrap']));
  clearCtx('graph-power');
  ui.render();
  const strokes = ctxCalls['graph-power'].filter(c => c === 'stroke').length;
  check('power draw: 2 series → ≥2 strokes', strokes >= 2, String(strokes));
  check('power draw: produced series fills', ctxCalls['graph-power'].includes('fill'));
  check('power draw: no NaN/undefined canvas coords', ctxBad['graph-power'].length === 0,
    ctxBad['graph-power'].slice(0, 3).join(' | '));
}

// Defense tab → pollution graph
clearCtx('graph-pollution');
ui.switchTab('defense');
ui.render();
check('defense draw: pollution stroke present', ctxCalls['graph-pollution'].includes('stroke'));
check('defense draw: no NaN/undefined canvas coords', ctxBad['graph-pollution'].length === 0,
  ctxBad['graph-pollution'].slice(0, 3).join(' | '));

// Zero-variance windows → flat line at mid-height. Geometry: padTop=2,
// plotH = 28 - 2 - 2 = 24 → midY = 2 + 12 = 14.
ui.clearGraphHistory();
for (let i = 0; i < 6; i++) {
  ui._graphSamples.push({ spm: 0, kwProduced: 0, kwDemand: 0, pollution: 10, evolution: 0 });
}
clearCtx('graph-pollution');
ui.render(); // defense tab still active
check('constant non-zero window → flat line at mid-height',
  ctxCalls['graph-pollution'].includes('stroke') &&
  ctxPts['graph-pollution'].length >= 2 &&
  ctxPts['graph-pollution'].every(p => p[1] === 14),
  JSON.stringify(ctxPts['graph-pollution'].slice(0, 4)));

ui.clearGraphHistory();
for (let i = 0; i < 6; i++) {
  ui._graphSamples.push({ spm: 0, kwProduced: 0, kwDemand: 0, pollution: 0, evolution: 0 });
}
clearCtx('graph-pollution');
ui.render();
check('all-zero window → flat line at mid-height',
  ctxCalls['graph-pollution'].includes('stroke') &&
  ctxPts['graph-pollution'].length >= 2 &&
  ctxPts['graph-pollution'].every(p => p[1] === 14),
  JSON.stringify(ctxPts['graph-pollution'].slice(0, 4)));

// Tab-hidden skips draws
clearCtx('graph-spm');
clearCtx('graph-pollution');
ui.switchTab('factory');
ui.render();
check('switching away skips science graph draws', ctxCalls['graph-spm'].length === 0, String(ctxCalls['graph-spm'].length));
check('switching away skips defense graph draws', ctxCalls['graph-pollution'].length === 0, String(ctxCalls['graph-pollution'].length));

// getContext failure → wrap hidden, no crash, no further draws
{
  const cv = ui._el['graph-spm'];
  const savedGetContext = cv.getContext;
  delete ui._graphCtx['graph-spm'];
  ui._graphFailed.delete('graph-spm');
  cv.getContext = function () { throw new Error('no canvas here'); };
  ui.switchTab('science');
  let t2 = null;
  try { ui.render(); } catch (e) { t2 = e; }
  check('throwing getContext does not crash render', !t2, t2 && t2.message);
  check('failed canvas hides its wrap', isHidden(ui._el['spm-graph-wrap']));
  cv.getContext = function () { return null; }; // null-context variant
  delete ui._graphCtx['graph-spm'];
  ui._graphFailed.delete('graph-spm');
  ui._el['spm-graph-wrap'].classList.remove('hidden');
  t2 = null;
  try { ui.render(); } catch (e) { t2 = e; }
  check('null getContext does not crash render', !t2, t2 && t2.message);
  check('null context also hides the wrap', isHidden(ui._el['spm-graph-wrap']));
  // Restore a working stub for later phases
  cv.getContext = savedGetContext;
  delete ui._graphCtx['graph-spm'];
  ui._graphFailed.delete('graph-spm');
  ui._el['spm-graph-wrap'].classList.remove('hidden');
}

// =========================================================================
// PHASE 6 — wipe clears graph history
// =========================================================================
console.log('\n--- Phase 6: wipe clears history ---');

ui.clearGraphHistory();
for (let i = 0; i < 15; i++) ui.render();
check('samples rebuilt before wipe', ui._graphSamples.length === 1, String(ui._graphSamples.length));
ui.clearGraphHistory();
check('clearGraphHistory empties buffer + resets cadence',
  ui._graphSamples.length === 0 && ui._graphRenderCount === 0);

// main.js onWipe wiring (static check — main.js bootstraps outside this harness)
{
  const mainSrc = fs.readFileSync(path.join(__dirname, '../public/main.js'), 'utf8');
  const wipeBlock = mainSrc.match(/onWipe\(\)\s*\{[\s\S]*?\n      \}/);
  check('main.js onWipe calls ui.clearGraphHistory()',
    !!wipeBlock && wipeBlock[0].includes('ui.clearGraphHistory()'),
    wipeBlock ? wipeBlock[0].replace(/\s+/g, ' ').slice(0, 160) : '(onWipe not found)');
}

// =========================================================================
// PHASE 7 — prestige confirm clears history (true) / preserves (false)
// =========================================================================
console.log('\n--- Phase 7: prestige clears history ---');

ui.clearGraphHistory();
for (let i = 0; i < 15; i++) ui.render();
check('samples rebuilt before prestige', ui._graphSamples.length === 1, String(ui._graphSamples.length));

st.rocketsLaunched = 1; // doPrestige gate
ui.switchTab('space');
ui.openPrestigeConfirmModal();
const confirmBtn = (modalFoot().childNodes || []).find(c => c && c.nodeType === 1 && allText(c) === 'Confirm');
check('prestige confirm button present', !!confirmBtn);
confirmBtn.fire('click');
check('doPrestige success → graph history cleared', ui._graphSamples.length === 0, String(ui._graphSamples.length));
check('prestige modal closed', backdrop().classList.contains('hidden'));
flushAll();
const stack = ui._el['toast-stack'];
stack.childNodes.length = 0; // drop the ascension toast for later phases
resetTimers();
st = sim.state; // doPrestige replaced the state object

// Failed prestige (no rockets after the reset) must NOT clear history
ui.clearGraphHistory();
for (let i = 0; i < 15; i++) ui.render();
check('samples rebuilt before failed prestige', ui._graphSamples.length === 1);
ui.openPrestigeConfirmModal();
const confirmBtn2 = (modalFoot().childNodes || []).find(c => c && c.nodeType === 1 && allText(c) === 'Confirm');
confirmBtn2.fire('click');
check('doPrestige failure → history preserved', ui._graphSamples.length === 1, String(ui._graphSamples.length));
ui.closeModal();
flushAll();
stack.childNodes.length = 0;
resetTimers();

// =========================================================================
// PHASE 8 — 300-tick soak across all tabs, garbage + canvas-coord scan
// =========================================================================
console.log('\n--- Phase 8: 300-tick soak ---');

ui.clearGraphHistory();
threw = null;
try {
  for (let i = 0; i < 300; i++) {
    sim.stepSingleTick();
    if (i % 25 === 0) {
      ui.switchTab(TABS[(i / 25) % TABS.length]);
      ui.render();
    }
  }
  for (const t of TABS) ui.switchTab(t);
  ui.render();
} catch (e) { threw = e; }
check('300-tick soak + all tabs render clean', !threw, threw && threw.message);

hits = collectGarbage(doc);
check('no NaN/undefined garbage after soak (all tabs)', hits.length === 0, hits.slice(0, 5).join(' | '));

const badCanvas = GRAPH_CANVAS_IDS.filter(id => ctxBad[id].length > 0);
check('no NaN/undefined canvas coords across the soak', badCanvas.length === 0,
  badCanvas.map(id => id + ': ' + ctxBad[id][0]).join(' | '));
check('samples still finite + capped after soak',
  ui._graphSamples.length > 0 && ui._graphSamples.length <= 300 &&
  ui._graphSamples.every(sm => Object.values(sm).every(v => Number.isFinite(v))),
  String(ui._graphSamples.length));

// Difficulty row still consistent at the end of the soak (normal → chip hidden)
ui.switchTab('defense');
ui.render();
check('difficulty row intact after soak', !isHidden(diffRow()) && diffVal().textContent === 'Normal',
  diffVal().textContent);
check('chip hidden on normal after soak', isHidden(diffChip()));

// ---- restore real timers, summarize ----
global.setTimeout = realSetTimeout;
global.clearTimeout = realClearTimeout;

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);