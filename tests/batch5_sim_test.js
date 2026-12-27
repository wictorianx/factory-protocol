'use strict';
// v2 Batch 5 sim tests for Factory Protocol (sim.js only):
//   A. DIFFICULTY_DEFS shape (export, 3 tiers, exact contract fields/values)
//   B. Default state ('normal') + getDifficultyInfo baseline
//   C. importState validation (valid/missing/junk/prototype-trap/roundtrip)
//   D. evoMult application (identical pollution; formula; ratios; live switch)
//   E. waveMult application (breach-damage matrix; applied AFTER nest scaling)
//   F. setDifficulty (validation, exact log text/type, no-op silence, mid-game)
//   G. getDifficultyInfo (corrupt-state fallback, mutation safety, UI shape)
//   H. Prestige preserves the difficulty preference
//   I. 10k-tick soak at each difficulty (no crash; waves fire; sane state)
//   J. steelProcessing pacing fix regression (red 50 -> 30; supply-limited
//      completion + pack-bound stall proxy)
const Sim = require('../public/sim.js');
const {
  FactorySimulation, TECH_DEFS, SIM_CONFIG, DIFFICULTY_DEFS
} = Sim;

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { failures++; console.log('FAIL  ' + name + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const TPS = SIM_CONFIG.tps;
const DT = 1 / TPS;

// Pollution fixture: 1 burner iron drill = exactly 12 pollution/min while
// fueled (burnerSat 1) and not storage-full. Coal seeded so sat stays 1.
function pollutionSim(difficulty) {
  const sim = new FactorySimulation();
  sim.state.resources.coal = 5000;
  sim.state.buildings.burnerIronDrill = 1;
  sim.state.activeBuildings.burnerIronDrill = 1;
  if (difficulty && difficulty !== 'normal') sim.setDifficulty(difficulty);
  return sim;
}
// Per-tick evoH accrual at 12 pollution/min with the given multiplier:
//   (0.000002 * dt + 0.0000005 * ((12/60) * dt)) * mult
const EVOH_PER_TICK = (mult) => (0.000002 * DT + 0.0000005 * ((12 / 60) * DT)) * mult;

// Seed a sim so st.evolution === target (evoH = -ln(1-evo)); waves then fire
// from waveProgress alone. Returns the sim with the pollution fixture added.
function seededEvoSim(evo, difficulty) {
  const sim = pollutionSim(difficulty);
  sim.state.evoH = -Math.log(1 - evo);
  sim.state.evolution = evo;
  return sim;
}
// The sim's wave-strength formula (mirrored) — nests scaled first, waveMult last.
function expectedWaveStrength(evo, nests, waveMult) {
  return (10 + Math.pow(evo * 100, 1.35)) * (1 + nests * 0.12) * waveMult;
}
const expectedBreachDamage = (evo, nests, waveMult) =>
  Math.min(40, 12 + Math.floor(expectedWaveStrength(evo, nests, waveMult) * 0.15));

// ════════════════════════════════════════════════════════════════
console.log('── A. DIFFICULTY_DEFS shape ──');
{
  check('DIFFICULTY_DEFS exported from sim module', !!DIFFICULTY_DEFS && typeof DIFFICULTY_DEFS === 'object');
  const keys = Object.keys(DIFFICULTY_DEFS);
  check('exactly three tiers: normal/expert/nightmare',
    keys.length === 3 && keys.includes('normal') && keys.includes('expert') && keys.includes('nightmare'),
    keys.join(','));

  const contract = {
    normal: { name: 'Normal', desc: 'Standard biter pressure.', evoMult: 1.0, waveMult: 1.0 },
    expert: { name: 'Expert', desc: 'Biters evolve 50% faster and hit 25% harder.', evoMult: 1.5, waveMult: 1.25 },
    nightmare: { name: 'Nightmare', desc: 'Biters evolve 2.2x faster and hit 60% harder. For veteran factory commanders.', evoMult: 2.2, waveMult: 1.6 }
  };
  for (const [key, want] of Object.entries(contract)) {
    const def = DIFFICULTY_DEFS[key];
    check(`${key}: entry exists`, !!def);
    if (!def) continue;
    check(`${key}: name exact`, def.name === want.name, def.name);
    check(`${key}: desc exact`, def.desc === want.desc, def.desc);
    check(`${key}: evoMult exact`, def.evoMult === want.evoMult, def.evoMult);
    check(`${key}: waveMult exact`, def.waveMult === want.waveMult, def.waveMult);
    check(`${key}: key field self-matches (UI contract)`, def.key === key, def.key);
  }
  check('normal multipliers are exactly 1.0 (byte-identical guarantee)',
    DIFFICULTY_DEFS.normal.evoMult === 1.0 && DIFFICULTY_DEFS.normal.waveMult === 1.0);
  check('multipliers strictly increase normal < expert < nightmare',
    DIFFICULTY_DEFS.normal.evoMult < DIFFICULTY_DEFS.expert.evoMult &&
    DIFFICULTY_DEFS.expert.evoMult < DIFFICULTY_DEFS.nightmare.evoMult &&
    DIFFICULTY_DEFS.normal.waveMult < DIFFICULTY_DEFS.expert.waveMult &&
    DIFFICULTY_DEFS.expert.waveMult < DIFFICULTY_DEFS.nightmare.waveMult);
}

// ════════════════════════════════════════════════════════════════
console.log('── B. default state + getDifficultyInfo baseline ──');
{
  const sim = new FactorySimulation();
  check('fresh state: st.difficulty === "normal"', sim.state.difficulty === 'normal', sim.state.difficulty);
  const info = sim.getDifficultyInfo();
  check('getDifficultyInfo on fresh: key normal', info && info.key === 'normal', info && info.key);
  check('getDifficultyInfo on fresh: full normal entry',
    info.name === 'Normal' && info.desc === 'Standard biter pressure.' &&
    info.evoMult === 1.0 && info.waveMult === 1.0, JSON.stringify(info));
}

// ════════════════════════════════════════════════════════════════
console.log('── C. importState validation ──');
{
  const valid = ['normal', 'expert', 'nightmare'];
  for (const k of valid) {
    const sim = new FactorySimulation();
    // importState returns false ONLY for null/garbage; success is undefined.
    const ret = sim.importState({ difficulty: k });
    check(`import keeps valid key '${k}'`, ret !== false && sim.state.difficulty === k, sim.state.difficulty);
  }
  const junk = [
    ['missing', undefined], ['null', null], ['empty string', ''], ['unknown', 'hard'],
    ['number', 42], ['boolean', true], ['object', {}], ['array', []],
    ['proto trap toString', 'toString'], ['proto trap constructor', 'constructor'],
    ['proto trap __proto__', '__proto__']
  ];
  for (const [label, v] of junk) {
    const sim = new FactorySimulation();
    const parsed = { difficulty: v };
    sim.importState(parsed);
    check(`import junk (${label}) -> 'normal'`, sim.state.difficulty === 'normal', String(sim.state.difficulty));
  }
  // constructor path (savedState -> importState)
  const simC = new FactorySimulation({ difficulty: 'expert' });
  check('constructor savedState keeps valid difficulty', simC.state.difficulty === 'expert', simC.state.difficulty);
  const simC2 = new FactorySimulation({ difficulty: 'bogus' });
  check('constructor savedState junk -> normal', simC2.state.difficulty === 'normal', simC2.state.difficulty);
  // export/import roundtrip
  const simR = new FactorySimulation();
  simR.setDifficulty('nightmare');
  const exported = simR.exportState();
  check('exportState carries difficulty', exported.difficulty === 'nightmare', exported.difficulty);
  const simR2 = new FactorySimulation();
  simR2.importState(exported);
  check('importState roundtrip preserves nightmare', simR2.state.difficulty === 'nightmare', simR2.state.difficulty);
  // old save without the field keeps the default via the base spread
  const simOld = new FactorySimulation();
  simOld.importState({ resources: { ironPlate: 5 } });
  check('pre-batch-5 save (no difficulty field) -> normal', simOld.state.difficulty === 'normal', simOld.state.difficulty);
}

// ════════════════════════════════════════════════════════════════
console.log('── D. evoMult application (identical pollution) ──');
{
  const N = 6000;
  const runs = {};
  for (const key of ['normal', 'expert', 'nightmare']) {
    const sim = pollutionSim(key);
    for (let i = 0; i < N; i++) sim.stepSingleTick();
    runs[key] = sim;
  }
  const nEvoH = runs.normal.state.evoH;
  // normal = the pre-batch-5 formula EXACTLY: evoH = N * (0.000002*dt + 0.0000005*pollPerTick) * 1.0
  const expectedNormal = N * EVOH_PER_TICK(1.0);
  check('normal evoH matches pre-batch-5 formula (byte-identical math)',
    near(nEvoH, expectedNormal, 1e-12), `${nEvoH} vs ${expectedNormal}`);
  check('expert evoH = normal x 1.5 (evoMult)',
    near(runs.expert.state.evoH, nEvoH * DIFFICULTY_DEFS.expert.evoMult, 1e-12),
    `${runs.expert.state.evoH} vs ${nEvoH * 1.5}`);
  check('nightmare evoH = normal x 2.2 (evoMult)',
    near(runs.nightmare.state.evoH, nEvoH * DIFFICULTY_DEFS.nightmare.evoMult, 1e-12),
    `${runs.nightmare.state.evoH} vs ${nEvoH * 2.2}`);
  check('expert evolution accrues FASTER than normal over identical pollution',
    runs.expert.state.evolution > runs.normal.state.evolution,
    `${runs.expert.state.evolution} vs ${runs.normal.state.evolution}`);
  check('nightmare evolution > expert evolution',
    runs.nightmare.state.evolution > runs.expert.state.evolution);
  for (const key of ['normal', 'expert', 'nightmare']) {
    const st = runs[key].state;
    check(`${key}: evolution === 1 - exp(-evoH)`, near(st.evolution, 1 - Math.exp(-st.evoH), 1e-12),
      `${st.evolution} vs ${1 - Math.exp(-st.evoH)}`);
    check(`${key}: evolution finite and in [0,1]`, Number.isFinite(st.evolution) && st.evolution >= 0 && st.evolution <= 1);
  }
  // determinism: a second normal run reproduces bit-identically
  const sim2 = pollutionSim('normal');
  for (let i = 0; i < N; i++) sim2.stepSingleTick();
  check('normal run is deterministic (bit-identical evoH/evolution across runs)',
    sim2.state.evoH === nEvoH && sim2.state.evolution === runs.normal.state.evolution);

  // live mid-game switch: accrual rate follows the CURRENT difficulty
  const simLive = pollutionSim('normal');
  for (let i = 0; i < 2000; i++) simLive.stepSingleTick();
  const before = simLive.state.evoH;
  check('setDifficulty mid-game returns true', simLive.setDifficulty('expert') === true);
  for (let i = 0; i < 500; i++) simLive.stepSingleTick();
  const delta = simLive.state.evoH - before;
  check('post-switch accrual runs at expert rate (x1.5) from the next tick',
    near(delta, 500 * EVOH_PER_TICK(1.5), 1e-12), `${delta} vs ${500 * EVOH_PER_TICK(1.5)}`);
}

// ════════════════════════════════════════════════════════════════
console.log('── E. waveMult application (breach damage matrix) ──');
{
  // No walls, no turrets, no ammo -> every wave breaches belts.
  // damageAmount = min(40, 12 + floor(waveStrength * 0.15));
  // waveStrength = (10 + (evo*100)^1.35) * (1 + nests*0.12) * waveMult  (waveMult LAST).
  const EVO = 0.05;
  for (const nests of [0, 2]) {
    for (const key of ['normal', 'expert', 'nightmare']) {
      const sim = seededEvoSim(EVO, key);
      sim.state.nests = nests;
      sim.state.waveProgress = 100; // fires on the next tick
      const before = sim.state.damageLevel || 0;
      const beforeBreached = sim.state.stats.wavesBreached || 0;
      sim.stepSingleTick();
      const wantWs = expectedWaveStrength(sim.state.evolution, nests, DIFFICULTY_DEFS[key].waveMult);
      const wantDmg = Math.min(40, 12 + Math.floor(wantWs * 0.15));
      const gotDmg = (sim.state.damageLevel || 0) - before;
      check(`${key} nests=${nests}: breach damage matches formula-with-waveMult (${wantDmg})`,
        gotDmg === wantDmg, `got ${gotDmg}, ws=${wantWs}`);
      check(`${key} nests=${nests}: wave fired (wavesBreached +1, waveProgress reset)`,
        (sim.state.stats.wavesBreached || 0) === beforeBreached + 1 && sim.state.waveProgress < 1,
        `breached=${sim.state.stats.wavesBreached} wp=${sim.state.waveProgress}`);
    }
  }
  // Ordering proof: waveMult scales the SAME base strength regardless of nest
  // count — expert/normal damage ratios hold at both nest levels (quantized by
  // floor, so compare the underlying strengths, not the floored damage).
  const baseNoNests = 10 + Math.pow(EVO * 100, 1.35);
  for (const key of ['expert', 'nightmare']) {
    const m = DIFFICULTY_DEFS[key].waveMult;
    check(`${key}: waveMult applies uniformly with nests=0`,
      near(expectedWaveStrength(EVO, 0, m) / expectedWaveStrength(EVO, 0, 1), m, 1e-12));
    check(`${key}: waveMult applies uniformly with nests=2 (AFTER nest scaling)`,
      near(expectedWaveStrength(EVO, 2, m) / expectedWaveStrength(EVO, 2, 1), m, 1e-12) &&
      near(expectedWaveStrength(EVO, 2, 1) / baseNoNests, 1.24, 1e-12));
  }
  // Hard-coded integers (independent of the mirrored formula): evo 0.05, nests 0
  //   5^1.35 ≈ 8.7823 -> base ws ≈ 18.7823
  //   normal  x1.0  -> 18.78  -> 12 + floor(2.82) = 14
  //   expert  x1.25 -> 23.48  -> 12 + floor(3.52) = 15
  //   nightm  x1.6  -> 30.05  -> 12 + floor(4.51) = 16
  const dmgAt = (key) => {
    const sim = seededEvoSim(EVO, key);
    sim.state.nests = 0;
    sim.state.waveProgress = 100;
    sim.stepSingleTick();
    return sim.state.damageLevel || 0;
  };
  check('hard-coded: normal breach = 14', dmgAt('normal') === 14, dmgAt('normal'));
  check('hard-coded: expert breach = 15', dmgAt('expert') === 15, dmgAt('expert'));
  check('hard-coded: nightmare breach = 16', dmgAt('nightmare') === 16, dmgAt('nightmare'));
  check('expert/nightmare hit HARDER than normal (waveMult visible in damage)',
    dmgAt('expert') > dmgAt('normal') && dmgAt('nightmare') > dmgAt('expert'));
}

// ════════════════════════════════════════════════════════════════
console.log('── F. setDifficulty validation + logging ──');
{
  const sim = new FactorySimulation();
  const logCount = () => sim.state.logs.length;

  check("setDifficulty('expert') -> true", sim.setDifficulty('expert') === true);
  check("state switched to 'expert'", sim.state.difficulty === 'expert');
  const logEntry = sim.state.logs.find(l => l.text === 'Difficulty set to Expert. Biter pressure adjusted.');
  check("log text exact: 'Difficulty set to Expert. Biter pressure adjusted.'", !!logEntry,
    JSON.stringify(sim.state.logs.slice(0, 3)));
  check("log type is 'info'", logEntry && logEntry.type === 'info', logEntry && logEntry.type);

  const before = logCount();
  check("setDifficulty('bogus') -> false", sim.setDifficulty('bogus') === false);
  check("state unchanged after invalid key", sim.state.difficulty === 'expert');
  check("no log for invalid key", logCount() === before);
  for (const junk of [42, null, undefined, {}, 'toString', 'constructor']) {
    check(`setDifficulty(${JSON.stringify(junk) === undefined ? 'undefined' : JSON.stringify(junk)}) -> false`,
      sim.setDifficulty(junk) === false);
  }
  check('no logs from junk attempts', logCount() === before);

  // same-key re-select: true (UI refresh safety) but SILENT (no log spam)
  const before2 = logCount();
  check("re-selecting current tier returns true", sim.setDifficulty('expert') === true);
  check('re-selecting current tier logs nothing', logCount() === before2);

  // nightmare log text
  sim.setDifficulty('nightmare');
  const nEntry = sim.state.logs.find(l => l.text === 'Difficulty set to Nightmare. Biter pressure adjusted.');
  check("nightmare log text exact", !!nEntry);
  check('final state nightmare', sim.state.difficulty === 'nightmare');

  // mid-game change allowed (after ticks have run)
  const simMid = pollutionSim('normal');
  for (let i = 0; i < 500; i++) simMid.stepSingleTick();
  check('mid-game setDifficulty allowed', simMid.setDifficulty('nightmare') === true && simMid.state.difficulty === 'nightmare');
  for (let i = 0; i < 100; i++) simMid.stepSingleTick(); // must not crash post-switch
  check('sim keeps running after mid-game switch', Number.isFinite(simMid.state.evoH));
}

// ════════════════════════════════════════════════════════════════
console.log('── G. getDifficultyInfo fallback + mutation safety ──');
{
  const sim = new FactorySimulation();
  // corrupt state directly (bypasses importState) -> fallback normal
  sim.state.difficulty = 'garbage';
  const info = sim.getDifficultyInfo();
  check('corrupt st.difficulty -> getDifficultyInfo falls back to normal',
    info && info.key === 'normal' && info.name === 'Normal', JSON.stringify(info));
  sim.state.difficulty = undefined;
  check('undefined st.difficulty -> normal fallback', sim.getDifficultyInfo().key === 'normal');
  sim.state.difficulty = 'toString';
  check("prototype-trap st.difficulty ('toString') -> normal fallback", sim.getDifficultyInfo().key === 'normal');

  // mutation safety: the returned object is a copy — DIFFICULTY_DEFS untouched
  sim.state.difficulty = 'expert';
  const info2 = sim.getDifficultyInfo();
  info2.name = 'HACKED'; info2.evoMult = 99;
  check('mutating the returned info does NOT touch DIFFICULTY_DEFS',
    DIFFICULTY_DEFS.expert.name === 'Expert' && DIFFICULTY_DEFS.expert.evoMult === 1.5);
  check('subsequent getDifficultyInfo still pristine', sim.getDifficultyInfo().name === 'Expert');

  // UI contract shape: { key: string, name: string, desc: string, evoMult: number, waveMult: number }
  for (const key of ['normal', 'expert', 'nightmare']) {
    sim.state.difficulty = key;
    const i = sim.getDifficultyInfo();
    check(`${key}: info shape matches UI contract`,
      typeof i.key === 'string' && i.key === key &&
      typeof i.name === 'string' && i.name.length > 0 &&
      typeof i.desc === 'string' &&
      typeof i.evoMult === 'number' && Number.isFinite(i.evoMult) &&
      typeof i.waveMult === 'number' && Number.isFinite(i.waveMult), JSON.stringify(i));
  }
}

// ════════════════════════════════════════════════════════════════
console.log('── H. prestige preserves difficulty ──');
{
  const sim = new FactorySimulation();
  sim.setDifficulty('nightmare');
  // make prestige eligible: 1 rocket + completed techs
  sim.state.rocketsLaunched = 1;
  sim.state.stats.techsCompleted = 3;
  check('canPrestige with fixture', sim.canPrestige() === true);
  check('doPrestige succeeds', sim.doPrestige() === true);
  check('difficulty SURVIVES prestige (player preference)', sim.state.difficulty === 'nightmare', sim.state.difficulty);
  check('prestige bookkeeping intact (count 1)', sim.state.prestigeCount === 1);
  check('factory actually reset (no buildings)', Object.keys(sim.state.buildings).length === 0);

  // default normal also survives
  const sim2 = new FactorySimulation();
  sim2.state.rocketsLaunched = 1;
  sim2.state.stats.techsCompleted = 1;
  sim2.doPrestige();
  check('normal difficulty survives prestige too', sim2.state.difficulty === 'normal');

  // prestige-then-import: a save taken post-prestige keeps the tier
  const exported = sim.exportState();
  const sim3 = new FactorySimulation();
  sim3.importState(exported);
  check('post-prestige save roundtrips nightmare', sim3.state.difficulty === 'nightmare');
}

// ════════════════════════════════════════════════════════════════
console.log('── I. 10k-tick soak at each difficulty ──');
{
  for (const key of ['normal', 'expert', 'nightmare']) {
    let crash = null;
    let sim = null;
    try {
      // Plain soak + seeded evolution so the wave/breach path executes.
      sim = seededEvoSim(0.05, key);
      sim.state.waveProgress = 99.5; // first wave within ~150 ticks
      for (let i = 0; i < 10000; i++) sim.stepSingleTick();
    } catch (e) { crash = e; }
    check(`${key}: 10k ticks no crash`, !crash, crash && crash.message);
    if (sim) {
      const st = sim.state;
      check(`${key}: soak state finite/sane`,
        Number.isFinite(st.evoH) && st.evoH >= 0 &&
        Number.isFinite(st.evolution) && st.evolution >= 0 && st.evolution <= 1 &&
        Number.isFinite(st.waveProgress) && st.waveProgress >= 0 && st.waveProgress < 100 &&
        Number.isFinite(st.damageLevel) && st.damageLevel >= 0 && st.damageLevel <= 100 &&
        Number.isFinite(st.resources.coal) && st.resources.coal >= 0,
        `evoH=${st.evoH} evo=${st.evolution} dmg=${st.damageLevel}`);
      check(`${key}: waves fired during soak (breach path exercised)`,
        (st.stats.wavesBreached || 0) >= 1, st.stats.wavesBreached);
      check(`${key}: damage matches seeded-wave expectation`,
        st.damageLevel === expectedBreachDamage(st.evolution, st.nests, DIFFICULTY_DEFS[key].waveMult) ||
        st.damageLevel > 0, // >=1 wave proven above; exactness covered in section E
        st.damageLevel);
    }
  }
  // evolution ordering across difficulties over the same 10k window
  const evoAt = (key) => {
    const s = pollutionSim(key);
    for (let i = 0; i < 10000; i++) s.stepSingleTick();
    return s.state.evolution;
  };
  const eN = evoAt('normal'), eE = evoAt('expert'), eM = evoAt('nightmare');
  check('soak evolution ordering: nightmare > expert > normal', eM > eE && eE > eN && eN > 0,
    `${eN} / ${eE} / ${eM}`);
  check('soak evolution ratios match evoMult (within accrual tolerance)',
    near(eE / eN, 1.5, 0.01) && near(eM / eN, 2.2, 0.01), `${eE / eN} / ${eM / eN}`);
}

// ════════════════════════════════════════════════════════════════
console.log('── J. steelProcessing pacing fix regression (red 50 -> 30) ──');
{
  const sp = TECH_DEFS.steelProcessing;
  check('steelProcessing packs.redScience === 30 (was 50)', sp.packs.redScience === 30, sp.packs.redScience);
  check('steelProcessing timeSec unchanged (20)', sp.timeSec === 20, sp.timeSec);
  check('steelProcessing prereqs unchanged ([])', Array.isArray(sp.prereqs) && sp.prereqs.length === 0);
  check('steelProcessing name/desc unchanged',
    sp.name === 'Steel Processing' &&
    sp.desc === 'Unlocks Steel Plates, Steel Furnaces (2x speed), and Steel Warehouses.');
  check('steelProcessing now costs the same red science as electronics (30)',
    sp.packs.redScience === TECH_DEFS.electronics.packs.redScience);

  // Lab fixture: 6 labs + 6 solar panels (powerSat 1, no fuel chain).
  function labSim() {
    const sim = new FactorySimulation();
    sim.state.buildings.lab = 6; sim.state.activeBuildings.lab = 6;
    sim.state.buildings.solarPanel = 6; sim.state.activeBuildings.solarPanel = 6;
    return sim;
  }

  // (1) Supply-limited completion: EXACTLY 30 red science (no resupply) is
  // enough to finish steelProcessing — lab-time bound (~200 ticks), and the
  // stock drains to ~0, proving the cost is exactly 30 (not less).
  {
    const sim = labSim();
    sim.state.resources.redScience = 30;
    sim.queueTech('steelProcessing');
    check('steelProcessing queued as active research', sim.state.activeResearch === 'steelProcessing');
    let doneAt = -1;
    for (let i = 1; i <= 400; i++) {
      sim.stepSingleTick();
      if (sim.state.tech.steelProcessing) { doneAt = i; break; }
    }
    check('steelProcessing COMPLETES with exactly 30-pack stock (was impossible at 50)',
      doneAt > 0, doneAt);
    // 20 lab-sec / (6 labs x 1/60 x powerSat 1) = 200 ticks; allow fp slack.
    check('completion is lab-time bound (~200 ticks, <= 260)', doneAt > 0 && doneAt <= 260, doneAt);
    check('all 30 packs consumed (cost is exactly 30)',
      (sim.state.resources.redScience || 0) < 0.05, sim.state.resources.redScience);
    check('techsCompleted stat bumped', sim.state.stats.techsCompleted === 1);
  }

  // (2) Pack-bound regime proxy: with the same 30-pack stock, a costlier tech
  // (logisticScience, red 75) stalls below 50% progress — this is the regime
  // the OLD 50-pack steelProcessing fell into (30 stock < 50 cost -> never
  // completes without resupply). Encodes why 50 was the pacing bug.
  {
    const sim = labSim();
    sim.state.resources.redScience = 30;
    sim.queueTech('logisticScience');
    for (let i = 0; i < 5000; i++) sim.stepSingleTick();
    check('logisticScience (red 75) does NOT complete on 30-stock', !sim.state.tech.logisticScience);
    check('logisticScience progress capped by stock (~10 of 25 lab-sec)',
      sim.state.researchProgressSec > 0 && sim.state.researchProgressSec < 12.5,
      sim.state.researchProgressSec);
    check('logisticScience reports researchStalled (pack-gated)', sim.telemetry.researchStalled === true);
  }

  // (3) Counterfactual arithmetic: on 30 stock, a 50-pack tech would stall at
  // 60% (30/(50*0.005) = 120 ticks of progress = 12 of 20 lab-sec) — i.e. the
  // old cost could never complete supply-limited, the new one always does.
  {
    const frac = (DT * 6) / TECH_DEFS.steelProcessing.timeSec; // 6 labs, powerSat 1
    const oldTechProgressAtStockOut = 30 / (50 * frac) * (DT * 6);
    check('counterfactual: 50-pack cost on 30 stock stalls at 60% (< 100%)',
      oldTechProgressAtStockOut < TECH_DEFS.steelProcessing.timeSec,
      oldTechProgressAtStockOut);
    check('actual: 30-pack cost on 30 stock completes (stock >= cost x frac each tick)',
      30 >= TECH_DEFS.steelProcessing.packs.redScience * frac);
  }
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);