/**
 * Factory Protocol — Pure Simulation Engine (sim.js)
 *
 * Strictly zero DOM, window, or localStorage access.
 * All balancing constants, recipes, buildings, and technologies are defined
 * in top-level data tables for easy hand-editing.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FactorySim = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // =========================================================================
  // 1. CORE SIMULATION CONSTANTS
  // =========================================================================
  const SIM_CONFIG = {
    tps: 60,
    speedScale: 1000,
    maxOfflineSec: 86400,
    maxOfflineSimTicks: 90000,
    repairCostIron: 15,
    wallRepairCostSteel: 50,
    scrubberPollutionPerMin: 120,
    maxLogEntries: 45,
    rateWindowBuckets: 18,
    rateBucketTicks: 10,
    exhaustedDrillMult: 0.20,
    lowOreWarnThreshold: 1500,
    // v2 offline progress (applyOfflineProgress): elapsed time is capped and
    // only a fraction of the live net production rates is granted.
    offlineGainCapSec: 28800, // 8 hours
    offlineRateFraction: 0.5, // 50% of telemetry net rates
    baseStorageCap: {
      raw: 1200,
      plate: 1200,
      inter: 1000,
      mil: 600,
      sci: 800
    },
    crudeOilBaseCap: 3000
  };

  const BUS_CHANNELS = [
    {
      id: 'ore',
      name: 'Ore Intake',
      resources: ['ironOre', 'copperOre', 'coal', 'stone'],
      unlockFn: () => true
    },
    {
      id: 'ironPlate',
      name: 'Iron Plate Bus',
      resources: ['ironPlate'],
      unlockFn: (st) => !!st.discovered.ironPlate
    },
    {
      id: 'copperPlate',
      name: 'Copper Plate Bus',
      resources: ['copperPlate'],
      unlockFn: (st) => !!st.discovered.copperPlate
    },
    {
      id: 'steelPlate',
      name: 'Steel Plate Bus',
      resources: ['steelPlate'],
      unlockFn: (st) => !!st.tech.steelProcessing || !!st.discovered.steelPlate
    },
    {
      id: 'greenCircuit',
      name: 'Green Circuit Bus',
      resources: ['greenCircuit'],
      unlockFn: (st) => !!st.tech.electronics || !!st.discovered.greenCircuit
    },
    {
      id: 'advanced',
      name: 'Advanced Bus (Plastic/Sulfur/Circuits)',
      resources: ['plasticBar', 'sulfur', 'redCircuit', 'blueCircuit'],
      unlockFn: (st) => !!st.tech.oilProcessing || !!st.tech.advancedElectronics || !!st.discovered.plasticBar
    }
  ];

  // Bus throughput limits per lane per second (items/s)
  const BUS_BASE_THROUGHPUT_PER_LANE = 15;

  // ── v2 Batch 3: Rail network balancing (throttled high-yield ore lines) ──
  // Each active Train Depot enables one rail line. A line is assigned an ore:
  // drills mining that ore get +50% yield, but the ore's total rail-drill
  // inflow is throttled by the line capacity (base + per assigned train).
  // Trains assigned to a line no longer grant the global +25% mining bonus;
  // unassigned trains keep it.
  const RAIL_YIELD_BONUS = 1.5;            // +50% drill yield on a rail-assigned ore
  const RAIL_BASE_THROUGHPUT = 10;         // items/s per line with zero trains
  const RAIL_THROUGHPUT_PER_TRAIN = 5;     // extra items/s per assigned cargo train
  const RAIL_FLOW_EMA_ALPHA = 1 / 30;      // usedPerSec smoothing (~0.5s time constant)
  const RAIL_SATURATION_THRESHOLD = 0.9;   // >=90% of capacity counts as saturated
  const RAIL_SATURATION_SECONDS = 10;      // consecutive saturated seconds before warning
  const RAIL_SAT_WARN_COOLDOWN_SEC = 60;   // min sim-seconds between saturation re-logs

  // Resources mapped to their bus channel (for quick lookup)
  const RESOURCE_TO_BUS_CHANNEL = {};
  for (const ch of BUS_CHANNELS) {
    for (const r of ch.resources) {
      RESOURCE_TO_BUS_CHANNEL[r] = ch.id;
    }
  }

  const FUEL_KJ = {
    coal: 4000,
    uraniumFuelCell: 4000000,
    lithium: 1000000
  };

  // v2 Batch 4: energy storage — kJ held per ACTIVE Accumulator.
  // Rationale: a typical mid-game grid (electric drills/furnaces/assemblers/
  // labs + scrubbers) draws a few hundred kW (~250-500 kW). 300,000 kJ
  // (300 MJ) therefore buffers ~10-20 minutes of that demand per unit:
  //   500 kW deficit -> 600 s (10 min) of cover
  //   300 kW deficit -> 1000 s (16.7 min)
  //   250 kW deficit -> 1200 s (20 min)
  // Enough to ride out boiler fuel gaps or solar lulls without trivializing
  // the grid. Charging: surplus kW x seconds (capped at total capacity).
  // Discharging: at most the CURRENT deficit x seconds — an accumulator can
  // never dump more than the grid is actually missing (no feedback loops).
  const ACCUMULATOR_KJ = 300000;

  // =========================================================================
  // 2. RESOURCES & RECIPES
  // =========================================================================
  const RESOURCE_DEFS = {
    ironOre:       { name: 'Iron Ore',         cat: 'raw' },
    copperOre:     { name: 'Copper Ore',       cat: 'raw' },
    coal:          { name: 'Coal',             cat: 'raw' },
    stone:         { name: 'Stone',            cat: 'raw' },
    crudeOil:      { name: 'Crude Oil',        cat: 'raw' },
    uraniumOre:    { name: 'Uranium Ore',      cat: 'raw' },

    ironPlate:     { name: 'Iron Plate',       cat: 'plate' },
    copperPlate:   { name: 'Copper Plate',     cat: 'plate' },
    stoneBrick:    { name: 'Stone Brick',      cat: 'plate' },
    steelPlate:    { name: 'Steel Plate',      cat: 'plate' },

    ironGear:      { name: 'Iron Gear',        cat: 'inter' },
    copperCable:   { name: 'Copper Cable',     cat: 'inter' },
    pipe:          { name: 'Pipe',             cat: 'inter' },
    greenCircuit:  { name: 'Green Circuit',    cat: 'inter' },
    plasticBar:    { name: 'Plastic Bar',      cat: 'inter' },
    sulfur:        { name: 'Sulfur',           cat: 'inter' },
    battery:       { name: 'Battery',          cat: 'inter' },
    redCircuit:    { name: 'Red Circuit',      cat: 'inter' },
    engineUnit:    { name: 'Engine Unit',      cat: 'inter' },
    blueCircuit:   { name: 'Blue Circuit',     cat: 'inter' },
    lds:           { name: 'Low Density Str.', cat: 'inter' },
    uraniumFuelCell: { name: 'Uranium Fuel Cell', cat: 'inter' },
    cannonShell:   { name: 'Cannon Shell',      cat: 'inter' },

    firearmMag:    { name: 'Firearm Mag',      cat: 'mil' },
    piercingMag:   { name: 'Piercing Mag',     cat: 'mil' },

    redScience:    { name: 'Red Science',      cat: 'sci' },
    greenScience:  { name: 'Green Science',    cat: 'sci' },
    blueScience:   { name: 'Blue Science',     cat: 'sci' },
    purpleScience: { name: 'Purple Science',   cat: 'sci' },
    yellowScience: { name: 'Yellow Science',   cat: 'sci' },
    spaceScience:  { name: 'Space Science',    cat: 'sci' },

    // ── Space Age (Vulcanus / Fulgora / Gleba / Aquilo / Shattered Planet) ──
    asteroidChunk: { name: 'Asteroid Chunks',   cat: 'raw' },
    tungstenOre:   { name: 'Tungsten Ore',      cat: 'raw' },
    tungstenPlate: { name: 'Tungsten Plate',    cat: 'plate' },
    scrap:         { name: 'Scrap Deposits',    cat: 'raw' },
    holmiumPlate:  { name: 'Holmium Plate',     cat: 'inter' },
    superconductor:{ name: 'Superconductor',    cat: 'inter' },
    yumako:        { name: 'Yumako',            cat: 'raw' },
    yumakoMash:    { name: 'Yumako Mash',       cat: 'inter' },
    lithiumOre:    { name: 'Lithium Ore',       cat: 'raw' },
    lithium:       { name: 'Lithium',           cat: 'inter' },
    metallurgicScience:     { name: 'Metallurgic Science',     cat: 'sci' },
    electromagneticScience: { name: 'Electromagnetic Science', cat: 'sci' },
    agriculturalScience:    { name: 'Agricultural Science',    cat: 'sci' },
    cryogenicScience:       { name: 'Cryogenic Science',       cat: 'sci' }
  };

  const RECIPES = {
    ironPlate:     { ticks: 192,  in: { ironOre: 1 },                                  out: { ironPlate: 1 } },
    copperPlate:   { ticks: 192,  in: { copperOre: 1 },                                out: { copperPlate: 1 } },
    stoneBrick:    { ticks: 192,  in: { stone: 2 },                                    out: { stoneBrick: 1 } },
    steelPlate:    { ticks: 960,  in: { ironPlate: 5 },                                out: { steelPlate: 1 } },

    ironGear:      { ticks: 30,   in: { ironPlate: 2 },                                out: { ironGear: 1 } },
    copperCable:   { ticks: 30,   in: { copperPlate: 1 },                              out: { copperCable: 2 } },
    pipe:          { ticks: 30,   in: { ironPlate: 1 },                                out: { pipe: 1 } },
    greenCircuit:  { ticks: 30,   in: { ironPlate: 1, copperCable: 3 },                out: { greenCircuit: 1 } },
    plasticBar:    { ticks: 60,   in: { coal: 1, crudeOil: 20 },                       out: { plasticBar: 2 } },
    sulfur:        { ticks: 60,   in: { crudeOil: 30 },                                out: { sulfur: 2 } },
    battery:       { ticks: 240,  in: { ironPlate: 1, copperPlate: 1, sulfur: 1 },     out: { battery: 1 } },
    redCircuit:    { ticks: 360,  in: { greenCircuit: 2, plasticBar: 2, copperCable: 4 }, out: { redCircuit: 1 } },
    engineUnit:    { ticks: 600,  in: { steelPlate: 1, ironGear: 1, pipe: 2 },         out: { engineUnit: 1 } },
    blueCircuit:   { ticks: 600,  in: { greenCircuit: 20, redCircuit: 2 },             out: { blueCircuit: 1 } },
    lds:           { ticks: 900,  in: { copperPlate: 20, steelPlate: 2, plasticBar: 5 }, out: { lds: 1 } },
    uraniumFuelCell: { ticks: 240, in: { uraniumOre: 2, ironPlate: 1 },                out: { uraniumFuelCell: 1 } },

    firearmMag:    { ticks: 60,   in: { ironPlate: 4 },                                out: { firearmMag: 1 } },
    piercingMag:   { ticks: 180,  in: { firearmMag: 1, steelPlate: 1, copperPlate: 5 }, out: { piercingMag: 1 } },
    cannonShell:   { ticks: 480,  in: { steelPlate: 4, coal: 2 },                      out: { cannonShell: 1 } },

    redScience:    { ticks: 300,  in: { copperPlate: 1, ironGear: 1 },                 out: { redScience: 1 } },
    greenScience:  { ticks: 720,  in: { ironPlate: 3, ironGear: 3, greenCircuit: 2 },  out: { greenScience: 2 } },
    blueScience:   { ticks: 1440, in: { redCircuit: 3, engineUnit: 2, sulfur: 1 },     out: { blueScience: 2 } },
    purpleScience: { ticks: 1260, in: { steelPlate: 15, stoneBrick: 15, redCircuit: 5 }, out: { purpleScience: 3 } },
    yellowScience: { ticks: 1260, in: { blueCircuit: 2, lds: 3, battery: 2 },          out: { yellowScience: 3 } },
    spaceScience:  { ticks: 1800, in: { lds: 50, blueCircuit: 50, sulfur: 50 },        out: { spaceScience: 500 } },

    // Space Age recipes
    tungstenPlate:  { ticks: 240, in: { tungstenOre: 2 },                     out: { tungstenPlate: 1 } },
    holmiumPlate:   { ticks: 120, in: { scrap: 3 },                           out: { holmiumPlate: 2 } },
    superconductor: { ticks: 120, in: { copperPlate: 1, holmiumPlate: 1 },    out: { superconductor: 2 } },
    yumakoMash:     { ticks: 180, in: { yumako: 2 },                          out: { yumakoMash: 1 } },
    lithium:        { ticks: 240, in: { lithiumOre: 2 },                      out: { lithium: 1 } },
    metallurgicScience:     { ticks: 720, in: { tungstenPlate: 1, steelPlate: 1 },                       out: { metallurgicScience: 1 } },
    electromagneticScience: { ticks: 720, in: { superconductor: 1, holmiumPlate: 1, blueCircuit: 2 },     out: { electromagneticScience: 2 } },
    agriculturalScience:    { ticks: 720, in: { yumakoMash: 1, greenCircuit: 1 },                         out: { agriculturalScience: 2 } },
    cryogenicScience:       { ticks: 720, in: { lithium: 1, battery: 1, lds: 1 },                         out: { cryogenicScience: 2 } },
    platformSpaceScience:   { ticks: 300, in: { asteroidChunk: 4 },                                       out: { spaceScience: 1 } },
    // Multi-stage asteroid processing (optional alternative path)
    asteroidCrush:      { ticks: 60,  in: { asteroidChunk: 1 },                             out: { holmiumPlate: 0.5 } }
  };

  // v2 Batch 2: resource -> producing recipe key, for Requester Stations.
  // A recipe "produces" a resource when its out map contains the resource key.
  // Preference: the recipe whose key === the resource, else the first match in
  // RECIPES order (e.g. holmiumPlate -> 'holmiumPlate', not 'asteroidCrush').
  // Built once at module load since RECIPES is static.
  const REQUESTER_RECIPES = (() => {
    const map = {};
    for (const [key, rec] of Object.entries(RECIPES)) {
      for (const outKey of Object.keys(rec.out)) {
        if (!(outKey in map)) map[outKey] = key;
      }
    }
    for (const outKey of Object.keys(map)) {
      if (RECIPES[outKey] && RECIPES[outKey].out[outKey] !== undefined) map[outKey] = outKey;
    }
    return map;
  })();

  // Intermediates eligible for automatic handcraft dependency resolution
  const SMART_CRAFTABLE = new Set(['ironGear', 'copperCable', 'pipe', 'greenCircuit']);

  // Recipes the Engineer can craft by hand (used for "Total raw" calculation)
  const HANDCRAFTABLE_RECIPES = new Set([
    'ironGear', 'copperCable', 'pipe', 'greenCircuit',
    'firearmMag', 'piercingMag', 'cannonShell', 'redScience', 'greenScience'
  ]);

  const POCKET_CRAFT_DEFS = [
    { key: 'ironGear',     label: 'Iron Gear Wheel',          reqFn: (st) => !!st.discovered.ironPlate },
    { key: 'copperCable',  label: 'Copper Cable (x2)',        reqFn: (st) => !!st.discovered.copperPlate },
    { key: 'pipe',         label: 'Iron Pipe',                reqFn: (st) => !!st.discovered.ironPlate },
    { key: 'greenCircuit', label: 'Green Circuit',            reqFn: (st) => !!st.discovered.copperPlate },
    { key: 'firearmMag',   label: 'Firearm Magazine',         reqFn: (st) => !!st.tech.military || (st.buildings.gunTurret || 0) > 0 },
    { key: 'piercingMag',  label: 'Piercing Magazine',        reqFn: (st) => !!st.tech.military2 || !!st.discovered.piercingMag },
    { key: 'cannonShell',  label: 'Cannon Shell',             reqFn: (st) => !!st.tech.military2 || !!st.discovered.cannonShell },
    { key: 'redScience',   label: 'Automation Science (Red)', reqFn: (st) => (st.buildings.lab || 0) > 0 || !!st.discovered.redScience },
    { key: 'greenScience', label: 'Logistic Science (Green x2)', reqFn: (st) => !!st.tech.logisticScience || !!st.discovered.greenScience }
  ];

  // =========================================================================
  // 3. MANUAL ACTIONS & LOGISTICS TIERS
  // =========================================================================
  const MANUAL_ACTION_DEFS = [
    {
      id: 'mineIron',
      label: 'Mine Iron Ore',
      desc: 'Break surface iron-rich rocks by hand (+1 Iron Ore).',
      costText: 'Free',
      type: 'mine',
      ore: 'ironOre',
      unlockFn: () => true
    },
    {
      id: 'mineCoal',
      label: 'Mine Coal',
      desc: 'Dig coal seams for furnace and boiler fuel (+1 Coal).',
      costText: 'Free',
      type: 'mine',
      ore: 'coal',
      unlockFn: (st) => (st.resources.ironOre || 0) >= 2 || !!st.discovered.coal
    },
    {
      id: 'mineStone',
      label: 'Mine Stone',
      desc: 'Gather stone to build furnaces and drills (+1 Stone).',
      costText: 'Free',
      type: 'mine',
      ore: 'stone',
      unlockFn: (st) => (st.resources.coal || 0) >= 1 || !!st.discovered.stone
    },
    {
      id: 'smeltIron',
      label: 'Smelt Iron Plate',
      desc: 'Hand-smelt 1 Iron Ore + 1 Coal into 1 Iron Plate.',
      cost: { ironOre: 1, coal: 1 },
      type: 'smelt',
      out: 'ironPlate',
      unlockFn: (st) => ((st.resources.ironOre || 0) >= 1 && (st.resources.coal || 0) >= 1) || !!st.discovered.ironPlate
    },
    {
      id: 'mineCopper',
      label: 'Mine Copper Ore',
      desc: 'Excavate copper deposits for cables and science (+1 Copper Ore).',
      costText: 'Free',
      type: 'mine',
      ore: 'copperOre',
      unlockFn: (st) => (st.resources.ironPlate || 0) >= 1 || !!st.discovered.copperOre
    },
    {
      id: 'smeltCopper',
      label: 'Smelt Copper Plate',
      desc: 'Hand-smelt 1 Copper Ore + 1 Coal into 1 Copper Plate.',
      cost: { copperOre: 1, coal: 1 },
      type: 'smelt',
      out: 'copperPlate',
      unlockFn: (st) => ((st.resources.copperOre || 0) >= 1 && (st.resources.coal || 0) >= 1) || !!st.discovered.copperPlate
    }
  ];

  const BELT_TIERS = [
    { name: 'Transport Belt',         throughput: 15, cost: {} },
    { name: 'Fast Transport Belt',    throughput: 30, cost: { ironPlate: 150, ironGear: 100 },  reqTech: 'logistics2' },
    { name: 'Express Transport Belt', throughput: 45, cost: { ironGear: 300, greenCircuit: 100 }, reqTech: 'logistics3' }
  ];

  // =========================================================================
  // 4. BUILDINGS & STRUCTURES
  // =========================================================================
  
  // Calculate current bus throughput based on tier and lane count
  const getBusThroughputPerSec = (busLanes, beltTier) => {
    const lanes = busLanes || 1;
    const tier = beltTier || 0;
    const tierMultiplier = BELT_TIERS[tier]?.throughput / 15 || 1;
    return lanes * BUS_BASE_THROUGHPUT_PER_LANE * tierMultiplier;
  };

  const BUILDING_DEFS = {
    burnerIronDrill: {
      name: 'Burner Drill (Iron)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.25 Iron Ore/s. Consumes 150 kW coal.',
      cost: { ironPlate: 3, ironGear: 3, stone: 5 },
      unlockFn: (st) => (st.resources.ironPlate || 0) >= 1 || (st.buildings.burnerIronDrill || 0) > 0,
      role: 'drill', ore: 'ironOre', ratePerSec: 0.25, fuelKW: 150, pollutionPerMin: 12
    },
    burnerCoalDrill: {
      name: 'Burner Drill (Coal)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.25 Coal/s. Self-fuels from coal reserves (150 kW).',
      cost: { ironPlate: 3, ironGear: 3, stone: 5 },
      unlockFn: (st) => (st.resources.ironPlate || 0) >= 1 || (st.buildings.burnerCoalDrill || 0) > 0,
      role: 'drill', ore: 'coal', ratePerSec: 0.25, fuelKW: 150, pollutionPerMin: 12
    },
    stoneFurnaceIron: {
      name: 'Stone Furnace (Iron)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts 1 Iron Ore -> 1 Iron Plate in 3.2s (0.31/s). Consumes 90 kW coal.',
      cost: { stone: 5 },
      unlockFn: (st) => !!st.discovered.ironPlate || (st.buildings.stoneFurnaceIron || 0) > 0,
      role: 'smelter', recipe: 'ironPlate', speedMilli: 1000, fuelKW: 90, pollutionPerMin: 2
    },
    burnerCopperDrill: {
      name: 'Burner Drill (Copper)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.25 Copper Ore/s. Consumes 150 kW coal.',
      cost: { ironPlate: 3, ironGear: 3, stone: 5 },
      unlockFn: (st) => !!st.discovered.copperPlate || (st.buildings.burnerIronDrill || 0) >= 1 || (st.buildings.burnerCopperDrill || 0) > 0,
      role: 'drill', ore: 'copperOre', ratePerSec: 0.25, fuelKW: 150, pollutionPerMin: 12
    },
    burnerStoneDrill: {
      name: 'Burner Drill (Stone)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.25 Stone/s. Consumes 150 kW coal.',
      cost: { ironPlate: 3, ironGear: 3, stone: 5 },
      unlockFn: (st) => (st.buildings.burnerIronDrill || 0) >= 1 || (st.buildings.stoneFurnaceIron || 0) >= 1 || (st.buildings.burnerStoneDrill || 0) > 0,
      role: 'drill', ore: 'stone', ratePerSec: 0.25, fuelKW: 150, pollutionPerMin: 12
    },
    stoneFurnaceCopper: {
      name: 'Stone Furnace (Copper)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts 1 Copper Ore -> 1 Copper Plate in 3.2s (0.31/s). Consumes 90 kW coal.',
      cost: { stone: 5 },
      unlockFn: (st) => !!st.discovered.copperPlate || (st.buildings.burnerCopperDrill || 0) >= 1 || (st.buildings.stoneFurnaceCopper || 0) > 0,
      role: 'smelter', recipe: 'copperPlate', speedMilli: 1000, fuelKW: 90, pollutionPerMin: 2
    },
    stoneFurnaceBrick: {
      name: 'Stone Furnace (Brick)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts 2 Stone -> 1 Stone Brick in 3.2s. Consumes 90 kW coal.',
      cost: { stone: 5 },
      unlockFn: (st) => !!st.tech.steelProcessing || (st.buildings.stoneFurnaceBrick || 0) > 0,
      role: 'smelter', recipe: 'stoneBrick', speedMilli: 1000, fuelKW: 90, pollutionPerMin: 2
    },
    stoneFurnaceSteel: {
      name: 'Stone Furnace (Steel)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts 5 Iron Plates -> 1 Steel Plate in 16s. Consumes 90 kW coal.',
      cost: { stone: 5 },
      reqTech: 'steelProcessing',
      role: 'smelter', recipe: 'steelPlate', speedMilli: 1000, fuelKW: 90, pollutionPerMin: 2
    },
    steelFurnaceIron: {
      name: 'Steel Furnace (Iron)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts Iron Ore at 2x Stone Furnace speed (0.63/s). Consumes 90 kW coal.',
      cost: { steelPlate: 6, stoneBrick: 10 },
      reqTech: 'steelProcessing',
      role: 'smelter', recipe: 'ironPlate', speedMilli: 2000, fuelKW: 90, pollutionPerMin: 4
    },
    steelFurnaceCopper: {
      name: 'Steel Furnace (Copper)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts Copper Ore at 2x Stone Furnace speed (0.63/s). Consumes 90 kW coal.',
      cost: { steelPlate: 6, stoneBrick: 10 },
      reqTech: 'steelProcessing',
      role: 'smelter', recipe: 'copperPlate', speedMilli: 2000, fuelKW: 90, pollutionPerMin: 4
    },
    steelFurnaceBrick: {
      name: 'Steel Furnace (Brick)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts Stone Bricks at 2x speed (0.63/s). Consumes 90 kW coal.',
      cost: { steelPlate: 6, stoneBrick: 10 },
      reqTech: 'steelProcessing',
      role: 'smelter', recipe: 'stoneBrick', speedMilli: 2000, fuelKW: 90, pollutionPerMin: 4
    },
    steelFurnaceSteel: {
      name: 'Steel Furnace (Steel)',
      tab: 'factory', cat: 'smelt',
      desc: 'Smelts Steel Plates at 2x speed (8.0s). Consumes 90 kW coal.',
      cost: { steelPlate: 6, stoneBrick: 10 },
      reqTech: 'steelProcessing',
      role: 'smelter', recipe: 'steelPlate', speedMilli: 2000, fuelKW: 90, pollutionPerMin: 4
    },
    electricFurnaceIron: {
      name: 'Electric Furnace (Iron)',
      tab: 'factory', cat: 'smelt',
      desc: 'Clean 2x speed smelting with zero coal burn. Draws 180 kW.',
      cost: { steelPlate: 10, stoneBrick: 10, redCircuit: 5 },
      reqTech: 'advancedMaterialProcessing2',
      role: 'smelter', recipe: 'ironPlate', speedMilli: 2000, kwDraw: 180, pollutionPerMin: 1
    },
    electricFurnaceCopper: {
      name: 'Electric Furnace (Copper)',
      tab: 'factory', cat: 'smelt',
      desc: 'Clean 2x speed smelting with zero coal burn. Draws 180 kW.',
      cost: { steelPlate: 10, stoneBrick: 10, redCircuit: 5 },
      reqTech: 'advancedMaterialProcessing2',
      role: 'smelter', recipe: 'copperPlate', speedMilli: 2000, kwDraw: 180, pollutionPerMin: 1
    },
    electricFurnaceBrick: {
      name: 'Electric Furnace (Brick)',
      tab: 'factory', cat: 'smelt',
      desc: 'Clean 2x speed stone brick smelting. Draws 180 kW.',
      cost: { steelPlate: 10, stoneBrick: 10, redCircuit: 5 },
      reqTech: 'advancedMaterialProcessing2',
      role: 'smelter', recipe: 'stoneBrick', speedMilli: 2000, kwDraw: 180, pollutionPerMin: 1
    },
    electricFurnaceSteel: {
      name: 'Electric Furnace (Steel)',
      tab: 'factory', cat: 'smelt',
      desc: 'Clean 2x speed steel smelting with zero coal burn. Draws 180 kW.',
      cost: { steelPlate: 10, stoneBrick: 10, redCircuit: 5 },
      reqTech: 'advancedMaterialProcessing2',
      role: 'smelter', recipe: 'steelPlate', speedMilli: 2000, kwDraw: 180, pollutionPerMin: 1
    },
    steamPowerUnit: {
      name: 'Boiler + 2 Steam Engines',
      tab: 'factory', cat: 'power',
      desc: 'Generates up to 1,800 kW (1.8 MW) using 0.45 Coal/s at full load.',
      cost: { stone: 5, ironGear: 16, pipe: 14, ironPlate: 20 },
      unlockFn: (st) => ((st.buildings.stoneFurnaceIron || 0) >= 1 && (st.buildings.stoneFurnaceCopper || 0) >= 1) || (st.buildings.steamPowerUnit || 0) > 0,
      role: 'power', kwOut: 1800, pollutionPerMin: 30
    },
    lab: {
      name: 'Lab',
      tab: 'factory', cat: 'craft',
      desc: 'Consumes Science Packs to advance research. Draws 60 kW.',
      cost: { ironGear: 10, greenCircuit: 10, ironPlate: 4 },
      unlockFn: (st) => (st.buildings.steamPowerUnit || 0) >= 1 || (st.buildings.lab || 0) > 0,
      role: 'lab', kwDraw: 60
    },
    assemblerGear: {
      name: 'Assembler 1 (Iron Gear)',
      tab: 'factory', cat: 'craft',
      desc: 'Automates 2 Iron Plates -> 1 Iron Gear (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'automation',
      role: 'crafter', recipe: 'ironGear', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
    },
    assemblerPipe: {
      name: 'Assembler 1 (Pipe)',
      tab: 'factory', cat: 'craft',
      desc: 'Automates 1 Iron Plate -> 1 Pipe (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'automation',
      role: 'crafter', recipe: 'pipe', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
    },
    assemblerCable: {
      name: 'Assembler 1 (Copper Cable)',
      tab: 'factory', cat: 'craft',
      desc: 'Automates 1 Copper Plate -> 2 Copper Cables (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'electronics',
      role: 'crafter', recipe: 'copperCable', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
    },
    assemblerCircuit: {
      name: 'Assembler 1 (Green Circuit)',
      tab: 'factory', cat: 'craft',
      desc: 'Automates 1 Iron + 3 Cable -> 1 Green Circuit (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'electronics',
      role: 'crafter', recipe: 'greenCircuit', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
    },
    assemblerRedSci: {
      name: 'Assembler 1 (Red Science)',
      tab: 'factory', cat: 'craft',
      desc: 'Automates 1 Copper + 1 Gear -> 1 Red Science (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'automation',
      role: 'crafter', recipe: 'redScience', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
    },
    assemblerGreenSci: {
      name: 'Assembler 1 (Green Science)',
      tab: 'logistics', cat: 'craft',
      desc: 'Automates Green Science (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'logisticScience',
      role: 'crafter', recipe: 'greenScience', speedMilli: 500, kwDraw: 75, pollutionPerMin: 1
    },
    assemblerGear2: {
      name: 'Assembler 2 (Iron Gear)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Iron Gears at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTech: 'automation2',
      role: 'crafter', recipe: 'ironGear', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerPipe2: {
      name: 'Assembler 2 (Pipe)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Pipes at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTech: 'automation2',
      role: 'crafter', recipe: 'pipe', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerCable2: {
      name: 'Assembler 2 (Copper Cable)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Copper Cables at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'electronics'],
      role: 'crafter', recipe: 'copperCable', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerCircuit2: {
      name: 'Assembler 2 (Green Circuit)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Green Circuits at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'electronics'],
      role: 'crafter', recipe: 'greenCircuit', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerRedSci2: {
      name: 'Assembler 2 (Red Science)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Red Science Packs at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTech: 'automation2',
      role: 'crafter', recipe: 'redScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerGreenSci2: {
      name: 'Assembler 2 (Green Science)',
      tab: 'logistics', cat: 'craft', tier: 2,
      desc: 'Crafts Green Science (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'logisticScience'],
      role: 'crafter', recipe: 'greenScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 1
    },
    electricIronDrill: {
      name: 'Electric Drill (Iron)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.50 Iron Ore/s (2x Burner). Draws 90 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 3 },
      reqTech: 'electronics',
      role: 'edrill', ore: 'ironOre', ratePerSec: 0.50, kwDraw: 90, pollutionPerMin: 10
    },
    electricCopperDrill: {
      name: 'Electric Drill (Copper)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.50 Copper Ore/s (2x Burner). Draws 90 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 3 },
      reqTech: 'electronics',
      role: 'edrill', ore: 'copperOre', ratePerSec: 0.50, kwDraw: 90, pollutionPerMin: 10
    },
    electricCoalDrill: {
      name: 'Electric Drill (Coal)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.50 Coal/s without burning coal. Draws 90 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 3 },
      reqTech: 'electronics',
      role: 'edrill', ore: 'coal', ratePerSec: 0.50, kwDraw: 90, pollutionPerMin: 10
    },
    electricStoneDrill: {
      name: 'Electric Drill (Stone)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.50 Stone/s (2x Burner). Draws 90 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 3 },
      reqTech: 'electronics',
      role: 'edrill', ore: 'stone', ratePerSec: 0.50, kwDraw: 90, pollutionPerMin: 10
    },
    electricUraniumDrill: {
      name: 'Electric Drill (Uranium)',
      tab: 'factory', cat: 'extract',
      desc: 'Mines 0.50 Uranium Ore/s for nuclear power. Draws 90 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 3 },
      reqTech: 'nuclearPower',
      role: 'edrill', ore: 'uraniumOre', ratePerSec: 0.50, kwDraw: 90, pollutionPerMin: 10
    },
    pumpjack: {
      name: 'Pumpjack',
      tab: 'factory', cat: 'extract',
      desc: 'Extracts 10 Crude Oil/s. Draws 90 kW.',
      cost: { steelPlate: 5, ironGear: 10, greenCircuit: 5, pipe: 10 },
      reqTech: 'oilProcessing',
      role: 'oil', ratePerSec: 10, kwDraw: 90, pollutionPerMin: 10
    },
    chemPlastic: {
      name: 'Chemical Plant (Plastic)',
      tab: 'factory', cat: 'craft',
      desc: 'Processes Coal + Crude Oil -> Plastic Bars. Draws 210 kW.',
      cost: { steelPlate: 5, ironGear: 5, greenCircuit: 5, pipe: 5 },
      reqTech: 'plastics',
      role: 'crafter', recipe: 'plasticBar', speedMilli: 1000, kwDraw: 210, pollutionPerMin: 4
    },
    chemSulfur: {
      name: 'Chemical Plant (Sulfur)',
      tab: 'factory', cat: 'craft',
      desc: 'Processes Crude Oil -> Sulfur. Draws 210 kW.',
      cost: { steelPlate: 5, ironGear: 5, greenCircuit: 5, pipe: 5 },
      reqTech: 'sulfurProcessing',
      role: 'crafter', recipe: 'sulfur', speedMilli: 1000, kwDraw: 210, pollutionPerMin: 4
    },
    chemBattery: {
      name: 'Chemical Plant (Battery)',
      tab: 'factory', cat: 'craft',
      desc: 'Combines Iron + Copper + Sulfur -> Battery. Draws 210 kW.',
      cost: { steelPlate: 5, ironGear: 5, greenCircuit: 5, pipe: 5 },
      reqTech: 'battery',
      role: 'crafter', recipe: 'battery', speedMilli: 1000, kwDraw: 210, pollutionPerMin: 4
    },
    centrifuge: {
      name: 'Centrifuge (Fuel Cell)',
      tab: 'factory', cat: 'craft',
      desc: 'Enriches 2 Uranium Ore + 1 Iron Plate -> Uranium Fuel Cell. Draws 350 kW.',
      cost: { steelPlate: 20, ironGear: 20, greenCircuit: 20, stoneBrick: 20 },
      reqTech: 'nuclearPower',
      role: 'crafter', recipe: 'uraniumFuelCell', speedMilli: 1000, kwDraw: 350, pollutionPerMin: 4
    },
    assemblerRedCircuit: {
      name: 'Assembler 2 (Red Circuit)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Red Circuits (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'advancedElectronics'],
      role: 'crafter', recipe: 'redCircuit', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerEngine: {
      name: 'Assembler 2 (Engine Unit)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Engine Units (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'engine'],
      role: 'crafter', recipe: 'engineUnit', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerBlueSci: {
      name: 'Assembler 2 (Blue Science)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Chemical Science Packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'chemicalScience'],
      role: 'crafter', recipe: 'blueScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerBlueCircuit: {
      name: 'Assembler 2 (Blue Circuit)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Processing Units (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'advancedElectronics2'],
      role: 'crafter', recipe: 'blueCircuit', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerLDS: {
      name: 'Assembler 2 (Low Density Str.)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Low Density Structures (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'lowDensityStructure'],
      role: 'crafter', recipe: 'lds', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerPurpleSci: {
      name: 'Assembler 2 (Purple Science)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Production Science Packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'productionScience'],
      role: 'crafter', recipe: 'purpleScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerYellowSci: {
      name: 'Assembler 2 (Yellow Science)',
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Utility Science Packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'utilityScience'],
      role: 'crafter', recipe: 'yellowScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    rocketSilo: {
      name: 'Rocket Silo',
      tab: 'factory', cat: 'craft',
      desc: 'Launches satellites using LDS + Blue Circuits + Sulfur -> +500 Space Science.',
      cost: { steelPlate: 500, stoneBrick: 250, engineUnit: 100, blueCircuit: 100, pipe: 100 },
      reqTech: 'rocketSilo',
      role: 'crafter', recipe: 'spaceScience', speedMilli: 1000, kwDraw: 250, pollutionPerMin: 0
    },
    solarPanel: {
      name: 'Solar Panel',
      tab: 'factory', cat: 'power',
      desc: 'Clean 60 kW power with zero coal burn or pollution.',
      cost: { steelPlate: 5, greenCircuit: 15, copperPlate: 5 },
      reqTech: 'solarEnergy',
      role: 'solar', kwOut: 60
    },
    accumulator: {
      name: 'Accumulator',
      tab: 'factory', cat: 'power',
      desc: 'Stores surplus power (300 MJ) and discharges during brownouts. Place near demand.',
      cost: { ironPlate: 10, copperPlate: 10, plasticBar: 5 },
      reqTech: 'solarEnergy',
      // v2 Batch 4: passive energy storage — no kwDraw, no pollution, no
      // recipe. Capacity/charge/discharge live in _stepPowerAndFuel +
      // getAccumulatorCapacity (ACCUMULATOR_KJ per active unit).
      role: 'accumulator'
    },
    nuclearReactor: {
      name: 'Nuclear Reactor (40 MW)',
      tab: 'factory', cat: 'power',
      desc: 'Clean 40,000 kW power burning Uranium Fuel Cells (0.01/s max).',
      cost: { steelPlate: 150, stoneBrick: 150, redCircuit: 100, copperPlate: 150 },
      reqTech: 'nuclearPower',
      role: 'nuclear', kwOut: 40000
    },
    ironChest: {
      name: 'Iron Storage Chest',
      tab: 'factory', cat: 'power',
      desc: 'Expands max storage capacity (+1,000 items / +2,000 oil per chest).',
      cost: { ironPlate: 8 },
      unlockFn: (st) => (st.resources.ironPlate || 0) >= 4 || (st.buildings.ironChest || 0) > 0,
      role: 'storage', capBonus: 1000
    },
    steelWarehouse: {
      name: 'Steel Warehouse',
      tab: 'factory', cat: 'power',
      desc: 'Bulk logistics storage (+5,000 items / +10,000 oil per warehouse).',
      cost: { steelPlate: 20, stoneBrick: 20 },
      reqTech: 'steelProcessing',
      role: 'storage', capBonus: 5000
    },
    storageTank: {
      name: 'Storage Tank',
      tab: 'factory', cat: 'power',
      desc: 'Bulk fluid buffer — expands Crude Oil storage (+5,000 oil per tank). Refine faster or buffer the overflow.',
      cost: { ironPlate: 100, steelPlate: 50, pipe: 20 },
      reqTech: 'oilProcessing',
      // NOTE: the storage-cap mechanism (see getStorageCap) is per-building and
      // single-resource, so the tank bonus is crudeOil-only (+5,000). A
      // multi-resource capBonus map is not supported by the existing mechanism.
      role: 'storage', capBonus: 5000
    },
    radar: {
      name: 'Radar',
      tab: 'logistics',
      desc: 'Scans new map sectors to discover richer ore deposits. Draws 300 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 5 },
      reqTech: 'electronics',
      role: 'radar', kwDraw: 300
    },
    scrubber: {
      name: 'Pollution Scrubber',
      tab: 'logistics',
      desc: 'Filters pollution from the air (removes ~120 pollution/min per unit). Slows biter evolution.',
      cost: { steelPlate: 15, pipe: 10, greenCircuit: 10 },
      reqTech: 'electronics',
      role: 'scrubber', kwDraw: 90
    },
    requesterStation: {
      name: 'Requester Station',
      tab: 'logistics',
      desc: 'Automatically produces an assigned item to a target stock (0.5/s per station) while below target. Click to configure.',
      cost: { steelPlate: 20, greenCircuit: 20, redCircuit: 20 },
      reqTech: 'logistics',
      role: 'requester', kwDraw: 45, ratePerSec: 0.5
      // v2 Batch 2: intentionally clean — no pollutionPerMin (stations emit 0
      // pollution, documented behavior). Config lives in state.requesterConfig.
    },
    cargoTrain: {
      name: 'Cargo Train',
      tab: 'logistics',
      desc: 'Hauls distant ore patches (+25% ore delivery speed per train).',
      cost: { steelPlate: 20, engineUnit: 10, greenCircuit: 10 },
      reqTech: 'railway',
      role: 'train'
    },
    trainDepot: {
      name: 'Train Depot',
      tab: 'logistics',
      desc: 'Enables one rail line. Assign a cargo train to a line to boost that ore (+50% yield, capped by line throughput).',
      cost: { steelPlate: 50, engineUnit: 20, greenCircuit: 20 },
      reqTech: 'railway',
      role: 'depot'
    },
    
    // ── Main Bus Expansion & Upgrades ──
    busLane: {
      name: 'Main Bus Lane',
      tab: 'logistics',
      desc: 'Adds one parallel belt lane to the main bus (+15 items/s).',
      cost: { ironPlate: 20, ironGear: 15 },
      unlockFn: (st) => (st.resources.ironPlate || 0) >= 20 || (st.buildings.busLane || 0) > 0,
      role: 'busLane', throughputPerLane: 15
    },
    busUpgrade: {
      name: 'Fast Transport Belt',
      tab: 'logistics',
      desc: 'Upgrades all bus lanes to Fast Transport (+30 items/s per lane). Requires Logistics 2.',
      cost: { ironPlate: 150, ironGear: 100 },
      reqTech: 'logistics2',
      role: 'beltUpgrade', throughput: 30
    },
    busUpgrade2: {
      name: 'Express Transport Belt',
      tab: 'logistics',
      desc: 'Upgrades all bus lanes to Express Transport (+45 items/s per lane). Requires Logistics 3.',
      cost: { ironGear: 300, greenCircuit: 100 },
      reqTech: 'logistics3',
      role: 'beltUpgrade2', throughput: 45
    },
    
    assemblerAmmo: {
      name: 'Assembler 1 (Firearm Mag)',
      tab: 'defense',
      desc: 'Automates 4 Iron Plates -> 1 Firearm Magazine (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'military',
      role: 'crafter', recipe: 'firearmMag', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
    },
    assemblerAmmo2: {
      name: 'Assembler 2 (Firearm Mag)',
      tab: 'defense', tier: 2,
      desc: 'Crafts Firearm Magazines at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'military'],
      role: 'crafter', recipe: 'firearmMag', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerPiercingAmmo: {
      name: 'Assembler 2 (Piercing Mag)',
      tab: 'defense', tier: 2,
      desc: 'Crafts Piercing Mags (2x turret damage). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'military2'],
      role: 'crafter', recipe: 'piercingMag', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerCannonShell: {
      name: 'Assembler 2 (Cannon Shell)',
      tab: 'defense', tier: 2,
      desc: 'Crafts Cannon Shells for Artillery Turrets (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'military2'],
      role: 'crafter', recipe: 'cannonShell', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    gunTurret: {
      name: 'Gun Turret',
      tab: 'defense',
      desc: 'Defends perimeter against Biter waves using Firearm or Piercing Magazines.',
      cost: { ironPlate: 20, copperPlate: 10, ironGear: 10 },
      unlockFn: (st) => !!st.tech.military || (st.buildings.gunTurret || 0) > 0,
      role: 'turret'
    },
    laserTurret: {
      name: 'Laser Turret',
      tab: 'defense',
      desc: 'High-energy defense turret. Draws 24 kW passive + burst power.',
      cost: { steelPlate: 20, greenCircuit: 20, battery: 12 },
      reqTech: 'laserTurrets',
      role: 'laser', kwDraw: 24
    },
    
    // ── Advanced Defense ──
    artilleryTurret: {
      name: 'Artillery Turret',
      tab: 'defense',
      desc: 'Long-range artillery turret with AoE damage. Draws 300 kW.',
      cost: { steelPlate: 100, cannonShell: 10, stoneBrick: 50 },
      reqTech: 'military2',
      role: 'artillery', kwDraw: 300
    },

    // ── Walls (Wave Damage Soak) ──
    stoneWall: {
      name: 'Stone Wall',
      tab: 'defense',
      desc: 'Absorbs biter wave damage. Durable but degrades.',
      cost: { stoneBrick: 10 },
      reqTech: 'military',
      role: 'wall', wallHP: 400
    },
    steelWall: {
      name: 'Steel Wall',
      tab: 'defense',
      desc: 'Reinforced wall. Far more wave damage absorbed.',
      cost: { steelPlate: 10 },
      reqTechs: ['automation2', 'military2'],
      role: 'wall', wallHP: 2000
    },

    // ── Space Platforms (unlocked after first Rocket Silo launch) ──
    spacePlatformHub: {
      name: 'Space Platform Hub',
      tab: 'space', cat: 'platform',
      desc: 'Orbital platform foundation. Provides a 5 MW platform grid for platform modules — no pollution, no fuel.',
      cost: { steelPlate: 400, blueCircuit: 150, engineUnit: 50, pipe: 200 },
      unlockFn: (st) => (st.rocketsLaunched || 0) >= 1 || (st.buildings.spacePlatformHub || 0) > 0,
      role: 'solar', kwOut: 5000
    },
    asteroidCollector: {
      name: 'Asteroid Collector',
      tab: 'space', cat: 'platform',
      desc: 'Harvests metallic asteroids for platform science (0.25 chunks/s). No patches deplete.',
      cost: { steelPlate: 50, engineUnit: 20, greenCircuit: 20, pipe: 20 },
      unlockFn: (st) => (st.buildings.spacePlatformHub || 0) > 0,
      role: 'oil', output: 'asteroidChunk', ratePerSec: 0.25, kwDraw: 200, pollutionPerMin: 0
    },
    spaceLab: {
      name: 'Space Lab',
      tab: 'space', cat: 'platform',
      desc: 'Synthesizes Space Science from asteroid chunks (1 pack / 5s at full load).',
      cost: { steelPlate: 100, blueCircuit: 50, engineUnit: 10 },
      unlockFn: (st) => (st.buildings.spacePlatformHub || 0) > 0,
      role: 'crafter', recipe: 'platformSpaceScience', speedMilli: 1000, kwDraw: 150, pollutionPerMin: 0
    },
    
    // ── Asteroid Crushing (Multi-stage mining option) ──
    asteroidCrusher: {
      name: 'Asteroid Crusher',
      tab: 'space', cat: 'platform',
      desc: 'Crushes asteroid chunks into Holmium Plate (1 plate / 2s at 100%). Draws 100 kW.',
      cost: { steelPlate: 20, ironGear: 10, pipe: 5 },
      unlockFn: (st) => (st.buildings.spacePlatformHub || 0) > 0,
      role: 'crusher', recipe: 'asteroidCrush', speedMilli: 1000, kwDraw: 100, pollutionPerMin: 0
    },

    // ── Vulcanus: Foundry & Tungsten ──
    bigMiningDrill: {
      name: 'Big Mining Drill',
      tab: 'space', cat: 'vulcanus',
      desc: 'Colossal electric drill for Vulcanus tungsten fields (1.0/s). Draws 400 kW.',
      cost: { steelPlate: 30, engineUnit: 5, redCircuit: 10 },
      reqTech: 'vulcanus',
      role: 'edrill', ore: 'tungstenOre', ratePerSec: 1.0, kwDraw: 400, pollutionPerMin: 25
    },
    foundry: {
      name: 'Foundry',
      tab: 'space', cat: 'vulcanus',
      desc: 'Vulcanus mega-foundry. Smelts 2x Tungsten Ore at double speed. Zero pollution over baseline.',
      cost: { steelPlate: 25, engineUnit: 5 },
      reqTech: 'vulcanus',
      role: 'smelter', recipe: 'tungstenPlate', speedMilli: 2000, kwDraw: 500, pollutionPerMin: 3
    },
    assemblerMetallurgicSci: {
      name: 'Assembler 2 (Metallurgic Sci)',
      tab: 'space', cat: 'vulcanus', tier: 2,
      desc: 'Crafts Metallurgic Science packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 3, ironGear: 5, greenCircuit: 4 },
      reqTech: 'metallurgicScience',
      role: 'crafter', recipe: 'metallurgicScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },

    // ── Fulgora: Recycling, Holmium & Superconductors ──
    scrapCollector: {
      name: 'Scrap Collector',
      tab: 'space', cat: 'fulgora',
      desc: 'Sweeps Fulgora debris fields (0.80 scrap/s). Draws 150 kW.',
      cost: { ironPlate: 10, steelPlate: 10, greenCircuit: 5 },
      reqTech: 'fulgora',
      role: 'edrill', ore: 'scrap', ratePerSec: 0.8, kwDraw: 150, pollutionPerMin: 8
    },
    recycler: {
      name: 'Recycler',
      tab: 'space', cat: 'fulgora',
      desc: 'Shreds 3 Scrap into 2 Holmium Plates. Draws 250 kW.',
      cost: { steelPlate: 10, greenCircuit: 5, pipe: 5 },
      reqTech: 'fulgora',
      role: 'crafter', recipe: 'holmiumPlate', speedMilli: 1000, kwDraw: 250, pollutionPerMin: 3
    },
    assemblerSuperconductor: {
      name: 'Assembler 2 (Superconductor)',
      tab: 'space', cat: 'fulgora', tier: 2,
      desc: 'Crafts Superconductors (2x per cycle). Draws 150 kW.',
      cost: { steelPlate: 3, ironGear: 5, greenCircuit: 3 },
      reqTech: 'fulgora',
      role: 'crafter', recipe: 'superconductor', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerElectromagneticSci: {
      name: 'Assembler 2 (Electromagnetic Sci)',
      tab: 'space', cat: 'fulgora', tier: 2,
      desc: 'Crafts Electromagnetic Science packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 3, ironGear: 5, greenCircuit: 4 },
      reqTech: 'electromagneticScience',
      role: 'crafter', recipe: 'electromagneticScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },

    // ── Gleba: Biochamber & Agricultural Science ──
    yumakoHarvester: {
      name: 'Yumako Harvester',
      tab: 'space', cat: 'gleba',
      desc: 'Harvests Yumako growth on Gleba (0.60/s). Gentle bio-loop — no decay. Draws 90 kW.',
      cost: { ironPlate: 15, steelPlate: 5, engineUnit: 3 },
      reqTech: 'gleba',
      role: 'edrill', ore: 'yumako', ratePerSec: 0.6, kwDraw: 90, pollutionPerMin: 4
    },
    biochamber: {
      name: 'Biochamber',
      tab: 'space', cat: 'gleba',
      desc: 'Bio-reactor: 2 Yumako → 1 Yumako Mash per cycle. Draws 150 kW.',
      cost: { steelPlate: 10, pipe: 10, greenCircuit: 5 },
      reqTech: 'gleba',
      role: 'crafter', recipe: 'yumakoMash', speedMilli: 1000, kwDraw: 150, pollutionPerMin: 3
    },
    assemblerAgriculturalSci: {
      name: 'Assembler 2 (Agricultural Sci)',
      tab: 'space', cat: 'gleba', tier: 2,
      desc: 'Crafts Agricultural Science packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 3, ironGear: 5, greenCircuit: 4 },
      reqTech: 'agriculturalScience',
      role: 'crafter', recipe: 'agriculturalScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    },

    // ── Aquilo: Cryogenic & Fusion ──
    lithiumExtractor: {
      name: 'Lithium Extractor',
      tab: 'space', cat: 'aquilo',
      desc: 'Extracts Lithium Ore from Aquilo ice fields (0.50/s). Draws 300 kW.',
      cost: { steelPlate: 20, redCircuit: 10, engineUnit: 5 },
      reqTech: 'aquilo',
      role: 'edrill', ore: 'lithiumOre', ratePerSec: 0.5, kwDraw: 300, pollutionPerMin: 10
    },
    cryogenicPlant: {
      name: 'Cryogenic Plant',
      tab: 'space', cat: 'aquilo',
      desc: 'Refines 2 Lithium Ore → 1 Lithium per cycle. Draws 300 kW.',
      cost: { steelPlate: 15, pipe: 10, redCircuit: 5 },
      reqTech: 'aquilo',
      role: 'crafter', recipe: 'lithium', speedMilli: 1000, kwDraw: 300, pollutionPerMin: 3
    },
    fusionReactor: {
      name: 'Fusion Reactor',
      tab: 'space', cat: 'aquilo',
      desc: 'Runs cleanly on 1 Lithium per 40s. Generates 25,000 kW.',
      cost: { steelPlate: 100, blueCircuit: 50, battery: 25, engineUnit: 25 },
      reqTech: 'aquilo',
      role: 'fusion', kwOut: 25000
    },
    assemblerCryogenicSci: {
      name: 'Assembler 2 (Cryogenic Sci)',
      tab: 'space', cat: 'aquilo', tier: 2,
      desc: 'Crafts Cryogenic Science packs (0.75 speed). Draws 150 kW.',
      cost: { steelPlate: 3, ironGear: 5, greenCircuit: 4 },
      reqTech: 'cryogenicScience',
      role: 'crafter', recipe: 'cryogenicScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
    }
  };

  // =========================================================================
  // 5. TECHNOLOGIES & INFINITE RESEARCH
  // =========================================================================
  const TECH_DEFS = {
    automation: {
      name: 'Automation',
      desc: 'Unlocks Assembling Machines for Iron Gears and Red Science.',
      packs: { redScience: 10 }, timeSec: 10, prereqs: []
    },
    logistics: {
      name: 'Logistics',
      desc: 'Unlocks Logistics insights and +10% smelter & crafter speed.',
      packs: { redScience: 20 }, timeSec: 15, prereqs: []
    },
    military: {
      name: 'Military',
      desc: 'Unlocks Gun Turrets and automated Firearm Magazines.',
      packs: { redScience: 10 }, timeSec: 15, prereqs: []
    },
    electronics: {
      name: 'Electronics',
      desc: 'Unlocks Electric Mining Drills, Radars, and automated Circuits.',
      packs: { redScience: 30 }, timeSec: 15, prereqs: ['automation']
    },
    steelProcessing: {
      name: 'Steel Processing',
      desc: 'Unlocks Steel Plates, Steel Furnaces (2x speed), and Steel Warehouses.',
      // v2 Batch 5 pacing fix: 50 -> 30 red science. Playtest evidence: the
      // 50-pack cost landed entirely in the pack-starved pre-electronics era
      // (red-sci throughput ~0.05-0.2/s there) and produced a ~20k-tick
      // no-progress window around this tech. 30 matches Electronics (the
      // tech-4 cost in the same era) — tech 5 no longer costs more than
      // tech 4. See the batch-5 report for the full investigation.
      packs: { redScience: 30 }, timeSec: 20, prereqs: []
    },
    military2: {
      name: 'Military 2',
      desc: 'Unlocks Piercing Rounds Magazines (2x Gun Turret damage) and Artillery Turrets.',
      packs: { redScience: 20, greenScience: 20 }, timeSec: 15, prereqs: ['military', 'steelProcessing']
    },
    logisticScience: {
      name: 'Logistic Science Pack',
      desc: 'Unlocks Green Science automation.',
      packs: { redScience: 75 }, timeSec: 25, prereqs: ['automation']
    },
    automation2: {
      name: 'Automation 2',
      desc: 'Unlocks faster Assembler 2 machines (0.75 speed).',
      packs: { redScience: 40, greenScience: 40 }, timeSec: 20, prereqs: ['automation', 'steelProcessing', 'electronics', 'logisticScience']
    },
    logistics2: {
      name: 'Logistics 2',
      desc: 'Improves factory logistics (+15% smelter & crafter speed).',
      packs: { redScience: 150, greenScience: 150 }, timeSec: 30, prereqs: ['logistics', 'logisticScience']
    },
    engine: {
      name: 'Engine',
      desc: 'Unlocks Engine Units for trains and chemical science.',
      packs: { redScience: 100, greenScience: 100 }, timeSec: 25, prereqs: ['steelProcessing', 'logisticScience', 'automation2']
    },
    railway: {
      name: 'Railway',
      desc: 'Unlocks Cargo Trains to haul distant Radar-discovered ore.',
      packs: { redScience: 150, greenScience: 150 }, timeSec: 30, prereqs: ['engine', 'logistics2']
    },
    solarEnergy: {
      name: 'Solar Energy',
      desc: 'Unlocks Solar Panels for clean 60 kW power.',
      packs: { redScience: 200, greenScience: 200 }, timeSec: 30, prereqs: ['electronics', 'steelProcessing', 'logisticScience']
    },
    oilProcessing: {
      name: 'Oil Processing',
      desc: 'Unlocks Pumpjacks to extract Crude Oil.',
      packs: { redScience: 100, greenScience: 100 }, timeSec: 30, prereqs: ['steelProcessing', 'logisticScience']
    },
    plastics: {
      name: 'Plastics',
      desc: 'Unlocks Plastic Bars from Coal and Crude Oil.',
      packs: { redScience: 150, greenScience: 150 }, timeSec: 30, prereqs: ['oilProcessing']
    },
    sulfurProcessing: {
      name: 'Sulfur Processing',
      desc: 'Unlocks Sulfur production from Crude Oil.',
      packs: { redScience: 150, greenScience: 150 }, timeSec: 30, prereqs: ['oilProcessing']
    },
    battery: {
      name: 'Battery',
      desc: 'Unlocks Batteries for Laser Turrets and Utility Science.',
      packs: { redScience: 150, greenScience: 150 }, timeSec: 30, prereqs: ['sulfurProcessing']
    },
    advancedElectronics: {
      name: 'Advanced Electronics',
      desc: 'Unlocks Red Circuits (Advanced Circuits).',
      packs: { redScience: 200, greenScience: 200 }, timeSec: 30, prereqs: ['automation2', 'plastics']
    },
    chemicalScience: {
      name: 'Chemical Science Pack',
      desc: 'Unlocks Blue Science automation and infinite research.',
      packs: { redScience: 250, greenScience: 250 }, timeSec: 30, prereqs: ['advancedElectronics', 'engine', 'sulfurProcessing']
    },
    advancedMaterialProcessing2: {
      name: 'Advanced Material Processing 2',
      desc: 'Unlocks Electric Furnaces (2x speed, zero coal burn).',
      packs: { redScience: 250, greenScience: 250, blueScience: 150 }, timeSec: 30, prereqs: ['steelProcessing', 'chemicalScience']
    },
    nuclearPower: {
      name: 'Nuclear Power',
      desc: 'Unlocks Uranium Mining, Centrifuges, and 40 MW Nuclear Reactors.',
      packs: { redScience: 300, greenScience: 300, blueScience: 250 }, timeSec: 35, prereqs: ['chemicalScience', 'advancedElectronics']
    },
    laserTurrets: {
      name: 'Laser Turrets',
      desc: 'Unlocks high-damage Laser Turrets.',
      packs: { redScience: 200, greenScience: 200, blueScience: 100 }, timeSec: 30, prereqs: ['military', 'chemicalScience', 'battery']
    },
    logistics3: {
      name: 'Logistics 3',
      desc: 'Improves factory logistics (+20% smelter & crafter speed).',
      packs: { redScience: 300, greenScience: 300, blueScience: 200 }, timeSec: 30, prereqs: ['logistics2', 'chemicalScience']
    },
    advancedElectronics2: {
      name: 'Advanced Electronics 2',
      desc: 'Unlocks Blue Circuits (Processing Units).',
      packs: { redScience: 300, greenScience: 300, blueScience: 200 }, timeSec: 30, prereqs: ['advancedElectronics', 'chemicalScience']
    },
    lowDensityStructure: {
      name: 'Low Density Structure',
      desc: 'Unlocks Low Density Structures for advanced science.',
      packs: { redScience: 300, greenScience: 300, blueScience: 200 }, timeSec: 30, prereqs: ['plastics', 'steelProcessing', 'chemicalScience']
    },
    productionScience: {
      name: 'Production Science Pack',
      desc: 'Unlocks Purple Science automation.',
      packs: { redScience: 400, greenScience: 400, blueScience: 300 }, timeSec: 45, prereqs: ['advancedElectronics2']
    },
    automation3: {
      name: 'Automation 3',
      desc: 'Upgrades all Assembler 2 machines to Tier 3 speed (0.75 -> 1.25x).',
      packs: { redScience: 150, greenScience: 150, blueScience: 150, purpleScience: 150 }, timeSec: 45, prereqs: ['automation2', 'productionScience']
    },
    utilityScience: {
      name: 'Utility Science Pack',
      desc: 'Unlocks Yellow Science automation.',
      packs: { redScience: 400, greenScience: 400, blueScience: 300 }, timeSec: 45, prereqs: ['advancedElectronics2', 'lowDensityStructure', 'battery']
    },
    rocketSilo: {
      name: 'Rocket Silo',
      desc: 'Unlocks the Rocket Silo to launch satellites & win Base Game.',
      packs: { redScience: 600, greenScience: 600, blueScience: 600, purpleScience: 600, yellowScience: 600 }, timeSec: 60, prereqs: ['utilityScience', 'productionScience', 'lowDensityStructure']
    },
    // ── Space Age expansion (Vulcanus → Fulgora → Gleba → Aquilo → Promethium) ──
    vulcanus: {
      name: 'Vulcanus Expedition',
      desc: 'Unlocks Tungsten mining (Big Mining Drills) and the Foundry.',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200 }, timeSec: 45, prereqs: ['rocketSilo']
    },
    metallurgicScience: {
      name: 'Metallurgic Science Pack',
      desc: 'Unlocks Metallurgic Science automation (Vulcanus).',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200 }, timeSec: 45, prereqs: ['vulcanus']
    },
    fulgora: {
      name: 'Fulgora Expedition',
      desc: 'Unlocks Scrap Collectors, Recyclers and Superconductors.',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200, metallurgicScience: 100 }, timeSec: 45, prereqs: ['metallurgicScience']
    },
    electromagneticScience: {
      name: 'Electromagnetic Science Pack',
      desc: 'Unlocks Electromagnetic Science automation (Fulgora).',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200, metallurgicScience: 100 }, timeSec: 45, prereqs: ['fulgora']
    },
    gleba: {
      name: 'Gleba Expedition',
      desc: 'Unlocks Yumako Harvesters and Biochambers.',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200, electromagneticScience: 100 }, timeSec: 45, prereqs: ['electromagneticScience']
    },
    agriculturalScience: {
      name: 'Agricultural Science Pack',
      desc: 'Unlocks Agricultural Science automation (Gleba).',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200, electromagneticScience: 100 }, timeSec: 45, prereqs: ['gleba']
    },
    aquilo: {
      name: 'Aquilo Expedition',
      desc: 'Unlocks Lithium Extraction, Cryogenic Plants and Fusion Reactors.',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200, agriculturalScience: 100 }, timeSec: 60, prereqs: ['agriculturalScience']
    },
    cryogenicScience: {
      name: 'Cryogenic Science Pack',
      desc: 'Unlocks Cryogenic Science automation (Aquilo).',
      packs: { redScience: 200, greenScience: 200, blueScience: 200, purpleScience: 200, yellowScience: 200, agriculturalScience: 100 }, timeSec: 60, prereqs: ['aquilo']
    },
    promethium: {
      name: 'The Shattered Planet',
      desc: 'Unlocks Promethium Mastery — endgame infinite research powered by all Space Age sciences.',
      packs: { metallurgicScience: 150, electromagneticScience: 150, agriculturalScience: 150, cryogenicScience: 150 }, timeSec: 90, prereqs: ['cryogenicScience']
    }
  };

  const INFINITE_TECH_DEFS = {
    miningProd: {
      name: 'Mining Productivity',
      desc: '+10% free ore yield per level (stretches finite patches).',
      baseCost: 500, growth: 1.6,
      packs: ['redScience', 'greenScience', 'blueScience']
    },
    labSpeed: {
      name: 'Lab Research Speed',
      desc: '+20% laboratory research speed per level.',
      baseCost: 500, growth: 1.6,
      packs: ['redScience', 'greenScience', 'blueScience']
    },
    physDamage: {
      name: 'Physical Projectile Damage',
      desc: '+15% Gun Turret effectiveness per level.',
      baseCost: 400, growth: 1.5,
      packs: ['redScience', 'greenScience', 'blueScience']
    },
    workerSpeed: {
      name: 'Worker Robot Speed',
      desc: '+20% Engineer handcraft speed per level.',
      baseCost: 400, growth: 1.5,
      packs: ['redScience', 'greenScience', 'blueScience']
    },
    promethiumMastery: {
      name: 'Promethium Mastery',
      desc: '+10% mining yield, +10% lab speed, +15% turret damage per level (all Space Age sciences).',
      baseCost: 150, growth: 1.75,
      packs: ['metallurgicScience', 'electromagneticScience', 'agriculturalScience', 'cryogenicScience'],
      reqTech: 'promethium'
    }
  };

  // =========================================================================
  // 5b. V2: PLATE STAT TRACKING & ACHIEVEMENTS
  // =========================================================================

  // Resources counted toward the platesProduced lifetime stat (v2 stats/achievements).
  const PLATE_STAT_RES = {
    ironPlate: true,
    copperPlate: true,
    steelPlate: true,
    holmiumPlate: true,
    tungstenPlate: true
  };

  // Achievement definitions (v2). Stable order — getAchievementList() mirrors
  // this array. Conditions are evaluated every tick by _checkAchievements().
  const ACHIEVEMENT_DEFS = [
    { id: 'first_plate',     name: 'First Plate',        desc: 'Produce your first Iron Plate.' },
    { id: 'first_assembler', name: 'Assembly Line',      desc: 'Own an Assembler.' },
    { id: 'first_power',     name: 'Power Grid Online',  desc: 'Own a Boiler.' },
    { id: 'evo_awakening',   name: 'Early Warning',      desc: 'Let evolution rise to 0.015 — the locals have noticed.' },
    { id: 'first_repel',     name: 'First Stand',        desc: 'Survive your first repelled biter wave.' },
    { id: 'fortified',       name: 'Fortified',          desc: 'Own a Stone or Steel Wall.' },
    { id: 'clean_air',       name: 'Clean Air',          desc: 'Scrub 50% or more of raw pollution in a single tick.' },
    { id: 'nest_crusher',    name: 'Nest Buster',        desc: 'Destroy a biter nest with artillery.' },
    { id: 'to_the_stars',    name: 'To the Stars',       desc: 'Launch your first rocket.' },
    { id: 'orbital_industry',name: 'Orbital Industry',   desc: 'Own a Space Platform Hub.' },
    { id: 'researcher',      name: 'Researcher',         desc: 'Complete 10 technologies.' },
    { id: 'scientist',       name: 'Scientist',          desc: 'Complete 25 technologies.' },
    { id: 'millionaire',     name: 'Millionaire',        desc: 'Hold 10,000+ of any single resource.' },
    { id: 'survivor',        name: 'Survivor',           desc: 'Survive 25 repelled biter waves.' },
    { id: 'ascension',       name: 'Ascension',          desc: 'Launch a New Escape Pod (prestige).' },
    // v2 Batch 4: endgame goal. Unlocking ALSO sets st.protocolComplete
    // (grants a permanent +5% production bonus via getProductionMult, and
    // survives prestige like any achievement).
    { id: 'protocol_complete', name: 'Protocol Complete', desc: 'Reach Promethium Mastery 5 and launch 10 rockets — master the factory.' }
  ];

  // =========================================================================
  // 5b. DIFFICULTY MODES (v2 Batch 5)
  // =========================================================================
  // Biter-pressure tiers, keyed by st.difficulty. evoMult scales the evolution
  // accrual rate in _stepBiters; waveMult scales the computed wave strength
  // AFTER the existing nest scaling. 'normal' is exactly the pre-Batch-5
  // behavior (both multipliers 1.0 — IEEE multiplication by 1.0 is exact).
  //
  // Reward note: difficulty is a pressure modifier ONLY — no rewards,
  // achievements, or prestige bonuses are tied to it (deliberately kept out
  // of scope for Batch 5; see the batch report for the proposal discussion).
  const DIFFICULTY_DEFS = {
    normal: {
      key: 'normal',
      name: 'Normal',
      desc: 'Standard biter pressure.',
      evoMult: 1.0,
      waveMult: 1.0
    },
    expert: {
      key: 'expert',
      name: 'Expert',
      desc: 'Biters evolve 50% faster and hit 25% harder.',
      evoMult: 1.5,
      waveMult: 1.25
    },
    nightmare: {
      key: 'nightmare',
      name: 'Nightmare',
      desc: 'Biters evolve 2.2x faster and hit 60% harder. For veteran factory commanders.',
      evoMult: 2.2,
      waveMult: 1.6
    }
  };

  // =========================================================================
  // 6. SIMULATION CLASS (ZERO DOM ACCESS)
  // =========================================================================
  class FactorySimulation {
    constructor(savedState = null) {
      this.state = this.getInitialState();
      this.logVersion = 1;
      this.telemetry = this._createInitialTelemetry();
      this._nextBuildId = 1;
      this._oilOverflowWarnCd = 0; // v2: anti-spam cooldown for the oil-overflow warning
      this._resetRateWindow();

      if (savedState && typeof savedState === 'object') {
        this.importState(savedState);
      }
    }

    _resetRateWindow() {
      const n = SIM_CONFIG.rateWindowBuckets;
      this._rateBuckets = Array.from({ length: n }, () => ({ prod: {}, cons: {} }));
      this._rateTotalsProd = {};
      this._rateTotalsCons = {};
      this._rateBucketIdx = 0;
      this._rateBucketSubTick = 0;
      this._rateWindowTicks = 0;
      // v2 Batch 3: rail flow telemetry is session-scoped too — cleared here
      // so a fresh boot, save import, or prestige never inherits stale
      // per-ore inflow / saturation trackers.
      this._railFlowEma = {};    // ore -> smoothed items/s delivered through the line
      this._railSatTicks = {};   // ore -> consecutive ticks at >= 90% capacity
      this._railSatWarnCd = {};  // ore -> ticks until the saturation log may re-fire
      this._railTickCapped = {}; // ore -> true when the line budget ran out this tick
    }

    _createInitialTelemetry() {
      const busChannels = {};
      for (const ch of BUS_CHANNELS) {
        busChannels[ch.id] = { lanes: ch.id === 'ore' ? 1 : 0, usedPerSec: 0, capPerSec: 15, speedMult: 1, saturated: false };
      }
      return {
        rates: {},
        prodByRes: {},
        consByRes: {},
        kwProduced: 0,
        kwDemand: 0,
        powerSat: 1,
        burnerSat: 1,
        hasBurners: false,
        coalBurnPerSec: 0,
        beltUsed: 0,
        beltCap: 15,
        beltDamage: 0,
        busChannels,
        busAnyBottleneck: false,
        pollutionPerMin: 0,
        scrubbedPerMin: 0,
        spm: 0,
        researchStalled: false,
        busThroughputUsed: 0,
        // v2 Batch 2: true when crudeOil >= 95% of its storage cap
        oilOverflow: false,
        // v2 Batch 4: accumulator energy storage (kJ stored, kJ capacity,
        // 0-100 pct — 0 when there is no accumulator capacity)
        storedEnergyKJ: 0,
        storedEnergyCapacity: 0,
        energyStoragePct: 0
      };
    }

    getInitialState() {
      return {
        resources: {},
        discovered: {},
        patches: {
          ironOre: 35000,
          copperOre: 28000,
          coal: 30000,
          stone: 20000,
          uraniumOre: 8000,
          tungstenOre: 6000,
          scrap: 9000,
          yumako: 9000,
          lithiumOre: 5000
        },
        lowOreWarned: {},
        minReserve: {},
        globalMinReserve: 5,
        // v2 Batch 2: Requester Station configs — per building key
        // { resource: '<resKey>', target: <number> }. Empty by default.
        requesterConfig: {},
        // v2 Batch 3: rail lines — [{ ore: '<resKey>', trains: <int> }]. One
        // line per active Train Depot; assigned trains boost their ore (+50%
        // drill yield, throttled by line throughput) instead of granting the
        // global +25% mining bonus.
        railLines: [],
        buildings: {},
        activeBuildings: {},
        hiddenBuildings: {},
        hiddenActions: {},
        crafterProgress: {},
        crafterLoaded: {},
        boilerFuelKJ: 0,
        burnerFuelKJ: 0,
        reactorFuelKJ: 0,
        fusionFuelKJ: 0,
        // v2 Batch 4: energy stored in Accumulators (kJ; 0..getAccumulatorCapacity())
        storedEnergyKJ: 0,
        beltTier: 0,
        busLanes: 1,
        busAlloc: { ore: 1 },
        sectorRadius: 0,
        radarScanProgress: 0,
        rocketsLaunched: 0,
        tech: {},
        techProgress: {},
        infiniteTech: {},
        activeResearch: null,
        researchProgressSec: 0,
        researchQueue: [],
        handcraftQueue: [],
        handcraftProgress: 0,
        smartCraftOnBuild: true,
        evoH: 0,
        evolution: 0,
        waveProgress: 0,
        // v2 Batch 5: biter-pressure tier (DIFFICULTY_DEFS key). Player
        // preference — survives prestige (see doPrestige). Unknown/missing
        // values are sanitized to 'normal' in importState.
        difficulty: 'normal',
        damageLevel: 0, // 0-100 scale (0 = no damage, 100 = completely destroyed)
        damaged: false, // Legacy flag for backward compatibility
        wallHP: 0, // Current total wall integrity (0 = no walls standing)
        nests: 2, // Active biter nests (scale wave strength; artillery destroys them)
        nestKillProgress: 0, // Artillery repel-wave credit toward destroying a nest
        // v2: achievements (id -> unlock timestamp) & lifetime stat counters
        achievements: {},
        stats: {
          platesProduced: 0,
          wavesRepelled: 0,
          wavesBreached: 0,
          beltRepairs: 0,
          wallRepairs: 0,
          nestsDestroyed: 0,
          techsCompleted: 0
        },
        // v2: prestige ("New Escape Pod") — permanent production multiplier
        prestigeCount: 0,
        prestigePoints: 0,
        // v2 Batch 4: endgame goal flag — set when the 'protocol_complete'
        // achievement unlocks; grants +5% permanent production (persists
        // through prestige).
        protocolComplete: false,
        // v2: persisted net-rate snapshot for offline progress on fresh boot
        lastRates: {},
        logs: [
          { text: 'Escape pod crashed on Nauvis. Salvage nearby iron outcrops to begin.', type: 'info' }
        ],
        lastSaveTime: Date.now()
      };
    }

    importState(parsed) {
      // Guard against direct-API misuse (null/undefined/primitives) instead
      // of throwing mid-spread; callers must handle the false return.
      if (!parsed || typeof parsed !== 'object') return false;
      const base = this.getInitialState();
      // v2 Batch 2: requester configs — keep only well-formed entries (known
      // RESOURCE_DEFS key + finite target in 1..1e6); old saves simply keep {}.
      const reqCfg = {};
      if (parsed.requesterConfig && typeof parsed.requesterConfig === 'object' && !Array.isArray(parsed.requesterConfig)) {
        for (const [bKey, cfg] of Object.entries(parsed.requesterConfig)) {
          if (!cfg || typeof cfg !== 'object') continue;
          const res = cfg.resource;
          const tgt = Number(cfg.target);
          if (typeof res === 'string' && RESOURCE_DEFS[res] &&
              Number.isFinite(tgt) && tgt >= 1 && tgt <= 1e6) {
            reqCfg[bKey] = { resource: res, target: tgt };
          }
        }
      }
      this.state = {
        ...base,
        ...parsed,
        requesterConfig: reqCfg,
        resources: { ...base.resources, ...(parsed.resources || {}) },
        discovered: { ...base.discovered, ...(parsed.discovered || {}) },
        patches: { ...base.patches, ...(parsed.patches || {}) },
        lowOreWarned: { ...base.lowOreWarned, ...(parsed.lowOreWarned || {}) },
        minReserve: { ...(parsed.minReserve || {}) },
        // Older saves predate the global default; keep their previous
        // no-default behavior instead of unexpectedly holding back resources.
        globalMinReserve: Object.prototype.hasOwnProperty.call(parsed, 'globalMinReserve')
          ? parsed.globalMinReserve
          : 0,
        buildings: { ...base.buildings, ...(parsed.buildings || {}) },
        activeBuildings: { ...(parsed.activeBuildings || {}) },
        hiddenBuildings: { ...(parsed.hiddenBuildings || {}) },
        hiddenActions: { ...(parsed.hiddenActions || {}) },
        crafterProgress: { ...base.crafterProgress, ...(parsed.crafterProgress || {}) },
        crafterLoaded: { ...(parsed.crafterLoaded || {}) },
        busAlloc: parsed.busAlloc ? { ...parsed.busAlloc } : { ...base.busAlloc },
        tech: { ...base.tech, ...(parsed.tech || {}) },
        techProgress: { ...base.techProgress, ...(parsed.techProgress || {}) },
        infiniteTech: { ...base.infiniteTech, ...(parsed.infiniteTech || {}) },
        // Non-string queue entries (e.g. 42 from a hand-edited save) would
        // dequeue into activeResearch and crash _stepResearch every tick —
        // drop them here; corrupt STRING tokens are handled at research time.
        researchQueue: Array.isArray(parsed.researchQueue)
          ? parsed.researchQueue.filter((e) => typeof e === 'string')
          : [],
        handcraftQueue: Array.isArray(parsed.handcraftQueue) ? [...parsed.handcraftQueue] : [],
        // v2 fields — old saves simply lack these and keep the base defaults
        achievements: parsed.achievements && typeof parsed.achievements === 'object'
          ? { ...parsed.achievements }
          : { ...base.achievements },
        stats: parsed.stats && typeof parsed.stats === 'object'
          ? { ...base.stats, ...parsed.stats }
          : { ...base.stats },
        logs: Array.isArray(parsed.logs) && parsed.logs.length > 0 ? [...parsed.logs] : base.logs
      };
      // Backwards-compat: saves from before the graduated belt-damage system
      // have no damageLevel — default to 0 and re-sync the legacy `damaged`
      // flag so old loads can still take (and later repair) belt damage.
      const dmgLevel = Number(this.state.damageLevel);
      this.state.damageLevel = Number.isFinite(dmgLevel) ? Math.max(0, Math.min(100, dmgLevel)) : 0;
      this.state.damaged = this.state.damageLevel > 0;

      // Backwards-compat: saves from before the wall/nest systems simply keep
      // the getInitialState() defaults above (wallHP 0, nests 2) via the spread.
      const wallHP = Number(this.state.wallHP);
      this.state.wallHP = Number.isFinite(wallHP) ? Math.max(0, wallHP) : 0;
      const nests = Number(this.state.nests);
      this.state.nests = Number.isFinite(nests) ? Math.max(0, Math.min(12, Math.round(nests))) : 2;
      const nkp = Number(this.state.nestKillProgress);
      this.state.nestKillProgress = Number.isFinite(nkp) ? Math.max(0, nkp) : 0;

      // Numeric hygiene: hand-edited or corrupted saves must not poison the sim
      // with NaN / negative / out-of-range values (division by zero, stuck wave
      // progress, unbuyable machines, NaN resources…). Clamp everything to sane.
      const st = this.state;
      const numOr = (v, def, min, max) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return def;
        return Math.max(min, Math.min(max, n));
      };
      st.busLanes = Math.max(1, Math.round(numOr(st.busLanes, 1, 1, 999)));
      st.beltTier = Math.round(numOr(st.beltTier, 0, 0, BELT_TIERS.length - 1));
      st.sectorRadius = Math.max(0, Math.floor(numOr(st.sectorRadius, 0, 0, 1e9)));
      st.radarScanProgress = Math.max(0, numOr(st.radarScanProgress, 0, 0, Infinity));
      st.rocketsLaunched = Math.max(0, Math.floor(numOr(st.rocketsLaunched, 0, 0, 1e9)));
      // v2: lastRates snapshot must be a plain object (applyOfflineProgress
      // also filters entries on read, but keep state itself clean)
      if (!st.lastRates || typeof st.lastRates !== 'object' || Array.isArray(st.lastRates)) {
        st.lastRates = {};
      }
      st.evoH = Math.max(0, numOr(st.evoH, 0, 0, Infinity));
      st.evolution = numOr(st.evolution, 0, 0, 1);
      st.waveProgress = numOr(st.waveProgress, 0, 0, 100);
      // v2 Batch 5: difficulty — keep only real DIFFICULTY_DEFS keys. Old
      // saves (pre-difficulty), hand-edited junk, and prototype-chain traps
      // ('toString'/'constructor') all fall back to 'normal'.
      st.difficulty = typeof st.difficulty === 'string' &&
        Object.prototype.hasOwnProperty.call(DIFFICULTY_DEFS, st.difficulty)
        ? st.difficulty
        : 'normal';
      st.globalMinReserve = Math.max(0, Math.floor(numOr(st.globalMinReserve, 0, 0, 1e9)));
      st.researchProgressSec = Math.max(0, numOr(st.researchProgressSec, 0, 0, Infinity));
      st.handcraftProgress = Math.max(0, numOr(st.handcraftProgress, 0, 0, Infinity));
      st.boilerFuelKJ = Math.max(0, numOr(st.boilerFuelKJ, 0, 0, Infinity));
      st.burnerFuelKJ = Math.max(0, numOr(st.burnerFuelKJ, 0, 0, Infinity));
      st.reactorFuelKJ = Math.max(0, numOr(st.reactorFuelKJ, 0, 0, Infinity));
      st.fusionFuelKJ = Math.max(0, numOr(st.fusionFuelKJ, 0, 0, Infinity));
      for (const k of Object.keys(st.resources)) {
        st.resources[k] = Math.max(0, numOr(st.resources[k], 0, 0, Infinity));
      }
      for (const k of Object.keys(st.patches)) {
        st.patches[k] = Math.max(0, numOr(st.patches[k], 0, 0, Infinity));
      }
      for (const k of Object.keys(st.buildings)) {
        st.buildings[k] = Math.max(0, Math.floor(numOr(st.buildings[k], 0, 0, 1e9)));
      }
      for (const k of Object.keys(st.activeBuildings)) {
        st.activeBuildings[k] = Math.max(0, Math.floor(numOr(st.activeBuildings[k], 0, 0, 1e9)));
      }
      for (const k of Object.keys(st.crafterProgress)) {
        st.crafterProgress[k] = Math.max(0, numOr(st.crafterProgress[k], 0, 0, Infinity));
      }
      for (const k of Object.keys(st.crafterLoaded)) {
        st.crafterLoaded[k] = !!st.crafterLoaded[k];
      }
      for (const k of Object.keys(st.minReserve)) {
        if (!RESOURCE_DEFS[k]) {
          delete st.minReserve[k];
          continue;
        }
        st.minReserve[k] = Math.max(0, Math.floor(numOr(st.minReserve[k], 0, 0, 1e9)));
      }
      for (const k of Object.keys(st.techProgress)) {
        st.techProgress[k] = Math.max(0, numOr(st.techProgress[k], 0, 0, Infinity));
      }
      for (const k of Object.keys(st.infiniteTech)) {
        st.infiniteTech[k] = Math.max(0, Math.floor(numOr(st.infiniteTech[k], 0, 0, 1e6)));
      }

      // v2: achievements / stats / prestige hygiene. Old saves (pre-v2) simply
      // keep the getInitialState() defaults via the spread above; corrupt or
      // hand-edited values are clamped like everything else.
      const ACH_IDS = new Set(ACHIEVEMENT_DEFS.map((d) => d.id));
      const ach = {};
      for (const [k, v] of Object.entries(st.achievements || {})) {
        const ts = Number(v);
        if (ACH_IDS.has(k) && Number.isFinite(ts) && ts > 0) ach[k] = ts;
      }
      st.achievements = ach;
      const parsedStats = parsed.stats && typeof parsed.stats === 'object' ? parsed.stats : {};
      const stats = {};
      for (const k of Object.keys(base.stats)) {
        stats[k] = Math.max(0, numOr(parsedStats[k], 0, 0, 1e15));
      }
      // Saves from before the stats system had no lifetime counters: seed
      // techsCompleted from the completed base tech count so prestige math
      // doesn't silently zero out for veteran saves.
      if (parsedStats.techsCompleted === undefined) {
        stats.techsCompleted = Object.values(st.tech).filter(Boolean).length;
      }
      st.stats = stats;
      st.prestigeCount = Math.max(0, Math.floor(numOr(st.prestigeCount, 0, 0, 1e9)));
      st.prestigePoints = Math.max(0, numOr(st.prestigePoints, 0, 0, 1e9));

      // Ensure activeBuildings and legacy crafterLoaded default cleanly
      for (const [bKey, owned] of Object.entries(this.state.buildings)) {
        if (this.state.activeBuildings[bKey] === undefined) {
          this.state.activeBuildings[bKey] = owned;
        } else {
          this.state.activeBuildings[bKey] = Math.max(0, Math.min(owned, this.state.activeBuildings[bKey]));
        }
      }
      if (!parsed.crafterLoaded) {
        for (const [bKey, prog] of Object.entries(this.state.crafterProgress)) {
          if (prog > 0) this.state.crafterLoaded[bKey] = true;
        }
      }

      // v2 Batch 4: stored-energy + endgame-flag hygiene. storedEnergyKJ is
      // clamped to [0, accumulator capacity] — old saves (pre-accumulator)
      // keep the 0 default via the spread; hand-edited values (negative,
      // over-cap, NaN) are clamped like everything else. Runs AFTER the
      // activeBuildings defaults above so the capacity reflects owned units.
      // protocolComplete coerces to a strict boolean (corrupt truthy junk
      // like the string "false" still becomes true — matches the !! pattern
      // used for crafterLoaded above).
      st.storedEnergyKJ = Math.max(
        0,
        Math.min(this.getAccumulatorCapacity(), numOr(st.storedEnergyKJ, 0, 0, Infinity))
      );
      st.protocolComplete = !!parsed.protocolComplete;

      // v2 Batch 3: rail lines — keep only well-formed entries (known
      // RESOURCE_DEFS ore, unique per line), coerce trains to a non-negative
      // int clamped to the cargo trains actually owned (a hand-edited save
      // must not inflate line throughput), and cap the array length at the
      // active depot count. Old saves simply keep the [] default.
      const maxRailLines = this.getMaxRailLines();
      const ownedTrains = this.getActiveBuildingCount('cargoTrain');
      const railLines = [];
      const seenOres = new Set();
      let assignedTrains = 0;
      if (Array.isArray(parsed.railLines)) {
        for (const entry of parsed.railLines) {
          if (railLines.length >= maxRailLines) break;
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          const ore = entry.ore;
          if (typeof ore !== 'string' || !RESOURCE_DEFS[ore] || seenOres.has(ore)) continue;
          let trains = Math.floor(Number(entry.trains) || 0);
          if (!Number.isFinite(trains) || trains < 0) trains = 0;
          const maxHold = Math.max(0, ownedTrains - assignedTrains);
          if (trains > maxHold) trains = maxHold;
          railLines.push({ ore, trains });
          seenOres.add(ore);
          assignedTrains += trains;
        }
      }
      st.railLines = railLines;

      let maxBuildId = 0;
      for (const item of this.state.handcraftQueue) {
        if (item.buildId && item.buildId > maxBuildId) maxBuildId = item.buildId;
        if (item.buildAfter && item.buildAfter.buildId && item.buildAfter.buildId > maxBuildId) {
          maxBuildId = item.buildAfter.buildId;
        }
      }
      this._nextBuildId = maxBuildId + 1;
      this.logVersion += 1;
      this._resetRateWindow();
    }

    exportState() {
      this.state.lastSaveTime = Date.now();
      return JSON.parse(JSON.stringify(this.state));
    }

    simulateOffline(elapsedSec) {
      const clampedSec = Math.min(SIM_CONFIG.maxOfflineSec, Math.max(0, elapsedSec));
      if (clampedSec <= 10) return 0;

      const totalTicks = Math.floor(clampedSec * SIM_CONFIG.tps);
      const simTicks = Math.min(totalTicks, SIM_CONFIG.maxOfflineSimTicks);
      for (let i = 0; i < simTicks; i++) {
        this.stepSingleTick();
      }

      if (totalTicks > SIM_CONFIG.maxOfflineSimTicks) {
        const extraSec = (totalTicks - SIM_CONFIG.maxOfflineSimTicks) / SIM_CONFIG.tps;
        for (const [k, rate] of Object.entries(this.telemetry.rates)) {
          if (rate <= 0) continue;
          let gain = rate * extraSec;
          if (this.state.patches[k] !== undefined) {
            const miningProdMult = 1 + 0.10 * (this.state.infiniteTech.miningProd || 0) + 0.10 * (this.state.infiniteTech.promethiumMastery || 0);
            const rawNeeded = gain / miningProdMult;
            const extracted = Math.min(this.state.patches[k], rawNeeded);
            this.state.patches[k] -= extracted;
            gain = extracted * miningProdMult;
          }
          if (gain > 0) this.addResource(k, gain);
        }
      }

      const mins = Math.floor(clampedSec / 60);
      const secs = Math.floor(clampedSec % 60);
      this.addLog(`Offline shift simulated (${mins}m ${secs}s).`, 'good');
      return clampedSec;
    }

    // v2 offline progress: apply a reduced-rate production catch-up based on
    // elapsed wall time since the last save. The app shell (main.js) calls
    // this on boot — the sim never invokes it itself.
    //
    // Simplifications (by design):
    // - Only POSITIVE net rates from telemetry.rates are applied; nothing is
    //   consumed (no fuel/ingredient/ore-patch debits).
    // - Production stops at storage caps (addResource clamps to cap).
    // - Elapsed time is capped at 8 hours; the rate is 50% of live telemetry.
    // Returns null when there is nothing to apply (< 60s elapsed, invalid
    // timestamp, or no telemetry yet on a fresh boot).
    applyOfflineProgress() {
      const st = this.state;
      const last = Number(st.lastSaveTime);
      if (!Number.isFinite(last) || last <= 0) return null;
      const elapsedSec = (Date.now() - last) / 1000;
      if (!Number.isFinite(elapsedSec) || elapsedSec < 60) return null;

      // Prefer live telemetry (in-session); fall back to the persisted
      // snapshot written by stepSingleTick (~1x/sec) so a fresh boot still
      // gets gains from the rates the factory had when the game was saved.
      let rates = this.telemetry && this.telemetry.rates ? this.telemetry.rates : null;
      if (!rates || Object.keys(rates).length === 0) {
        const snap = st.lastRates;
        if (snap && typeof snap === 'object') {
          rates = {};
          for (const [k, v] of Object.entries(snap)) {
            const n = Number(v);
            if (Number.isFinite(n)) rates[k] = n;
          }
          if (Object.keys(rates).length === 0) rates = null;
        } else {
          rates = null;
        }
      }
      if (!rates) return null; // fresh boot, never ran a tick

      const cappedSec = Math.min(elapsedSec, SIM_CONFIG.offlineGainCapSec);
      const gains = {};
      for (const [k, rate] of Object.entries(rates)) {
        if (!(rate > 0)) continue; // only positive net rates; consumption is not debited
        const before = st.resources[k] || 0;
        // Fractional amounts are applied internally; addResource clamps at cap
        this.addResource(k, rate * SIM_CONFIG.offlineRateFraction * cappedSec);
        const applied = (st.resources[k] || 0) - before;
        if (applied > 0) gains[k] = Math.round(applied); // rounded for display
      }

      // Mark the catch-up as consumed so repeated calls don't double-credit
      st.lastSaveTime = Date.now();
      this.addLog('Offline production applied while you were away.', 'good');
      return {
        elapsedSec: Math.floor(elapsedSec),
        cappedSec: Math.floor(cappedSec),
        gains
      };
    }

    // -----------------------------------------------------------------------
    // Prestige ("New Escape Pod")
    // -----------------------------------------------------------------------

    // Points you would earn by resetting right now: 1 per completed base tech
    // plus 5 per rocket launched.
    prestigePointsAvailable() {
      const st = this.state;
      const stats = st.stats || {};
      let techs = Number(stats.techsCompleted);
      if (!Number.isFinite(techs) || techs < 0) {
        // Fallback for saves that never had a stats block: count base techs
        techs = Object.values(st.tech || {}).filter(Boolean).length;
      }
      const rockets = Math.max(0, Math.floor(Number(st.rocketsLaunched) || 0));
      return Math.max(0, Math.floor(techs) + rockets * 5);
    }

    // Prestige multiplier: +10% global production per prestige point.
    // v2 Batch 4: +5% permanent bonus once the endgame goal is earned
    // (st.protocolComplete, set with the 'protocol_complete' achievement;
    // persists through prestige — see doPrestige).
    getProductionMult() {
      const st = this.state;
      const pts = Number(st.prestigePoints) || 0;
      return 1 + 0.10 * Math.max(0, pts) + (st.protocolComplete ? 0.05 : 0);
    }

    canPrestige() {
      const st = this.state;
      return this.prestigePointsAvailable() >= 1 && (st.rocketsLaunched || 0) >= 1;
    }

    // Reset the factory for permanent production points. Achievements,
    // prestige progress and lastSaveTime persist; everything else is fresh.
    doPrestige() {
      if (!this.canPrestige()) return false;
      const st = this.state;
      const gained = this.prestigePointsAvailable();
      const fresh = this.getInitialState();
      fresh.achievements = st.achievements || {};
      // v2 Batch 4: the endgame flag (and its achievement) survive prestige —
      // +5% production is a lifetime accomplishment, not a run reward.
      fresh.protocolComplete = !!st.protocolComplete;
      // v2 Batch 5: difficulty is a player preference, not factory progress —
      // it survives the escape pod (getDifficultyInfo guarantees a valid key).
      fresh.difficulty = this.getDifficultyInfo().key;
      fresh.prestigeCount = (st.prestigeCount || 0) + 1;
      fresh.prestigePoints = (st.prestigePoints || 0) + gained;
      fresh.lastSaveTime = st.lastSaveTime !== undefined ? st.lastSaveTime : Date.now();
      this.state = fresh;
      this.telemetry = this._createInitialTelemetry();
      this._nextBuildId = 1;
      this._resetRateWindow();
      this.addLog(
        `New Escape Pod launched! Factory reset. +${gained} permanent production points (now +${Math.round((this.getProductionMult() - 1) * 100)}%).`,
        'tech'
      );
      this._checkAchievements(); // unlocks 'ascension' immediately
      return true;
    }

    // -----------------------------------------------------------------------
    // Achievements & Stats (v2)
    // -----------------------------------------------------------------------

    // Bump a lifetime stat counter (defensive against missing/corrupt blocks)
    _bumpStat(key, amount = 1) {
      const stats = this.state.stats || (this.state.stats = {});
      const cur = Number(stats[key]);
      stats[key] = Math.max(0, (Number.isFinite(cur) ? cur : 0) + amount);
    }

    // Evaluate un-earned achievement defs; unlock + log on satisfy. Called
    // once per tick from stepSingleTick (cheap: early-outs when all earned).
    _checkAchievements() {
      const st = this.state;
      const earned = st.achievements || (st.achievements = {});
      const pending = ACHIEVEMENT_DEFS.filter((d) => !earned[d.id]);
      if (pending.length === 0) return;

      const stats = st.stats || {};
      const t = this.telemetry;
      const rawPollution = (t.pollutionPerMin || 0) + (t.scrubbedPerMin || 0);
      let maxResource = 0;
      for (const k of Object.keys(st.resources)) {
        const amt = st.resources[k] || 0;
        if (amt > maxResource) maxResource = amt;
      }

      const conditions = {
        first_plate: (stats.platesProduced || 0) >= 1,
        first_assembler: Object.keys(st.buildings).some(
          (k) => k.indexOf('assembler') === 0 && (st.buildings[k] || 0) > 0
        ),
        first_power: (st.buildings.steamPowerUnit || 0) >= 1,
        evo_awakening: (st.evolution || 0) >= 0.015,
        first_repel: (stats.wavesRepelled || 0) >= 1,
        fortified: (st.buildings.stoneWall || 0) >= 1 || (st.buildings.steelWall || 0) >= 1,
        clean_air: (t.scrubbedPerMin || 0) > 0 && (t.scrubbedPerMin || 0) >= 0.5 * rawPollution,
        nest_crusher: (stats.nestsDestroyed || 0) >= 1,
        to_the_stars: (st.rocketsLaunched || 0) >= 1,
        orbital_industry: (st.buildings.spacePlatformHub || 0) >= 1,
        researcher: (stats.techsCompleted || 0) >= 10,
        scientist: (stats.techsCompleted || 0) >= 25,
        millionaire: maxResource >= 10000,
        survivor: (stats.wavesRepelled || 0) >= 25,
        ascension: (st.prestigeCount || 0) >= 1,
        // v2 Batch 4: endgame goal — Promethium Mastery 5 + 10 rockets
        protocol_complete:
          (st.infiniteTech.promethiumMastery || 0) >= 5 &&
          (st.rocketsLaunched || 0) >= 10
      };

      for (const def of pending) {
        if (conditions[def.id]) {
          earned[def.id] = Date.now();
          this.addLog(`Achievement unlocked: ${def.name}!`, 'tech');
          // v2 Batch 4: the endgame achievement ALSO flips the persistent
          // flag that grants the +5% permanent production bonus.
          if (def.id === 'protocol_complete') {
            st.protocolComplete = true;
            this.addLog('THE PROTOCOL IS COMPLETE — +5% permanent production bonus.', 'tech');
          }
        }
      }
    }

    // UI-facing achievement list (stable order = ACHIEVEMENT_DEFS order)
    getAchievementList() {
      const earnedMap = this.state.achievements || {};
      return ACHIEVEMENT_DEFS.map((d) => ({
        id: d.id,
        name: d.name,
        desc: d.desc,
        earned: !!earnedMap[d.id],
        earnedAt: earnedMap[d.id] !== undefined ? earnedMap[d.id] : null
      }));
    }

    // -----------------------------------------------------------------------
    // Logs & Resources
    // -----------------------------------------------------------------------
    addLog(text, type = 'info') {
      this.state.logs.unshift({ text, type });
      if (this.state.logs.length > SIM_CONFIG.maxLogEntries) {
        this.state.logs.pop();
      }
      this.logVersion += 1;
    }

    clearLogs() {
      this.state.logs = [];
      this.logVersion += 1;
    }

    discover(resKey) {
      if (!this.state.discovered[resKey]) {
        this.state.discovered[resKey] = true;
        if (this.state.resources[resKey] === undefined) {
          this.state.resources[resKey] = 0;
        }
        if (resKey === 'ironPlate') {
          this.addLog('First Iron Plate smelted. Handcraft tab unlocked for components.', 'good');
        }
      }
    }

    getStorageCap(resKey) {
      const def = RESOURCE_DEFS[resKey];
      const st = this.state;
      const chests = st.buildings.ironChest || 0;
      const warehouses = st.buildings.steelWarehouse || 0;
      // v2 Batch 2: Storage Tanks are crude-oil fluid buffers (+5,000 each).
      // The cap mechanism is per-building/hardcoded (single capBonus number),
      // so the tank bonus is crudeOil-only — it does not raise other categories.
      const tanks = st.buildings.storageTank || 0;
      if (resKey === 'crudeOil') {
        return SIM_CONFIG.crudeOilBaseCap + chests * 2000 + warehouses * 10000 + tanks * 5000;
      }
      const cat = def ? def.cat : 'inter';
      const base = SIM_CONFIG.baseStorageCap[cat] || 1000;
      return base + chests * 1000 + warehouses * 5000;
    }

    isStorageFull(resKey) {
      return (this.state.resources[resKey] || 0) >= this.getStorageCap(resKey) - 1e-6;
    }

    addResource(resKey, amt, allowOverCap = false) {
      if (!(amt > 0)) return; // also rejects NaN
      this.discover(resKey);
      const prev = this.state.resources[resKey] || 0;
      if (allowOverCap) {
        this.state.resources[resKey] = prev + amt;
        return;
      }
      const cap = this.getStorageCap(resKey);
      this.state.resources[resKey] = Math.max(prev, Math.min(cap, prev + amt));
    }

    canAfford(costObj, mult = 1) {
      for (const [k, v] of Object.entries(costObj)) {
        if ((this.state.resources[k] || 0) < v * mult) return false;
      }
      return true;
    }

    canAffordProduction(costObj) {
      for (const [k, v] of Object.entries(costObj)) {
        const resMin = this.getMinReserve(k);
        if ((this.state.resources[k] || 0) < v + resMin) return false;
      }
      return true;
    }

    getMinReserve(resKey) {
      if (!RESOURCE_DEFS[resKey]) return 0;
      const reserves = this.state.minReserve || {};
      if (Object.prototype.hasOwnProperty.call(reserves, resKey)) return reserves[resKey] || 0;
      return this.state.globalMinReserve || 0;
    }

    setGlobalMinReserve(amount) {
      const val = Number(amount);
      if (!Number.isFinite(val)) return false;
      this.state.globalMinReserve = Math.max(0, Math.min(1e9, Math.floor(val)));
      return true;
    }

    spendCost(costObj, mult = 1) {
      for (const [k, v] of Object.entries(costObj)) {
        const amount = v * mult;
        if (!(amount > 0)) continue; // skip zero/negative/NaN deltas
        this.state.resources[k] = Math.max(0, (this.state.resources[k] || 0) - amount);
      }
    }

    getMaxAffordable(costObj) {
      let max = Infinity;
      for (const [k, v] of Object.entries(costObj)) {
        if (v <= 0) continue;
        const have = this.state.resources[k] || 0;
        max = Math.min(max, Math.floor(have / v));
      }
      return max === Infinity ? 1 : max;
    }

    getMaxSmartAffordable(costObj, forceSmart = false) {
      const directMax = this.getMaxAffordable(costObj);
      if (!forceSmart && !this.state.smartCraftOnBuild) {
        return Math.max(1, directMax);
      }
      if (!this.canAffordOrSmartCraft(costObj, 1, forceSmart).ok) {
        return 1;
      }

      let lo = Math.max(1, directMax);
      let hi = lo;
      while (hi < 512 && this.canAffordOrSmartCraft(costObj, hi * 2, forceSmart).ok) {
        hi *= 2;
      }
      hi = Math.min(512, hi * 2);

      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (this.canAffordOrSmartCraft(costObj, mid, forceSmart).ok) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      return Math.max(1, lo);
    }

    _estimateSmartPlanWork(plan, extraRecipeKey = null, extraCount = 0) {
      let totalCrafts = extraCount;
      let totalTicks = extraRecipeKey && RECIPES[extraRecipeKey]
        ? RECIPES[extraRecipeKey].ticks * extraCount
        : 0;
      for (const step of plan) {
        totalCrafts += step.count;
        totalTicks += (RECIPES[step.recipe]?.ticks || 0) * step.count;
      }
      const workerMult = 1 + 0.20 * (this.state.infiniteTech.workerSpeed || 0);
      const totalSec = totalTicks / (SIM_CONFIG.tps * workerMult);
      return { totalCrafts, totalSec };
    }

    previewBuildingPurchase(bKey, buyMultiplier = 1) {
      const def = BUILDING_DEFS[bKey];
      if (!def) return { ok: false, totalCrafts: 0, totalSec: 0, mult: 1 };

      const mult = buyMultiplier === 'max'
        ? this.getMaxSmartAffordable(def.cost)
        : Math.max(1, buyMultiplier);

      if (this.canAfford(def.cost, mult)) {
        return { ok: true, usedSmart: false, totalCrafts: 0, totalSec: 0, mult, label: `${mult}x ${def.name}` };
      }

      const smart = this.canAffordOrSmartCraft(def.cost, mult);
      if (!smart.ok) return { ok: false, totalCrafts: 0, totalSec: 0, mult };

      const work = this._estimateSmartPlanWork(smart.plan);
      return {
        ok: true,
        usedSmart: true,
        ...work,
        mult,
        label: `${mult}x ${def.name}`
      };
    }

    previewHandcraft(recipeKey, count = 1) {
      const rec = RECIPES[recipeKey];
      if (!rec || count <= 0) return { ok: false, totalCrafts: 0, totalSec: 0, count: 0 };

      let directCrafted = 0;
      const pool = { ...this.state.resources };
      for (let i = 0; i < count; i++) {
        let can = true;
        for (const [k, v] of Object.entries(rec.in)) {
          if ((pool[k] || 0) < v) { can = false; break; }
        }
        if (!can) break;
        for (const [k, v] of Object.entries(rec.in)) pool[k] -= v;
        directCrafted++;
      }

      const remaining = count - directCrafted;
      let smartWork = { totalCrafts: 0, totalSec: 0 };
      let smartCount = 0;
      if (remaining > 0) {
        // Temporarily compute using simulated remaining pool
        for (let n = remaining; n >= 1; n--) {
          const smart = this.canAffordOrSmartCraft(rec.in, n + directCrafted, true);
          if (smart.ok) {
            smartCount = n;
            smartWork = this._estimateSmartPlanWork(smart.plan, recipeKey, n);
            break;
          }
        }
      }

      const totalCount = directCrafted + smartCount;
      if (totalCount === 0) return { ok: false, totalCrafts: 0, totalSec: 0, count: 0 };

      const workerMult = 1 + 0.20 * (this.state.infiniteTech.workerSpeed || 0);
      const directSec = (directCrafted * rec.ticks) / (SIM_CONFIG.tps * workerMult);
      return {
        ok: true,
        totalCrafts: directCrafted + smartWork.totalCrafts,
        totalSec: directSec + smartWork.totalSec,
        count: totalCount,
        label: `${totalCount}x ${RESOURCE_DEFS[recipeKey]?.name || recipeKey}`
      };
    }

    // Resolves direct cost or plans intermediate handcrafts without mutating state
    canAffordOrSmartCraft(costObj, mult = 1, forceSmart = false) {
      if (this.canAfford(costObj, mult)) {
        return { ok: true, usedSmart: false, plan: [], direct: {} };
      }
      if (!forceSmart && !this.state.smartCraftOnBuild) {
        return { ok: false, usedSmart: false, plan: [], direct: {} };
      }

      const pool = { ...this.state.resources };
      const plan = [];
      const direct = {};

      const resolveItem = (item, qty, isTopLevel) => {
        const have = pool[item] || 0;
        if (have >= qty) {
          pool[item] = have - qty;
          if (isTopLevel) direct[item] = (direct[item] || 0) + qty;
          return true;
        }
        const missing = qty - have;
        if (have > 0 && isTopLevel) {
          direct[item] = (direct[item] || 0) + have;
        }
        pool[item] = 0;

        if (!SMART_CRAFTABLE.has(item)) return false;

        const rec = RECIPES[item];
        const outPerCraft = rec.out[item];
        const craftsNeeded = Math.ceil(missing / outPerCraft);
        for (const [inKey, inQty] of Object.entries(rec.in)) {
          if (!resolveItem(inKey, inQty * craftsNeeded, false)) return false;
        }
        const leftover = craftsNeeded * outPerCraft - missing;
        pool[item] = (pool[item] || 0) + leftover;
        plan.push({ recipe: item, count: craftsNeeded, neededForBuild: missing });
        return true;
      };

      for (const [k, v] of Object.entries(costObj)) {
        if (!resolveItem(k, v * mult, true)) {
          return { ok: false, usedSmart: false, plan: [], direct: {} };
        }
      }
      return { ok: true, usedSmart: true, plan, direct };
    }

    // Recursively expands only handcraftable recipes to compute Factorio-style "Total raw"
    getTotalRawCost(costObj, mult = 1) {
      const raw = {};
      let hasIntermediates = false;

      const expand = (item, qty) => {
        if (HANDCRAFTABLE_RECIPES.has(item) && RECIPES[item]) {
          hasIntermediates = true;
          const rec = RECIPES[item];
          const outPerCraft = rec.out[item] || 1;
          const scale = qty / outPerCraft;
          for (const [inKey, inQty] of Object.entries(rec.in)) {
            expand(inKey, inQty * scale);
          }
          return;
        }
        raw[item] = (raw[item] || 0) + qty;
      };

      for (const [k, v] of Object.entries(costObj)) {
        expand(k, v * mult);
      }
      return { raw, hasIntermediates };
    }

    // -----------------------------------------------------------------------
    // Queries & Progressive Unlocks
    // -----------------------------------------------------------------------
    getManualActions() {
      const st = this.state;
      return MANUAL_ACTION_DEFS.filter(m => m.unlockFn(st)).map(m => {
        let canDo = false;
        if (m.type === 'mine') {
          canDo = true;
        } else if (m.cost) {
          canDo = this.canAfford(m.cost, 1);
        }
        return {
          ...m,
          canDo
        };
      });
    }

    getUnlockedBuildings(tabName) {
      const st = this.state;
      return Object.entries(BUILDING_DEFS)
        .filter(([key, def]) => {
          if (def.tab !== tabName) return false;
          if ((st.buildings[key] || 0) > 0) return true;
          
          // Handle bus lane buildings
          if (key === 'busLane') return true; // Always unlocked
          // (busUpgrade / busUpgrade2 fall through to the generic reqTech gate below)

          if (def.reqTechs) return def.reqTechs.every(t => !!st.tech[t]);
          if (def.reqTech) return !!st.tech[def.reqTech];
          return def.unlockFn ? def.unlockFn(st) : false;
        })
        .map(([key, def]) => ({ key, def }));
    }

    getUnlockedTechnologies() {
      const st = this.state;
      return Object.entries(TECH_DEFS).filter(([key, tDef]) => {
        if (st.tech[key]) return false;
        if (tDef.prereqs) {
          for (const pre of tDef.prereqs) {
            if (!st.tech[pre]) return false;
          }
        }
        for (const pk of Object.keys(tDef.packs)) {
          if (pk === 'greenScience' && !st.tech.logisticScience && !st.discovered.greenScience) return false;
          if (pk === 'blueScience' && !st.tech.chemicalScience && !st.discovered.blueScience) return false;
          if ((pk === 'purpleScience' || pk === 'yellowScience') && !st.tech.chemicalScience) return false;
        }
        return true;
      });
    }

    getResourceBreakdown(resKey) {
      const windowSec = Math.max(1 / SIM_CONFIG.tps, this._rateWindowTicks / SIM_CONFIG.tps);
      const prodMap = this._rateTotalsProd[resKey] || {};
      const consMap = this._rateTotalsCons[resKey] || {};

      const producers = [];
      let prodTotal = 0;
      for (const [name, amt] of Object.entries(prodMap)) {
        const rate = amt / windowSec;
        if (rate >= 0.005) {
          producers.push({ name, rate });
          prodTotal += rate;
        }
      }

      const consumers = [];
      let consTotal = 0;
      for (const [name, amt] of Object.entries(consMap)) {
        const rate = amt / windowSec;
        if (rate >= 0.005) {
          consumers.push({ name, rate });
          consTotal += rate;
        }
      }

      producers.sort((a, b) => b.rate - a.rate);
      consumers.sort((a, b) => b.rate - a.rate);

      return {
        prodTotal,
        consTotal,
        net: prodTotal - consTotal,
        producers,
        consumers
      };
    }

    getActiveBuildingCount(bKey) {
      const def = BUILDING_DEFS[bKey];
      if (!def) return 0;
      
      // Handle bus lane buildings - the live lane count lives in state.busLanes
      if (def.role === 'busLane') {
        return this.state.busLanes || 0;
      }
      
      // Handle belt upgrades - they are boolean upgrades
      if (def.role === 'beltUpgrade' || def.role === 'beltUpgrade2') {
        const tier = this.state.beltTier || 0;
        return def.role === 'beltUpgrade' ? (tier >= 1 ? 1 : 0) : (tier >= 2 ? 1 : 0);
      }
      
      const owned = this.state.buildings[bKey] || 0;
      if (owned <= 0) return 0;
      const active = this.state.activeBuildings[bKey];
      return active === undefined ? owned : Math.max(0, Math.min(owned, active));
    }

    getCrafterSpeedMult(def) {
      const st = this.state;
      let mult = 1;
      if (st.tech.logistics) mult += 0.10;
      if (st.tech.logistics2) mult += 0.15;
      if (st.tech.logistics3) mult += 0.20;
      if (def.tier === 2 && st.tech.automation3) {
        mult *= 1.25 / 0.75; // Automation 3 upgrades Assembler 2 speed from 0.75 to 1.25
      }
      return mult;
    }

    // -----------------------------------------------------------------------
    // v2 Batch 2: Requester Stations (auto-fill a resource toward a target)
    // -----------------------------------------------------------------------

    // Internal: recipe key that produces `resource` (key-match preferred,
    // else first match), or null when no recipe can make it.
    _findRequesterRecipe(resource) {
      if (typeof resource !== 'string') return null;
      return REQUESTER_RECIPES[resource] || null;
    }

    // Current config for a building key: { resource, target } or null.
    getRequesterConfig(bKey) {
      const cfg = this.state.requesterConfig ? this.state.requesterConfig[bKey] : null;
      if (!cfg || typeof cfg !== 'object') return null;
      if (typeof cfg.resource !== 'string' || !Number.isFinite(cfg.target)) return null;
      return cfg;
    }

    // Validate + store a requester config. Returns false when the building
    // key is not a Requester Station, the resource is unknown or not
    // producible by any recipe, or the target is not a finite 1..1e6 number.
    setRequesterConfig(bKey, resource, target) {
      const def = BUILDING_DEFS[bKey];
      if (!def || def.role !== 'requester') return false;
      if (typeof resource !== 'string' || !RESOURCE_DEFS[resource]) return false;
      if (!this._findRequesterRecipe(resource)) return false;
      const tgt = Number(target);
      if (!Number.isFinite(tgt) || tgt < 1 || tgt > 1e6) return false;
      if (!this.state.requesterConfig || typeof this.state.requesterConfig !== 'object') {
        this.state.requesterConfig = {};
      }
      this.state.requesterConfig[bKey] = { resource, target: tgt };
      return true;
    }

    // Recipe key used by a station's config (for UI display), or null.
    getRequesterRecipe(bKey) {
      const cfg = this.getRequesterConfig(bKey);
      if (!cfg) return null;
      return this._findRequesterRecipe(cfg.resource);
    }

    // -----------------------------------------------------------------------
    // v2 Batch 3: Rail Network (throttled high-yield ore lines)
    // -----------------------------------------------------------------------
    // Players build Train Depots; each ACTIVE depot enables one rail line.
    // A line is assigned an ore: drills mining that ore get +50% yield, but
    // the ore's total rail-drill inflow is throttled by the line capacity
    // (base 10 items/s + 5 per train assigned). Trains assigned to a line no
    // longer grant the global +25% mining bonus; unassigned trains keep it.
    // This creates a real logistics choice: free unthrottled mining vs
    // boosted-but-capped rail mining.

    // Internal: state.railLines as a real array. importState sanitizes it,
    // but direct state assignment (hand-edited live state) could hold a
    // non-array; every reader/writer goes through this so nothing crashes.
    _railLinesSafe() {
      return Array.isArray(this.state.railLines) ? this.state.railLines : [];
    }

    // Internal: the line assigned to `ore` (ores are unique per line —
    // createRailLine rejects duplicates and importState de-duplicates),
    // or null.
    _getRailLineForOre(ore) {
      const lines = this._railLinesSafe();
      for (const line of lines) {
        if (line && line.ore === ore) return line;
      }
      return null;
    }

    // Max simultaneous rail lines = active Train Depot count.
    getMaxRailLines() {
      return this.getActiveBuildingCount('trainDepot');
    }

    // Total trains currently assigned to rail lines.
    getAssignedTrains() {
      let sum = 0;
      for (const line of this._railLinesSafe()) {
        sum += line.trains || 0;
      }
      return sum;
    }

    // UI view of every line, in line order. usedPerSec is the measured
    // throttled inflow for that ore, smoothed via a per-ore EMA updated once
    // per tick in _stepRailTelemetry (~0.5s time constant; see
    // RAIL_FLOW_EMA_ALPHA). utilization is 0..1+ (>= 1 only transiently,
    // since inflow is capped at capacity). saturated reuses the saturation
    // WARNING threshold (>= 90% of capacity): the EMA approaches capacity
    // asymptotically while throttled, so an exact-cap comparison would never
    // fire — this keeps the readout consistent with the log warning.
    getRailLines() {
      const ema = this._railFlowEma || {};
      return this._railLinesSafe().map((line) => {
        const trains = line.trains || 0;
        const capacityPerSec = RAIL_BASE_THROUGHPUT + RAIL_THROUGHPUT_PER_TRAIN * trains;
        const usedPerSec = Math.max(0, ema[line.ore] || 0);
        return {
          ore: line.ore,
          trains,
          capacityPerSec,
          usedPerSec,
          utilization: capacityPerSec > 0 ? usedPerSec / capacityPerSec : 0,
          saturated: usedPerSec >= RAIL_SATURATION_THRESHOLD * capacityPerSec
        };
      });
    }

    // Open a new rail line for `ore`. Requires a free slot (one per active
    // depot), a valid resource key, and no existing line for that ore.
    createRailLine(ore) {
      const st = this.state;
      if (!Array.isArray(st.railLines)) st.railLines = [];
      if (st.railLines.length >= this.getMaxRailLines()) return false;
      if (typeof ore !== 'string' || !RESOURCE_DEFS[ore]) return false;
      if (st.railLines.some((l) => l && l.ore === ore)) return false;
      st.railLines.push({ ore, trains: 0 });
      this.addLog(
        `Rail line established for ${RESOURCE_DEFS[ore].name} (+50% drill yield, ${RAIL_BASE_THROUGHPUT}/s base throughput). Assign cargo trains to boost it.`,
        'good'
      );
      return true;
    }

    // Remove the line at `index` (its trains return to general duty, and the
    // line's telemetry trackers are dropped so a re-line starts fresh).
    removeRailLine(index) {
      const st = this.state;
      const lines = this._railLinesSafe();
      if (!Number.isInteger(index) || index < 0 || index >= lines.length) return false;
      const line = lines[index];
      lines.splice(index, 1);
      if (this._railSatTicks) delete this._railSatTicks[line.ore];
      if (this._railSatWarnCd) delete this._railSatWarnCd[line.ore];
      if (this._railFlowEma) delete this._railFlowEma[line.ore];
      const oreName = RESOURCE_DEFS[line.ore] ? RESOURCE_DEFS[line.ore].name : line.ore;
      const n = line.trains || 0;
      this.addLog(
        `Rail line for ${oreName} removed — ${n} train${n === 1 ? '' : 's'} returned to general duty.`,
        'info'
      );
      return true;
    }

    // Set the trains assigned to line `index`. Clamped to [0, maxHold] where
    // maxHold = active cargo trains - trains assigned to OTHER lines (a
    // line's own current allocation is always reclaimable, so reassigning
    // frees old allocations automatically). count < 0 clamps to 0.
    // Returns false for an invalid index/count or when the value is
    // unchanged (same convention as setBuildingActive).
    setRailLineTrains(index, count) {
      const st = this.state;
      const lines = this._railLinesSafe();
      if (!Number.isInteger(index) || index < 0 || index >= lines.length) return false;
      const n = Number(count);
      if (!Number.isFinite(n)) return false;
      const line = lines[index];
      const cur = line.trains || 0;
      const owned = this.getActiveBuildingCount('cargoTrain');
      const others = this.getAssignedTrains() - cur; // trains on other lines
      const maxHold = Math.max(0, owned - others);
      let next = Math.floor(n);
      if (next < 0) next = 0;
      if (next > maxHold) next = maxHold;
      if (next === cur) return false;
      line.trains = next;
      return true;
    }

    // Per-tick rail telemetry (called at the end of _stepProduction):
    // 1. Smooths each line's measured inflow (railConsumed, items this tick)
    //    into a per-second EMA -> getRailLines().usedPerSec. The EMA decays
    //    toward 0 on ticks with no inflow, so the readout is stable but not
    //    permanently lagged.
    // 2. Persistent-saturation watch: when a line runs at >= 90% of capacity
    //    for 10 consecutive sim-seconds, log a warning once; re-log at most
    //    every 60 sim-seconds per line (cooldown decrements each tick).
    _stepRailTelemetry(railConsumed, tps) {
      const lines = this._railLinesSafe();
      const ema = this._railFlowEma;
      const alpha = RAIL_FLOW_EMA_ALPHA;
      const live = new Set();
      for (const line of lines) {
        const ore = line.ore;
        live.add(ore);
        const capacityPerSec = RAIL_BASE_THROUGHPUT + RAIL_THROUGHPUT_PER_TRAIN * (line.trains || 0);
        const ratePerSec = (railConsumed[ore] || 0) * tps;
        ema[ore] = alpha * ratePerSec + (1 - alpha) * (ema[ore] || 0);
        const used = ema[ore];
        const saturated = used >= RAIL_SATURATION_THRESHOLD * capacityPerSec;
        const ticks = saturated ? (this._railSatTicks[ore] || 0) + 1 : 0;
        this._railSatTicks[ore] = ticks;
        if (this._railSatWarnCd[ore] > 0) this._railSatWarnCd[ore] -= 1;
        if (ticks >= RAIL_SATURATION_SECONDS * tps && !(this._railSatWarnCd[ore] > 0)) {
          const oreName = RESOURCE_DEFS[ore] ? RESOURCE_DEFS[ore].name : ore;
          this.addLog(`Rail line for ${oreName} is saturated — add trains or remove the line.`, 'combat');
          this._railSatWarnCd[ore] = RAIL_SAT_WARN_COOLDOWN_SEC * tps;
        }
      }
      // Drop trackers for lines that no longer exist (removed / never lined)
      for (const ore of Object.keys(this._railSatTicks)) {
        if (!live.has(ore)) {
          delete this._railSatTicks[ore];
          delete this._railSatWarnCd[ore];
        }
      }
      for (const ore of Object.keys(ema)) {
        if (!live.has(ore)) delete ema[ore];
      }
    }

    getBuildingRates(bKey) {
      const def = BUILDING_DEFS[bKey];
      if (!def) return null;
      const st = this.state;
      const active = this.getActiveBuildingCount(bKey);
      const miningProdMult = 1 + 0.10 * (st.infiniteTech.miningProd || 0) + 0.10 * (st.infiniteTech.promethiumMastery || 0);
      // v2 Batch 3: only UNASSIGNED trains grant the global +25% mining
      // bonus — trains assigned to a rail line boost their line's ore
      // instead (see _stepProduction). With zero lines this is exactly the
      // old 1 + 0.25 * activeTrainCount.
      const trainMult = 1 + 0.25 * Math.max(0, this.getActiveBuildingCount('cargoTrain') - this.getAssignedTrains());
      // Prestige multiplier — displayed rates match the boosted output that
      // _stepProduction actually delivers (see getProductionMult).
      const prodMult = this.getProductionMult();

      // Handle bus lane buildings
      if (def.role === 'busLane') {
        return { 
          active,
          count: active,
          cycleSec: null,
          outputs: [],
          inputs: [],
          throughputPerLane: def.throughputPerLane || 15,
          isBusLane: true
        };
      }

      // Handle belt upgrades
      if (def.role === 'beltUpgrade' || def.role === 'beltUpgrade2') {
        const tier = st.beltTier || 0;
        const isUpgrading = (def.role === 'beltUpgrade' && tier < 1) || (def.role === 'beltUpgrade2' && tier < 2);
        return {
          active: isUpgrading ? 0 : 1,
          count: isUpgrading ? 0 : 1,
          cycleSec: null,
          outputs: [],
          inputs: [],
          throughput: def.throughput,
          isUpgrade: true
        };
      }

      if (def.role === 'drill' || def.role === 'edrill') {
        const depleted = (st.patches[def.ore] || 0) <= 0;
        const patchMult = depleted ? SIM_CONFIG.exhaustedDrillMult : 1;
        // v2 Batch 3: a rail line on this drill's ore boosts displayed yield
        // by +50%. Throttling is dynamic (budget shared across the ore's
        // drills per tick), so the displayed rate is the UNTHROTTLED boosted
        // rate; railCapped flags that a line exists so the UI can annotate
        // the row (the live cap readout comes from getRailLines()).
        const railLine = this._getRailLineForOre(def.ore);
        const railMult = railLine ? RAIL_YIELD_BONUS : 1;
        const perSec = def.ratePerSec * trainMult * miningProdMult * patchMult * railMult * prodMult;
        const inputs = def.fuelKW ? [{ key: 'coal', perSec: def.fuelKW / FUEL_KJ.coal }] : [];
        const rates = {
          active,
          cycleSec: null,
          outputs: [{ key: def.ore, perSec }],
          inputs
        };
        if (railLine) rates.railCapped = true;
        return rates;
      }

      if (def.role === 'oil') {
        // v2 balance: miningProdMult does NOT apply to infinite sources
        // (crude oil / asteroid chunks) — only real drills/edrills keep it.
        return {
          active,
          cycleSec: null,
          outputs: [{ key: def.output || 'crudeOil', perSec: def.ratePerSec * prodMult }],
          inputs: []
        };
      }

      if (def.role === 'smelter' || def.role === 'crafter') {
        const rec = RECIPES[def.recipe];
        const effSpeed = (def.speedMilli / 1000) * this.getCrafterSpeedMult(def);
        const cycleSec = rec.ticks / (SIM_CONFIG.tps * effSpeed);
        const outputs = Object.entries(rec.out).map(([key, qty]) => ({ key, perSec: (qty * prodMult) / cycleSec }));
        const inputs = Object.entries(rec.in).map(([key, qty]) => ({ key, perSec: qty / cycleSec }));
        if (def.fuelKW) {
          inputs.push({ key: 'coal', perSec: def.fuelKW / FUEL_KJ.coal });
        }
        return { active, cycleSec, outputs, inputs };
      }

      if (def.role === 'power' || def.role === 'nuclear' || def.role === 'fusion' || def.role === 'solar') {
        const isSolar = def.role === 'solar';
        const fuelKey = def.role === 'nuclear' ? 'uraniumFuelCell' : def.role === 'fusion' ? 'lithium' : 'coal';
        return {
          active,
          cycleSec: null,
          outputs: [],
          inputs: isSolar ? [] : [{ key: fuelKey, perSec: def.kwOut / FUEL_KJ[fuelKey] }],
          kwOut: def.kwOut
        };
      }

      if (def.role === 'storage') {
        return { active, cycleSec: null, outputs: [], inputs: [], capBonus: def.capBonus };
      }

      // v2 Batch 4: Accumulators are passive infrastructure like storage —
      // no recipe io, no power draw. capacityKJ is the TOTAL active bank
      // capacity (kJ); per-unit is the ACCUMULATOR_KJ constant.
      if (def.role === 'accumulator') {
        return { active, cycleSec: null, outputs: [], inputs: [], capacityKJ: this.getAccumulatorCapacity() };
      }

      // v2 Batch 3: Train Depots are passive infrastructure like storage
      // (no recipe io, no power draw). Line management happens through
      // createRailLine / removeRailLine / setRailLineTrains + getRailLines.
      if (def.role === 'depot') {
        return { active, cycleSec: null, outputs: [], inputs: [] };
      }

      // v2 Batch 2: Requester Station rates — crafter-shaped (cycleSec =
      // seconds per output batch at the fixed 0.5/s station rate), plus kwDraw.
      if (def.role === 'requester') {
        const cfg = this.getRequesterConfig(bKey);
        const recipeKey = cfg ? this._findRequesterRecipe(cfg.resource) : null;
        const rec = recipeKey ? RECIPES[recipeKey] : null;
        if (!rec) {
          return { active, cycleSec: null, outputs: [], inputs: [], kwDraw: def.kwDraw || 0 };
        }
        const outKey = cfg.resource;
        const outPerCycle = rec.out[outKey] > 0 ? rec.out[outKey] : 1;
        const cycleSec = outPerCycle / def.ratePerSec;
        const outputs = [{ key: outKey, perSec: def.ratePerSec * prodMult }];
        const inputs = Object.entries(rec.in).map(([key, qty]) => ({ key, perSec: qty / cycleSec }));
        return { active, cycleSec, outputs, inputs, kwDraw: def.kwDraw || 0 };
      }

      // Handle crusher buildings (Asteroid Crushers)
      if (def.role === 'crusher') {
        const rec = RECIPES[def.recipe];
        // Same speed formula as smelters/crafters (speedMilli scaled by tech mults)
        const effSpeed = (def.speedMilli / 1000) * this.getCrafterSpeedMult(def);
        const cycleSec = rec.ticks / (SIM_CONFIG.tps * effSpeed);
        const outputs = Object.entries(rec.out).map(([key, qty]) => ({ key, perSec: (qty * prodMult) / cycleSec }));
        const inputs = Object.entries(rec.in).map(([key, qty]) => ({ key, perSec: qty / cycleSec }));
        return { 
          active,
          count: active,
          cycleSec,
          outputs,
          inputs,
          kws: def.kwDraw,
          isCrusher: true
        };
      }

      // Handle artillery turrets (combat support — no production output)
      if (def.role === 'artillery') {
        return {
          active,
          count: active,
          cycleSec: null,
          outputs: [],
          inputs: [],
          defensePower: 150 * active,
          ammoKey: 'cannonShell',
          isArtillery: true
        };
      }

      // Walls & scrubbers are passive infrastructure (no recipe inputs/outputs)
      if (def.role === 'wall' || def.role === 'scrubber') {
        return {
          active,
          count: active,
          cycleSec: null,
          outputs: [],
          inputs: [],
          kwDraw: def.kwDraw || 0
        };
      }

      return { active, cycleSec: null, outputs: [], inputs: [] };
    }

    getBuildingStatus(bKey, def) {
      const st = this.state;
      const owned = st.buildings[bKey] || 0;
      
      // Handle bus lane buildings (live lane count lives in state.busLanes;
      // buildings.busLane is never incremented because buys route to addBusLane)
      if (def.role === 'busLane') {
        if ((st.busLanes || 1) >= 4) return { text: 'cap', tone: 'muted' }; // Max 4 bus lanes typically
        return { text: 'ready', tone: 'bright' };
      }
      
      // Handle belt upgrades
      if (def.role === 'beltUpgrade' || def.role === 'beltUpgrade2') {
        if (st.beltTier >= (def.role === 'beltUpgrade' ? 1 : 2)) {
          return { text: 'upgraded', tone: 'muted' };
        }
        if (this.canAfford(def.cost, 1)) {
          return { text: 'ready', tone: 'bright' };
        }
        return { text: 'need cost', tone: 'amber' };
      }
      
      if (owned <= 0) return null;

      // Walls report shared fortification integrity (they are passive infrastructure)
      if (def.role === 'wall') {
        const capacity = this.getWallCapacity();
        const hp = st.wallHP || 0;
        if (hp <= 0) return { text: 'breached', tone: 'red' };
        if (capacity > 0 && hp < capacity * 0.5) {
          return { text: Math.round(hp) + ' HP', tone: 'amber' };
        }
        return null;
      }

      const active = this.getActiveBuildingCount(bKey);
      if (active === 0) return { text: 'off', tone: 'muted' };

      const tel = this.telemetry;
      // v2 Batch 4: Accumulator states — 'full' at >= 99% of bank capacity,
      // 'empty' only while the grid actually has a deficit (stored == 0 with
      // demand covered otherwise is unremarkable). Capacity 0 (no active
      // units) can't reach here — the 'off' check above catches it.
      if (def.role === 'accumulator') {
        const cap = this.getAccumulatorCapacity();
        const stored = Math.max(0, Number(st.storedEnergyKJ) || 0);
        if (cap > 0 && stored >= cap * 0.99) return { text: 'full', tone: 'muted' };
        if (stored <= 1e-6 && tel.kwDemand > tel.kwProduced) {
          return { text: 'empty', tone: 'amber' };
        }
        return null;
      }
      // v2 Batch 3: rail line throughput cap — a drill on a rail-assigned
      // ore whose line budget was exhausted this tick reports 'rail cap'.
      // Checked before the generic full/20%/fuel checks; only when a line
      // exists for that ore (the flag itself is only ever set for lined
      // ores, by _stepProduction).
      if ((def.role === 'drill' || def.role === 'edrill') && this._getRailLineForOre(def.ore)
          && this._railTickCapped && this._railTickCapped[def.ore]) {
        return { text: 'rail cap', tone: 'amber' };
      }
      if ((def.role === 'drill' || def.role === 'edrill') && this.isStorageFull(def.ore)) {
        return { text: 'full', tone: 'muted' };
      }
      if (def.role === 'oil' && this.isStorageFull(def.output || 'crudeOil')) {
        return { text: 'full', tone: 'muted' };
      }
      if ((def.role === 'drill' || def.role === 'edrill') && (st.patches[def.ore] || 0) <= 0) {
        return { text: '20% ore', tone: 'amber' };
      }
      if ((def.role === 'drill' || def.role === 'smelter') && def.fuelKW && tel.hasBurners && tel.burnerSat < 0.05) {
        return { text: 'no fuel', tone: 'amber' };
      }
      if (def.role === 'power' && tel.kwDemand > 0 && (st.boilerFuelKJ || 0) <= 0 && (st.resources.coal || 0) < 1) {
        return { text: 'no fuel', tone: 'amber' };
      }
      if (def.role === 'nuclear' && tel.kwDemand > 0 && (st.reactorFuelKJ || 0) <= 0 && (st.resources.uraniumFuelCell || 0) < 1) {
        return { text: 'no cell', tone: 'amber' };
      }
      if (def.role === 'fusion' && tel.kwDemand > 0 && (st.fusionFuelKJ || 0) <= 0 && (st.resources.lithium || 0) < 1) {
        return { text: 'no lithium', tone: 'amber' };
      }
      // Artillery sits idle without shells once Biters are a threat
      if (def.role === 'artillery' && (st.resources.cannonShell || 0) < 1
          && ((st.evolution || 0) >= 0.025 || (st.waveProgress || 0) > 0)) {
        return { text: 'no ammo', tone: 'amber' };
      }
      // v2 Batch 2: Requester Station states (checked before the generic
      // power check so 'met'/'no config'/'no input' win over 'low pwr')
      if (def.role === 'requester') {
        const cfg = this.getRequesterConfig(bKey);
        if (!cfg) return { text: 'no config', tone: 'amber' };
        const outKey = cfg.resource;
        if ((st.resources[outKey] || 0) >= cfg.target) return { text: 'met', tone: 'muted' };
        if (this.isStorageFull(outKey)) return { text: 'full', tone: 'muted' };
        const recipeKey = this._findRequesterRecipe(outKey);
        const rec = recipeKey ? RECIPES[recipeKey] : null;
        if (!rec || !this.canAffordProduction(rec.in)) return { text: 'no input', tone: 'amber' };
        // otherwise fall through to the generic low-power check below
      }
      // Scrubbers are pure power consumers — flag clearly when the grid can't keep up
      if (def.role === 'scrubber' && tel.powerSat < 0.99) {
        return { text: 'no power', tone: 'amber' };
      }
      if (def.kwDraw && tel.powerSat < 0.99) {
        return { text: 'low pwr', tone: 'red' };
      }
      if (def.role === 'lab' && st.activeResearch && tel.researchStalled) {
        return { text: 'no pack', tone: 'amber' };
      }
      if (def.role === 'smelter' || def.role === 'crafter' || def.role === 'crusher') {
        const rec = RECIPES[def.recipe];
        if (!st.crafterLoaded[bKey]) {
          if (Object.keys(rec.out).every(k => this.isStorageFull(k))) {
            return { text: 'full', tone: 'muted' };
          }
          if (!this.canAfford(rec.in, 1)) {
            return { text: 'no input', tone: 'amber' };
          }
          if (!this.canAffordProduction(rec.in)) {
            return { text: 'reserve', tone: 'amber' };
          }
        }
      }
      return null;
    }

    getAllocatedBusLanes() {
      let sum = 0;
      for (const ch of BUS_CHANNELS) {
        sum += this.state.busAlloc[ch.id] || 0;
      }
      return sum;
    }

    getFreeBusLanes() {
      return Math.max(0, (this.state.busLanes || 1) - this.getAllocatedBusLanes());
    }

    getUnlockedBusChannels() {
      const st = this.state;
      return BUS_CHANNELS.filter(ch => ch.unlockFn(st));
    }

    getInfiniteTechCost(iKey, lvl) {
      const def = INFINITE_TECH_DEFS[iKey];
      return Math.round(def.baseCost * (def.growth ** lvl));
    }

    getUnlockState() {
      const st = this.state;
      const totalMachines = Object.values(st.buildings).reduce((a, b) => a + b, 0);
      const totalBusCap = this.getBusThroughputPerSec();
      const curTier = BELT_TIERS[st.beltTier || 0];
      const nextTier = BELT_TIERS[(st.beltTier || 0) + 1];
      return {
        totalMachines,
        hasPower: (st.buildings.steamPowerUnit || 0) > 0 || (st.buildings.solarPanel || 0) > 0 || (st.buildings.nuclearReactor || 0) > 0 || (st.buildings.spacePlatformHub || 0) > 0 || (st.buildings.fusionReactor || 0) > 0 || this.telemetry.kwDemand > 0,
        showHandcraftTab: !!st.discovered.ironPlate,
        showScienceTab: (st.buildings.lab || 0) > 0 || Object.keys(st.tech).length > 0,
        showLogisticsTab: totalMachines >= 3 || !!st.tech.logistics,
        showDefenseTab: !!st.tech.military || (st.buildings.gunTurret || 0) > 0 || st.evolution >= 0.015,
        showPatches: totalMachines > 0 || st.sectorRadius > 0,
        showBus: totalBusCap > 0,
        showSpm: (st.buildings.lab || 0) > 0,
        showControls: !!st.discovered.ironPlate,
        showQtyBar: totalMachines >= 2,
        showInfiniteTech: !!st.tech.chemicalScience,
        showRockets: (st.buildings.rocketSilo || 0) > 0 || (st.rocketsLaunched || 0) > 0,
        showSpaceTab: (st.rocketsLaunched || 0) > 0,
        // Biter nest offensive info (also readable directly via st.nests)
        nests: st.nests || 0,
        nestKillProgress: st.nestKillProgress || 0,
        // Bus lane info (cost scales with the CURRENT lane count — matches addBusLane)
        busLaneCount: st.busLanes || 1,
        busLaneCanAfford: this.canAfford({ ironPlate: 20 * (st.busLanes || 1), ironGear: 15 * (st.busLanes || 1) }),
        beltTierName: curTier?.name || 'Transport Belt',
        beltTierThroughput: curTier?.throughput || 15,
        beltTierNext: nextTier ? { name: nextTier.name, throughput: nextTier.throughput, reqTech: nextTier.reqTech || null } : null
      };
    }

    getBusThroughputPerSec() {
      const st = this.state;
      const lanes = st.busLanes || 1;
      const tier = st.beltTier || 0;
      return getBusThroughputPerSec(lanes, tier);
    }

    // -----------------------------------------------------------------------
    // Player Actions
    // -----------------------------------------------------------------------
    performManualAction(id) {
      const def = MANUAL_ACTION_DEFS.find(m => m.id === id);
      if (!def) return false;
      const st = this.state;

      if (def.type === 'mine') {
        const avail = st.patches[def.ore] || 0;
        if (avail >= 1) st.patches[def.ore] = avail - 1;
        else st.patches[def.ore] = 0;
        this.addResource(def.ore, 1);
        this._recordFlow('prod', def.ore, 'Manual', 1);
        this._syncTelemetryRates();
        return true;
      }

      if (def.type === 'smelt') {
        if (!this.canAfford(def.cost, 1)) return false;
        this.spendCost(def.cost, 1);
        for (const [inK, inV] of Object.entries(def.cost)) {
          this._recordFlow('cons', inK, 'Manual Smelting', inV);
        }
        this.addResource(def.out, 1);
        this._recordFlow('prod', def.out, 'Manual Smelting', 1);
        this._syncTelemetryRates();
        return true;
      }

      if (def.type === 'craft') {
        return this.enqueueHandcraft(def.recipe, 1);
      }

      return false;
    }

    enqueueHandcraft(recipeKey, count = 1) {
      const rec = RECIPES[recipeKey];
      if (!rec || count <= 0) return false;

      let directCrafted = 0;
      for (let i = 0; i < count; i++) {
        if (!this.canAfford(rec.in, 1)) break;
        this.spendCost(rec.in, 1);
        directCrafted++;
      }

      if (directCrafted > 0) {
        const queue = this.state.handcraftQueue;
        const last = queue[queue.length - 1];
        if (last && last.recipe === recipeKey && !last.buildAfter && !last.buildId && !last.isTargetCraft) {
          last.count += directCrafted;
        } else {
          queue.push({ recipe: recipeKey, count: directCrafted });
        }
      }

      const remaining = count - directCrafted;
      let smartQueued = false;
      if (remaining > 0) {
        for (let n = remaining; n >= 1; n--) {
          const smart = this.canAffordOrSmartCraft(rec.in, n, true);
          if (smart.ok) {
            this._queueSmartCraft(smart, recipeKey, n);
            smartQueued = true;
            break;
          }
        }
      }

      return directCrafted > 0 || smartQueued;
    }

    cancelHandcraftQueue() {
      const st = this.state;
      if (st.handcraftQueue.length === 0) return false;

      for (const item of st.handcraftQueue) {
        if (item.isTargetCraft && item.escrow) {
          for (const [k, v] of Object.entries(item.escrow)) {
            this.addResource(k, v, true);
          }
        } else if (item.recipe && RECIPES[item.recipe]) {
          for (const [k, v] of Object.entries(RECIPES[item.recipe].in)) {
            this.addResource(k, v * item.count, true);
          }
        }
        if (item.buildAfter && item.buildAfter.escrow) {
          for (const [k, v] of Object.entries(item.buildAfter.escrow)) {
            this.addResource(k, v, true);
          }
        }
      }

      st.handcraftQueue = [];
      st.handcraftProgress = 0;
      this.addLog('Cancelled Engineer handcraft queue and refunded ingredients.', 'info');
      return true;
    }

    toggleSmartCraft(enabled) {
      this.state.smartCraftOnBuild = !!enabled;
    }

    toggleHideBuilding(bKey) {
      if (!BUILDING_DEFS[bKey]) return false;
      this.state.hiddenBuildings[bKey] = !this.state.hiddenBuildings[bKey];
      return true;
    }

    toggleHideAction(actionId) {
      if (!MANUAL_ACTION_DEFS.some(m => m.id === actionId)) return false;
      this.state.hiddenActions[actionId] = !this.state.hiddenActions[actionId];
      return true;
    }

    setBuildingActive(bKey, count) {
      const owned = this.state.buildings[bKey] || 0;
      if (owned <= 0) return false;
      const next = Math.max(0, Math.min(owned, Math.round(count)));
      if (this.getActiveBuildingCount(bKey) === next) return false;
      this.state.activeBuildings[bKey] = next;
      return true;
    }

    setMinReserve(resKey, amount) {
      if (!RESOURCE_DEFS[resKey]) return false;
      const n = Number(amount);
      if (!Number.isFinite(n)) return false;
      const val = Math.max(0, Math.min(1e9, Math.floor(n)));
      this.state.minReserve[resKey] = val;
      return true;
    }

    clearMinReserveOverride(resKey) {
      if (!RESOURCE_DEFS[resKey]) return false;
      delete this.state.minReserve[resKey];
      return true;
    }

    adjustBuildingActive(bKey, delta) {
      const owned = this.state.buildings[bKey] || 0;
      if (owned <= 0) return false;
      const cur = this.getActiveBuildingCount(bKey);
      let next;
      if (delta === -Infinity) next = 0;
      else if (delta === Infinity) next = owned;
      else next = Math.max(0, Math.min(owned, cur + delta));
      if (next === cur) return false;
      this.state.activeBuildings[bKey] = next;
      return true;
    }

    adjustBusAlloc(channelId, delta) {
      const ch = BUS_CHANNELS.find(c => c.id === channelId);
      if (!ch) return false;
      const cur = this.state.busAlloc[channelId] || 0;
      const free = this.getFreeBusLanes();
      let next = cur + delta;
      if (delta > 0) next = Math.min(cur + free, next);
      next = Math.max(0, next);
      if (next === cur) return false;
      this.state.busAlloc[channelId] = next;
      return true;
    }

    buyBuilding(bKey, buyMultiplier = 1) {
      // Handle special bus-related buildings
      if (bKey === 'busLane') {
        return this.addBusLane();
      }
      if (bKey === 'busUpgrade' || bKey === 'busUpgrade2') {
        return this.upgradeBusTier();
      }
      
      const def = BUILDING_DEFS[bKey];
      if (!def) return false;

      const mult = buyMultiplier === 'max'
        ? this.getMaxSmartAffordable(def.cost)
        : Math.max(1, buyMultiplier);

      if (this.canAfford(def.cost, mult)) {
        this.spendCost(def.cost, mult);
        const prev = this.state.buildings[bKey] || 0;
        const prevActive = this.getActiveBuildingCount(bKey);
        this.state.buildings[bKey] = prev + mult;
        this.state.activeBuildings[bKey] = prevActive + mult;
        this._grantWallIntegrity(bKey, mult);
        this._logBuildingMilestone(bKey, prev);
        return true;
      }

      const smart = this.canAffordOrSmartCraft(def.cost, mult);
      if (!smart.ok) return false;

      return this._queueSmartBuild(smart, { bKey, mult });
    }

    _logBuildingMilestone(bKey, prevCount) {
      if (prevCount > 0) return;
      if (bKey === 'steamPowerUnit') {
        this.addLog('Steam power online. Labs are now available to construct.', 'good');
      } else if (bKey === 'lab') {
        this.addLog('Lab constructed. Open the Science tab to start researching.', 'tech');
      } else if (bKey === 'radar') {
        this.addLog('Radar operational. Open the Logistics tab to scan for new ore deposits.', 'tech');
      }
    }

    addBusLane() {
      const st = this.state;
      const lanes = st.busLanes || 1;
      const baseCost = { ironPlate: 20, ironGear: 15 };
      const cost = { ironPlate: baseCost.ironPlate * lanes, ironGear: baseCost.ironGear * lanes };

      if (this.canAfford(cost, 1)) {
        this.spendCost(cost, 1);
        st.busLanes = lanes + 1;
        this.addLog(`Expanded Main Bus to ${st.busLanes} parallel lanes.`, 'good');
        return true;
      }

      const smart = this.canAffordOrSmartCraft(cost, 1);
      if (!smart.ok) return false;

      return this._queueSmartBuild(smart, { busLane: true });
    }

    upgradeBusTier() {
      const st = this.state;
      const curTier = st.beltTier || 0;
      const nextTier = BELT_TIERS[curTier + 1];
      
      if (!nextTier) {
        this.addLog('Bus lanes at maximum Express tier.', 'info');
        return false;
      }
      
      if (nextTier.reqTech && !st.tech[nextTier.reqTech]) {
        return false;
      }
      
      if (!this.canAfford(nextTier.cost, 1)) {
        return false;
      }
      
      this.spendCost(nextTier.cost, 1);
      st.beltTier = curTier + 1;
      this.addLog(`Upgraded all Main Bus lanes to ${nextTier.name}!`, 'good');
      return true;
    }

    _prepareSmartEscrow(smart) {
      const st = this.state;
      const buildId = this._nextBuildId++;
      const escrow = {};
      const escrowNeed = {};

      for (const [k, qty] of Object.entries(smart.direct)) {
        if (qty > 0) {
          st.resources[k] = Math.max(0, (st.resources[k] || 0) - qty);
          escrow[k] = (escrow[k] || 0) + qty;
        }
      }

      for (const step of smart.plan) {
        const rec = RECIPES[step.recipe];
        this.spendCost(rec.in, step.count);
        escrowNeed[step.recipe] = (escrowNeed[step.recipe] || 0) + step.neededForBuild;
        st.handcraftQueue.push({
          recipe: step.recipe,
          count: step.count,
          buildId
        });
      }

      return { buildId, escrow, escrowNeed };
    }

    _queueSmartCraft(smart, recipeKey, count) {
      const { buildId, escrow, escrowNeed } = this._prepareSmartEscrow(smart);
      this.state.handcraftQueue.push({
        recipe: recipeKey,
        count,
        isTargetCraft: true,
        targetBuildId: buildId,
        escrow,
        escrowNeed
      });
      return true;
    }

    _queueSmartBuild(smart, target) {
      const { buildId, escrow, escrowNeed } = this._prepareSmartEscrow(smart);
      this.state.handcraftQueue.push({
        recipe: null,
        count: 1,
        buildAfter: {
          ...target,
          buildId,
          escrow,
          escrowNeed
        }
      });
      return true;
    }

    queueTech(tKey) {
      const st = this.state;
      if (!TECH_DEFS[tKey]) return false;
      if (st.tech[tKey] || st.activeResearch === tKey || st.researchQueue.includes(tKey)) return false;

      if (!st.activeResearch) {
        st.activeResearch = tKey;
        st.researchProgressSec = st.techProgress[tKey] || 0;
      } else {
        st.researchQueue.push(tKey);
      }
      return true;
    }

    queueInfiniteTech(iKey) {
      const st = this.state;
      const iDef = INFINITE_TECH_DEFS[iKey];
      if (!iDef) return false;
      if (iDef.reqTech && !st.tech[iDef.reqTech]) return false;
      const token = `inf:${iKey}`;

      if (!st.activeResearch) {
        st.activeResearch = token;
        st.researchProgressSec = st.techProgress[token] || 0;
      } else {
        st.researchQueue.push(token);
      }
      return true;
    }

    removeQueuedTech(idx) {
      if (idx < 0 || idx >= this.state.researchQueue.length) return false;
      this.state.researchQueue.splice(idx, 1);
      return true;
    }

    cancelActiveResearch() {
      const st = this.state;
      if (!st.activeResearch) return false;
      if (st.researchProgressSec > 0) {
        st.techProgress[st.activeResearch] = st.researchProgressSec;
      }
      st.activeResearch = st.researchQueue.shift() || null;
      st.researchProgressSec = st.activeResearch ? (st.techProgress[st.activeResearch] || 0) : 0;
      return true;
    }

    repairFactory() {
      const st = this.state;
      if (st.damageLevel <= 0) return false;
      if ((st.resources.ironPlate || 0) < SIM_CONFIG.repairCostIron) return false;

      // Full repair - restore all damage
      st.resources.ironPlate -= SIM_CONFIG.repairCostIron;
      const oldDamage = st.damageLevel;
      st.damageLevel = 0;
      st.damaged = false;
      this._bumpStat('beltRepairs');
      this.addLog(`Fully repaired belts and inserters (${oldDamage}% damage cleared).`, 'good');
      return true;
    }

    // -----------------------------------------------------------------------
    // Walls (Wave Damage Soak)
    // -----------------------------------------------------------------------

    // Newly purchased walls arrive at FULL integrity (capped at current
    // capacity). Without this, purchases left wallHP at 0 — every fresh wall
    // read as 'breached' and the soak branch never engaged (playtest finding).
    _grantWallIntegrity(bKey, count) {
      const def = BUILDING_DEFS[bKey];
      if (!def || def.role !== 'wall') return;
      const st = this.state;
      st.wallHP = Math.min(this.getWallCapacity(), (st.wallHP || 0) + def.wallHP * count);
    }

    getWallCapacity() {
      return this.getActiveBuildingCount('stoneWall') * (BUILDING_DEFS.stoneWall.wallHP || 400)
        + this.getActiveBuildingCount('steelWall') * (BUILDING_DEFS.steelWall.wallHP || 2000);
    }

    // v2 Batch 4: total energy storage — ACCUMULATOR_KJ per ACTIVE
    // Accumulator (sliders to 0 shrink capacity; stored energy above the
    // new cap dissipates on the next power step / is clamped on import).
    getAccumulatorCapacity() {
      return this.getActiveBuildingCount('accumulator') * ACCUMULATOR_KJ;
    }

    // v2 balance: wall repair cost scales with fortification capacity instead
    // of being a flat 50 steel (which dominated at scale). One steel wall
    // (2,000 HP) still costs the old flat 50; stone-only walls floor at 10.
    getWallRepairCost() {
      const capacity = this.getWallCapacity();
      return Math.max(10, Math.ceil(SIM_CONFIG.wallRepairCostSteel * capacity / 2000));
    }

    repairWalls() {
      const st = this.state;
      const capacity = this.getWallCapacity();
      if (capacity <= 0) return false;
      if ((st.wallHP || 0) >= capacity) return false;
      const cost = { steelPlate: this.getWallRepairCost() };
      if (!this.canAfford(cost, 1)) return false;
      this.spendCost(cost, 1);
      st.wallHP = capacity;
      this._bumpStat('wallRepairs');
      this.addLog(`Walls fully repaired (${capacity} HP fortification restored).`, 'good');
      return true;
    }

    // Applies wall wear from a biter wave, logging only at milestone thresholds
    // (first drop below 50% integrity, and total breach).
    _applyWallWear(amount) {
      const st = this.state;
      const capacity = this.getWallCapacity();
      if (capacity <= 0) return;
      const prev = st.wallHP || 0;
      const next = Math.min(capacity, Math.max(0, prev - Math.max(0, amount)));
      st.wallHP = next;
      const halfCap = capacity / 2;
      if (prev > 0 && next <= 0) {
        this.addLog('Walls breached! Biters are getting through.', 'combat');
      } else if (prev > halfCap && next <= halfCap && next > 0) {
        this.addLog(`Walls below 50% integrity (${Math.round(next)} HP) — consider rebuilding defenses.`, 'combat');
      }
    }

    takeBeltDamage(amount) {
      // Cumulative ratchet: each breach adds damage; tiers log on crossing
      const st = this.state;
      const prev = st.damageLevel || 0;
      st.damageLevel = Math.min(100, prev + amount);
      st.damaged = st.damageLevel > 0;
      if (prev < 100 && st.damageLevel >= 100) {
        this.addLog('BELTS DESTROYED — total production shutdown until repaired!', 'combat');
      } else if (prev < 50 && st.damageLevel >= 50) {
        this.addLog(`Belt damage at ${st.damageLevel}%! Production at half speed.`, 'combat');
      } else if (prev < 25 && st.damageLevel >= 25) {
        this.addLog('Warning: Belts at 25% damage (-25% speed). Repair soon.', 'combat');
      } else if (prev === 0 && st.damageLevel > 0) {
        this.addLog(`Biters damaged the belts! ${st.damageLevel}% (${Math.round(this.getBeltDamageMultiplier() * 100)}% speed).`, 'combat');
      }
      return true;
    }

    getBeltDamageMultiplier() {
      // Returns the current belt speed multiplier based on damage
      const damage = this.state.damageLevel || 0;
      if (damage >= 100) return 0;
      if (damage >= 50) return 0.5;  // 50% damage = 50% speed
      if (damage >= 25) return 0.75; // 25% damage = 25% speed reduction
      return 1;  // No significant damage
    }

    // -----------------------------------------------------------------------
    // 60-TPS Simulation Tick Loop & Flow Telemetry
    // -----------------------------------------------------------------------
    _advanceRateBucket() {
      const nBuckets = SIM_CONFIG.rateWindowBuckets;
      const bucketTicks = SIM_CONFIG.rateBucketTicks;
      this._rateWindowTicks = Math.min(nBuckets * bucketTicks, this._rateWindowTicks + 1);

      this._rateBucketSubTick += 1;
      if (this._rateBucketSubTick >= bucketTicks) {
        this._rateBucketSubTick = 0;
        this._rateBucketIdx = (this._rateBucketIdx + 1) % nBuckets;
        const old = this._rateBuckets[this._rateBucketIdx];

        for (const [resK, sources] of Object.entries(old.prod)) {
          const tot = this._rateTotalsProd[resK];
          if (!tot) continue;
          for (const [src, amt] of Object.entries(sources)) {
            tot[src] -= amt;
            if (tot[src] <= 1e-12) delete tot[src];
          }
        }
        for (const [resK, consumers] of Object.entries(old.cons)) {
          const tot = this._rateTotalsCons[resK];
          if (!tot) continue;
          for (const [con, amt] of Object.entries(consumers)) {
            tot[con] -= amt;
            if (tot[con] <= 1e-12) delete tot[con];
          }
        }
        old.prod = {};
        old.cons = {};
      }
    }

    _recordFlow(dir, resKey, label, items) {
      if (items <= 0) return;
      const bucket = this._rateBuckets[this._rateBucketIdx][dir];
      if (!bucket[resKey]) bucket[resKey] = {};
      bucket[resKey][label] = (bucket[resKey][label] || 0) + items;

      const totals = dir === 'prod' ? this._rateTotalsProd : this._rateTotalsCons;
      if (!totals[resKey]) totals[resKey] = {};
      totals[resKey][label] = (totals[resKey][label] || 0) + items;
    }

    _syncTelemetryRates() {
      const windowSec = Math.max(1 / SIM_CONFIG.tps, this._rateWindowTicks / SIM_CONFIG.tps);
      
      // Update bus channel tracking. _rateTotalsProd holds item amounts
      // accumulated inside the current rate window — divide by the window
      // length to get a per-second rate.
      for (const ch of BUS_CHANNELS) {
        const chData = this.telemetry.busChannels[ch.id] || { lanes: 0, usedPerSec: 0, capPerSec: 15, speedMult: 1, saturated: false };
        chData.capPerSec = (this.getBusThroughputPerSec() / Math.max(1, this.state.busLanes)) || 15;

        let channelItems = 0;
        for (const res of ch.resources) {
          const srcMap = this._rateTotalsProd[res];
          if (srcMap) for (const amt of Object.values(srcMap)) channelItems += amt;
        }
        chData.usedPerSec = channelItems / windowSec;
        chData.saturated = chData.usedPerSec > chData.capPerSec;
        this.telemetry.busChannels[ch.id] = chData;
      }
      
      // Track total bus throughput used
      let totalBusUsed = 0;
      for (const ch of BUS_CHANNELS) {
        totalBusUsed += this.telemetry.busChannels[ch.id]?.usedPerSec || 0;
      }
      this.telemetry.busThroughputUsed = totalBusUsed;
      
      // Check for any bottleneck
      this.telemetry.busAnyBottleneck = Object.values(this.telemetry.busChannels).some(ch => ch?.saturated);

      for (const k of Object.keys(RESOURCE_DEFS)) {
        let p = 0;
        if (this._rateTotalsProd[k]) {
          for (const v of Object.values(this._rateTotalsProd[k])) p += v;
        }
        let c = 0;
        if (this._rateTotalsCons[k]) {
          for (const v of Object.values(this._rateTotalsCons[k])) c += v;
        }
        this.telemetry.rates[k] = (p - c) / windowSec;
      }
    }

    stepSingleTick() {
      const st = this.state;
      const dt = 1 / SIM_CONFIG.tps;
      const beltDamageMult = this.getBeltDamageMultiplier();
      const damageMult = st.damaged ? beltDamageMult : 1.0;

      this._advanceRateBucket();
      this._stepHandcraft();
      const power = this._stepPowerAndFuel(damageMult);
      this._stepProduction(power.powerSat, power.burnerSat, damageMult);
      this._stepRadar(power.powerSat);
      const research = this._stepResearch(power.powerSat, damageMult);
      this._stepBiters(power.totalPollutionPerMin, power.powerSat, dt);

      this._updateTelemetry({
        kwProduced: power.kwProduced,
        kwDemand: power.kwDemand,
        powerSat: power.powerSat,
        burnerSat: power.burnerSat,
        hasBurners: power.hasBurners,
        coalBurnPerSec: (power.coalBurnedKJ * SIM_CONFIG.tps) / FUEL_KJ.coal,
        pollutionPerMin: power.totalPollutionPerMin,
        scrubbedPerMin: power.scrubbedPerMin,
        spm: research.spm,
        researchStalled: research.stalled
      });

      // v2: evaluate achievement unlocks (cheap — early-outs when all earned)
      this._checkAchievements();

      // v2: snapshot net rates into persistent state ~1x/sec so
      // applyOfflineProgress() can compute gains on a fresh boot (when the
      // runtime telemetry window is still empty). st.lastRates round-trips
      // through export/import and is sanitized in importState.
      this._offlineSnapTick = (this._offlineSnapTick || 0) + 1;
      if (this._offlineSnapTick >= SIM_CONFIG.tps) {
        this._offlineSnapTick = 0;
        st.lastRates = { ...this.telemetry.rates };
      }
    }

    _stepHandcraft() {
      const st = this.state;
      if (st.handcraftQueue.length === 0) return;

      const head = st.handcraftQueue[0];
      if (!head.recipe && head.buildAfter) {
        if (head.buildAfter.busLane) {
          st.busLanes = (st.busLanes || 1) + 1;
          this.addLog(`Expanded Main Bus to ${st.busLanes} parallel lanes. Assign lanes in Logistics.`, 'good');
        } else {
          const bKey = head.buildAfter.bKey;
          const mult = Math.max(1, Math.round(Number(head.buildAfter.mult) || 1));
          // Corrupted entry (unknown building) — drop it so the queue can drain
          if (!BUILDING_DEFS[bKey]) {
            st.handcraftQueue.shift();
            st.handcraftProgress = 0;
            return;
          }
          const prev = st.buildings[bKey] || 0;
          const prevActive = this.getActiveBuildingCount(bKey);
          st.buildings[bKey] = prev + mult;
          st.activeBuildings[bKey] = prevActive + mult;
          this._grantWallIntegrity(bKey, mult);
          this._logBuildingMilestone(bKey, prev);
        }
        st.handcraftQueue.shift();
        st.handcraftProgress = 0;
        return;
      }

      // Corrupted entry (no recipe, no build target) — drop it so the queue
      // can drain instead of wedging handcrafting forever.
      if (!head.recipe) {
        st.handcraftQueue.shift();
        st.handcraftProgress = 0;
        return;
      }

      const rec = RECIPES[head.recipe];
      if (!rec) {
        st.handcraftQueue.shift();
        st.handcraftProgress = 0;
        return;
      }
      // Corrupted count (NaN/<=0) would never finish and would dispense output
      // forever — drop the entry instead.
      if (!Number.isFinite(head.count) || head.count <= 0) {
        st.handcraftQueue.shift();
        st.handcraftProgress = 0;
        return;
      }
      const workerMult = 1 + 0.20 * (st.infiniteTech.workerSpeed || 0);
      st.handcraftProgress += SIM_CONFIG.speedScale * workerMult;
      const need = rec.ticks * SIM_CONFIG.speedScale;

      if (st.handcraftProgress >= need) {
        st.handcraftProgress -= need;

        if (head.isTargetCraft && head.escrow) {
          for (const [inK, inV] of Object.entries(rec.in)) {
            head.escrow[inK] = Math.max(0, (head.escrow[inK] || 0) - inV);
          }
        }

        const targetEntry = head.buildId
          ? st.handcraftQueue.find(q =>
              (q.buildAfter && q.buildAfter.buildId === head.buildId) ||
              (q.isTargetCraft && q.targetBuildId === head.buildId)
            )
          : null;
        const escrowHolder = targetEntry
          ? (targetEntry.buildAfter || targetEntry)
          : null;

        for (const [outK, outV] of Object.entries(rec.out)) {
          let toInventory = outV;
          if (escrowHolder && escrowHolder.escrowNeed && (escrowHolder.escrowNeed[outK] || 0) > 0) {
            const take = Math.min(outV, escrowHolder.escrowNeed[outK]);
            escrowHolder.escrowNeed[outK] -= take;
            escrowHolder.escrow[outK] = (escrowHolder.escrow[outK] || 0) + take;
            toInventory -= take;
          }
          if (toInventory > 0) {
            this.addResource(outK, toInventory);
            this._recordFlow('prod', outK, 'Engineer Handcraft', toInventory);
          }
        }

        head.count -= 1;
        if (head.count <= 0) {
          st.handcraftQueue.shift();
          st.handcraftProgress = 0;
        }
      }
    }

    _consumeFuelBuffer(bufferKey, neededKJ, fuelResKey = 'coal') {
      const st = this.state;
      let burnedKJ = 0;
      let sat = 1;
      const unitKJ = FUEL_KJ[fuelResKey] || FUEL_KJ.coal;

      while (st[bufferKey] < neededKJ && (st.resources[fuelResKey] || 0) >= 1) {
        st.resources[fuelResKey] -= 1;
        st[bufferKey] += unitKJ;
      }

      if (st[bufferKey] >= neededKJ) {
        st[bufferKey] -= neededKJ;
        burnedKJ = neededKJ;
      } else {
        sat = st[bufferKey] / neededKJ;
        burnedKJ = st[bufferKey];
        st[bufferKey] = 0;
      }

      return { sat, burnedKJ };
    }

    // A building is "stalled" when it would produce nothing this tick:
    // drills/pumpjacks whose output storage is full, smelters/crafters that
    // cannot start a cycle (outputs can't fit a full batch, or inputs/reserve
    // unavailable), or requester stations with no config / target already met /
    // missing inputs. Stalled machines draw no fuel/power and emit no pollution.
    // Machines already mid-cycle (crafterLoaded) are not considered stalled so
    // they can finish the cycle they paid inputs for.
    _isBuildingStalled(bKey, def) {
      const st = this.state;
      const rec = def.recipe ? RECIPES[def.recipe] : null;

      if (def.role === 'drill' || def.role === 'edrill' || def.role === 'oil') {
        const ore = def.role === 'oil' ? (def.output || 'crudeOil') : def.ore;
        return this.isStorageFull(ore);
      }

      // v2 Batch 2: Requester Stations are idle (and draw no power) when
      // unconfigured, when the target stock is already met, when the output
      // storage is full, or when recipe inputs / min-reserve are unavailable.
      if (def.role === 'requester') {
        const cfg = this.getRequesterConfig(bKey);
        if (!cfg) return true;
        if (!Number.isFinite(cfg.target) || !(cfg.target >= 1)) return true;
        const outKey = cfg.resource;
        if ((st.resources[outKey] || 0) >= cfg.target) return true;
        if (this.isStorageFull(outKey)) return true;
        const recipeKey = this._findRequesterRecipe(outKey);
        if (!recipeKey) return true; // hand-edited save: resource no recipe can make
        if (!this.canAffordProduction(RECIPES[recipeKey].in)) return true;
        return false;
      }

      if (def.role === 'smelter' || def.role === 'crafter' || def.role === 'crusher') {
        if (st.crafterLoaded[bKey]) return false;
        // A full batch is qty × prestige multiplier, so backpressure must
        // reserve the boosted amount, not the raw recipe amount.
        const prodMult = this.getProductionMult();
        const outputsFit = Object.entries(rec.out).every(
          ([k, qty]) => (this.getStorageCap(k) - (st.resources[k] || 0)) >= qty * prodMult - 1e-9
        );
        if (!outputsFit) return true;
        if (!this.canAffordProduction(rec.in)) return true;
        return false;
      }

      return false;
    }

    _stepPowerAndFuel(damageMult = 1) {
      const st = this.state;
      const tps = SIM_CONFIG.tps;

      let kwProduced = 0;
      let kwDemand = 0;
      let burnerFuelNeededKJ = 0;
      let totalPollutionPerMin = 0;

      // First pass: tally power demand/supply and collect active pollution
      // sources. Pollution is scaled by each source's limiting saturation
      // AFTER the fuel/power saturations are resolved below, so browned-out
      // machines and idle boilers don't "pollute for free."
      const pollutionSources = [];
      for (const [bKey, def] of Object.entries(BUILDING_DEFS)) {
        const count = this.getActiveBuildingCount(bKey);
        if (count <= 0) continue;
        // Stalled machines (full output / missing inputs / min-reserve) draw no fuel or power
        const stalled = this._isBuildingStalled(bKey, def);
        if (!stalled) {
          if (def.role === 'solar') kwProduced += count * def.kwOut;
          if (def.kwDraw) kwDemand += count * def.kwDraw;
          if (def.fuelKW) burnerFuelNeededKJ += count * (def.fuelKW / tps);
          if (def.pollutionPerMin) pollutionSources.push({ count, def });
        }
      }

      let burnerSat = 1;
      let coalBurnedKJ = 0;
      if (burnerFuelNeededKJ > 0) {
        const res = this._consumeFuelBuffer('burnerFuelKJ', burnerFuelNeededKJ, 'coal');
        burnerSat = res.sat;
        coalBurnedKJ += res.burnedKJ;
        if (res.burnedKJ > 0) {
          this._recordFlow('cons', 'coal', 'Burner Drills & Furnaces', res.burnedKJ / FUEL_KJ.coal);
        }
      }

      // Nuclear Reactors run cleanly ahead of coal boilers
      const reactorCount = this.getActiveBuildingCount('nuclearReactor');
      const afterSolarDemandKW = Math.max(0, kwDemand - kwProduced);
      const maxNuclearKW = reactorCount * (BUILDING_DEFS.nuclearReactor.kwOut || 40000);
      const targetNuclearKW = Math.min(maxNuclearKW, afterSolarDemandKW);
      const reactorFuelNeededKJ = targetNuclearKW / tps;
      if (reactorFuelNeededKJ > 0) {
        const res = this._consumeFuelBuffer('reactorFuelKJ', reactorFuelNeededKJ, 'uraniumFuelCell');
        kwProduced += targetNuclearKW * res.sat;
        if (res.burnedKJ > 0) {
          this._recordFlow('cons', 'uraniumFuelCell', 'Nuclear Reactors', res.burnedKJ / FUEL_KJ.uraniumFuelCell);
        }
      }

      // Fusion Reactors (Aquilo) run after nuclear, before coal boilers
      const fusionCount = this.getActiveBuildingCount('fusionReactor');
      const afterNuclearDemandKW = Math.max(0, kwDemand - kwProduced);
      const maxFusionKW = fusionCount * (BUILDING_DEFS.fusionReactor.kwOut || 25000);
      const targetFusionKW = Math.min(maxFusionKW, afterNuclearDemandKW);
      const fusionFuelNeededKJ = targetFusionKW / tps;
      if (fusionFuelNeededKJ > 0) {
        const res = this._consumeFuelBuffer('fusionFuelKJ', fusionFuelNeededKJ, 'lithium');
        kwProduced += targetFusionKW * res.sat;
        if (res.burnedKJ > 0) {
          this._recordFlow('cons', 'lithium', 'Fusion Reactors', res.burnedKJ / FUEL_KJ.lithium);
        }
      }

      const boilerCount = this.getActiveBuildingCount('steamPowerUnit');
      const remainingElectricDemandKW = Math.max(0, kwDemand - kwProduced);
      const maxSteamKW = boilerCount * (BUILDING_DEFS.steamPowerUnit.kwOut || 1800);
      const targetSteamKW = Math.min(maxSteamKW, remainingElectricDemandKW);
      const boilerFuelNeededKJ = targetSteamKW / tps;
      let boilerLoadSat = 0;

      if (boilerFuelNeededKJ > 0) {
        const res = this._consumeFuelBuffer('boilerFuelKJ', boilerFuelNeededKJ, 'coal');
        coalBurnedKJ += res.burnedKJ;
        kwProduced += targetSteamKW * res.sat;
        boilerLoadSat = maxSteamKW > 0 ? (targetSteamKW * res.sat) / maxSteamKW : 0;
        if (res.burnedKJ > 0) {
          this._recordFlow('cons', 'coal', 'Steam Boilers', res.burnedKJ / FUEL_KJ.coal);
        }
      }

      let powerSat = kwDemand > 0 ? Math.min(1, kwProduced / kwDemand) : 1;

      // ── v2 Batch 4: Accumulator energy storage ──
      // Runs AFTER produced/demand are fully known (solar + throttled
      // nuclear/fusion/boilers) and BEFORE the pollution/scrubber passes, so
      // every downstream consumer of powerSat (production, research, radar,
      // scrubbers, laser turrets) sees the storage-boosted grid.
      //   surplus = produced - demand  -> charge at surplus x dt (capped)
      //   deficit = demand - produced  -> discharge up to min(stored, deficit x dt)
      // Discharge never touches kwDemand and generators already throttled to
      // demand above, so there is no feedback loop. kwProduced/kwDemand
      // telemetry stay RAW (physical generation/demand); only powerSat
      // reflects stored discharge. Burner saturation semantics untouched.
      const dt = 1 / tps;
      const accCapacity = this.getAccumulatorCapacity();
      if (accCapacity > 0) {
        const stored = Math.max(0, Number(st.storedEnergyKJ) || 0);
        if (kwProduced > kwDemand) {
          st.storedEnergyKJ = Math.min(accCapacity, stored + (kwProduced - kwDemand) * dt);
        } else if (kwDemand > kwProduced && stored > 0) {
          const deficitKW = kwDemand - kwProduced;
          const dischargedKJ = Math.min(stored, deficitKW * dt);
          st.storedEnergyKJ = stored - dischargedKJ;
          if (dischargedKJ > 0) {
            powerSat = Math.min(1, (kwProduced + dischargedKJ / dt) / kwDemand);
          }
        }
      } else if (st.storedEnergyKJ > 0) {
        // No active accumulators (sold / slider to 0) — energy dissipates.
        st.storedEnergyKJ = 0;
      }

      const hasBurners = burnerFuelNeededKJ > 0;

      // Second pass: emit pollution proportional to how much each machine is
      // actually running — burner machines scale with burnerSat, electric
      // machines with powerSat, steam boilers with their real load factor.
      for (const src of pollutionSources) {
        const def = src.def;
        let sat = 1;
        if (def.fuelKW) sat = burnerSat;
        else if (def.role === 'power') sat = boilerLoadSat;
        else if (def.kwDraw) sat = powerSat;
        totalPollutionPerMin += src.count * def.pollutionPerMin * damageMult * sat;
      }

      // Pollution Scrubbers filter airborne pollution (only while the grid is
      // at least partially powered). The effective value drives evolution and
      // wave progress; telemetry reports both raw-scrubbed and net figures.
      // v2 balance: scrubbing is capped at 90% of raw pollution — full
      // immunity (zero waves forever) is no longer possible; a 10% leak
      // always reaches the nests no matter how many scrubbers you build.
      const scrubberCount = this.getActiveBuildingCount('scrubber');
      let scrubbedPerMin = 0;
      if (scrubberCount > 0 && powerSat > 0) {
        scrubbedPerMin = Math.min(totalPollutionPerMin * 0.9, scrubberCount * SIM_CONFIG.scrubberPollutionPerMin);
      }
      const effectivePollutionPerMin = Math.max(0, totalPollutionPerMin - scrubbedPerMin);
      return {
        kwProduced, kwDemand, powerSat, burnerSat, hasBurners, coalBurnedKJ,
        totalPollutionPerMin: effectivePollutionPerMin,
        scrubbedPerMin
      };
    }

    _stepProduction(powerSat, burnerSat, damageMult) {
      const st = this.state;
      const tps = SIM_CONFIG.tps;
      const miningProdMult = 1 + 0.10 * (st.infiniteTech.miningProd || 0) + 0.10 * (st.infiniteTech.promethiumMastery || 0);
      // v2 Batch 3: only UNASSIGNED trains grant the global +25% mining
      // bonus (floor at 0); trains assigned to a rail line boost their
      // line's ore instead. With zero lines this is exactly the old math.
      const trainMult = 1 + 0.25 * Math.max(0, this.getActiveBuildingCount('cargoTrain') - this.getAssignedTrains());
      // Prestige multiplier: +10% output per prestige point (see getProductionMult)
      const prodMult = this.getProductionMult();

      // v2 Batch 3: rail network — map ore -> line for O(1) drill lookups
      // (ores are unique per line). railConsumed tracks this tick's
      // throttled inflow per ore for getRailLines(); _railTickCapped flags
      // the ores whose line budget ran out this tick (drill 'rail cap'
      // status).
      const railOreMap = {};
      for (const line of this._railLinesSafe()) {
        if (line && typeof line.ore === 'string' && !railOreMap[line.ore]) railOreMap[line.ore] = line;
      }
      const railConsumed = {};
      // Per-ore throughput budget REMAINING this tick (lazily initialized to
      // capacityPerSec × dt by the first rail drill of that ore, then shared
      // across every other drill key of the same ore — BUILDING_DEFS order).
      const railBudgetLeft = {};
      this._railTickCapped = {};

      for (const [bKey, def] of Object.entries(BUILDING_DEFS)) {
        const count = this.getActiveBuildingCount(bKey);
        if (count <= 0) continue;

        if (def.role === 'drill' || def.role === 'edrill') {
          if (this._isBuildingStalled(bKey, def)) continue;
          const sat = def.role === 'drill' ? burnerSat : powerSat;
          const availPatch = st.patches[def.ore] || 0;
          // v2 Batch 3: a rail line on this drill's ore boosts yield (+50%)
          // and subjects the ore's total rail-drill inflow to the line
          // throughput budget (capped below). Drills of unlined ores — and
          // everything else — are unaffected.
          const railLine = railOreMap[def.ore] || null;
          const railMult = railLine ? RAIL_YIELD_BONUS : 1;
          // v2 balance: belt damage slows drills/edrills too (crafters,
          // research and pollution already used damageMult — consistency fix).
          const baseExtract = count * (def.ratePerSec / tps) * sat * trainMult * damageMult * railMult;
          let extracted = 0;
          let patchTake = 0; // amount actually debited from the patch reserve
          if (availPatch > 0) {
            extracted = Math.min(availPatch, baseExtract);
            patchTake = extracted;
            if (availPatch - extracted <= 0) {
              // Add residual trickle for any remaining capacity on the exact tick a patch empties
              const remFrac = 1 - extracted / Math.max(1e-9, baseExtract);
              extracted += baseExtract * remFrac * SIM_CONFIG.exhaustedDrillMult;
            }
          } else {
            extracted = baseExtract * SIM_CONFIG.exhaustedDrillMult;
          }
          // Prestige multiplier applies to drill/edrill yield
          let yielded = extracted * miningProdMult * prodMult;
          // v2 Batch 3: rail throttle — cap the ore's TOTAL rail-drill inflow
          // this tick at capacityPerSec × dt, shared across every drill key
          // of that ore (BUILDING_DEFS order). Drills beyond the remaining
          // budget stall for the tick (no yield, no patch extraction); the
          // drill that exhausts the budget is scaled down fractionally so the
          // cap is exact. Non-rail drills of the ore are separate building
          // keys and were never boosted or budgeted here.
          if (railLine) {
            if (railBudgetLeft[def.ore] === undefined) {
              const capacityPerSec = RAIL_BASE_THROUGHPUT + RAIL_THROUGHPUT_PER_TRAIN * (railLine.trains || 0);
              railBudgetLeft[def.ore] = capacityPerSec / tps;
            }
            const remaining = railBudgetLeft[def.ore];
            if (yielded > remaining) {
              const frac = remaining > 0 ? remaining / yielded : 0;
              extracted *= frac;
              patchTake *= frac;
              yielded = remaining;
              railBudgetLeft[def.ore] = 0;
              this._railTickCapped[def.ore] = true;
            } else {
              railBudgetLeft[def.ore] = remaining - yielded;
            }
          }
          if (availPatch > 0) {
            st.patches[def.ore] -= patchTake;
            if (st.patches[def.ore] < SIM_CONFIG.lowOreWarnThreshold && !st.lowOreWarned[def.ore]) {
              st.lowOreWarned[def.ore] = true;
              this.addLog(
                `Low ore reserve: ${RESOURCE_DEFS[def.ore].name} (< ${SIM_CONFIG.lowOreWarnThreshold} left). Use Radars to scan new deposits (drills drop to 20% at 0).`,
                'combat'
              );
            }
          }
          if (yielded > 0) {
            this.addResource(def.ore, yielded);
            this._recordFlow('prod', def.ore, def.name, yielded);
            if (railLine) railConsumed[def.ore] = (railConsumed[def.ore] || 0) + yielded;
          }
        } else if (def.role === 'oil') {
          if (this._isBuildingStalled(bKey, def)) continue;
          const outKey = def.output || 'crudeOil';
          // Prestige multiplier applies to oil/platform extraction.
          // v2 balance: miningProdMult does NOT apply to infinite sources
          // (crude oil / asteroid chunks) — thematically off; belt damage does.
          const yielded = count * (def.ratePerSec / tps) * powerSat * damageMult * prodMult;
          this.addResource(outKey, yielded);
          this._recordFlow('prod', outKey, def.name, yielded);
        } else if (def.role === 'requester') {
          // v2 Batch 2: Requester Station — auto-produces the configured
          // resource toward its target stock. Continuous production (no
          // crafter cycle state): 0.5 output-units/s per active station,
          // prestige-boosted output, power-scaled like crafters. Inputs are
          // consumed proportionally to the output actually delivered (no
          // waste when clamped near target/cap). Stations are clean: they
          // have no pollutionPerMin and emit zero pollution.
          if (this._isBuildingStalled(bKey, def)) continue;
          const cfg = this.getRequesterConfig(bKey);
          if (!cfg) continue;
          const recipeKey = this._findRequesterRecipe(cfg.resource);
          if (!recipeKey) continue;
          const rec = RECIPES[recipeKey];
          const outKey = cfg.resource;
          const outPerCycle = rec.out[outKey] > 0 ? rec.out[outKey] : 1;
          // Nominal output this tick (prestige-boosted, power-scaled).
          const nominal = count * (def.ratePerSec / tps) * powerSat * prodMult;
          // Never above storage cap, never past the target (fractional top-off;
          // the one-batch overshoot allowance is satisfied by clamping exactly).
          const capHead = this.getStorageCap(outKey) - (st.resources[outKey] || 0);
          const targetHead = cfg.target - (st.resources[outKey] || 0);
          const toAdd = Math.min(nominal, Math.max(0, capHead), Math.max(0, targetHead));
          if (!(toAdd > 1e-12)) continue;
          // Input consumption scales with the unboosted cycle-equivalents
          // actually delivered (crafters never boost inputs with prestige).
          const rawCycles = toAdd / prodMult / outPerCycle;
          for (const [inK, inV] of Object.entries(rec.in)) {
            const need = inV * rawCycles;
            const have = st.resources[inK] || 0;
            const take = Math.min(have, need);
            st.resources[inK] = Math.max(0, have - take);
            this._recordFlow('cons', inK, def.name, take);
          }
          this.addResource(outKey, toAdd); // addResource re-clamps at cap (safety)
          this._recordFlow('prod', outKey, def.name, toAdd);
        } else if (def.role === 'smelter' || def.role === 'crafter' || def.role === 'crusher') {
          const rec = RECIPES[def.recipe];
          // Coal-fired smelters are fuel-limited (burnerSat); electric smelters
          // and the Foundry are grid-limited like crafters — they must respect
          // powerSat or they keep smelting at full speed through brownouts.
          const sat = def.role === 'smelter' && def.fuelKW ? burnerSat : powerSat;
          const bDamageMult = (def.recipe === 'firearmMag' || def.recipe === 'piercingMag' || def.recipe === 'cannonShell') ? 1 : damageMult;
          const speedMult = this.getCrafterSpeedMult(def);

          const effectiveSpeed = Math.round(def.speedMilli * count * sat * bDamageMult * speedMult);
          if (effectiveSpeed <= 0) continue;

          if (!st.crafterLoaded[bKey]) {
            if (this._isBuildingStalled(bKey, def)) continue;
            this.spendCost(rec.in, 1);
            st.crafterLoaded[bKey] = true;
          }

          const startProg = st.crafterProgress[bKey] || 0;
          st.crafterProgress[bKey] = startProg + effectiveSpeed;
          const need = rec.ticks * SIM_CONFIG.speedScale;

          let completed = 0;
          let safety = 0;
          while (st.crafterProgress[bKey] >= need && safety < 25) {
            st.crafterProgress[bKey] -= need;
            for (const [outK, outV] of Object.entries(rec.out)) {
              // Per-unit output amount × prestige multiplier (inputs are NOT boosted)
              const boosted = outV * prodMult;
              this.addResource(outK, boosted);
              if (PLATE_STAT_RES[outK]) this._bumpStat('platesProduced', boosted);
            }
            if (def.recipe === 'spaceScience') {
              st.rocketsLaunched = (st.rocketsLaunched || 0) + 1;
              this.addLog(
                `Rocket #${st.rocketsLaunched} launched! +500 Space Science generated.`,
                'tech'
              );
            }
            st.crafterLoaded[bKey] = false;
            completed++;
            safety++;
            if (st.crafterProgress[bKey] > 0) {
              if (!this._isBuildingStalled(bKey, def)) {
                this.spendCost(rec.in, 1);
                st.crafterLoaded[bKey] = true;
              } else {
                st.crafterProgress[bKey] = 0;
                break;
              }
            }
          }
          if (st.crafterProgress[bKey] > need) {
            st.crafterProgress[bKey] = need;
          }

          const endProg = st.crafterProgress[bKey];
          const actualCycles = Math.max(0, (completed * need + endProg - startProg) / need);
          if (actualCycles > 0) {
            for (const [inK, inV] of Object.entries(rec.in)) {
              this._recordFlow('cons', inK, def.name, inV * actualCycles);
            }
            for (const [outK, outV] of Object.entries(rec.out)) {
              // Match the boosted per-unit output actually delivered above
              this._recordFlow('prod', outK, def.name, outV * prodMult * actualCycles);
            }
          }
        }
      }

      // Bus/belt flow telemetry is computed by _syncTelemetryRates(); this step
      // only mutates resources, patches, and crafter state.

      // v2 Batch 3: smooth each rail line's measured inflow into the
      // getRailLines() telemetry and run the persistent-saturation watch.
      this._stepRailTelemetry(railConsumed, tps);
    }

    getRadarScanCost() {
      return Math.round(45 * Math.pow((this.state.sectorRadius || 0) + 1, 1.45));
    }

    _stepRadar(powerSat) {
      const st = this.state;
      const radarCount = this.getActiveBuildingCount('radar');
      if (radarCount <= 0 || powerSat <= 0) return;

      const areaCost = this.getRadarScanCost();
      st.radarScanProgress += radarCount * (1.5 / SIM_CONFIG.tps) * powerSat;
      if (st.radarScanProgress >= areaCost) {
        st.radarScanProgress -= areaCost;
        st.sectorRadius += 1;
        const growth = Math.pow(1 + st.sectorRadius / 4, 1.5);
        const ores = ['ironOre', 'copperOre', 'coal', 'stone'];
        if (st.tech.nuclearPower) ores.push('uraniumOre');
        if (st.tech.vulcanus) ores.push('tungstenOre');
        if (st.tech.fulgora) ores.push('scrap');
        if (st.tech.gleba) ores.push('yumako');
        if (st.tech.aquilo) ores.push('lithiumOre');

        // Prioritize the lowest ore patch if any reserve is under 3,000
        let foundOre = ores[st.sectorRadius % ores.length];
        let minAmt = Infinity;
        let minOre = null;
        for (const o of ores) {
          const amt = st.patches[o] || 0;
          if (amt < minAmt) {
            minAmt = amt;
            minOre = o;
          }
        }
        if (minAmt < 3000 && minOre) {
          foundOre = minOre;
        }

        const bonusAmt = Math.round(10000 * growth);
        st.patches[foundOre] = (st.patches[foundOre] || 0) + bonusAmt;
        st.lowOreWarned[foundOre] = false;
        this.addLog(
          `Radar scanned Sector Ring ${st.sectorRadius}: discovered +${bonusAmt.toLocaleString()} ${RESOURCE_DEFS[foundOre].name}!`,
          'good'
        );
      }
    }

    _stepResearch(powerSat, damageMult) {
      const st = this.state;
      const labCount = this.getActiveBuildingCount('lab');
      if (labCount <= 0 || !st.activeResearch || powerSat <= 0) {
        return { spm: 0, stalled: false };
      }

      const tps = SIM_CONFIG.tps;
      const dt = 1 / tps;
      const labSpeedMult = 1 + 0.20 * (st.infiniteTech.labSpeed || 0) + 0.10 * (st.infiniteTech.promethiumMastery || 0);
      // Prestige multiplier speeds up lab work (report spm scales with it too)
      const prodMult = this.getProductionMult();
      // Runtime type guard (defense in depth): activeResearch must be a
      // string or startsWith throws every tick — corrupt saves are also
      // sanitized in importState.
      if (typeof st.activeResearch !== 'string') {
        st.activeResearch = st.researchQueue.shift() || null;
        st.researchProgressSec = st.activeResearch ? (st.techProgress[st.activeResearch] || 0) : 0;
        return { spm: 0, stalled: false };
      }
      const isInf = st.activeResearch.startsWith('inf:');
      let reqPacks = {};
      let timeSec = 30;
      let techTitle = '';

      if (isInf) {
        const iKey = st.activeResearch.slice(4);
        const iDef = INFINITE_TECH_DEFS[iKey];
        // Corrupted save token — skip to the next queued research instead of crashing
        if (!iDef) {
          st.activeResearch = st.researchQueue.shift() || null;
          st.researchProgressSec = st.activeResearch ? (st.techProgress[st.activeResearch] || 0) : 0;
          return { spm: 0, stalled: false };
        }
        const lvl = st.infiniteTech[iKey] || 0;
        const cost = this.getInfiniteTechCost(iKey, lvl);
        for (const p of iDef.packs) reqPacks[p] = cost;
        timeSec = 30 + lvl * 5;
        techTitle = `${iDef.name} ${lvl + 1}`;
      } else {
        const tDef = TECH_DEFS[st.activeResearch];
        if (!tDef) {
          st.activeResearch = st.researchQueue.shift() || null;
          st.researchProgressSec = st.activeResearch ? (st.techProgress[st.activeResearch] || 0) : 0;
          return { spm: 0, stalled: false };
        }
        reqPacks = tDef.packs;
        timeSec = tDef.timeSec;
        techTitle = tDef.name;
      }

      const remainingSec = Math.max(0, timeSec - st.researchProgressSec);
      const dtWork = Math.min(remainingSec, dt * labCount * powerSat * labSpeedMult * damageMult * prodMult);
      const frac = dtWork / timeSec;
      const EPS = 1e-9;

      for (const [pKey, pTotal] of Object.entries(reqPacks)) {
        if ((st.resources[pKey] || 0) + EPS < pTotal * frac) {
          return { spm: 0, stalled: true };
        }
      }

      let tickPacks = 0;
      for (const [pKey, pTotal] of Object.entries(reqPacks)) {
        const consumed = Math.min(st.resources[pKey] || 0, pTotal * frac);
        st.resources[pKey] = Math.max(0, (st.resources[pKey] || 0) - consumed);
        this._recordFlow('cons', pKey, 'Labs (Research)', consumed);
        tickPacks += consumed;
      }

      st.researchProgressSec += dtWork;
      st.techProgress[st.activeResearch] = st.researchProgressSec;

      if (st.researchProgressSec + EPS >= timeSec) {
        delete st.techProgress[st.activeResearch];
        st.researchProgressSec = 0;
        if (isInf) {
          const iKey = st.activeResearch.slice(4);
          st.infiniteTech[iKey] = (st.infiniteTech[iKey] || 0) + 1;
        } else {
          st.tech[st.activeResearch] = true;
          this._bumpStat('techsCompleted'); // base techs only (v2 stats/prestige)
        }
        this.addLog(`Research complete: ${techTitle}.`, 'tech');
        st.activeResearch = st.researchQueue.shift() || null;
        st.researchProgressSec = st.activeResearch ? (st.techProgress[st.activeResearch] || 0) : 0;
      }

      return { spm: tickPacks * tps * 60, stalled: false };
    }

    // -----------------------------------------------------------------------
    // Difficulty modes (v2 Batch 5)
    // -----------------------------------------------------------------------

    // Set the biter-pressure tier. Only real DIFFICULTY_DEFS keys are
    // accepted (prototype-chain traps like 'toString' rejected); changing
    // mid-game is allowed and takes effect from the next tick. Logs only on
    // an actual change (re-selecting the current tier is a silent no-op so
    // UI refreshes never spam the log). Returns true on success, false for
    // invalid keys.
    setDifficulty(key) {
      if (typeof key !== 'string' ||
          !Object.prototype.hasOwnProperty.call(DIFFICULTY_DEFS, key)) return false;
      const st = this.state;
      if (st.difficulty === key) return true;
      st.difficulty = key;
      this.addLog(`Difficulty set to ${DIFFICULTY_DEFS[key].name}. Biter pressure adjusted.`, 'info');
      return true;
    }

    // Current tier definition as a shallow copy INCLUDING `key` — callers
    // (UI) can read/mutate it without touching the shared DIFFICULTY_DEFS
    // table. Missing/corrupt st.difficulty falls back to 'normal', so this
    // always returns a valid object.
    getDifficultyInfo() {
      const st = this.state;
      const key = st && typeof st.difficulty === 'string' &&
        Object.prototype.hasOwnProperty.call(DIFFICULTY_DEFS, st.difficulty)
        ? st.difficulty
        : 'normal';
      return { ...DIFFICULTY_DEFS[key], key };
    }

    _stepBiters(totalPollutionPerMin, powerSat, dt) {
      const st = this.state;
      const prevEvo = st.evolution;
      const pollutionThisTick = (totalPollutionPerMin / 60) * dt;
      // v2 Batch 5: difficulty multipliers. normal = 1.0/1.0, which is exact
      // under IEEE multiplication (x * 1.0 === x) — normal mode stays
      // byte-identical to pre-Batch-5 behavior. hasOwnProperty guard (not a
      // truthy lookup) so hand-edited states can't hit Object.prototype
      // members like 'toString'.
      const diffDef = typeof st.difficulty === 'string' &&
        Object.prototype.hasOwnProperty.call(DIFFICULTY_DEFS, st.difficulty)
        ? DIFFICULTY_DEFS[st.difficulty]
        : DIFFICULTY_DEFS.normal;
      if (pollutionThisTick > 0 || st.evoH > 0) {
        // evoMult scales the ENTIRE accrual rate (time term + pollution term)
        st.evoH += (0.000002 * dt + 0.0000005 * pollutionThisTick) * diffDef.evoMult;
        st.evolution = 1 - Math.exp(-st.evoH);
      }

      if (prevEvo < 0.015 && st.evolution >= 0.015) {
        this.addLog('Pollution is drawing nearby Biters. Research Military and build Gun Turrets in Defense.', 'combat');
      }

      // Biter nests regrow whenever evolution crosses a new 0.1 threshold
      // (max +1 nest per tick, hard cap 12).
      const prevMarks = Math.floor(prevEvo * 10);
      const curMarks = Math.floor(st.evolution * 10);
      if (curMarks > prevMarks && curMarks >= 1) {
        const gained = Math.max(0, Math.min(1, 12 - (st.nests || 0), curMarks - prevMarks));
        if (gained > 0) {
          st.nests = (st.nests || 0) + gained;
          this.addLog('A new biter nest has sprouted!', 'combat');
        }
      }

      if (st.evolution >= 0.025 && pollutionThisTick > 0) {
        st.waveProgress += pollutionThisTick * (0.09 + st.evolution * 0.45);
        if (st.waveProgress >= 100) {
          st.waveProgress = 0;
          // Each surviving biter nest makes waves 12% stronger; the v2
          // Batch 5 difficulty waveMult is applied LAST (after nest scaling).
          const waveStrength = (10 + Math.pow(st.evolution * 100, 1.35)) * (1 + (st.nests || 0) * 0.12) * diffDef.waveMult;
          const physMult = 1 + 0.15 * (st.infiniteTech.physDamage || 0) + 0.15 * (st.infiniteTech.promethiumMastery || 0);
          const turrets = this.getActiveBuildingCount('gunTurret');
          const lasers = this.getActiveBuildingCount('laserTurret');
          const artillery = this.getActiveBuildingCount('artilleryTurret');

          let shotBudget = turrets * 5;
          let piercingUsed = 0;
          let firearmUsed = 0;
          let artilleryShots = 0;
          let defensePower = lasers * 45 * powerSat;

          // Artillery fires first: each active turret lobbing one cannon
          // shell adds ~150 defense power (scaled by power saturation).
          // Magazine fire below mops up whatever the shells leave open.
          // v2 audit fix: the need-gate divides by the SAME per-shell value
          // the shells actually deliver (150 × powerSat), so browned-out
          // artillery fires more shells instead of under-firing; artillery is
          // skipped entirely at powerSat === 0.
          if (artillery > 0 && powerSat > 0 && defensePower < waveStrength) {
            const shellAvail = Math.floor(st.resources.cannonShell || 0);
            const perShell = 150 * powerSat;
            const needShots = Math.ceil((waveStrength - defensePower) / perShell);
            artilleryShots = Math.min(artillery, shellAvail, needShots);
            if (artilleryShots > 0) {
              st.resources.cannonShell -= artilleryShots;
              this._recordFlow('cons', 'cannonShell', 'Artillery Turrets', artilleryShots);
              defensePower += artilleryShots * perShell;
            }
          }

          const piercAvail = Math.floor(st.resources.piercingMag || 0);
          if (shotBudget > 0 && piercAvail > 0 && defensePower < waveStrength) {
            const needPierc = Math.ceil((waveStrength - defensePower) / (24 * physMult));
            piercingUsed = Math.min(shotBudget, piercAvail, needPierc);
            st.resources.piercingMag -= piercingUsed;
            shotBudget -= piercingUsed;
            defensePower += piercingUsed * 24 * physMult;
          }

          const fireAvail = Math.floor(st.resources.firearmMag || 0);
          if (shotBudget > 0 && fireAvail > 0 && defensePower < waveStrength) {
            const needFire = Math.ceil((waveStrength - defensePower) / (12 * physMult));
            firearmUsed = Math.min(shotBudget, fireAvail, needFire);
            st.resources.firearmMag -= firearmUsed;
            defensePower += firearmUsed * 12 * physMult;
          }

          if (defensePower >= waveStrength) {
            const parts = [];
            if (artilleryShots > 0) parts.push(`${artilleryShots} cannon shell${artilleryShots === 1 ? '' : 's'}`);
            if (piercingUsed > 0) parts.push(`${piercingUsed} piercing`);
            if (firearmUsed > 0) parts.push(`${firearmUsed} firearm`);
            const ammoText = parts.length > 0 ? ` (${parts.join(', ')} rounds expended)` : ' (laser perimeter)';
            this.addLog(`Biter attack repelled${ammoText}.`, 'info');
            this._bumpStat('wavesRepelled');

            // Artillery offensive payoff: repelled waves grind down biter
            // nests. v2 audit fix: progress only accrues when shells were
            // actually consumed that wave — idle artillery (wave already
            // handled by lasers, no shells, brownout) no longer grinds nests.
            if (artilleryShots > 0 && st.nests > 0) {
              st.nestKillProgress = (st.nestKillProgress || 0) + artilleryShots;
              if (st.nestKillProgress >= 3) {
                st.nestKillProgress = 0;
                st.nests = Math.max(0, (st.nests || 0) - 1);
                this._bumpStat('nestsDestroyed');
                this.addLog(`Artillery destroyed a biter nest! (${st.nests} remaining)`, 'combat');
              }
            }

            // Standing walls absorb ordinary wave wear on repelled attacks
            if (this.getWallCapacity() > 0) {
              this._applyWallWear(Math.ceil(waveStrength * 2));
            }
          } else if (this.getWallCapacity() > 0 && (st.wallHP || 0) > 0) {
            // Walls soak the breach: no belt damage, but the fortification takes
            // heavy extra wear (waveStrength * 5, clamped to remaining HP).
            // The wave was stopped without belt damage, so it counts as repelled
            // for the v2 stats/achievements ("survive N waves").
            this._bumpStat('wavesRepelled');
            this._applyWallWear(Math.ceil(waveStrength * 5));
            if ((st.wallHP || 0) > 0) {
              this.addLog('Walls held the line — biters battered against the fortification.', 'combat');
            }
          } else {
            // Cumulative breach damage, scaled by wave strength (retuned so all
            // documented tiers are reachable: early hits ~13, late hits cap 40)
            const damageAmount = Math.min(40, 12 + Math.floor(waveStrength * 0.15));
            this.takeBeltDamage(damageAmount);
            this._bumpStat('wavesBreached');
          }
        }
      }
    }

    _updateTelemetry(metrics) {
      this._syncTelemetryRates();
      this.telemetry.kwProduced = metrics.kwProduced;
      this.telemetry.kwDemand = metrics.kwDemand;
      this.telemetry.powerSat = metrics.powerSat;
      this.telemetry.burnerSat = metrics.burnerSat;
      this.telemetry.hasBurners = metrics.hasBurners;
      this.telemetry.coalBurnPerSec = metrics.coalBurnPerSec;
      // Bus/belt flow telemetry is owned by _syncTelemetryRates() (busChannels,
      // busAnyBottleneck, busThroughputUsed) — do NOT clobber it with stale
      // metrics here. Surface the live bus load on the legacy belt fields the
      // top-bar indicator reads, plus the current belt damage level.
      this.telemetry.beltUsed = this.telemetry.busThroughputUsed || 0;
      this.telemetry.beltCap = this.getBusThroughputPerSec();
      this.telemetry.beltDamage = this.state.damageLevel || 0;
      this.telemetry.pollutionPerMin = metrics.pollutionPerMin;
      this.telemetry.scrubbedPerMin = metrics.scrubbedPerMin || 0;
      this.telemetry.spm = metrics.spm;
      this.telemetry.researchStalled = metrics.researchStalled;

      // v2 Batch 2: crude-oil overflow watch — flag at >= 95% of the oil
      // storage cap. A warning logs at most once per 60 sim-seconds per
      // false->true transition ('combat' is the established warning type).
      const oilCap = this.getStorageCap('crudeOil');
      const oilOverflow = oilCap > 0 && (this.state.resources.crudeOil || 0) >= oilCap * 0.95;
      const wasOverflow = !!this.telemetry.oilOverflow;
      this.telemetry.oilOverflow = oilOverflow;
      if (oilOverflow && !wasOverflow && !(this._oilOverflowWarnCd > 0)) {
        this.addLog('Crude Oil storage nearly full — refine faster or build Storage Tanks.', 'combat');
        this._oilOverflowWarnCd = 60 * SIM_CONFIG.tps;
      }
      if (this._oilOverflowWarnCd > 0) this._oilOverflowWarnCd -= 1;

      // v2 Batch 4: accumulator energy storage telemetry. energyStoragePct is
      // 0-100 and reports 0 when there is no accumulator capacity at all.
      const accCap = this.getAccumulatorCapacity();
      const storedKJ = Math.max(0, Number(this.state.storedEnergyKJ) || 0);
      this.telemetry.storedEnergyKJ = Math.min(storedKJ, accCap);
      this.telemetry.storedEnergyCapacity = accCap;
      this.telemetry.energyStoragePct = accCap > 0
        ? Math.max(0, Math.min(100, (storedKJ / accCap) * 100))
        : 0;
    }
  }

  return {
    SIM_CONFIG,
    FUEL_KJ,
    ACCUMULATOR_KJ,
    BUS_CHANNELS,
    RESOURCE_DEFS,
    RECIPES,
    POCKET_CRAFT_DEFS,
    MANUAL_ACTION_DEFS,
    BELT_TIERS,
    BUILDING_DEFS,
    TECH_DEFS,
    INFINITE_TECH_DEFS,
    ACHIEVEMENT_DEFS,
    DIFFICULTY_DEFS,
    FactorySimulation
  };
}));

