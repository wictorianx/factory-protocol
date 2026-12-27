// Runtime probe: every sim API shape ui.js depends on (sim.js is edited concurrently).
const Sim = require('../public/sim.js');
const sim = new Sim.FactorySimulation(null);
const st = sim.state;

let fail = 0;
const chk = (name, cond, extra) => {
  if (!cond) { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' [' + extra + ']' : '')); }
};

// --- Resource defs for sprint items ---
for (const k of ['cannonShell', 'asteroidChunk', 'holmiumPlate']) {
  chk('RESOURCE_DEFS.' + k, Sim.RESOURCE_DEFS[k] && Sim.RESOURCE_DEFS[k].name, JSON.stringify(Sim.RESOURCE_DEFS[k]));
}
chk('cannonShell cat inter', Sim.RESOURCE_DEFS.cannonShell.cat === 'inter');
chk('asteroidChunk cat raw', Sim.RESOURCE_DEFS.asteroidChunk.cat === 'raw');
chk('holmiumPlate cat inter', Sim.RESOURCE_DEFS.holmiumPlate.cat === 'inter');

// --- Building defs for sprint buildings: tab/role/name/desc/cost ---
const expect = {
  assemblerCannonShell: { tab: 'defense', role: 'crafter' },
  assemblerGreenSci: { tab: 'logistics', role: 'crafter' },
  assemblerGreenSci2: { tab: 'logistics', role: 'crafter' },
  stoneWall: { tab: 'defense', role: 'wall' },
  steelWall: { tab: 'defense', role: 'wall' },
  scrubber: { tab: 'logistics', role: 'scrubber' },
  asteroidCrusher: { tab: 'space', role: 'crusher' },
  artilleryTurret: { tab: 'defense', role: 'artillery' },
  busLane: { tab: 'logistics', role: 'busLane' },
  busUpgrade: { tab: 'logistics', role: 'beltUpgrade' },
  busUpgrade2: { tab: 'logistics', role: 'beltUpgrade2' }
};
for (const [k, exp] of Object.entries(expect)) {
  const def = Sim.BUILDING_DEFS[k];
  chk('def ' + k + ' exists', !!def);
  if (!def) continue;
  chk('def ' + k + ' tab=' + exp.tab, def.tab === exp.tab, def.tab);
  chk('def ' + k + ' role=' + exp.role, def.role === exp.role, def.role);
  chk('def ' + k + ' name/desc/cost', !!def.name && !!def.desc && !!def.cost);
}
chk('artilleryTurret cost includes cannonShell', Sim.BUILDING_DEFS.artilleryTurret.cost.cannonShell === 10,
  JSON.stringify(Sim.BUILDING_DEFS.artilleryTurret.cost));

// --- Config numbers behind UI labels ---
chk('repairCostIron = 15 (label: Repair 15 Iron / 15 Iron Plates)', Sim.SIM_CONFIG.repairCostIron === 15);
chk('wallRepairCostSteel = 50 (label: 50 Steel Plates)', Sim.SIM_CONFIG.wallRepairCostSteel === 50);

// --- Methods ui.js calls ---
for (const m of ['getUnlockState', 'getActiveBuildingCount', 'getBuildingRates', 'getBuildingStatus',
  'getUnlockedBuildings', 'getManualActions', 'canAffordOrSmartCraft', 'getMaxSmartAffordable',
  'getTotalRawCost', 'getResourceBreakdown', 'getStorageCap', 'getRadarScanCost',
  'getBusThroughputPerSec', 'getWallCapacity', 'repairWalls', 'repairFactory', 'getInfiniteTechCost']) {
  chk('sim.' + m + ' is function', typeof sim[m] === 'function', typeof sim[m]);
}

// --- Unlock-state fields ui.js reads ---
const u = sim.getUnlockState();
for (const f of ['hasPower', 'showHandcraftTab', 'showScienceTab', 'showLogisticsTab', 'showDefenseTab',
  'showPatches', 'showBus', 'showSpm', 'showControls', 'showQtyBar', 'showInfiniteTech', 'showRockets',
  'showSpaceTab', 'busLaneCount', 'beltTierName']) {
  chk('unlockState.' + f, f in u, JSON.stringify(Object.keys(u)));
}

// --- getActiveBuildingCount special cases (drive busLane/busUpgrade displayCount) ---
st.busLanes = 3;
chk('activeCount busLane = busLanes', sim.getActiveBuildingCount('busLane') === 3, String(sim.getActiveBuildingCount('busLane')));
st.beltTier = 0;
chk('activeCount busUpgrade tier0 = 0', sim.getActiveBuildingCount('busUpgrade') === 0);
st.beltTier = 2;
chk('activeCount busUpgrade tier2 = 1', sim.getActiveBuildingCount('busUpgrade') === 1);
chk('activeCount busUpgrade2 tier2 = 1', sim.getActiveBuildingCount('busUpgrade2') === 1);
st.beltTier = 0; st.busLanes = 1;

// --- addBusLane charging matches def.cost x current lanes (UI tooltip mirror contract) ---
// sim.addBusLane(): lanes = st.busLanes || 1 (BEFORE increment); cost = base x lanes.
// So from busLanes=1: first expansion charges 20x1, next charges 20x2, etc.
st.resources.ironPlate = 100000; st.resources.ironGear = 100000;
st.busLanes = 1;
const chargedIron = st.resources.ironPlate;
sim.addBusLane();
const spent = chargedIron - st.resources.ironPlate;
chk('addBusLane from 1 lane charges 20x1=20 ironPlate', st.busLanes === 2 && spent === 20, 'lanes=' + st.busLanes + ' spent=' + spent);
const chargedIron2 = st.resources.ironPlate;
sim.addBusLane();
const spent2 = chargedIron2 - st.resources.ironPlate;
chk('addBusLane from 2 lanes charges 20x2=40 ironPlate', st.busLanes === 3 && spent2 === 40, 'lanes=' + st.busLanes + ' spent=' + spent2);
st.busLanes = 1;

// --- BUS_CHANNELS / telemetry fields ---
chk('telemetry.beltUsed numeric', typeof sim.telemetry.beltUsed === 'number');
chk('telemetry.beltCap numeric', typeof sim.telemetry.beltCap === 'number');
chk('telemetry.busAnyBottleneck boolean', typeof sim.telemetry.busAnyBottleneck === 'boolean');
chk('telemetry.scrubbedPerMin present', 'scrubbedPerMin' in sim.telemetry);
chk('telemetry.busThroughputUsed present', 'busThroughputUsed' in sim.telemetry);
chk('telemetry.pollutionPerMin numeric', typeof sim.telemetry.pollutionPerMin === 'number');

// --- cannonShell handcraft + raw expansion ---
chk('POCKET_CRAFT cannonShell', Sim.POCKET_CRAFT_DEFS.some(d => d.key === 'cannonShell'));
chk('RECIPES.cannonShell', !!Sim.RECIPES.cannonShell);
const raw = sim.getTotalRawCost({ steelPlate: 100, cannonShell: 10, stoneBrick: 50 }, 1);
chk('raw cost expands cannonShell -> steel/coal', raw.hasIntermediates && raw.raw.coal === 20 && raw.raw.steelPlate === 140,
  JSON.stringify(raw.raw));

if (fail === 0) console.log('ALL SIM API SHAPES OK');
else { console.log(fail + ' problem(s)'); process.exit(1); }
