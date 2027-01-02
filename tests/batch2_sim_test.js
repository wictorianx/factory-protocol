'use strict';
// v2 Batch 2 sim tests for Factory Protocol (sim.js only):
//   A. Requester Stations (def, config validation, production, statuses, stalls)
//   B. Storage Tanks (crudeOil capBonus) + oil overflow telemetry
//   C. Balance pass: wall repair scaling, 90% scrub cap, artillery powerSat
//      gating + no idle nest grinding, belt damage on drills, miningProdMult
//      excluded from infinite sources.
const Sim = require('../public/sim.js');
const { FactorySimulation, BUILDING_DEFS, TECH_DEFS, RESOURCE_DEFS, SIM_CONFIG } = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ════════════════════════════════════════════════════════════════
console.log('── 1. Requester Station def & gating ──');
{
  const def = BUILDING_DEFS.requesterStation;
  check('requesterStation def (logistics tab, requester role)',
    !!def && def.tab === 'logistics' && def.role === 'requester');
  check('requesterStation cost 20/20/20 (steel/green/red circuit)',
    def.cost.steelPlate === 20 && def.cost.greenCircuit === 20 && def.cost.redCircuit === 20);
  check('requesterStation reqTech logistics (tech exists)',
    def.reqTech === 'logistics' && !!TECH_DEFS.logistics);
  check('requesterStation kwDraw 45, ratePerSec 0.5',
    def.kwDraw === 45 && def.ratePerSec === 0.5);
  check('requesterStation desc mentions target + click to configure',
    typeof def.desc === 'string' && def.desc.indexOf('target') !== -1 && def.desc.indexOf('Click to configure') !== -1);
  check('requesterStation is clean (no pollutionPerMin)', !def.pollutionPerMin);
  const sim = new FactorySimulation();
  const vis = () => sim.getUnlockedBuildings('logistics').map(b => b.key);
  check('requester hidden before logistics tech', !vis().includes('requesterStation'));
  sim.state.tech.logistics = true;
  check('requester visible with logistics tech', vis().includes('requesterStation'));
}

// ════════════════════════════════════════════════════════════════
console.log('── 2. Requester config state & validation ──');
{
  const fresh = new FactorySimulation();
  check('fresh state: requesterConfig {}',
    fresh.state.requesterConfig && typeof fresh.state.requesterConfig === 'object' &&
    Object.keys(fresh.state.requesterConfig).length === 0);

  const sim = new FactorySimulation();
  sim.state.buildings.requesterStation = 1;
  sim.state.activeBuildings.requesterStation = 1;

  check('setRequesterConfig valid (ironPlate, 500) -> true',
    sim.setRequesterConfig('requesterStation', 'ironPlate', 500) === true);
  check('getRequesterConfig returns stored config',
    sim.getRequesterConfig('requesterStation') !== null &&
    sim.getRequesterConfig('requesterStation').resource === 'ironPlate' &&
    sim.getRequesterConfig('requesterStation').target === 500);
  check('getRequesterRecipe -> ironPlate', sim.getRequesterRecipe('requesterStation') === 'ironPlate');

  // Resource validation
  check('reject unknown resource', sim.setRequesterConfig('requesterStation', 'nonexistent', 100) === false);
  check('reject non-producible resource (ironOre — no recipe outputs it)',
    sim.setRequesterConfig('requesterStation', 'ironOre', 100) === false);
  check('reject non-producible resource (crudeOil)',
    sim.setRequesterConfig('requesterStation', 'crudeOil', 100) === false);
  check('reject non-producible resource (asteroidChunk)',
    sim.setRequesterConfig('requesterStation', 'asteroidChunk', 100) === false);
  // Target validation
  check('reject target 0', sim.setRequesterConfig('requesterStation', 'ironPlate', 0) === false);
  check('reject negative target', sim.setRequesterConfig('requesterStation', 'ironPlate', -5) === false);
  check('reject target above 1e6', sim.setRequesterConfig('requesterStation', 'ironPlate', 1000001) === false);
  check('reject target 1e6+epsilon', sim.setRequesterConfig('requesterStation', 'ironPlate', 1e6 + 1) === false);
  check('accept target exactly 1e6', sim.setRequesterConfig('requesterStation', 'ironPlate', 1e6) === true);
  check('reject NaN target', sim.setRequesterConfig('requesterStation', 'ironPlate', NaN) === false);
  check('reject non-numeric target', sim.setRequesterConfig('requesterStation', 'ironPlate', 'abc') === false);
  // Building validation
  check('reject non-requester building (lab)', sim.setRequesterConfig('lab', 'ironPlate', 100) === false);
  check('reject unknown building', sim.setRequesterConfig('nope', 'ironPlate', 100) === false);
  check('failed set leaves previous config intact',
    sim.getRequesterConfig('requesterStation').target === 1e6);
  // Recipe preference: key-match beats first-output match
  sim.setRequesterConfig('requesterStation', 'holmiumPlate', 100);
  check('recipe preference: holmiumPlate -> key-match recipe (not asteroidCrush)',
    sim.getRequesterRecipe('requesterStation') === 'holmiumPlate');
  check('recipe preference: spaceScience -> key-match recipe (not platformSpaceScience)',
    sim.setRequesterConfig('requesterStation', 'spaceScience', 10) === true &&
    sim.getRequesterRecipe('requesterStation') === 'spaceScience');
  // Unknown / empty bKey reads
  check('getRequesterConfig unknown bKey -> null', sim.getRequesterConfig('nope') === null);
  check('getRequesterRecipe unknown bKey -> null', sim.getRequesterRecipe('nope') === null);
  check('getRequesterConfig unconfigured requester -> null', (() => {
    const s2 = new FactorySimulation();
    s2.state.buildings.requesterStation = 1;
    return s2.getRequesterConfig('requesterStation') === null && s2.getRequesterRecipe('requesterStation') === null;
  })());
}
{
  // importState filtering: only known RESOURCE_DEFS keys + finite 1..1e6 targets
  const imported = new FactorySimulation({
    requesterConfig: {
      good: { resource: 'ironPlate', target: 500 },
      fractionalTarget: { resource: 'ironPlate', target: 250.5 },
      unknownRes: { resource: 'nonexistent', target: 10 },
      zeroTarget: { resource: 'ironPlate', target: 0 },
      negTarget: { resource: 'ironPlate', target: -5 },
      hugeTarget: { resource: 'ironPlate', target: 2e6 },
      tinyTarget: { resource: 'ironPlate', target: 0.5 },
      nanTarget: { resource: 'ironPlate', target: 'abc' },
      strCfg: 'nope',
      nullCfg: null,
      arrCfg: [1, 2]
    }
  });
  const cfg = imported.state.requesterConfig;
  check('import keeps well-formed entries only',
    cfg.good !== undefined && cfg.fractionalTarget !== undefined,
    JSON.stringify(Object.keys(cfg)));
  check('import drops unknown-resource / bad-target / non-object entries',
    cfg.unknownRes === undefined && cfg.zeroTarget === undefined && cfg.negTarget === undefined &&
    cfg.hugeTarget === undefined && cfg.tinyTarget === undefined && cfg.nanTarget === undefined &&
    cfg.strCfg === undefined && cfg.nullCfg === undefined && cfg.arrCfg === undefined,
    JSON.stringify(Object.keys(cfg)));
  check('imported target value preserved (500 / 250.5)',
    cfg.good.target === 500 && cfg.fractionalTarget.target === 250.5);
  // Contract: import checks RESOURCE_DEFS membership (not producibility) —
  // a known-but-unproducible resource is kept but must idle gracefully.
  const odd = new FactorySimulation({
    requesterConfig: { requesterStation: { resource: 'ironOre', target: 100 } }
  });
  check('import keeps known-but-unproducible resource (contract: RESOURCE_DEFS check)',
    odd.getRequesterConfig('requesterStation') !== null &&
    odd.getRequesterConfig('requesterStation').resource === 'ironOre');
  check('unproducible resource -> getRequesterRecipe null', odd.getRequesterRecipe('requesterStation') === null);
  odd.state.buildings.requesterStation = 1;
  odd.state.activeBuildings.requesterStation = 1;
  odd.state.buildings.spacePlatformHub = 1;
  odd.stepSingleTick();
  check('unproducible-resource station idles (no power draw, no output)',
    odd.telemetry.kwDemand === 0 && (odd.state.resources.ironOre || 0) === 0);
  // Old saves without the field keep {}
  const old = new FactorySimulation({ resources: { ironPlate: 5 } });
  check('old save: requesterConfig defaults {}',
    old.state.requesterConfig && Object.keys(old.state.requesterConfig).length === 0);
  // Round-trip
  const rt = new FactorySimulation();
  rt.state.buildings.requesterStation = 1;
  rt.setRequesterConfig('requesterStation', 'greenCircuit', 250);
  const re = new FactorySimulation(rt.exportState());
  check('valid config round-trips through export/import',
    re.getRequesterConfig('requesterStation') !== null &&
    re.getRequesterConfig('requesterStation').resource === 'greenCircuit' &&
    re.getRequesterConfig('requesterStation').target === 250);
}

// ════════════════════════════════════════════════════════════════
console.log('── 3. Requester production ──');
{
  // Fill toward target + input consumption + flow telemetry
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1; // 5 MW so powerSat = 1
  sim.state.buildings.requesterStation = 2;
  sim.state.activeBuildings.requesterStation = 2;
  sim.state.resources.ironOre = 1000;
  sim.state.patches.ironOre = 1e6;
  check('config accepted', sim.setRequesterConfig('requesterStation', 'ironPlate', 100) === true);
  for (let i = 0; i < 600; i++) sim.stepSingleTick(); // 10s
  // 2 stations x 0.5/s x 10s = 10 plates; ironPlate recipe: 1 ironOre -> 1 plate
  check('fills toward target (~10 plates in 10s)', near(sim.state.resources.ironPlate || 0, 10, 0.01), sim.state.resources.ironPlate);
  check('consumes recipe inputs (10 ironOre spent)', near(sim.state.resources.ironOre || 0, 990, 0.01), sim.state.resources.ironOre);
  check('station output recorded in telemetry flows', (() => {
    const bd = sim.getResourceBreakdown('ironPlate');
    return bd.producers.some(p => p.name === 'Requester Station' && p.rate > 0.4);
  })());
  check('station input consumption recorded in flows', (() => {
    const bd = sim.getResourceBreakdown('ironOre');
    return bd.consumers.some(p => p.name === 'Requester Station' && p.rate > 0.4);
  })());
}
{
  // Stops at target (never past it, fractional top-off)
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.buildings.requesterStation = 1;
  sim.state.activeBuildings.requesterStation = 1;
  sim.state.resources.ironOre = 500;
  sim.state.patches.ironOre = 1e9;
  sim.setRequesterConfig('requesterStation', 'ironPlate', 10);
  for (let i = 0; i < 3600; i++) sim.stepSingleTick(); // 60s — 30 plates if unchecked
  check('stops at target: never exceeds it', sim.state.resources.ironPlate <= 10 + 1e-9, sim.state.resources.ironPlate);
  check('stops at target: reaches it', sim.state.resources.ironPlate >= 10 - 1e-9, sim.state.resources.ironPlate);
  const oreAfter = sim.state.resources.ironOre;
  for (let i = 0; i < 600; i++) sim.stepSingleTick();
  check('no input consumption after target met', near(sim.state.resources.ironOre, oreAfter, 1e-9), sim.state.resources.ironOre);
  check('no output after target met', near(sim.state.resources.ironPlate, 10, 1e-9), sim.state.resources.ironPlate);
}
{
  // Stops at storage cap (target above cap)
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.buildings.requesterStation = 1;
  sim.state.activeBuildings.requesterStation = 1;
  sim.state.resources.ironOre = 100000;
  sim.state.patches.ironOre = 1e9;
  sim.setRequesterConfig('requesterStation', 'ironPlate', 100000); // above the 1200 cap
  sim.state.resources.ironPlate = sim.getStorageCap('ironPlate') - 0.5;
  for (let i = 0; i < 300; i++) sim.stepSingleTick();
  check('never exceeds storage cap', sim.state.resources.ironPlate <= sim.getStorageCap('ironPlate') + 1e-9, sim.state.resources.ironPlate);
  check('clamps exactly at storage cap', Math.abs(sim.state.resources.ironPlate - sim.getStorageCap('ironPlate')) < 1e-6, sim.state.resources.ironPlate);
}
{
  // Prestige multiplier: output boosted, inputs NOT (crafter semantics)
  function reqSim(pts) {
    const sim = new FactorySimulation();
    sim.state.prestigePoints = pts;
    sim.state.buildings.spacePlatformHub = 1;
    sim.state.buildings.requesterStation = 1;
    sim.state.activeBuildings.requesterStation = 1;
    sim.state.resources.ironOre = 100000;
    sim.state.patches.ironOre = 1e9;
    sim.setRequesterConfig('requesterStation', 'ironPlate', 100000);
    return sim;
  }
  const base = reqSim(0);
  const boosted = reqSim(10); // +100%
  for (let i = 0; i < 600; i++) { base.stepSingleTick(); boosted.stepSingleTick(); }
  const bPlate = base.state.resources.ironPlate || 0;
  const pPlate = boosted.state.resources.ironPlate || 0;
  check('prestige doubles station output (base ~5 plates)', near(bPlate, 5, 0.01), bPlate);
  check('prestige doubles station output (boosted ~10 plates)', near(pPlate, 10, 0.02), pPlate);
  check('prestige does NOT boost input consumption (5 ore each)',
    near(100000 - (base.state.resources.ironOre || 0), 5, 0.01) &&
    near(100000 - (boosted.state.resources.ironOre || 0), 5, 0.01),
    `${100000 - base.state.resources.ironOre}/${100000 - boosted.state.resources.ironOre}`);
}
{
  // powerSat scaling (like crafters): 1 solar (60 kW) vs 2 stations (90 kW) -> sat 2/3
  const sim = new FactorySimulation();
  sim.state.buildings.solarPanel = 1;
  sim.state.buildings.requesterStation = 2;
  sim.state.activeBuildings.requesterStation = 2;
  sim.state.resources.ironOre = 100000;
  sim.state.patches.ironOre = 1e9;
  sim.setRequesterConfig('requesterStation', 'ironPlate', 100000);
  for (let i = 0; i < 600; i++) sim.stepSingleTick();
  check('requester respects powerSat (2/3 rate -> ~6.67 plates)',
    near(sim.state.resources.ironPlate || 0, 10 * 2 / 3, 0.05), sim.state.resources.ironPlate);
}
{
  // Stations are clean: zero pollution while producing
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.buildings.requesterStation = 1;
  sim.state.activeBuildings.requesterStation = 1;
  sim.state.resources.ironOre = 100000;
  sim.state.patches.ironOre = 1e9;
  sim.setRequesterConfig('requesterStation', 'ironPlate', 100000);
  for (let i = 0; i < 600; i++) sim.stepSingleTick();
  check('sanity: station produced', (sim.state.resources.ironPlate || 0) > 0);
  check('stations are clean: zero pollution', sim.telemetry.pollutionPerMin === 0 && sim.telemetry.scrubbedPerMin === 0);
}

// ════════════════════════════════════════════════════════════════
console.log('── 4. Requester statuses, rates & stalls ──');
{
  const sim = new FactorySimulation();
  sim.state.buildings.requesterStation = 1;
  sim.state.activeBuildings.requesterStation = 1;
  const def = BUILDING_DEFS.requesterStation;

  let s = sim.getBuildingStatus('requesterStation', def);
  check("status 'no config' amber", s && s.text === 'no config' && s.tone === 'amber', s && s.text);

  sim.state.resources.ironOre = 100;
  sim.setRequesterConfig('requesterStation', 'ironPlate', 50);
  sim.stepSingleTick(); // refresh telemetry (powerSat -> 0: no power source)
  s = sim.getBuildingStatus('requesterStation', def);
  check('status low pwr red when grid short (no source)', s && s.text === 'low pwr' && s.tone === 'red', s && s.text);

  sim.state.buildings.spacePlatformHub = 1; // power now OK
  sim.state.resources.ironOre = 0;
  sim.stepSingleTick(); // refresh telemetry (stalled on inputs -> powerSat 1)
  s = sim.getBuildingStatus('requesterStation', def);
  check("status 'no input' amber", s && s.text === 'no input' && s.tone === 'amber', s && s.text);

  sim.state.resources.ironOre = 100;
  sim.state.resources.ironPlate = 60; // >= target 50
  sim.stepSingleTick(); // target met -> stalled, powerSat stays 1
  s = sim.getBuildingStatus('requesterStation', def);
  check("status 'met' muted", s && s.text === 'met' && s.tone === 'muted', s && s.text);

  sim.state.resources.ironPlate = sim.getStorageCap('ironPlate');
  sim.setRequesterConfig('requesterStation', 'ironPlate', 100000); // target above cap
  s = sim.getBuildingStatus('requesterStation', def);
  check("status 'full' muted at cap below target", s && s.text === 'full' && s.tone === 'muted', s && s.text);
}
{
  // Rates: crafter-shaped
  const sim = new FactorySimulation();
  sim.state.buildings.requesterStation = 2;
  sim.state.activeBuildings.requesterStation = 2;
  sim.setRequesterConfig('requesterStation', 'copperCable', 500);
  const r = sim.getBuildingRates('requesterStation');
  // copperCable: 1 copperPlate -> 2 cables; one batch = 2 / 0.5 = 4s
  check('requester rates: cycleSec 4s for copperCable', r && near(r.cycleSec, 4, 1e-9), r && r.cycleSec);
  check('requester rates: output 0.5/s copperCable',
    r.outputs.length === 1 && r.outputs[0].key === 'copperCable' && near(r.outputs[0].perSec, 0.5, 1e-9));
  check('requester rates: input 0.25/s copperPlate',
    r.inputs.length === 1 && r.inputs[0].key === 'copperPlate' && near(r.inputs[0].perSec, 0.25, 1e-9));
  check('requester rates: kwDraw 45', r.kwDraw === 45);
  const sim2 = new FactorySimulation();
  const rNo = sim2.getBuildingRates('requesterStation');
  check('requester rates without config: null cycleSec, empty io, kwDraw kept',
    rNo && rNo.cycleSec === null && rNo.outputs.length === 0 && rNo.inputs.length === 0 && rNo.kwDraw === 45);
}
{
  // Stall logic: target met / unconfigured / missing inputs -> no power draw
  const met = new FactorySimulation();
  met.state.buildings.spacePlatformHub = 1;
  met.state.buildings.requesterStation = 1;
  met.state.activeBuildings.requesterStation = 1;
  met.state.resources.ironOre = 1000;
  met.state.patches.ironOre = 1e9;
  met.setRequesterConfig('requesterStation', 'ironPlate', 10);
  met.state.resources.ironPlate = 10; // target already met
  met.stepSingleTick();
  check('target-met station draws no power (kwDemand 0)', met.telemetry.kwDemand === 0, met.telemetry.kwDemand);
  check('target-met station is stalled',
    met._isBuildingStalled('requesterStation', BUILDING_DEFS.requesterStation) === true);

  const uncfg = new FactorySimulation();
  uncfg.state.buildings.spacePlatformHub = 1;
  uncfg.state.buildings.requesterStation = 1;
  uncfg.state.activeBuildings.requesterStation = 1;
  uncfg.stepSingleTick();
  check('unconfigured station draws no power', uncfg.telemetry.kwDemand === 0, uncfg.telemetry.kwDemand);
  check('unconfigured station is stalled',
    uncfg._isBuildingStalled('requesterStation', BUILDING_DEFS.requesterStation) === true);

  const starved = new FactorySimulation();
  starved.state.buildings.spacePlatformHub = 1;
  starved.state.buildings.requesterStation = 1;
  starved.state.activeBuildings.requesterStation = 1;
  starved.setRequesterConfig('requesterStation', 'ironPlate', 500);
  starved.stepSingleTick(); // ironOre 0 -> stalled
  check('missing-input station is stalled',
    starved._isBuildingStalled('requesterStation', BUILDING_DEFS.requesterStation) === true);
  check('missing-input station draws no power', starved.telemetry.kwDemand === 0, starved.telemetry.kwDemand);

  const active = new FactorySimulation();
  active.state.buildings.spacePlatformHub = 1;
  active.state.buildings.requesterStation = 1;
  active.state.activeBuildings.requesterStation = 1;
  active.state.resources.ironOre = 1000;
  active.state.patches.ironOre = 1e9;
  active.setRequesterConfig('requesterStation', 'ironPlate', 500);
  active.stepSingleTick();
  check('actively-filling station draws its 45 kW', active.telemetry.kwDemand === 45, active.telemetry.kwDemand);
  check('active station not stalled',
    active._isBuildingStalled('requesterStation', BUILDING_DEFS.requesterStation) === false);
}
{
  // Purchase path spends the exact cost
  const sim = new FactorySimulation();
  sim.state.resources.steelPlate = 20;
  sim.state.resources.greenCircuit = 20;
  sim.state.resources.redCircuit = 20;
  check('buy requesterStation', sim.buyBuilding('requesterStation', 1) === true);
  check('requester owned + active', sim.state.buildings.requesterStation === 1 && sim.getActiveBuildingCount('requesterStation') === 1);
  check('requester cost deducted', sim.state.resources.steelPlate === 0 && sim.state.resources.greenCircuit === 0 && sim.state.resources.redCircuit === 0);
}

// ════════════════════════════════════════════════════════════════
console.log('── Resource reserve defaults & overrides ──');
{
  const fresh = new FactorySimulation();
  check('fresh global reserve defaults to 5', fresh.state.globalMinReserve === 5);
  check('fresh resource reserve inherits global default', fresh.getMinReserve('ironOre') === 5);
  check('unknown resources have no reserve', fresh.getMinReserve('unknown') === 0);
  fresh.setMinReserve('ironOre', 0);
  const roundTrip = new FactorySimulation(fresh.exportState());
  check('save round-trip preserves global default and explicit zero override',
    roundTrip.state.globalMinReserve === 5 && roundTrip.getMinReserve('ironOre') === 0);
  fresh.clearMinReserveOverride('ironOre');

  const legacy = new FactorySimulation({ resources: { ironOre: 14 } });
  check('legacy save without global reserve keeps old zero default',
    legacy.state.globalMinReserve === 0 && legacy.getMinReserve('ironOre') === 0);
  check('legacy save still respects saved per-resource reserve', (() => {
    const oldSave = new FactorySimulation({ minReserve: { ironOre: 3 } });
    return oldSave.getMinReserve('ironOre') === 3;
  })());

  fresh.state.resources.ironOre = 14;
  check('production retains global reserve (14 cannot spend 10 + 5)',
    fresh.canAffordProduction({ ironOre: 10 }) === false);
  check('resource override replaces global reserve',
    fresh.setMinReserve('ironOre', 4) && fresh.getMinReserve('ironOre') === 4 &&
    fresh.canAffordProduction({ ironOre: 10 }) === true);
  check('explicit zero override disables reserve for resource',
    fresh.setMinReserve('ironOre', 0) && fresh.getMinReserve('ironOre') === 0 &&
    fresh.canAffordProduction({ ironOre: 14 }) === true);
  check('clearing override restores inherited global reserve',
    fresh.clearMinReserveOverride('ironOre') && fresh.getMinReserve('ironOre') === 5 &&
    fresh.canAffordProduction({ ironOre: 10 }) === false);
  check('global reserve setter clamps negative values to zero',
    fresh.setGlobalMinReserve(-5) && fresh.state.globalMinReserve === 0);
  check('global reserve setter rejects non-finite values',
    fresh.setGlobalMinReserve('nope') === false);
}

// ════════════════════════════════════════════════════════════════
console.log('── 5. Storage Tank capBonus & oil overflow ──');
{
  const sim = new FactorySimulation();
  check('crudeOil base cap 3000', sim.getStorageCap('crudeOil') === 3000);
  const def = BUILDING_DEFS.storageTank;
  check('storageTank def (factory/power tab like iron chests, oilProcessing tier)',
    !!def && def.tab === 'factory' && def.cat === 'power' && def.role === 'storage' &&
    def.capBonus === 5000 && def.reqTech === 'oilProcessing');
  check('storageTank cost 100 iron / 50 steel / 20 pipe',
    def.cost.ironPlate === 100 && def.cost.steelPlate === 50 && def.cost.pipe === 20);
  const vis = () => sim.getUnlockedBuildings('factory').map(b => b.key);
  check('tank hidden before oilProcessing', !vis().includes('storageTank'));
  sim.state.tech.oilProcessing = true;
  check('tank visible with oilProcessing', vis().includes('storageTank'));
  sim.state.buildings.storageTank = 2;
  check('2 tanks -> crudeOil cap 3000 + 2x5000 = 13000', sim.getStorageCap('crudeOil') === 13000, sim.getStorageCap('crudeOil'));
  check('tank bonus is crudeOil-only (ironPlate cap untouched at 1200)', sim.getStorageCap('ironPlate') === 1200);
  check('tank rates expose capBonus 5000', sim.getBuildingRates('storageTank').capBonus === 5000);
  sim.addResource('crudeOil', 20000);
  check('addResource clamps oil at tank-boosted cap', sim.state.resources.crudeOil === 13000, sim.state.resources.crudeOil);
  // Purchase path
  const buyer = new FactorySimulation();
  buyer.state.tech.oilProcessing = true;
  buyer.state.resources.ironPlate = 100;
  buyer.state.resources.steelPlate = 50;
  buyer.state.resources.pipe = 20;
  check('buy storageTank', buyer.buyBuilding('storageTank', 1) === true);
  check('bought tank raises crudeOil cap to 8000', buyer.getStorageCap('crudeOil') === 8000, buyer.getStorageCap('crudeOil'));
}
{
  // oilOverflow flag + once-per-60-sim-seconds warning log
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;
  sim.stepSingleTick();
  check('oilOverflow false when oil stock empty', sim.telemetry.oilOverflow === false);
  check('oilOverflow initialized in telemetry', 'oilOverflow' in sim.telemetry);
  const cap = sim.getStorageCap('crudeOil'); // 3000
  const warnText = 'Crude Oil storage nearly full — refine faster or build Storage Tanks.';
  const warnLogs = () => sim.state.logs.filter(l => l.text === warnText);

  sim.state.resources.crudeOil = cap * 0.95 - 1; // just below threshold
  sim.stepSingleTick();
  check('oilOverflow false below 95% of cap', sim.telemetry.oilOverflow === false);

  sim.state.resources.crudeOil = cap * 0.95; // exactly at threshold
  sim.stepSingleTick();
  check('oilOverflow true at 95% of cap', sim.telemetry.oilOverflow === true);
  check('overflow warning logged once on transition', warnLogs().length === 1, warnLogs().length);
  check('overflow warning uses an existing log type (combat)', warnLogs()[0] && warnLogs()[0].type === 'combat');

  // Flapping within the 60s cooldown must not re-log
  sim.state.resources.crudeOil = cap * 0.5;
  sim.stepSingleTick();
  check('flag clears below 95%', sim.telemetry.oilOverflow === false);
  sim.state.resources.crudeOil = cap * 0.96;
  sim.stepSingleTick();
  check('re-transition within 60 sim-seconds does NOT re-log', warnLogs().length === 1, warnLogs().length);

  // After the cooldown expires (3600 ticks = 60 sim-seconds), log again
  for (let i = 0; i < 3600; i++) sim.stepSingleTick();
  sim.state.resources.crudeOil = cap * 0.5;
  sim.stepSingleTick();
  sim.state.resources.crudeOil = cap * 0.96;
  sim.stepSingleTick();
  check('warning logs again after the 60 sim-second cooldown', warnLogs().length === 2, warnLogs().length);
  check('flag still true while above 95%', sim.telemetry.oilOverflow === true);
}

// ════════════════════════════════════════════════════════════════
console.log('── 6. Balance: wall repair scales with capacity ──');
{
  function wallSim(stone, steel) {
    const sim = new FactorySimulation();
    sim.state.buildings.stoneWall = stone; sim.state.activeBuildings.stoneWall = stone;
    sim.state.buildings.steelWall = steel; sim.state.activeBuildings.steelWall = steel;
    return sim;
  }
  const cases = [
    [1, 0, 400, 10],     // stone-only floors at 10
    [0, 1, 2000, 50],    // one steel wall = parity with the old flat 50
    [2, 1, 2800, 70],    // mixed
    [5, 0, 2000, 50],    // 5 stone = 2000 HP -> 50
    [0, 10, 20000, 500]  // big bases scale linearly
  ];
  for (const [stone, steel, cap, cost] of cases) {
    const sim = wallSim(stone, steel);
    check(`wall repair cost @ ${cap} HP = ${cost} steel`,
      sim.getWallCapacity() === cap && sim.getWallRepairCost() === cost, sim.getWallRepairCost());
    sim.state.wallHP = 1;
    sim.state.resources.steelPlate = cost - 1;
    check(`repair refused 1 steel short @ ${cap} HP`,
      sim.repairWalls() === false && sim.state.wallHP === 1 && sim.state.resources.steelPlate === cost - 1);
    sim.state.resources.steelPlate = cost;
    check(`repair charges exactly ${cost} @ ${cap} HP`,
      sim.repairWalls() === true && sim.state.wallHP === cap && sim.state.resources.steelPlate === 0);
  }
  check('formula matches max(10, ceil(50 x capacity / 2000))', (() => {
    const sim = wallSim(3, 2); // 3*400 + 2*2000 = 5200
    const expected = Math.max(10, Math.ceil(SIM_CONFIG.wallRepairCostSteel * 5200 / 2000)); // 130
    return sim.getWallRepairCost() === expected;
  })());
}

// ════════════════════════════════════════════════════════════════
console.log('── 7. Balance: scrubbing capped at 90% ──');
{
  // Heavy pollution + massive scrubber capacity: 10% leak still drives waves.
  const sim = new FactorySimulation();
  sim.state.buildings.burnerIronDrill = 100;
  sim.state.activeBuildings.burnerIronDrill = 100;
  sim.state.buildings.scrubber = 10;
  sim.state.activeBuildings.scrubber = 10;
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.activeBuildings.spacePlatformHub = 1;
  sim.state.resources.coal = 1e6;
  sim.state.patches.ironOre = 1e9;
  sim.state.evoH = -Math.log(1 - 0.5);
  sim.state.evolution = 0.5;
  sim.state.nests = 2;
  sim.stepSingleTick();
  // raw = 100 x 12 = 1200/min; scrubbed = min(1080, 10x120) = 1080; effective 120/min
  check('90% cap: 10 scrubbers vs 1200/min raw -> exactly 90% scrubbed, 10% leaks',
    Math.abs(sim.telemetry.scrubbedPerMin - 1080) < 1e-6 && Math.abs(sim.telemetry.pollutionPerMin - 120) < 1e-6,
    `${sim.telemetry.scrubbedPerMin}/${sim.telemetry.pollutionPerMin}`);
  // Keep ore flowing (drills would otherwise stall on the 1200 ore cap) and let
  // the 120/min leak drive waves: evo 0.5 -> ~0.0105 progress/tick -> first
  // breach within ~9,500 ticks.
  let breached = false;
  for (let i = 0; i < 12000; i++) {
    if (i % 1500 === 0) sim.state.resources.ironOre = 0; // keep drills unstalled
    sim.stepSingleTick();
    if (sim.state.damageLevel > 0) { breached = true; break; }
  }
  check('scrub-to-zero leaves 10% -> waves still fire (breach landed)', breached, sim.state.damageLevel);
  check('leak kept effective pollution above zero all run', sim.telemetry.pollutionPerMin > 0);
}
{
  // Scrubber capacity below the 90% line still binds at 120/min per unit
  const sim = new FactorySimulation();
  sim.state.buildings.burnerIronDrill = 2; // raw 24/min
  sim.state.activeBuildings.burnerIronDrill = 2;
  sim.state.buildings.scrubber = 1;
  sim.state.activeBuildings.scrubber = 1;
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.resources.coal = 1000;
  sim.state.patches.ironOre = 1e6;
  sim.stepSingleTick();
  check('1 scrubber vs 24/min raw: capacity-bound (21.6 scrubbed, 2.4 leak)',
    Math.abs(sim.telemetry.scrubbedPerMin - 21.6) < 1e-9 && Math.abs(sim.telemetry.pollutionPerMin - 2.4) < 1e-9,
    `${sim.telemetry.scrubbedPerMin}/${sim.telemetry.pollutionPerMin}`);
}

// ════════════════════════════════════════════════════════════════
console.log('── 8. Balance: artillery powerSat gating + no idle grinding ──');
{
  // Brownout: 4 artillery (1200 kW) on 2 solar (120 kW) -> powerSat 0.1 ->
  // per-shell value 15. Wave (evo 0.08, 2 nests) ws ~33: the old flat-150
  // need-gate fired 1 shell (15 power) -> breach. The fixed gate fires
  // ceil(33/15) = 3 shells (45 >= 33) -> repelled.
  const sim = new FactorySimulation();
  sim.state.buildings.solarPanel = 2;
  sim.state.activeBuildings.solarPanel = 2;
  sim.state.buildings.artilleryTurret = 4;
  sim.state.activeBuildings.artilleryTurret = 4;
  sim.state.resources.cannonShell = 10;
  sim.state.buildings.burnerIronDrill = 1;
  sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  sim.state.evoH = -Math.log(1 - 0.08);
  sim.state.evolution = 0.08;
  sim.state.nests = 2;
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('brownout artillery: powerSat ~0.1', Math.abs(sim.telemetry.powerSat - 0.1) < 0.001, sim.telemetry.powerSat);
  check('artillery need-gate divides by powerSat (3 shells of 15 -> repelled)',
    sim.state.damageLevel === 0 && sim.state.resources.cannonShell === 7,
    `dmg=${sim.state.damageLevel} shells=${sim.state.resources.cannonShell}`);
  check('repelled-by-artillery log present',
    sim.state.logs.some(l => l.text.indexOf('Biter attack repelled') === 0));
}
{
  // powerSat === 0 -> artillery skipped entirely
  const sim = new FactorySimulation();
  sim.state.buildings.artilleryTurret = 2;
  sim.state.activeBuildings.artilleryTurret = 2;
  sim.state.resources.cannonShell = 10;
  sim.state.buildings.burnerIronDrill = 1;
  sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  sim.state.evoH = -Math.log(1 - 0.08);
  sim.state.evolution = 0.08;
  sim.state.nests = 2;
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('no power -> powerSat 0', sim.telemetry.powerSat === 0, sim.telemetry.powerSat);
  check('artillery skipped entirely at powerSat 0 (shells untouched)', sim.state.resources.cannonShell === 10);
  check('wave breaches without powered artillery', sim.state.damageLevel > 0, sim.state.damageLevel);
  check('no nest grind without fired shells', sim.state.nestKillProgress === 0 && sim.state.nests === 2);
}
{
  // Idle artillery (lasers already repel) must not grind nestKillProgress
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.buildings.laserTurret = 6; // 270 >= ws ~258 (evo 0.5, 2 nests)
  sim.state.activeBuildings.laserTurret = 6;
  sim.state.buildings.artilleryTurret = 2;
  sim.state.activeBuildings.artilleryTurret = 2;
  sim.state.resources.cannonShell = 10;
  sim.state.buildings.burnerIronDrill = 1;
  sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  sim.state.evoH = 0.7;
  sim.state.evolution = 0.5;
  sim.state.nests = 2;
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('lasers repel the wave', sim.state.damageLevel === 0);
  check('no idle nest grind when artillery never fires',
    sim.state.nestKillProgress === 0 && sim.state.nests === 2,
    `${sim.state.nests}/${sim.state.nestKillProgress}`);
  check('idle artillery keeps its shells', sim.state.resources.cannonShell === 10);
}

// ════════════════════════════════════════════════════════════════
console.log('── 9. Balance: belt damage hits drills & oil ──');
{
  function drillSim(damage) {
    const sim = new FactorySimulation();
    sim.state.buildings.spacePlatformHub = 1;
    sim.state.buildings.electricIronDrill = 1;
    sim.state.activeBuildings.electricIronDrill = 1;
    sim.state.damageLevel = damage;
    sim.state.damaged = damage > 0;
    return sim;
  }
  const clean = drillSim(0);
  const hurt = drillSim(50); // 50-99% tier -> 0.5x
  for (let i = 0; i < 600; i++) { clean.stepSingleTick(); hurt.stepSingleTick(); }
  const cOre = clean.state.resources.ironOre || 0;
  const hOre = hurt.state.resources.ironOre || 0;
  check('undamaged drill ~5 ore in 10s', near(cOre, 5, 0.01), cOre);
  check('belt damage halves drill output (50% damage -> 0.5x)', near(hOre, 2.5, 0.01), hOre);

  function oilSim(damage) {
    const sim = new FactorySimulation();
    sim.state.buildings.spacePlatformHub = 1;
    sim.state.buildings.pumpjack = 1;
    sim.state.activeBuildings.pumpjack = 1;
    sim.state.damageLevel = damage;
    sim.state.damaged = damage > 0;
    return sim;
  }
  const oClean = oilSim(0);
  const oHurt = oilSim(60); // 0.5x tier
  for (let i = 0; i < 600; i++) { oClean.stepSingleTick(); oHurt.stepSingleTick(); }
  check('undamaged pumpjack ~100 oil in 10s', near(oClean.state.resources.crudeOil || 0, 100, 0.5), oClean.state.resources.crudeOil);
  check('belt damage halves oil extraction', near(oHurt.state.resources.crudeOil || 0, 50, 0.5), oHurt.state.resources.crudeOil);

  const dead = drillSim(100); // shutdown tier
  for (let i = 0; i < 600; i++) dead.stepSingleTick();
  check('100% damage: drill output zero', (dead.state.resources.ironOre || 0) === 0, dead.state.resources.ironOre);
}

// ════════════════════════════════════════════════════════════════
console.log('── 10. Balance: miningProdMult excludes infinite sources ──');
{
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1;
  sim.state.buildings.pumpjack = 1;
  sim.state.activeBuildings.pumpjack = 1;
  sim.state.buildings.asteroidCollector = 1;
  sim.state.activeBuildings.asteroidCollector = 1;
  sim.state.buildings.electricIronDrill = 1;
  sim.state.activeBuildings.electricIronDrill = 1;
  sim.state.infiniteTech.miningProd = 5; // +50% mining productivity
  sim.state.patches.ironOre = 1e9;
  for (let i = 0; i < 600; i++) sim.stepSingleTick(); // 10s
  check('oil NOT boosted by miningProd (100, not 150)',
    near(sim.state.resources.crudeOil || 0, 100, 0.5), sim.state.resources.crudeOil);
  check('asteroids NOT boosted by miningProd (2.5, not 3.75)',
    near(sim.state.resources.asteroidChunk || 0, 2.5, 0.05), sim.state.resources.asteroidChunk);
  check('real drills ARE boosted (7.5 = 0.5/s x 1.5)',
    near(sim.state.resources.ironOre || 0, 7.5, 0.05), sim.state.resources.ironOre);
  // Displayed rates match the new behavior too
  const oilRates = sim.getBuildingRates('pumpjack').outputs[0].perSec;
  check('displayed oil rate excludes miningProd (10/s)', near(oilRates, 10, 1e-9), oilRates);
  const drillRates = sim.getBuildingRates('electricIronDrill').outputs[0].perSec;
  check('displayed drill rate includes miningProd (0.75/s)', near(drillRates, 0.75, 1e-9), drillRates);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);