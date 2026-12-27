// DOM smoke test: fortifications UI (wall integrity bar, biter nests, scrubbed
// pollution suffix, wall repair button) against real index.html + sim.js + ui.js.
// Same harness approach as dom_test.js (node-html-parser patched minimal DOM),
// plus listener capture so click wiring can be verified.
// Works whether or not the sim.js wall/scrubber changes have landed (guards tested
// via shadowed methods; real defs used when present).
const fs = require('fs');
const hmp = require('C:/Users/Bits/Downloads/engame/node_modules/node-html-parser');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js uses ----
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

const sim = new Sim.FactorySimulation(null);
const st = sim.state;

let ui = null;
try { ui = new FactoryUI(sim, {}); } catch (e) { console.log('FATAL constructing FactoryUI: ' + e.stack); process.exit(1); }
check('FactoryUI constructs against real index.html', !!ui);
check('new fortification elements collected', !!ui._el['def-walls-section'] && !!ui._el['def-wall-val'] &&
  !!ui._el['def-wall-bar'] && !!ui._el['def-nest-val'] && !!ui._el['btn-wall-repair']);

try { ui.render(); check('initial render() clean', true); }
catch (e) { check('initial render() clean', false, e.message); process.exit(1); }

ui.switchTab('defense');

const sec = ui._el['def-walls-section'];
const val = ui._el['def-wall-val'];
const bar = ui._el['def-wall-bar'];
const nest = ui._el['def-nest-val'];
const wave = ui._el['def-wave-val'];
const btn = ui._el['btn-wall-repair'];

// ---- 1. Hidden with no walls (and undefined wallHP/nests — must not crash) ----
check('walls section hidden with no walls', sec.classList.contains('hidden'));
check('undefined wallHP/nests/scrubbedPerMin: no crash, defaults render', (() => {
  try {
    delete st.wallHP; delete st.nests;
    if ('scrubbedPerMin' in sim.telemetry) delete sim.telemetry.scrubbedPerMin;
    ui.render();
    return nest.textContent === '0 active' && !wave.textContent.includes('Scrubbed');
  } catch (e) { console.log('   ' + e.message); return false; }
})());

// ---- 2. Shows integrity bar at 80% capacity (stub only if sim.js lacks the method) ----
if (typeof sim.getWallCapacity !== 'function') {
  sim.getWallCapacity = function () {
    return ((st.buildings.stoneWall || 0) * 400) + ((st.buildings.steelWall || 0) * 2000);
  };
}
st.buildings.stoneWall = 1;
st.wallHP = 320; // 80% of 400
ui.render();
check('walls section visible with stoneWall owned', !sec.classList.contains('hidden'));
check('wall val shows 320 / 400', val.textContent === '320 / 400', val.textContent);
check('wall val green at 80%', val.classList.contains('text-green') &&
  !val.classList.contains('text-amber') && !val.classList.contains('text-red'));
check('wall bar width 80.0%', bar.style.width === '80.0%', bar.style.width);
check('wall bar green at 80%', bar.classList.contains('fp-progress-green') &&
  !bar.classList.contains('fp-progress-amber') && !bar.classList.contains('fp-progress-red'));

// ---- 3. Amber below 50%, red at 0 ----
st.wallHP = 100; // 25%
ui.render();
check('wall val amber at 25%', val.classList.contains('text-amber') &&
  !val.classList.contains('text-green') && !val.classList.contains('text-red'), val.className);
check('wall bar amber at 25% (width 25.0%)', bar.classList.contains('fp-progress-amber') &&
  !bar.classList.contains('fp-progress-green') && bar.style.width === '25.0%', bar.style.width);

st.wallHP = 0;
ui.render();
check('wall val red at 0', val.classList.contains('text-red') &&
  !val.classList.contains('text-amber') && !val.classList.contains('text-green'), val.className);
check('wall bar red at 0 (width 0.0%)', bar.classList.contains('fp-progress-red') &&
  !bar.classList.contains('fp-progress-green') && bar.style.width === '0.0%', bar.style.width);

// ---- 4. Steel wall capacity + section visibility via steelWall / wallHP alone ----
st.buildings.stoneWall = 0;
st.buildings.steelWall = 1;
st.wallHP = 2000;
ui.render();
check('section visible via steelWall, capacity 2000', !sec.classList.contains('hidden') && val.textContent === '2000 / 2000', val.textContent);

st.buildings.steelWall = 0;
st.wallHP = 50; // no buildings, but wallHP > 0
ui.render();
check('section visible via wallHP > 0 alone', !sec.classList.contains('hidden'));

st.wallHP = 0;
st.buildings.stoneWall = 0;
ui.render();
check('section hidden again with no walls and 0 HP', sec.classList.contains('hidden'));

// ---- 5. Nest count renders (amber when > 4) ----
st.buildings.stoneWall = 1;
st.wallHP = 400;
st.nests = 6;
ui.render();
check('nest count shows 6 active', nest.textContent === '6 active', nest.textContent);
check('nest count amber when > 4', nest.classList.contains('text-amber'));

st.nests = 4;
ui.render();
check('nest count not amber at exactly 4', nest.textContent === '4 active' && !nest.classList.contains('text-amber'), nest.textContent + ' / ' + nest.className);

st.nests = 0;
ui.render();
check('nest count 0 active', nest.textContent === '0 active' && !nest.classList.contains('text-amber'));

// ---- 6. Scrubbed pollution appends to the wave line ----
sim.telemetry.scrubbedPerMin = 12.34;
ui.render();
check('wave line appends Scrubbed 12.3/m', wave.textContent.includes('Scrubbed 12.3/m'), wave.textContent);
check('wave line keeps pollution + wave parts', /\/m · Scrubbed 12\.3\/m · Wave \d+%/.test(wave.textContent), wave.textContent);

sim.telemetry.scrubbedPerMin = 0;
ui.render();
check('no Scrubbed suffix at 0', !wave.textContent.includes('Scrubbed'), wave.textContent);

sim.telemetry.scrubbedPerMin = undefined;
try { ui.render(); check('no crash with scrubbedPerMin undefined', !wave.textContent.includes('Scrubbed')); }
catch (e) { check('no crash with scrubbedPerMin undefined', false, e.message); }

// ---- 7. Capacity 0 guard (no walls owned; also getWallCapacity missing) ----
// No wall buildings owned -> real getWallCapacity() returns 0; section still shows
// because wallHP > 0. Must not divide by zero.
st.buildings.stoneWall = 0;
st.buildings.steelWall = 0;
st.wallHP = 100;
ui.render();
check('no div-by-zero when capacity 0 (no walls owned)', bar.style.width === '0.0%' &&
  !/NaN|Infinity/.test(val.textContent + bar.style.width), val.textContent + ' | ' + bar.style.width);

// Shadow the method entirely (UI must fall back to capacity 0, not crash).
// Safe: no walls owned, so sim-internal getBuildingStatus won't call it either.
const hadOwnCap = Object.prototype.hasOwnProperty.call(sim, 'getWallCapacity');
sim.getWallCapacity = undefined;
try {
  ui.render();
  check('no crash when getWallCapacity missing (typeof guard)', bar.style.width === '0.0%' &&
    val.textContent === '100 / 0', val.textContent + ' | ' + bar.style.width);
} catch (e) { check('no crash when getWallCapacity missing (typeof guard)', false, e.message); }
if (hadOwnCap) sim.getWallCapacity = function () { return 0; }; else delete sim.getWallCapacity;

// ---- 8. Wall repair button click wiring ----
let repairCalls = 0;
const hadOwnRepair = Object.prototype.hasOwnProperty.call(sim, 'repairWalls');
sim.repairWalls = function () { repairCalls++; };
check('btn-wall-repair has click listener bound', (btn._listeners.click || []).length === 1);
btn.fire('click');
check('click calls sim.repairWalls once', repairCalls === 1, String(repairCalls));

sim.repairWalls = undefined; // guard path: sim.js may not have it yet
try { btn.fire('click'); check('click safe when sim.repairWalls missing', true); }
catch (e) { check('click safe when sim.repairWalls missing', false, e.message); }
if (hadOwnRepair) sim.repairWalls = function () { return false; }; else delete sim.repairWalls;

// ---- 8b. End-to-end: click really repairs walls when sim.repairWalls exists ----
if (typeof sim.repairWalls === 'function' && Sim.BUILDING_DEFS.stoneWall) {
  // restore prototype method if we shadowed it
  if (Object.prototype.hasOwnProperty.call(sim, 'repairWalls')) delete sim.repairWalls;
  st.buildings.stoneWall = 1;
  st.wallHP = 200;
  st.resources.steelPlate = 100;
  ui.render();
  btn.fire('click');
  check('end-to-end: click restores wall HP to capacity', st.wallHP === 400, String(st.wallHP));
  // v2 balance: repair cost scales with capacity — 1 stone wall (400 HP) ->
  // max(10, ceil(50*400/2000)) = 10 steel, so 100 -> 90 (was a flat 50 -> 50).
  check('end-to-end: click consumes 10 steelPlate (400 HP -> dynamic cost)', st.resources.steelPlate === 90, String(st.resources.steelPlate));
  ui.render();
  check('end-to-end: bar shows 100% green after repair', bar.style.width === '100.0%' &&
    bar.classList.contains('fp-progress-green'), bar.style.width);
  st.buildings.stoneWall = 0;
  st.wallHP = 0;
} else {
  console.log('skip end-to-end repair (sim.js wall API not present yet)');
}

// ---- 9. Scrubber auto-appears in logistics grid via getUnlockedBuildings (task 3) ----
if (Sim.BUILDING_DEFS.scrubber) {
  // Real def landed: gated by reqTech (electronics per contract shape). Verify the
  // auto-render path picks it up with zero structural UI changes.
  const scrubberDef = Sim.BUILDING_DEFS.scrubber;
  check('scrubber def has tab logistics', scrubberDef.tab === 'logistics');
  st.tech.electronics = true; // satisfy reqTech gate
  ui.switchTab('logistics');
  const unlocked = sim.getUnlockedBuildings('logistics');
  check('scrubber returned by getUnlockedBuildings(logistics)', unlocked.some(b => b.key === 'scrubber'));
  check('scrubber rendered into logistics grid cache', ui._cache.logistics.has('scrubber'));
  st.buildings.scrubber = 1;
  ui.render();
  check('scrubber grid row survives owned state', ui._cache.logistics.has('scrubber'));
  delete st.buildings.scrubber;
} else {
  // Simulate the concurrent change with a contract-shaped def
  Sim.BUILDING_DEFS.scrubber = {
    name: 'Pollution Scrubber', tab: 'logistics',
    desc: 'Filters pollution from the air. Draws 90 kW.',
    cost: { steelPlate: 15, pipe: 10, greenCircuit: 10 },
    unlockFn: () => true, role: 'scrubber', kwDraw: 90
  };
  st.resources.ironPlate = 100; st.resources.steelPlate = 100;
  ui.switchTab('logistics');
  check('scrubber returned by getUnlockedBuildings(logistics)', sim.getUnlockedBuildings('logistics').some(b => b.key === 'scrubber'));
  check('scrubber rendered into logistics grid cache', ui._cache.logistics.has('scrubber'));
  delete Sim.BUILDING_DEFS.scrubber;
  ui.switchTab('defense');
}
ui.switchTab('defense');
ui.render();
check('cleanup: render fine after scrubber checks', true);

// ---- 10. Long tick run + all tabs with walls present (crash soak) ----
st.buildings.stoneWall = 2;
st.wallHP = 700;
st.nests = 3;
sim.telemetry.scrubbedPerMin = 4.2;
for (let i = 0; i < 300; i++) sim.stepSingleTick();
for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
  try { ui.switchTab(t); } catch (e) { check('switchTab(' + t + ') with walls/soak', false, e.message); }
}
check('all tabs render after 300 ticks with fortification state', true);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);