'use strict';
// Smoke test for Factory Protocol sim.js integration fixes.
const Sim = require('../public/sim.js');
const { FactorySimulation, BUILDING_DEFS, RECIPES, RESOURCE_DEFS, TECH_DEFS, POCKET_CRAFT_DEFS } = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}

// ── 1. Data tables ──────────────────────────────────────────────
check('cannonShell in RESOURCE_DEFS (cat inter)',
  !!RESOURCE_DEFS.cannonShell && RESOURCE_DEFS.cannonShell.cat === 'inter');
check('cannonShell recipe present',
  !!RECIPES.cannonShell && RECIPES.cannonShell.ticks === 480 &&
  RECIPES.cannonShell.in.steelPlate === 4 && RECIPES.cannonShell.in.coal === 2 &&
  RECIPES.cannonShell.out.cannonShell === 1);
check('military2 tech exists', !!TECH_DEFS.military2);
check('logisticScience tech exists', !!TECH_DEFS.logisticScience);
check('logisticScience prereq chain intact (automation2 still requires it)',
  TECH_DEFS.automation2.prereqs.includes('logisticScience'));
check('assemblerCannonShell building exists',
  !!BUILDING_DEFS.assemblerCannonShell && BUILDING_DEFS.assemblerCannonShell.recipe === 'cannonShell');
check('pocket craft has cannonShell', POCKET_CRAFT_DEFS.some(p => p.key === 'cannonShell'));
check('artilleryTurret def intact', !!BUILDING_DEFS.artilleryTurret && BUILDING_DEFS.artilleryTurret.role === 'artillery');

// ── 2. Query helpers must not crash for ANY building (fresh + fully owned) ──
for (const variant of ['fresh', 'owned']) {
  const sim = new FactorySimulation();
  if (variant === 'owned') {
    for (const k of Object.keys(BUILDING_DEFS)) {
      sim.state.buildings[k] = 1;
      sim.state.activeBuildings[k] = 1;
    }
    sim.state.beltTier = 2;
    sim.state.resources = { ironPlate: 5000, coal: 5000, cannonShell: 0, steelPlate: 5000 };
    sim.state.evolution = 0.5;
    sim.state.waveProgress = 10;
  }
  let crashed = null;
  try {
    for (const [k, def] of Object.entries(BUILDING_DEFS)) {
      sim.getActiveBuildingCount(k);
      sim.getBuildingRates(k);
      sim.getBuildingStatus(k, def);
    }
  } catch (e) { crashed = e; }
  check('query helpers no-crash (' + variant + ')', !crashed, crashed && crashed.message);
}

// ── 3. getActiveBuildingCount semantics for new roles ───────────
{
  const sim = new FactorySimulation();
  sim.state.busLanes = 3;
  check('busLane count = state.busLanes', sim.getActiveBuildingCount('busLane') === 3);
  check('busLane rates report lane count', sim.getBuildingRates('busLane').active === 3);
  sim.state.beltTier = 1;
  check('beltUpgrade count by tier', sim.getActiveBuildingCount('busUpgrade') === 1 && sim.getActiveBuildingCount('busUpgrade2') === 0);
  sim.state.beltTier = 2;
  check('beltUpgrade2 count by tier', sim.getActiveBuildingCount('busUpgrade2') === 1);
  sim.state.buildings.asteroidCrusher = 2; sim.state.activeBuildings.asteroidCrusher = 1;
  check('crusher generic count', sim.getActiveBuildingCount('asteroidCrusher') === 1);
  sim.state.buildings.artilleryTurret = 3; sim.state.activeBuildings.artilleryTurret = 2;
  check('artillery generic count', sim.getActiveBuildingCount('artilleryTurret') === 2);
  const r = sim.getBuildingRates('artilleryTurret');
  check('artillery rates include defensePower', r && r.isArtillery === true && r.defensePower === 300 && r.ammoKey === 'cannonShell');
}

// ── 4. importState backwards-compat (old save: no damageLevel, legacy damaged flag) ──
{
  const sim = new FactorySimulation({ resources: { ironPlate: 100 }, buildings: { gunTurret: 2 }, damaged: true, evoH: 0 });
  check('old save damageLevel defaults to 0', sim.state.damageLevel === 0, sim.state.damageLevel);
  check('old save legacy damaged flag re-synced to false', sim.state.damaged === false);
  check('belt multiplier full at 0 damage', sim.getBeltDamageMultiplier() === 1);
  sim.takeBeltDamage(30);
  check('damage applies after import (no stuck flag)', sim.state.damageLevel === 30 && sim.state.damaged === true);
  check('graduated multiplier at 30%', sim.getBeltDamageMultiplier() === 0.75);
  // corrupt / weird values clamped
  const sim2 = new FactorySimulation({ damageLevel: 500 });
  check('damageLevel clamped to 100', sim2.state.damageLevel === 100);
  const sim3 = new FactorySimulation({ damageLevel: null });
  check('null damageLevel defaults to 0', sim3.state.damageLevel === 0);
  // repair still works end-to-end
  sim.state.resources.ironPlate = 100;
  check('repairFactory clears damage', sim.repairFactory() === true && sim.state.damageLevel === 0 && sim.state.damaged === false);
}

// ── 5. Crusher stall fix: no free holmium without chunks; produces with them ──
{
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;      // 5 MW solar so powerSat = 1
  sim.state.buildings.asteroidCrusher = 1;
  sim.state.activeBuildings.asteroidCrusher = 1;
  sim.state.resources.asteroidChunk = 0;
  for (let i = 0; i < 600; i++) sim.stepSingleTick();
  check('crusher produces NOTHING without chunks (stall fix)', (sim.state.resources.holmiumPlate || 0) === 0, sim.state.resources.holmiumPlate);
  check('stalled crusher draws no power', sim.telemetry.kwDemand === 0, sim.telemetry.kwDemand);
  sim.state.resources.asteroidChunk = 100;
  for (let i = 0; i < 600; i++) sim.stepSingleTick();
  const holm = sim.state.resources.holmiumPlate || 0;
  check('crusher produces holmium with chunks (~5 in 10s)', holm > 4 && holm <= 5.001, holm);
  check('crusher consumed chunks', sim.state.resources.asteroidChunk < 100, sim.state.resources.asteroidChunk);
  // status reflects missing input
  sim.state.resources.asteroidChunk = 0;
  sim.state.crafterLoaded.asteroidCrusher = false;
  const st = sim.getBuildingStatus('asteroidCrusher', BUILDING_DEFS.asteroidCrusher);
  check('crusher status = no input when starved', st && st.text === 'no input', st && st.text);
}

// ── 6. Artillery combat wiring ──────────────────────────────────
function makeCombatSim(shells, artilleryCount) {
  const sim = new FactorySimulation();
  sim.state.resources.cannonShell = shells;
  sim.state.buildings.artilleryTurret = artilleryCount;
  sim.state.activeBuildings.artilleryTurret = artilleryCount;
  sim.state.buildings.spacePlatformHub = 1;       // power
  sim.state.buildings.burnerIronDrill = 1;        // pollution source
  sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  sim.state.evoH = 0.7;                           // evolution ~0.50 -> waves active
  sim.state.waveProgress = 100;                   // wave fires this tick
  return sim;
}
{
  const sim = makeCombatSim(5, 3);
  sim.stepSingleTick();
  check('wave resolved (waveProgress reset)', sim.state.waveProgress < 100, sim.state.waveProgress);
  check('artillery fired only as needed (2 shells of 5)', sim.state.resources.cannonShell === 3, sim.state.resources.cannonShell);
  const log = sim.state.logs.find(l => l.text.indexOf('Biter attack repelled') === 0);
  check('repelled log includes cannon shells', !!log && log.text.indexOf('cannon shell') !== -1, log && log.text);
  check('no belt damage when repelled', sim.state.damageLevel === 0);
  check('shell consumption recorded in telemetry rates', !!sim.telemetry.rates.cannonShell);
}
{
  // Weak wave (low evolution) + 50 shells -> needShots caps usage at 1
  const sim = new FactorySimulation();
  sim.state.resources.cannonShell = 50;
  sim.state.buildings.artilleryTurret = 5;
  sim.state.activeBuildings.artilleryTurret = 5;
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.buildings.burnerIronDrill = 1;
  sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  sim.state.evoH = 0.03;                          // evolution ~0.0296 -> waveStrength ~14
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('weak wave: exactly 1 shell used of 50', sim.state.resources.cannonShell === 49, sim.state.resources.cannonShell);
  check('weak wave repelled by artillery', sim.state.damageLevel === 0);
}
{
  // No artillery -> shells untouched, old behaviour intact
  const sim = makeCombatSim(7, 0);
  sim.stepSingleTick();
  check('no artillery: shells untouched', sim.state.resources.cannonShell === 7);
  const log = sim.state.logs.find(l => l.text.indexOf('Biter attack') === 0 || l.text.indexOf('Belt damage') === 0 || l.text.indexOf('Warning') === 0);
  check('no-artillery wave still resolved/logged', !!log, log && log.text);
}
{
  // Artillery with zero shells under threat -> status 'no ammo'
  const sim = new FactorySimulation();
  sim.state.buildings.artilleryTurret = 1;
  sim.state.activeBuildings.artilleryTurret = 1;
  sim.state.resources.cannonShell = 0;
  sim.state.evolution = 0.5;
  const st = sim.getBuildingStatus('artilleryTurret', BUILDING_DEFS.artilleryTurret);
  check("artillery status 'no ammo' under threat", st && st.text === 'no ammo', st && st.text);
  sim.state.evolution = 0;
  sim.state.waveProgress = 0;
  const st2 = sim.getBuildingStatus('artilleryTurret', BUILDING_DEFS.artilleryTurret);
  check("artillery not 'no ammo' without threat", !(st2 && st2.text === 'no ammo'), st2 && st2.text);
}

// ── 7. Artillery purchase spends cannonShell ────────────────────
{
  const sim = new FactorySimulation();
  sim.state.resources.steelPlate = 200;
  sim.state.resources.cannonShell = 20;
  sim.state.resources.stoneBrick = 100;
  const ok = sim.buyBuilding('artilleryTurret', 1);
  check('buy artilleryTurret ok', ok === true);
  check('purchase consumed 10 cannonShell', sim.state.resources.cannonShell === 10, sim.state.resources.cannonShell);
  check('artilleryTurret owned + active', sim.state.buildings.artilleryTurret === 1 && sim.getActiveBuildingCount('artilleryTurret') === 1);
}

// ── 8. Cannon shell assembler actually crafts ───────────────────
{
  const sim = new FactorySimulation();
  sim.state.tech.military2 = true;
  sim.state.tech.automation2 = true;
  sim.state.buildings.assemblerCannonShell = 1;
  sim.state.activeBuildings.assemblerCannonShell = 1;
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.resources.steelPlate = 500;
  sim.state.resources.coal = 500;
  for (let i = 0; i < 2000; i++) sim.stepSingleTick();
  const shells = sim.state.resources.cannonShell || 0;
  check('assembler crafts cannon shells (~2 in 33s)', shells >= 1 && shells <= 4, shells);
  check('shell recipe consumed steel+coal', sim.state.resources.steelPlate < 500 && sim.state.resources.coal < 500);
}

// ── 9. getUnlockedBuildings gating for belt upgrades ────────────
{
  const sim = new FactorySimulation();
  const vis = (tab) => sim.getUnlockedBuildings(tab).map(b => b.key);
  check('busUpgrade2 hidden before logistics3', !vis('logistics').includes('busUpgrade2'));
  check('busUpgrade hidden before logistics2', !vis('logistics').includes('busUpgrade'));
  sim.state.tech.logistics2 = true;
  check('busUpgrade visible with logistics2', vis('logistics').includes('busUpgrade'));
  check('busUpgrade2 still hidden with only logistics2', !vis('logistics').includes('busUpgrade2'));
  sim.state.tech.logistics3 = true;
  check('busUpgrade2 visible with logistics3', vis('logistics').includes('busUpgrade2'));
  sim.state.tech.military2 = true;
  check('artilleryTurret visible with military2', vis('defense').includes('artilleryTurret'));
  check('assemblerCannonShell hidden without automation2', !vis('defense').includes('assemblerCannonShell'));
  sim.state.tech.automation2 = true;
  check('assemblerCannonShell visible with automation2+military2', vis('defense').includes('assemblerCannonShell'));
}

// ── 10. Long-run stability: 5 minutes of ticks with everything owned ──
{
  const sim = new FactorySimulation();
  for (const k of Object.keys(BUILDING_DEFS)) {
    sim.state.buildings[k] = 2;
    sim.state.activeBuildings[k] = 2;
  }
  sim.state.beltTier = 2;
  sim.state.busLanes = 4;
  sim.state.resources = {
    ironPlate: 5000, copperPlate: 5000, coal: 5000, stone: 5000, steelPlate: 5000,
    ironGear: 5000, greenCircuit: 5000, cannonShell: 100, firearmMag: 100, piercingMag: 100,
    uraniumFuelCell: 100, lithium: 100, asteroidChunk: 5000, redScience: 500, greenScience: 500,
    blueScience: 500, purpleScience: 500, yellowScience: 500
  };
  sim.state.activeResearch = 'military2';
  sim.state.evoH = 1.0;
  let crashed = null;
  try {
    for (let i = 0; i < 18000; i++) sim.stepSingleTick();
  } catch (e) { crashed = e; }
  check('18k ticks with all buildings owned: no crash', !crashed, crashed && (crashed.message + '\n' + crashed.stack));
  check('biters fought during long run (damage or repels logged)',
    sim.state.damageLevel > 0 || sim.state.logs.some(l => /repelled|damage/i.test(l.text)));
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
