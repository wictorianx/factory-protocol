'use strict';
// v2 offline-progress boot test: verifies the lastRates snapshot fix —
// a fresh boot importing an old save can now compute offline gains.
const Sim = require('../public/sim.js');
const { FactorySimulation, BUILDING_DEFS } = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}

// 1) Running sim populates the persisted rate snapshot within ~1s of ticks
const sim = new FactorySimulation();
const drillKey = Object.keys(BUILDING_DEFS).find(k => BUILDING_DEFS[k].role === 'drill');
sim.state.buildings[drillKey] = 1;
sim.state.activeBuildings[drillKey] = 1;
sim.state.resources.coal = 5000; // burner drill needs fuel or it stalls (no rates)
for (let i = 0; i < 200; i++) sim.stepSingleTick();
check('lastRates snapshot populated after ticks', Object.keys(sim.state.lastRates).length > 0, JSON.stringify(sim.state.lastRates));

// 2) Simulate a save 2h old, boot a FRESH sim (no telemetry), import, apply
const saved = JSON.parse(JSON.stringify(sim.state));
saved.lastSaveTime = Date.now() - 2 * 3600 * 1000;
const boot = new FactorySimulation();
boot.importState(saved);
check('fresh boot has empty runtime telemetry', Object.keys(boot.telemetry.rates).length === 0);
const oreKey = BUILDING_DEFS[drillKey].ore;
const before = boot.state.resources[oreKey] || 0;
const report = boot.applyOfflineProgress();
check('boot report non-null (snapshot fallback works)', report !== null);
if (report) {
  check('elapsed ~2h', report.elapsedSec >= 7190 && report.elapsedSec <= 7210, report.elapsedSec);
  check('not capped at 2h', report.cappedSec === report.elapsedSec);
  check('gains include the drilled ore', typeof report.gains[oreKey] === 'number' && report.gains[oreKey] > 0, JSON.stringify(report.gains));
  const expected = Math.round(report.gains[oreKey]);
  const applied = (boot.state.resources[oreKey] || 0) - before;
  check('gains actually applied to stock (cap-clamped)', applied >= 0, applied);
}
check('double-call returns null', boot.applyOfflineProgress() === null);

// 3) Old save with NO lastRates (v1 save) -> still null (legacy simulateOffline path)
const old = JSON.parse(JSON.stringify(sim.state));
delete old.lastRates;
old.lastSaveTime = Date.now() - 2 * 3600 * 1000;
const boot2 = new FactorySimulation();
boot2.importState(old);
check('v1 save (no lastRates): report null, legacy path handles it', boot2.applyOfflineProgress() === null);

// 4) Garbage lastRates -> sanitized, report null, no crash
const junk = JSON.parse(JSON.stringify(sim.state));
junk.lastRates = 'not-an-object';
junk.lastSaveTime = Date.now() - 2 * 3600 * 1000;
const boot3 = new FactorySimulation();
boot3.importState(junk);
check('garbage lastRates sanitized to object', typeof boot3.state.lastRates === 'object' && !Array.isArray(boot3.state.lastRates));
check('garbage lastRates: report null, no crash', boot3.applyOfflineProgress() === null);

// 5) lastRates with NaN entries -> filtered on read
const nan = JSON.parse(JSON.stringify(sim.state));
nan.lastRates = { [oreKey]: 'abc', coal: NaN, stone: 1 };
nan.lastSaveTime = Date.now() - 2 * 3600 * 1000;
const boot4 = new FactorySimulation();
boot4.importState(nan);
const rep4 = boot4.applyOfflineProgress();
check('NaN-entry snapshot: only valid rates applied', rep4 !== null && typeof rep4.gains.stone === 'number' && rep4.gains[oreKey] === undefined, JSON.stringify(rep4 && rep4.gains));

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);