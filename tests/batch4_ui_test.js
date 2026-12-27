// batch4_ui_test.js — v2 Batch 4 UI tests for Factory Protocol:
//   1. Toast stack container exists (#toast-stack in index.html).
//   2. Achievement toasts: mid-session unlock → toast with name + desc line;
//      first-render seeding (loaded save with pre-earned achievements stays
//      silent); prestige-preserved achievements produce NO toasts while a
//      genuinely new unlock (ascension) still does; max 3 visible + queue;
//      click-to-dismiss; timer-driven auto-dismiss with the handler invoked
//      directly (setTimeout/clearTimeout are intercepted — no real timers).
//   3. Grid storage chip: hidden at capacity 0; 'Grid: X / Y MJ (Z%)' with
//      correct kJ→MJ math at capacity > 0; telemetry fallback + NaN guards.
//   4. Protocol Complete: gold-toned toast on mid-session flip; silent when
//      already complete at load; re-arms after the flag drops.
//   5. Prestige panel shows whatever getProductionMult() returns (the
//      protocol +5% needs no separate UI math).
//   6. Accumulator building def auto-renders in its tab grid (real def when
//      the concurrent sim.js change has landed, contract mock otherwise).
//   7. 300-tick soak across all 6 tabs — no NaN/undefined garbage
//      (edge_test's scan pattern).
// Harness: node-html-parser patched minimal DOM (batch2_ui_test pattern:
// listener capture + fire(), live classList). Contract mocks are installed
// for anything the concurrent sim.js batch-4 changes haven't landed yet
// (flagged in output).
const fs = require('fs');
const hmp = require('C:/Users/Bits/Downloads/engame/node_modules/node-html-parser');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js/main.js use ----
function patchEl(el) {
  if (!el || el._patched) return el;
  el._patched = true;

  if (el.style === undefined) el.style = {};
  // Listener-capturing addEventListener (needed for click-to-dismiss toasts)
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

// ---- Timer interception: capture dismiss/exit handlers, never wait real time ----
const realSetTimeout = global.setTimeout;
const realClearTimeout = global.clearTimeout;
let pendingTimers = [];
global.setTimeout = function (fn, ms) { pendingTimers.push({ fn, ms, done: false }); return pendingTimers.length; };
global.clearTimeout = function (h) {
  if (typeof h === 'number' && pendingTimers[h - 1]) pendingTimers[h - 1].done = true;
};
// Fire the oldest pending (non-consumed/cleared) timer; returns it or null.
function fireNext() {
  for (const t of pendingTimers) {
    if (t.done) continue;
    t.done = true;
    t.fn();
    return t;
  }
  return null;
}
// Fire everything (callbacks may schedule more) up to a safety cap.
function flushAll(max = 100) {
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

const TABS = ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space'];

// Scan every text node, title attribute and inline style value (edge_test pattern)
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

// Instance-level method shadow/restore (batch2 pattern). `sim` is declared
// below; this is only invoked after construction, so the reference is live.
function shadowMethod(name, fn) {
  const hadOwn = Object.prototype.hasOwnProperty.call(sim, name);
  const orig = sim[name];
  sim[name] = fn;
  return () => { if (hadOwn) sim[name] = orig; else delete sim[name]; };
}

const sim = new Sim.FactorySimulation(null);
let st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }

const stack = ui._el['toast-stack'];
const toasts = () => stack.childNodes.filter(n => n && n.nodeType === 1);
const clearStack = () => { stack.childNodes.length = 0; };

// Which contract APIs has the concurrent sim.js agent landed?
const REAL = {
  accDef: !!Sim.BUILDING_DEFS.accumulator,
  getCap: typeof sim.getAccumulatorCapacity === 'function',
  telKJ: 'storedEnergyKJ' in sim.telemetry,
  telCap: 'storedEnergyCapacity' in sim.telemetry,
  telPct: 'energyStoragePct' in sim.telemetry,
  protocol: 'protocolComplete' in st,
  protoAch: (Sim.ACHIEVEMENT_DEFS || []).some(d => d && d.id === 'protocol_complete')
};
console.log('sim batch-4 API status: ' + JSON.stringify(REAL) + '\n');

// =========================================================================
// PHASE 0 — hygiene: batch-4 fields absent (sim lag), everything renders
// =========================================================================
console.log('--- Phase 0: fresh-save hygiene (batch-4 fields absent) ---');

delete st.protocolComplete;
delete sim.telemetry.storedEnergyKJ;
delete sim.telemetry.storedEnergyCapacity;
delete sim.telemetry.energyStoragePct;

let threw = null;
try {
  ui.render();
  for (const t of TABS) ui.switchTab(t);
} catch (e) { threw = e; }
check('all tabs render with batch-4 fields absent', !threw, threw && threw.message);

let hits = collectGarbage(doc);
check('no NaN/undefined garbage across all 6 tabs (fresh)', hits.length === 0, hits.slice(0, 5).join(' | '));
check('grid chip hidden with no capacity data', ui._el['top-grid'].classList.contains('hidden'));

// =========================================================================
// PHASE 1 — toast stack container exists
// =========================================================================
console.log('\n--- Phase 1: toast stack container ---');

check('ui collects #toast-stack', !!stack);
check('#toast-stack exists in index.html', doc.getElementById('toast-stack') === stack);
check('stack starts empty', toasts().length === 0);

// =========================================================================
// PHASE 2 — first render after load is SILENT (seeding, not toasting)
// =========================================================================
console.log('\n--- Phase 2: first-render seeding ---');

check('fresh save: no toasts on first render', toasts().length === 0, String(toasts().length));

// Loaded save with pre-earned achievements → no toast spam on first render
resetTimers();
clearStack();
{
  const saved = sim.getInitialState();
  saved.achievements = { first_plate: Date.now(), first_assembler: Date.now(), millionaire: Date.now() };
  const sim2 = new Sim.FactorySimulation(saved);
  const ui2 = new FactoryUI(sim2, {});
  ui2.render();
  check('loaded save (pre-earned achievements): NO toast on first render', toasts().length === 0,
    toasts().map(t => allText(t)).join(' | '));
  check('loaded save: remembered set seeded from list', ui2._achSeen instanceof Set && ui2._achSeen.size === 3,
    String(ui2._achSeen && ui2._achSeen.size));
}
clearStack();

// Loaded save with protocolComplete already true → no banner on first render
{
  const saved = sim.getInitialState();
  saved.protocolComplete = true;
  const sim3 = new Sim.FactorySimulation(saved);
  const ui3 = new FactoryUI(sim3, {});
  ui3.render();
  check('loaded save (protocolComplete): NO banner on first render', toasts().length === 0,
    toasts().map(t => allText(t)).join(' | '));
  check('protocol watcher seeded true', ui3._protocolSeen === true);
}
clearStack();
resetTimers();

// =========================================================================
// PHASE 3 — mid-session achievement unlock → toast; click + timer dismissal
// =========================================================================
console.log('\n--- Phase 3: achievement toast (mid-session) ---');

st = sim.state;
st.achievements.first_plate = Date.now();
ui.render();

check('new achievement during session → 1 toast', toasts().length === 1, String(toasts().length));
let toastEl = toasts()[0];
check('toast shows 🏆 + name', !!toastEl && allText(toastEl).includes('🏆 First Plate'), toastEl && allText(toastEl));
check('toast shows desc line', !!toastEl && allText(toastEl).includes('Produce your first Iron Plate.'),
  toastEl && allText(toastEl));
check('auto-dismiss timer is ~5s', pendingTimers.some(t => t.ms === 5000 && !t.done),
  JSON.stringify(pendingTimers.map(t => t.ms)));

// Click to dismiss → exit class now, DOM removal via the exit timer
if (toastEl) toastEl.fire('click');
check('click dismiss adds fp-toast-out', !!toastEl && toastEl.classList.contains('fp-toast-out'));
check('exit timer ~220ms scheduled', pendingTimers.some(t => t.ms === 220 && !t.done),
  JSON.stringify(pendingTimers.map(t => t.ms)));
flushAll();
check('toast removed from stack after timers fire', toasts().length === 0, String(toasts().length));
check('ui._toasts bookkeeping empty', ui._toasts.length === 0);

// Dedup: same achievement again → no re-toast
ui.render();
check('already-seen achievement does not re-toast', toasts().length === 0);
clearStack();
resetTimers();

// =========================================================================
// PHASE 4 — max 3 visible, overflow queues
// =========================================================================
console.log('\n--- Phase 4: max 3 visible + queue ---');

const granted5 = ['first_assembler', 'first_power', 'evo_awakening', 'first_repel', 'fortified'];
for (const id of granted5) st.achievements[id] = Date.now();
ui.render();

check('3 toasts visible (max)', toasts().length === 3, String(toasts().length));
check('2 queued', ui._toastQueue.length === 2, String(ui._toastQueue.length));
const visibleTitles = ui._toasts.map(e => e.el.childNodes[0].textContent);
const queuedTitles = ui._toastQueue.map(o => o.title);
const titleSet = new Set(granted5.map(id => {
  const list = sim.getAchievementList() || [];
  const d = list.find(a => a && a.id === id);
  return `🏆 ${d ? d.name : id}`;
}));
check('visible titles are from the granted set', visibleTitles.every(t => titleSet.has(t)), visibleTitles.join(' | '));
check('queued titles are from the granted set', queuedTitles.every(t => titleSet.has(t)), queuedTitles.join(' | '));
check('visible + queued cover all 5 unlocks',
  new Set([...visibleTitles, ...queuedTitles]).size === 5,
  [...visibleTitles, ...queuedTitles].join(' | '));

// Dismiss one → a queued toast slides in (slot freed immediately)
fireNext();
check('dismiss frees slot: queue drained by one', ui._toastQueue.length === 1, String(ui._toastQueue.length));
check('active toasts back to 3 (one exiting + two + one new)', ui._toasts.length === 3, String(ui._toasts.length));
check('exiting toast still in DOM (fade-out pending)', toasts().length === 4, String(toasts().length));
flushAll();
check('all 5 toasts dismissed: stack empty', toasts().length === 0, String(toasts().length));
check('queue empty', ui._toastQueue.length === 0);
clearStack();
resetTimers();

// =========================================================================
// PHASE 5 — prestige: preserved achievements stay silent; new ones toast
// =========================================================================
console.log('\n--- Phase 5: prestige preservation ---');

// Grant one more, then simulate a prestige-style reset that preserves them
st.achievements.nest_crusher = Date.now();
ui.render();
check('grant before reset → toast', toasts().length === 1);
flushAll();
clearStack();

const achCopy = JSON.parse(JSON.stringify(sim.state.achievements));
sim.state = Object.assign(sim.getInitialState(), { achievements: achCopy });
st = sim.state;
ui.render();
check('prestige-style reset preserving achievements → NO toasts', toasts().length === 0,
  toasts().map(t => allText(t)).join(' | '));

// Real doPrestige: achievements preserved, but 'ascension' is genuinely new
st.rocketsLaunched = 1;
check('doPrestige accepted', sim.doPrestige() === true);
st = sim.state;
ui.render();
check('doPrestige → only the genuinely new unlock toasts', toasts().length === 1,
  toasts().map(t => allText(t)).join(' | '));
check('that toast is 🏆 Ascension', toasts().length === 1 && allText(toasts()[0]).includes('🏆 Ascension'),
  toasts().length === 1 ? allText(toasts()[0]) : '');
flushAll();
clearStack();
resetTimers();

// =========================================================================
// PHASE 6 — grid storage chip (capacity gating + kJ→MJ math + guards)
// =========================================================================
console.log('\n--- Phase 6: grid storage chip ---');

let capKJ = 0;
const restoreCap = shadowMethod('getAccumulatorCapacity', () => capKJ);

// 6a: capacity 0 → hidden, regardless of telemetry
capKJ = 0;
sim.telemetry.storedEnergyKJ = 0;
sim.telemetry.storedEnergyCapacity = 0;
sim.telemetry.energyStoragePct = 0;
ui.render();
check('capacity 0 → chip hidden', ui._el['top-grid'].classList.contains('hidden'));

// 6b: capacity > 0 → 'Grid: X / Y MJ (Z%)' with correct math
capKJ = 5000;
sim.telemetry.storedEnergyKJ = 1234;
sim.telemetry.storedEnergyCapacity = 5000;
sim.telemetry.energyStoragePct = 24.68;
ui.render();
check('capacity > 0 → chip visible', !ui._el['top-grid'].classList.contains('hidden'));
check('chip text: Grid: 1.2 / 5.0 MJ (25%)',
  allText(ui._el['top-grid']).includes('Grid: 1.2 / 5.0 MJ (25%)'), allText(ui._el['top-grid']));
check('fill bar width = energyStoragePct', ui._el['top-grid-bar'].style.width === '24.68%',
  ui._el['top-grid-bar'].style.width);

// 6c: API throws → fall back to tel.storedEnergyCapacity
const restoreThrow = shadowMethod('getAccumulatorCapacity', () => { throw new Error('boom'); });
sim.telemetry.storedEnergyKJ = 0;
sim.telemetry.storedEnergyCapacity = 2000;
sim.telemetry.energyStoragePct = 0;
ui.render();
check('throwing capacity API → telemetry fallback renders',
  allText(ui._el['top-grid']).includes('Grid: 0.0 / 2.0 MJ (0%)'), allText(ui._el['top-grid']));
restoreThrow();

// 6d: garbage telemetry (NaN / undefined) → sanitized, no crash, no garbage
capKJ = 5000;
sim.telemetry.storedEnergyKJ = NaN;
sim.telemetry.storedEnergyCapacity = 5000;
sim.telemetry.energyStoragePct = undefined;
ui.render();
check('NaN/undefined telemetry sanitized',
  allText(ui._el['top-grid']).includes('Grid: 0.0 / 5.0 MJ (0%)'), allText(ui._el['top-grid']));
check('no garbage in chip text', !BAD.test(allText(ui._el['top-grid'])), allText(ui._el['top-grid']));

// 6e: telemetry fields absent entirely (sim lag the other way) → API still drives
delete sim.telemetry.storedEnergyKJ;
delete sim.telemetry.storedEnergyCapacity;
delete sim.telemetry.energyStoragePct;
capKJ = 0;
ui.render();
check('API 0 + telemetry absent → hidden', ui._el['top-grid'].classList.contains('hidden'));
capKJ = 3000;
ui.render();
check('API 3000 + telemetry absent → Grid: 0.0 / 3.0 MJ (0%)',
  allText(ui._el['top-grid']).includes('Grid: 0.0 / 3.0 MJ (0%)'), allText(ui._el['top-grid']));
restoreCap();

// =========================================================================
// PHASE 7 — Protocol Complete celebration
// =========================================================================
console.log('\n--- Phase 7: protocol complete banner ---');

st = sim.state;
st.protocolComplete = true;
ui.render();
check('mid-session flip → gold toast', toasts().length === 1, String(toasts().length));
let goldEl = toasts()[0];
check('banner text exact', !!goldEl &&
  allText(goldEl) === 'THE PROTOCOL IS COMPLETE — +5% permanent production.', goldEl && allText(goldEl));
check('banner has gold class', !!goldEl && goldEl.classList.contains('fp-toast-gold'));
check('banner timer is ~8s', pendingTimers.some(t => t.ms === 8000 && !t.done),
  JSON.stringify(pendingTimers.map(t => t.ms)));
flushAll();
clearStack();
resetTimers();

// Re-arm: flag drops (wipe) then completes again → banner fires again
st.protocolComplete = false;
ui.render();
st.protocolComplete = true;
ui.render();
check('banner re-arms after flag drop + re-complete', toasts().length === 1, String(toasts().length));
flushAll();
clearStack();
resetTimers();

// =========================================================================
// PHASE 8 — 300-tick soak across all tabs, garbage scan
// =========================================================================
console.log('\n--- Phase 8: 300-tick soak ---');

const restoreCapSoak = shadowMethod('getAccumulatorCapacity', () => 5000);
sim.telemetry.storedEnergyKJ = 1234;
sim.telemetry.storedEnergyCapacity = 5000;
sim.telemetry.energyStoragePct = 24.68;

threw = null;
try {
  for (let i = 0; i < 300; i++) sim.stepSingleTick();
  for (const t of TABS) ui.switchTab(t);
} catch (e) { threw = e; }
check('300-tick soak + all tabs render clean', !threw, threw && threw.message);

hits = collectGarbage(doc);
check('no NaN/undefined garbage after soak (all tabs)', hits.length === 0, hits.slice(0, 5).join(' | '));
check('grid chip still sane during soak',
  ui._el['top-grid'].classList.contains('hidden') || !BAD.test(allText(ui._el['top-grid'])),
  allText(ui._el['top-grid']));
restoreCapSoak();
flushAll();
clearStack();
resetTimers();

// =========================================================================
// PHASE 9 — prestige panel renders getProductionMult verbatim (+5% protocol)
// =========================================================================
console.log('\n--- Phase 9: production multiplier display ---');

st = sim.state;
st.prestigePoints = 1;
// Simulate the batch-4 sim state (prestige points + protocol +5% = 1.15):
// the UI must display exactly what getProductionMult() returns — no separate
// UI math for the protocol bonus.
const restoreMult = shadowMethod('getProductionMult', () => 1.15);
ui.switchTab('space');
check('prestige mult shows +15% (getProductionMult verbatim)',
  ui._el['prestige-mult'].textContent === '+15%', ui._el['prestige-mult'].textContent);
restoreMult();

// =========================================================================
// PHASE 10 — accumulator building def auto-renders in its tab grid
// =========================================================================
console.log('\n--- Phase 10: accumulator building grid ---');

const MOCKED = [];
if (!REAL.accDef) {
  Sim.BUILDING_DEFS.accumulator = {
    name: 'Accumulator', tab: 'factory', cat: 'power',
    desc: 'Stores surplus power for later use.',
    cost: { ironPlate: 20, battery: 5 },
    unlockFn: () => true, role: 'accumulator', kwDraw: 0
  };
  MOCKED.push('BUILDING_DEFS.accumulator');
}
{
  const def = Sim.BUILDING_DEFS.accumulator;
  if (def.reqTech) st.tech[def.reqTech] = true;
  if (Array.isArray(def.reqTechs)) def.reqTechs.forEach(t => { st.tech[t] = true; });
  ui.switchTab('factory');
  const inGrid = ['buildings', 'logistics', 'defense', 'space']
    .some(c => ui._cache[c] && ui._cache[c].has('accumulator'));
  check('accumulator renders in its tab grid' + (MOCKED.length ? ' (mocked def)' : ''), inGrid);
  if (inGrid) {
    const cacheName = ['buildings', 'logistics', 'defense', 'space']
      .find(c => ui._cache[c] && ui._cache[c].has('accumulator'));
    const entry = ui._cache[cacheName].get('accumulator');
    check('accumulator row shows def name', entry && entry.nameEl && entry.nameEl.textContent === def.name,
      entry && entry.nameEl && entry.nameEl.textContent);
    check('accumulator row text has no garbage', !BAD.test(allText(entry.el)), allText(entry.el));
  }
}
if (MOCKED.length) console.log('mocked (contract-shaped): ' + MOCKED.join(', '));

// Achievement-list shape check (soft: hard when the sim side has landed)
if (REAL.protoAch) {
  const defs = Sim.ACHIEVEMENT_DEFS;
  check('16 achievement defs, protocol_complete last',
    defs.length === 16 && defs[defs.length - 1].id === 'protocol_complete',
    `len=${defs.length} last=${defs[defs.length - 1] && defs[defs.length - 1].id}`);
  const list = sim.getAchievementList();
  check('getAchievementList has 16 entries', Array.isArray(list) && list.length === 16,
    Array.isArray(list) ? String(list.length) : typeof list);
} else {
  console.log('note: protocol_complete achievement not in sim.js yet (concurrent edit pending) — soft-skipped');
}

// ---- restore real timers, summarize ----
global.setTimeout = realSetTimeout;
global.clearTimeout = realClearTimeout;

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);