'use strict';
// v2 feature tests for Factory Protocol sim.js:
//   A. Achievements & Stats
//   B. Prestige ("New Escape Pod")
//   C. Offline Progress (applyOfflineProgress)
const Sim = require('../public/sim.js');
const { FactorySimulation, ACHIEVEMENT_DEFS, BUILDING_DEFS } = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Shared combat setup: evolution pinned (no nest regrowth surprise), wave ready.
function combatSim(opts) {
  const sim = new FactorySimulation();
  const st = sim.state;
  st.evoH = 0.7;            // evolution ~0.503
  st.evolution = 0.5;       // pin so prevEvo marks match (no regrowth on first tick)
  st.nests = opts.nests !== undefined ? opts.nests : 0;
  st.waveProgress = 100;    // wave fires this tick
  st.buildings.spacePlatformHub = 1; // 5 MW clean power so powerSat = 1
  st.buildings.burnerIronDrill = 1;  // pollution source
  st.activeBuildings.burnerIronDrill = 1;
  st.resources.coal = 5000;
  return sim;
}

// ════════════════════════════════════════════════════════════════
console.log('── 1. ACHIEVEMENT_DEFS shape ──');
{
  check('ACHIEVEMENT_DEFS exported as array', Array.isArray(ACHIEVEMENT_DEFS));
  // v2 Batch 4: 16 defs (added 'protocol_complete' endgame goal)
  check('16 achievement defs', ACHIEVEMENT_DEFS.length === 16, ACHIEVEMENT_DEFS.length);
  const required = ['first_plate', 'first_assembler', 'first_power', 'evo_awakening', 'first_repel',
    'fortified', 'clean_air', 'nest_crusher', 'to_the_stars', 'orbital_industry', 'researcher',
    'scientist', 'millionaire', 'survivor', 'ascension', 'protocol_complete'];
  const ids = ACHIEVEMENT_DEFS.map(d => d.id);
  check('all required ids present', required.every(id => ids.includes(id)));
  check('ids unique', new Set(ids).size === ids.length);
  check('every def has string id/name/desc',
    ACHIEVEMENT_DEFS.every(d => typeof d.id === 'string' && typeof d.name === 'string' && typeof d.desc === 'string'));
}

// ════════════════════════════════════════════════════════════════
console.log('── 2. Initial state & defaults ──');
{
  const sim = new FactorySimulation();
  const st = sim.state;
  check('achievements defaults to {}', st.achievements && typeof st.achievements === 'object' && Object.keys(st.achievements).length === 0);
  const statKeys = ['platesProduced', 'wavesRepelled', 'wavesBreached', 'beltRepairs', 'wallRepairs', 'nestsDestroyed', 'techsCompleted'];
  check('stats has all 7 keys at 0', statKeys.every(k => st.stats[k] === 0), JSON.stringify(st.stats));
  check('prestigeCount/prestigePoints default 0', st.prestigeCount === 0 && st.prestigePoints === 0);
  check('getProductionMult() === 1 with no prestige', sim.getProductionMult() === 1);
  check('prestigePointsAvailable() === 0 on fresh sim', sim.prestigePointsAvailable() === 0);
  check('canPrestige() false on fresh sim', sim.canPrestige() === false);
  check('doPrestige() refuses on fresh sim', sim.doPrestige() === false);
  check('doPrestige() refusal does not mutate state', st.prestigeCount === 0 && st.buildings && Object.keys(st.buildings).length === 0);

  const list = sim.getAchievementList();
  check('getAchievementList length 16', list.length === 16);
  check('getAchievementList order matches ACHIEVEMENT_DEFS', list.every((e, i) => e.id === ACHIEVEMENT_DEFS[i].id));
  check('all unearned initially', list.every(e => e.earned === false && e.earnedAt === null));
  check('entries carry name/desc', list.every(e => typeof e.name === 'string' && typeof e.desc === 'string'));
}

// ════════════════════════════════════════════════════════════════
console.log('── 3. Stat increments via gameplay ──');
{
  // platesProduced + first_plate via a stone furnace smelting iron ore
  const sim = new FactorySimulation();
  sim.state.buildings.stoneFurnaceIron = 1;
  sim.state.activeBuildings.stoneFurnaceIron = 1;
  sim.state.resources.ironOre = 100;
  sim.state.resources.coal = 1000;
  for (let i = 0; i < 600; i++) sim.stepSingleTick(); // 10s -> ~3 plates
  check('smelter produced iron plates', (sim.state.resources.ironPlate || 0) >= 1, sim.state.resources.ironPlate);
  check('stats.platesProduced incremented (~3)', sim.state.stats.platesProduced >= 1 && sim.state.stats.platesProduced <= 5, sim.state.stats.platesProduced);
  check('first_plate unlocked via stepSingleTick wiring', !!sim.state.achievements.first_plate);
  check('first_plate unlock log exact', sim.state.logs.some(l => l.text === 'Achievement unlocked: First Plate!' && l.type === 'tech'));
  check('first_plate timestamp is a number', typeof sim.state.achievements.first_plate === 'number' && sim.state.achievements.first_plate > 0);

  // No double-unlock: timestamps stable over further ticks
  const ts = sim.state.achievements.first_plate;
  for (let i = 0; i < 120; i++) sim.stepSingleTick();
  check('achievement not re-logged / timestamp stable', sim.state.achievements.first_plate === ts);
}
{
  // Repelled wave: lasers stop it -> wavesRepelled, first_repel, evo_awakening
  const sim = combatSim({});
  sim.state.buildings.laserTurret = 5;
  sim.state.activeBuildings.laserTurret = 5;
  sim.stepSingleTick();
  check('repelled wave counted (wavesRepelled 1)', sim.state.stats.wavesRepelled === 1, sim.state.stats.wavesRepelled);
  check('repelled wave causes no belt damage', sim.state.damageLevel === 0);
  check('wavesBreached stays 0 on repel', sim.state.stats.wavesBreached === 0);
  check('first_repel unlocked', !!sim.state.achievements.first_repel);
  check('evo_awakening unlocked (evolution >= 0.015)', !!sim.state.achievements.evo_awakening);
}
{
  // Breached wave: no defense -> wavesBreached + belt damage
  const sim = combatSim({});
  sim.stepSingleTick();
  check('breached wave counted (wavesBreached 1)', sim.state.stats.wavesBreached === 1, sim.state.stats.wavesBreached);
  check('wavesRepelled stays 0 on breach', sim.state.stats.wavesRepelled === 0);
  check('breach deals belt damage', sim.state.damageLevel > 0, sim.state.damageLevel);
}
{
  // Wall-soaked wave (defenses too weak, walls standing) counts as repelled/survived
  const sim = combatSim({});
  sim.state.buildings.steelWall = 1;
  sim.state.activeBuildings.steelWall = 1;
  sim.state.wallHP = sim.getWallCapacity();
  sim.stepSingleTick();
  check('wall-soaked wave counts as repelled', sim.state.stats.wavesRepelled === 1, sim.state.stats.wavesRepelled);
  check('wall soak prevents belt damage', sim.state.damageLevel === 0);
  check('wall soak wears walls', sim.state.wallHP < 2000, sim.state.wallHP);
}
{
  // beltRepairs stat
  const sim = new FactorySimulation();
  sim.state.damageLevel = 30;
  sim.state.resources.ironPlate = 50;
  check('repairFactory succeeds', sim.repairFactory() === true);
  check('beltRepairs stat incremented', sim.state.stats.beltRepairs === 1);
  check('failed repair does not count', sim.repairFactory() === false && sim.state.stats.beltRepairs === 1);
}
{
  // wallRepairs stat
  const sim = new FactorySimulation();
  sim.state.buildings.stoneWall = 1;
  sim.state.activeBuildings.stoneWall = 1;
  sim.state.wallHP = 100;
  sim.state.resources.steelPlate = 100;
  check('repairWalls succeeds', sim.repairWalls() === true);
  check('wallHP restored to capacity', sim.state.wallHP === 400, sim.state.wallHP);
  check('wallRepairs stat incremented', sim.state.stats.wallRepairs === 1);
  check('repair at full HP does not count', sim.repairWalls() === false && sim.state.stats.wallRepairs === 1);
}
{
  // nestsDestroyed via artillery grind on a repelled wave.
  // v2 audit fix: only waves where shells were ACTUALLY consumed grind nests.
  // (2 nests -> waveStrength ~258; 2 shells x 150 = 300 defense power repels it)
  const sim = combatSim({ nests: 2 });
  sim.state.buildings.artilleryTurret = 2;
  sim.state.activeBuildings.artilleryTurret = 2;
  sim.state.resources.cannonShell = 5;
  sim.state.nestKillProgress = 1; // 2 shells fired this wave push it over 3
  sim.stepSingleTick();
  check('nest destroyed counted', sim.state.stats.nestsDestroyed === 1, sim.state.stats.nestsDestroyed);
  check('nest count reduced', sim.state.nests === 1, sim.state.nests);
  check('nest_crusher unlocked', !!sim.state.achievements.nest_crusher);
  check('grinding artillery fired 2 shells', sim.state.resources.cannonShell === 3, sim.state.resources.cannonShell);

  // Idle artillery must NOT grind: 6 lasers (270) already repel the wave,
  // so the turrets never fire -> nests/progress/shells untouched.
  const idle = combatSim({ nests: 2 });
  idle.state.buildings.laserTurret = 6;
  idle.state.activeBuildings.laserTurret = 6;
  idle.state.buildings.artilleryTurret = 1;
  idle.state.activeBuildings.artilleryTurret = 1;
  idle.state.resources.cannonShell = 5;
  idle.stepSingleTick();
  check('idle artillery (lasers repel) does not grind nests',
    idle.state.nests === 2 && idle.state.nestKillProgress === 0,
    `${idle.state.nests}/${idle.state.nestKillProgress}`);
  check('idle artillery keeps its shells', idle.state.resources.cannonShell === 5);
}
{
  // techsCompleted via real research completion (base tech only)
  const sim = new FactorySimulation();
  sim.state.buildings.spacePlatformHub = 1; // power for the lab
  sim.state.buildings.lab = 1;
  sim.state.activeBuildings.lab = 1;
  sim.state.activeResearch = 'automation'; // 10 redScience / 10s
  sim.state.resources.redScience = 100;
  for (let i = 0; i < 700; i++) sim.stepSingleTick();
  check('base tech completed', sim.state.tech.automation === true);
  check('techsCompleted incremented to 1', sim.state.stats.techsCompleted === 1, sim.state.stats.techsCompleted);
}

// ════════════════════════════════════════════════════════════════
console.log('── 4. Achievement unlock paths (state manipulation) ──');
{
  const sim = new FactorySimulation();
  const st = sim.state;

  st.buildings.assemblerGear = 1;
  sim._checkAchievements();
  check('first_assembler unlocks (owns assembler)', !!st.achievements.first_assembler);

  st.buildings.steamPowerUnit = 1;
  sim._checkAchievements();
  check('first_power unlocks (owns boiler)', !!st.achievements.first_power);

  st.buildings.stoneWall = 1;
  sim._checkAchievements();
  check('fortified unlocks (owns wall)', !!st.achievements.fortified);

  // clean_air: scrubbed >= 50% of RAW pollution (effective + scrubbed)
  sim.telemetry.pollutionPerMin = 60; sim.telemetry.scrubbedPerMin = 40; // 40% of 100 raw
  sim._checkAchievements();
  check('clean_air NOT at 40% scrubbed', !st.achievements.clean_air);
  sim.telemetry.pollutionPerMin = 50; sim.telemetry.scrubbedPerMin = 50; // exactly 50% of 100 raw
  sim._checkAchievements();
  check('clean_air unlocks at exactly 50% of raw', !!st.achievements.clean_air);

  st.rocketsLaunched = 1;
  sim._checkAchievements();
  check('to_the_stars unlocks (first rocket)', !!st.achievements.to_the_stars);

  st.buildings.spacePlatformHub = 1;
  sim._checkAchievements();
  check('orbital_industry unlocks (space platform hub)', !!st.achievements.orbital_industry);

  st.stats.techsCompleted = 10;
  sim._checkAchievements();
  check('researcher unlocks at 10 techs', !!st.achievements.researcher);
  check('scientist NOT yet at 10 techs', !st.achievements.scientist);
  st.stats.techsCompleted = 25;
  sim._checkAchievements();
  check('scientist unlocks at 25 techs', !!st.achievements.scientist);

  st.resources.ironPlate = 9999;
  sim._checkAchievements();
  check('millionaire NOT at 9,999', !st.achievements.millionaire);
  st.resources.ironPlate = 10000;
  sim._checkAchievements();
  check('millionaire unlocks at 10,000', !!st.achievements.millionaire);

  st.stats.wavesRepelled = 25;
  sim._checkAchievements();
  check('survivor unlocks at 25 repelled waves', !!st.achievements.survivor);

  // ascension arrives with the first prestige (checked in section 6)
  check('ascension not earned pre-prestige', !st.achievements.ascension);

  const list = sim.getAchievementList();
  const earnedIds = list.filter(e => e.earned).map(e => e.id);
  // first_repel rides along with the 25-wave survivor setup (>= 1 satisfies both)
  const expected = ['first_assembler', 'first_power', 'first_repel', 'fortified', 'clean_air',
    'to_the_stars', 'orbital_industry', 'researcher', 'scientist', 'millionaire', 'survivor'];
  check('earned list reflects unlocks (11 expected)',
    earnedIds.length === 11 && expected.every(id => earnedIds.includes(id)), earnedIds.join(','));
  check('earnedAt timestamps set for earned', list.filter(e => e.earned).every(e => typeof e.earnedAt === 'number'));
  check('unearned (ascension) earnedAt null', list.find(e => e.id === 'ascension').earnedAt === null);
}
{
  // _checkAchievements is wired into stepSingleTick (own a boiler, tick once)
  const sim = new FactorySimulation();
  sim.state.buildings.steamPowerUnit = 1;
  sim.stepSingleTick();
  check('stepSingleTick triggers achievement evaluation', !!sim.state.achievements.first_power);
  // defensive: missing achievements block is recreated, no crash
  const sim2 = new FactorySimulation();
  sim2.state.achievements = undefined;
  let crashed = null;
  try { sim2._checkAchievements(); } catch (e) { crashed = e; }
  check('_checkAchievements survives missing achievements block', !crashed && sim2.state.achievements && typeof sim2.state.achievements === 'object');
}

// ════════════════════════════════════════════════════════════════
console.log('── 5. Persistence round-trips & old-save defaults ──');
{
  const sim = new FactorySimulation();
  sim.state.achievements.first_plate = 111222;
  sim.state.achievements.ascension = 333444;
  sim.state.stats.platesProduced = 42;
  sim.state.stats.techsCompleted = 7;
  sim.state.prestigeCount = 2;
  sim.state.prestigePoints = 13;
  const exported = sim.exportState();
  const sim2 = new FactorySimulation(exported);
  check('achievements persist through export/import', sim2.state.achievements.first_plate === 111222 && sim2.state.achievements.ascension === 333444);
  check('stats persist through export/import', sim2.state.stats.platesProduced === 42 && sim2.state.stats.techsCompleted === 7);
  check('prestige persists through export/import', sim2.state.prestigeCount === 2 && sim2.state.prestigePoints === 13);
  check('getProductionMult after import', near(sim2.getProductionMult(), 1 + 0.10 * 13, 1e-9));
  const list = sim2.getAchievementList();
  check('getAchievementList earned/earnedAt after import',
    list.find(e => e.id === 'first_plate').earned === true &&
    list.find(e => e.id === 'first_plate').earnedAt === 111222 &&
    list.find(e => e.id === 'to_the_stars').earned === false &&
    list.find(e => e.id === 'to_the_stars').earnedAt === null);
}
{
  // Old save (pre-v2): no achievements/stats/prestige fields at all
  const sim = new FactorySimulation({ resources: { ironPlate: 5 }, buildings: { stoneFurnaceIron: 1 } });
  check('old save: achievements default {}', sim.state.achievements && Object.keys(sim.state.achievements).length === 0);
  check('old save: stats all zero', ['platesProduced', 'wavesRepelled', 'wavesBreached', 'beltRepairs', 'wallRepairs', 'nestsDestroyed', 'techsCompleted'].every(k => sim.state.stats[k] === 0));
  check('old save: prestige defaults 0', sim.state.prestigeCount === 0 && sim.state.prestigePoints === 0);
  check('old save: achievement list all unearned', sim.getAchievementList().every(e => !e.earned));
  // Old save WITH techs but no stats -> techsCompleted seeded from tech count
  const old = new FactorySimulation({ tech: { automation: true, logistics: true } });
  check('old save with techs: techsCompleted seeded (2)', old.state.stats.techsCompleted === 2, old.state.stats.techsCompleted);
  check('old save with techs: prestige points count techs', old.prestigePointsAvailable() === 2);
}
{
  // Corrupt / hand-edited v2 fields are sanitized
  const sim = new FactorySimulation({
    achievements: { first_plate: 'abc', bogus_id: 12345, to_the_stars: 98765 },
    stats: { platesProduced: 'xyz', wavesRepelled: -5, junk: 9 },
    prestigeCount: -3,
    prestigePoints: 'junk',
    tech: { automation: true }
  });
  check('corrupt achievements filtered (unknown id + bad ts)',
    sim.state.achievements.to_the_stars === 98765 && sim.state.achievements.first_plate === undefined && sim.state.achievements.bogus_id === undefined,
    JSON.stringify(sim.state.achievements));
  check('corrupt stats sanitized to 0', sim.state.stats.platesProduced === 0 && sim.state.stats.wavesRepelled === 0 && sim.state.stats.junk === undefined);
  check('corrupt techsCompleted seeded from tech count', sim.state.stats.techsCompleted === 1);
  check('corrupt prestige clamped to 0', sim.state.prestigeCount === 0 && sim.state.prestigePoints === 0);
}
{
  // Partial stats merge keeps provided values, seeds only missing counter
  const a = new FactorySimulation({ stats: { platesProduced: 7 } });
  check('partial stats: provided value kept', a.state.stats.platesProduced === 7);
  check('partial stats: techsCompleted seeded (no techs -> 0)', a.state.stats.techsCompleted === 0);
  const b = new FactorySimulation({ stats: { techsCompleted: 4 }, tech: { automation: true } });
  check('explicit techsCompleted not overwritten by seeding', b.state.stats.techsCompleted === 4);
}

// ════════════════════════════════════════════════════════════════
console.log('── 6. Prestige math & reset ──');
{
  const sim = new FactorySimulation();
  const st = sim.state;
  st.stats.techsCompleted = 3;
  st.rocketsLaunched = 1;
  st.achievements.first_plate = 111;
  st.buildings.stoneFurnaceIron = 1; // something to wipe
  st.resources.ironPlate = 20;
  st.lastSaveTime = 123456789;

  check('prestigePointsAvailable = techs + 5*rockets (3 + 5 = 8)', sim.prestigePointsAvailable() === 8, sim.prestigePointsAvailable());
  check('canPrestige true with rocket + points', sim.canPrestige() === true);

  check('doPrestige returns true', sim.doPrestige() === true);
  check('prestigeCount incremented', sim.state.prestigeCount === 1);
  check('prestigePoints banked', sim.state.prestigePoints === 8);
  check('production multiplier = 1.8', near(sim.getProductionMult(), 1.8, 1e-9), sim.getProductionMult());
  check('achievements persist through prestige', sim.state.achievements.first_plate === 111);
  check('ascension unlocked by prestige', typeof sim.state.achievements.ascension === 'number');
  check('factory reset: buildings gone', Object.keys(sim.state.buildings).length === 0);
  check('factory reset: resources gone', (sim.state.resources.ironPlate || 0) === 0);
  check('factory reset: techs gone', Object.keys(sim.state.tech).length === 0);
  check('factory reset: rockets reset', sim.state.rocketsLaunched === 0);
  check('factory reset: stats zeroed', sim.state.stats.platesProduced === 0 && sim.state.stats.techsCompleted === 0);
  check('lastSaveTime persists through prestige', sim.state.lastSaveTime === 123456789);
  check('prestige log message exact', sim.state.logs.some(l =>
    l.text === 'New Escape Pod launched! Factory reset. +8 permanent production points (now +80%).'),
    sim.state.logs.map(l => l.text).find(t => t.indexOf('Escape Pod') !== -1));
  check('canPrestige false right after reset (no rocket)', sim.canPrestige() === false);
  let crashed = null;
  try { for (let i = 0; i < 60; i++) sim.stepSingleTick(); } catch (e) { crashed = e; }
  check('sim keeps ticking after prestige', !crashed, crashed && crashed.message);
  check('multiplier survives post-prestige ticks', near(sim.getProductionMult(), 1.8, 1e-9));
}
{
  // Refusal without a rocket, even with plenty of points
  const noRocket = new FactorySimulation();
  noRocket.state.stats.techsCompleted = 10;
  noRocket.state.rocketsLaunched = 0;
  check('canPrestige refuses without rocket', noRocket.canPrestige() === false);
  check('doPrestige refuses without rocket', noRocket.doPrestige() === false && noRocket.state.prestigeCount === 0);
  // A rocket alone (0 techs) is enough: 5 points
  const rocketOnly = new FactorySimulation();
  rocketOnly.state.rocketsLaunched = 1;
  check('rocket-only qualifies (5 points)', rocketOnly.canPrestige() === true && rocketOnly.prestigePointsAvailable() === 5);
  check('rocket-only prestige works', rocketOnly.doPrestige() === true && rocketOnly.state.prestigePoints === 5);
}
{
  // Fallback: missing stats block -> count completed base techs directly
  const sim = new FactorySimulation({ tech: { automation: true, logistics: true, military: true } });
  sim.state.stats = null;
  check('prestigePointsAvailable falls back to st.tech count', sim.prestigePointsAvailable() === 3, sim.prestigePointsAvailable());
  sim.state.rocketsLaunched = 2;
  check('fallback + rockets (3 + 10 = 13)', sim.prestigePointsAvailable() === 13);
}

// ════════════════════════════════════════════════════════════════
console.log('── 7. Prestige multiplier boosts production ──');
function drillSim(prestigePoints) {
  const sim = new FactorySimulation();
  sim.state.prestigePoints = prestigePoints;
  sim.state.buildings.electricIronDrill = 1;
  sim.state.activeBuildings.electricIronDrill = 1;
  sim.state.buildings.spacePlatformHub = 1; // power
  return sim;
}
{
  const base = drillSim(0);
  const boosted = drillSim(10); // +100%
  check('mult(10 pts) = 2.0', near(boosted.getProductionMult(), 2, 1e-9));
  check('displayed drill rate doubles', near(base.getBuildingRates('electricIronDrill').outputs[0].perSec, 0.5, 1e-9)
    && near(boosted.getBuildingRates('electricIronDrill').outputs[0].perSec, 1.0, 1e-9),
    base.getBuildingRates('electricIronDrill').outputs[0].perSec + ' vs ' + boosted.getBuildingRates('electricIronDrill').outputs[0].perSec);
  for (let i = 0; i < 600; i++) { base.stepSingleTick(); boosted.stepSingleTick(); } // 10s
  const bOre = base.state.resources.ironOre || 0;
  const pOre = boosted.state.resources.ironOre || 0;
  check('drill ore output ~2x with prestige (base ~5)', near(bOre, 5, 0.2), bOre);
  check('drill ore output ~2x with prestige (boosted ~10)', near(pOre, 10, 0.4), pOre);
  check('boosted/base ratio ~2', near(pOre / bOre, 2, 0.05), pOre / bOre);
}
{
  // Smelter plate output comparison (contract: "compare plate output with/without prestigePoints")
  function furnaceSim(prestigePoints) {
    const sim = new FactorySimulation();
    sim.state.prestigePoints = prestigePoints;
    sim.state.buildings.stoneFurnaceIron = 1;
    sim.state.activeBuildings.stoneFurnaceIron = 1;
    sim.state.resources.ironOre = 100;
    sim.state.resources.coal = 1000;
    return sim;
  }
  const base = furnaceSim(0);
  const boosted = furnaceSim(10);
  for (let i = 0; i < 600; i++) { base.stepSingleTick(); boosted.stepSingleTick(); }
  const bPlates = base.state.resources.ironPlate || 0;
  const pPlates = boosted.state.resources.ironPlate || 0;
  check('furnace plates: base ~3', near(bPlates, 3, 0.001), bPlates);
  check('furnace plates: boosted ~6 (per-unit out x mult)', near(pPlates, 6, 0.001), pPlates);
  check('platesProduced stat tracks boosted output', base.state.stats.platesProduced === bPlates && boosted.state.stats.platesProduced === pPlates,
    base.state.stats.platesProduced + '/' + boosted.state.stats.platesProduced);
}
{
  // Research work speeds up with the multiplier
  function researchSim(prestigePoints) {
    const sim = new FactorySimulation();
    sim.state.prestigePoints = prestigePoints;
    sim.state.buildings.spacePlatformHub = 1;
    sim.state.buildings.lab = 1;
    sim.state.activeBuildings.lab = 1;
    sim.state.activeResearch = 'automation'; // 10s
    sim.state.resources.redScience = 100;
    return sim;
  }
  const base = researchSim(0);
  const boosted = researchSim(10);
  for (let i = 0; i < 150; i++) { base.stepSingleTick(); boosted.stepSingleTick(); } // 2.5s
  const bProg = base.state.researchProgressSec;
  const pProg = boosted.state.researchProgressSec;
  check('research progress base ~2.5s', near(bProg, 2.5, 0.1), bProg);
  check('research progress ~2x with prestige', near(pProg, 5, 0.2), pProg);
  check('research spm telemetry boosted', boosted.telemetry.spm > base.telemetry.spm * 1.5,
    base.telemetry.spm + ' vs ' + boosted.telemetry.spm);
}

// ════════════════════════════════════════════════════════════════
console.log('── 8. applyOfflineProgress ──');
{
  // Fresh sim: lastSaveTime = now -> elapsed < 60s -> null
  check('fresh boot (<60s) returns null', new FactorySimulation().applyOfflineProgress() === null);

  // Old timestamp but no telemetry yet -> null
  const noTelem = new FactorySimulation();
  noTelem.state.lastSaveTime = Date.now() - 2 * 3600 * 1000;
  check('no telemetry (empty rates) returns null', noTelem.applyOfflineProgress() === null);

  // Valid rates but only 30s elapsed -> null
  const young = new FactorySimulation();
  young.state.lastSaveTime = Date.now() - 30 * 1000;
  young.telemetry.rates = { ironOre: 1 };
  check('elapsed < 60s returns null', young.applyOfflineProgress() === null);

  // Invalid timestamps -> null
  const invalid = new FactorySimulation();
  invalid.telemetry.rates = { ironOre: 1 };
  invalid.state.lastSaveTime = 'garbage';
  check('non-numeric lastSaveTime returns null', invalid.applyOfflineProgress() === null);
  invalid.state.lastSaveTime = 0;
  check('zero lastSaveTime returns null', invalid.applyOfflineProgress() === null);
  invalid.state.lastSaveTime = Date.now() + 3600 * 1000; // future / clock skew
  check('future lastSaveTime returns null', invalid.applyOfflineProgress() === null);
}
{
  // 2h elapsed: 50% of rates, cap-clamped, negatives skipped, fractional applied
  const sim = new FactorySimulation();
  sim.state.lastSaveTime = Date.now() - 2 * 3600 * 1000;
  sim.telemetry.rates = { ironOre: 0.1, ironPlate: 1, coal: -2 };
  const res = sim.applyOfflineProgress();
  check('returns object with elapsedSec/cappedSec/gains', res && typeof res === 'object' && typeof res.elapsedSec === 'number' && typeof res.cappedSec === 'number' && res.gains && typeof res.gains === 'object');
  check('elapsedSec ~7200', res && res.elapsedSec >= 7198 && res.elapsedSec <= 7201, res && res.elapsedSec);
  check('cappedSec ~7200 (under 8h cap)', res && res.cappedSec >= 7198 && res.cappedSec <= 7201, res && res.cappedSec);
  check('ironOre gain = 0.1 * 0.5 * 7200 = 360', res && res.gains.ironOre === 360, res && res.gains.ironOre);
  check('ironOre applied ~360', near(sim.state.resources.ironOre || 0, 360, 0.01), sim.state.resources.ironOre);
  check('ironPlate gain clamped at storage cap (1200)', res && res.gains.ironPlate === 1200, res && res.gains.ironPlate);
  check('ironPlate resource never exceeds cap', sim.state.resources.ironPlate <= sim.getStorageCap('ironPlate'), sim.state.resources.ironPlate);
  check('negative rate skipped (no coal gains)', res && res.gains.coal === undefined && (sim.state.resources.coal || 0) === 0);
  check('gain keys only for applied resources', res && Object.keys(res.gains).sort().join(',') === 'ironOre,ironPlate');
  check('offline log emitted', sim.state.logs.some(l => l.text === 'Offline production applied while you were away.'));
  // Double-credit guard: lastSaveTime refreshed -> second call is null
  check('second call within 60s returns null', sim.applyOfflineProgress() === null);
}
{
  // Fractional amounts applied internally but rounded for display
  const sim = new FactorySimulation();
  sim.state.lastSaveTime = Date.now() - 2 * 3600 * 1000;
  sim.telemetry.rates = { copperOre: 0.0333 };
  const res = sim.applyOfflineProgress();
  check('fractional gain rounded for display (119.88 -> 120)', res && res.gains.copperOre === 120, res && res.gains.copperOre);
  check('fractional amount applied internally', near(sim.state.resources.copperOre || 0, 119.88, 0.01), sim.state.resources.copperOre);
}
{
  // 10h elapsed is capped at 8h
  const sim = new FactorySimulation();
  sim.state.lastSaveTime = Date.now() - 10 * 3600 * 1000;
  sim.telemetry.rates = { stone: 0.01 };
  const res = sim.applyOfflineProgress();
  check('cappedSec clamped to 28800 (8h)', res && res.cappedSec === 28800, res && res.cappedSec);
  check('elapsedSec still reports real elapsed (~36000)', res && res.elapsedSec >= 35998 && res.elapsedSec <= 36001, res && res.elapsedSec);
  check('stone gain = 0.01 * 0.5 * 28800 = 144', res && res.gains.stone === 144, res && res.gains.stone);
}
{
  // Legacy simulateOffline still works (main.js references it)
  const sim = new FactorySimulation();
  sim.state.buildings.burnerIronDrill = 1;
  sim.state.activeBuildings.burnerIronDrill = 1;
  sim.state.resources.coal = 5000;
  const secs = sim.simulateOffline(120);
  check('simulateOffline returns clamped seconds', secs === 120, secs);
  check('simulateOffline produced ore', (sim.state.resources.ironOre || 0) > 0, sim.state.resources.ironOre);
  check('simulateOffline log present', sim.state.logs.some(l => l.text.indexOf('Offline shift simulated') === 0));
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
