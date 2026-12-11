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
    maxLogEntries: 45,
    rateWindowBuckets: 18,
    rateBucketTicks: 10,
    exhaustedDrillMult: 0.20,
    busOverflowRatePerSec: 3,
    busLaneSpeedBonus: 0.15,
    busMaxSpeedBonus: 0.60,
    largeQueueCraftThreshold: 25,
    largeQueueSecThreshold: 20,
    lowOreWarnThreshold: 1500,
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

  const RESOURCE_TO_BUS_CHANNEL = {};
  for (const ch of BUS_CHANNELS) {
    for (const r of ch.resources) {
      RESOURCE_TO_BUS_CHANNEL[r] = ch.id;
    }
  }

  const FUEL_KJ = {
    coal: 4000,
    uraniumFuelCell: 4000000
  };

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

    firearmMag:    { name: 'Firearm Mag',      cat: 'mil' },
    piercingMag:   { name: 'Piercing Mag',     cat: 'mil' },

    redScience:    { name: 'Red Science',      cat: 'sci' },
    greenScience:  { name: 'Green Science',    cat: 'sci' },
    blueScience:   { name: 'Blue Science',     cat: 'sci' },
    purpleScience: { name: 'Purple Science',   cat: 'sci' },
    yellowScience: { name: 'Yellow Science',   cat: 'sci' },
    spaceScience:  { name: 'Space Science',    cat: 'sci' }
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

    redScience:    { ticks: 300,  in: { copperPlate: 1, ironGear: 1 },                 out: { redScience: 1 } },
    greenScience:  { ticks: 720,  in: { ironPlate: 3, ironGear: 3, greenCircuit: 2 },  out: { greenScience: 2 } },
    blueScience:   { ticks: 1440, in: { redCircuit: 3, engineUnit: 2, sulfur: 1 },     out: { blueScience: 2 } },
    purpleScience: { ticks: 1260, in: { steelPlate: 15, stoneBrick: 15, redCircuit: 5 }, out: { purpleScience: 3 } },
    yellowScience: { ticks: 1260, in: { blueCircuit: 2, lds: 3, battery: 2 },          out: { yellowScience: 3 } },
    spaceScience:  { ticks: 1800, in: { lds: 50, blueCircuit: 50, sulfur: 50 },        out: { spaceScience: 500 } }
  };

  // Intermediates eligible for automatic handcraft dependency resolution
  const SMART_CRAFTABLE = new Set(['ironGear', 'copperCable', 'pipe', 'greenCircuit']);

  // Recipes the Engineer can craft by hand (used for "Total raw" calculation)
  const HANDCRAFTABLE_RECIPES = new Set([
    'ironGear', 'copperCable', 'pipe', 'greenCircuit',
    'firearmMag', 'piercingMag', 'redScience', 'greenScience'
  ]);

  const POCKET_CRAFT_DEFS = [
    { key: 'ironGear',     label: 'Iron Gear Wheel',          reqFn: (st) => !!st.discovered.ironPlate },
    { key: 'copperCable',  label: 'Copper Cable (x2)',        reqFn: (st) => !!st.discovered.copperPlate },
    { key: 'pipe',         label: 'Iron Pipe',                reqFn: (st) => !!st.discovered.ironPlate },
    { key: 'greenCircuit', label: 'Green Circuit',            reqFn: (st) => !!st.discovered.copperPlate },
    { key: 'firearmMag',   label: 'Firearm Magazine',         reqFn: (st) => !!st.tech.military || (st.buildings.gunTurret || 0) > 0 },
    { key: 'piercingMag',  label: 'Piercing Magazine',        reqFn: (st) => !!st.tech.military2 || !!st.discovered.piercingMag },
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
      tab: 'factory', cat: 'craft',
      desc: 'Automates Green Science Packs (0.5 speed). Draws 75 kW.',
      cost: { ironPlate: 9, ironGear: 5, greenCircuit: 3 },
      reqTech: 'logisticScience',
      role: 'crafter', recipe: 'greenScience', speedMilli: 500, kwDraw: 75, pollutionPerMin: 4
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
      tab: 'factory', cat: 'craft', tier: 2,
      desc: 'Crafts Green Science Packs at 0.75 speed. Draws 150 kW.',
      cost: { steelPlate: 2, ironGear: 5, greenCircuit: 3 },
      reqTechs: ['automation2', 'logisticScience'],
      role: 'crafter', recipe: 'greenScience', speedMilli: 750, kwDraw: 150, pollutionPerMin: 3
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
    radar: {
      name: 'Radar',
      tab: 'logistics',
      desc: 'Scans new map sectors to discover richer ore deposits. Draws 300 kW.',
      cost: { ironPlate: 10, ironGear: 5, greenCircuit: 5 },
      reqTech: 'electronics',
      role: 'radar', kwDraw: 300
    },
    cargoTrain: {
      name: 'Cargo Train',
      tab: 'logistics',
      desc: 'Hauls distant ore patches (+25% ore delivery speed per train).',
      cost: { steelPlate: 20, engineUnit: 10, greenCircuit: 10 },
      reqTech: 'railway',
      role: 'train'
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
      packs: { redScience: 50 }, timeSec: 20, prereqs: []
    },
    military2: {
      name: 'Military 2',
      desc: 'Unlocks Piercing Rounds Magazines (2x Gun Turret damage).',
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
        busChannels,
        busAnyBottleneck: false,
        pollutionPerMin: 0,
        spm: 0,
        researchStalled: false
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
          uraniumOre: 8000
        },
        lowOreWarned: {},
        minReserve: {},
        buildings: {},
        activeBuildings: {},
        hiddenBuildings: {},
        hiddenActions: {},
        crafterProgress: {},
        crafterLoaded: {},
        boilerFuelKJ: 0,
        burnerFuelKJ: 0,
        reactorFuelKJ: 0,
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
        damaged: false,
        logs: [
          { text: 'Escape pod crashed on Nauvis. Salvage nearby iron outcrops to begin.', type: 'info' }
        ],
        lastSaveTime: Date.now()
      };
    }

    importState(parsed) {
      const base = this.getInitialState();
      this.state = {
        ...base,
        ...parsed,
        resources: { ...base.resources, ...(parsed.resources || {}) },
        discovered: { ...base.discovered, ...(parsed.discovered || {}) },
        patches: { ...base.patches, ...(parsed.patches || {}) },
        lowOreWarned: { ...base.lowOreWarned, ...(parsed.lowOreWarned || {}) },
        minReserve: { ...(parsed.minReserve || {}) },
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
        researchQueue: Array.isArray(parsed.researchQueue) ? [...parsed.researchQueue] : [],
        handcraftQueue: Array.isArray(parsed.handcraftQueue) ? [...parsed.handcraftQueue] : [],
        logs: Array.isArray(parsed.logs) && parsed.logs.length > 0 ? [...parsed.logs] : base.logs
      };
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
            const miningProdMult = 1 + 0.10 * (this.state.infiniteTech.miningProd || 0);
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
      if (resKey === 'crudeOil') {
        return SIM_CONFIG.crudeOilBaseCap + chests * 2000 + warehouses * 10000;
      }
      const cat = def ? def.cat : 'inter';
      const base = SIM_CONFIG.baseStorageCap[cat] || 1000;
      return base + chests * 1000 + warehouses * 5000;
    }

    isStorageFull(resKey) {
      return (this.state.resources[resKey] || 0) >= this.getStorageCap(resKey) - 1e-6;
    }

    addResource(resKey, amt, allowOverCap = false) {
      if (amt <= 0) return;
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
      const st = this.state;
      for (const [k, v] of Object.entries(costObj)) {
        const resMin = st.minReserve[k] || 0;
        if ((st.resources[k] || 0) < v + resMin) return false;
      }
      return true;
    }

    spendCost(costObj, mult = 1) {
      for (const [k, v] of Object.entries(costObj)) {
        this.state.resources[k] = Math.max(0, (this.state.resources[k] || 0) - v * mult);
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

    getBuildingRates(bKey) {
      const def = BUILDING_DEFS[bKey];
      if (!def) return null;
      const st = this.state;
      const active = this.getActiveBuildingCount(bKey);
      const miningProdMult = 1 + 0.10 * (st.infiniteTech.miningProd || 0);
      const trainMult = 1 + 0.25 * this.getActiveBuildingCount('cargoTrain');

      if (def.role === 'drill' || def.role === 'edrill') {
        const depleted = (st.patches[def.ore] || 0) <= 0;
        const patchMult = depleted ? SIM_CONFIG.exhaustedDrillMult : 1;
        const perSec = def.ratePerSec * trainMult * miningProdMult * patchMult;
        const inputs = def.fuelKW ? [{ key: 'coal', perSec: def.fuelKW / FUEL_KJ.coal }] : [];
        return {
          active,
          cycleSec: null,
          outputs: [{ key: def.ore, perSec }],
          inputs
        };
      }

      if (def.role === 'oil') {
        return {
          active,
          cycleSec: null,
          outputs: [{ key: 'crudeOil', perSec: def.ratePerSec * miningProdMult }],
          inputs: []
        };
      }

      if (def.role === 'smelter' || def.role === 'crafter') {
        const rec = RECIPES[def.recipe];
        const effSpeed = (def.speedMilli / 1000) * this.getCrafterSpeedMult(def);
        const cycleSec = rec.ticks / (SIM_CONFIG.tps * effSpeed);
        const outputs = Object.entries(rec.out).map(([key, qty]) => ({ key, perSec: qty / cycleSec }));
        const inputs = Object.entries(rec.in).map(([key, qty]) => ({ key, perSec: qty / cycleSec }));
        if (def.fuelKW) {
          inputs.push({ key: 'coal', perSec: def.fuelKW / FUEL_KJ.coal });
        }
        return { active, cycleSec, outputs, inputs };
      }

      if (def.role === 'power' || def.role === 'nuclear') {
        const fuelKey = def.role === 'nuclear' ? 'uraniumFuelCell' : 'coal';
        return {
          active,
          cycleSec: null,
          outputs: [],
          inputs: [{ key: fuelKey, perSec: def.kwOut / FUEL_KJ[fuelKey] }],
          kwOut: def.kwOut
        };
      }

      if (def.role === 'storage') {
        return { active, cycleSec: null, outputs: [], inputs: [], capBonus: def.capBonus };
      }

      return { active, cycleSec: null, outputs: [], inputs: [] };
    }

    getBuildingStatus(bKey, def) {
      const st = this.state;
      const owned = st.buildings[bKey] || 0;
      if (owned <= 0) return null;

      const active = this.getActiveBuildingCount(bKey);
      if (active === 0) return { text: 'off', tone: 'muted' };

      const tel = this.telemetry;
      if ((def.role === 'drill' || def.role === 'edrill') && this.isStorageFull(def.ore)) {
        return { text: 'full', tone: 'muted' };
      }
      if (def.role === 'oil' && this.isStorageFull('crudeOil')) {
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
      if (def.kwDraw && tel.powerSat < 0.99) {
        return { text: 'low pwr', tone: 'red' };
      }
      if (def.role === 'lab' && st.activeResearch && tel.researchStalled) {
        return { text: 'no pack', tone: 'amber' };
      }
      if (def.role === 'smelter' || def.role === 'crafter') {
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
      return {
        totalMachines,
        hasPower: (st.buildings.steamPowerUnit || 0) > 0 || (st.buildings.solarPanel || 0) > 0 || (st.buildings.nuclearReactor || 0) > 0 || this.telemetry.kwDemand > 0,
        showHandcraftTab: !!st.discovered.ironPlate,
        showScienceTab: (st.buildings.lab || 0) > 0 || Object.keys(st.tech).length > 0,
        showLogisticsTab: totalMachines >= 3 || !!st.tech.logistics,
        showDefenseTab: !!st.tech.military || (st.buildings.gunTurret || 0) > 0 || st.evolution >= 0.015,
        showPatches: totalMachines > 0 || st.sectorRadius > 0,
        showBus: false,
        showSpm: (st.buildings.lab || 0) > 0,
        showControls: !!st.discovered.ironPlate,
        showQtyBar: totalMachines >= 2,
        showInfiniteTech: !!st.tech.chemicalScience,
        showRockets: (st.buildings.rocketSilo || 0) > 0 || (st.rocketsLaunched || 0) > 0
      };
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
      const val = Math.max(0, Math.floor(Number(amount) || 0));
      if (val <= 0) {
        delete this.state.minReserve[resKey];
      } else {
        this.state.minReserve[resKey] = val;
      }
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
      }
    }

    addBusLane() {
      const st = this.state;
      const lanes = st.busLanes || 1;
      const cost = { ironPlate: 20 * lanes, ironGear: 15 * lanes };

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

    upgradeBeltTier() {
      const st = this.state;
      const next = BELT_TIERS[st.beltTier + 1];
      if (!next) return false;
      if (next.reqTech && !st.tech[next.reqTech]) return false;
      if (!this.canAfford(next.cost, 1)) return false;

      this.spendCost(next.cost, 1);
      st.beltTier += 1;
      this.addLog(`Upgraded all Main Bus lanes to ${next.name} (${next.throughput}/s per lane)!`, 'good');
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
      if (!INFINITE_TECH_DEFS[iKey]) return false;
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
      if (!this.state.damaged) return false;
      if ((this.state.resources.ironPlate || 0) < SIM_CONFIG.repairCostIron) return false;

      this.state.resources.ironPlate -= SIM_CONFIG.repairCostIron;
      this.state.damaged = false;
      this.addLog('Damaged belts and inserters repaired.', 'good');
      return true;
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
      const damageMult = st.damaged ? 0.75 : 1.0;

      this._advanceRateBucket();
      this._stepHandcraft();
      const power = this._stepPowerAndFuel(damageMult);
      const beltStats = this._stepProduction(power.powerSat, power.burnerSat, damageMult);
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
        beltUsed: beltStats.beltItemsUsedThisTick * SIM_CONFIG.tps,
        beltCap: beltStats.beltCapPerSec * damageMult,
        busChannels: beltStats.busChannels,
        busAnyBottleneck: beltStats.busAnyBottleneck,
        pollutionPerMin: power.totalPollutionPerMin,
        spm: research.spm,
        researchStalled: research.stalled
      });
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
          const { bKey, mult } = head.buildAfter;
          const prev = st.buildings[bKey] || 0;
          const prevActive = this.getActiveBuildingCount(bKey);
          st.buildings[bKey] = prev + mult;
          st.activeBuildings[bKey] = prevActive + mult;
          this._logBuildingMilestone(bKey, prev);
        }
        st.handcraftQueue.shift();
        st.handcraftProgress = 0;
        return;
      }

      if (!head.recipe) return;

      const rec = RECIPES[head.recipe];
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

    _stepPowerAndFuel(damageMult = 1) {
      const st = this.state;
      const tps = SIM_CONFIG.tps;

      let kwProduced = 0;
      let kwDemand = 0;
      let burnerFuelNeededKJ = 0;
      let totalPollutionPerMin = 0;

      for (const [bKey, def] of Object.entries(BUILDING_DEFS)) {
        const count = this.getActiveBuildingCount(bKey);
        if (count <= 0) continue;
        if (def.role === 'solar') kwProduced += count * def.kwOut;
        if (def.kwDraw) kwDemand += count * def.kwDraw;
        if (def.fuelKW) burnerFuelNeededKJ += count * (def.fuelKW / tps);
        if (def.pollutionPerMin) totalPollutionPerMin += count * def.pollutionPerMin * damageMult;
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

      const boilerCount = this.getActiveBuildingCount('steamPowerUnit');
      const remainingElectricDemandKW = Math.max(0, kwDemand - kwProduced);
      const maxSteamKW = boilerCount * (BUILDING_DEFS.steamPowerUnit.kwOut || 1800);
      const targetSteamKW = Math.min(maxSteamKW, remainingElectricDemandKW);
      const boilerFuelNeededKJ = targetSteamKW / tps;

      if (boilerFuelNeededKJ > 0) {
        const res = this._consumeFuelBuffer('boilerFuelKJ', boilerFuelNeededKJ, 'coal');
        coalBurnedKJ += res.burnedKJ;
        kwProduced += targetSteamKW * res.sat;
        if (res.burnedKJ > 0) {
          this._recordFlow('cons', 'coal', 'Steam Boilers', res.burnedKJ / FUEL_KJ.coal);
        }
      }

      const powerSat = kwDemand > 0 ? Math.min(1, kwProduced / kwDemand) : 1;
      const hasBurners = burnerFuelNeededKJ > 0;
      return { kwProduced, kwDemand, powerSat, burnerSat, hasBurners, coalBurnedKJ, totalPollutionPerMin };
    }

    _stepProduction(powerSat, burnerSat, damageMult) {
      const st = this.state;
      const tps = SIM_CONFIG.tps;
      const miningProdMult = 1 + 0.10 * (st.infiniteTech.miningProd || 0);
      const trainMult = 1 + 0.25 * this.getActiveBuildingCount('cargoTrain');

      for (const [bKey, def] of Object.entries(BUILDING_DEFS)) {
        const count = this.getActiveBuildingCount(bKey);
        if (count <= 0) continue;

        if (def.role === 'drill' || def.role === 'edrill') {
          if (this.isStorageFull(def.ore)) continue;
          const sat = def.role === 'drill' ? burnerSat : powerSat;
          const availPatch = st.patches[def.ore] || 0;
          const baseExtract = count * (def.ratePerSec / tps) * sat * trainMult;
          let extracted = 0;
          if (availPatch > 0) {
            extracted = Math.min(availPatch, baseExtract);
            st.patches[def.ore] -= extracted;
            if (availPatch - extracted <= 0) {
              // Add residual trickle for any remaining capacity on the exact tick a patch empties
              const remFrac = 1 - extracted / Math.max(1e-9, baseExtract);
              extracted += baseExtract * remFrac * SIM_CONFIG.exhaustedDrillMult;
            }
            if (st.patches[def.ore] < SIM_CONFIG.lowOreWarnThreshold && !st.lowOreWarned[def.ore]) {
              st.lowOreWarned[def.ore] = true;
              this.addLog(
                `Low ore reserve: ${RESOURCE_DEFS[def.ore].name} (< ${SIM_CONFIG.lowOreWarnThreshold} left). Use Radars to scan new deposits (drills drop to 20% at 0).`,
                'combat'
              );
            }
          } else {
            extracted = baseExtract * SIM_CONFIG.exhaustedDrillMult;
          }
          const yielded = extracted * miningProdMult;
          if (yielded > 0) {
            this.addResource(def.ore, yielded);
            this._recordFlow('prod', def.ore, def.name, yielded);
          }
        } else if (def.role === 'oil') {
          if (this.isStorageFull('crudeOil')) continue;
          const yielded = count * (def.ratePerSec / tps) * powerSat * miningProdMult;
          this.addResource('crudeOil', yielded);
          this._recordFlow('prod', 'crudeOil', def.name, yielded);
        } else if (def.role === 'smelter' || def.role === 'crafter') {
          const rec = RECIPES[def.recipe];
          const sat = def.role === 'smelter' ? burnerSat : powerSat;
          const bDamageMult = (def.recipe === 'firearmMag' || def.recipe === 'piercingMag') ? 1 : damageMult;
          const speedMult = this.getCrafterSpeedMult(def);

          const effectiveSpeed = Math.round(def.speedMilli * count * sat * bDamageMult * speedMult);
          if (effectiveSpeed <= 0) continue;

          const allOutputsFull = Object.keys(rec.out).every(k => this.isStorageFull(k));
          if (!st.crafterLoaded[bKey]) {
            if (allOutputsFull) continue;
            if (!this.canAffordProduction(rec.in)) continue;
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
              this.addResource(outK, outV);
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
              const outNowFull = Object.keys(rec.out).every(k => this.isStorageFull(k));
              if (!outNowFull && this.canAffordProduction(rec.in)) {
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
              this._recordFlow('prod', outK, def.name, outV * actualCycles);
            }
          }
        }
      }

      return {
        beltItemsUsedThisTick: 0,
        beltCapPerSec: 0,
        busChannels: this.telemetry.busChannels,
        busAnyBottleneck: false
      };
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
        const ores = st.tech.nuclearPower
          ? ['ironOre', 'copperOre', 'coal', 'stone', 'uraniumOre']
          : ['ironOre', 'copperOre', 'coal', 'stone'];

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
      const labSpeedMult = 1 + 0.20 * (st.infiniteTech.labSpeed || 0);
      const isInf = st.activeResearch.startsWith('inf:');
      let reqPacks = {};
      let timeSec = 30;
      let techTitle = '';

      if (isInf) {
        const iKey = st.activeResearch.slice(4);
        const iDef = INFINITE_TECH_DEFS[iKey];
        const lvl = st.infiniteTech[iKey] || 0;
        const cost = this.getInfiniteTechCost(iKey, lvl);
        for (const p of iDef.packs) reqPacks[p] = cost;
        timeSec = 30 + lvl * 5;
        techTitle = `${iDef.name} ${lvl + 1}`;
      } else {
        const tDef = TECH_DEFS[st.activeResearch];
        reqPacks = tDef.packs;
        timeSec = tDef.timeSec;
        techTitle = tDef.name;
      }

      const remainingSec = Math.max(0, timeSec - st.researchProgressSec);
      const dtWork = Math.min(remainingSec, dt * labCount * powerSat * labSpeedMult * damageMult);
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
        }
        this.addLog(`Research complete: ${techTitle}.`, 'tech');
        st.activeResearch = st.researchQueue.shift() || null;
        st.researchProgressSec = st.activeResearch ? (st.techProgress[st.activeResearch] || 0) : 0;
      }

      return { spm: tickPacks * tps * 60, stalled: false };
    }

    _stepBiters(totalPollutionPerMin, powerSat, dt) {
      const st = this.state;
      const prevEvo = st.evolution;
      const pollutionThisTick = (totalPollutionPerMin / 60) * dt;
      if (pollutionThisTick > 0 || st.evoH > 0) {
        st.evoH += 0.000002 * dt + 0.0000005 * pollutionThisTick;
        st.evolution = 1 - Math.exp(-st.evoH);
      }

      if (prevEvo < 0.015 && st.evolution >= 0.015) {
        this.addLog('Pollution is drawing nearby Biters. Research Military and build Gun Turrets in Defense.', 'combat');
      }

      if (st.evolution >= 0.025 && pollutionThisTick > 0) {
        st.waveProgress += pollutionThisTick * (0.09 + st.evolution * 0.45);
        if (st.waveProgress >= 100) {
          st.waveProgress = 0;
          const waveStrength = 10 + Math.pow(st.evolution * 100, 1.35);
          const physMult = 1 + 0.15 * (st.infiniteTech.physDamage || 0);
          const turrets = this.getActiveBuildingCount('gunTurret');
          const lasers = this.getActiveBuildingCount('laserTurret');

          let shotBudget = turrets * 5;
          let piercingUsed = 0;
          let firearmUsed = 0;
          let defensePower = lasers * 45 * powerSat;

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
            if (piercingUsed > 0) parts.push(`${piercingUsed} piercing`);
            if (firearmUsed > 0) parts.push(`${firearmUsed} firearm`);
            const ammoText = parts.length > 0 ? ` (${parts.join(', ')} mags expended)` : ' (laser perimeter)';
            this.addLog(`Biter attack repelled${ammoText}.`, 'info');
          } else {
            if (!st.damaged) {
              st.damaged = true;
              this.addLog('Biters breached perimeter! Belts damaged (-25% speed until repaired).', 'combat');
            }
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
      this.telemetry.beltUsed = metrics.beltUsed;
      this.telemetry.beltCap = metrics.beltCap;
      this.telemetry.busChannels = metrics.busChannels;
      this.telemetry.busAnyBottleneck = metrics.busAnyBottleneck;
      this.telemetry.pollutionPerMin = metrics.pollutionPerMin;
      this.telemetry.spm = metrics.spm;
      this.telemetry.researchStalled = metrics.researchStalled;
    }
  }

  return {
    SIM_CONFIG,
    FUEL_KJ,
    BUS_CHANNELS,
    RESOURCE_DEFS,
    RECIPES,
    POCKET_CRAFT_DEFS,
    MANUAL_ACTION_DEFS,
    BELT_TIERS,
    BUILDING_DEFS,
    TECH_DEFS,
    INFINITE_TECH_DEFS,
    FactorySimulation
  };
}));
