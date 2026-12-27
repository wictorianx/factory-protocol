// DOM-level integration test: real index.html + real sim.js + real ui.js (patched minimal DOM)
const fs = require('fs');
const hmp = require('C:/Users/Bits/Downloads/engame/node_modules/node-html-parser');

// ---- Patch a node-html-parser element with the few DOM APIs ui.js uses ----
function patchEl(el) {
  if (!el || el._patched) return el;
  el._patched = true;

  if (el.style === undefined) el.style = {};
  if (typeof el.addEventListener !== 'function') el.addEventListener = function () {};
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

// Initial render must not throw
try { ui.render(); check('initial render() clean', true); }
catch (e) { check('initial render() clean', false, e.message); process.exit(1); }

// ---- 1. Top-bar damage indicator (task 4) ----
st.damageLevel = 25; st.damaged = true;
ui.render();
check('top-damaged visible when damaged', !ui._el['top-damaged'].classList.contains('hidden'));
check('top-damaged-val shows integrity 75%', ui._el['top-damaged-val'].textContent === '75%', ui._el['top-damaged-val'].textContent);

st.damageLevel = 0; st.damaged = false;
ui.render();
check('top-damaged hidden when repaired', ui._el['top-damaged'].classList.contains('hidden'));

// ---- 2. Defense tab: artillery + cannon shells (task 2) ----
st.tech.military2 = true;
st.buildings.artilleryTurret = 2;
st.activeBuildings.artilleryTurret = 1;
st.resources.cannonShell = 37;
ui.switchTab('defense');
check('def-artillery-section visible with military2', !ui._el['def-artillery-section'].classList.contains('hidden'));
check('def-artillery-val shows active/owned', ui._el['def-artillery-val'].textContent === '1/2 Artillery Turrets', ui._el['def-artillery-val'].textContent);
check('def-shell-row visible when artillery owned', !ui._el['def-shell-row'].classList.contains('hidden'));
check('def-shell-val shows 37 / 1000', ui._el['def-shell-val'].textContent === '37 / 1000', ui._el['def-shell-val'].textContent);
check('shell text amber when stocked', ui._el['def-shell-val'].classList.contains('text-amber') && !ui._el['def-shell-val'].classList.contains('text-red'));

st.resources.cannonShell = 0;
ui.render();
check('def-shell-val shows 0 / 1000 when empty', ui._el['def-shell-val'].textContent === '0 / 1000', ui._el['def-shell-val'].textContent);
check('shell text red when empty', ui._el['def-shell-val'].classList.contains('text-red') && !ui._el['def-shell-val'].classList.contains('text-amber'));

// No artillery, no military2 -> section hidden
st.buildings.artilleryTurret = 0; st.activeBuildings.artilleryTurret = 0; st.tech.military2 = false;
ui.render();
check('def-artillery-section hidden without military2/artillery', ui._el['def-artillery-section'].classList.contains('hidden'));
check('def-shell-row hidden without artillery', ui._el['def-shell-row'].classList.contains('hidden'));

// gun/laser row still intact
st.buildings.gunTurret = 3; st.activeBuildings.gunTurret = 2;
ui.render();
check('def-turret-val intact', ui._el['def-turret-val'].textContent === '2/3 Gun Turrets · 0/0 Laser Turrets', ui._el['def-turret-val'].textContent);

// ---- 3. Logistics bus section + guards (task 3) ----
ui.switchTab('logistics');
check('bus-info-section visible (showBus true from start)', !ui._el['bus-info-section'].classList.contains('hidden'));
check('bus-lane-count default 1x Transport Belt', ui._el['bus-lane-count'].textContent === '1x Transport Belt', ui._el['bus-lane-count'].textContent);
check('bus-throughput-text 15/s (0%)', ui._el['bus-throughput-text'].textContent === '15/s (0%)', ui._el['bus-throughput-text'].textContent);
check('bus-util-bar width 0%', ui._el['bus-util-bar'].style.width === '0%', ui._el['bus-util-bar'].style.width);
check('bus-util-bar green at 0%', ui._el['bus-util-bar'].classList.contains('fp-progress-green'));

st.resources.ironPlate = 500; st.resources.ironGear = 500;
check('addBusLane succeeds with resources', sim.addBusLane() === true);
ui.render();
check('bus-lane-count updates to 2x after addBusLane', ui._el['bus-lane-count'].textContent === '2x Transport Belt', ui._el['bus-lane-count'].textContent);
check('bus throughput 30/s with 2 lanes', ui._el['bus-throughput-text'].textContent.indexOf('30/s') === 0, ui._el['bus-throughput-text'].textContent);

// Belt tier upgrade reflected via unlocks.beltTierName
st.beltTier = 1;
ui.render();
check('bus-lane-count shows Fast Transport Belt after tier upgrade', ui._el['bus-lane-count'].textContent === '2x Fast Transport Belt', ui._el['bus-lane-count'].textContent);

// Guard test: null out bus elements -> render must not throw
const saved = {
  sec: ui._el['bus-info-section'], lane: ui._el['bus-lane-count'],
  thru: ui._el['bus-throughput-text'], bar: ui._el['bus-util-bar']
};
ui._el['bus-info-section'] = null;
try { ui.render(); check('render survives missing bus-info-section', true); }
catch (e) { check('render survives missing bus-info-section', false, e.message); }
ui._el['bus-info-section'] = saved.sec;
ui._el['bus-lane-count'] = null; ui._el['bus-throughput-text'] = null; ui._el['bus-util-bar'] = null;
try { ui.render(); check('render survives missing bus child elements', true); }
catch (e) { check('render survives missing bus child elements', false, e.message); }
ui._el['bus-lane-count'] = saved.lane; ui._el['bus-throughput-text'] = saved.thru; ui._el['bus-util-bar'] = saved.bar;

// ---- 4. New buildings appear in grids ----
st.tech.logisticScience = true;
ui.render();
check('assemblerGreenSci in logistics grid cache', ui._cache.logistics.has('assemblerGreenSci'));
check('assemblerGreenSci2 NOT yet (needs automation2)', !ui._cache.logistics.has('assemblerGreenSci2'));
st.tech.automation2 = true;
ui.render();
check('assemblerGreenSci2 appears with automation2', ui._cache.logistics.has('assemblerGreenSci2'));

st.rocketsLaunched = 1; st.buildings.spacePlatformHub = 1;
ui.switchTab('space');
check('asteroidCrusher in space grid cache', ui._cache.space.has('asteroidCrusher'));

// ---- 5. Repair button flow ----
ui.switchTab('defense');
st.damageLevel = 40; st.damaged = true;
st.resources.ironPlate = 100;
ui.render();
check('btn-repair-wrap visible when damaged', !ui._el['btn-repair-wrap'].classList.contains('hidden'));
check('belt-damage-section visible', !ui._el['belt-damage-section'].classList.contains('hidden'));
check('belt-damage-val shows 60%', ui._el['belt-damage-val'].textContent === '60%', ui._el['belt-damage-val'].textContent);
check('belt-damage-bar width 60%', ui._el['belt-damage-bar'].style.width === '60%', ui._el['belt-damage-bar'].style.width);
check('belt bar green at 60% integrity (>50)', ui._el['belt-damage-bar'].classList.contains('fp-progress-green') && !ui._el['belt-damage-bar'].classList.contains('fp-progress-amber') && !ui._el['belt-damage-bar'].classList.contains('fp-progress-red'));

st.damageLevel = 60; st.damaged = true;
ui.render();
check('belt bar amber at 40% integrity (25-50)', ui._el['belt-damage-bar'].classList.contains('fp-progress-amber') && !ui._el['belt-damage-bar'].classList.contains('fp-progress-green'));
st.damageLevel = 80; st.damaged = true;
ui.render();
check('belt bar red at 20% integrity (<=25)', ui._el['belt-damage-bar'].classList.contains('fp-progress-red') && !ui._el['belt-damage-bar'].classList.contains('fp-progress-amber'));
st.damageLevel = 40; st.damaged = true;

sim.repairFactory();
ui.render();
check('repair hides belt-damage-section + repair button', ui._el['belt-damage-section'].classList.contains('hidden') && ui._el['btn-repair-wrap'].classList.contains('hidden'));

// ---- 6. Long tick run + full render on every tab ----
for (let i = 0; i < 600; i++) sim.stepSingleTick();
for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
  try { ui.switchTab(t); } catch (e) { check('switchTab(' + t + ') after 600 ticks', false, e.message); }
}
check('all tabs render after 600 ticks', true);

// ---- 7. Top-bar guard: null top-damaged-val ----
st.damageLevel = 10; st.damaged = true;
const savedVal = ui._el['top-damaged-val'];
ui._el['top-damaged-val'] = null;
try { ui.render(); check('render survives missing top-damaged-val', true); }
catch (e) { check('render survives missing top-damaged-val', false, e.message); }
ui._el['top-damaged-val'] = savedVal;

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);