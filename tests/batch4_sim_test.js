'use strict';
// v2 Batch 4 sim tests for Factory Protocol (sim.js only): Accumulators
// (energy storage) + the 'Protocol Complete' endgame goal.
//   A. ACCUMULATOR_KJ constant + accumulator def + achievement def
//   B. getAccumulatorCapacity math (active-count scaling, slider, dissipate)
//   C. telemetry initial fields + live updates
//   D. charging from surplus (solar overproduction; zero-demand sanity)
//   E. no overcharge past capacity
//   F. discharging during brownout (powerSat beats no-accumulator baseline)
//   G. discharge depletes then powerSat falls back; storage never negative
//   H. status states (off / full / empty / null) + getBuildingRates
//   I. importState clamping (old saves, negative, over-cap, NaN, no units)
//   J. protocol_complete unlock path (gating, achievement, flag, log, once)
//   K. getProductionMult +5% with/without flag; doPrestige preserves flag
//   L. prestige wipes stored energy
//   M. no feedback loop (demand unchanged by storage; kwDemand constant)
//   N. 10k-tick soak: mixed power (solar charge -> boiler takeover ->
//      discharge), no crash, stored always within [0, cap]
const Sim = require('../public/sim.js');
const {
  FactorySimulation, BUILDING_DEFS, TECH_DEFS, ACHIEVEMENT_DEFS,
  SIM_CONFIG, ACCUMULATOR_KJ
} = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const TPS = SIM_CONFIG.tps;
const DT = 1 / TPS;
const ACC_DEF = BUILDING_DEFS.accumulator;

// Helper: place buildings directly (tests bypass the purchase UI on purpose)
function place(sim, key, count) {
  sim.state.buildings[key] = count;
  sim.state.activeBuildings[key] = count;
}

// ════════════════════════════════════════════════════════════════
console.log('── A. constants, building def, achievement def ──');
{
  check('ACCUMULATOR_KJ exported and equals 300000 (300 MJ)',
    ACCUMULATOR_KJ === 300000, ACCUMULATOR_KJ);
  // Rationale sanity: 300 MJ covers ~10-20 min of a 250-500 kW mid-game grid
  check('ACCUMULATOR_KJ covers 10-20 min of 250-500 kW demand',
    ACCUMULATOR_KJ / 500 >= 600 - 1 && ACCUMULATOR_KJ / 250 <= 1200 + 1,
    `${ACCUMULATOR_KJ / 500}s .. ${ACCUMULATOR_KJ / 250}s`);

  check('accumulator def exists', !!ACC_DEF);
  check('accumulator name exact', ACC_DEF.name === 'Accumulator');
  check('accumulator tab/cat matches solar panels (factory/power)',
    ACC_DEF.tab === 'factory' && ACC_DEF.cat === 'power' &&
    ACC_DEF.tab === BUILDING_DEFS.solarPanel.tab && ACC_DEF.cat === BUILDING_DEFS.solarPanel.cat);
  check('accumulator role === accumulator', ACC_DEF.role === 'accumulator');
  check('accumulator reqTech === solarEnergy (same as solar panels)',
    ACC_DEF.reqTech === 'solarEnergy' && !!TECH_DEFS.solarEnergy &&
    ACC_DEF.reqTech === BUILDING_DEFS.solarPanel.reqTech);
  check('accumulator cost: 10 iron / 10 copper / 5 plastic bars',
    ACC_DEF.cost.ironPlate === 10 && ACC_DEF.cost.copperPlate === 10 && ACC_DEF.cost.plasticBar === 5);
  check('accumulator has no kwDraw and no pollution',
    !ACC_DEF.kwDraw && !ACC_DEF.pollutionPerMin && !ACC_DEF.fuelKW);
  check('accumulator desc states the real MJ capacity (300 MJ)',
    typeof ACC_DEF.desc === 'string' &&
    ACC_DEF.desc.indexOf('300 MJ') !== -1 &&
    ACC_DEF.desc === `Stores surplus power (${ACCUMULATOR_KJ / 1000} MJ) and discharges during brownouts. Place near demand.`);

  const achDef = ACHIEVEMENT_DEFS.find(d => d.id === 'protocol_complete');
  check('protocol_complete achievement def exists (16 total)',
    !!achDef && ACHIEVEMENT_DEFS.length === 16);
  check('protocol_complete name exact', achDef && achDef.name === 'Protocol Complete');
  check('protocol_complete desc exact',
    achDef && achDef.desc === 'Reach Promethium Mastery 5 and launch 10 rockets — master the factory.');

  const sim = new FactorySimulation();
  check('fresh state: storedEnergyKJ === 0', sim.state.storedEnergyKJ === 0);
  check('fresh state: protocolComplete === false', sim.state.protocolComplete === false);
}

// ════════════════════════════════════════════════════════════════
console.log('── B. capacity math ──');
{
  const sim = new FactorySimulation();
  check('capacity 0 with no accumulators', sim.getAccumulatorCapacity() === 0);
  place(sim, 'accumulator', 3);
  check('capacity = 3 x 300000 = 900000', sim.getAccumulatorCapacity() === 3 * ACCUMULATOR_KJ);
  sim.setBuildingActive('accumulator', 1);
  check('capacity follows ACTIVE count (slider to 1 -> 300000)',
    sim.getActiveBuildingCount('accumulator') === 1 && sim.getAccumulatorCapacity() === ACCUMULATOR_KJ);
  sim.setBuildingActive('accumulator', 0);
  check('capacity 0 when all units switched off', sim.getAccumulatorCapacity() === 0);

  // Stored energy dissipates when capacity drops to zero
  place(sim, 'accumulator', 2);
  sim.state.storedEnergyKJ = 5000;
  sim.setBuildingActive('accumulator', 0);
  sim.stepSingleTick();
  check('stored energy dissipates to 0 when no active accumulators',
    sim.state.storedEnergyKJ === 0, sim.state.storedEnergyKJ);
}

// ════════════════════════════════════════════════════════════════
console.log('── C. telemetry fields ──');
{
  const sim = new FactorySimulation();
  check('initial telemetry: storedEnergyKJ 0', sim.telemetry.storedEnergyKJ === 0);
  check('initial telemetry: storedEnergyCapacity 0', sim.telemetry.storedEnergyCapacity === 0);
  check('initial telemetry: energyStoragePct 0', sim.telemetry.energyStoragePct === 0);

  // Charge a bit, then verify live telemetry
  place(sim, 'solarPanel', 10);   // 600 kW
  place(sim, 'radar', 1);         // 300 kW demand
  place(sim, 'accumulator', 2);   // 600000 kJ capacity
  for (let i = 0; i < 120; i++) sim.stepSingleTick();
  const expected = 300 * DT * 120; // 300 kW surplus x 2 s = 600 kJ
  check('telemetry.storedEnergyKJ tracks state', near(sim.telemetry.storedEnergyKJ, sim.state.storedEnergyKJ, 1e-6));
  check('telemetry.storedEnergyKJ ~ 600 after 120 ticks', near(sim.telemetry.storedEnergyKJ, expected, 0.5), sim.telemetry.storedEnergyKJ);
  check('telemetry.storedEnergyCapacity === 600000', sim.telemetry.storedEnergyCapacity === 2 * ACCUMULATOR_KJ);
  check('telemetry.energyStoragePct sane (0-100, matches stored/cap)',
    near(sim.telemetry.energyStoragePct, (sim.state.storedEnergyKJ / (2 * ACCUMULATOR_KJ)) * 100, 1e-6) &&
    sim.telemetry.energyStoragePct >= 0 && sim.telemetry.energyStoragePct <= 100);

  // Capacity 0 -> pct reports 0 even if (corrupt) stored energy lingers
  const sim2 = new FactorySimulation();
  sim2.state.storedEnergyKJ = 12345;
  sim2.stepSingleTick(); // dissipates (no accumulators)
  check('energyStoragePct === 0 when capacity is 0', sim2.telemetry.energyStoragePct === 0);
}

// ════════════════════════════════════════════════════════════════
console.log('── D. charging from surplus ──');
{
  // 10 solar (600 kW) + 1 radar (300 kW) -> 300 kW surplus -> 5 kJ/tick
  const sim = new FactorySimulation();
  place(sim, 'solarPanel', 10);
  place(sim, 'radar', 1);
  place(sim, 'accumulator', 1);
  for (let i = 0; i < 100; i++) sim.stepSingleTick();
  check('storedEnergyKJ grows from surplus (300 kW x 100 ticks = 500 kJ)',
    near(sim.state.storedEnergyKJ, 500, 0.05), sim.state.storedEnergyKJ);
  check('powerSat stays 1 while charging (no deficit)',
    sim.telemetry.powerSat === 1);
  check('kwProduced/kwDemand telemetry stay RAW (600 / 300)',
    sim.telemetry.kwProduced === 600 && sim.telemetry.kwDemand === 300,
    `${sim.telemetry.kwProduced}/${sim.telemetry.kwDemand}`);

  // Charging is monotonic: every tick adds exactly surplus x dt
  const before = sim.state.storedEnergyKJ;
  sim.stepSingleTick();
  check('per-tick charge === surplus x dt (5 kJ)',
    near(sim.state.storedEnergyKJ - before, 300 * DT, 1e-9),
    sim.state.storedEnergyKJ - before);

  // Zero-demand sanity: solar with no consumers still charges the bank
  const sim2 = new FactorySimulation();
  place(sim2, 'solarPanel', 5); // 300 kW, demand 0
  place(sim2, 'accumulator', 1);
  for (let i = 0; i < 60; i++) sim2.stepSingleTick();
  check('zero demand: full solar output charges storage (300 kW x 1 s = 300 kJ)',
    near(sim2.state.storedEnergyKJ, 300, 0.05), sim2.state.storedEnergyKJ);
  check('zero demand: powerSat === 1', sim2.telemetry.powerSat === 1);

  // Boilers throttle to demand -> no boiler surplus to charge from (solar-only
  // surplus path). Verify: boiler-only grid at equilibrium stores nothing.
  const sim3 = new FactorySimulation();
  place(sim3, 'steamPowerUnit', 1); // 1800 kW boiler, throttles to demand
  place(sim3, 'radar', 2);          // 600 kW demand
  place(sim3, 'accumulator', 1);
  sim3.state.resources.coal = 10000;
  for (let i = 0; i < 120; i++) sim3.stepSingleTick();
  check('boiler throttled to demand: no surplus, storage stays 0',
    near(sim3.state.storedEnergyKJ, 0, 1e-9), sim3.state.storedEnergyKJ);
}

// ════════════════════════════════════════════════════════════════
console.log('── E. no overcharge past capacity ──');
{
  // 50 solar (3000 kW) + 1 radar (300 kW) -> 2700 kW surplus -> 45 kJ/tick.
  // Capacity 300000 reached in 6667 ticks; run 7000.
  const sim = new FactorySimulation();
  place(sim, 'solarPanel', 50);
  place(sim, 'radar', 1);
  place(sim, 'accumulator', 1);
  let maxStored = 0;
  for (let i = 0; i < 7000; i++) {
    sim.stepSingleTick();
    if (sim.state.storedEnergyKJ > maxStored) maxStored = sim.state.storedEnergyKJ;
  }
  check('storage caps at exactly capacity (never exceeds)',
    sim.state.storedEnergyKJ === ACCUMULATOR_KJ && maxStored === ACCUMULATOR_KJ,
    `${sim.state.storedEnergyKJ} / max ${maxStored}`);
  check('energyStoragePct === 100 at full', sim.telemetry.energyStoragePct === 100);
  check('kwProduced still reports raw solar (3000), not capped',
    sim.telemetry.kwProduced === 3000);
}

// ════════════════════════════════════════════════════════════════
console.log('── F. discharge improves powerSat vs baseline ──');
{
  // Deficit scenario: 1 radar (300 kW demand), ZERO generators.
  // Sim A: one FULL accumulator (300 MJ). Sim B: no accumulator.
  const mkDeficit = (withAcc) => {
    const sim = new FactorySimulation();
    place(sim, 'radar', 1); // 300 kW
    if (withAcc) {
      place(sim, 'accumulator', 1);
      sim.state.storedEnergyKJ = ACCUMULATOR_KJ;
    }
    return sim;
  };
  const simA = mkDeficit(true);
  const simB = mkDeficit(false);
  let aAllOnes = true;
  for (let i = 0; i < 600; i++) {
    simA.stepSingleTick();
    simB.stepSingleTick();
    if (simA.telemetry.powerSat !== 1) { aAllOnes = false; break; }
  }
  check('baseline (no accumulator): powerSat === 0 in a deficit',
    simB.telemetry.powerSat === 0, simB.telemetry.powerSat);
  check('with accumulator: powerSat === 1 every tick for 600 ticks', aAllOnes);
  check('powerSat improved vs baseline (1 > 0)',
    simA.telemetry.powerSat > simB.telemetry.powerSat);
  // Discharge rate is exactly the deficit: 300 kW x dt = 5 kJ/tick
  check('discharged exactly deficit x dt (300000 - 600x5 = 297000)',
    near(simA.state.storedEnergyKJ, ACCUMULATOR_KJ - 600 * 300 * DT, 1.0),
    simA.state.storedEnergyKJ);
  check('kwDemand telemetry unchanged by discharge (300)',
    simA.telemetry.kwDemand === 300);
  check('kwProduced stays raw 0 (discharge is not generation)',
    simA.telemetry.kwProduced === 0);

  // Downstream effect: production actually runs on discharged power.
  // Witness: a gear-assembler grid (2 x 75 kW) with plenty of iron plates —
  // crafters scale with powerSat, so only the accumulator sim produces gears.
  const crafterSim = (withAcc) => {
    const sim = new FactorySimulation();
    place(sim, 'assemblerGear', 2); // 2 x 75 kW = 150 kW demand
    if (withAcc) {
      place(sim, 'accumulator', 1);
      sim.state.storedEnergyKJ = ACCUMULATOR_KJ;
    }
    sim.state.resources.ironPlate = 1000;
    return sim;
  };
  const cA = crafterSim(true);
  const cB = crafterSim(false);
  for (let i = 0; i < 300; i++) { cA.stepSingleTick(); cB.stepSingleTick(); }
  check('crafter grid: accumulator keeps powerSat 1 (baseline 0)',
    cA.telemetry.powerSat === 1 && cB.telemetry.powerSat === 0,
    `${cA.telemetry.powerSat} vs ${cB.telemetry.powerSat}`);
  check('crafter grid: iron gears actually produced only with accumulator',
    (cA.state.resources.ironGear || 0) > 0 && (cB.state.resources.ironGear || 0) === 0,
    `A=${cA.state.resources.ironGear} B=${cB.state.resources.ironGear}`);
}

// ════════════════════════════════════════════════════════════════
console.log('── G. depletion, fallback, never-negative ──');
{
  // 1 radar (300 kW -> 5 kJ/tick deficit), stored 100 kJ -> 20 ticks of cover
  const sim = new FactorySimulation();
  place(sim, 'radar', 1);
  place(sim, 'accumulator', 1);
  sim.state.storedEnergyKJ = 100;
  let minStored = Infinity;
  for (let i = 0; i < 20; i++) {
    sim.stepSingleTick();
    if (sim.state.storedEnergyKJ < minStored) minStored = sim.state.storedEnergyKJ;
  }
  check('20 ticks of cover: storage exactly depleted',
    sim.state.storedEnergyKJ === 0, sim.state.storedEnergyKJ);
  check('powerSat === 1 while discharging', sim.telemetry.powerSat === 1);
  check('storage never negative during discharge', minStored >= 0, minStored);
  sim.stepSingleTick(); // tick 21: empty -> no discharge
  check('powerSat falls back to 0 once storage is empty',
    sim.telemetry.powerSat === 0, sim.telemetry.powerSat);
  check('storage stays 0 (no negative drift)', sim.state.storedEnergyKJ === 0);

  // Partial deficit coverage: produced 180 kW (3 solar), demand 300 kW,
  // stored 1000 kJ -> deficit 120 kW (2 kJ/tick) fully covered for 500 ticks
  const sim2 = new FactorySimulation();
  place(sim2, 'solarPanel', 3); // 180 kW
  place(sim2, 'radar', 1);      // 300 kW
  place(sim2, 'accumulator', 1);
  sim2.state.storedEnergyKJ = 1000;
  let allOnes = true;
  for (let i = 0; i < 500; i++) {
    sim2.stepSingleTick();
    if (sim2.telemetry.powerSat !== 1) { allOnes = false; break; }
  }
  check('partial coverage: powerSat 1 while stored covers the 120 kW gap',
    allOnes && sim2.state.storedEnergyKJ === 0, sim2.state.storedEnergyKJ);
  sim2.stepSingleTick();
  check('after depletion: powerSat === 180/300 = 0.6',
    near(sim2.telemetry.powerSat, 0.6, 1e-9), sim2.telemetry.powerSat);
}

// ════════════════════════════════════════════════════════════════
console.log('── H. status states + rates ──');
{
  const sim = new FactorySimulation();
  check('status null when not owned', sim.getBuildingStatus('accumulator', ACC_DEF) === null);

  place(sim, 'accumulator', 2);
  sim.setBuildingActive('accumulator', 0);
  let s = sim.getBuildingStatus('accumulator', ACC_DEF);
  check('status off when owned but switched off',
    s && s.text === 'off' && s.tone === 'muted', JSON.stringify(s));
  sim.setBuildingActive('accumulator', 2);

  // full: >= 99% of capacity
  sim.state.storedEnergyKJ = ACCUMULATOR_KJ * 2 * 0.99;
  s = sim.getBuildingStatus('accumulator', ACC_DEF);
  check('status full at 99% capacity (muted)',
    s && s.text === 'full' && s.tone === 'muted', JSON.stringify(s));
  sim.state.storedEnergyKJ = ACCUMULATOR_KJ * 2;
  s = sim.getBuildingStatus('accumulator', ACC_DEF);
  check('status full at 100% capacity', s && s.text === 'full', JSON.stringify(s));

  // partial charge, no deficit -> null (needs fresh telemetry: kwDemand 0)
  sim.state.storedEnergyKJ = ACCUMULATOR_KJ; // 50% of 600000
  s = sim.getBuildingStatus('accumulator', ACC_DEF);
  check('status null at partial charge with no deficit', s === null, JSON.stringify(s));

  // empty: stored 0 AND a live deficit in telemetry
  place(sim, 'radar', 1); // 300 kW demand, no generators
  sim.state.storedEnergyKJ = 0;
  sim.stepSingleTick();   // refresh telemetry (kwDemand 300 > kwProduced 0)
  s = sim.getBuildingStatus('accumulator', ACC_DEF);
  check('status empty when stored 0 and deficit exists (amber)',
    s && s.text === 'empty' && s.tone === 'amber', JSON.stringify(s));

  // partial charge WITH deficit -> still null (only fully-empty flags)
  sim.state.storedEnergyKJ = 1000;
  sim.stepSingleTick();
  s = sim.getBuildingStatus('accumulator', ACC_DEF);
  check('status null when partially charged despite deficit', s === null, JSON.stringify(s));

  // getBuildingRates: passive like storage + capacityKJ
  const rates = sim.getBuildingRates('accumulator');
  check('rates: passive shape (no io, no cycle)',
    rates && Array.isArray(rates.outputs) && rates.outputs.length === 0 &&
    Array.isArray(rates.inputs) && rates.inputs.length === 0 && rates.cycleSec === null);
  check('rates: capacityKJ === total active capacity (600000)',
    rates && rates.capacityKJ === 2 * ACCUMULATOR_KJ, rates && rates.capacityKJ);
  check('rates: active count reported', rates && rates.active === 2);
}

// ════════════════════════════════════════════════════════════════
console.log('── I. importState clamping ──');
{
  const imp = (parsed) => {
    const sim = new FactorySimulation();
    const ok = sim.importState(parsed);
    return { sim, ok };
  };

  // Old save: no storedEnergyKJ / protocolComplete fields at all.
  // (importState returns false ONLY for invalid input; success is void.)
  let { sim, ok } = imp({ buildings: { accumulator: 2 }, activeBuildings: { accumulator: 2 } });
  check('old save imports cleanly (no false return, state applied)',
    ok !== false && sim.state.buildings.accumulator === 2);
  check('old save: storedEnergyKJ defaults to 0', sim.state.storedEnergyKJ === 0);
  check('old save: protocolComplete defaults to false', sim.state.protocolComplete === false);

  // Negative -> 0
  ({ sim } = imp({ buildings: { accumulator: 1 }, activeBuildings: { accumulator: 1 }, storedEnergyKJ: -500 }));
  check('negative storedEnergyKJ clamps to 0', sim.state.storedEnergyKJ === 0, sim.state.storedEnergyKJ);

  // Over capacity -> cap
  ({ sim } = imp({ buildings: { accumulator: 2 }, activeBuildings: { accumulator: 2 }, storedEnergyKJ: 1e9 }));
  check('over-cap storedEnergyKJ clamps to capacity (600000)',
    sim.state.storedEnergyKJ === 2 * ACCUMULATOR_KJ, sim.state.storedEnergyKJ);

  // NaN -> 0
  ({ sim } = imp({ buildings: { accumulator: 1 }, activeBuildings: { accumulator: 1 }, storedEnergyKJ: NaN }));
  check('NaN storedEnergyKJ clamps to 0', sim.state.storedEnergyKJ === 0, sim.state.storedEnergyKJ);

  // Value present but no accumulators owned -> 0 (capacity 0)
  ({ sim } = imp({ storedEnergyKJ: 99999 }));
  check('stored energy without accumulators clamps to 0',
    sim.state.storedEnergyKJ === 0, sim.state.storedEnergyKJ);

  // In-range value survives
  ({ sim } = imp({ buildings: { accumulator: 1 }, activeBuildings: { accumulator: 1 }, storedEnergyKJ: 12345 }));
  check('in-range storedEnergyKJ preserved', sim.state.storedEnergyKJ === 12345);

  // protocolComplete coercion
  check('protocolComplete true preserved',
    imp({ protocolComplete: true }).sim.state.protocolComplete === true);
  check('protocolComplete truthy number coerced to true',
    imp({ protocolComplete: 1 }).sim.state.protocolComplete === true);
  check('protocolComplete 0 coerced to false',
    imp({ protocolComplete: 0 }).sim.state.protocolComplete === false);
  check('protocolComplete garbage string coerced via !! (documented)',
    imp({ protocolComplete: 'false' }).sim.state.protocolComplete === true);

  // importState(null) still returns false and leaves state untouched
  const simNull = new FactorySimulation();
  simNull.state.storedEnergyKJ = 777;
  check('importState(null) -> false, state untouched',
    simNull.importState(null) === false && simNull.state.storedEnergyKJ === 777);
}

// ════════════════════════════════════════════════════════════════
console.log('── J. protocol_complete unlock path ──');
{
  const mk = () => {
    const sim = new FactorySimulation();
    sim.state.infiniteTech.promethiumMastery = 0;
    sim.state.rocketsLaunched = 0;
    return sim;
  };

  // Gating: both conditions required
  let sim = mk();
  sim.state.infiniteTech.promethiumMastery = 5;
  sim.state.rocketsLaunched = 9;
  sim.stepSingleTick();
  check('no unlock at mastery 5 + 9 rockets',
    !sim.state.achievements.protocol_complete && sim.state.protocolComplete === false);

  sim = mk();
  sim.state.infiniteTech.promethiumMastery = 4;
  sim.state.rocketsLaunched = 10;
  sim.stepSingleTick();
  check('no unlock at mastery 4 + 10 rockets',
    !sim.state.achievements.protocol_complete && sim.state.protocolComplete === false);

  // Unlock: mastery 5 + 10 rockets
  sim = mk();
  sim.state.infiniteTech.promethiumMastery = 5;
  sim.state.rocketsLaunched = 10;
  sim.stepSingleTick();
  check('unlock at mastery 5 + 10 rockets: achievement earned',
    typeof sim.state.achievements.protocol_complete === 'number' && sim.state.achievements.protocol_complete > 0);
  check('unlock sets st.protocolComplete === true', sim.state.protocolComplete === true);
  check('unlock logs achievement line',
    sim.state.logs.some(l => l.text === 'Achievement unlocked: Protocol Complete!' && l.type === 'tech'));
  check('unlock logs THE PROTOCOL IS COMPLETE line (+5% bonus)',
    sim.state.logs.some(l => l.text === 'THE PROTOCOL IS COMPLETE — +5% permanent production bonus.' && l.type === 'tech'));

  // Fires exactly once (no duplicate logs on later ticks)
  for (let i = 0; i < 5; i++) sim.stepSingleTick();
  const protocolLogs = sim.state.logs.filter(l => l.text.indexOf('THE PROTOCOL IS COMPLETE') === 0);
  check('protocol log fires exactly once', protocolLogs.length === 1, protocolLogs.length);
  check('achievement stays earned (not re-logged)',
    typeof sim.state.achievements.protocol_complete === 'number');

  // getAchievementList reflects it (16 entries, stable order, last = protocol_complete)
  const list = sim.getAchievementList();
  check('achievement list has 16 entries ending with protocol_complete',
    list.length === 16 && list[15].id === 'protocol_complete' && list[15].earned === true &&
    list[15].name === 'Protocol Complete');
  const freshList = new FactorySimulation().getAchievementList();
  check('fresh achievement list: protocol_complete unearned',
    freshList[15].earned === false && freshList[15].earnedAt === null);
}

// ════════════════════════════════════════════════════════════════
console.log('── K. production mult + prestige preservation ──');
{
  const sim = new FactorySimulation();
  check('mult 1.0 fresh', sim.getProductionMult() === 1);
  sim.state.protocolComplete = true;
  check('mult 1.05 with flag, no prestige points', near(sim.getProductionMult(), 1.05, 1e-12));
  sim.state.prestigePoints = 10;
  check('mult 2.05 with flag + 10 points', near(sim.getProductionMult(), 2.05, 1e-12));
  sim.state.protocolComplete = false;
  check('mult 2.0 without flag + 10 points', near(sim.getProductionMult(), 2.0, 1e-12));

  // doPrestige preserves protocolComplete + the achievement + the bonus
  const p = new FactorySimulation();
  p.state.rocketsLaunched = 1;
  p.state.stats.techsCompleted = 5;
  p.state.prestigePoints = 0;
  p.state.prestigeCount = 0;
  p.state.protocolComplete = true;
  p.state.achievements.protocol_complete = 12345;
  p.state.storedEnergyKJ = 50000;
  place(p, 'accumulator', 4);
  check('canPrestige with 1 rocket', p.canPrestige() === true);
  check('doPrestige succeeds', p.doPrestige() === true);
  check('prestige preserves protocolComplete', p.state.protocolComplete === true);
  check('prestige preserves protocol_complete achievement',
    p.state.achievements.protocol_complete === 12345);
  check('prestige preserves +5% bonus (mult = 1 + 0.10xpoints + 0.05)',
    near(p.getProductionMult(), 1 + 0.10 * p.state.prestigePoints + 0.05, 1e-12),
    p.getProductionMult());
}

// ════════════════════════════════════════════════════════════════
console.log('── L. prestige wipes stored energy ──');
{
  const sim = new FactorySimulation();
  sim.state.rocketsLaunched = 2;
  sim.state.stats.techsCompleted = 10;
  place(sim, 'accumulator', 5);
  place(sim, 'solarPanel', 20);
  sim.state.storedEnergyKJ = 1500000;
  check('pre-prestige: storage charged', sim.state.storedEnergyKJ === 1500000);
  sim.doPrestige();
  check('prestige: storedEnergyKJ wiped to 0 (fresh state)',
    sim.state.storedEnergyKJ === 0, sim.state.storedEnergyKJ);
  check('prestige: accumulators gone -> capacity 0',
    sim.getAccumulatorCapacity() === 0);
  check('prestige: telemetry storage fields reset',
    sim.telemetry.storedEnergyKJ === 0 && sim.telemetry.storedEnergyCapacity === 0 &&
    sim.telemetry.energyStoragePct === 0);
  sim.stepSingleTick();
  check('post-prestige tick: storage stays 0', sim.state.storedEnergyKJ === 0);
}

// ════════════════════════════════════════════════════════════════
console.log('── M. no feedback loop (demand unchanged by storage) ──');
{
  // Pure-deficit grid with radars only (radars never stall): kwDemand must be
  // identical with and without storage, tick after tick, while the bank
  // discharges at exactly deficit x dt.
  const mkGrid = (withAcc) => {
    const sim = new FactorySimulation();
    place(sim, 'radar', 6); // 1800 kW
    if (withAcc) {
      place(sim, 'accumulator', 10); // 3,000,000 kJ
      sim.state.storedEnergyKJ = 3000000;
    }
    return sim;
  };
  const withAcc = mkGrid(true);
  const noAcc = mkGrid(false);
  let demandConstant = true;
  let dischargeExact = true;
  let storedInRange = true;
  const cap = 10 * ACCUMULATOR_KJ;
  const perTick = 1800 * DT; // 30 kJ
  for (let i = 0; i < 1000; i++) {
    withAcc.stepSingleTick();
    noAcc.stepSingleTick();
    if (withAcc.telemetry.kwDemand !== 1800 || noAcc.telemetry.kwDemand !== 1800) demandConstant = false;
    if (withAcc.state.storedEnergyKJ < 0 || withAcc.state.storedEnergyKJ > cap) storedInRange = false;
    const expected = 3000000 - perTick * (i + 1);
    if (!near(withAcc.state.storedEnergyKJ, expected, 1e-6 * (i + 1))) dischargeExact = false;
  }
  check('kwDemand identical (1800) every tick with and without storage', demandConstant);
  check('storage stays within [0, cap] over 1000 discharging ticks', storedInRange);
  check('discharge rate === deficit x dt exactly (no feedback acceleration)', dischargeExact);
  check('powerSat === 1 the whole time (bank covers the grid)', withAcc.telemetry.powerSat === 1);
  check('baseline powerSat === 0 throughout', noAcc.telemetry.powerSat === 0);
}

// ════════════════════════════════════════════════════════════════
console.log('── N. 10k-tick soak: mixed power, no crash, bounded storage ──');
{
  const sim = new FactorySimulation();
  // Phase A (1-1000): 40 solar (2400 kW) + 10 electric iron drills (900 kW)
  //   + 10 accumulators -> 1500 kW surplus charges the bank (25 kJ/tick ->
  //   25,000 kJ after phase A).
  // Phase B (1001-4000): solar off, 2 boilers + coal take over the 900 kW
  //   load (throttled to demand, no charge/discharge, bank holds steady).
  // Phase C (4001-10000): coal exhausted -> boilers starve (after draining
  //   their ~4 MJ fuel buffer) -> bank discharges into the 900 kW deficit
  //   (15 kJ/tick -> dry around tick ~5900) -> powerSat falls to 0.
  place(sim, 'solarPanel', 40);
  place(sim, 'electricIronDrill', 10);
  place(sim, 'accumulator', 10);
  sim.state.resources.coal = 100000;

  let storedViolations = 0;
  let pctViolations = 0;
  let sawCharge = false;
  let sawBoilerBurn = false;
  let sawDischarge = false;
  let minSat = 1;
  let maxSat = 0;
  let crashed = null;
  const cap = 10 * ACCUMULATOR_KJ;
  let prevStored = 0;
  try {
    for (let i = 1; i <= 10000; i++) {
      if (i === 1001) {
        // Solar farm dismantled; boilers come online with coal
        place(sim, 'solarPanel', 0);
        place(sim, 'steamPowerUnit', 2);
      }
      if (i === 4001) sim.state.resources.coal = 0;
      sim.stepSingleTick();
      const stored = sim.state.storedEnergyKJ;
      if (!(stored >= 0 && stored <= cap)) storedViolations++;
      const pct = sim.telemetry.energyStoragePct;
      if (!(pct >= 0 && pct <= 100 && Number.isFinite(pct))) pctViolations++;
      if (stored > 0) sawCharge = true;
      if (sim.telemetry.coalBurnPerSec > 0) sawBoilerBurn = true;
      // Bank drawdown after the solar phase (boiler buffer exhaustion ->
      // deficit -> discharge): stored strictly decreased on some tick.
      if (i > 4000 && stored < prevStored) sawDischarge = true;
      prevStored = stored;
      if (sim.telemetry.powerSat < minSat) minSat = sim.telemetry.powerSat;
      if (sim.telemetry.powerSat > maxSat) maxSat = sim.telemetry.powerSat;
    }
  } catch (e) { crashed = e; }
  check('10k ticks: no crash', !crashed, crashed && crashed.message);
  check('10k ticks: stored always within [0, cap]', storedViolations === 0, storedViolations);
  check('10k ticks: energyStoragePct always 0-100 finite', pctViolations === 0, pctViolations);
  check('10k ticks: charging phase observed (stored > 0)', sawCharge);
  check('10k ticks: boiler phase observed (coal burned)', sawBoilerBurn);
  check('10k ticks: discharge phase observed (bank drew down after solar)', sawDischarge);
  check('10k ticks: powerSat spanned (min < max)', minSat < maxSat, `${minSat}..${maxSat}`);

  // Query helpers stay crash-free with the full mixed setup
  let qCrash = null;
  try {
    for (const [k, def] of Object.entries(BUILDING_DEFS)) {
      sim.getActiveBuildingCount(k);
      sim.getBuildingRates(k);
      sim.getBuildingStatus(k, def);
    }
    sim.getAccumulatorCapacity();
    sim.getAchievementList();
  } catch (e) { qCrash = e; }
  check('10k ticks: all query helpers no-crash', !qCrash, qCrash && qCrash.message);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);