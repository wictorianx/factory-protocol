'use strict';
// Smoke test for Factory Protocol sim.js — Walls / Scrubbers / Biter Nests.
const Sim = require('../public/sim.js');
const { FactorySimulation, BUILDING_DEFS, TECH_DEFS } = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}

// ── 1. Data tables & gating ──────────────────────────────────────
check('stoneWall def (defense tab, military, 400 HP, 10 stoneBrick)',
  !!BUILDING_DEFS.stoneWall && BUILDING_DEFS.stoneWall.tab === 'defense' &&
  BUILDING_DEFS.stoneWall.role === 'wall' && BUILDING_DEFS.stoneWall.wallHP === 400 &&
  BUILDING_DEFS.stoneWall.reqTech === 'military' && BUILDING_DEFS.stoneWall.cost.stoneBrick === 10);
check('steelWall def (automation2+military2, 2000 HP, 10 steelPlate)',
  !!BUILDING_DEFS.steelWall && BUILDING_DEFS.steelWall.role === 'wall' &&
  BUILDING_DEFS.steelWall.wallHP === 2000 && BUILDING_DEFS.steelWall.cost.steelPlate === 10 &&
  Array.isArray(BUILDING_DEFS.steelWall.reqTechs) &&
  BUILDING_DEFS.steelWall.reqTechs.includes('automation2') &&
  BUILDING_DEFS.steelWall.reqTechs.includes('military2'));
check('military2 tech exists (steelWall gating valid)', !!TECH_DEFS.military2);
check('scrubber def (logistics, electronics, 90 kW)',
  !!BUILDING_DEFS.scrubber && BUILDING_DEFS.scrubber.tab === 'logistics' &&
  BUILDING_DEFS.scrubber.role === 'scrubber' && BUILDING_DEFS.scrubber.kwDraw === 90 &&
  BUILDING_DEFS.scrubber.reqTech === 'electronics' &&
  BUILDING_DEFS.scrubber.cost.steelPlate === 15 && BUILDING_DEFS.scrubber.cost.pipe === 10 &&
  BUILDING_DEFS.scrubber.cost.greenCircuit === 10);
{
  const sim = new FactorySimulation();
  const vis = (tab) => sim.getUnlockedBuildings(tab).map(b => b.key);
  check('walls hidden before military', !vis('defense').includes('stoneWall') && !vis('defense').includes('steelWall'));
  check('scrubber hidden before electronics', !vis('logistics').includes('scrubber'));
  sim.state.tech.military = true;
  check('stoneWall visible with military', vis('defense').includes('stoneWall'));
  check('steelWall still hidden with only military', !vis('defense').includes('steelWall'));
  sim.state.tech.automation2 = true;
  sim.state.tech.military2 = true;
  check('steelWall visible with automation2+military2', vis('defense').includes('steelWall'));
  sim.state.tech.electronics = true;
  check('scrubber visible with electronics', vis('logistics').includes('scrubber'));
}

// ── 2. State defaults & old-save import ──────────────────────────
{
  const fresh = new FactorySimulation();
  check('fresh state: wallHP 0, nests 2, nestKillProgress 0',
    fresh.state.wallHP === 0 && fresh.state.nests === 2 && fresh.state.nestKillProgress === 0);
  const old = new FactorySimulation({ resources: { ironPlate: 10 }, buildings: { gunTurret: 1 } });
  check('old save: wallHP defaults 0, nests 2, nestKillProgress 0',
    old.state.wallHP === 0 && old.state.nests === 2 && old.state.nestKillProgress === 0);
  check('old save survives step', (() => { try { old.stepSingleTick(); return true; } catch (e) { return false; } })());
  const weird = new FactorySimulation({ wallHP: -50, nests: 99, nestKillProgress: -3 });
  check('corrupt wallHP clamped >= 0', weird.state.wallHP === 0, weird.state.wallHP);
  check('corrupt nests clamped to 12', weird.state.nests === 12, weird.state.nests);
  check('corrupt nestKillProgress clamped >= 0', weird.state.nestKillProgress === 0);
  // round-trip export/import keeps nests
  const rt = new FactorySimulation();
  rt.state.nests = 7;
  rt.state.wallHP = 123;
  const reimported = new FactorySimulation(rt.exportState());
  check('export/import round-trip keeps nests + wallHP',
    reimported.state.nests === 7 && reimported.state.wallHP === 123);
}

// ── 3. getWallCapacity + repairWalls ─────────────────────────────
{
  const sim = new FactorySimulation();
  sim.state.buildings.stoneWall = 2; sim.state.activeBuildings.stoneWall = 2;
  sim.state.buildings.steelWall = 1; sim.state.activeBuildings.steelWall = 1;
  check('capacity = 2*400 + 1*2000 = 2800', sim.getWallCapacity() === 2800, sim.getWallCapacity());
  // v2 balance: repair cost scales with capacity — 2800 HP -> max(10, ceil(50*2800/2000)) = 70 steel
  check('getWallRepairCost scales with capacity (2800 HP -> 70)', sim.getWallRepairCost() === 70, sim.getWallRepairCost());
  sim.state.wallHP = 100;
  sim.state.resources.steelPlate = 69;
  check('repairWalls refuses without 70 steel', sim.repairWalls() === false);
  sim.state.resources.steelPlate = 70;
  check('repairWalls restores to full', sim.repairWalls() === true && sim.state.wallHP === 2800);
  check('repairWalls spent 70 steelPlate', sim.state.resources.steelPlate === 0);
  check('repairWalls refuses at full HP', sim.repairWalls() === false);
  const empty = new FactorySimulation();
  check('repairWalls refuses with no walls', empty.repairWalls() === false);
  check('getWallRepairCost floors at 10 for small capacity (400 HP stone wall)', (() => {
    const s2 = new FactorySimulation();
    s2.state.buildings.stoneWall = 1; s2.state.activeBuildings.stoneWall = 1;
    return s2.getWallRepairCost() === 10;
  })());
}

// ── 4. Wall status ───────────────────────────────────────────────
{
  const sim = new FactorySimulation();
  sim.state.buildings.stoneWall = 1; sim.state.activeBuildings.stoneWall = 1;
  const def = BUILDING_DEFS.stoneWall;
  sim.state.wallHP = 0;
  let s = sim.getBuildingStatus('stoneWall', def);
  check('wall status breached/red at 0 HP', s && s.text === 'breached' && s.tone === 'red', s && s.text);
  sim.state.wallHP = 150; // < 50% of 400
  s = sim.getBuildingStatus('stoneWall', def);
  check('wall status amber HP below 50%', s && s.text === '150 HP' && s.tone === 'amber', s && s.text);
  sim.state.wallHP = 400;
  s = sim.getBuildingStatus('stoneWall', def);
  check('wall status null at full HP', s === null, JSON.stringify(s));
}

// ── 5. getBuildingRates passive shapes ───────────────────────────
{
  const sim = new FactorySimulation();
  sim.state.buildings.stoneWall = 1; sim.state.activeBuildings.stoneWall = 1;
  sim.state.buildings.scrubber = 2; sim.state.activeBuildings.scrubber = 2;
  const rw = sim.getBuildingRates('stoneWall');
  check('wall rates passive (no io, kwDraw 0)',
    rw && rw.outputs.length === 0 && rw.inputs.length === 0 && rw.kwDraw === 0 && rw.active === 1);
  const rs = sim.getBuildingRates('scrubber');
  check('scrubber rates passive with kwDraw 90',
    rs && rs.outputs.length === 0 && rs.inputs.length === 0 && rs.kwDraw === 90 && rs.active === 2);
}

// ── helper: build a wave-forcing sim ─────────────────────────────
function waveSim({ evolution = 0.08, nests = 2, lasers = 0, artillery = 0, shells = 0, walls = null, scrubbers = 0, power = true } = {}) {
  const sim = new FactorySimulation();
  if (power) { sim.state.buildings.spacePlatformHub = 1; sim.state.activeBuildings.spacePlatformHub = 1; }
  sim.state.buildings.laserTurret = lasers; sim.state.activeBuildings.laserTurret = lasers;
  sim.state.buildings.artilleryTurret = artillery; sim.state.activeBuildings.artilleryTurret = artillery;
  sim.state.resources.cannonShell = shells;
  if (walls) {
    sim.state.buildings.stoneWall = walls; sim.state.activeBuildings.stoneWall = walls;
  }
  sim.state.buildings.scrubber = scrubbers; sim.state.activeBuildings.scrubber = scrubbers;
  sim.state.nests = nests;
  sim.state.evoH = -Math.log(1 - evolution);
  sim.state.evolution = evolution;
  sim.state.waveProgress = 100; // wave fires next tick
  // pollution source so waves keep progressing
  sim.state.buildings.burnerIronDrill = 1; sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  return sim;
}

// ── 6. Breach absorbed by full-HP walls ──────────────────────────
{
  // evolution 0.08, nests 2, no guns -> defensePower 0 < waveStrength -> breach.
  // ws = (10 + 8^1.35) * 1.24 ~= 33.0  -> wear = ceil(ws*5) >= 165
  const sim = waveSim({ walls: 1 });
  sim.state.wallHP = 400;
  sim.stepSingleTick();
  check('breach absorbed: no belt damage', sim.state.damageLevel === 0, sim.state.damageLevel);
  check('wall wear applied (~ceil(33*5) = 165+)', sim.state.wallHP < 400 && sim.state.wallHP > 200, sim.state.wallHP);
  check('held-the-line log present',
    sim.state.logs.some(l => l.text.indexOf('Walls held the line') === 0));
  check('no breached log while walls stand', !sim.state.logs.some(l => l.text.indexOf('Walls breached') === 0));
}

// ── 7. Walls deplete, then belt damage applies ───────────────────
{
  const sim = waveSim({ walls: 1 });
  sim.state.wallHP = 10; // nearly broken
  sim.stepSingleTick();
  check('depleted walls hit 0 (clamped)', sim.state.wallHP === 0, sim.state.wallHP);
  check('breach log when walls fall to 0', sim.state.logs.some(l => l.text === 'Walls breached! Biters are getting through.'));
  check('no belt damage on the absorbing wave', sim.state.damageLevel === 0);
  check('no held-the-line log when walls fell', !sim.state.logs.some(l => l.text.indexOf('Walls held the line') === 0));
  // next wave: walls gone -> belt damage as before
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('belt damage applies once walls are gone', sim.state.damageLevel > 0, sim.state.damageLevel);
  check('belt damage graduated from wave strength', sim.state.damageLevel === Math.min(40, 12 + Math.floor((10 + Math.pow(8, 1.35)) * 1.24 * 0.15)), sim.state.damageLevel);
}

// ── 8. Repelled waves wear walls (milestone logs only) ───────────
{
  const sim = waveSim({ lasers: 1, walls: 1 });
  sim.state.wallHP = 400;
  let repelled = 0;
  for (let i = 0; i < 6; i++) {
    sim.state.waveProgress = 100;
    sim.stepSingleTick();
    if (sim.state.logs.some(l => l.text.indexOf('Biter attack repelled') === 0 && repelled === 0)) repelled++;
  }
  check('laser repels waves', sim.state.logs.some(l => l.text.indexOf('Biter attack repelled') === 0));
  check('walls wore down from repels', sim.state.wallHP < 400, sim.state.wallHP);
  // ~66 wear per wave -> after 3 waves < 200 (below 50%) => exactly one 50% milestone log
  const halfLogs = sim.state.logs.filter(l => l.text.indexOf('Walls below 50% integrity') === 0);
  check('50% wall milestone logged (once)', halfLogs.length === 1, halfLogs.length);
  check('no breach log while walls hold', !sim.state.logs.some(l => l.text.indexOf('Walls breached') === 0));
}

// ── 9. Scrubbers reduce effective pollution ──────────────────────
{
  const dirty = waveSim({ scrubbers: 0 });
  dirty.stepSingleTick();
  const rawPollution = dirty.telemetry.pollutionPerMin;
  check('raw pollution > 0 with burner drill', rawPollution > 0, rawPollution);
  check('no scrubbing without scrubbers', dirty.telemetry.scrubbedPerMin === 0);

  const clean = waveSim({ scrubbers: 1 });
  clean.stepSingleTick();
  check('scrubber removes pollution (net < raw)', clean.telemetry.pollutionPerMin < rawPollution,
    `${clean.telemetry.pollutionPerMin} vs ${rawPollution}`);
  check('scrubbedPerMin recorded in telemetry', clean.telemetry.scrubbedPerMin === rawPollution - clean.telemetry.pollutionPerMin,
    clean.telemetry.scrubbedPerMin);
  check('scrubbed capped by 120/min per unit', clean.telemetry.scrubbedPerMin <= 120);

  // v2 balance: scrubbing is capped at 90% of raw pollution — even 5 scrubbers
  // can no longer reach zero (a 10% leak always drives waves).
  const many = waveSim({ scrubbers: 5 });
  many.stepSingleTick();
  check('5 scrubbers still leave a 10% leak (90% scrub cap)',
    many.telemetry.pollutionPerMin > 0 &&
    Math.abs(many.telemetry.scrubbedPerMin - rawPollution * 0.9) < 1e-9 &&
    Math.abs(many.telemetry.pollutionPerMin - rawPollution * 0.1) < 1e-9,
    `${many.telemetry.pollutionPerMin}/${many.telemetry.scrubbedPerMin}`);
}

// ── 10. Scrubbers are power-limited ──────────────────────────────
{
  const sim = waveSim({ scrubbers: 2, power: false });
  sim.stepSingleTick();
  check('no power -> powerSat 0', sim.telemetry.powerSat === 0, sim.telemetry.powerSat);
  check('no power -> scrubbers scrub nothing', sim.telemetry.scrubbedPerMin === 0 && sim.telemetry.pollutionPerMin > 0,
    sim.telemetry.scrubbedPerMin);
  const s = sim.getBuildingStatus('scrubber', BUILDING_DEFS.scrubber);
  check("scrubber status 'no power' amber", s && s.text === 'no power' && s.tone === 'amber', s && s.text);
}

// ── 11. Nest regrowth at 0.1 evolution thresholds ────────────────
{
  const sim = waveSim({ evolution: 0.05, nests: 2 });
  sim.state.evoH = -Math.log(1 - 0.15); // evolution crosses 0.1 next tick
  sim.state.evolution = 0.05;
  sim.state.waveProgress = 0;            // no wave this tick
  sim.stepSingleTick();
  check('nest +1 crossing 0.1 threshold', sim.state.nests === 3, sim.state.nests);
  check('sprout log present', sim.state.logs.some(l => l.text === 'A new biter nest has sprouted!'));
  // a big threshold jump adds at most 1 nest per tick (gradual sprouting)
  sim.state.evoH = -Math.log(1 - 0.41);
  sim.stepSingleTick(); // evolution continues rising from ~0.139 past 0.2
  check('next threshold crossing adds 1 more nest', sim.state.nests === 4, sim.state.nests);
  // cap at 12: a real threshold crossing from 11 nests lands on 12…
  sim.state.nests = 11;
  sim.state.evolution = 0.89;            // marks 8
  sim.state.evoH = 3.0;                  // evolution -> ~0.95, marks 9 (crossing)
  sim.stepSingleTick();
  check('regrow from 11 nests lands on 12', sim.state.nests === 12, sim.state.nests);
  // …and further crossings at the cap add nothing
  sim.state.evolution = 0.0;
  sim.state.evoH = 3.0;
  sim.stepSingleTick();
  check('no regrow past cap of 12', sim.state.nests === 12, sim.state.nests);
}

// ── 12. Wave strength scales with nests ──────────────────────────
{
  // evolution 0.08: base ws ~26.6. 1 laser = 45 power.
  // nests 2  -> ws ~33.0  < 45 -> repelled
  // nests 12 -> ws ~64.9  > 45 -> breach (no walls -> belt damage)
  const weak = waveSim({ evolution: 0.08, nests: 2, lasers: 1 });
  weak.stepSingleTick();
  check('low-nest wave repelled by 1 laser', weak.state.damageLevel === 0 &&
    weak.state.logs.some(l => l.text.indexOf('Biter attack repelled') === 0));
  const strong = waveSim({ evolution: 0.08, nests: 12, lasers: 1 });
  strong.stepSingleTick();
  check('high-nest wave breaches same defense', strong.state.damageLevel > 0, strong.state.damageLevel);
}

// ── 13. Artillery destroys nests ─────────────────────────────────
{
  const sim = waveSim({ artillery: 1, shells: 10, nests: 2 });
  for (let i = 0; i < 2; i++) { sim.state.waveProgress = 100; sim.stepSingleTick(); }
  check('2 repels: progress 2, nest untouched', sim.state.nestKillProgress === 2 && sim.state.nests === 2,
    `${sim.state.nestKillProgress}/${sim.state.nests}`);
  sim.state.waveProgress = 100;
  sim.stepSingleTick();
  check('3rd repel destroys a nest', sim.state.nests === 1 && sim.state.nestKillProgress === 0,
    `${sim.state.nests}/${sim.state.nestKillProgress}`);
  check('nest destruction log with count',
    sim.state.logs.some(l => l.text === 'Artillery destroyed a biter nest! (1 remaining)' && l.type === 'combat'));
  // artillery 0 -> no progress
  const noArty = waveSim({ artillery: 0, nests: 2, lasers: 1 });
  noArty.stepSingleTick();
  check('no artillery -> no nest kill progress', noArty.state.nestKillProgress === 0 && noArty.state.nests === 2);
}

// ── 14. Long-run stability: 5,000 ticks, all new buildings owned ─
{
  const sim = new FactorySimulation();
  for (const k of Object.keys(BUILDING_DEFS)) {
    sim.state.buildings[k] = 2;
    sim.state.activeBuildings[k] = 2;
  }
  sim.state.beltTier = 2;
  sim.state.busLanes = 4;
  sim.state.resources = {
    ironPlate: 5000, copperPlate: 5000, coal: 5000, stone: 5000, stoneBrick: 5000, steelPlate: 5000,
    ironGear: 5000, greenCircuit: 5000, pipe: 2000, cannonShell: 500, firearmMag: 500, piercingMag: 500,
    battery: 500, uraniumFuelCell: 100, lithium: 100, asteroidChunk: 5000,
    redScience: 500, greenScience: 500, blueScience: 500, purpleScience: 500, yellowScience: 500
  };
  sim.state.activeResearch = 'military2';
  sim.state.evoH = 1.0;
  let crashed = null;
  try {
    for (let i = 0; i < 5000; i++) sim.stepSingleTick();
  } catch (e) { crashed = e; }
  check('5,000 ticks with all new buildings owned: no crash', !crashed, crashed && (crashed.message + '\n' + crashed.stack));
  check('walls interacted during long run (HP changed or breached)',
    sim.state.wallHP !== sim.getWallCapacity() || sim.state.logs.some(l => /Wall|wall/i.test(l.text)),
    `wallHP=${sim.state.wallHP} cap=${sim.getWallCapacity()}`);
  check('nests in sane range [0,12] after run', sim.state.nests >= 0 && sim.state.nests <= 12, sim.state.nests);
  check('telemetry scrubbedPerMin is finite', Number.isFinite(sim.telemetry.scrubbedPerMin));
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
