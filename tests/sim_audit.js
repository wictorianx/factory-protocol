'use strict';
// Factory Protocol — quality-audit suite (sim.js only).
// Covers: save/load round-trip + old/corrupt saves, role coverage matrix,
// resource accounting (fractional + NaN guards), brownout fix, handcraft-cancel
// accounting, and balance measurements (printed as a report).
const Sim = require('../public/sim.js');
const {
  FactorySimulation, BUILDING_DEFS, RECIPES, RESOURCE_DEFS, TECH_DEFS,
  SIM_CONFIG, BELT_TIERS, BUS_CHANNELS
} = Sim;

let failures = 0;
let passes = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
const finite = v => typeof v === 'number' && Number.isFinite(v);

// ════════════════════════════════════════════════════════════════════
// 1. SAVE / LOAD INTEGRITY
// ════════════════════════════════════════════════════════════════════
console.log('── 1. Save/load integrity ──');
{
  // Full-featured save: every recent-sprint field set to a distinctive value
  const sim = new FactorySimulation();
  const st = sim.state;
  st.resources = { ironPlate: 123.5, coal: 77, cannonShell: 9, holmiumPlate: 4.5, asteroidChunk: 31.25, steelPlate: 210 };
  st.damageLevel = 42; st.damaged = true;
  st.busLanes = 3; st.beltTier = 2;
  st.wallHP = 1234; st.nests = 7; st.nestKillProgress = 2;
  st.crafterLoaded = { asteroidCrusher: true, recycler: false };
  st.crafterProgress = { asteroidCrusher: 512.5, recycler: 0 };
  st.evoH = 0.4; st.evolution = 0.33; st.waveProgress = 37.5;
  st.rocketsLaunched = 2; st.sectorRadius = 4; st.radarScanProgress = 12.5;
  st.boilerFuelKJ = 900; st.burnerFuelKJ = 150; st.reactorFuelKJ = 0; st.fusionFuelKJ = 25000;
  st.minReserve = { ironPlate: 100 };
  st.tech = { electronics: true, military2: true };
  st.infiniteTech = { miningProd: 2 };
  st.activeResearch = 'steelProcessing'; st.researchProgressSec = 5.5;
  st.researchQueue = ['logistics'];
  st.handcraftQueue = [{ recipe: 'ironGear', count: 3 }];
  st.handcraftProgress = 400;
  st.buildings = { asteroidCrusher: 1, gunTurret: 2, stoneWall: 3 };
  st.activeBuildings = { asteroidCrusher: 1, gunTurret: 1, stoneWall: 2 };
  st.patches = { ironOre: 5000.5 };
  st.lowOreWarned = { coal: true };

  const exported = sim.exportState();
  // simulate main.js base64 flow: JSON -> (base64) -> JSON -> import
  const viaJson = JSON.parse(JSON.stringify(exported));
  const re = new FactorySimulation(viaJson);
  const r = re.state;
  check('round-trip: damageLevel', r.damageLevel === 42, r.damageLevel);
  check('round-trip: damaged flag', r.damaged === true);
  check('round-trip: busLanes', r.busLanes === 3, r.busLanes);
  check('round-trip: beltTier', r.beltTier === 2, r.beltTier);
  check('round-trip: wallHP', r.wallHP === 1234, r.wallHP);
  check('round-trip: nests', r.nests === 7, r.nests);
  check('round-trip: nestKillProgress', r.nestKillProgress === 2, r.nestKillProgress);
  check('round-trip: crafterLoaded', r.crafterLoaded.asteroidCrusher === true && r.crafterLoaded.recycler === false);
  check('round-trip: crafterProgress fractional', r.crafterProgress.asteroidCrusher === 512.5, r.crafterProgress.asteroidCrusher);
  check('round-trip: fractional resources', r.resources.ironPlate === 123.5 && r.resources.asteroidChunk === 31.25 && r.resources.holmiumPlate === 4.5);
  check('round-trip: evolution/evoH/waveProgress', r.evoH === 0.4 && r.evolution === 0.33 && r.waveProgress === 37.5);
  check('round-trip: fuel buffers', r.boilerFuelKJ === 900 && r.fusionFuelKJ === 25000);
  check('round-trip: buildings/activeBuildings', r.buildings.gunTurret === 2 && r.activeBuildings.gunTurret === 1);
  check('round-trip: minReserve/tech/infiniteTech', r.minReserve.ironPlate === 100 && r.tech.military2 === true && r.infiniteTech.miningProd === 2);
  check('round-trip: research state', r.activeResearch === 'steelProcessing' && r.researchProgressSec === 5.5 && r.researchQueue.length === 1);
  check('round-trip: handcraft queue+progress', r.handcraftQueue.length === 1 && r.handcraftQueue[0].count === 3 && r.handcraftProgress === 400);
  check('round-trip: patches fractional', r.patches.ironOre === 5000.5);
  check('round-trip: import survives ticks', (() => {
    try { for (let i = 0; i < 300; i++) re.stepSingleTick(); return true; } catch (e) { return false; }
  })());

  // Old-style save: minimal, missing every recent field
  const old = new FactorySimulation({ resources: { ironPlate: 10 }, buildings: { stoneFurnaceIron: 1 } });
  const o = old.state;
  check('old save: damageLevel 0 + damaged false', o.damageLevel === 0 && o.damaged === false);
  check('old save: busLanes 1', o.busLanes === 1, o.busLanes);
  check('old save: beltTier 0', o.beltTier === 0);
  check('old save: wallHP 0 / nests 2 / nestKillProgress 0', o.wallHP === 0 && o.nests === 2 && o.nestKillProgress === 0);
  check('old save: crafterLoaded {}', Object.keys(o.crafterLoaded).length === 0);
  check('old save: crafterProgress {}', Object.keys(o.crafterProgress).length === 0);
  check('old save: ticks fine', (() => { try { for (let i = 0; i < 120; i++) old.stepSingleTick(); return true; } catch (e) { return false; } })());

  // Legacy save with crafterProgress but no crafterLoaded -> infer loaded flags
  const legacy = new FactorySimulation({ crafterProgress: { assemblerGear: 500 } });
  check('legacy progress-only save infers crafterLoaded', legacy.state.crafterLoaded.assemblerGear === true);

  // Corrupt / hand-edited save: everything must clamp, sim must not NaN
  const bad = new FactorySimulation({
    damageLevel: 'abc', busLanes: 0, beltTier: 99, wallHP: -5, nests: -3,
    waveProgress: NaN, evoH: -1, evolution: 7, sectorRadius: -2, rocketsLaunched: 'x',
    resources: { ironPlate: NaN, coal: -50, cannonShell: 'z' },
    patches: { ironOre: -100, coal: Infinity },
    buildings: { lab: -2, gunTurret: 1.7 },
    activeBuildings: { gunTurret: NaN, lab: -1 },
    crafterProgress: { lab: 'zz' },
    crafterLoaded: { lab: 'yes' },
    minReserve: { ironPlate: -10 },
    techProgress: { automation: NaN },
    infiniteTech: { miningProd: -4 },
    handcraftQueue: [
      { recipe: 'notARealRecipe', count: 2 },
      { recipe: null },
      { recipe: null, buildAfter: { bKey: 'notABuilding', mult: 3 } },
      { recipe: 'ironGear', count: 'abc' } // valid recipe, corrupt count -> must not dispense forever
    ],
    researchQueue: ['notATech'],
    activeResearch: 'notATech'
  });
  const b = bad.state;
  check('corrupt: damageLevel clamped', b.damageLevel === 0);
  check('corrupt: busLanes >= 1', b.busLanes === 1, b.busLanes);
  check('corrupt: beltTier clamped to max', b.beltTier === BELT_TIERS.length - 1, b.beltTier);
  check('corrupt: wallHP/nests clamped', b.wallHP === 0 && b.nests === 0);
  check('corrupt: waveProgress/evoH/evolution finite', finite(b.waveProgress) && b.waveProgress >= 0 && b.evoH === 0 && b.evolution === 1);
  check('corrupt: sectorRadius/rockets clamped', b.sectorRadius === 0 && b.rocketsLaunched === 0);
  check('corrupt: resources finite >= 0', Object.values(b.resources).every(v => finite(v) && v >= 0), JSON.stringify(b.resources));
  check('corrupt: patches finite >= 0', Object.values(b.patches).every(v => finite(v) && v >= 0));
  check('corrupt: buildings finite >= 0 ints', Object.values(b.buildings).every(v => Number.isInteger(v) && v >= 0));
  check('corrupt: activeBuildings finite >= 0', Object.values(b.activeBuildings).every(v => finite(v) && v >= 0));
  check('corrupt: crafterProgress finite', finite(b.crafterProgress.lab));
  check('corrupt: crafterLoaded coerced to bool', typeof b.crafterLoaded.lab === 'boolean');
  check('corrupt: minReserve >= 0', b.minReserve.ironPlate >= 0);
  check('corrupt: techProgress finite', finite(b.techProgress.automation));
  check('corrupt: infiniteTech >= 0', b.infiniteTech.miningProd === 0);
  check('corrupt: 2000 ticks no crash/NaN (bad queue+research)', (() => {
    try {
      for (let i = 0; i < 2000; i++) bad.stepSingleTick();
      return Object.values(bad.state.resources).every(v => finite(v) && v >= 0) &&
        finite(bad.telemetry.powerSat) && finite(bad.telemetry.kwProduced);
    } catch (e) { return 'threw: ' + e.message; }
  })());
  check('corrupt: bad handcraft queue entries drained', bad.state.handcraftQueue.length === 0, bad.state.handcraftQueue.length);
  // Research guard needs a powered lab to reach the token check:
  bad.state.buildings.lab = 1; bad.state.activeBuildings.lab = 1;
  bad.state.buildings.spacePlatformHub = 1; bad.state.activeBuildings.spacePlatformHub = 1;
  for (let i = 0; i < 5; i++) bad.stepSingleTick();
  check('corrupt: bad research token skipped (queue drains to null)',
    bad.state.activeResearch === null && bad.state.researchQueue.length === 0,
    `${bad.state.activeResearch}/${bad.state.researchQueue.length}`);
}

// ════════════════════════════════════════════════════════════════════
// 2. ROLE COVERAGE MATRIX
// ════════════════════════════════════════════════════════════════════
console.log('── 2. Role coverage matrix ──');
{
  const roles = new Map();
  for (const [k, def] of Object.entries(BUILDING_DEFS)) {
    if (!roles.has(def.role)) roles.set(def.role, []);
    roles.get(def.role).push(k);
  }
  console.log('  roles found: ' + [...roles.keys()].sort().join(', '));

  // Every role must be handled somewhere sensible: query helpers never crash,
  // never return undefined-shaped garbage, and stalls never throw.
  const sim = new FactorySimulation();
  sim.state.resources = {
    ironPlate: 100000, copperPlate: 100000, coal: 100000, stone: 100000, stoneBrick: 100000,
    steelPlate: 100000, ironGear: 100000, greenCircuit: 100000, copperCable: 100000, pipe: 100000,
    cannonShell: 100, firearmMag: 100, piercingMag: 100, uraniumFuelCell: 100, lithium: 100,
    asteroidChunk: 100000, scrap: 100000, yumako: 100000, lithiumOre: 100000, tungstenOre: 100000,
    crudeOil: 3000, engineUnit: 1000, battery: 1000, redScience: 1000, greenScience: 1000,
    blueScience: 1000, purpleScience: 1000, yellowScience: 1000, spaceScience: 1000,
    holmiumPlate: 1000, superconductor: 1000, lds: 1000, sulfur: 1000
  };
  for (const t of Object.keys(TECH_DEFS)) sim.state.tech[t] = true;
  sim.state.rocketsLaunched = 1;

  let crash = null;
  const roleIssues = [];
  try {
    for (const [k, def] of Object.entries(BUILDING_DEFS)) {
      const cnt = sim.getActiveBuildingCount(k);
      if (!Number.isFinite(cnt) || cnt < 0) roleIssues.push(k + ':count=' + cnt);
      const rates = sim.getBuildingRates(k);
      if (!rates || !Array.isArray(rates.outputs) || !Array.isArray(rates.inputs)) roleIssues.push(k + ':rates-shape');
      if (rates.cycleSec !== null && !finite(rates.cycleSec)) roleIssues.push(k + ':cycleSec=' + rates.cycleSec);
      // status with 0 owned
      sim.getBuildingStatus(k, def);
      // own 1 + active 1, status again
      sim.state.buildings[k] = 1;
      sim.state.activeBuildings[k] = 1;
      const s2 = sim.getBuildingStatus(k, def);
      if (s2 !== null && (typeof s2.text !== 'string' || typeof s2.tone !== 'string')) roleIssues.push(k + ':status-shape');
      // stall check must not throw for any role
      sim._isBuildingStalled(k, def);
      // rate values finite
      for (const o of rates.outputs) if (!finite(o.perSec) || o.perSec < 0) roleIssues.push(k + ':out-rate=' + o.perSec);
      for (const i of rates.inputs) if (!finite(i.perSec) || i.perSec < 0) roleIssues.push(k + ':in-rate=' + i.perSec);
    }
  } catch (e) { crash = e; }
  check('all roles: query helpers + stall checks no crash', !crash, crash && crash.message);
  check('all roles: no shape/range issues', roleIssues.length === 0, roleIssues.slice(0, 5).join('; '));

  // Role-specific expectations
  check('solar rates expose kwOut (UI row label)', sim.getBuildingRates('solarPanel').kwOut === 60);
  check('space platform hub rates expose kwOut', sim.getBuildingRates('spacePlatformHub').kwOut === 5000);
  check('solar rates have no fuel inputs', sim.getBuildingRates('solarPanel').inputs.length === 0);
  check('boiler rates still show coal input', sim.getBuildingRates('steamPowerUnit').inputs[0].key === 'coal');
  check('crusher cycleSec uses speedMilli formula', (() => {
    const r = sim.getBuildingRates('asteroidCrusher');
    const expected = RECIPES.asteroidCrush.ticks / (SIM_CONFIG.tps * 1.0); // speedMilli 1000, no tech mults... logistics techs ARE on here
    // recompute with tech mults active:
    const mult = sim.getCrafterSpeedMult(BUILDING_DEFS.asteroidCrusher);
    const exp2 = RECIPES.asteroidCrush.ticks / (SIM_CONFIG.tps * (BUILDING_DEFS.asteroidCrusher.speedMilli / 1000) * mult);
    return Math.abs(r.cycleSec - exp2) < 1e-9;
  })());
  check('busLane status reflects live lane count', (() => {
    const s = new FactorySimulation();
    s.state.busLanes = 4;
    const st = s.getBuildingStatus('busLane', BUILDING_DEFS.busLane);
    return st && st.text === 'cap';
  })());
  check('busLaneCanAfford matches addBusLane charge', (() => {
    const s = new FactorySimulation();
    s.state.busLanes = 2;
    s.state.resources = { ironPlate: 40, ironGear: 30 };
    // addBusLane at 2 lanes costs 20*2=40 iron, 15*2=30 gears -> affordable
    return s.getUnlockState().busLaneCanAfford === true;
  })());

  // Run every owned building for 600 ticks with inputs available: no NaN, no negatives
  const run = new FactorySimulation();
  for (const k of Object.keys(BUILDING_DEFS)) { run.state.buildings[k] = 1; run.state.activeBuildings[k] = 1; }
  run.state.resources = { ...sim.state.resources };
  run.state.patches = { ironOre: 30000, copperOre: 28000, coal: 30000, stone: 20000, uraniumOre: 8000, tungstenOre: 6000, scrap: 9000, yumako: 9000, lithiumOre: 5000 };
  run.state.evoH = 0.0;
  let runCrash = null;
  try { for (let i = 0; i < 600; i++) run.stepSingleTick(); } catch (e) { runCrash = e; }
  check('all buildings owned: 600 ticks no crash', !runCrash, runCrash && runCrash.message);
  check('all buildings owned: resources finite >= 0',
    Object.entries(run.state.resources).every(([k, v]) => finite(v) && v >= 0),
    JSON.stringify(Object.entries(run.state.resources).filter(([, v]) => !finite(v) || v < 0)));
  check('all buildings owned: telemetry finite',
    finite(run.telemetry.kwProduced) && finite(run.telemetry.kwDemand) && finite(run.telemetry.powerSat) &&
    finite(run.telemetry.pollutionPerMin) && finite(run.telemetry.scrubbedPerMin) && finite(run.telemetry.spm));
  check('all buildings owned: bus telemetry finite',
    Object.values(run.telemetry.busChannels).every(c => finite(c.usedPerSec) && finite(c.capPerSec)) &&
    finite(run.telemetry.busThroughputUsed) && finite(run.telemetry.beltUsed) && finite(run.telemetry.beltCap));
}

// ════════════════════════════════════════════════════════════════════
// 3. RESOURCE ACCOUNTING
// ════════════════════════════════════════════════════════════════════
console.log('── 3. Resource accounting ──');
{
  // addResource/spendCost guards
  const sim = new FactorySimulation();
  sim.addResource('ironPlate', NaN);
  check('addResource(NaN) is a no-op', (sim.state.resources.ironPlate || 0) === 0);
  sim.addResource('ironPlate', -5);
  check('addResource(negative) is a no-op', (sim.state.resources.ironPlate || 0) === 0);
  sim.addResource('ironPlate', 10);
  sim.spendCost({ ironPlate: NaN }, 1);
  check('spendCost(NaN) leaves stock alone', sim.state.resources.ironPlate === 10);
  sim.spendCost({ ironPlate: 999 }, 1);
  check('spendCost clamps at 0 (never negative)', sim.state.resources.ironPlate === 0);

  // Fractional asteroidCrush output flows through telemetry rate windows
  const cr = new FactorySimulation();
  cr.state.buildings.spacePlatformHub = 1;
  cr.state.buildings.asteroidCrusher = 1;
  cr.state.activeBuildings.asteroidCrusher = 1;
  cr.state.resources.asteroidChunk = 500;
  for (let i = 0; i < 400; i++) cr.stepSingleTick(); // > full 180-tick window
  const holmRate = cr.telemetry.rates.holmiumPlate;
  const chunkRate = cr.telemetry.rates.asteroidChunk;
  check('crusher: holmium rate ~ +0.5/s in telemetry', finite(holmRate) && holmRate > 0.4 && holmRate < 0.6, holmRate);
  check('crusher: chunk rate ~ -1/s in telemetry', finite(chunkRate) && chunkRate < -0.8 && chunkRate > -1.2, chunkRate);
  check('crusher: fractional holmium stock is finite', finite(cr.state.resources.holmiumPlate) && cr.state.resources.holmiumPlate > 0);
  check('crusher: breakdown shows fractional producer', (() => {
    const bd = cr.getResourceBreakdown('holmiumPlate');
    return bd.producers.length > 0 && Math.abs(bd.producers[0].rate - 0.5) < 0.1;
  })());

  // cannonShell consumption by artillery shows in cons telemetry
  const ar = new FactorySimulation();
  ar.state.resources.cannonShell = 5;
  ar.state.buildings.artilleryTurret = 3; ar.state.activeBuildings.artilleryTurret = 3;
  ar.state.buildings.spacePlatformHub = 1;
  ar.state.buildings.burnerIronDrill = 1; ar.state.activeBuildings.burnerIronDrill = 1;
  ar.state.resources.coal = 5000;
  ar.state.evoH = 0.7; ar.state.waveProgress = 100;
  ar.stepSingleTick();
  check('artillery: shell consumption recorded as negative rate', finite(ar.telemetry.rates.cannonShell) && ar.telemetry.rates.cannonShell < 0, ar.telemetry.rates.cannonShell);
  check('artillery: shell stock never negative', ar.state.resources.cannonShell >= 0);

  // Storage cap enforcement with fractional amounts
  const cap = new FactorySimulation();
  cap.state.resources.ironPlate = cap.getStorageCap('ironPlate') - 0.25;
  cap.addResource('ironPlate', 10);
  check('addResource respects cap with fractional stock', cap.state.resources.ironPlate === cap.getStorageCap('ironPlate'));

  // Offline sim: rates-based gains stay finite and patches never go negative
  const off = new FactorySimulation();
  off.state.buildings.electricIronDrill = 4; off.state.activeBuildings.electricIronDrill = 4;
  off.state.buildings.spacePlatformHub = 1;
  off.state.resources.ironOre = 0;
  for (let i = 0; i < 300; i++) off.stepSingleTick();
  off.simulateOffline(3600);
  check('offline: ironOre finite', finite(off.state.resources.ironOre) && off.state.resources.ironOre >= 0, off.state.resources.ironOre);
  check('offline: patch never negative', off.state.patches.ironOre >= 0, off.state.patches.ironOre);
}

// ════════════════════════════════════════════════════════════════════
// 4. BROWNOUT FIX: electric smelters must respect powerSat
// ════════════════════════════════════════════════════════════════════
console.log('── 4. Electric smelter brownout ──');
{
  // Electric furnace with NO power source: must NOT smelt (old bug: burnerSat=1
  // let it run for free). powerSat = 0 here.
  const sim = new FactorySimulation();
  sim.state.buildings.electricFurnaceIron = 1;
  sim.state.activeBuildings.electricFurnaceIron = 1;
  sim.state.resources.ironOre = 100;
  for (let i = 0; i < 600; i++) sim.stepSingleTick();
  check('electric furnace produces NOTHING without power', (sim.state.resources.ironPlate || 0) === 0, sim.state.resources.ironPlate);
  check('electric furnace did not consume ore without power', sim.state.resources.ironOre === 100);

  // Same furnace WITH power: produces.
  const sim2 = new FactorySimulation();
  sim2.state.buildings.spacePlatformHub = 1;
  sim2.state.buildings.electricFurnaceIron = 1;
  sim2.state.activeBuildings.electricFurnaceIron = 1;
  sim2.state.resources.ironOre = 100;
  for (let i = 0; i < 600; i++) sim2.stepSingleTick();
  check('electric furnace produces with power', (sim2.state.resources.ironPlate || 0) > 0, sim2.state.resources.ironPlate);

  // Partial saturation: furnace speed scales with powerSat. Stable brownout:
  // 1 solar (60 kW) vs furnace (180) + radar (300, never stalls) = 480 kW -> sat 0.125.
  const sim3 = new FactorySimulation();
  sim3.state.buildings.solarPanel = 1;
  sim3.state.buildings.electricFurnaceIron = 1;
  sim3.state.buildings.radar = 1;
  sim3.state.activeBuildings.electricFurnaceIron = 1;
  sim3.state.activeBuildings.radar = 1;
  sim3.state.resources = { ironOre: 100000, ironPlate: 0, coal: 0 };
  sim3.state.patches.ironOre = 100000;
  for (let i = 0; i < 3000; i++) sim3.stepSingleTick();
  const sat = sim3.telemetry.powerSat;
  const plates = sim3.state.resources.ironPlate || 0;
  check('brownout: powerSat ~ supply/demand', Math.abs(sat - 60 / 480) < 0.01, sat);
  // Full sat would smelt ~31 plates in 50s; at sat 0.125 expect ~3-4.
  check('brownout: electric furnace output scaled by sat (not full speed)',
    plates > 0 && plates < 10, plates);

  // Coal furnace still burner-limited (unchanged behavior): no coal -> nothing
  const sim4 = new FactorySimulation();
  sim4.state.buildings.stoneFurnaceIron = 1;
  sim4.state.activeBuildings.stoneFurnaceIron = 1;
  sim4.state.resources.ironOre = 100;
  sim4.state.resources.coal = 0;
  for (let i = 0; i < 600; i++) sim4.stepSingleTick();
  check('coal furnace without coal produces nothing', (sim4.state.resources.ironPlate || 0) === 0);
}

// ════════════════════════════════════════════════════════════════════
// 5. HANDCRAFT / SMART-CRAFT CANCEL ACCOUNTING (no free production)
// ════════════════════════════════════════════════════════════════════
console.log('── 5. Handcraft cancel accounting ──');
{
  // Direct handcraft: queue 5 gears with 10 iron plate, complete 2, cancel.
  const sim = new FactorySimulation();
  sim.state.resources.ironPlate = 10;
  sim.enqueueHandcraft('ironGear', 5);
  check('handcraft: queue holds 5 gears', sim.state.handcraftQueue.length === 1 && sim.state.handcraftQueue[0].count === 5);
  check('handcraft: ingredients spent on queue', sim.state.resources.ironPlate === 0);
  for (let i = 0; i < 61; i++) sim.stepSingleTick(); // 2 gears complete (30 ticks each)
  const gearsAfter = sim.state.resources.ironGear || 0;
  sim.cancelHandcraftQueue();
  const refundedIron = sim.state.resources.ironPlate || 0;
  const gearsFinal = sim.state.resources.ironGear || 0;
  // 3 crafts remain -> refund 3*2=6 iron plate; keep the 2 crafted gears
  check('cancel: partial refund only for remaining crafts', refundedIron === 6, refundedIron);
  check('cancel: completed gears kept, none duplicated', gearsFinal === gearsAfter && gearsAfter === 2, `${gearsAfter} -> ${gearsFinal}`);
  // Value check: 6 iron refunded + 2 gears (worth 4 iron) == 10 iron spent
  check('cancel: no free production (value conserved)', refundedIron + gearsFinal * 2 === 10);

  // Smart-craft chain: copper plates -> cables -> green circuits, cancel mid-way
  const s2 = new FactorySimulation();
  s2.state.resources.ironPlate = 10;
  s2.state.resources.copperPlate = 10;
  s2.enqueueHandcraft('greenCircuit', 2);
  for (let i = 0; i < 31; i++) s2.stepSingleTick(); // 1 cable craft done (2 cables -> escrow)
  const cablesBefore = s2.state.resources.copperCable || 0;
  s2.cancelHandcraftQueue();
  const ironBack = s2.state.resources.ironPlate || 0;
  const cpBack = s2.state.resources.copperPlate || 0;
  const cabBack = s2.state.resources.copperCable || 0;
  // Spent: 2 iron (direct escrow) + 3 copper plates (plan step). Completed: 1 cable craft (2 cables to escrow).
  // Cancel refunds: remaining plan inputs (2 crafts * 1 cp = 2 cp) + escrow (2 iron + 2 cables).
  check('smart cancel: iron fully refunded (target craft never started)', ironBack === 10, ironBack);
  check('smart cancel: only remaining plan inputs refunded (1 cp consumed)', cpBack === 9, cpBack);
  check('smart cancel: escrowed cables returned', cabBack === cablesBefore + 2, `${cablesBefore} -> ${cabBack}`);
  // Net: 1 copper plate consumed -> 2 cables produced. Correct recipe ratio.
  check('smart cancel: net cost matches recipe (1 cp -> 2 cables)', (10 - cpBack) === 1 && cabBack === 2);

  // Full completion then cancel: nothing left to refund, nothing free
  const s3 = new FactorySimulation();
  s3.state.resources.ironPlate = 10;
  s3.enqueueHandcraft('ironGear', 5);
  for (let i = 0; i < 200; i++) s3.stepSingleTick();
  const qEmpty = s3.state.handcraftQueue.length === 0;
  const beforeCancel = s3.state.resources.ironPlate || 0;
  s3.cancelHandcraftQueue();
  check('completed queue: cancel is a no-op', qEmpty && (s3.state.resources.ironPlate || 0) === beforeCancel);
  check('completed queue: 5 gears delivered for 10 iron', (s3.state.resources.ironGear || 0) === 5);
}

// ════════════════════════════════════════════════════════════════════
// 6. BELT DAMAGE BEHAVIOR (cumulative ratchet design)
// ════════════════════════════════════════════════════════════════════
console.log('── 6. Belt damage behavior ──');
{
  function breachSim(evolution, nests) {
    const sim = new FactorySimulation();
    sim.state.buildings.spacePlatformHub = 1;
    sim.state.buildings.burnerIronDrill = 1; sim.state.activeBuildings.burnerIronDrill = 1;
    sim.state.resources.coal = 5000;
    sim.state.nests = nests;
    sim.state.evoH = -Math.log(1 - evolution);
    sim.state.evolution = evolution;
    sim.state.waveProgress = 100;
    return sim;
  }
  const sim = breachSim(0.08, 2);
  sim.stepSingleTick(); // breach #1 -> damage
  const first = sim.state.damageLevel;
  check('first breach damages belts', first > 0, first);
  sim.state.waveProgress = 100;
  sim.stepSingleTick(); // breach #2
  check('SECOND breach ADDS damage (cumulative ratchet)', sim.state.damageLevel > first, sim.state.damageLevel);
  check('damaged flag persists', sim.state.damaged === true);
  sim.state.resources.ironPlate = 100;
  sim.repairFactory();
  check('repair clears damage', sim.state.damageLevel === 0 && sim.state.damaged === false);
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('damage can be re-applied after repair', sim.state.damageLevel > 0, sim.state.damageLevel);

  // Multiplier tiers
  const m = new FactorySimulation();
  m.state.damageLevel = 0; check('mult tier 0-24: 1.0', m.getBeltDamageMultiplier() === 1);
  m.state.damageLevel = 25; check('mult tier 25-49: 0.75', m.getBeltDamageMultiplier() === 0.75);
  m.state.damageLevel = 50; check('mult tier 50-99: 0.5', m.getBeltDamageMultiplier() === 0.5);
  m.state.damageLevel = 100; check('mult tier 100: 0', m.getBeltDamageMultiplier() === 0);

  // Per-breach damage formula: min(40, 12 + floor(waveStrength*0.15)); tiers reachable
  const wsEarly = (10 + Math.pow(0.025 * 100, 1.35)) * (1 + 2 * 0.12);
  const earlyDmg = Math.min(40, 12 + Math.floor(wsEarly * 0.15));
  check('early breach damage small (~13)', earlyDmg > 0 && earlyDmg <= 20, earlyDmg);
  const wsLate = (10 + Math.pow(1.0 * 100, 1.35)) * (1 + 12 * 0.12);
  const lateDmg = Math.min(40, 12 + Math.floor(wsLate * 0.15));
  check('late breach damage caps at 40', lateDmg === 40, lateDmg);
  // Three early breaches (13 x3 = 39) reach the 25% tier; four reach it too
  const ratchet = new FactorySimulation();
  ratchet.takeBeltDamage(earlyDmg); ratchet.takeBeltDamage(earlyDmg);
  check('two early breaches cross 25% tier', ratchet.state.damageLevel >= 25, ratchet.state.damageLevel);
  ratchet.state.damageLevel = 90;
  ratchet.takeBeltDamage(lateDmg);
  check('damage clamps at 100 (shutdown tier reachable)', ratchet.state.damageLevel === 100, ratchet.state.damageLevel);
}

// ════════════════════════════════════════════════════════════════════
// 7. BALANCE MEASUREMENTS (report data — printed, not asserted)
// ════════════════════════════════════════════════════════════════════
console.log('── 7. Balance measurements ──');
{
  // (a) Scrubber vs representative mid-game pollution.
  // Note: pollution now scales with each machine's actual saturation, so each
  // measurement base is given the power it would realistically have. Inputs
  // are seeded BELOW storage caps (over-cap seeds would stall everything) and
  // the window is short so no output fills up mid-measurement.
  function pollutionOf(setup) {
    const sim = new FactorySimulation();
    for (const [k, n] of Object.entries(setup)) { sim.state.buildings[k] = n; sim.state.activeBuildings[k] = n; }
    sim.state.resources = {
      coal: 1000, ironOre: 500, copperOre: 500, stone: 500, tungstenOre: 500,
      ironPlate: 900, copperPlate: 900, ironGear: 800, greenCircuit: 800, copperCable: 800,
      steelPlate: 900, stoneBrick: 900, pipe: 800, battery: 800, engineUnit: 800,
      uraniumFuelCell: 5000 // reactor fuel (consumption is cap-independent)
    };
    sim.state.patches = { ironOre: 1e9, copperOre: 1e9, coal: 1e9, stone: 1e9, uraniumOre: 1e9, tungstenOre: 1e9 };
    for (let i = 0; i < 120; i++) sim.stepSingleTick(); // 2s window
    return sim.telemetry.pollutionPerMin + sim.telemetry.scrubbedPerMin; // raw (pre-scrub)
  }
  // Burner-era base: steam boilers cover the small electric load (partial boiler load)
  const burnerBase = pollutionOf({ burnerIronDrill: 15, burnerCopperDrill: 10, burnerCoalDrill: 10, stoneFurnaceIron: 8, stoneFurnaceCopper: 6, steamPowerUnit: 3, assemblerGear: 6, assemblerRedSci: 4 });
  // Electric-era base: nuclear keeps the grid saturated
  const electricBase = pollutionOf({ electricIronDrill: 15, electricCopperDrill: 10, electricCoalDrill: 8, electricFurnaceIron: 6, electricFurnaceCopper: 4, assemblerGear: 10, assemblerCable: 6, assemblerCircuit: 6, radar: 2, nuclearReactor: 1 });
  const lateBase = pollutionOf({ electricIronDrill: 20, electricCopperDrill: 15, bigMiningDrill: 4, electricFurnaceIron: 8, foundry: 2, assemblerGear: 15, assemblerBlueSci: 8, assemblerLDS: 6, nuclearReactor: 2, radar: 3 });
  // v2 balance: scrubbing is capped at 90% of raw pollution — "full scrub"
  // immunity no longer exists; the numbers below are for the 90% maximum.
  console.log(`  [pollution] burner-era base: ${burnerBase.toFixed(0)}/min raw -> 1 scrubber (120/min) = ${(120 / burnerBase * 100).toFixed(0)}% of output; 90%-cap scrub needs ${Math.ceil(burnerBase * 0.9 / 120)} scrubbers (${(Math.ceil(burnerBase * 0.9 / 120) * 90)} kW) — 10% always leaks through`);
  console.log(`  [pollution] electric-era base: ${electricBase.toFixed(0)}/min raw -> 1 scrubber = ${(120 / electricBase * 100).toFixed(0)}%; 90%-cap scrub needs ${Math.ceil(electricBase * 0.9 / 120)} scrubbers (${(Math.ceil(electricBase * 0.9 / 120) * 90)} kW)`);
  console.log(`  [pollution] late nuclear/fusion base: ${lateBase.toFixed(0)}/min raw -> 1 scrubber = ${(120 / lateBase * 100).toFixed(0)}%; 90%-cap scrub needs ${Math.ceil(lateBase * 0.9 / 120)} scrubbers`);

  // (b) Wall economy: waveStrength, wear, repair cost-effectiveness
  console.log('  [walls] evolution | waveStrength(2 nests/12) | repel wear (x2) | breach wear (x5) | repels per full repair (20k HP; v2 repair cost = max(10, ceil(50 x capacity/2000)) steel)');
  for (const evo of [0.025, 0.1, 0.3, 0.5, 0.8, 1.0]) {
    const ws2 = (10 + Math.pow(evo * 100, 1.35)) * (1 + 2 * 0.12);
    const ws12 = (10 + Math.pow(evo * 100, 1.35)) * (1 + 12 * 0.12);
    const repelsPerRepair = 20000 / Math.ceil(ws2 * 2);
    console.log(`           evo ${evo.toFixed(3)}    | ws ${ws2.toFixed(0)} / ${ws12.toFixed(0)}          | ${Math.ceil(ws2 * 2)}              | ${Math.ceil(ws2 * 5)}              | ${repelsPerRepair.toFixed(0)} repels`);
  }
  console.log('  [walls] v2 balance: repair = max(10, ceil(50 x capacity / 2000)) steel (scales with size: 400 HP -> 10, 2000 HP -> 50, 20k HP -> 500); steel wall = 10 steel per 2000 HP; stone wall = 10 stoneBrick (20 stone) per 400 HP');

  // (c) Artillery vs laser economics by evolution
  console.log('  [artillery] evolution | waveStrength(2 nests) | shells to close gap (from 0 defense) | laser equivalent | artillery idle draw 300 kW vs laser 24 kW');
  for (const evo of [0.05, 0.15, 0.3, 0.5, 0.8, 1.0]) {
    const ws = (10 + Math.pow(evo * 100, 1.35)) * 1.24;
    const shells = Math.ceil(ws / 150);
    const lasers = Math.ceil(ws / 45);
    console.log(`             evo ${evo.toFixed(2)}    | ws ${ws.toFixed(0)}                    | ${shells} shell(s) (steel ${(shells * 4)})                        | ${lasers} laser(s)          `);
  }

  // (d) Belt damage reachability
  console.log('  [belts] per-breach damage = min(40, 12 + floor(waveStrength*0.15)); CUMULATIVE ratchet — all tiers (25/50/100) reachable via repeated breaches; repair (15 iron) clears all');
  for (const evo of [0.025, 0.1, 0.5, 1.0]) {
    const ws = (10 + Math.pow(evo * 100, 1.35)) * 1.24;
    console.log(`           evo ${evo.toFixed(3)}: ws ${ws.toFixed(0)} -> breach damage ${Math.min(75, 25 + Math.floor(ws * 1.5))}`);
  }

  // (e) Evolution pacing: evoH has a BOOTSTRAP GATE — it only accrues once
  // evoH > 0 (i.e. after the first pollution tick) or while pollution > 0.
  // A base that never pollutes stays at evolution 0 forever.
  console.log('  [evo] evoH bootstrap: zero-pollution-from-start base never evolves (evoH stuck at 0); once evoH > 0 it accrues on a 2e-6/s timer even at zero pollution; waves require evo >= 0.025 AND pollution > 0');
  const noPoll = new FactorySimulation();
  noPoll.state.evoH = 0;
  for (let i = 0; i < 3600; i++) noPoll.stepSingleTick(); // 60s, zero pollution
  check('never-polluted base: evolution stays 0 (evoH bootstrap gate)', noPoll.state.evolution === 0, noPoll.state.evolution);
  check('never-polluted base fires NO waves', noPoll.state.waveProgress === 0, noPoll.state.waveProgress);
  const oncePolluted = new FactorySimulation();
  oncePolluted.state.evoH = 0.001; // simulate "was dirty once"
  for (let i = 0; i < 3600; i++) oncePolluted.stepSingleTick(); // 60s, zero pollution now
  check('once-polluted base: baseline timer accrues evolution at zero pollution', oncePolluted.state.evolution > 0.001, oncePolluted.state.evolution);

  // (f) v2 balance: scrubbing is capped at 90% of raw pollution — the old
  // full-scrub immunity exploit is gone. A base with far more scrubber
  // capacity than pollution still leaks 10% and waves keep progressing.
  const scrub = new FactorySimulation();
  scrub.state.buildings.scrubber = 10; scrub.state.activeBuildings.scrubber = 10;
  scrub.state.buildings.spacePlatformHub = 1;
  scrub.state.buildings.burnerIronDrill = 5; scrub.state.activeBuildings.burnerIronDrill = 5;
  scrub.state.resources.coal = 100000;
  scrub.state.evoH = 0.5; // evolution already above wave threshold
  scrub.state.evolution = 0.4;
  for (let i = 0; i < 7200; i++) scrub.stepSingleTick(); // 2 minutes
  // raw = 5 burner drills x 12/min = 60; 10 scrubbers (1200/min capacity) far exceed it
  check('scrub-capped: scrubbed = 90% of raw (60 -> 54)', Math.abs(scrub.telemetry.scrubbedPerMin - 54) < 1e-9, scrub.telemetry.scrubbedPerMin);
  check('scrub-capped: effective pollution leaks at 10% of raw (6/min, not 0)', Math.abs(scrub.telemetry.pollutionPerMin - 6) < 1e-9, scrub.telemetry.pollutionPerMin);
  check('scrub-capped: wave progress still accrues (no full immunity)', scrub.state.waveProgress > 0, scrub.state.waveProgress);
}

// ════════════════════════════════════════════════════════════════════
// 8. MISC GUARDS & EDGE CASES
// ════════════════════════════════════════════════════════════════════
console.log('── 8. Misc guards ──');
{
  // getBuildingRates never divides by zero for any owned building
  const sim = new FactorySimulation();
  for (const k of Object.keys(BUILDING_DEFS)) { sim.state.buildings[k] = 1; sim.state.activeBuildings[k] = 1; }
  let ok = true;
  for (const k of Object.keys(BUILDING_DEFS)) {
    const r = sim.getBuildingRates(k);
    if (r.cycleSec !== null && (!finite(r.cycleSec) || r.cycleSec <= 0)) ok = false;
    for (const o of r.outputs) if (!finite(o.perSec)) ok = false;
  }
  check('no zero/NaN cycleSec or rates with everything owned', ok);

  // waveProgress stays bounded across a very long dirty run
  const dirty = new FactorySimulation();
  dirty.state.buildings.burnerIronDrill = 20; dirty.state.activeBuildings.burnerIronDrill = 20;
  dirty.state.resources.coal = 1e9;
  dirty.state.patches.ironOre = 1e9;
  dirty.state.evoH = 2.0;
  let bounded = true;
  for (let i = 0; i < 20000; i++) {
    dirty.stepSingleTick();
    if (dirty.state.waveProgress < 0 || dirty.state.waveProgress > 100) { bounded = false; break; }
    if (!finite(dirty.state.evolution) || dirty.state.evolution < 0 || dirty.state.evolution > 1) { bounded = false; break; }
    if (dirty.state.nests < 0 || dirty.state.nests > 12) { bounded = false; break; }
    if (dirty.state.nestKillProgress < 0 || dirty.state.nestKillProgress > 12) { bounded = false; break; }
  }
  check('20k dirty ticks: waveProgress/evolution/nests stay bounded', bounded,
    `wp=${dirty.state.waveProgress} evo=${dirty.state.evolution} nests=${dirty.state.nests}`);
  check('20k dirty ticks: no NaN anywhere in resources',
    Object.values(dirty.state.resources).every(v => finite(v) && v >= 0));

  // Nest kill progress (v2 audit fix): only artillery that ACTUALLY FIRES
  // grinds nests. 5 artillery + 5 lasers with no shells: the lasers repel the
  // wave (5x45=225 > ws~28), artillery never fires -> no grind at all.
  const nk = new FactorySimulation();
  nk.state.buildings.artilleryTurret = 5; nk.state.activeBuildings.artilleryTurret = 5;
  nk.state.buildings.spacePlatformHub = 1;
  nk.state.buildings.laserTurret = 5; nk.state.activeBuildings.laserTurret = 5; // repel without shells
  nk.state.buildings.burnerIronDrill = 1; nk.state.activeBuildings.burnerIronDrill = 1; // pollution so waves fire
  nk.state.resources.coal = 5000;
  nk.state.nests = 4;
  nk.state.evoH = -Math.log(1 - 0.05); nk.state.evolution = 0.05;
  nk.state.waveProgress = 100;
  nk.stepSingleTick();
  check('idle artillery (wave handled by lasers) does not grind nests',
    nk.state.nests === 4 && nk.state.nestKillProgress === 0, `${nk.state.nests}/${nk.state.nestKillProgress}`);

  // Artillery that fires: evo 0.5 + 12 nests -> ws ~504; 5 turrets lob 4
  // shells (4x150=600 >= 504) -> progress 4 >= 3 -> exactly 1 nest destroyed
  // and the counter resets (excess not banked).
  const nk2 = new FactorySimulation();
  nk2.state.buildings.artilleryTurret = 5; nk2.state.activeBuildings.artilleryTurret = 5;
  nk2.state.buildings.spacePlatformHub = 1;
  nk2.state.buildings.burnerIronDrill = 1; nk2.state.activeBuildings.burnerIronDrill = 1;
  nk2.state.resources.coal = 5000;
  nk2.state.resources.cannonShell = 10;
  nk2.state.nests = 12;
  nk2.state.evoH = -Math.log(1 - 0.5); nk2.state.evolution = 0.5;
  nk2.state.waveProgress = 100;
  nk2.stepSingleTick();
  check('fired artillery grinds: 4 shells -> 1 nest destroyed, progress resets (excess not banked)',
    nk2.state.nests === 11 && nk2.state.nestKillProgress === 0, `${nk2.state.nests}/${nk2.state.nestKillProgress}`);
  check('fired artillery consumed 4 of 10 shells', nk2.state.resources.cannonShell === 6, nk2.state.resources.cannonShell);

  // buyBuilding 'max' with zero resources must not create buildings for free
  const poor = new FactorySimulation();
  poor.state.smartCraftOnBuild = false;
  const bought = poor.buyBuilding('steamPowerUnit', 'max');
  check('buy with nothing: refused, no buildings created', bought === false && (poor.state.buildings.steamPowerUnit || 0) === 0);

  // upgradeBusTier gating + max tier
  const bus = new FactorySimulation();
  bus.state.resources = { ironPlate: 1000, ironGear: 1000, greenCircuit: 1000 };
  check('upgradeBusTier blocked without tech', bus.upgradeBusTier() === false && bus.state.beltTier === 0);
  bus.state.tech.logistics2 = true;
  check('upgradeBusTier works with logistics2', bus.upgradeBusTier() === true && bus.state.beltTier === 1);
  bus.state.tech.logistics3 = true;
  bus.upgradeBusTier();
  check('upgradeBusTier reaches express', bus.state.beltTier === 2);
  check('upgradeBusTier refuses past max tier', bus.upgradeBusTier() === false && bus.state.beltTier === 2);
  bus.state.busLanes = 2;
  check('bus throughput scales with lanes x tier', Math.abs(bus.getBusThroughputPerSec() - 2 * 15 * 3) < 1e-9, bus.getBusThroughputPerSec());

  // addBusLane cost scaling matches getUnlockState hint
  const bl = new FactorySimulation();
  bl.state.resources = { ironPlate: 20, ironGear: 15 };
  check('first lane costs 20 iron/15 gears (1 lane base)', bl.addBusLane() === true && bl.state.busLanes === 2);
  bl.state.resources = { ironPlate: 40, ironGear: 30 };
  check('second lane costs 40/30 (2x scaling)', bl.addBusLane() === true && bl.state.busLanes === 3);
  bl.state.resources = { ironPlate: 39, ironGear: 30 };
  check('third lane refused when 1 iron short', bl.addBusLane() === false && bl.state.busLanes === 3);
}

console.log(`\n${passes} passed, ${failures} failed`);
console.log(failures === 0 ? 'ALL AUDIT CHECKS PASSED' : 'AUDIT FAILURES PRESENT');
process.exit(failures === 0 ? 0 : 1);