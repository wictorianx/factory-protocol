'use strict';
// v2 Batch 3 sim tests for Factory Protocol (sim.js only): Rail Network.
//   A. trainDepot def + depot gating (0 depots -> no lines)
//   B. createRailLine / removeRailLine / setRailLineTrains validation
//      (double-assign rejected, trains clamp, unassigned math, reassign frees)
//   C. +50% boost below cap, throttle at cap (inflow capped exactly)
//   D. global trainMult excludes assigned trains (zero lines preserves +25%)
//   E. 'rail cap' status + depot passive rates/status
//   F. saturation log + 60s re-log throttle
//   G. getRailLines utilization/usedPerSec sane
//   H. import sanitization (invalid ore, dup ore, negative/fractional trains,
//      trains clamped to owned, cap at depot count, old saves)
//   I. prestige wipe
//   J. 10k-tick run with 2 lines + depots + trains, no crash
const Sim = require('../public/sim.js');
const { FactorySimulation, BUILDING_DEFS, TECH_DEFS, RESOURCE_DEFS, SIM_CONFIG } = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const TPS = SIM_CONFIG.tps;

// Helper: build a sim with N active electric iron drills + enough solar to
// keep powerSat at 1, optionally with coal for burner drills.
function drillSim(opts = {}) {
  const sim = new FactorySimulation();
  const st = sim.state;
  st.buildings.electricIronDrill = opts.edrills || 0;
  st.activeBuildings.electricIronDrill = opts.edrills || 0;
  st.buildings.electricCopperDrill = opts.cdrills || 0;
  st.activeBuildings.electricCopperDrill = opts.cdrills || 0;
  st.buildings.burnerIronDrill = opts.bdrills || 0;
  st.activeBuildings.burnerIronDrill = opts.bdrills || 0;
  st.buildings.burnerStoneDrill = opts.sdrills || 0;
  st.activeBuildings.burnerStoneDrill = opts.sdrills || 0;
  const kw = (opts.edrills || 0) * 90 + (opts.cdrills || 0) * 90;
  st.buildings.solarPanel = Math.ceil(kw / 60);
  st.activeBuildings.solarPanel = st.buildings.solarPanel;
  st.resources.coal = opts.coal !== undefined ? opts.coal : 100000;
  if (opts.depots) { st.buildings.trainDepot = opts.depots; st.activeBuildings.trainDepot = opts.depots; }
  if (opts.trains) { st.buildings.cargoTrain = opts.trains; st.activeBuildings.cargoTrain = opts.trains; }
  return sim;
}

// ════════════════════════════════════════════════════════════════
console.log('── 1. trainDepot def & depot gating ──');
{
  const def = BUILDING_DEFS.trainDepot;
  check('trainDepot def exists (logistics tab, depot role)',
    !!def && def.tab === 'logistics' && def.role === 'depot');
  check('trainDepot name exact', def.name === 'Train Depot');
  check('trainDepot cost 50 steel / 20 engine / 20 green circuit',
    def.cost.steelPlate === 50 && def.cost.engineUnit === 20 && def.cost.greenCircuit === 20);
  check('trainDepot reqTech railway (tech exists)',
    def.reqTech === 'railway' && !!TECH_DEFS.railway);
  check('trainDepot desc mentions rail line + trains + cap',
    typeof def.desc === 'string' && def.desc.indexOf('rail line') !== -1 &&
    def.desc.indexOf('+50%') !== -1 && def.desc.indexOf('throughput') !== -1);

  const sim = new FactorySimulation();
  check('fresh state: railLines is []',
    Array.isArray(sim.state.railLines) && sim.state.railLines.length === 0);
  check('getMaxRailLines() === 0 with no depots', sim.getMaxRailLines() === 0);
  check('createRailLine rejected with 0 depots', sim.createRailLine('ironOre') === false);
  check('no line created with 0 depots', sim.state.railLines.length === 0);

  // Depot visibility gated by railway tech
  const vis = () => sim.getUnlockedBuildings('logistics').map(b => b.key);
  check('trainDepot hidden without railway tech', !vis().includes('trainDepot'));
  sim.state.tech.railway = true;
  check('trainDepot visible with railway tech', vis().includes('trainDepot'));

  // Slot gating: 1 depot -> exactly 1 line
  sim.state.buildings.trainDepot = 1;
  sim.state.activeBuildings.trainDepot = 1;
  check('getMaxRailLines() === active depot count', sim.getMaxRailLines() === 1);
  check('createRailLine(ironOre) with 1 free slot -> true', sim.createRailLine('ironOre') === true);
  check('createRailLine second ore with no free slot -> false', sim.createRailLine('copperOre') === false);
  check('line count stays 1', sim.state.railLines.length === 1);
  sim.state.buildings.trainDepot = 2;
  sim.state.activeBuildings.trainDepot = 2;
  check('createRailLine with 2nd depot -> true', sim.createRailLine('copperOre') === true);
  check('lines in creation order', sim.state.railLines[0].ore === 'ironOre' && sim.state.railLines[1].ore === 'copperOre');

  // Active-count semantics: deactivating a depot shrinks max lines
  sim.setBuildingActive('trainDepot', 1);
  check('getMaxRailLines() follows ACTIVE depot count', sim.getMaxRailLines() === 1);
  check('existing lines persist when depot deactivated (config not destroyed)',
    sim.state.railLines.length === 2 && sim.createRailLine('coal') === false);
}

// ════════════════════════════════════════════════════════════════
console.log('── 2. create/remove/setTrains validation ──');
{
  const sim = drillSim({ depots: 2, trains: 3 });
  check('create valid ore', sim.createRailLine('ironOre') === true);
  check('double-assign same ore rejected', sim.createRailLine('ironOre') === false);
  check('invalid ore rejected (unknown key)', sim.createRailLine('nonexistent') === false);
  check('non-string ore rejected', sim.createRailLine(42) === false && sim.createRailLine(null) === false);
  check('any RESOURCE_DEFS key accepted (even non-mineable)', sim.createRailLine('ironPlate') === true);
  check('line log present (creation)',
    sim.state.logs.some(l => l.text.indexOf('Rail line established for Iron Ore') === 0 && l.type === 'good'));

  // removeRailLine validation
  check('removeRailLine(-1) -> false', sim.removeRailLine(-1) === false);
  check('removeRailLine(99) -> false', sim.removeRailLine(99) === false);
  check('removeRailLine(1.5) -> false', sim.removeRailLine(1.5) === false);
  check('removeRailLine("0") -> false', sim.removeRailLine('0') === false);
  check('removeRailLine(1) removes ironPlate line', sim.removeRailLine(1) === true);
  check('removal log present',
    sim.state.logs.some(l => l.text.indexOf('Rail line for Iron Plate removed') === 0));
  check('remaining line intact', sim.state.railLines.length === 1 && sim.state.railLines[0].ore === 'ironOre');

  // setRailLineTrains validation + clamping
  check('setRailLineTrains bad index -> false',
    sim.setRailLineTrains(-1, 1) === false && sim.setRailLineTrains(1, 1) === false &&
    sim.setRailLineTrains(0.5, 1) === false);
  check('setRailLineTrains NaN count -> false', sim.setRailLineTrains(0, NaN) === false);
  check('setRailLineTrains Infinity count -> false', sim.setRailLineTrains(0, Infinity) === false);
  check('setRailLineTrains(0, 2) with 3 owned -> true, trains 2',
    sim.setRailLineTrains(0, 2) === true && sim.state.railLines[0].trains === 2);
  check('setRailLineTrains(0, 99) clamps to 3 owned',
    sim.setRailLineTrains(0, 99) === true && sim.state.railLines[0].trains === 3);
  check('getAssignedTrains() === 3', sim.getAssignedTrains() === 3);
  check('setRailLineTrains(0, 99) again -> unchanged -> false', sim.setRailLineTrains(0, 99) === false);
  check('no free trains left: setRailLineTrains clamps others to 0', (() => {
    const s2 = drillSim({ depots: 2, trains: 1 });
    s2.createRailLine('ironOre');
    s2.createRailLine('copperOre');
    s2.setRailLineTrains(0, 1);           // only train -> line 0
    return s2.setRailLineTrains(1, 1) === false && s2.state.railLines[1].trains === 0;
  })());
  check('negative count clamps to 0 (frees trains)',
    sim.setRailLineTrains(0, -5) === true && sim.state.railLines[0].trains === 0 &&
    sim.getAssignedTrains() === 0);
  check('negative count with trains already 0 -> unchanged -> false',
    sim.setRailLineTrains(0, -5) === false);
  check('fractional count floors', sim.setRailLineTrains(0, 1.7) === true && sim.state.railLines[0].trains === 1);

  // Reassigning frees old allocations automatically
  {
    const s2 = drillSim({ depots: 2, trains: 2 });
    s2.createRailLine('ironOre');
    s2.createRailLine('copperOre');
    check('reassign: fill line 0 with both trains', s2.setRailLineTrains(0, 2) === true);
    check('reassign: line 1 gets 0 (none free)', s2.setRailLineTrains(1, 2) === false && s2.state.railLines[1].trains === 0);
    check('reassign: drop line 0 to 1 frees one', s2.setRailLineTrains(0, 1) === true);
    check('reassign: line 1 can now take the freed train', s2.setRailLineTrains(1, 1) === true &&
      s2.state.railLines[0].trains === 1 && s2.state.railLines[1].trains === 1);
    check('getAssignedTrains counts both', s2.getAssignedTrains() === 2);
    check('removeRailLine frees its trains (assigned drops)', s2.removeRailLine(0) === true && s2.getAssignedTrains() === 1);
    check('freed train can move to remaining line', s2.setRailLineTrains(0, 2) === true && s2.state.railLines[0].trains === 2);
  }
}

// ════════════════════════════════════════════════════════════════
console.log('── 3. +50% boost below cap ──');
{
  // Baseline: 2 electric iron drills, no line, 60 ticks (1s) -> 2 x 0.5 = 1.0
  const base = drillSim({ edrills: 2 });
  for (let i = 0; i < 60; i++) base.stepSingleTick();
  check('baseline no-line iron inflow ~1.0/s', near(base.state.resources.ironOre || 0, 1.0, 1e-6), base.state.resources.ironOre);

  // With a 0-train line (cap 10/s): 1.5/s demand is far below cap -> x1.5
  const rail = drillSim({ edrills: 2, depots: 1 });
  rail.createRailLine('ironOre');
  for (let i = 0; i < 60; i++) rail.stepSingleTick();
  check('rail line boosts sub-cap inflow to ~1.5/s (+50%)',
    near(rail.state.resources.ironOre || 0, 1.5, 1e-6), rail.state.resources.ironOre);
  check('boost is exactly 1.5x baseline',
    near((rail.state.resources.ironOre || 0) / (base.state.resources.ironOre || 1), 1.5, 1e-9));
  check('sub-cap line not flagged capped this tick', !rail._railTickCapped.ironOre);

  // Burner drills get the boost too (same ore, different building key)
  const burner = drillSim({ bdrills: 4, coal: 100000, depots: 1 });
  burner.createRailLine('ironOre');
  for (let i = 0; i < 60; i++) burner.stepSingleTick();
  check('burner drill rail-boosted too (4 x 0.25 x 1.5 = 1.5/s)',
    near(burner.state.resources.ironOre || 0, 1.5, 1e-6), burner.state.resources.ironOre);

  // Trains assigned raise capacity but the boost multiplier is unchanged
  const boosted = drillSim({ edrills: 2, depots: 1, trains: 2 });
  boosted.createRailLine('ironOre');
  boosted.setRailLineTrains(0, 2);
  for (let i = 0; i < 60; i++) boosted.stepSingleTick();
  // trainMult now 1.0 (both trains assigned) -> 2 x 0.5 x 1.0 x 1.5 = 1.5
  check('assigned trains swap global +25% for line boost (still 1.5/s)',
    near(boosted.state.resources.ironOre || 0, 1.5, 1e-6), boosted.state.resources.ironOre);
}

// ════════════════════════════════════════════════════════════════
console.log('── 4. throttle at cap (inflow capped exactly) ──');
{
  // 24 electric drills: 24 x 0.5 x 1.5 = 18/s demand vs 10/s cap (0 trains)
  const sim = drillSim({ edrills: 24, depots: 1 });
  sim.createRailLine('ironOre');
  for (let i = 0; i < 60; i++) sim.stepSingleTick();
  check('single-key throttle: inflow capped at exactly 10/s',
    near(sim.state.resources.ironOre || 0, 10, 1e-6), sim.state.resources.ironOre);
  check('throttled drill flagged capped this tick', !!sim._railTickCapped.ironOre);
  check('patch debited only the capped amount (~10, not 18)',
    near(35000 - (sim.state.patches.ironOre || 0), 10, 1e-6), 35000 - sim.state.patches.ironOre);

  // Two drill KEYS over capacity: burner (first in BUILDING_DEFS) takes 6/s,
  // electric takes the remaining 4/s -> total exactly 10/s
  const two = drillSim({ bdrills: 16, edrills: 16, depots: 1, coal: 100000 });
  two.createRailLine('ironOre');
  for (let i = 0; i < 60; i++) two.stepSingleTick();
  check('two-key throttle: total inflow capped at exactly 10/s',
    near(two.state.resources.ironOre || 0, 10, 1e-6), two.state.resources.ironOre);
  check('two-key: budget-exhausting key flagged capped', !!two._railTickCapped.ironOre);

  // Trains raise the cap: +5/s per train -> 15/s with 1 train
  const capped = drillSim({ edrills: 24, depots: 1, trains: 1 });
  capped.createRailLine('ironOre');
  capped.setRailLineTrains(0, 1);
  for (let i = 0; i < 60; i++) capped.stepSingleTick();
  check('1 train raises cap to 15/s (demand 18/s -> capped at 15)',
    near(capped.state.resources.ironOre || 0, 15, 1e-6), capped.state.resources.ironOre);
  // 2 trains -> 20/s cap > 18/s demand -> no throttle
  const free = drillSim({ edrills: 24, depots: 1, trains: 2 });
  free.createRailLine('ironOre');
  free.setRailLineTrains(0, 2);
  for (let i = 0; i < 60; i++) free.stepSingleTick();
  check('2 trains (20/s cap) leave 18/s demand unthrottled',
    near(free.state.resources.ironOre || 0, 18, 1e-6), free.state.resources.ironOre);
  check('unthrottled line not flagged capped', !free._railTickCapped.ironOre);

  // Non-rail drills of the SAME ore bypass the line entirely
  const mixed = drillSim({ edrills: 24, depots: 1, trains: 2 });
  mixed.createRailLine('ironOre');
  mixed.setRailLineTrains(0, 2);
  // Deactivate all but keep a separate non-rail producer: stone drills on an
  // unlined ore are unaffected by the iron line (different ore).
  mixed.state.buildings.burnerStoneDrill = 4;
  mixed.state.activeBuildings.burnerStoneDrill = 4;
  for (let i = 0; i < 60; i++) mixed.stepSingleTick();
  // 24 edrills: trainMult = 1 + 0.25 x (2 - 2) = 1.0 -> 24 x 0.5 x 1.5 = 18/s
  check('rail ore at 18/s (boost, unassigned mult 1.0)',
    near(mixed.state.resources.ironOre || 0, 18, 1e-6), mixed.state.resources.ironOre);
  // 4 burner stone drills (unlined ore): 4 x 0.25 x 1.0 = 1.0/s
  check('unlined-ore drills unaffected by rail line (1.0/s)',
    near(mixed.state.resources.stone || 0, 1.0, 1e-6), mixed.state.resources.stone);
}

// ════════════════════════════════════════════════════════════════
console.log('── 5. global trainMult excludes assigned trains ──');
{
  // Zero lines: old +25%/train behavior preserved EXACTLY (2 trains -> x1.5)
  const zeroLines = drillSim({ edrills: 1, cdrills: 1, trains: 2 });
  check('zero lines: drill display keeps +25%/train (0.5 x 1.5 = 0.75)',
    near(zeroLines.getBuildingRates('electricIronDrill').outputs[0].perSec, 0.75, 1e-12));
  check('zero lines: copper drill display 0.75',
    near(zeroLines.getBuildingRates('electricCopperDrill').outputs[0].perSec, 0.75, 1e-12));
  for (let i = 0; i < 60; i++) zeroLines.stepSingleTick();
  check('zero lines: iron actually accrues 0.75/s', near(zeroLines.state.resources.ironOre || 0, 0.75, 1e-6));
  check('zero lines: copper actually accrues 0.75/s', near(zeroLines.state.resources.copperOre || 0, 0.75, 1e-6));
  check('zero lines: no railCapped flag', !zeroLines.getBuildingRates('electricIronDrill').railCapped);

  // 1 line + 2 assigned trains: mult drops to 1.0. Copper (unlined ore)
  // shows the loss; iron shows the rail boost instead.
  const assigned = drillSim({ edrills: 1, cdrills: 1, depots: 1, trains: 2 });
  assigned.createRailLine('ironOre');
  assigned.setRailLineTrains(0, 2);
  check('assigned trains excluded from trainMult (copper 0.5 x 1.0 = 0.5)',
    near(assigned.getBuildingRates('electricCopperDrill').outputs[0].perSec, 0.5, 1e-12));
  check('rail ore display shows boosted rate (0.5 x 1.0 x 1.5 = 0.75)',
    near(assigned.getBuildingRates('electricIronDrill').outputs[0].perSec, 0.75, 1e-12));
  check('rail ore display carries railCapped flag',
    assigned.getBuildingRates('electricIronDrill').railCapped === true);
  check('unlined ore display has no railCapped flag',
    !assigned.getBuildingRates('electricCopperDrill').railCapped);
  for (let i = 0; i < 60; i++) assigned.stepSingleTick();
  check('assigned: copper accrues 0.5/s', near(assigned.state.resources.copperOre || 0, 0.5, 1e-6));
  check('assigned: iron accrues 0.75/s', near(assigned.state.resources.ironOre || 0, 0.75, 1e-6));

  // Partial assignment: 2 trains, 1 assigned -> 1 unassigned -> mult 1.25
  const partial = drillSim({ edrills: 1, cdrills: 1, depots: 1, trains: 2 });
  partial.createRailLine('ironOre');
  partial.setRailLineTrains(0, 1);
  check('partial assignment: copper 0.5 x 1.25 = 0.625',
    near(partial.getBuildingRates('electricCopperDrill').outputs[0].perSec, 0.625, 1e-12));
  check('partial assignment: iron 0.5 x 1.25 x 1.5 = 0.9375',
    near(partial.getBuildingRates('electricIronDrill').outputs[0].perSec, 0.9375, 1e-12));
  for (let i = 0; i < 60; i++) partial.stepSingleTick();
  check('partial: copper accrues 0.625/s', near(partial.state.resources.copperOre || 0, 0.625, 1e-6));
  check('partial: iron accrues 0.9375/s', near(partial.state.resources.ironOre || 0, 0.9375, 1e-6));

  // Removing the line returns trains to general duty (+25% restored)
  check('removeRailLine restores global bonus', (() => {
    const s = drillSim({ edrills: 1, cdrills: 1, depots: 1, trains: 2 });
    s.createRailLine('ironOre');
    s.setRailLineTrains(0, 2);
    const before = s.getBuildingRates('electricCopperDrill').outputs[0].perSec; // 0.5
    s.removeRailLine(0);
    const after = s.getBuildingRates('electricCopperDrill').outputs[0].perSec;  // 0.75
    return near(before, 0.5, 1e-12) && near(after, 0.75, 1e-12);
  })());

  // Over-assignment is impossible via the API, but a hand-edited state must
  // floor trainMult at 0 (never negative)
  const hacked = drillSim({ edrills: 1, depots: 1, trains: 0 });
  hacked.state.railLines.push({ ore: 'ironOre', trains: 5 });
  check('trainMult floors at 0 with impossible assignment (no crash)', (() => {
    for (let i = 0; i < 10; i++) hacked.stepSingleTick();
    return Number.isFinite(hacked.state.resources.ironOre);
  })());
}

// ════════════════════════════════════════════════════════════════
console.log('── 6. rail-cap status + depot passive ──');
{
  // Capped line -> drills report 'rail cap' (amber), checked before generics
  const sim = drillSim({ edrills: 24, depots: 1 });
  sim.createRailLine('ironOre');
  sim.stepSingleTick();
  const stCap = sim.getBuildingStatus('electricIronDrill', BUILDING_DEFS.electricIronDrill);
  check('capped drill status = rail cap (amber)',
    !!stCap && stCap.text === 'rail cap' && stCap.tone === 'amber', JSON.stringify(stCap));

  // Uncapped line -> no rail-cap status (falls through to null here)
  const uncapped = drillSim({ edrills: 2, depots: 1 });
  uncapped.createRailLine('ironOre');
  uncapped.stepSingleTick();
  const stOk = uncapped.getBuildingStatus('electricIronDrill', BUILDING_DEFS.electricIronDrill);
  check('uncapped rail drill has no rail-cap status', stOk === null || stOk.text !== 'rail cap', JSON.stringify(stOk));

  // No line -> never rail cap even at high demand
  const noline = drillSim({ edrills: 24 });
  noline.stepSingleTick();
  const stNone = noline.getBuildingStatus('electricIronDrill', BUILDING_DEFS.electricIronDrill);
  check('no-line drills never report rail cap', stNone === null || stNone.text !== 'rail cap', JSON.stringify(stNone));

  // Cap flag clears on the next unthrottled tick
  const flip = drillSim({ edrills: 24, depots: 1 });
  flip.createRailLine('ironOre');
  flip.stepSingleTick();
  check('cap flag set while throttled', !!flip._railTickCapped.ironOre);
  // Own exactly 4 trains, all assigned: trainMult 1.0 -> demand 18/s,
  // capacity 10 + 5x4 = 30/s -> no longer throttled.
  flip.state.buildings.cargoTrain = 4;
  flip.state.activeBuildings.cargoTrain = 4;
  check('assign 4 trains -> true', flip.setRailLineTrains(0, 4) === true);
  flip.stepSingleTick();
  check('cap flag clears once demand fits capacity', !flip._railTickCapped.ironOre);

  // Depot: passive rates (like storage, no io) + passive status
  const depot = drillSim({ depots: 1 });
  const r = depot.getBuildingRates('trainDepot');
  check('depot rates passive (no outputs/inputs, no cycleSec)',
    !!r && r.cycleSec === null && r.outputs.length === 0 && r.inputs.length === 0 && r.active === 1);
  check('depot rates carry no capBonus (storage-only field)', r.capBonus === undefined);
  check('depot status passive (null, like storage)',
    depot.getBuildingStatus('trainDepot', BUILDING_DEFS.trainDepot) === null);
}

// ════════════════════════════════════════════════════════════════
console.log('── 7. saturation log + re-log throttle ──');
{
  // 18/s demand vs 10/s cap: EMA crosses 90% in ~21 ticks, then 600
  // consecutive saturated ticks -> first log at ~tick 621; re-log cooldown
  // is 3600 ticks (60 sim-seconds).
  const sim = drillSim({ edrills: 24, depots: 1 });
  sim.createRailLine('ironOre');
  const satLogs = () => sim.state.logs.filter(l => l.text.indexOf('is saturated') !== -1).length;

  for (let i = 0; i < 1000; i++) sim.stepSingleTick();
  const c1 = satLogs();
  check('saturation warning logged within 1000 ticks (~10s of >=90%)', c1 >= 1, c1);
  check('saturation warning uses exact contract wording',
    sim.state.logs.some(l => l.text === 'Rail line for Iron Ore is saturated — add trains or remove the line.'));

  // 3000 ticks total: first log ~621, re-log not due until ~4221
  for (let i = 0; i < 2000; i++) sim.stepSingleTick();
  const c2 = satLogs();
  check('no premature re-log before the 60s cooldown', c2 === c1, c1 + '->' + c2);

  // 4500 ticks total: re-log fired exactly once more (next due ~7821)
  for (let i = 0; i < 1500; i++) sim.stepSingleTick();
  const c3 = satLogs();
  check('re-log fires after 60 sim-seconds (exactly once more by tick 4500)', c3 === c2 + 1, c2 + '->' + c3);

  // Unsaturated line never logs
  const calm = drillSim({ edrills: 2, depots: 1 });
  calm.createRailLine('ironOre');
  for (let i = 0; i < 2000; i++) calm.stepSingleTick();
  check('unsaturated line never logs saturation',
    calm.state.logs.filter(l => l.text.indexOf('is saturated') !== -1).length === 0);

  // Removing the line stops the warning even while demand would exceed cap
  const gone = drillSim({ edrills: 24, depots: 2 });
  gone.createRailLine('ironOre');
  for (let i = 0; i < 700; i++) gone.stepSingleTick();
  const had = gone.state.logs.filter(l => l.text.indexOf('is saturated') !== -1).length;
  gone.removeRailLine(0);
  for (let i = 0; i < 5000; i++) gone.stepSingleTick();
  check('removed line stops further saturation logs',
    gone.state.logs.filter(l => l.text.indexOf('is saturated') !== -1).length === had, had);
}

// ════════════════════════════════════════════════════════════════
console.log('── 8. getRailLines telemetry sane ──');
{
  // Throttled line: usedPerSec converges to capacity, utilization ~1, saturated
  const sim = drillSim({ edrills: 24, depots: 1 });
  sim.createRailLine('ironOre');
  for (let i = 0; i < 600; i++) sim.stepSingleTick(); // 10s, EMA fully converged
  let lines = sim.getRailLines();
  check('getRailLines returns 1 line', lines.length === 1);
  const L = lines[0];
  check('line shape: ore/trains/capacity/used/utilization/saturated',
    L.ore === 'ironOre' && L.trains === 0 && L.capacityPerSec === 10 &&
    near(L.usedPerSec, 10, 0.01) && near(L.utilization, 1.0, 0.01) && L.saturated === true,
    JSON.stringify(L));

  // Uncapped line: usedPerSec ~ demand, utilization < 0.9, not saturated
  const calm = drillSim({ edrills: 2, depots: 1 });
  calm.createRailLine('ironOre');
  for (let i = 0; i < 600; i++) calm.stepSingleTick();
  const C = calm.getRailLines()[0];
  check('uncapped line usedPerSec ~ demand (1.5/s)', near(C.usedPerSec, 1.5, 0.05), C.usedPerSec);
  check('uncapped line utilization ~0.15, not saturated',
    near(C.utilization, 0.15, 0.01) && C.saturated === false, JSON.stringify(C));

  // Trains raise reported capacity (+5/s each)
  const trains = drillSim({ edrills: 2, depots: 1, trains: 3 });
  trains.createRailLine('ironOre');
  trains.setRailLineTrains(0, 3);
  const T = trains.getRailLines()[0];
  check('3 trains -> capacityPerSec 25', T.capacityPerSec === 25 && T.trains === 3);

  // Line order preserved; multi-line telemetry per ore
  const multi = drillSim({ edrills: 2, cdrills: 2, depots: 2 });
  multi.createRailLine('copperOre');
  multi.createRailLine('ironOre');
  for (let i = 0; i < 120; i++) multi.stepSingleTick();
  const M = multi.getRailLines();
  check('getRailLines preserves line order', M.length === 2 && M[0].ore === 'copperOre' && M[1].ore === 'ironOre');
  check('per-ore usedPerSec tracked separately',
    near(M[0].usedPerSec, 1.5, 0.1) && near(M[1].usedPerSec, 1.5, 0.1), JSON.stringify(M.map(m => m.usedPerSec)));

  // Fresh sim (never ticked): empty, sane defaults
  const fresh = drillSim({ depots: 1 });
  fresh.createRailLine('ironOre');
  const F = fresh.getRailLines()[0];
  check('fresh line: usedPerSec 0, utilization 0, not saturated',
    F.usedPerSec === 0 && F.utilization === 0 && F.saturated === false && F.capacityPerSec === 10);
}

// ════════════════════════════════════════════════════════════════
console.log('── 9. import sanitization ──');
{
  // A: malformed entries dropped + cap at depot count (1 depot -> 1 line)
  const a = new FactorySimulation({
    buildings: { trainDepot: 1 },
    activeBuildings: { trainDepot: 1 },
    railLines: [
      { ore: 'ironOre', trains: 1 },       // keep (trains clamped to owned 0 -> 0)
      { ore: 'nonexistent', trains: 1 },    // drop: unknown resource
      { ore: 'copperOre', trains: -3 },     // keep, trains clamped 0 (array capped at 1 anyway)
      { ore: 'ironOre', trains: 2 },        // drop: duplicate ore
      'junk',                              // drop: not an object
      { ore: 'coal', trains: 5 }            // drop: over depot cap
    ]
  });
  check('import A: length capped at depot count', a.state.railLines.length === 1, JSON.stringify(a.state.railLines));
  check('import A: valid entry kept, trains clamped to owned (0)',
    a.state.railLines[0].ore === 'ironOre' && a.state.railLines[0].trains === 0);

  // B: trains clamped to owned cargo trains; fractional floored; no depots -> []
  const b = new FactorySimulation({
    buildings: { trainDepot: 2, cargoTrain: 1 },
    activeBuildings: { trainDepot: 2, cargoTrain: 1 },
    railLines: [
      { ore: 'ironOre', trains: 5 },   // clamp to owned 1
      { ore: 'copperOre', trains: 2 }  // maxHold 1-1=0 -> 0
    ]
  });
  check('import B: trains clamped to owned count',
    b.state.railLines.length === 2 &&
    b.state.railLines[0].trains === 1 && b.state.railLines[1].trains === 0,
    JSON.stringify(b.state.railLines));

  const b2 = new FactorySimulation({ railLines: [{ ore: 'ironOre', trains: 3 }] });
  check('import B2: no depots -> all lines dropped', b2.state.railLines.length === 0);

  // C: fractional / junk trains coerced; non-array railLines ignored
  const c = new FactorySimulation({
    buildings: { trainDepot: 4, cargoTrain: 5 },
    activeBuildings: { trainDepot: 4, cargoTrain: 5 },
    railLines: [
      { ore: 'ironOre', trains: 2.7 },   // floor -> 2
      { ore: 'copperOre', trains: 'abc' }, // NaN -> 0
      { ore: 'coal', trains: null },     // 0
      { ore: 'stone', trains: 2 },       // keep 2
      null,
      [1, 2]
    ]
  });
  check('import C: fractional floored, junk trains -> 0, junk entries dropped',
    c.state.railLines.length === 4 &&
    c.state.railLines[0].trains === 2 && c.state.railLines[1].trains === 0 &&
    c.state.railLines[2].trains === 0 && c.state.railLines[3].trains === 2,
    JSON.stringify(c.state.railLines));

  const c2 = new FactorySimulation({ railLines: 'junk' });
  check('import C2: non-array railLines -> []', Array.isArray(c2.state.railLines) && c2.state.railLines.length === 0);

  // D: old save without railLines keeps []
  const d = new FactorySimulation({ resources: { ironPlate: 10 }, buildings: { lab: 1 } });
  check('import D: old save gets railLines []', Array.isArray(d.state.railLines) && d.state.railLines.length === 0);

  // Round-trip: export -> import preserves well-formed lines
  const rt = drillSim({ depots: 2, trains: 2 });
  rt.createRailLine('ironOre');
  rt.createRailLine('copperOre');
  rt.setRailLineTrains(0, 2);
  const rt2 = new FactorySimulation(JSON.parse(JSON.stringify(rt.exportState())));
  check('round-trip: lines + trains preserved',
    rt2.state.railLines.length === 2 &&
    rt2.state.railLines[0].ore === 'ironOre' && rt2.state.railLines[0].trains === 2 &&
    rt2.state.railLines[1].ore === 'copperOre' && rt2.state.railLines[1].trains === 0,
    JSON.stringify(rt2.state.railLines));
}

// ════════════════════════════════════════════════════════════════
console.log('── 10. prestige wipe ──');
{
  const sim = drillSim({ depots: 1, trains: 2, edrills: 2 });
  sim.createRailLine('ironOre');
  sim.setRailLineTrains(0, 2);
  for (let i = 0; i < 120; i++) sim.stepSingleTick();
  check('pre-prestige: line exists with trains', sim.state.railLines.length === 1 && sim.getAssignedTrains() === 2);

  sim.state.rocketsLaunched = 1;
  check('canPrestige with 1 rocket', sim.canPrestige() === true);
  check('doPrestige -> true', sim.doPrestige() === true);
  check('prestige wipes railLines', Array.isArray(sim.state.railLines) && sim.state.railLines.length === 0);
  check('prestige wipes depots/trains', (sim.state.buildings.trainDepot || 0) === 0 && (sim.state.buildings.cargoTrain || 0) === 0);
  check('getMaxRailLines() 0 after prestige', sim.getMaxRailLines() === 0);
  check('getAssignedTrains() 0 after prestige', sim.getAssignedTrains() === 0);
  check('getRailLines() [] after prestige', sim.getRailLines().length === 0);
  check('no stale saturation trackers after prestige',
    Object.keys(sim._railSatTicks || {}).length === 0 && Object.keys(sim._railFlowEma || {}).length === 0);

  let crashed = null;
  try { for (let i = 0; i < 120; i++) sim.stepSingleTick(); } catch (e) { crashed = e; }
  check('sim ticks cleanly after prestige', !crashed, crashed && crashed.message);
}

// ════════════════════════════════════════════════════════════════
console.log('── 11. 10k-tick run: 2 lines + depots + trains, no crash ──');
{
  const sim = drillSim({ edrills: 10, cdrills: 10, sdrills: 5, depots: 2, trains: 4, coal: 100000 });
  check('setup: 2 lines created', sim.createRailLine('ironOre') === true && sim.createRailLine('copperOre') === true);
  check('setup: trains assigned 2+1 (1 unassigned -> mult 1.25)',
    sim.setRailLineTrains(0, 2) === true && sim.setRailLineTrains(1, 1) === true &&
    sim.getAssignedTrains() === 3);
  check('setup: unassigned trainMult 1.25 in display',
    near(sim.getBuildingRates('electricIronDrill').outputs[0].perSec, 0.5 * 1.25 * 1.5, 1e-12));

  let crashed = null;
  try {
    for (let i = 0; i < 10000; i++) sim.stepSingleTick();
  } catch (e) { crashed = e; }
  check('10k ticks with 2 rail lines: no crash', !crashed, crashed && (crashed.message + '\n' + crashed.stack));

  const st = sim.state;
  const allFinite = Object.values(st.resources).every(v => Number.isFinite(v) && v >= 0);
  check('10k ticks: all resources finite & non-negative', allFinite, JSON.stringify(st.resources));
  check('10k ticks: iron produced (capped at storage 1200)',
    near(st.resources.ironOre || 0, 1200, 1e-6), st.resources.ironOre);
  check('10k ticks: copper produced (~0.625/s x 166s, storage-capped)',
    (st.resources.copperOre || 0) > 0 && Number.isFinite(st.resources.copperOre), st.resources.copperOre);
  check('10k ticks: stone (unlined ore) produced', (st.resources.stone || 0) > 0);
  check('10k ticks: patch reserves intact (finite, >= 0)',
    Number.isFinite(st.patches.ironOre) && st.patches.ironOre >= 0);

  const lines = sim.getRailLines();
  check('10k ticks: getRailLines sane (2 lines, correct caps)',
    lines.length === 2 && lines[0].ore === 'ironOre' && lines[0].capacityPerSec === 20 &&
    lines[1].ore === 'copperOre' && lines[1].capacityPerSec === 15 &&
    lines.every(l => Number.isFinite(l.usedPerSec) && l.usedPerSec >= 0 &&
      Number.isFinite(l.utilization) && l.utilization >= 0),
    JSON.stringify(lines));
  check('10k ticks: no NaN leaked into telemetry rates',
    Object.values(sim.telemetry.rates).every(v => Number.isFinite(v)));

  // Query helpers stay crash-free with the full rail setup active
  let qCrash = null;
  try {
    for (const [k, def] of Object.entries(BUILDING_DEFS)) {
      sim.getActiveBuildingCount(k);
      sim.getBuildingRates(k);
      sim.getBuildingStatus(k, def);
    }
    sim.getRailLines();
  } catch (e) { qCrash = e; }
  check('10k ticks: all query helpers no-crash', !qCrash, qCrash && qCrash.message);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);