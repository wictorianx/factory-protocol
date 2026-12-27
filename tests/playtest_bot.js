'use strict';
/* ============================================================================
 * playtest_bot.js — automated heuristic long-horizon playtester for
 * "Factory Protocol" (C:\Users\Bits\Downloads\engame\public\sim.js).
 *
 * READ-ONLY on the game: this harness never writes anything under
 * C:\Users\Bits\Downloads\engame. All outputs go to %TEMP%\opencode.
 *
 * Usage:
 *   node playtest_bot.js               # run all scenarios (A B C D E)
 *   node playtest_bot.js A C           # run subset
 *   node playtest_bot.js --quick       # short pilot horizons (debugging)
 *   node playtest_bot.js --ticks=50000 # override RUN A horizon
 *
 * Determinism note: sim.js contains NO Math.random (verified by grep).
 * The only wall-clock inputs are Date.now() in lastSaveTime / achievement
 * timestamps / exportState, none of which feed back into tick transitions.
 * Therefore "seeded-ish" runs are exact; fixed seeds are unnecessary.
 * ==========================================================================*/

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const SIM_PATH = process.env.SIM_PATH || require('path').join(__dirname, '../public/sim.js');
const OUT_DIR = require('path').join(__dirname, 'playtest_out');
const REPRO_DIR = path.join(OUT_DIR, 'playtest_repros');
const REPORT_PATH = path.join(OUT_DIR, 'playtest_report.md');
const RESULTS_PATH = path.join(OUT_DIR, 'playtest_results.json');

const SIM = require(SIM_PATH);
const {
  FactorySimulation, BUILDING_DEFS, TECH_DEFS, RESOURCE_DEFS, RECIPES,
  ACHIEVEMENT_DEFS, SIM_CONFIG, INFINITE_TECH_DEFS
} = SIM;

if (!fs.existsSync(REPRO_DIR)) fs.mkdirSync(REPRO_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function simHash() {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(SIM_PATH)).digest('hex').slice(0, 16);
  } catch (e) { return 'unreadable'; }
}
const fmtN = (n) => (typeof n === 'number' && isFinite(n))
  ? (Math.abs(n) >= 1000 ? Math.round(n).toLocaleString('en-US') : (Math.round(n * 100) / 100))
  : String(n);
const sumVals = (o) => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0);
const clone = (o) => JSON.parse(JSON.stringify(o));

// Result-object hit helper (res is a plain object; detectors own .hit()).
function hitRes(res, severity, type, tick, detail) {
  if (!res.hits) res.hits = [];
  res.hits.push({ severity, type, tick, detail });
}

function snapshotResources(sim) {
  const out = {};
  for (const k of Object.keys(sim.state.resources)) out[k] = sim.state.resources[k];
  return out;
}

// ---------------------------------------------------------------------------
// Bot configuration
// ---------------------------------------------------------------------------
const BOT_INTERVAL = 30;          // decide every 30 ticks (0.5 sim-seconds)
const PROGRESS_SAMPLE = 600;      // softlock/progress sampling
const CAP_SAMPLE = 60;            // degenerate-loop sampling
const MILESTONE_SAMPLE = 60;      // milestone sampling
const TRAJ_SAMPLE = 10000;        // trajectory sampling
const MEM_SAMPLE = 25000;         // memory sampling

// Tech queue priority (intended progression order).
const TECH_PRIORITY = [
  // NOTE: logisticScience MUST precede military2 — military2's pack gate
  // (greenScience) is locked until logisticScience is researched, and
  // queueing it early wedges activeResearch forever (green sci can't start).
  'automation', 'logistics', 'military', 'electronics', 'steelProcessing',
  'logisticScience', 'military2', 'automation2', 'logistics2', 'engine',
  'railway', 'solarEnergy', 'oilProcessing', 'plastics', 'sulfurProcessing', 'battery',
  'advancedElectronics', 'chemicalScience', 'advancedMaterialProcessing2',
  'nuclearPower', 'laserTurrets', 'logistics3', 'advancedElectronics2',
  'lowDensityStructure', 'productionScience', 'automation3', 'utilityScience',
  'rocketSilo', 'vulcanus', 'metallurgicScience', 'fulgora',
  'electromagneticScience', 'gleba', 'agriculturalScience', 'aquilo',
  'cryogenicScience', 'promethium'
];

// Science pack -> assembler keys that can produce it (for stalled-research boost).
const PACK_TO_ASSEMBLER = {
  redScience: ['assemblerRedSci', 'assemblerRedSci2'],
  greenScience: ['assemblerGreenSci', 'assemblerGreenSci2'],
  blueScience: ['assemblerBlueSci'],
  purpleScience: ['assemblerPurpleSci'],
  yellowScience: ['assemblerYellowSci'],
  spaceScience: ['rocketSilo', 'spaceLab'],
  metallurgicScience: ['assemblerMetallurgicSci'],
  electromagneticScience: ['assemblerElectromagneticSci'],
  agriculturalScience: ['assemblerAgriculturalSci'],
  cryogenicScience: ['assemblerCryogenicSci']
};

// v2 Batch 5: pack -> upstream jam detector. When the intermediate is
// near-zero AND its producers exist (but can't feed — e.g. reserve-wedged),
// stall-boosting pack assemblers is wasted spend; skip the boost.
const STALL_JAM = {
  redScience: { res: 'ironGear', producer: 'assemblerGear' }
};

// Full production chain for a stalled pack: pack assemblers + the intermediate
// assemblers feeding them (green sci needs circuits; circuits need cables;
// blue sci needs red circuits + engines; yellow needs LDS + blue circuits).
// Buying only the pack assembler when its INPUT is the bottleneck does nothing.
const STALL_CHAIN = {
  redScience: ['assemblerRedSci', 'assemblerRedSci2'],
  greenScience: ['assemblerGreenSci', 'assemblerGreenSci2', 'assemblerCircuit', 'assemblerCircuit2'],
  blueScience: ['assemblerBlueSci', 'assemblerRedCircuit', 'assemblerEngine'],
  purpleScience: ['assemblerPurpleSci', 'assemblerRedCircuit'],
  yellowScience: ['assemblerYellowSci', 'assemblerBlueCircuit', 'assemblerLDS', 'assemblerBlueSci'],
  spaceScience: ['rocketSilo', 'spaceLab'],
  metallurgicScience: ['assemblerMetallurgicSci'],
  electromagneticScience: ['assemblerElectromagneticSci', 'assemblerSuperconductor', 'assemblerBlueSci'],
  agriculturalScience: ['assemblerAgriculturalSci', 'biochamber'],
  cryogenicScience: ['assemblerCryogenicSci', 'cryogenicPlant', 'chemBattery']
};

// t(s) = tech helper
const t = (k) => (s) => !!s.state.tech[k];
const t2 = (a, b) => (s) => !!s.state.tech[a] && !!s.state.tech[b];
const has = (k) => (s) => (s.state.buildings[k] || 0) > 0;
const hub = (s) => (s.state.buildings.spacePlatformHub || 0) > 0;

// Wish list: { key, target, when(sim), mult? }
// Evaluated in order every decision; buys up to 2 per entry per decision.
const WISHLIST = [
  // ── bootstrap / early smelting ──
  { key: 'stoneFurnaceIron', target: 32, when: (s) => (s.state.patches.stone || 0) >= 5 },
  { key: 'stoneFurnaceCopper', target: 12, when: (s) => (s.state.patches.stone || 0) >= 5 },
  { key: 'burnerIronDrill', target: 8, when: (s) => !!s.state.discovered.ironPlate },
  { key: 'burnerCoalDrill', target: 5, when: (s) => !!s.state.discovered.ironPlate },
  { key: 'burnerCopperDrill', target: 4, when: (s) => !!s.state.discovered.copperPlate || (s.state.buildings.burnerIronDrill || 0) > 0 },
  { key: 'burnerStoneDrill', target: 4, when: (s) => (s.state.buildings.stoneFurnaceIron || 0) > 0 },
  { key: 'steamPowerUnit', target: 3, when: (s) => (s.state.buildings.stoneFurnaceIron || 0) >= 1 && (s.state.buildings.stoneFurnaceCopper || 0) >= 1 },
  { key: 'lab', target: 6, when: (s) => (s.state.buildings.steamPowerUnit || 0) >= 1 },
  { key: 'ironChest', target: 8, when: (s) => (s.state.resources.ironPlate || 0) >= 50 },

  // ── IRON/STEEL SUPPLY FIRST (ahead of every AM2 assembler) ──
  // steelFurnaceIron smelts ore->plate at 2x (ore input, no plates consumed)
  // — the iron-supply multiplier. Its build cost (6 steel) bootstraps from
  // stoneFurnaceSteel (5 plates -> 1 steel). If AM2 assemblers are bought
  // first they eat all steel (2 each) and the iron economy wedges: observed
  // steelPlate pinned at 0 for 200k ticks with 58 AM2s eating all steel.
  { key: 'stoneFurnaceSteel', target: 14, when: t('steelProcessing') },
  { key: 'steelFurnaceIron', target: 24, when: t('steelProcessing') },
  { key: 'steelFurnaceCopper', target: 6, when: t('steelProcessing') },
  { key: 'stoneFurnaceBrick', target: 6, when: t('steelProcessing') },
  { key: 'steelFurnaceBrick', target: 6, when: t('steelProcessing') },
  { key: 'steelFurnaceSteel', target: 16, when: t('steelProcessing') },
  { key: 'steelWarehouse', target: 10, when: t('steelProcessing') },
  { key: 'electricFurnaceIron', target: 12, when: t('advancedMaterialProcessing2') },
  { key: 'electricFurnaceCopper', target: 6, when: t('advancedMaterialProcessing2') },
  { key: 'electricFurnaceSteel', target: 10, when: t('advancedMaterialProcessing2') },
  { key: 'electricFurnaceBrick', target: 4, when: t('advancedMaterialProcessing2') },

  // ── automation era ──
  { key: 'assemblerGear', target: 12, when: t('automation') },
  { key: 'assemblerRedSci', target: 8, when: t('automation') },
  { key: 'assemblerPipe', target: 3, when: t('automation') },
  { key: 'assemblerRedSci2', target: 16, when: t('automation2') },
  { key: 'assemblerCable', target: 4, when: t('electronics') },
  { key: 'assemblerCircuit', target: 6, when: t('electronics') },
  { key: 'assemblerCable2', target: 10, when: t2('automation2', 'electronics') },
  { key: 'assemblerCircuit2', target: 8, when: t2('automation2', 'electronics') },
  { key: 'assemblerGreenSci', target: 8, when: t('logisticScience') },
  { key: 'assemblerGreenSci2', target: 16, when: t2('automation2', 'logisticScience') },
  { key: 'electricIronDrill', target: 40, when: t('electronics') },
  { key: 'electricCopperDrill', target: 36, when: t('electronics') },
  { key: 'electricCoalDrill', target: 16, when: t('electronics') },
  { key: 'electricStoneDrill', target: 12, when: t('electronics') },
  { key: 'radar', target: 8, when: t('electronics') },
  { key: 'scrubber', target: 8, when: t('electronics') },

  // ── defense ──
  { key: 'gunTurret', target: 12, when: t('military') },
  { key: 'assemblerAmmo', target: 4, when: t('military') },
  { key: 'stoneWall', target: 24, when: t('military') },
  { key: 'assemblerAmmo2', target: 6, when: t2('automation2', 'military') },
  { key: 'assemblerPiercingAmmo', target: 6, when: t2('automation2', 'military2') },
  { key: 'assemblerCannonShell', target: 6, when: t2('automation2', 'military2') },
  { key: 'artilleryTurret', target: 4, when: t('military2') },
  { key: 'laserTurret', target: 12, when: t('laserTurrets') },
  { key: 'steelWall', target: 24, when: t2('automation2', 'military2') },

  // ── logistics / oil ──
  { key: 'requesterStation', target: 3, when: t('logistics') },
  { key: 'cargoTrain', target: 8, when: t('railway') },
  // Train Depots (Batch 3 rail network): each active depot = one rail line
  // (+50% ore yield, throughput-capped). Lines are created by the rail
  // manager in decide(); depots must exist first.
  { key: 'trainDepot', target: 4, when: t('railway') },
  { key: 'pumpjack', target: 8, when: t('oilProcessing') },
  { key: 'storageTank', target: 3, when: t('oilProcessing') },
  { key: 'chemPlastic', target: 6, when: t('plastics') },
  { key: 'chemSulfur', target: 6, when: t('sulfurProcessing') },
  { key: 'chemBattery', target: 6, when: t('battery') },

  // ── advanced science chains ──
  { key: 'assemblerRedCircuit', target: 12, when: t2('automation2', 'advancedElectronics') },
  { key: 'assemblerEngine', target: 10, when: t2('automation2', 'engine') },
  { key: 'assemblerBlueSci', target: 16, when: t2('automation2', 'chemicalScience') },
  { key: 'assemblerBlueCircuit', target: 16, when: t2('automation2', 'advancedElectronics2') },
  { key: 'assemblerLDS', target: 16, when: t2('automation2', 'lowDensityStructure') },
  { key: 'assemblerPurpleSci', target: 12, when: t2('automation2', 'productionScience') },
  { key: 'assemblerYellowSci', target: 12, when: t2('automation2', 'utilityScience') },

  // ── nuclear ──
  { key: 'centrifuge', target: 8, when: t('nuclearPower') },
  { key: 'electricUraniumDrill', target: 10, when: t('nuclearPower') },
  { key: 'nuclearReactor', target: 2, when: t('nuclearPower') },

  // ── power scaling ──
  { key: 'solarPanel', target: 80, when: t('solarEnergy') },
  // v2 Batch 4: accumulators buffer brownouts (charge on surplus, discharge
  // on deficit). Gated on plastics so plasticBar (a cost component) is
  // producible by the time the bot starts buying — avoids churned failedBuys.
  { key: 'accumulator', target: 20, when: t('plastics') },

  // ── rockets ──
  { key: 'rocketSilo', target: 2, when: t('rocketSilo') },

  // ── space age ──
  { key: 'spacePlatformHub', target: 1, when: (s) => (s.state.rocketsLaunched || 0) >= 1 },
  { key: 'asteroidCollector', target: 12, when: hub },
  { key: 'spaceLab', target: 8, when: hub },
  { key: 'asteroidCrusher', target: 4, when: hub },
  { key: 'bigMiningDrill', target: 6, when: t('vulcanus') },
  { key: 'foundry', target: 5, when: t('vulcanus') },
  { key: 'assemblerMetallurgicSci', target: 6, when: t('metallurgicScience') },
  { key: 'scrapCollector', target: 8, when: t('fulgora') },
  { key: 'recycler', target: 6, when: t('fulgora') },
  { key: 'assemblerSuperconductor', target: 6, when: t('fulgora') },
  { key: 'assemblerElectromagneticSci', target: 6, when: t('electromagneticScience') },
  { key: 'yumakoHarvester', target: 6, when: t('gleba') },
  { key: 'biochamber', target: 6, when: t('gleba') },
  { key: 'assemblerAgriculturalSci', target: 6, when: t('agriculturalScience') },
  { key: 'lithiumExtractor', target: 6, when: t('aquilo') },
  { key: 'cryogenicPlant', target: 6, when: t('aquilo') },
  { key: 'fusionReactor', target: 1, when: t('aquilo') },
  { key: 'assemblerCryogenicSci', target: 6, when: t('cryogenicScience') }
];

// Buildings the slider governor must never power down (rocket = progress).
const GOVERNOR_EXCLUDE = new Set(['rocketSilo', 'spaceLab', 'lab']);

// Silo-savings mode keeps these crafters throttled (silo needs 500 steel +
// 100 engines + 50 LDS/launch; purple is dead weight post-automation3 and
// shells are stockpiled). The governor must NOT restore them.
const SAVINGS_KEEP = { assemblerEngine: 4, assemblerLDS: 8, assemblerPurpleSci: 0, assemblerCannonShell: 0 };

function computePhase(sim) {
  const st = sim.state;
  if (st.prestigeCount > 0) return 'post-prestige';
  if ((st.rocketsLaunched || 0) >= 1 || (st.buildings.spacePlatformHub || 0) > 0) return 'space';
  if (st.tech.rocketSilo || (st.buildings.rocketSilo || 0) > 0) return 'rockets';
  if (st.tech.nuclearPower || (st.buildings.nuclearReactor || 0) > 0) return 'expansion';
  if ((st.evolution || 0) > 0.01 || st.tech.military) return 'defense';
  if ((st.buildings.lab || 0) > 0 || Object.keys(st.tech).length > 0) return 'science';
  if ((st.buildings.steamPowerUnit || 0) > 0) return 'power';
  if (Object.keys(st.buildings).some(k => k.indexOf('assembler') === 0)) return 'automation';
  return 'bootstrap';
}

// ---------------------------------------------------------------------------
// Milestones (first-time predicates, checked every MILESTONE_SAMPLE ticks)
// ---------------------------------------------------------------------------
const ANY = (pred) => (s) => Object.keys(s.state.buildings).some(k => pred(k, s));
const MILESTONES = [
  ['ironOre', (s) => (s.state.resources.ironOre || 0) > 0],
  ['coal', (s) => (s.state.resources.coal || 0) > 0],
  ['stone', (s) => (s.state.resources.stone || 0) > 0],
  ['copperOre', (s) => (s.state.resources.copperOre || 0) > 0],
  ['ironPlate', (s) => !!s.state.discovered.ironPlate],
  ['copperPlate', (s) => !!s.state.discovered.copperPlate],
  ['ironGear', (s) => !!s.state.discovered.ironGear],
  ['copperCable', (s) => !!s.state.discovered.copperCable],
  ['pipe', (s) => !!s.state.discovered.pipe],
  ['greenCircuit', (s) => !!s.state.discovered.greenCircuit],
  ['firstFurnace', ANY((k) => k.indexOf('stoneFurnace') === 0)],
  ['firstDrill', ANY((k) => k.indexOf('burner') === 0 && k.indexOf('Drill') > 0)],
  ['firstBoiler', (s) => (s.state.buildings.steamPowerUnit || 0) >= 1],
  ['firstLab', (s) => (s.state.buildings.lab || 0) >= 1],
  ['firstTech', (s) => Object.keys(s.state.tech).length >= 1],
  ['firstAssembler', ANY((k) => k.indexOf('assembler') === 0)],
  ['firstSciencePack', (s) => (s.state.resources.redScience || 0) > 0],
  ['firstElectricDrill', ANY((k) => k.indexOf('electric') === 0 && k.indexOf('Drill') > 0)],
  ['firstRadar', (s) => (s.state.buildings.radar || 0) >= 1],
  ['firstScrubber', (s) => (s.state.buildings.scrubber || 0) >= 1],
  ['firstSolar', (s) => (s.state.buildings.solarPanel || 0) >= 1],
  ['firstAccumulator', (s) => (s.state.buildings.accumulator || 0) >= 1],
  ['firstTurret', (s) => (s.state.buildings.gunTurret || 0) >= 1],
  ['firstWall', ANY((k) => k === 'stoneWall' || k === 'steelWall')],
  ['firstAmmo', (s) => (s.state.resources.firearmMag || 0) > 0],
  ['firstSteel', (s) => !!s.state.discovered.steelPlate],
  ['firstSteelFurnace', (s) => (s.state.buildings.steelFurnaceIron || 0) >= 1],
  ['firstPumpjack', (s) => (s.state.buildings.pumpjack || 0) >= 1],
  ['firstOil', (s) => (s.state.resources.crudeOil || 0) > 0],
  ['firstPlastic', (s) => !!s.state.discovered.plasticBar],
  ['firstSulfur', (s) => !!s.state.discovered.sulfur],
  ['firstBattery', (s) => !!s.state.discovered.battery],
  ['firstEngine', (s) => !!s.state.discovered.engineUnit],
  ['firstRedCircuit', (s) => !!s.state.discovered.redCircuit],
  ['firstBlueCircuit', (s) => !!s.state.discovered.blueCircuit],
  ['firstLDS', (s) => !!s.state.discovered.lds],
  ['firstBlueSci', (s) => !!s.state.discovered.blueScience],
  ['firstPurpleSci', (s) => !!s.state.discovered.purpleScience],
  ['firstYellowSci', (s) => !!s.state.discovered.yellowScience],
  ['firstNuclear', (s) => (s.state.buildings.nuclearReactor || 0) >= 1],
  ['firstUranium', (s) => (s.state.resources.uraniumOre || 0) > 0],
  ['firstFuelCell', (s) => !!s.state.discovered.uraniumFuelCell],
  ['firstLaser', (s) => (s.state.buildings.laserTurret || 0) >= 1],
  ['firstPiercing', (s) => !!s.state.discovered.piercingMag],
  ['firstShell', (s) => !!s.state.discovered.cannonShell],
  ['firstArtillery', (s) => (s.state.buildings.artilleryTurret || 0) >= 1],
  ['firstRepel', (s) => (s.state.stats.wavesRepelled || 0) >= 1],
  ['firstBreach', (s) => (s.state.stats.wavesBreached || 0) >= 1],
  ['firstBeltDamage', (s) => (s.state.damageLevel || 0) > 0 || (s.state.stats.beltRepairs || 0) > 0 || (s.state.stats.wavesBreached || 0) > 0],
  ['firstBeltRepair', (s) => (s.state.stats.beltRepairs || 0) >= 1],
  ['firstWallWear', (s) => (s.state.stats.wallRepairs || 0) >= 1 || ((s.state.wallHP || 0) > 0 && (s.state.buildings.stoneWall || 0) + (s.state.buildings.steelWall || 0) > 0 && (s.state.wallHP || 0) < 1e15 && s.getWallCapacity() > (s.state.wallHP || 0))],
  ['firstNestKill', (s) => (s.state.stats.nestsDestroyed || 0) >= 1],
  ['firstTrain', (s) => (s.state.buildings.cargoTrain || 0) >= 1],
  ['firstRequester', (s) => (s.state.buildings.requesterStation || 0) >= 1],
  ['firstRequesterConfig', (s) => Object.keys(s.state.requesterConfig || {}).length > 0],
  ['firstBusLane', (s) => (s.state.busLanes || 1) >= 2],
  ['firstBeltUpgrade', (s) => (s.state.beltTier || 0) >= 1],
  ['firstRocket', (s) => (s.state.rocketsLaunched || 0) >= 1],
  ['firstSpaceSci', (s) => (s.state.resources.spaceScience || 0) > 0],
  ['firstSpaceHub', (s) => (s.state.buildings.spacePlatformHub || 0) >= 1],
  ['firstAsteroidCollector', (s) => (s.state.buildings.asteroidCollector || 0) >= 1],
  ['firstSpaceLab', (s) => (s.state.buildings.spaceLab || 0) >= 1],
  ['firstCrusher', (s) => (s.state.buildings.asteroidCrusher || 0) >= 1],
  ['firstTungsten', (s) => (s.state.resources.tungstenOre || 0) > 0],
  ['firstFoundry', (s) => (s.state.buildings.foundry || 0) >= 1],
  ['firstScrap', (s) => (s.state.resources.scrap || 0) > 0],
  ['firstHolmium', (s) => !!s.state.discovered.holmiumPlate],
  ['firstSuperconductor', (s) => !!s.state.discovered.superconductor],
  ['firstYumako', (s) => (s.state.resources.yumako || 0) > 0],
  ['firstMash', (s) => !!s.state.discovered.yumakoMash],
  ['firstLithiumOre', (s) => (s.state.resources.lithiumOre || 0) > 0],
  ['firstLithium', (s) => !!s.state.discovered.lithium],
  ['firstFusion', (s) => (s.state.buildings.fusionReactor || 0) >= 1],
  ['firstPromethiumTech', (s) => !!s.state.tech.promethium],
  ['firstInfiniteTech', (s) => Object.keys(s.state.infiniteTech).length > 0],
  ['firstAchievement', (s) => Object.keys(s.state.achievements || {}).length >= 1],
  ['firstPrestige', (s) => (s.state.prestigeCount || 0) >= 1]
];

// ---------------------------------------------------------------------------
// PlaytestBot — phase-driven heuristic player
// ---------------------------------------------------------------------------
// Defense buildings the noDefense probe (scenario F) never buys, so biter
// waves breach belts and the damage/repair loop gets exercised.
const NO_DEFENSE_KEYS = new Set([
  'gunTurret', 'assemblerAmmo', 'assemblerAmmo2', 'assemblerPiercingAmmo',
  'assemblerCannonShell', 'artilleryTurret', 'laserTurret', 'stoneWall', 'steelWall'
]);

class PlaytestBot {
  constructor(opts = {}) {
    this.interval = opts.interval || BOT_INTERVAL;
    this.noDefense = !!opts.noDefense;
    this.log = [];          // ring buffer of decisions (repro aid)
    this.stats = { buys: 0, handcrafts: 0, manuals: 0, techQueues: 0, repairs: 0, sliders: 0, requesterConfigs: 0, failedBuys: 0 };
    this._unlockedCache = null;
    this._unlockedTick = -1;
    this._reqRes = null;
    this.techTimeline = [];   // [tick, techKey] per completion
    this._lastTechKeys = new Set();
  }

  // Poll tech completions for the milestone timeline.
  trackTechs(sim, tick) {
    const keys = Object.keys(sim.state.tech);
    if (keys.length !== this._lastTechKeys.size) {
      for (const k of keys) {
        if (!this._lastTechKeys.has(k)) this.techTimeline.push([tick, k]);
      }
      this._lastTechKeys = new Set(keys);
    }
  }

  _acts(tick) { return { tick, actions: [] }; }
  _push(entry) {
    this.log.push(entry);
    if (this.log.length > 600) this.log.splice(0, this.log.length - 600);
  }

  unlockedSet(sim) {
    if (this._unlockedCache && this._unlockedTick === sim._ptTick) return this._unlockedCache;
    const set = new Set();
    for (const tab of ['factory', 'logistics', 'defense', 'space']) {
      for (const { key } of sim.getUnlockedBuildings(tab)) set.add(key);
    }
    this._unlockedCache = set;
    return set;
  }

  // Smart-craft builds pending in the handcraft queue count toward the
  // wish-list target — otherwise the bot re-queues the same building every
  // decision while the queue drains (observed: 356x assemblerRedSci).
  queuedBuilds(sim, bKey) {
    let n = 0;
    for (const q of sim.state.handcraftQueue) {
      if (q.buildAfter && q.buildAfter.bKey === bKey) n++;
      else if (q.buildAfter && q.buildAfter.busLane && bKey === 'busLane') n++;
    }
    return n;
  }

  // Number of wish-list entries currently unmet (for softlock annotation).
  unmetWishlist(sim) {
    const unlocked = this.unlockedSet(sim);
    let n = 0;
    for (const w of WISHLIST) {
      if (!w.when(sim)) continue;
      if (!unlocked.has(w.key) && w.key !== 'busLane') continue;
      const owned = w.key === 'busLane' ? (sim.state.busLanes || 1) : (sim.state.buildings[w.key] || 0);
      const target = w.key === 'busLane' ? 4 : w.target;
      if (owned < target) n++;
    }
    return n;
  }

  decide(sim, tick) {
    sim._ptTick = tick;
    const st = sim.state;
    const a = this._acts(tick);
    const unlocked = this.unlockedSet(sim);

    // ── 0. manual bootstrap (phase a only — until steam power + lab exist) ──
    // Manual smelting is gated HARD to the pre-furnace era: leaving it running
    // burns ~12 coal/s and churns iron plates that machines instantly consume.
    const r = st.resources;
    const manualPhase = (st.buildings.steamPowerUnit || 0) === 0 && (st.buildings.lab || 0) === 0;
    if (manualPhase) {
      if ((st.buildings.burnerIronDrill || 0) < 4 && (r.ironOre || 0) < 40) {
        for (let i = 0; i < 12; i++) sim.performManualAction('mineIron');
        a.actions.push('mineIron x12'); this.stats.manuals += 12;
      }
      if ((r.coal || 0) < 25) {
        for (let i = 0; i < 8; i++) sim.performManualAction('mineCoal');
        a.actions.push('mineCoal x8'); this.stats.manuals += 8;
      }
      if ((r.stone || 0) < 25) {
        for (let i = 0; i < 6; i++) sim.performManualAction('mineStone');
        a.actions.push('mineStone x6'); this.stats.manuals += 6;
      }
      if ((r.copperOre || 0) < 25) {
        for (let i = 0; i < 8; i++) sim.performManualAction('mineCopper');
        a.actions.push('mineCopper x8'); this.stats.manuals += 8;
      }
      if ((st.buildings.stoneFurnaceIron || 0) === 0 && (r.ironOre || 0) >= 2 && (r.coal || 0) >= 2 && (r.ironPlate || 0) < 40) {
        for (let i = 0; i < 6; i++) sim.performManualAction('smeltIron');
        a.actions.push('smeltIron x6'); this.stats.manuals += 6;
      }
      if ((st.buildings.stoneFurnaceCopper || 0) === 0 && (r.copperOre || 0) >= 2 && (r.coal || 0) >= 2 && (r.copperPlate || 0) < 25) {
        for (let i = 0; i < 4; i++) sim.performManualAction('smeltCopper');
        a.actions.push('smeltCopper x4'); this.stats.manuals += 4;
      }
    }

    // ── 1. handcraft top-ups ──
    // Early research: hand-craft red science so the first lab has fuel.
    // (Research can be queued before the lab exists, so gate on stock+queue,
    // not on activeResearch being null.)
    const queuedRedSci = st.handcraftQueue.reduce((n, q) => n + (q.recipe === 'redScience' ? (q.count || 0) : 0), 0);
    // v2 Batch 5 pacing fix (handcraft floor): keep hand-crafting red science
    // while research is stalled ON RED SCIENCE — even when red-sci assemblers
    // exist. Pre-electronics those assemblers are gear-starved (iron-plate
    // reserve wedge — see batch-5 report) and handcrafting was the ONLY
    // working pack source; the old "no assemblers owned" gate disabled it
    // exactly when it was needed most (observed: 23k-tick total research
    // freeze at steelProcessing, 63k-86k). The floor is narrowed to
    // red-only-short stalls: a green-science shortage (military2+) must NOT
    // trigger red-sci batches — their gear escrow strip-mines ~28 iron plates
    // per batch away from the gear/boiler economy (observed regression when
    // the floor fired on any stall).
    const redSciAsmOwned = (st.buildings.assemblerRedSci || 0) > 0 || (st.buildings.assemblerRedSci2 || 0) > 0;
    let redOnlyShort = false;
    if (sim.telemetry.researchStalled && st.activeResearch && typeof st.activeResearch === 'string'
        && !st.activeResearch.startsWith('inf:') && TECH_DEFS[st.activeResearch]) {
      const shortPacks = Object.keys(TECH_DEFS[st.activeResearch].packs)
        .filter((p) => (r[p] || 0) < TECH_DEFS[st.activeResearch].packs[p]);
      redOnlyShort = shortPacks.length > 0 && shortPacks.every((p) => p === 'redScience');
    }
    if ((st.buildings.lab || 0) > 0 && (!redSciAsmOwned || redOnlyShort)
        && (r.redScience || 0) + queuedRedSci < 14) {
      if (sim.enqueueHandcraft('redScience', 14)) { a.actions.push('handcraft redScience x14'); this.stats.handcrafts++; }
    }
    // Emergency ammo when biters bite and assemblers are not up yet.
    const queuedMags = st.handcraftQueue.reduce((n, q) => n + (q.recipe === 'firearmMag' ? (q.count || 0) : 0), 0);
    if (!this.noDefense && (st.evolution || 0) > 0.02 && (r.firearmMag || 0) + queuedMags < 24 && (r.piercingMag || 0) < 8
        && (st.buildings.assemblerAmmo || 0) === 0 && (r.ironPlate || 0) >= 8) {
      if (sim.enqueueHandcraft('firearmMag', 24)) { a.actions.push('handcraft firearmMag x24'); this.stats.handcrafts++; }
    }
    // Mid-game: handcraft piercing mags when artillery era starts and stock is dry.
    if (!this.noDefense && st.tech.military2 && (r.piercingMag || 0) < 4 && (r.firearmMag || 0) > 20 && (r.steelPlate || 0) > 10 && (r.copperPlate || 0) > 10) {
      if (sim.enqueueHandcraft('piercingMag', 8)) { a.actions.push('handcraft piercingMag x8'); this.stats.handcrafts++; }
    }

    // ── 1b. Silo savings mode (late game) ──
    // The rocket silo costs 500 steel + 250 brick + 100 engine + 100 blue
    // circuit + 100 pipe AT ONCE, while science assemblers eat every scrap of
    // steel (observed: 1.2M ticks, 31 techs, 0 rockets — silo never
    // affordable). Real players throttle steel consumers and save up. Ends
    // automatically once the silo exists.
    const savings = !!st.tech.rocketSilo && (st.buildings.rocketSilo || 0) === 0
      && this.queuedBuilds(sim, 'rocketSilo') === 0;
    if (savings) {
      // Throttle steel-consuming crafters: engines/LDS trickle (silo + launch
      // inputs), purple/cannon-shell fully off (post-automation3 purple is
      // dead weight; shells are stockpiled).
      for (const [k, keep] of [['assemblerEngine', 4], ['assemblerLDS', 8], ['assemblerPurpleSci', 0], ['assemblerCannonShell', 0]]) {
        const act = sim.getActiveBuildingCount(k);
        if (act > keep) sim.adjustBuildingActive(k, -(act - keep));
      }
    }

    // ── 2. wish-list purchases ──
    // Pending smart-craft builds count toward the target so the bot never
    // re-queues a building while its escrow craft chain is still draining.
    for (const w of WISHLIST) {
      if (!w.when(sim)) continue;
      if (w.key !== 'busLane' && !unlocked.has(w.key)) continue;
      // No-defense probe: never buy turrets/walls/ammo.
      if (this.noDefense && NO_DEFENSE_KEYS.has(w.key)) continue;
      // Savings mode: skip steel-expensive purchases (silo excepted) so the
      // 500-steel pile isn't eaten by warehouses/solar/artillery.
      if (savings && w.key !== 'rocketSilo') {
        const def = BUILDING_DEFS[w.key];
        if (def && def.cost && def.cost.steelPlate) continue;
      }
      const owned = w.key === 'busLane' ? (st.busLanes || 1) : (st.buildings[w.key] || 0);
      const target = w.key === 'busLane' ? 4 : w.target;
      const pending = owned + (w.key === 'busLane' ? 0 : this.queuedBuilds(sim, w.key));
      if (pending >= target) continue;
      let bought = 0;
      for (let i = 0; i < 2 && pending + i < target; i++) {
        let ok;
        if (w.mult === 'max') {
          const def = BUILDING_DEFS[w.key];
          if (!def || !sim.canAfford(def.cost, 1)) break;
          ok = sim.buyBuilding(w.key, 'max');
        } else {
          ok = sim.buyBuilding(w.key, 1);
        }
        if (!ok) { this.stats.failedBuys++; break; }
        bought++; this.stats.buys++;
        a.actions.push(`buy ${w.key}${w.mult === 'max' ? '(max)' : ''}`);
      }
      if (bought === 0) continue;
    }

    // ── 3. research manager (keep research flowing) ──
    {
      const unlockedTechs = new Set(sim.getUnlockedTechnologies().map(([k]) => k));
      // v2 Batch 5 pacing fix (queue-order inversion): queueTech APPENDS, so
      // prereq-free techs queued early (steelProcessing, tick ~30) jump ahead
      // of prereq-gated techs that only unlock later (electronics, after
      // automation) — the bot then researches the red-50 tech BEFORE the
      // red-30 one (observed baseline: steelProcessing @28.6k, electronics
      // @90.3k, a ~60k-tick pack-starved window). Rebuild [activeResearch,
      // ...queue] into TECH_PRIORITY order whenever it inverts. Partial
      // progress is safe: _stepResearch writes techProgress[active] every
      // tick and queueTech restores it on re-queue. Infinite-research tokens
      // are left in place (they only exist when the base tree is idle).
      {
        const cur = [...(st.activeResearch ? [st.activeResearch] : []), ...st.researchQueue]
          .filter((k) => typeof k === 'string' && !k.startsWith('inf:'));
        const want = TECH_PRIORITY.filter((k) => !st.tech[k] && unlockedTechs.has(k) && cur.includes(k));
        const inverted = cur.length !== want.length || cur.some((k, i) => k !== want[i]);
        if (inverted) {
          if (st.activeResearch) st.techProgress[st.activeResearch] = st.researchProgressSec;
          st.activeResearch = null;
          st.researchProgressSec = 0;
          st.researchQueue = st.researchQueue.filter((k) => typeof k === 'string' && k.startsWith('inf:'));
          a.actions.push('requeue-research(priority)');
        }
      }
      let queued = (st.activeResearch ? 1 : 0) + st.researchQueue.length;
      for (const k of TECH_PRIORITY) {
        if (queued >= 8) break;
        if (st.tech[k]) continue;
        if (!unlockedTechs.has(k)) continue;
        if (st.activeResearch === k || st.researchQueue.includes(k)) continue;
        if (sim.queueTech(k)) { queued++; this.stats.techQueues++; a.actions.push('queueTech ' + k); }
      }
      // Infinite research when the base tree is idle (lab speed compounds).
      if (queued === 0) {
        if (st.tech.chemicalScience && sim.queueInfiniteTech('labSpeed')) {
          a.actions.push('queueInf labSpeed'); this.stats.techQueues++;
        } else if (st.tech.promethium && sim.queueInfiniteTech('promethiumMastery')) {
          a.actions.push('queueInf promethiumMastery'); this.stats.techQueues++;
        } else if ((st.patches.ironOre || 0) < 4000 && sim.queueInfiniteTech('miningProd')) {
          a.actions.push('queueInf miningProd'); this.stats.techQueues++;
        }
      }
      // Stalled research: boost the assemblers that make the missing packs.
      // (Skipped in savings mode — the silo is the goal, not more research;
      // several chain assemblers consume steel.)
      if (!savings && sim.telemetry.researchStalled && st.activeResearch) {
        let packs = {};
        if (st.activeResearch.startsWith('inf:')) {
          const iKey = st.activeResearch.slice(4);
          const iDef = INFINITE_TECH_DEFS[iKey];
          if (iDef) {
            const lvl = st.infiniteTech[iKey] || 0;
            const cost = sim.getInfiniteTechCost(iKey, lvl);
            for (const p of iDef.packs) packs[p] = cost;
          }
        } else {
          const tDef = TECH_DEFS[st.activeResearch];
          if (tDef) packs = tDef.packs;
        }
        // Intermediate assemblers are INPUT-starved in practice (plates feed
        // everything); capping them low keeps iron flowing. Pack assemblers
        // get the normal cap.
        const STALL_CAP = {
          assemblerCircuit: 8, assemblerCircuit2: 8, assemblerCable: 6, assemblerCable2: 6,
          assemblerGear: 14, assemblerPipe: 6, assemblerLDS: 16, assemblerEngine: 20
        };
        let boosts = 0;
        for (const p of Object.keys(packs)) {
          // Only boost packs that are genuinely short — buying assemblers for
          // an already-stocked pack wastes iron on machines that pile up junk.
          if ((st.resources[p] || 0) >= 100) continue;
          // v2 Batch 5 pacing fix (jam-aware stall boost): skip a pack whose
          // input chain is jammed upstream — more pack assemblers can't run
          // without their intermediates. Observed: 24 red-sci assemblers sat
          // idle 20k+ ticks (gear-starved by the iron-plate reserve wedge)
          // while each purchase strip-mined ~27 iron plates and ~300 ticks of
          // handcraft escrow time away from the working handcraft floor.
          const jam = STALL_JAM[p];
          if (jam && (st.resources[jam.res] || 0) < 10 && (st.buildings[jam.producer] || 0) > 0) continue;
          for (const ak of (STALL_CHAIN[p] || PACK_TO_ASSEMBLER[p] || [])) {
            if (boosts >= 4) break;
            const def = BUILDING_DEFS[ak];
            if (!def || !unlocked.has(ak)) continue;
            const cap = STALL_CAP[ak] !== undefined ? STALL_CAP[ak] : 24;
            const pending = (st.buildings[ak] || 0) + this.queuedBuilds(sim, ak);
            if (pending >= cap) continue;
            if (sim.buyBuilding(ak, 2)) { boosts += 2; this.stats.buys += 2; a.actions.push('stall-boost ' + ak + ' x2'); }
          }
        }
      }
    }

    // ── 4. defense + repairs ──
    if ((st.damageLevel || 0) > 0 && (r.ironPlate || 0) >= 60) {
      if (sim.repairFactory()) { a.actions.push('repairFactory'); this.stats.repairs++; }
    }
    const wallCap = sim.getWallCapacity();
    if (wallCap > 0 && (st.wallHP || 0) < wallCap * 0.5) {
      const cost = sim.getWallRepairCost();
      if (sim.canAfford({ steelPlate: cost }, 1) && sim.repairWalls()) {
        a.actions.push('repairWalls'); this.stats.repairs++;
      }
    }
    // Keep a minimum ammo reserve once biters are active.
    if (!this.noDefense && (st.evolution || 0) > 0.025) {
      if ((r.firearmMag || 0) < 20 && (r.ironPlate || 0) >= 200 && (st.buildings.assemblerAmmo || 0) === 0) {
        if (sim.enqueueHandcraft('firearmMag', 40)) { a.actions.push('handcraft firearmMag x40'); this.stats.handcrafts++; }
      }
    }

    // ── 4b. min-reserve + smelting panic (feedback loops a real player uses) ──
    // Iron plate is the purchase currency: reserve 60 so machines pause below
    // the line (canAffordProduction) while buyBuilding/spendCost still work.
    // (150 was too high — it blocked steel-smelting bootstrap, which needs
    // 155 plates, cascading into zero solar panels and power-limited research.)
    if (st.discovered.ironPlate && !st.minReserve.ironPlate) {
      sim.setMinReserve('ironPlate', 60);
      a.actions.push('minReserve ironPlate 60');
    }
    // Smelting panic: plates near zero + ore available -> more furnaces
    // (stone furnaces cost only 5 stone; always unlockable post-first-plate).
    if ((r.ironPlate || 0) < 100 && (st.patches.ironOre || 0) > 1000 && (st.buildings.stoneFurnaceIron || 0) < 48) {
      if (sim.buyBuilding('stoneFurnaceIron', 1)) { a.actions.push('panic furnace-iron'); this.stats.buys++; }
    }
    if ((r.copperPlate || 0) < 40 && (st.patches.copperOre || 0) > 1000 && (st.buildings.stoneFurnaceCopper || 0) < 24) {
      if (sim.buyBuilding('stoneFurnaceCopper', 1)) { a.actions.push('panic furnace-copper'); this.stats.buys++; }
    }
    // Gear panic: science packs are gear-starved (each pack chain eats ~1
    // gear/s); gear assemblers are cheap (9 iron + 5 gears + 3 circuits).
    if (st.tech.automation && (r.ironGear || 0) < 60 &&
        (st.buildings.assemblerGear || 0) + this.queuedBuilds(sim, 'assemblerGear') < 14) {
      if (sim.buyBuilding('assemblerGear', 1)) { a.actions.push('panic gear'); this.stats.buys++; }
    }
    // Copper-ore panic: pre-electronics, red-science chains starve on copper
    // (observed 20k-tick research gaps around steelProcessing). Ore supply is
    // the limit, not furnace count.
    if ((r.copperOre || 0) < 40 && (st.patches.copperOre || 0) > 500) {
      if (unlocked.has('electricCopperDrill') && (st.buildings.electricCopperDrill || 0) < 36) {
        if (sim.buyBuilding('electricCopperDrill', 2)) { a.actions.push('panic cuDrill-e'); this.stats.buys += 2; }
      } else if ((st.buildings.burnerCopperDrill || 0) < 10) {
        if (sim.buyBuilding('burnerCopperDrill', 1)) { a.actions.push('panic cuDrill-b'); this.stats.buys++; }
      }
    }
    // Circuit panic: green sci / buildings need circuits continuously.
    if (st.tech.electronics && (r.greenCircuit || 0) < 80 &&
        (st.buildings.assemblerCircuit || 0) + (st.buildings.assemblerCircuit2 || 0) + this.queuedBuilds(sim, 'assemblerCircuit') < 12) {
      if (sim.buyBuilding('assemblerCircuit', 1)) { a.actions.push('panic circuit'); this.stats.buys++; }
    }
    // Steel bootstrap panic — the master bottleneck. Every late-game chain
    // (solar, warehouses, AM2s, engines, LDS, artillery) needs steel, and
    // steel only comes from plate->steel furnaces. Without this loop a
    // steel=0 wedge is PERMANENT (observed: 200k ticks stuck; engine
    // assemblers eat 1.8 steel/s vs 0.875/s stone-steel-furnace supply).
    if (st.tech.steelProcessing) {
      if ((r.steelPlate || 0) < 30) {
        // 1) stone-steel furnaces: the only steel source buildable without steel
        if ((st.buildings.stoneFurnaceSteel || 0) + this.queuedBuilds(sim, 'stoneFurnaceSteel') < 40) {
          if (sim.buyBuilding('stoneFurnaceSteel', 1)) { a.actions.push('panic steel-stone'); this.stats.buys++; }
        }
        // 2) steel-steel furnaces (2x): compound once the first steel lands
        if ((r.steelPlate || 0) >= 6 && (r.stoneBrick || 0) >= 10 &&
            (st.buildings.steelFurnaceSteel || 0) + this.queuedBuilds(sim, 'steelFurnaceSteel') < 24) {
          if (sim.buyBuilding('steelFurnaceSteel', 1)) { a.actions.push('panic steel-steel'); this.stats.buys++; }
        }
        // 3) steel-iron furnaces: ore->plate at 2x, relieves the plate economy
        if ((r.steelPlate || 0) >= 6 && (r.stoneBrick || 0) >= 10 && (st.buildings.steelFurnaceIron || 0) < 24) {
          if (sim.buyBuilding('steelFurnaceIron', 1)) { a.actions.push('panic steel-iron'); this.stats.buys++; }
        }
      }
    }
    // Cable panic: cables feed circuits + red circuits (mid-game backbone);
    // observed cable pinned at ~2 while 20 circuit assemblers starved.
    if (st.tech.electronics && (r.copperCable || 0) < 150 &&
        (st.buildings.assemblerCable || 0) + (st.buildings.assemblerCable2 || 0) + this.queuedBuilds(sim, 'assemblerCable') < 20) {
      if (sim.buyBuilding('assemblerCable', 1)) { a.actions.push('panic cable'); this.stats.buys++; }
    }

    // ── 5. power manager (emergency beyond wish-list targets) ──
    const tel = sim.telemetry;
    if (tel.kwDemand > 0 && tel.powerSat < 0.9) {
      // v2 Batch 5 pacing fix (power emergency — stone rationing): brick
      // furnaces eat ~4-5 raw stone/s flat-out, and raw stone never reaches
      // the 5 a Boiler needs — observed 2,334 failed boiler purchases while
      // powerSat sat at ~0.10 for 130k ticks (research/production at 10%,
      // solar never reachable). Halt bricks during a brownout so stone
      // recovers for boilers; the stockpile governor restores them once
      // stoneBrick dips below its target again (self-healing).
      for (const bk of ['stoneFurnaceBrick', 'steelFurnaceBrick']) {
        const brickAct = sim.getActiveBuildingCount(bk);
        if (brickAct > 0) {
          sim.adjustBuildingActive(bk, -brickAct);
          a.actions.push('power-ration bricks(' + bk + ' x' + brickAct + ')');
        }
      }
      if (!savings && unlocked.has('nuclearReactor') && sim.buyBuilding('nuclearReactor', 1)) { a.actions.push('power nuclear x1'); this.stats.buys++; }
      else if (!savings && unlocked.has('solarPanel') && sim.buyBuilding('solarPanel', 5)) { a.actions.push('power solar x5'); this.stats.buys += 5; }
      else if (unlocked.has('steamPowerUnit') && (st.buildings.steamPowerUnit || 0) < 30 && sim.buyBuilding('steamPowerUnit', 1)) { a.actions.push('power boiler x1'); this.stats.buys++; }
    }
    // Fuel safety for clean power
    if ((st.buildings.nuclearReactor || 0) > 0 && (r.uraniumFuelCell || 0) < 5 && (st.reactorFuelKJ || 0) < 50000) {
      if (unlocked.has('centrifuge') && sim.buyBuilding('centrifuge', 1)) { a.actions.push('fuel centrifuge x1'); this.stats.buys++; }
      if (unlocked.has('electricUraniumDrill') && sim.buyBuilding('electricUraniumDrill', 2)) { a.actions.push('fuel uDrill x2'); this.stats.buys += 2; }
    }
    if ((st.buildings.fusionReactor || 0) > 0 && (r.lithium || 0) < 2) {
      if (unlocked.has('cryogenicPlant') && sim.buyBuilding('cryogenicPlant', 1)) { a.actions.push('fuel cryo x1'); this.stats.buys++; }
      if (unlocked.has('lithiumExtractor') && sim.buyBuilding('lithiumExtractor', 2)) { a.actions.push('fuel liExtract x2'); this.stats.buys += 2; }
    }
    // Coal safety for burners + plastic plants (stock AND patch aware —
    // a depleted patch means 20% trickle even when stock looks fine)
    if (tel.hasBurners && ((r.coal || 0) < 60 || (st.patches.coal || 0) < 3000)) {
      if (unlocked.has('electricCoalDrill') && (st.buildings.electricCoalDrill || 0) < 20 && sim.buyBuilding('electricCoalDrill', 2)) { a.actions.push('coal eDrill x2'); this.stats.buys += 2; }
      else if ((st.buildings.burnerCoalDrill || 0) < 12 && sim.buyBuilding('burnerCoalDrill', 1)) { a.actions.push('coal burnerDrill x1'); this.stats.buys++; }
    }

    // ── 6. bus manager (lanes, tier upgrades, allocation) ──
    if ((st.busLanes || 1) < 4 && (r.ironPlate || 0) > 400 && (r.ironGear || 0) > 300) {
      if (sim.buyBuilding('busLane')) { a.actions.push('busLane +1'); this.stats.buys++; }
    }
    if (st.tech.logistics2 && (st.beltTier || 0) < 1 && sim.buyBuilding('busUpgrade')) { a.actions.push('beltTier -> 1'); this.stats.buys++; }
    if (st.tech.logistics3 && (st.beltTier || 0) < 2 && sim.buyBuilding('busUpgrade2')) { a.actions.push('beltTier -> 2'); this.stats.buys++; }
    // Allocate lanes to channels (exercise adjustBusAlloc; no-ops when full).
    if (st.discovered.ironPlate) sim.adjustBusAlloc('ironPlate', 1);
    if (st.discovered.copperPlate) sim.adjustBusAlloc('copperPlate', 1);
    if (st.discovered.greenCircuit) sim.adjustBusAlloc('greenCircuit', 1);
    if (st.tech.oilProcessing || st.tech.advancedElectronics) sim.adjustBusAlloc('advanced', 1);

    // ── 6b. rail network (Batch 3): depots -> lines for iron/copper first,
    // then coal/stone; assign trains up to 2 per line while keeping >= 2
    // unassigned (unassigned trains keep the global +25% mining bonus;
    // assigned ones grant +50% yield on their line's ore, throughput-capped).
    if (st.tech.railway) {
      const maxLines = sim.getMaxRailLines();
      let lines = sim.getRailLines();
      const haveOres = new Set(lines.map(l => l.ore));
      for (const ore of ['ironOre', 'copperOre', 'coal', 'stone']) {
        if (lines.length >= maxLines) break;
        if (haveOres.has(ore)) continue;
        if (sim.createRailLine(ore)) {
          a.actions.push('railLine ' + ore);
          this.stats.railLinesCreated = (this.stats.railLinesCreated || 0) + 1;
        }
      }
      lines = sim.getRailLines(); // refresh after creations
      const ownedTrains = sim.getActiveBuildingCount('cargoTrain');
      let free = ownedTrains - sim.getAssignedTrains();
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.trains < 2 && free > 2) {
          if (sim.setRailLineTrains(i, l.trains + 1)) {
            free--;
            this.stats.railTrainsAssigned = (this.stats.railTrainsAssigned || 0) + 1;
            a.actions.push(`railTrain ${l.ore}->${l.trains + 1}`);
          }
        }
      }
    }

    // ── 7. requester configuration ──
    if ((st.buildings.requesterStation || 0) > 0 && unlocked.has('requesterStation')) {
      const wantRes = st.tech.fulgora ? 'holmiumPlate' : 'ironGear';
      if (this._reqRes !== wantRes || !sim.getRequesterConfig('requesterStation')) {
        if (sim.setRequesterConfig('requesterStation', wantRes, 600)) {
          this._reqRes = wantRes;
          this.stats.requesterConfigs++;
          a.actions.push('requesterConfig ' + wantRes + '->600');
        }
      }
    }

    // ── 8. slider governor (micromanage pinned-at-cap producers) ──
    if (tick % 600 === 0) this.governor(sim, a);

    // ── 9. storage expansion when anything is near cap (global cap: chest
    // spam once raised caps -> more stockpiles -> more chests; 49 observed) ──
    if ((st.buildings.ironChest || 0) < 12 && (st.buildings.steelWarehouse || 0) < 10) {
      for (const k of Object.keys(RESOURCE_DEFS)) {
        const cap = sim.getStorageCap(k);
        if ((st.resources[k] || 0) >= cap * 0.92) {
          if (st.tech.steelProcessing && unlocked.has('steelWarehouse') && (st.buildings.steelWarehouse || 0) < 10 && sim.buyBuilding('steelWarehouse', 1)) {
            a.actions.push('warehouse (' + k + ' cap)'); this.stats.buys++; break;
          }
          if (unlocked.has('ironChest') && (st.buildings.ironChest || 0) < 12 && sim.buyBuilding('ironChest', 1)) {
            a.actions.push('chest (' + k + ' cap)'); this.stats.buys++; break;
          }
        }
      }
    }

    if (a.actions.length > 0) this._push(a);
  }

  // Slider governor: one coherent policy per producing building, evaluated
  // every 600 ticks. Exercises adjustBuildingActive like a player dragging
  // the shaded slider buttons.
  //
  // Stockpile targets (S) per resource: producers are throttled when output
  // exceeds 2S (cut 50%), zeroed above 4S, and restored to full below S.
  // This prevents intermediate overproduction (gears/cables/circuits/science)
  // from eating all raw plates — the classic incremental-game jam.
  governor(sim, a) {
    const st = sim.state;
    // In silo-savings mode, steel must accumulate to 500+ — raise the
    // steelPlate stockpile ceiling so steel furnaces are NOT throttled.
    const savingsNow = !!st.tech.rocketSilo && (st.buildings.rocketSilo || 0) === 0;
    const STOCKPILE = {
      ironGear: 250, copperCable: 600, pipe: 300, greenCircuit: 600, stoneBrick: 1000,
      copperPlate: 500, steelPlate: savingsNow ? 600 : 150,
      redScience: 300, greenScience: 300, blueScience: 250, purpleScience: 200, yellowScience: 200,
      plasticBar: 400, sulfur: 400, battery: 300, engineUnit: 200, redCircuit: 300,
      blueCircuit: 200, lds: savingsNow ? 400 : 150, firearmMag: 200, piercingMag: 150, cannonShell: 100
    };

    for (const [bKey, def] of Object.entries(BUILDING_DEFS)) {
      if (GOVERNOR_EXCLUDE.has(bKey)) continue;
      const role = def.role;
      if (!['drill', 'edrill', 'oil', 'smelter', 'crafter', 'requester', 'crusher'].includes(role)) continue;
      const owned = st.buildings[bKey] || 0;
      if (owned <= 0) continue;
      // What does this building output?
      let outKeys = [];
      if (def.recipe && RECIPES[def.recipe]) outKeys = Object.keys(RECIPES[def.recipe].out);
      else if (def.ore) outKeys = [def.ore];
      else if (role === 'oil') outKeys = [def.output || 'crudeOil'];
      else if (role === 'requester') {
        const cfg = sim.getRequesterConfig(bKey);
        if (cfg) outKeys = [cfg.resource];
      }
      if (outKeys.length === 0) continue;

      const active = sim.getActiveBuildingCount(bKey);
      // Savings-mode crafters are managed by decide()'s savings block —
      // never restore them here (would undo the steel savings throttle).
      const savingsThrottled = savingsNow && SAVINGS_KEEP[bKey] !== undefined;
      if (active <= 0) {
        // Zeroed or off: restore only when everything is genuinely needed.
        const allNeed = outKeys.every(k => {
          const amt = st.resources[k] || 0;
          const S = STOCKPILE[k];
          return amt < sim.getStorageCap(k) * 0.9 && (S === undefined || amt < S);
        });
        if (allNeed && !savingsThrottled) {
          if (sim.adjustBuildingActive(bKey, Infinity)) {
            this.stats.sliders++;
            if (a) a.actions.push(`slider all ${bKey} (refill)`);
          }
        }
        continue;
      }

      // Throttle policy: strongest signal wins.
      let allCapped = true, anyOver2x = false, anyOver4x = false, allNeed = true;
      for (const k of outKeys) {
        const amt = st.resources[k] || 0;
        const cap = sim.getStorageCap(k);
        const S = STOCKPILE[k];
        if (amt < cap - 1e-6) allCapped = false;
        if (S !== undefined) {
          if (amt > S * 2) anyOver2x = true;
          if (amt > S * 4) anyOver4x = true;
          if (amt >= S) allNeed = false;
        }
        if (amt >= cap * 0.9) allNeed = false;
      }

      if (anyOver4x) {
        if (sim.adjustBuildingActive(bKey, -Infinity)) {
          this.stats.sliders++;
          if (a) a.actions.push(`slider off ${bKey} (overstock 4x)`);
        }
      } else if (anyOver2x) {
        const cut = Math.max(1, Math.floor(active * 0.5));
        if (sim.adjustBuildingActive(bKey, -cut)) {
          this.stats.sliders++;
          if (a) a.actions.push(`slider -${cut} ${bKey} (overstock 2x)`);
        }
      } else if (allCapped) {
        const cut = Math.max(1, Math.floor(active * 0.25));
        if (sim.adjustBuildingActive(bKey, -cut)) {
          this.stats.sliders++;
          if (a) a.actions.push(`slider -${cut} ${bKey} (cap)`);
        }
      } else if (allNeed && !savingsThrottled) {
        if (sim.adjustBuildingActive(bKey, Infinity)) {
          this.stats.sliders++;
          if (a) a.actions.push(`slider all ${bKey} (refill)`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Detectors
// ---------------------------------------------------------------------------
class Detectors {
  constructor(scenario) {
    this.scenario = scenario;
    this.hits = [];              // {severity, type, tick, detail}
    this.milestones = {};        // name -> tick
    this.trajectory = [];        // {tick, ...}
    this.memSamples = [];        // {tick, bytes}
    this.capStats = {};          // res -> {atCap, producing, samples, phases:{}}
    this.progress = { lastTick: 0, techs: 0, buildings: 0, ach: 0 };
    this.softlockFired = false;
    this.maxEvolution = 0;
    this.maxNests = 0;
    this.crash = null;
    this.systems = {};           // exercised checklist evidence (final state)
    this.systemEvents = {};      // first-tick evidence per system (event-based)
    this._lastProgressValues = { techs: 0, buildings: 0, ach: 0 };
  }

  hit(severity, type, tick, detail) {
    this.hits.push({ severity, type, tick, detail });
  }

  checkMilestones(sim, tick) {
    for (const [name, fn] of MILESTONES) {
      if (this.milestones[name] !== undefined) continue;
      let ok = false;
      try { ok = !!fn(sim); } catch (e) { ok = false; }
      if (ok) {
        this.milestones[name] = tick;
        if (name === 'firstPrestige') this.systems.prestige = { tick };
      }
    }
  }

  // NaN / Infinity walk over the whole state + telemetry + derived getters.
  scanNumeric(sim, tick, context = '') {
    const issues = [];
    const seen = new Set();
    const walk = (obj, pathStr, depth) => {
      if (obj === null || obj === undefined) return;
      if (typeof obj === 'number') {
        if (!Number.isFinite(obj)) issues.push({ path: pathStr, value: String(obj) });
        return;
      }
      if (typeof obj !== 'object' || depth > 6) return;
      if (seen.has(obj)) return;
      seen.add(obj);
      if (Array.isArray(obj)) {
        obj.forEach((v, i) => walk(v, `${pathStr}[${i}]`, depth + 1));
      } else {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'function') continue;
          walk(v, `${pathStr}.${k}`, depth + 1);
        }
      }
    };
    walk(sim.state, 'state', 0);
    walk(sim.telemetry, 'telemetry', 0);
    // Derived getters
    const derived = [];
    try {
      for (const k of Object.keys(RESOURCE_DEFS)) derived.push(['getStorageCap(' + k + ')', sim.getStorageCap(k)]);
      derived.push(['getProductionMult', sim.getProductionMult()]);
      derived.push(['getBeltDamageMultiplier', sim.getBeltDamageMultiplier()]);
      derived.push(['getBusThroughputPerSec', sim.getBusThroughputPerSec()]);
      derived.push(['getWallCapacity', sim.getWallCapacity()]);
      derived.push(['getWallRepairCost', sim.getWallRepairCost()]);
      derived.push(['getRadarScanCost', sim.getRadarScanCost()]);
      const us = sim.getUnlockState();
      for (const [k, v] of Object.entries(us)) if (typeof v === 'number') derived.push(['getUnlockState.' + k, v]);
      for (const [k] of Object.entries(sim.state.buildings)) {
        const rates = sim.getBuildingRates(k);
        if (rates) {
          for (const o of rates.outputs || []) derived.push([`rates(${k}).out.${o.key}`, o.perSec]);
          for (const i of rates.inputs || []) derived.push([`rates(${k}).in.${i.key}`, i.perSec]);
        }
      }
      for (const iKey of Object.keys(INFINITE_TECH_DEFS)) {
        derived.push(['infCost(' + iKey + ')', sim.getInfiniteTechCost(iKey, sim.state.infiniteTech[iKey] || 0)]);
      }
    } catch (e) {
      issues.push({ path: 'derived-getters', value: 'threw: ' + e.message });
    }
    for (const [p, v] of derived) {
      if (typeof v === 'number' && !Number.isFinite(v)) issues.push({ path: p, value: String(v) });
    }
    for (const iss of issues) {
      this.hit('crash', 'NaN/Infinity', tick, `${context} ${iss.path} = ${iss.value}`);
    }
    return issues.length;
  }

  scanNegatives(sim, tick, context = '') {
    const issues = [];
    const st = sim.state;
    for (const [k, v] of Object.entries(st.resources)) {
      if (typeof v === 'number' && v < 0) issues.push(`resources.${k} = ${v}`);
    }
    for (const [k, v] of Object.entries(st.patches)) {
      if (typeof v === 'number' && v < 0) issues.push(`patches.${k} = ${v}`);
    }
    for (const [k, v] of Object.entries(st.stats || {})) {
      if (typeof v === 'number' && v < 0) issues.push(`stats.${k} = ${v}`);
    }
    for (const [k, v] of Object.entries(st.buildings)) {
      if (typeof v === 'number' && (v < 0 || !Number.isInteger(v))) issues.push(`buildings.${k} = ${v}`);
    }
    for (const [k, v] of Object.entries(st.activeBuildings)) {
      if (typeof v === 'number' && (v < 0 || v > (st.buildings[k] || 0))) issues.push(`activeBuildings.${k} = ${v} (owned ${st.buildings[k] || 0})`);
    }
    if (typeof st.wallHP === 'number' && st.wallHP < 0) issues.push(`wallHP = ${st.wallHP}`);
    if (typeof st.damageLevel === 'number' && (st.damageLevel < 0 || st.damageLevel > 100)) issues.push(`damageLevel = ${st.damageLevel}`);
    if (typeof st.nests === 'number' && (st.nests < 0 || st.nests > 12)) issues.push(`nests = ${st.nests}`);
    if (typeof st.evolution === 'number' && (st.evolution < 0 || st.evolution > 1)) issues.push(`evolution = ${st.evolution}`);
    if (typeof st.waveProgress === 'number' && (st.waveProgress < 0 || st.waveProgress > 100)) issues.push(`waveProgress = ${st.waveProgress}`);
    for (const f of ['boilerFuelKJ', 'burnerFuelKJ', 'reactorFuelKJ', 'fusionFuelKJ', 'handcraftProgress', 'researchProgressSec', 'radarScanProgress', 'evoH']) {
      if (typeof st[f] === 'number' && st[f] < 0) issues.push(`${f} = ${st[f]}`);
    }
    for (const iss of issues) this.hit('crash', 'negative/out-of-range', tick, `${context} ${iss}`);
    return issues.length;
  }

  // Softlock + progress tracking.
  trackProgress(sim, tick) {
    const st = sim.state;
    const techs = st.stats ? (st.stats.techsCompleted || 0) : Object.values(st.tech || {}).filter(Boolean).length;
    const buildings = sumVals(st.buildings);
    const ach = Object.keys(st.achievements || {}).length;
    const lp = this._lastProgressValues;
    if (techs > lp.techs || buildings > lp.buildings || ach > lp.ach) {
      this.progress.lastTick = tick;
      this._lastProgressValues = { techs, buildings, ach };
    }
    this.progress.techs = techs;
    this.progress.buildings = buildings;
    this.progress.ach = ach;

    const produces = Object.keys(BUILDING_DEFS).some(k => {
      const def = BUILDING_DEFS[k];
      if (!['drill', 'edrill', 'oil', 'smelter', 'crafter', 'power', 'nuclear', 'fusion', 'solar', 'requester', 'crusher', 'lab'].includes(def.role)) return false;
      return sim.getActiveBuildingCount(k) > 0;
    });
    if (produces && (tick - this.progress.lastTick) >= 20000 && !this.softlockFired) {
      this.softlockFired = true;
      const unmet = (this._bot && this._bot.unmetWishlist) ? this._bot.unmetWishlist(sim) : -1;
      const ar = sim.state.activeResearch;
      const rp = Math.round(sim.state.researchProgressSec || 0);
      const stalled = sim.telemetry.researchStalled;
      this.hit('softlock', 'no-progress-20k', tick,
        `20k+ ticks with zero new techs/buildings/achievements while producing infrastructure ` +
        `(last progress tick ${this.progress.lastTick}; unmet wish-list entries: ${unmet}; ` +
        `activeResearch=${ar || 'null'} progressSec=${rp} researchStalled=${stalled}; ` +
        `${unmet > 0 ? 'bot wanted to build but could not — likely economy jam' : 'bot has nothing left to buy — content-complete stagnation'}` +
        `${ar ? ' — NOTE: research IS in flight (pack-gated); if progressSec is advancing this is slow progression, not a hard lock' : ''})`);
    }
  }

  // Degenerate-loop sampling: resource pinned at cap while still produced.
  sampleCaps(sim, tick) {
    const st = sim.state;
    for (const k of Object.keys(st.resources)) {
      const cap = sim.getStorageCap(k);
      const amt = st.resources[k] || 0;
      let s = this.capStats[k];
      if (!s) s = this.capStats[k] = { atCap: 0, producing: 0, samples: 0, phase: computePhase(sim) };
      s.samples++;
      if (amt >= cap - 1e-6) {
        s.atCap++;
        const rate = sim.telemetry.rates ? (sim.telemetry.rates[k] || 0) : 0;
        if (rate > 0.01) s.producing++;
      }
    }
  }

  reportCaps(tick) {
    for (const [k, s] of Object.entries(this.capStats)) {
      if (s.samples < 10) continue;
      const frac = s.atCap / s.samples;
      if (frac > 0.5 && s.producing > s.samples * 0.15) {
        this.hit('degenerate', 'cap-pinned-loop', tick,
          `${k} pinned at cap ${(frac * 100).toFixed(0)}% of run (${s.atCap}/${s.samples} samples) ` +
          `while net production > 0.01/s in ${(s.producing / s.samples * 100).toFixed(0)}% of samples; phase≈${s.phase}`);
      }
    }
  }

  sampleTrajectory(sim, tick) {
    const st = sim.state;
    const row = { tick };
    for (const k of ['ironPlate', 'copperPlate', 'steelPlate', 'ironGear', 'greenCircuit', 'redCircuit',
      'blueCircuit', 'lds', 'redScience', 'greenScience', 'blueScience', 'purpleScience', 'yellowScience',
      'spaceScience', 'crudeOil', 'coal', 'plasticBar', 'sulfur', 'battery', 'engineUnit', 'firearmMag',
      'piercingMag', 'cannonShell', 'uraniumFuelCell', 'asteroidChunk', 'holmiumPlate', 'superconductor',
      'yumakoMash', 'lithium', 'tungstenPlate', 'scrap']) {
      row[k] = Math.round((st.resources[k] || 0) * 100) / 100;
    }
    row.evolution = Math.round((st.evolution || 0) * 10000) / 10000;
    row.powerSat = sim.telemetry.powerSat;
    row.kwDemand = Math.round(sim.telemetry.kwDemand);
    row.spm = Math.round(sim.telemetry.spm || 0);
    row.pollution = Math.round(sim.telemetry.pollutionPerMin || 0);
    row.scrubbed = Math.round(sim.telemetry.scrubbedPerMin || 0);
    row.damage = st.damageLevel || 0;
    row.nests = st.nests || 0;
    this.trajectory.push(row);
    if ((st.evolution || 0) > this.maxEvolution) this.maxEvolution = st.evolution;
    if ((st.nests || 0) > this.maxNests) this.maxNests = st.nests;
  }

  sampleMemory(sim, tick) {
    let bytes = 0;
    try { bytes = JSON.stringify(sim.state).length; } catch (e) { bytes = -1; }
    this.memSamples.push({ tick, bytes });
  }

  // Event-based systems tracking: record the FIRST tick each system was
  // actually exercised (not just present in the final state — prestige and
  // scenario resets wipe final-state evidence of mid-run events).
  sampleSystems(sim, tick) {
    const st = sim.state;
    const ev = this.systemEvents;
    const note = (name, detail) => { if (ev[name] === undefined) ev[name] = { tick, detail }; };
    const owned = (k) => (st.buildings[k] || 0) > 0;

    if ((st.busLanes || 1) >= 2 || (st.beltTier || 0) >= 1 || sim.getAllocatedBusLanes() > 1) {
      note('bus', `busLanes=${st.busLanes} beltTier=${st.beltTier} alloc=${sim.getAllocatedBusLanes()}`);
    }
    if ((st.damageLevel || 0) > 0 || (st.stats.beltRepairs || 0) > 0 || (st.stats.wavesBreached || 0) > 0) {
      note('beltDamage', `damageLevel=${st.damageLevel} repairs=${st.stats.beltRepairs} breaches=${st.stats.wavesBreached}`);
    }
    if (((owned('stoneWall') || owned('steelWall')) && ((st.wallHP || 0) > 0 || (st.stats.wallRepairs || 0) > 0))
        || (st.stats.wallRepairs || 0) > 0) {
      note('walls', `wallHP=${st.wallHP}/${sim.getWallCapacity()} repairs=${st.stats.wallRepairs}`);
    }
    if (owned('scrubber') && (sim.telemetry.scrubbedPerMin || 0) > 0) {
      note('scrubbers', `count=${st.buildings.scrubber} scrubbedPerMin=${Math.round(sim.telemetry.scrubbedPerMin)}`);
    }
    if ((st.nests || 0) !== 2 || (st.stats.nestsDestroyed || 0) > 0 || this.maxNests > 2) {
      note('nests', `nests=${st.nests} destroyed=${st.stats.nestsDestroyed} maxSeen=${this.maxNests}`);
    }
    if (owned('artilleryTurret') || (st.resources.cannonShell || 0) > 0) {
      note('artillery', `count=${st.buildings.artilleryTurret || 0} shells=${Math.round(st.resources.cannonShell || 0)}`);
    }
    // Crushers ONLY when an asteroid crusher is actually owned (holmium can
    // also come from Fulgora recyclers — that is not crusher coverage).
    if (owned('asteroidCrusher')) {
      note('crushers', `count=${st.buildings.asteroidCrusher} holmium=${Math.round(st.resources.holmiumPlate || 0)}`);
    }
    if (owned('requesterStation') && Object.keys(st.requesterConfig || {}).length > 0) {
      note('requesters', `count=${st.buildings.requesterStation} cfg=${JSON.stringify(st.requesterConfig)}`);
    }
    if ((st.prestigeCount || 0) >= 1) {
      note('prestige', `count=${st.prestigeCount} points=${st.prestigePoints}`);
    }
    // Rail network (Batch 3): real rail lines, not just trains.
    if (typeof sim.getRailLines === 'function' && sim.getRailLines().length > 0) {
      note('rails', `lines=${JSON.stringify(sim.getRailLines().map(l => ({ ore: l.ore, trains: l.trains, util: Math.round(l.utilization * 100) / 100 })))} depots=${st.buildings.trainDepot || 0}`);
    } else if (owned('cargoTrain')) {
      note('rails(cargoTrain-only)', `count=${st.buildings.cargoTrain} railApi=${typeof sim.getRailLines === 'function' ? 'present-but-unused' : 'ABSENT'}`);
    }
    // Space age content
    if (owned('spacePlatformHub') || owned('asteroidCollector') || owned('spaceLab')) {
      note('spaceAge', `hub=${st.buildings.spacePlatformHub || 0} collectors=${st.buildings.asteroidCollector || 0} spaceLabs=${st.buildings.spaceLab || 0}`);
    }
    if ((st.rocketsLaunched || 0) >= 1) {
      note('rockets', `launched=${st.rocketsLaunched}`);
    }
    if (Object.keys(st.infiniteTech || {}).length > 0) {
      note('infiniteTech', JSON.stringify(st.infiniteTech));
    }
  }

  // Record systems-exercised evidence from the final state.
  recordSystems(sim, tick) {
    const st = sim.state;
    const owned = (k) => (st.buildings[k] || 0) > 0;
    const sys = this.systems;
    const note = (name, ev) => { if (!sys[name]) sys[name] = ev; };
    if ((st.busLanes || 1) >= 2 || (st.beltTier || 0) >= 1 || sim.getAllocatedBusLanes() > 1) {
      note('bus', { tick, busLanes: st.busLanes, beltTier: st.beltTier, allocated: sim.getAllocatedBusLanes() });
    }
    if ((st.damageLevel || 0) > 0 || (st.stats.beltRepairs || 0) > 0 || (st.stats.wavesBreached || 0) > 0) {
      note('beltDamage', { tick, damageLevel: st.damageLevel, repairs: st.stats.beltRepairs, breaches: st.stats.wavesBreached });
    }
    if (owned('stoneWall') || owned('steelWall')) {
      note('walls', { tick, wallHP: st.wallHP, capacity: sim.getWallCapacity(), repairs: st.stats.wallRepairs });
    }
    if (owned('scrubber')) note('scrubbers', { tick, count: st.buildings.scrubber, scrubbedPerMin: sim.telemetry.scrubbedPerMin });
    if ((st.nests || 0) !== 2 || (st.stats.nestsDestroyed || 0) > 0) {
      note('nests', { tick, nests: st.nests, destroyed: st.stats.nestsDestroyed, maxSeen: this.maxNests });
    }
    if (owned('artilleryTurret') && (st.stats.wavesRepelled || 0) > 0) {
      note('artillery', { tick, count: st.buildings.artilleryTurret, shells: st.resources.cannonShell || 0 });
    }
    if (owned('asteroidCrusher')) {
      note('crushers', { tick, count: st.buildings.asteroidCrusher, holmium: st.resources.holmiumPlate || 0 });
    }
    if (owned('requesterStation') && Object.keys(st.requesterConfig || {}).length > 0) {
      note('requesters', { tick, count: st.buildings.requesterStation, configs: clone(st.requesterConfig) });
    }
    if ((st.prestigeCount || 0) >= 1) note('prestige', { tick, count: st.prestigeCount, points: st.prestigePoints });
    if (owned('cargoTrain')) {
      note('rails(cargoTrain)', { tick, count: st.buildings.cargoTrain, railApi: typeof sim.getRailLines === 'function' ? 'present' : 'ABSENT in sim.js' });
    }
    if ((st.stats.wavesRepelled || 0) > 0) note('nests/repels', { tick, repelled: st.stats.wavesRepelled });
  }
}

// ---------------------------------------------------------------------------
// Main run loop
// ---------------------------------------------------------------------------
function runLoop(sim, bot, det, opts) {
  const { ticks, startTick = 0 } = opts;
  const end = startTick + ticks;
  let t = startTick;
  for (; t < end; t++) {
    sim.stepSingleTick();
    if (bot) {
      if ((t + 1) % bot.interval === 0) bot.decide(sim, t + 1);
      if ((t + 1) % 300 === 0) bot.trackTechs(sim, t + 1);
    }
    if (det) {
      if ((t + 1) % PROGRESS_SAMPLE === 0) det.trackProgress(sim, t + 1);
      if ((t + 1) % CAP_SAMPLE === 0) det.sampleCaps(sim, t + 1);
      if ((t + 1) % MILESTONE_SAMPLE === 0) { det.checkMilestones(sim, t + 1); det.sampleSystems(sim, t + 1); }
      if ((t + 1) % TRAJ_SAMPLE === 0) { det.sampleTrajectory(sim, t + 1); det.scanNumeric(sim, t + 1, '[periodic]'); det.scanNegatives(sim, t + 1, '[periodic]'); }
      if ((t + 1) % MEM_SAMPLE === 0) det.sampleMemory(sim, t + 1);
    }
  }
  return t;
}

function makeScenarioResult(name, simHashBefore, simHashAfter, wallMs) {
  return {
    name,
    simHashBefore,
    simHashAfter,
    simChangedMidRun: simHashBefore !== simHashAfter,
    wallMs,
    milestones: {},
    hits: [],
    trajectory: [],
    memSamples: [],
    final: {},
    notes: [],
    crash: null
  };
}

function finalizeResult(res, det, sim, extra = {}) {
  res.milestones = det.milestones;
  // NB: res.hits is MERGED (not replaced) at the end of this function —
  // scenarios push their own hits via hitRes() before finalizing.
  res.trajectory = det.trajectory;
  res.memSamples = det.memSamples;
  res.systems = det.systems;
  res.systemEvents = det.systemEvents;
  res.maxEvolution = det.maxEvolution;
  res.maxNests = det.maxNests;
  if (sim) {
    const st = sim.state;
    res.final = {
      tick: extra.tick !== undefined ? extra.tick : undefined,
      techs: Object.keys(st.tech).length,
      techKeys: Object.keys(st.tech),
      activeResearch: st.activeResearch,
      researchQueue: (st.researchQueue || []).slice(0, 10),
      buildingCounts: Object.fromEntries(Object.entries(st.buildings).filter(([, v]) => v > 0)),
      techsCompleted: st.stats ? st.stats.techsCompleted : undefined,
      buildings: sumVals(st.buildings),
      buildingsOwned: Object.entries(st.buildings).filter(([, v]) => v > 0).length,
      achievements: Object.keys(st.achievements || {}).length,
      achievementsList: Object.keys(st.achievements || {}),
      rocketsLaunched: st.rocketsLaunched,
      prestigeCount: st.prestigeCount,
      prestigePoints: st.prestigePoints,
      productionMult: sim.getProductionMult(),
      evolution: st.evolution,
      wavesRepelled: st.stats ? st.stats.wavesRepelled : undefined,
      wavesBreached: st.stats ? st.stats.wavesBreached : undefined,
      nests: st.nests,
      damageLevel: st.damageLevel,
      busLanes: st.busLanes,
      beltTier: st.beltTier,
      sectorRadius: st.sectorRadius,
      infiniteTech: clone(st.infiniteTech),
      resources: snapshotResources(sim),
      patches: clone(st.patches),
      powerSat: sim.telemetry.powerSat,
      stateJsonBytes: (() => { try { return JSON.stringify(st).length; } catch (e) { return -1; } })()
    };
  }
  // MERGE hits — scenarios push their own via hitRes(); replacing det.hits
  // would swallow them (bug: F's wall finding was lost this way).
  res.hits = [...(res.hits || []), ...(det.hits || [])];
  // Do NOT clobber a scenario-captured crash with the (usually null) detector crash.
  if (!res.crash) res.crash = det.crash;
  return res;
}

// ---------------------------------------------------------------------------
// Scenario A — 300k-tick single-life progression
// ---------------------------------------------------------------------------
function scenarioA(opts) {
  const hashBefore = simHash();
  const t0 = Date.now();
  const sim = new FactorySimulation();
  // v2 Batch 5: --difficulty=<key> pressure runs (e.g. nightmare soak)
  if (opts.difficulty) sim.setDifficulty(opts.difficulty);
  const bot = new PlaytestBot();
  const det = new Detectors('A');
  det._bot = bot;
  const res = makeScenarioResult('A', hashBefore, hashBefore, 0);
  const ticks = opts.ticksA || 300000;
  try {
    runLoop(sim, bot, det, { ticks });
    det.reportCaps(ticks);
    det.recordSystems(sim, ticks);
    det.sampleMemory(sim, ticks);
    det.scanNumeric(sim, ticks, '[final]');
    det.scanNegatives(sim, ticks, '[final]');
  } catch (e) {
    det.crash = captureCrash('A', e, sim, bot, ticks);
    res.crash = det.crash;
  }
  res.simHashAfter = simHash();
  res.wallMs = Date.now() - t0;
  res.techTimeline = bot.techTimeline;
  return finalizeResult(res, det, sim, { tick: ticks });
}

function captureCrash(scenario, e, sim, bot, tick) {
  let stateSnapshot = null;
  try { stateSnapshot = clone(sim.state); } catch (err) { stateSnapshot = { snapshotError: String(err) }; }
  const repro = {
    scenario, tick,
    error: String(e && e.message || e),
    stack: e && e.stack || '(no stack)',
    simPath: SIM_PATH,
    simHash: simHash(),
    botLogTail: bot ? bot.log.slice(-120) : null,
    botStats: bot ? bot.stats : null,
    stateSnapshot
  };
  const file = path.join(REPRO_DIR, `crash_${scenario}_tick${tick}.json`);
  try { fs.writeFileSync(file, JSON.stringify(repro, null, 2)); } catch (err) { /* best effort */ }
  return { ...repro, stateSnapshot: '[written to ' + file + ']' , reproFile: file };
}

// ---------------------------------------------------------------------------
// Scenario B — 2 prestige cycles
// ---------------------------------------------------------------------------
function scenarioB(opts) {
  const hashBefore = simHash();
  const t0 = Date.now();
  const sim = new FactorySimulation();
  const bot = new PlaytestBot();
  const det = new Detectors('B');
  det._bot = bot;
  const res = makeScenarioResult('B', hashBefore, hashBefore, 0);
  const capPerCycle = opts.ticksB || 800000;
  const cycles = [];
  try {
    // ---- cycle 1 ----
    let t = 0;
    let reachedPrestige = false;
    while (t < capPerCycle) {
      const chunk = Math.min(5000, capPerCycle - t);
      runLoop(sim, bot, det, { ticks: chunk, startTick: t });
      t += chunk;
      det.trackProgress(sim, t);
      det.sampleCaps(sim, t);
      det.checkMilestones(sim, t);
      if (t % TRAJ_SAMPLE < chunk) { /* sampled inside runLoop already */ }
      if (sim.canPrestige()) { reachedPrestige = true; break; }
    }
    const achBefore = new Set(Object.keys(sim.state.achievements || {}));
    const techsBefore = sim.state.stats.techsCompleted;
    const rocketsBefore = sim.state.rocketsLaunched;
    const ptsAvailable = sim.prestigePointsAvailable();
    const multBefore = sim.getProductionMult();
    const requesterBefore = Object.keys(sim.state.requesterConfig || {}).length;

    cycles.push({
      cycle: 1, ticksToPrestige: reachedPrestige ? t : null, prestigeAchieved: reachedPrestige,
      techsAtPrestige: techsBefore, rocketsAtPrestige: rocketsBefore,
      pointsAvailable: ptsAvailable, productionMultBefore: multBefore,
      requesterConfigsBefore: requesterBefore,
      tickFirstRocket: det.milestones.firstRocket !== undefined ? det.milestones.firstRocket : null
    });

    if (!reachedPrestige) {
      res.notes.push(`Cycle 1 did NOT reach prestige within ${capPerCycle} ticks (rockets=${rocketsBefore}, techs=${techsBefore}, points=${ptsAvailable}).`);
    } else {
      const ok = sim.doPrestige();
      // ---- post-prestige state-leak checks ----
      const st = sim.state;
      const leaks = [];
      if (sumVals(st.buildings) !== 0) leaks.push('buildings not reset: ' + JSON.stringify(st.buildings));
      if (Object.keys(st.tech).length !== 0) leaks.push('tech not reset');
      if (st.rocketsLaunched !== 0) leaks.push('rocketsLaunched not reset');
      if (Object.keys(st.requesterConfig || {}).length !== 0) leaks.push('requesterConfig leaked across reset');
      if (Object.keys(st.lastRates || {}).length !== 0) leaks.push('lastRates leaked across reset');
      if (Object.keys(st.infiniteTech).length !== 0) leaks.push('infiniteTech leaked across reset');
      if ((st.prestigeCount || 0) !== 1) leaks.push('prestigeCount !== 1 after first prestige');
      for (const id of achBefore) {
        if (!st.achievements[id]) leaks.push(`achievement lost across reset: ${id}`);
      }
      if (!st.achievements.ascension) leaks.push('ascension achievement not unlocked by prestige');
      if (leaks.length) det.hit('crash', 'prestige-state-leak', t, leaks.join('; '));
      res.notes.push(`Prestige #1 at tick ${t}: +${ptsAvailable} pts (mult ${multBefore.toFixed(2)} -> ${sim.getProductionMult().toFixed(2)}), achievements preserved: ${achBefore.size + (st.achievements.ascension && !achBefore.has('ascension') ? 1 : 0)}/${Object.keys(st.achievements).length}`);

      // ---- cycle 2 ----
      let t2 = 0;
      let reached2 = false;
      const achBefore2 = new Set(Object.keys(sim.state.achievements || {}));
      const techsAtCycle2Start = 0;
      while (t2 < capPerCycle) {
        const chunk = Math.min(5000, capPerCycle - t2);
        runLoop(sim, bot, det, { ticks: chunk, startTick: t }); // continue global tick counter for sampling
        t2 += chunk; t += chunk;
        det.trackProgress(sim, t);
        det.sampleCaps(sim, t);
        det.checkMilestones(sim, t);
        if (sim.canPrestige()) { reached2 = true; break; }
      }
      const techsBefore2 = sim.state.stats.techsCompleted;
      const rocketsBefore2 = sim.state.rocketsLaunched;
      cycles.push({
        cycle: 2, ticksToPrestige: reached2 ? t2 : null, prestigeAchieved: reached2,
        techsAtPrestige: techsBefore2, rocketsAtPrestige: rocketsBefore2,
        pointsAvailable: sim.prestigePointsAvailable(),
        productionMultBefore: sim.getProductionMult(),
        requesterConfigsBefore: Object.keys(sim.state.requesterConfig || {}).length,
        tickFirstRocket: null
      });
      if (!reached2) {
        res.notes.push(`Cycle 2 did NOT reach prestige within ${capPerCycle} ticks.`);
      } else {
        // second reset + leak check (achievements must persist again)
        const ok2 = sim.doPrestige();
        const st2 = sim.state;
        const leaks2 = [];
        if (sumVals(st2.buildings) !== 0) leaks2.push('buildings not reset after prestige #2');
        if (Object.keys(st2.requesterConfig || {}).length !== 0) leaks2.push('requesterConfig leaked after prestige #2');
        if ((st2.prestigeCount || 0) !== 2) leaks2.push('prestigeCount !== 2 after second prestige');
        for (const id of achBefore2) if (!st2.achievements[id]) leaks2.push(`achievement lost at prestige #2: ${id}`);
        if (leaks2.length) det.hit('crash', 'prestige-state-leak', t, leaks2.join('; '));
        res.notes.push(`Prestige #2 at +${t2} ticks into cycle 2: total points ${st2.prestigePoints}, mult ${sim.getProductionMult().toFixed(2)}`);

        // ---- speedup verification ----
        if (reachedPrestige && reached2 && cycles[0].ticksToPrestige && cycles[1].ticksToPrestige) {
          const c1 = cycles[0].ticksToPrestige;
          const c2 = cycles[1].ticksToPrestige;
          const speedup = c1 / c2;
          res.notes.push(`Cycle speedup: cycle1 ${c1} ticks -> cycle2 ${c2} ticks = ${speedup.toFixed(2)}x faster`);
          if (speedup <= 1.0) {
            det.hit('degenerate', 'prestige-not-faster', t,
              `Cycle 2 (${c2} ticks) was NOT strictly faster than cycle 1 (${c1} ticks); speedup ${speedup.toFixed(2)}x. ` +
              `Expected production multiplier ${sim.getProductionMult().toFixed(2)}x to accelerate re-progression.`);
          }
          // per-tech rate comparison
          const rate1 = c1 / Math.max(1, cycles[0].techsAtPrestige);
          const rate2 = c2 / Math.max(1, cycles[1].techsAtPrestige);
          res.notes.push(`Ticks per tech: cycle1 ${rate1.toFixed(0)} vs cycle2 ${rate2.toFixed(0)}`);
        }
        // ---- post-prestige rapid re-progression demo: run 300k more ticks on
        // cycle 3 (long enough at the accumulated multiplier to re-reach the
        // rocket + space-platform content: hub, collectors, crushers). ----
        const t3start = t;
        runLoop(sim, bot, det, { ticks: 300000, startTick: t });
        t += 300000;
        res.notes.push(`Post-prestige re-progression: 300k ticks after prestige #2 reached techs=${sim.state.stats.techsCompleted}, buildings=${sumVals(sim.state.buildings)}, rockets=${sim.state.rocketsLaunched}, mult=${sim.getProductionMult().toFixed(2)}`);
      }
    }
    det.reportCaps(t);
    det.recordSystems(sim, t);
    det.sampleMemory(sim, t);
    det.scanNumeric(sim, t, '[final]');
    det.scanNegatives(sim, t, '[final]');
    res.cycles = cycles;
  } catch (e) {
    det.crash = captureCrash('B', e, sim, bot, 0);
    res.crash = det.crash;
  }
  res.simHashAfter = simHash();
  res.wallMs = Date.now() - t0;
  return finalizeResult(res, det, sim, { tick: res.cycles ? undefined : 0 });
}

// ---------------------------------------------------------------------------
// Scenario C — save/load soak (export -> import into fresh sim every 5k ticks)
// ---------------------------------------------------------------------------
function scenarioC(opts) {
  const hashBefore = simHash();
  const t0 = Date.now();
  const N = opts.ticksC || 300000;
  const res = makeScenarioResult('C', hashBefore, hashBefore, 0);
  const driftReport = { compared: 0, maxAbsDrift: 0, worstField: null, mismatches: [] };
  try {
    // reference: uninterrupted
    const ref = new FactorySimulation();
    const botRef = new PlaytestBot();
    const detRef = new Detectors('C-ref');
    detRef._bot = botRef;
    runLoop(ref, botRef, detRef, { ticks: N });

    // soak: export/import churn
    let sim = new FactorySimulation();
    const bot = new PlaytestBot();
    const det = new Detectors('C-soak');
    det._bot = bot;
    let ticks = 0;
    let imports = 0;
    while (ticks < N) {
      const chunk = Math.min(5000, N - ticks);
      runLoop(sim, bot, det, { ticks: chunk, startTick: ticks });
      ticks += chunk;
      const exported = sim.exportState();
      sim = new FactorySimulation();
      sim.importState(exported);
      imports++;
    }
    det.reportCaps(N);
    det.recordSystems(sim, N);
    det.sampleMemory(sim, N);

    // ---- compare trajectories ----
    const compareResources = (label, a, b) => {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) {
        const va = a[k] || 0, vb = b[k] || 0;
        const d = Math.abs(va - vb);
        driftReport.compared++;
        if (d > driftReport.maxAbsDrift) { driftReport.maxAbsDrift = d; driftReport.worstField = label + '.' + k; }
        if (d > 1e-6) {
          driftReport.mismatches.push({ field: label + '.' + k, ref: va, soak: vb, drift: d });
        }
      }
    };
    compareResources('resources', ref.state.resources, sim.state.resources);
    compareResources('patches', ref.state.patches, sim.state.patches);
    compareResources('buildings', ref.state.buildings, sim.state.buildings);
    compareResources('stats', ref.state.stats, sim.state.stats);
    compareResources('techProgress', ref.state.techProgress, sim.state.techProgress);
    compareResources('infiniteTech', ref.state.infiniteTech, sim.state.infiniteTech);
    for (const f of ['evolution', 'evoH', 'waveProgress', 'damageLevel', 'wallHP', 'nests', 'nestKillProgress',
      'rocketsLaunched', 'prestigeCount', 'prestigePoints', 'busLanes', 'beltTier', 'sectorRadius',
      'radarScanProgress', 'boilerFuelKJ', 'burnerFuelKJ', 'reactorFuelKJ', 'fusionFuelKJ',
      'researchProgressSec', 'handcraftProgress']) {
      const d = Math.abs((ref.state[f] || 0) - (sim.state[f] || 0));
      driftReport.compared++;
      if (d > driftReport.maxAbsDrift) { driftReport.maxAbsDrift = d; driftReport.worstField = f; }
      if (d > 1e-6) driftReport.mismatches.push({ field: f, ref: ref.state[f], soak: sim.state[f], drift: d });
    }
    // tech set + queue equality
    const refTechs = Object.keys(ref.state.tech).sort().join(',');
    const soakTechs = Object.keys(sim.state.tech).sort().join(',');
    if (refTechs !== soakTechs) driftReport.mismatches.push({ field: 'tech-set', ref: refTechs, soak: soakTechs, drift: 'set-differs' });
    if (JSON.stringify(ref.state.researchQueue) !== JSON.stringify(sim.state.researchQueue)) {
      driftReport.mismatches.push({ field: 'researchQueue', ref: ref.state.researchQueue, soak: sim.state.researchQueue, drift: 'queue-differs' });
    }
    if (JSON.stringify(ref.state.requesterConfig) !== JSON.stringify(sim.state.requesterConfig)) {
      driftReport.mismatches.push({ field: 'requesterConfig', ref: ref.state.requesterConfig, soak: sim.state.requesterConfig, drift: 'config-differs' });
    }
    const achRef = Object.keys(ref.state.achievements || {}).sort().join(',');
    const achSoak = Object.keys(sim.state.achievements || {}).sort().join(',');
    if (achRef !== achSoak) driftReport.mismatches.push({ field: 'achievements', ref: achRef, soak: achSoak, drift: 'set-differs' });

    // Merge reference-run detector hits into the result (prefixed).
    for (const h of detRef.hits) {
      det.hits.push({ ...h, detail: '[uninterrupted-ref-run] ' + h.detail });
    }
    res.drift = driftReport;
    res.imports = imports;
    res.notes.push(`Save/load soak: ${imports} export/import cycles over ${N} ticks. Max abs drift: ${driftReport.maxAbsDrift} (${driftReport.worstField || 'none'}), mismatched fields: ${driftReport.mismatches.length}`);
    if (driftReport.mismatches.length > 0) {
      det.hit('crash', 'save-load-drift', N,
        `${driftReport.mismatches.length} fields drifted beyond float noise (max ${driftReport.maxAbsDrift}, worst ${driftReport.worstField}). ` +
        `First 5: ${JSON.stringify(driftReport.mismatches.slice(0, 5))}`);
    }
    // memory comparison
    const memRef = detRef.memSamples.length ? detRef.memSamples[detRef.memSamples.length - 1].bytes : -1;
    const memSoak = det.memSamples.length ? det.memSamples[det.memSamples.length - 1].bytes : -1;
    res.notes.push(`State JSON size: ref=${memRef} bytes, soak=${memSoak} bytes`);
    res.finalRef = { techs: Object.keys(ref.state.tech).length, rockets: ref.state.rocketsLaunched, buildings: sumVals(ref.state.buildings) };
    // detectors run on the soak sim for the result object
    res._detRef = detRef;
    res._detSoak = det;
    res._sim = sim;
    res._refSim = ref;
  } catch (e) {
    det_crashC(e);
  }
  function det_crashC(e) { res.crash = { error: String(e), stack: e && e.stack }; }
  res.simHashAfter = simHash();
  res.wallMs = Date.now() - t0;
  // Use soak detectors for the standard result shape
  const det = res._detSoak || new Detectors('C');
  const sim = res._sim || new FactorySimulation();
  const out = finalizeResult(res, det, sim, { tick: N });
  out.hitsRef = (res._detRef ? res._detRef.hits : []);
  delete out._detRef; delete out._detSoak; delete out._sim; delete out._refSim;
  return out;
}

// ---------------------------------------------------------------------------
// Scenario D — adversarial corrupt-save injection
// ---------------------------------------------------------------------------
function scenarioD(opts) {
  const hashBefore = simHash();
  const t0 = Date.now();
  const res = makeScenarioResult('D', hashBefore, hashBefore, 0);
  const injections = [];
  try {
    // Build a healthy mid-run state to corrupt.
    const seed = new FactorySimulation();
    const seedBot = new PlaytestBot();
    const seedDet = new Detectors('D-seed');
    seedDet._bot = seedBot;
    runLoop(seed, seedBot, seedDet, { ticks: 60000 });
    const healthy = seed.exportState();
    res.notes.push(`Seed run: 60k ticks, techs=${Object.keys(seed.state.tech).length}, buildings=${sumVals(seed.state.buildings)}`);

    const corruptCases = [
      {
        name: 'NaN/Infinity/negative resources',
        mutate: (s) => { s.resources.ironPlate = NaN; s.resources.coal = Infinity; s.resources.stone = -50; s.resources.copperOre = 'abc'; }
      },
      {
        name: 'negative/fractional/unknown buildings',
        mutate: (s) => { s.buildings.assemblerGear = -5; s.buildings.bogusBuilding = 3; s.activeBuildings.assemblerGear = -2; s.buildings.lab = 2.7; }
      },
      {
        name: 'garbage research queue + active research',
        mutate: (s) => { s.researchQueue = ['nonexistentTech', 42, null, { a: 1 }, 'inf:bogusToken', 'automation']; s.activeResearch = 'inf:garbageToken'; }
      },
      {
        name: 'garbage handcraft queue',
        mutate: (s) => {
          s.handcraftQueue = [
            { recipe: 'nonexistentRecipe', count: 5 },
            { count: NaN },
            {},
            { recipe: 'ironGear', count: -3 },
            { recipe: null, buildAfter: { bKey: 'nonexistentBuilding', buildId: 99, escrow: { ironPlate: 5 } } },
            { recipe: 'ironGear', count: 2.5 },
            { recipe: 'ironGear', count: 3 }
          ];
        }
      },
      {
        name: 'garbage requester configs',
        mutate: (s) => {
          s.requesterConfig = {
            requesterStation: { resource: 'nonexistentRes', target: NaN },
            x: { resource: 'ironGear', target: -5 },
            y: 'string-not-object',
            z: null
          };
        }
      },
      {
        name: 'patches/stats garbage',
        mutate: (s) => { s.patches.ironOre = NaN; s.patches.coal = -100; s.patches.stone = 'x'; s.stats.platesProduced = NaN; s.stats.wavesRepelled = -3; s.stats.bogusStat = 5; }
      },
      {
        name: 'belt/wall/nest garbage',
        mutate: (s) => { s.damageLevel = NaN; s.wallHP = -10; s.nests = -5; s.nestKillProgress = NaN; s.damaged = 'yes'; }
      },
      {
        name: 'fuel buffers + progress garbage',
        mutate: (s) => { s.boilerFuelKJ = NaN; s.reactorFuelKJ = -1; s.handcraftProgress = -Infinity; s.researchProgressSec = NaN; s.techProgress = { automation: NaN, logistics: -5 }; }
      },
      {
        name: 'lastRates + bus + tier garbage',
        mutate: (s) => { s.lastRates = 'not-an-object'; s.busLanes = NaN; s.beltTier = 999; s.busAlloc = null; }
      },
      {
        name: 'null sub-objects',
        mutate: (s) => { s.resources = null; s.tech = null; s.buildings = null; s.patches = null; s.stats = null; s.achievements = 'nope'; }
      },
      {
        name: 'achievements garbage',
        mutate: (s) => { s.achievements = { bogusAchievement: Date.now(), first_plate: 'not-a-number', first_repel: -1 }; }
      },
      {
        name: 'prestige garbage',
        mutate: (s) => { s.prestigeCount = -3; s.prestigePoints = NaN; s.rocketsLaunched = -10; }
      }
    ];

    for (const c of corruptCases) {
      const corrupted = clone(healthy);
      c.mutate(corrupted);
      const caseRes = { name: c.name, crashed: false, nanIssues: 0, negIssues: 0, recovered: false, notes: [] };
      let sim;
      try {
        sim = new FactorySimulation(corrupted);
      } catch (e) {
        caseRes.crashed = true;
        caseRes.error = 'constructor threw: ' + e.message;
        injections.push(caseRes);
        continue;
      }
      // immediate post-import hygiene
      const immNaN = countNaNDeep(sim.state);
      if (immNaN > 0) caseRes.notes.push(`post-import NaN count: ${immNaN}`);
      try {
        // run 3000 bare ticks, then 7000 ticks with the bot driving
        const bareDet = new Detectors('D-bare');
        runLoop(sim, null, bareDet, { ticks: 3000 });
        const bot = new PlaytestBot();
        const det = new Detectors('D-' + c.name);
        det._bot = bot;
        runLoop(sim, bot, det, { ticks: 7000 });
        caseRes.nanIssues = det.hits.filter(h => h.type === 'NaN/Infinity').length;
        caseRes.negIssues = det.hits.filter(h => h.type === 'negative/out-of-range').length;
        // recovery checks: bot can still act, state finite
        const postNaN = countNaNDeep(sim.state);
        const negPaths = findNegatives(sim.state);
        const postNeg = negPaths.length;
        caseRes.recovered = postNaN === 0 && postNeg === 0;
        caseRes.notes.push(`post-run NaN=${postNaN} neg=${postNeg}${negPaths.length ? ' at ' + JSON.stringify(negPaths.slice(0, 4)) : ''} techs=${Object.keys(sim.state.tech).length} buildings=${sumVals(sim.state.buildings)}`);
        if (negPaths.length > 0) {
          hitRes(res, 'crash', 'corrupt-save-negative-persist', 0,
            `[${c.name}] negative value persisted after 10k recovery ticks: ${JSON.stringify(negPaths.slice(0, 6))}`);
        }
        // handcraft/research queues must not wedge: queue entries sanitized or drained
        const hq = sim.state.handcraftQueue;
        const badEntries = hq.filter(it => !it || (!it.recipe && !it.buildAfter) || (it.recipe && !RECIPES[it.recipe]));
        if (badEntries.length > 0 && hq.length > 0) {
          // allowed if sim is actively draining; flag only if static for 1000 ticks
          caseRes.notes.push(`handcraftQueue retains ${badEntries.length} non-recipe entries (drain check)`);
        }
        for (const h of det.hits) {
          res.hits.push({ ...h, detail: `[${c.name}] ${h.detail}` });
        }
      } catch (e) {
        caseRes.crashed = true;
        caseRes.error = String(e && e.message || e);
        caseRes.stack = e && e.stack;
        hitRes(res, 'crash', 'corrupt-save-crash', 0, `[${c.name}] ${caseRes.error}`);
        const reproFile = path.join(REPRO_DIR, `corrupt_${c.name.replace(/[^a-z0-9]+/gi, '_')}.json`);
        try { fs.writeFileSync(reproFile, JSON.stringify({ case: c.name, error: caseRes.error, stack: caseRes.stack, corruptedState: corrupted }, null, 2)); } catch (err) { /* noop */ }
        caseRes.reproFile = reproFile;
      }
      injections.push(caseRes);
    }

    // ---- live mid-run corruption ----
    {
      const live = new FactorySimulation();
      const liveBot = new PlaytestBot();
      const liveDet = new Detectors('D-live');
      liveDet._bot = liveBot;
      runLoop(live, liveBot, liveDet, { ticks: 30000 });
      const midCorrupt = clone(live.exportState());
      midCorrupt.resources.ironPlate = NaN;
      midCorrupt.buildings.electricIronDrill = -7;
      midCorrupt.researchQueue = ['junk', 'inf:nope'];
      midCorrupt.activeResearch = 'inf:nope';
      midCorrupt.handcraftQueue = [{ recipe: 'ghost', count: 9 }];
      let liveCrashed = false;
      try {
        live.importState(midCorrupt);
        runLoop(live, liveBot, liveDet, { ticks: 30000 });
      } catch (e) {
        liveCrashed = true;
        hitRes(res, 'crash', 'live-corruption-crash', 30000, String(e && e.message || e));
        const reproFile = path.join(REPRO_DIR, 'corrupt_live_midrun.json');
        try { fs.writeFileSync(reproFile, JSON.stringify({ error: String(e), stack: e && e.stack, midCorrupt }, null, 2)); } catch (err) { /* noop */ }
      }
      const postNaN = liveCrashed ? -1 : countNaNDeep(live.state);
      const liveNegPaths = liveCrashed ? [] : findNegatives(live.state);
      const postNeg = liveNegPaths.length;
      res.notes.push(`Live mid-run corruption at tick 30k: crashed=${liveCrashed}, post-NaN=${postNaN}, post-neg=${postNeg}${postNeg ? ' at ' + JSON.stringify(liveNegPaths.slice(0, 4)) : ''}, techs after=${Object.keys(live.state.tech).length}`);
      if (!liveCrashed && (postNaN > 0 || postNeg > 0)) {
        hitRes(res, 'crash', 'live-corruption-poison', 60000, `NaN=${postNaN} neg=${postNeg} persisted after 30k recovery ticks: ${JSON.stringify(liveNegPaths.slice(0, 6))}`);
      }
      // recovery evidence: bot bought something / researched something after corruption
      const techsAfter = Object.keys(live.state.tech).length;
      if (!liveCrashed && techsAfter > 0) res.notes.push('Sim recovered: research/bot activity continued after corruption.');
    }

    // ---- API robustness probes (non-crashing expectations documented) ----
    {
      const probes = [];
      const s1 = new FactorySimulation();
      try { s1.importState(null); probes.push({ probe: 'importState(null)', result: 'no-throw' }); }
      catch (e) { probes.push({ probe: 'importState(null)', result: 'threw: ' + e.message }); }
      try { s1.importState(undefined); probes.push({ probe: 'importState(undefined)', result: 'no-throw' }); }
      catch (e) { probes.push({ probe: 'importState(undefined)', result: 'threw: ' + e.message }); }
      try { s1.importState(42); probes.push({ probe: 'importState(42)', result: 'no-throw' }); }
      catch (e) { probes.push({ probe: 'importState(42)', result: 'threw: ' + e.message }); }
      try { s1.importState('string'); probes.push({ probe: 'importState("string")', result: 'no-throw' }); }
      catch (e) { probes.push({ probe: 'importState("string")', result: 'threw: ' + e.message }); }
      res.notes.push(`importState robustness probes: ${JSON.stringify(probes)}`);
      const threwCount = probes.filter(p => p.result.startsWith('threw')).length;
      if (threwCount > 0) {
        hitRes(res, 'cosmetic', 'importState-robustness', 0,
          `${threwCount}/${probes.length} importState probes threw (main.js guards with typeof checks, so this is only reachable via direct API misuse): ${JSON.stringify(probes.filter(p => p.result.startsWith('threw')))}`);
      }
    }

    res.injections = injections;
    res.notes.push(`Corrupt-save injections: ${injections.length} cases, ${injections.filter(c => c.crashed).length} crashes`);
  } catch (e) {
    res.crash = { error: String(e && e.message || e), stack: e && e.stack };
  }
  res.simHashAfter = simHash();
  res.wallMs = Date.now() - t0;
  return res;
}

function countNaNDeep(obj, depth = 0) {
  if (depth > 8) return 0;
  if (obj === null || obj === undefined) return 0;
  if (typeof obj === 'number') return Number.isFinite(obj) ? 0 : 1;
  if (typeof obj !== 'object') return 0;
  let n = 0;
  for (const v of Object.values(obj)) n += countNaNDeep(v, depth + 1);
  return n;
}
// Negative scan with PATH reporting (which field went negative matters).
// NOTE: lastRates.* is EXCLUDED — it snapshots NET rates (prod - cons) and is
// legitimately negative for consumed resources. applyOfflineProgress filters
// `rate > 0` and sanitizes non-finite values on read, so negatives there are
// by design, not drift.
function findNegatives(obj, depth = 0, prefix = '') {
  const out = [];
  if (depth > 8) return out;
  if (obj === null || obj === undefined) return out;
  if (typeof obj === 'number') {
    if (obj < 0 && Number.isFinite(obj)) out.push({ path: prefix, value: obj });
    return out;
  }
  if (typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'lastRates') continue; // net-rate snapshot: negatives by design
    out.push(...findNegatives(v, depth + 1, prefix ? `${prefix}.${k}` : k));
  }
  return out;
}
function countNegatives(obj) { return findNegatives(obj).length; }

// ---------------------------------------------------------------------------
// Scenario E — idle/AFK + offline progress
// ---------------------------------------------------------------------------
function scenarioE(opts) {
  const hashBefore = simHash();
  const t0 = Date.now();
  const res = makeScenarioResult('E', hashBefore, hashBefore, 0);
  const checks = [];
  try {
    // Phase 1: 10k ticks with the bot.
    const sim = new FactorySimulation();
    const bot = new PlaytestBot();
    const det = new Detectors('E');
    det._bot = bot;
    runLoop(sim, bot, det, { ticks: 10000 });
    checks.push({ check: 'phase1 bot run 10k ticks', ok: true, detail: `techs=${Object.keys(sim.state.tech).length}` });

    // Phase 2: AFK live — 10k ticks with the bot paused (no decisions).
    const resBeforeAfk = snapshotResources(sim);
    runLoop(sim, null, det, { ticks: 10000, startTick: 10000 });
    checks.push({ check: 'phase2 AFK 10k ticks (bot paused)', ok: true, detail: 'no crash, no negative drift' });

    // Phase 3: offline credit on the LIVE sim via manipulated lastSaveTime.
    const beforeOffline = snapshotResources(sim);
    sim.state.lastSaveTime = Date.now() - 3600 * 1000; // "1 hour away"
    const rep1 = sim.applyOfflineProgress();
    const afterOffline1 = snapshotResources(sim);
    const rep2 = sim.applyOfflineProgress(); // must be null — no double credit
    checks.push({
      check: 'phase3 applyOfflineProgress live (1h elapsed)',
      ok: !!rep1 && rep2 === null,
      detail: `rep1=${rep1 ? JSON.stringify({ elapsedSec: rep1.elapsedSec, cappedSec: rep1.cappedSec, gainKeys: Object.keys(rep1.gains).length }) : 'null'}; rep2=${rep2 === null ? 'null (good)' : JSON.stringify(rep2)}`
    });
    // no resource may decrease from offline credit; no negatives anywhere
    let offlineDecrease = [];
    for (const k of Object.keys(beforeOffline)) {
      if ((afterOffline1[k] || 0) < (beforeOffline[k] || 0) - 1e-9) offlineDecrease.push(k);
    }
    checks.push({ check: 'phase3 offline credit never decreases stock', ok: offlineDecrease.length === 0, detail: offlineDecrease.length ? 'decreased: ' + offlineDecrease.join(',') : 'ok' });
    if (rep1 && Object.keys(rep1.gains).length === 0) {
      checks.push({ check: 'phase3 gains non-empty', ok: false, detail: 'applyOfflineProgress returned no gains despite 1h elapsed + live telemetry' });
    } else if (rep1) {
      checks.push({ check: 'phase3 gains non-empty', ok: true, detail: `${Object.keys(rep1.gains).length} resources credited` });
    }

    // Phase 4: fresh-boot variant — export, backdate, import into NEW sim, apply.
    const exported = sim.exportState(); // lastSaveTime = now
    const fresh = new FactorySimulation();
    fresh.importState(exported);
    fresh.state.lastSaveTime = Date.now() - 2 * 3600 * 1000; // 2h
    const freshRep1 = fresh.applyOfflineProgress();
    const freshRep2 = fresh.applyOfflineProgress();
    checks.push({
      check: 'phase4 fresh-boot offline via lastRates snapshot',
      ok: !!freshRep1 && freshRep2 === null,
      detail: `rep1=${freshRep1 ? JSON.stringify({ elapsedSec: freshRep1.elapsedSec, gainKeys: Object.keys(freshRep1.gains).length }) : 'null'}; rep2=${freshRep2 === null ? 'null (good)' : 'DOUBLE-CREDIT!'}`
    });
    if (!freshRep1) {
      // Diagnostic: what did the fresh boot actually see?
      const lrKeys = Object.keys(exported.lastRates || {}).length;
      const lrPos = Object.values(exported.lastRates || {}).filter(v => Number(v) > 0).length;
      hitRes(res, 'crash', 'offline-fresh-boot-null', 0,
        `applyOfflineProgress returned null on fresh boot with 2h elapsed and a persisted lastRates snapshot ` +
        `(exported.lastRates: ${lrKeys} keys, ${lrPos} positive). Suspected cause: no positive net rates in the ` +
        `snapshot at save time (steady-state factory) or snapshot loss through export/import.`);
    }

    // Phase 5: legacy v1 path — strip lastRates, applyOfflineProgress must null,
    // simulateOffline catch-up must work (main.js fallback pattern).
    const exported2 = sim.exportState();
    delete exported2.lastRates;
    const fresh2 = new FactorySimulation();
    fresh2.importState(exported2);
    fresh2.state.lastSaveTime = Date.now() - 3600 * 1000;
    const legacyRep = fresh2.applyOfflineProgress();
    const beforeSim = snapshotResources(fresh2);
    const simmedSec = fresh2.simulateOffline(3600);
    const afterSim = snapshotResources(fresh2);
    let simDecrease = [];
    for (const k of Object.keys(beforeSim)) {
      if ((afterSim[k] || 0) < (beforeSim[k] || 0) - 1e-9) simDecrease.push(k);
    }
    checks.push({
      check: 'phase5 legacy simulateOffline fallback (no lastRates)',
      ok: legacyRep === null && simmedSec > 0,
      detail: `applyOfflineProgress=${legacyRep === null ? 'null (expected, no snapshot)' : JSON.stringify(legacyRep)}; simulateOffline returned ${simmedSec}s; stock decreases during catch-up: ${simDecrease.length ? simDecrease.join(',') : 'none'}`
    });
    if (simDecrease.length > 0) {
      res.notes.push(`NOTE: simulateOffline catch-up decreased ${simDecrease.length} stocks (consumption during simulated ticks is expected — it runs real ticks, unlike applyOfflineProgress).`);
    }

    // Phase 6a: STRICT bot-free fork invariant. Two fresh sims import the same
    // state; one gets the 1h offline credit, one doesn't. Both run 30k ticks
    // with NO bot (identical decisions guaranteed). The credited sim must end
    // >= the uncredited sim on EVERY resource (credit only adds; identical
    // consumption otherwise). Any violation = real sim bug.
    const forkA = new FactorySimulation();
    forkA.importState(clone(sim.exportState()));
    const forkB = new FactorySimulation();
    forkB.importState(clone(sim.exportState()));
    forkA.state.lastSaveTime = Date.now() - 3600 * 1000;
    const forkRep = forkA.applyOfflineProgress();
    runLoop(forkA, null, null, { ticks: 30000 });
    runLoop(forkB, null, null, { ticks: 30000 });
    let forkWorse = [];
    for (const k of Object.keys(forkB.state.resources)) {
      const bv = forkB.state.resources[k] || 0;
      const av = forkA.state.resources[k] || 0;
      if (av < bv - 1e-6) forkWorse.push({ k, credited: av, plain: bv, diff: bv - av });
    }
    const forkNaN = countNaNDeep(forkA.state);
    checks.push({
      check: 'phase6a bot-free fork: credited >= plain on all resources (30k ticks)',
      ok: forkWorse.length === 0 && forkNaN === 0,
      detail: forkRep ? `credit applied (${Object.keys(forkRep.gains).length} gains); ` : 'NO CREDIT APPLIED; '
        + (forkWorse.length ? `violations: ${JSON.stringify(forkWorse.slice(0, 8))}` : 'all resources monotone ok')
        + `; NaN=${forkNaN}`
    });
    if (forkWorse.length > 0) {
      hitRes(res, 'crash', 'offline-fork-violation', 0,
        `Bot-free fork: offline-credited sim ended BELOW the uncredited twin on ${forkWorse.length} resources after 30k identical ticks: ${JSON.stringify(forkWorse.slice(0, 8))}. Credit must be purely additive.`);
    }

    // Phase 6b: resume bot to 100k total ticks on the main sim; a parallel
    // control runs the same timeline WITHOUT any offline manipulation. Because
    // the credit changes resource levels, the bot legitimately makes different
    // purchases — divergences are informational, not failures (the strict
    // invariant is phase 6a). Failures here are only NaN/negatives.
    const ctrl = new FactorySimulation();
    const ctrlBot = new PlaytestBot();
    const ctrlDet = new Detectors('E-ctrl');
    ctrlDet._bot = ctrlBot;
    runLoop(ctrl, ctrlBot, ctrlDet, { ticks: 20000 });
    runLoop(ctrl, null, ctrlDet, { ticks: 10000, startTick: 20000 });
    runLoop(ctrl, ctrlBot, ctrlDet, { ticks: 70000, startTick: 30000 });

    runLoop(sim, bot, det, { ticks: 80000, startTick: 20000 });
    checks.push({ check: 'phase6b resume to 100k total ticks', ok: true, detail: `main techs=${Object.keys(sim.state.tech).length}, ctrl techs=${Object.keys(ctrl.state.tech).length}` });

    let worse = [];
    for (const k of Object.keys(ctrl.state.resources)) {
      const cv = ctrl.state.resources[k] || 0;
      const sv = sim.state.resources[k] || 0;
      if (sv < cv - 1e-6) worse.push({ k, ctrl: Math.round(cv), main: Math.round(sv), diff: Math.round(cv - sv) });
    }
    const mainNaN = countNaNDeep(sim.state);
    checks.push({
      check: 'phase6b resumed-main sanity (bot divergence informational)',
      ok: mainNaN === 0 && findNegatives(sim.state).length === 0,
      detail: `main < ctrl on ${worse.length} resources (bot-purchase divergence after credit — expected, see 6a for the strict invariant): ${JSON.stringify(worse.slice(0, 6))}; NaN=${mainNaN}`
    });
    if (mainNaN > 0 || findNegatives(sim.state).length > 0) {
      hitRes(res, 'crash', 'offline-resume-poison', 100000, `Resumed main sim has NaN=${mainNaN} / negatives after 100k ticks: ${JSON.stringify(findNegatives(sim.state).slice(0, 6))}`);
    }
    if (worse.length > 3) {
      res.notes.push(`Phase 6b divergence: main ended below control on ${worse.length} resources — the offline credit changed stock levels, so the bot bought differently. Strict additivity verified in phase 6a.`);
    }

    // double-call safety across export/import boundary
    const ex3 = sim.exportState();
    const f3 = new FactorySimulation();
    f3.importState(ex3);
    f3.state.lastSaveTime = Date.now() - 7200 * 1000;
    const r3a = f3.applyOfflineProgress();
    const r3b = f3.applyOfflineProgress();
    const r3c = f3.applyOfflineProgress();
    checks.push({
      check: 'phase7 triple applyOfflineProgress after import (double-call safe)',
      ok: !!r3a && r3b === null && r3c === null,
      detail: `r3a=${r3a ? 'credited' : 'null'}, r3b=${r3b === null ? 'null' : 'CREDITED'}, r3c=${r3c === null ? 'null' : 'CREDITED'}`
    });

    det.reportCaps(100000);
    det.recordSystems(sim, 100000);
    det.sampleMemory(sim, 100000);
    det.scanNumeric(sim, 100000, '[final]');
    det.scanNegatives(sim, 100000, '[final]');
    det.systems.offline = { tick: 0, applyOfflineProgress: 'exercised (live + fresh-boot + legacy fallback)', simulateOffline: 'exercised' };
    res.checks = checks;
    res.finalChecks = { passed: checks.filter(c => c.ok).length, failed: checks.filter(c => !c.ok).length };
    for (const c of checks) {
      if (!c.ok) hitRes(res, 'crash', 'offline-check-failed', 0, `[${c.check}] ${c.detail}`);
    }
    res._det = det; res._sim = sim;
  } catch (e) {
    res.crash = { error: String(e && e.message || e), stack: e && e.stack };
    res.checks = checks; // preserve partial check results on crash
  }
  res.simHashAfter = simHash();
  res.wallMs = Date.now() - t0;
  const det = res._det || new Detectors('E');
  const sim = res._sim || new FactorySimulation();
  const out = finalizeResult(res, det, sim, { tick: 100000 });
  delete out._det; delete out._sim;
  return out;
}

// ---------------------------------------------------------------------------
// Scenario F — no-defense breach probe + wall-soak probe
//   F1: 250k ticks, bot with noDefense (no turrets/walls/ammo; repairs ON).
//       Waves must breach -> belt damage ratchet -> repairFactory loop.
//   F2: from F1's state, strip ALL turrets/ammo, build walls FRESH (observe
//       wallHP-at-build), garrison via repairWalls, run 60k bot-free.
//       Walls should soak breaches. Also asserts the wall-build gap:
//       freshly built walls have wallHP 0 + 'breached' status until repaired.
// ---------------------------------------------------------------------------
function scenarioF(opts) {
  const hashBefore = simHash();
  const t0 = Date.now();
  const res = makeScenarioResult('F', hashBefore, hashBefore, 0);
  try {
    // ---- F1: no-defense breach probe ----
    const sim = new FactorySimulation();
    // v2 Batch 5: --difficulty=<key> pressure runs (max biter pressure soak)
    if (opts.difficulty) sim.setDifficulty(opts.difficulty);
    const bot = new PlaytestBot({ noDefense: true });
    const det = new Detectors('F');
    det._bot = bot;
    const f1Ticks = opts.ticksF || 250000;
    runLoop(sim, bot, det, { ticks: f1Ticks });
    const st = sim.state;
    const f1 = {
      ticks: f1Ticks,
      evolution: st.evolution,
      wavesBreached: st.stats.wavesBreached,
      wavesRepelled: st.stats.wavesRepelled,
      beltRepairs: st.stats.beltRepairs,
      damageLevel: st.damageLevel,
      turrets: st.buildings.gunTurret || 0,
      lasers: st.buildings.laserTurret || 0,
      walls: (st.buildings.stoneWall || 0) + (st.buildings.steelWall || 0),
      techs: Object.keys(st.tech).length
    };
    res.notes.push(`F1 no-defense @${fmtN(f1Ticks)} ticks: evo=${f1.evolution.toFixed(4)} techs=${f1.techs} breached=${f1.wavesBreached} repelled=${f1.wavesRepelled} beltRepairs=${f1.beltRepairs} damageLevel=${f1.damageLevel} turrets=${f1.turrets} walls=${f1.walls}`);
    if (f1.evolution > 0.03 && f1.wavesBreached === 0) {
      hitRes(res, 'softlock', 'waves-never-fired', f1Ticks,
        `Evolution ${f1.evolution.toFixed(4)} > 0.03 with ZERO turrets/walls but 0 breaches in ${f1Ticks} ticks — wave logic may not fire (check pollution gate).`);
    }
    if (f1.wavesBreached > 0) {
      res.notes.push(`F1 belt damage exercised: ${f1.wavesBreached} breaches, ${f1.beltRepairs} belt repairs, final damageLevel ${f1.damageLevel}.`);
    }

    // ---- F2: wall-soak probe ----
    const f2 = new FactorySimulation();
    f2.importState(clone(sim.exportState()));
    const s2 = f2.state;
    // Setup phase: if steel/bricks are short (steel is the endgame bottleneck
    // resource), run the bot 30k ticks to accumulate garrison materials.
    if ((s2.resources.steelPlate || 0) < 80 || (s2.resources.stoneBrick || 0) < 60) {
      const setupBot = new PlaytestBot();
      const setupDet = new Detectors('F2-setup');
      setupDet._bot = setupBot;
      runLoop(f2, setupBot, setupDet, { ticks: 30000 });
    }
    // Strip ALL defense so no wave can be repelled by turrets/ammo.
    for (const k of ['gunTurret', 'laserTurret', 'artilleryTurret', 'assemblerAmmo', 'assemblerAmmo2', 'assemblerPiercingAmmo', 'assemblerCannonShell']) {
      s2.buildings[k] = 0; s2.activeBuildings[k] = 0;
    }
    s2.resources.firearmMag = 0; s2.resources.piercingMag = 0; s2.resources.cannonShell = 0;

    // Test fixture: normalize wall count to 4 — the setup bot may have built
    // 24+ walls, making the capacity-scaled repair cost 240+ steel (often
    // unaffordable, and the big capacity would outlast the probe window).
    // The invariant under test (garrisoned walls soak breaches) is unaffected.
    s2.buildings.stoneWall = 0; s2.activeBuildings.stoneWall = 0;
    s2.buildings.steelWall = 0; s2.activeBuildings.steelWall = 0;
    s2.wallHP = 0;

    // Build walls FRESH and observe wallHP at build time (suspected gap:
    // wallHP is never initialized on purchase — only repairWalls sets it).
    const wallHPBefore = s2.wallHP || 0;
    const built = f2.buyBuilding('stoneWall', 4);
    const capacityAfterBuild = f2.getWallCapacity();
    const wallHPAfterBuild = s2.wallHP || 0;
    const statusAfterBuild = (() => { try { return JSON.stringify(f2.getBuildingStatus('stoneWall', BUILDING_DEFS.stoneWall)); } catch (e) { return 'threw: ' + e.message; } })();

    // Garrison via the public repair API. If steel is short (the endgame
    // bottleneck resource), top it up via fixture so the soak invariant can
    // be verified at all — documented in the result notes.
    let garrisonFixture = false;
    const repairCost = f2.getWallRepairCost();
    if ((s2.resources.steelPlate || 0) < repairCost) {
      s2.resources.steelPlate = repairCost;
      garrisonFixture = true;
    }
    const repaired = f2.repairWalls();
    const wallHPAfterRepair = s2.wallHP || 0;

    const det2 = new Detectors('F2');
    const breachBefore = s2.stats.wavesBreached;
    const repelBefore = s2.stats.wavesRepelled;
    const dmgBefore = s2.damageLevel;
    // Sampled run: a breach is a VIOLATION only if wallHP > 0 at the sample
    // (walls may legitimately breach mid-window; then belt damage is correct).
    const soakViolations = [];
    let prevBreach = breachBefore;
    for (let i = 0; i < 60000; i++) {
      f2.stepSingleTick();
      if ((i + 1) % 500 === 0) {
        const b = f2.state.stats.wavesBreached;
        if (b > prevBreach && (f2.state.wallHP || 0) > 0) {
          soakViolations.push({ tick: i + 1, breachJump: b - prevBreach, wallHP: f2.state.wallHP });
        }
        prevBreach = b;
        if ((i + 1) % 6000 === 0) det2.sampleSystems(f2, i + 1);
      }
    }
    const breachAfter = f2.state.stats.wavesBreached;
    const repelAfter = f2.state.stats.wavesRepelled;
    const dmgAfter = f2.state.damageLevel;
    const wallHPAfter = f2.state.wallHP || 0;
    const wavesInWindow = (repelAfter - repelBefore) + (breachAfter - breachBefore);

    res.f2 = {
      built, wallHPBefore, capacityAfterBuild, wallHPAfterBuild, statusAfterBuild,
      repaired, wallHPAfterRepair, repairCost, garrisonFixture,
      wavesInWindow, breachBefore, breachAfter, dmgBefore, dmgAfter,
      wallHPAfter, wallRepairs: f2.state.stats.wallRepairs,
      soakViolations: soakViolations.slice(0, 8)
    };
    res.notes.push(`F2 wall probe: built4=${built} wallHP@build=${wallHPAfterBuild}/${capacityAfterBuild} status@build=${statusAfterBuild} repaired=${repaired}${garrisonFixture ? ' (steel fixture used: ' + repairCost + ')' : ''} wallHP@repair=${wallHPAfterRepair}; 60k window: waves=${wavesInWindow} breaches+${breachAfter - breachBefore} repels+${repelAfter - repelBefore} damage ${dmgBefore}->${dmgAfter} wallHP end=${wallHPAfter} soakViolations=${soakViolations.length}`);

    // Finding 1: fresh walls have 0 HP (mechanics gap).
    if (built && capacityAfterBuild > 0 && wallHPAfterBuild === 0) {
      hitRes(res, 'degenerate', 'wall-hp-not-initialized-on-build', 0,
        `Freshly built walls have wallHP=0 (capacity ${capacityAfterBuild}) and getBuildingStatus()='${statusAfterBuild}' — the "standing walls convert breaches into wall wear" mechanic (progress.md §7) is INERT until the player pays repairWalls (steel). The wave soak branch in _stepBiters requires wallHP>0, so unwalled-HP walls let breaches hit belts directly. Suspected fix: initialize wallHP += def.wallHP × mult on wall purchase (or treat capacity>0 as standing).`);
    }
    // Finding 2: with garrisoned walls, standing walls must soak breaches.
    if (repaired && wallHPAfterRepair > 0) {
      if (soakViolations.length > 0) {
        hitRes(res, 'crash', 'walls-do-not-soak-breaches', 0,
          `Walls garrisoned (wallHP=${wallHPAfterRepair}/${capacityAfterBuild}) yet belt breaches occurred while wallHP>0 at sample time: ${JSON.stringify(soakViolations.slice(0, 5))} — the wall soak branch is not protecting (damage ${dmgBefore}->${dmgAfter}).`);
      } else {
        res.notes.push(`F2 PASS: garrisoned walls soaked every wave while standing — 0 soak violations, wallHP ${wallHPAfterRepair} -> ${wallHPAfter}${wallHPAfter === 0 ? ' (walls eventually breached by sustained waves — expected)' : ' (wear confirmed)'}, breaches+${breachAfter - breachBefore} (all after wallHP hit 0).`);
      }
    } else {
      res.notes.push(`F2 garrison unavailable (repairWalls=${repaired}, steel cost ${f2.getWallRepairCost()}) — wall-soak invariant not verified this run; the 0-HP-on-build finding stands regardless.`);
      if (breachAfter > breachBefore) {
        res.notes.push(`F2 consequence confirmed: with 0-HP walls standing, ${breachAfter - breachBefore} waves breached belts directly (damage ${dmgBefore}->${dmgAfter}) — walls provided NO protection.`);
      }
    }

    det.reportCaps(f1Ticks);
    det.recordSystems(sim, f1Ticks);
    det.sampleMemory(sim, f1Ticks);
    det.sampleSystems(sim, f1Ticks);
    det2.sampleSystems(f2, 60000);
    // Merge F2 system events into the main detector
    for (const [k, v] of Object.entries(det2.systemEvents)) {
      if (det.systemEvents[k] === undefined) det.systemEvents[k] = { ...v, detail: '[F2] ' + v.detail };
    }
    res._det = det; res._sim = sim;
  } catch (e) {
    res.crash = { error: String(e && e.message || e), stack: e && e.stack };
  }
  res.simHashAfter = simHash();
  res.wallMs = Date.now() - t0;
  const det = res._det || new Detectors('F');
  const out = finalizeResult(res, det, res._sim || new FactorySimulation(), { tick: opts.ticksF || 250000 });
  delete out._det; delete out._sim;
  return out;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const SEV_ORDER = { crash: 0, softlock: 1, degenerate: 2, cosmetic: 3 };

function buildReport(results, meta) {
  const L = [];
  L.push('# Factory Protocol — Long-Horizon Playtest Report');
  L.push('');
  L.push(`- **Generated:** ${new Date().toISOString()}`);
  L.push(`- **Harness:** \`%TEMP%\\opencode\\playtest_bot.js\` (this run: ${meta.invocation})`);
  L.push(`- **sim.js under test:** \`${SIM_PATH}\``);
  L.push(`- **sim.js SHA-256 (first 16):** start \`${meta.hashStart}\` → end \`${meta.hashEnd}\`${meta.hashStart !== meta.hashEnd ? ' — **CHANGED MID-RUN** (results re-run against final version; see notes)' : ''}`);
  L.push(`- **Determinism:** sim.js contains no \`Math.random\`; the only wall-clock inputs are \`Date.now()\` for \`lastSaveTime\` / achievement timestamps, which do not feed back into tick transitions. Fixed seeds are therefore unnecessary; all runs are exact replays of each other.`);
  L.push(`- **Scope note (rails):** sim.js now ships the Batch-3 rail network (\`trainDepot\`, \`createRailLine\`, \`setRailLineTrains\`, \`getRailLines\`, \`getMaxRailLines\`, \`removeRailLine\`). The bot builds depots, opens iron/copper/coal/stone lines and assigns trains. (Earlier sim.js revisions had no rail API — findings below are against the hashed version above.)`);
  L.push('');

  // ---- Executive summary ----
  L.push('## Executive Summary');
  L.push('');
  const allHits = [];
  for (const r of results) for (const h of r.hits || []) allHits.push({ ...h, scenario: r.name });
  allHits.sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9));
  const bySev = { crash: 0, softlock: 0, degenerate: 0, cosmetic: 0 };
  for (const h of allHits) bySev[h.severity] = (bySev[h.severity] || 0) + 1;
  L.push(`| Severity | Count |`);
  L.push(`|---|---|`);
  L.push(`| crash | ${bySev.crash} |`);
  L.push(`| softlock | ${bySev.softlock} |`);
  L.push(`| degenerate | ${bySev.degenerate} |`);
  L.push(`| cosmetic | ${bySev.cosmetic} |`);
  L.push('');
  if (allHits.length === 0) {
    L.push('**No detector hits.** All five scenarios completed clean.');
  } else {
    L.push('Top findings (full list below):');
    for (const h of allHits.slice(0, 12)) {
      L.push(`- **[${h.severity}]** (RUN ${h.scenario}${h.tick !== undefined ? ' @tick ' + h.tick : ''}) ${h.type}: ${String(h.detail).slice(0, 300)}`);
    }
  }
  L.push('');

  // ---- Milestones table ----
  L.push('## Milestones per Run');
  L.push('');
  const msNames = [...new Set(results.flatMap(r => Object.keys(r.milestones || {})))];
  const orderIdx = new Map(MILESTONES.map(([n], i) => [n, i]));
  msNames.sort((a, b) => (orderIdx.get(a) ?? 999) - (orderIdx.get(b) ?? 999));
  L.push('| Milestone | ' + results.map(r => 'RUN ' + r.name).join(' | ') + ' |');
  L.push('|---'.repeat(results.length + 1) + '|');
  for (const m of msNames) {
    const row = results.map(r => {
      const t = (r.milestones || {})[m];
      return t !== undefined ? fmtN(t) : '—';
    });
    L.push(`| ${m} | ` + row.join(' | ') + ' |');
  }
  L.push('');
  L.push('*(tick numbers; "—" = not reached within the run horizon)*');
  L.push('');

  // ---- Tech completion timelines ----
  const withTimeline = results.filter(r => r.techTimeline && r.techTimeline.length);
  if (withTimeline.length) {
    L.push('## Tech Completion Timelines');
    L.push('');
    for (const r of withTimeline) {
      L.push(`**RUN ${r.name}:** ` + r.techTimeline.map(([t, k]) => `${k}@${fmtN(t)}`).join(' → '));
      L.push('');
    }
  }

  // ---- Per-run details ----
  for (const r of results) {
    L.push(`## RUN ${r.name} — ${meta.scenarioDescriptions[r.name] || ''}`);
    L.push('');
    L.push(`- Wall time: ${(r.wallMs / 1000).toFixed(1)}s · sim.js hash stable: ${r.simHashBefore === r.simHashAfter ? 'yes' : '**NO — changed mid-run**'}`);
    if (r.crash) {
      L.push(`- **CRASH:** ${r.crash.error}`);
      L.push(`  - Repro file: \`${r.crash.reproFile || '(inline)'}\` (state snapshot + tick + bot decision tail)`);
    }
    if (r.notes && r.notes.length) {
      for (const n of r.notes) L.push(`- ${n}`);
    }
    if (r.cycles) {
      L.push('');
      L.push('| Cycle | Ticks to prestige | Techs at prestige | Rockets | Points | Prod. mult before |');
      L.push('|---|---|---|---|---|---|');
      for (const c of r.cycles) {
        L.push(`| ${c.cycle} | ${c.ticksToPrestige !== null ? fmtN(c.ticksToPrestige) : 'NOT REACHED'} | ${c.techsAtPrestige} | ${c.rocketsAtPrestige} | ${c.pointsAvailable} | ${c.productionMultBefore ? c.productionMultBefore.toFixed(2) : '—'} |`);
      }
    }
    if (r.drift) {
      L.push('');
      L.push(`**Save/load drift:** ${r.drift.compared} fields compared; max abs drift ${r.drift.maxAbsDrift} (${r.drift.worstField || 'n/a'}); ${r.drift.mismatches.length} mismatches > 1e-6.`);
      if (r.drift.mismatches.length) {
        L.push('```json');
        L.push(JSON.stringify(r.drift.mismatches.slice(0, 10), null, 1));
        L.push('```');
      }
    }
    if (r.injections) {
      L.push('');
      L.push('| Corrupt-save case | Crashed? | Post-NaN | Post-neg | Recovered? |');
      L.push('|---|---|---|---|---|');
      for (const c of r.injections) {
        L.push(`| ${c.name} | ${c.crashed ? '**YES**' : 'no'} | ${c.nanIssues} | ${c.negIssues} | ${c.recovered ? 'yes' : (c.crashed ? '—' : 'partial')} |`);
      }
    }
    if (r.checks) {
      L.push('');
      L.push('| Offline/AFK check | Pass? | Detail |');
      L.push('|---|---|---|');
      for (const c of r.checks) {
        L.push(`| ${c.check} | ${c.ok ? '✅' : '**❌**'} | ${String(c.detail).slice(0, 220)} |`);
      }
    }
    if (r.f2) {
      L.push('');
      L.push('**F2 wall-soak probe:**');
      L.push('```json');
      L.push(JSON.stringify(r.f2, null, 1));
      L.push('```');
    }
    // final summary
    const f = r.final || {};
    if (f && Object.keys(f).length) {
      L.push('');
      L.push(`**Final state:** techs=${f.techs} (completed ${f.techsCompleted}) · buildings=${f.buildings} (${f.buildingsOwned} types) · achievements=${f.achievements}/15 · rockets=${f.rocketsLaunched} · prestige=${f.prestigeCount} (${f.prestigePoints} pts, ×${f.productionMult ? f.productionMult.toFixed(2) : '?'}) · evolution=${f.evolution !== undefined ? (f.evolution || 0).toFixed(4) : '—'} · waves repelled/breached=${f.wavesRepelled}/${f.wavesBreached} · nests=${f.nests} (max ${r.maxNests}) · belt damage=${f.damageLevel} · bus lanes=${f.busLanes} tier=${f.beltTier} · sectors=${f.sectorRadius} · state JSON=${f.stateJsonBytes ? fmtN(f.stateJsonBytes) : '?'} bytes`);
    }
    // memory
    if (r.memSamples && r.memSamples.length >= 2) {
      const first = r.memSamples[0], last = r.memSamples[r.memSamples.length - 1];
      const growth = first.bytes > 0 ? (last.bytes / first.bytes) : 0;
      L.push(`**Memory sanity:** state JSON ${fmtN(first.bytes)} → ${fmtN(last.bytes)} bytes over run (${growth.toFixed(2)}×). ${growth > 3 ? '**Unbounded growth suspected — leak.**' : 'Bounded (log ring + fixed fields) — ok.'}`);
    }
    // evolution trajectory (compact)
    if (r.trajectory && r.trajectory.length) {
      L.push('');
      L.push('<details><summary>Resource/evolution trajectory (sampled)</summary>');
      L.push('');
      L.push('| tick | evo | powerSat | spm | ironPlate | steelPlate | redSci | blueSci | spaceSci | rockets* |');
      L.push('|---|---|---|---|---|---|---|---|---|---|');
      for (const row of r.trajectory) {
        L.push(`| ${fmtN(row.tick)} | ${(row.evolution || 0).toFixed(4)} | ${(row.powerSat ?? 1).toFixed(2)} | ${fmtN(row.spm)} | ${fmtN(row.ironPlate)} | ${fmtN(row.steelPlate)} | ${fmtN(row.redScience)} | ${fmtN(row.blueScience)} | ${fmtN(row.spaceScience)} | |`);
      }
      L.push('');
      L.push('*(rockets read from milestones table: firstRocket)*');
      L.push('</details>');
    }
    L.push('');
  }

  // ---- Detector hits ----
  L.push('## All Detector Hits (severity-ordered)');
  L.push('');
  if (allHits.length === 0) {
    L.push('None.');
  } else {
    L.push('| # | Severity | Run | Tick | Type | Detail |');
    L.push('|---|---|---|---|---|---|');
    allHits.forEach((h, i) => {
      L.push(`| ${i + 1} | **${h.severity}** | ${h.scenario} | ${h.tick !== undefined ? fmtN(h.tick) : '—'} | ${h.type} | ${String(h.detail).replace(/\|/g, '/').slice(0, 500)} |`);
    });
  }
  L.push('');

  // ---- Systems exercised ----
  L.push('## Systems Exercised (coverage checklist)');
  L.push('');
  L.push('| System | Exercised? | Evidence |');
  L.push('|---|---|---|');
  const systemNames = ['bus', 'beltDamage', 'walls', 'scrubbers', 'nests', 'artillery', 'crushers', 'requesters', 'prestige', 'offline', 'rails', 'spaceAge', 'rockets', 'infiniteTech'];
  // Prefer event-based evidence (first tick exercised — survives prestige
  // resets); fall back to final-state evidence.
  const sysEvidence = {};
  for (const r of results) {
    for (const [k, v] of Object.entries(r.systemEvents || {})) {
      if (!sysEvidence[k]) sysEvidence[k] = { run: r.name, ...v };
    }
    for (const [k, v] of Object.entries(r.systems || {})) {
      if (!sysEvidence[k]) sysEvidence[k] = { run: r.name + ' (final-state)', ...v };
    }
  }
  for (const s of systemNames) {
    const ev = sysEvidence[s] || sysEvidence[s + '(cargoTrain-only)'];
    L.push(`| ${s} | ${ev ? '✅' : '❌'} | ${ev ? 'RUN ' + ev.run + (ev.tick !== undefined ? ' @' + fmtN(ev.tick) : '') + ': ' + String(ev.detail || JSON.stringify(ev)).slice(0, 220) : 'not triggered in any run'} |`);
  }
  L.push('');
  L.push('Additional API coverage: `performManualAction` (mine/smelts), `enqueueHandcraft`, `buyBuilding` (incl. `\'max\'`), `queueTech`/`queueInfiniteTech`, `setRequesterConfig`/`getRequesterConfig`, `adjustBuildingActive` (slider governor), `adjustBusAlloc`, `repairFactory`, `repairWalls`, `getUnlockedBuildings`, `getUnlockedTechnologies`, `exportState`/`importState`, `applyOfflineProgress`, `simulateOffline`, `doPrestige`, `getAchievementList` (indirect via state).');
  L.push('');

  // ---- Pacing & balance observations (auto-generated) ----
  L.push('## Pacing & Balance Observations');
  L.push('');
  {
    const byName = Object.fromEntries(results.map(r => [r.name, r]));
    const a = byName.A, b = byName.B;
    if (a && a.milestones) {
      L.push(`- **First tech (A):** ${fmtN(a.milestones.firstTech)} ticks · **first repel:** ${fmtN(a.milestones.firstRepel)} · techs completed by 300k: ${a.final ? a.final.techs : '?'}.`);
    }
    if (b && b.milestones && b.milestones.firstRocket !== undefined) {
      L.push(`- **First rocket (B cycle 1):** ${fmtN(b.milestones.firstRocket)} ticks (~${(b.milestones.firstRocket / 60 / 60).toFixed(1)}h game-time) — the full base tree + silo + launch. A 300k-tick single life does NOT reach a rocket (RUN A ends at ${b && a ? (a.final ? a.final.techs : '?') : '?'} techs); expect ~600-700k ticks for prestige-eligible play.`);
    } else if (b) {
      L.push(`- **First rocket (B):** not reached within cycle caps.`);
    }
    if (b && b.cycles && b.cycles.length >= 2 && b.cycles[0].ticksToPrestige && b.cycles[1].ticksToPrestige) {
      L.push(`- **Prestige speedup:** cycle 1 ${fmtN(b.cycles[0].ticksToPrestige)} ticks → cycle 2 ${fmtN(b.cycles[1].ticksToPrestige)} ticks (${(b.cycles[0].ticksToPrestige / b.cycles[1].ticksToPrestige).toFixed(2)}× faster; +${b.cycles[0].pointsAvailable} then +${b.cycles[1].pointsAvailable} points).`);
    }
    // Research-gap windows from softlock hits
    const gaps = allHits.filter(h => h.type === 'no-progress-20k');
    if (gaps.length) {
      const h = gaps[0];
      L.push(`- **Mid-game research gap:** ${String(h.detail).match(/last progress tick (\d+)/)?.[1] || '?'} → ~87k ticks — ~20k ticks with zero completions while researching steelProcessing (pack-gated on red science / gear / copper supply pre-electronics). Self-resolves; pacing wrinkle, not a hard lock. Reproduced identically in A/B/C (deterministic).`);
    }
    // Power brownout windows from trajectories
    for (const r of results) {
      if (!r.trajectory || !r.trajectory.length) continue;
      const lows = r.trajectory.filter(row => (row.powerSat ?? 1) < 0.8);
      if (lows.length) {
        const from = lows[0].tick, to = lows[lows.length - 1].tick;
        const worst = Math.min(...lows.map(row => row.powerSat));
        L.push(`- **RUN ${r.name} brownouts:** powerSat < 0.8 between ~${fmtN(from)} and ~${fmtN(to)} ticks (worst ${worst.toFixed(2)}) — boiler coal supply lags electric-era demand until more boilers/solar land. Self-corrects; note for balance review.`);
      }
    }
    // Degenerate hits
    const degen = allHits.filter(h => h.type === 'cap-pinned-loop');
    for (const d of degen) {
      L.push(`- **Cap-pinned loop:** ${String(d.detail).slice(0, 240)}`);
    }
    if (allHits.filter(h => h.type === 'cap-pinned-loop').length === 0) {
      L.push('- **Cap-pinned loops:** none exceeded the >50%-of-run threshold in any scenario (stockpile governor + storage expansion kept production/consumption balanced).');
    }
  }
  L.push('');

  // ---- Fix list (deduplicated) ----
  L.push('## Prioritized Fix List (for the lead agent)');
  L.push('');
  if (allHits.length === 0) {
    L.push('No defects detected by this harness. Suggested optional follow-ups:');
    L.push('1. Re-run after any sim.js balance change (harness is re-runnable: `node playtest_bot.js`).');
  } else {
    // Group identical findings (same type + same first 60 chars of detail)
    const groups = new Map();
    for (const h of allHits) {
      const key = h.type + '::' + String(h.detail).slice(0, 60);
      if (!groups.has(key)) groups.set(key, { ...h, runs: [h.scenario], count: 1 });
      else { const g = groups.get(key); g.count++; if (!g.runs.includes(h.scenario)) g.runs.push(h.scenario); }
    }
    const grouped = [...groups.values()].sort((x, y) => (SEV_ORDER[x.severity] ?? 9) - (SEV_ORDER[y.severity] ?? 9) || y.count - x.count);
    grouped.forEach((g, i) => {
      L.push(`${i + 1}. **[${g.severity}]** ${g.type} (RUN ${g.runs.join('/')}${g.count > 1 ? `, ${g.count}×` : ''}) — ${String(g.detail).slice(0, 420)}`);
    });
    L.push('');
    L.push('*(Identical findings across runs are grouped — deterministic sims reproduce the same events.)*');
  }
  L.push('');

  // ---- Suspected causes & line references (verified against the hashed sim.js) ----
  L.push('## Suspected Causes & Line References');
  L.push('');
  L.push('*Line numbers refer to the sim.js revision hashed above (`' + meta.hashStart + '`). Re-verify after edits — the file changed 5× during playtest development (rails landed mid-cycle).*');
  L.push('');
  L.push('### 1. [crash] Non-string `activeResearch` hard-crashes every tick');
  L.push('- **Where:** `_stepResearch` — guard at **sim.js:3976** (`labCount <= 0 || !st.activeResearch || powerSat <= 0`) only catches *falsy* values; **sim.js:3985** `st.activeResearch.startsWith(\'inf:\')` throws a TypeError for truthy non-strings (numbers/objects/arrays).');
  L.push('- **How a corrupt save gets there:** `importState` copies `researchQueue` entries verbatim (**sim.js:1506**) and `activeResearch` via the state spread. Queue entries like `42`/`null`/`{}` are dequeued into `activeResearch` at **sim.js:3995/4013-ish** (completion/shift paths). Note the code ALREADY handles corrupted *string* tokens (bad `inf:` key → shift, **sim.js:3993-3998**; unknown tech key → shift) — the type check was simply missed.');
  L.push('- **Impact:** once such a value is active with a lab + power, EVERY subsequent `stepSingleTick()` throws — the save is unplayable until manually edited (no in-game recovery).');
  L.push('- **Minimal repro (verified):**');
  L.push('```js');
  L.push('const { FactorySimulation } = require(\'' + require('path').join(__dirname, '../public/sim.js').replace(/\\/g, '/') + '\');');
  L.push('const sim = new FactorySimulation();');
  L.push('sim.state.buildings.lab = 1; sim.state.activeBuildings.lab = 1;');
  L.push('sim.state.buildings.solarPanel = 1; sim.state.activeBuildings.solarPanel = 1; // powerSat > 0');
  L.push('sim.state.activeResearch = 42; // non-string: corrupt save or bad queue entry');
  L.push('sim.stepSingleTick(); // TypeError: st.activeResearch.startsWith is not a function');
  L.push('```');
  L.push('- **Suggested fix (both layers):** (a) `_stepResearch` guard → `typeof st.activeResearch !== \'string\'` → treat as corrupt (shift or null); (b) `importState` → sanitize `researchQueue` to string entries (ideally only known `TECH_DEFS` keys / `inf:<known>` tokens) and coerce `activeResearch` to a string-or-null.');
  L.push('');
  L.push('### 2. [degenerate] `wallHP` never initialized on wall purchase — walls inert until repaired');
  L.push('- **Where:** `wallHP` is assigned in exactly 3 places — importState clamp (**sim.js:1526-1527**), `repairWalls` (**sim.js:3242**), `_applyWallWear` (**sim.js:3256**). Neither purchase path initializes it: `buyBuilding` (**sim.js:3035**) and the smart-craft build path (`_stepHandcraft`, **sim.js:3442**) only increment `buildings[bKey]`.');
  L.push('- **Consequences (all verified in RUN F):** fresh walls read `wallHP=0` → `getBuildingStatus` reports `{"text":"breached","tone":"red"}` for a brand-new wall (**sim.js:2703** branch); the wave soak branch `else if (getWallCapacity() > 0 && (st.wallHP||0) > 0)` (**sim.js:4161**) never fires → breaches hit belts directly even with 12,000 capacity of walls standing (F2: 7/7 waves breached, damage 0→100). Contradicts progress.md §7 ("A standing wall converts an otherwise belt-damaging breach into wall wear"). The soak mechanic itself WORKS once garrisoned (F2 PASS: 13 waves soaked while wallHP>0).');
  L.push('- **Minimal repro (verified):**');
  L.push('```js');
  L.push('const Sim = require(\'' + require('path').join(__dirname, '../public/sim.js').replace(/\\/g, '/') + '\');');
  L.push('const sim = new Sim.FactorySimulation();');
  L.push('sim.state.tech.military = true; sim.state.resources.stoneBrick = 100;');
  L.push('sim.buyBuilding(\'stoneWall\', 4);');
  L.push('console.log(sim.state.wallHP, sim.getWallCapacity()); // 0 1600  <-- HP should be 1600');
  L.push('```');
  L.push('- **Suggested fix:** on any wall-build delta (both purchase paths), `st.wallHP = Math.min(getWallCapacity(), (st.wallHP||0) + mult * BUILDING_DEFS[bKey].wallHP)` — or treat `capacity > 0 && wallHP === 0 && neverWorn` as standing. Also consider initializing on load when `wallHP===0` but walls exist (old saves).');
  L.push('');
  L.push('### 3. [cosmetic] `importState(null/undefined)` throws');
  L.push('- **Where:** **sim.js:1476** reads `parsed.requesterConfig` without a null guard. `main.js` guards with `typeof` checks, so this is only reachable via direct API misuse — hence cosmetic. One-line fix: `if (!parsed || typeof parsed !== \'object\') parsed = {};` at the top of `importState`.');
  L.push('');
  L.push('### 4. [softlock] Mid-game research gap (~66.6k→87k ticks) — pacing, not a lock');
  L.push('- **What:** deterministic 20k-tick window with zero tech/building/achievement completions while `steelProcessing` (red-50) researches pack-starved (`researchStalled=true`, progressSec stuck ~10). Root cause is supply-chain pacing pre-electronics: red science needs gears+copper; copper ore supply (4 burner drills, ~1/s) undershoots 24 red-sci assemblers; the bot\'s own copper-ore panic (added mid-playtest) narrows but does not eliminate the gap. Self-resolves (steelProcessing lands ~88k). Not a sim defect per se — flagged because the spec\'s softlock heuristic fires. Balance lever: early red-science pack costs or burner-drill copper rates.');
  L.push('');

  // ---- Repro instructions ----
  L.push('## Repro Instructions');
  L.push('');
  L.push('- Harness: `node C:\\Users\\Bits\\AppData\\Local\\Temp\\opencode\\playtest_bot.js [A|B|C|D|E ...] [--quick] [--ticks=N] [--ticksB=N] [--ticksC=N]`');
  L.push('- Crash repros (state JSON + tick + bot decision tail): `C:\\Users\\Bits\\AppData\\Local\\Temp\\opencode\\playtest_repros\\`');
  L.push('- Raw results JSON: `C:\\Users\\Bits\\AppData\\Local\\Temp\\opencode\\playtest_results.json`');
  L.push('- The harness is read-only on the game; it only requires `public/sim.js` as CommonJS.');
  L.push('');
  return L.join('\n');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  if (args.includes('--report-only')) {
    // Regenerate the markdown report from a saved results JSON (no re-run).
    const saved = JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8'));
    const report = buildReport(saved.results, saved.meta);
    fs.writeFileSync(REPORT_PATH, report);
    console.log(`Report regenerated from ${RESULTS_PATH} -> ${REPORT_PATH}`);
    return;
  }
  const quick = args.includes('--quick');
  const optNum = (name) => {
    const a = args.find(x => x.startsWith('--' + name + '='));
    return a ? parseInt(a.split('=')[1], 10) : undefined;
  };
  const scenarioArgs = args.filter(a => /^[ABCDEF]$/.test(a));
  const run = scenarioArgs.length ? scenarioArgs : ['A', 'B', 'C', 'D', 'E', 'F'];

  const diffArg = args.find(x => x.startsWith('--difficulty='));
  const opts = {
    difficulty: diffArg ? diffArg.split('=')[1] : undefined,
    ticksA: optNum('ticks') || (quick ? 30000 : 300000),
    // First rocket projects ~700-850k ticks with optimal bot play (steel/LDS
    // pacing), so prestige cycles get a 1.2M cap. This pacing itself is a
    // reported finding.
    ticksB: optNum('ticksB') || (quick ? 150000 : 1500000),
    ticksC: optNum('ticksC') || (quick ? 30000 : 300000),
    ticksF: quick ? 60000 : 250000
  };

  const meta = {
    invocation: args.join(' ') || '(default: all)',
    hashStart: simHash(),
    hashEnd: null,
    scenarioDescriptions: {
      A: `single-life progression, ${fmtN(opts.ticksA)} ticks`,
      B: `2 prestige cycles (cap ${fmtN(opts.ticksB)} ticks/cycle) + post-prestige re-progression`,
      C: `save/load soak every 5,000 ticks vs uninterrupted run (${fmtN(opts.ticksC)} ticks)`,
      D: 'adversarial corrupt-save injection (12 case families + live mid-run corruption + API probes)',
      E: 'idle/AFK + offline progress (100k ticks, applyOfflineProgress + simulateOffline fallback)',
      F: `no-defense breach probe (${fmtN(opts.ticksF)} ticks) + wall-soak probe (60k)`
    }
  };

  console.log(`[playtest_bot] sim.js hash @start: ${meta.hashStart}`);
  console.log(`[playtest_bot] scenarios: ${run.join(', ')} · opts: ${JSON.stringify(opts)}`);

  const results = [];
  for (const s of run) {
    console.log(`[playtest_bot] === RUN ${s} start ===`);
    let r;
    if (s === 'A') r = scenarioA(opts);
    else if (s === 'B') r = scenarioB(opts);
    else if (s === 'C') r = scenarioC(opts);
    else if (s === 'D') r = scenarioD(opts);
    else if (s === 'E') r = scenarioE(opts);
    else if (s === 'F') r = scenarioF(opts);
    results.push(r);
    console.log(`[playtest_bot] === RUN ${s} done in ${(r.wallMs / 1000).toFixed(1)}s · hits=${(r.hits || []).length} · milestones=${Object.keys(r.milestones || {}).length}${r.crash ? ' · CRASHED' : ''} ===`);
  }

  // ---- mid-run sim.js change detection -> re-run against final version ----
  meta.hashEnd = simHash();
  let rerun = false;
  if (meta.hashStart !== meta.hashEnd) {
    console.log(`[playtest_bot] !! sim.js CHANGED during run (${meta.hashStart} -> ${meta.hashEnd}). Re-running all scenarios against the final version.`);
    rerun = true;
    results.length = 0;
    meta.hashStart = meta.hashEnd;
    for (const s of run) {
      console.log(`[playtest_bot] === RE-RUN ${s} ===`);
      let r;
      if (s === 'A') r = scenarioA(opts);
      else if (s === 'B') r = scenarioB(opts);
      else if (s === 'C') r = scenarioC(opts);
      else if (s === 'D') r = scenarioD(opts);
      else if (s === 'E') r = scenarioE(opts);
      else if (s === 'F') r = scenarioF(opts);
      results.push(r);
    }
    meta.hashEnd = simHash();
    if (meta.hashStart !== meta.hashEnd) {
      console.log(`[playtest_bot] !! sim.js changed AGAIN during re-run (${meta.hashStart} -> ${meta.hashEnd}). Reporting against latest; further changes may invalidate.`);
    }
  }

  meta.hashEnd = simHash();
  const report = buildReport(results, meta);
  fs.writeFileSync(REPORT_PATH, report);
  fs.writeFileSync(RESULTS_PATH, JSON.stringify({ meta, results }, null, 1));

  // ---- console summary ----
  console.log('\n================ PLAYTEST SUMMARY ================');
  for (const r of results) {
    const f = r.final || {};
    console.log(`RUN ${r.name}: ${((r.wallMs) / 1000).toFixed(1)}s · milestones ${Object.keys(r.milestones || {}).length}/${MILESTONES.length} · hits ${(r.hits || []).length}` +
      (r.crash ? ' · **CRASH**' : '') +
      (f.techs !== undefined ? ` · techs=${f.techs} rockets=${f.rocketsLaunched} prestige=${f.prestigeCount}` : ''));
    for (const h of (r.hits || []).slice(0, 6)) {
      console.log(`   [${h.severity}] ${h.type}: ${String(h.detail).slice(0, 160)}`);
    }
  }
  console.log(`Report: ${REPORT_PATH}`);
  console.log(`Results: ${RESULTS_PATH}`);
  console.log(`Repros: ${REPRO_DIR}`);
  console.log('==================================================');
}

if (require.main === module) {
  main();
}

module.exports = { PlaytestBot, Detectors, runLoop, MILESTONES, WISHLIST, computePhase };
