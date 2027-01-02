# Factory Protocol — Feature & Roadmap Tracker

Plain HTML/CSS/JS Factorio-inspired incremental game wrapped for Web & Capacitor (`public/sim.js` pure 60-TPS engine + `public/ui.js` incremental DOM + `public/main.js` rAF/save shell).

---

## 1. Implemented Features

- **Core 60-TPS Engine (`public/sim.js`):** Zero DOM/window/localStorage access; deterministic `stepSingleTick()` loop; speed controls (`0x`, `1x`, `2x`, `5x`, `10x`); `localStorage` auto-save + Base64 export/import + wipe.
- **Complete Base Game Tech Tree (`28` Techs, `59` Buildings):**
  - Burner -> Steam Power -> Labs -> Assembler 1 (`0.5x`, including Pipe) -> `Automation 2` (`0.75x`) -> `Automation 3` (upgrades AM2s to `1.25x` with zero extra UI clutter) -> `Steel Processing` (`Steel Furnace 2x` & `Steel Warehouse`) -> `Advanced Material Processing 2` (`Electric Furnace 2x`, zero coal) -> Oil / Plastics / Sulfur / Battery -> `Nuclear Power` (`Uranium Ore`, `Centrifuge`, `40 MW Nuclear Reactor`) -> `Military 2` (`Piercing Mag`) -> `Rocket Silo` (`+500 Space Science` per launch & rocket counter).
  - `Logistics 1 / 2 / 3` grant `+10% / +15% / +20%` global smelter & crafter speed.
- **Max Storage & Auto-Backpressure:**
  - Every resource has a storage cap (`1,200` raw/plates, `1,000` intermediates, `800` science, `600` ammo, `3,000` oil), displayed as `amt/cap` in the ledger and expandable via **Iron Storage Chests** (`+1,000` / `+2,000 oil`) and **Steel Warehouses** (`+5,000` / `+10,000 oil`).
  - Drills, pumpjacks, smelters, and crafters automatically pause (`full`) when their output reaches cap so finite ore patches & inputs are never wasted.
- **Min Reserve (`Keep >= X`):**
  - Click any resource row in the ledger to set a minimum reserve (`Off`, `25`, `50`, `100`, `250`, `500`, or custom); downstream smelters and assemblers pause (`reserve`) rather than draining below `X`.
- **Zero Layout Shift & Shaded Whole-Button Sliders:**
  - Fixed `34px` row heights + single-line ellipsis prevent any button growth or vertical shift across all status changes (`maxHDiff: 0`, `maxTopDiff: 0` verified across 52 rows).
  - Owned machines display a shaded fill bar (`fp-slider-btn`): click or drag horizontally to set partial active counts (`0..owned`; single-click on `1`-owned toggles `off`/`on`).
- **Cycle-Start Production & Machine Rates:**
  - Smelters/crafters consume ingredients at cycle start (`crafterLoaded`) so shared-input machines don't freeze mid-cycle; rows show live `/s` or `kW`/`MW` and hover tooltips show full cycle time + per-machine & active-total throughput.
- **Factory Sub-Tabs & Hide/Show Hidden Controls:**
  - Sub-tabs (`All`, `Extraction`, `Smelting`, `Crafting`, `Power & Storage`) filter buildings; `[×]` / `Show hidden (N)` hides obsolete manuals, burners, stone furnaces, and AM1s.
- **Handcraft, Total Raw & Shortcuts:**
  - Instant queuing (`+1`, `+5`, `+25`, `Shift+click +25` = `+100`) without confirmation popups; hotkeys (`Space`, `[`/`]`, `1`-`6`, `Q/W/E/R/T`, `M`, `G`, `H`, `Shift+X`, `Shift+R`, `?`, `Esc`).
- **Ore Safety Net & Balanced Biters:**
  - `20%` deep-seam drill trickle + residual manual mining on `0`-ore patches; Radar prioritizes low patches (`< 3,000`) and unlocks Uranium finds after `Nuclear Power`; Biters prefer `Piercing Mag` (`24` dmg) over `Firearm Mag` (`12` dmg) with no repel evo penalty.
- **Stalled-Building Power/Fuel Efficiency:**
  - Buildings that would produce nothing this tick (full output chests or missing inputs / min-reserve block) no longer draw fuel, power or pollution: shared `_isBuildingStalled()` check gates `_stepPowerAndFuel` *and* `_stepProduction`. Machines also refuse to start a cycle unless the chest can fit the full batch.
- **Space Age Expansion (`09` new techs, `17` new buildings, New `Space` tab):**
  - **Space Platforms** (unlocked after first Rocket Silo launch): Space Platform Hub (5 MW clean platform grid), Asteroid Collectors (infinite asteroid chunks), Space Lab (chunks → Space Science, 1 pack / 5s at full load).
  - **Vulcanus:** Big Mining Drill (`1.0/s` tungsten), Foundry (`2x` tungsten smelting), Metallurgic Science pack.
  - **Fulgora:** Scrap Collector (`0.8/s` scrap), Recycler (`3 scrap -> 2 holmium plates`), Superconductors, Electromagnetic Science pack.
  - **Gleba:** Yumako Harvester (`0.6/s`, no-decay bio-loop), Biochamber (`2 yumako -> 1 mash`), Agricultural Science pack.
  - **Aquilo:** Lithium Extractor (`0.5/s`), Cryogenic Plant (`2 ore -> 1 lithium`), Fusion Reactor (`25,000 kW` clean, burns `lithium`), Cryogenic Science pack.
  - **Shattered Planet/Promethium:** final tech unlocks `Promethium Mastery` infinite research (all 4 Space Age science packs, escalating cost, `+10% mining / +10% lab speed / +15% turret damage` per level).
  - `Space` tab appears in the header once `rocketsLaunched >= 1`; new planets join the Radar find-pool as their techs are researched.

---

## 2. Design Notes on Open Questions

- **Scaling & Micromanagement (Pro vs Con):**
  - *Verdict:* Fine-grained sliders are great as an **optional emergency/tuning tool**, whereas **needing** to micromanage ratios manually to scale up is a *con* in an incremental game.
  - *What already helps:* Max Storage auto-pauses overflowing production, Min Reserve protects key stockpiles (`Coal`, `Iron Plate`), Shaded Sliders set any ratio in one drag, `Automation 3` upgrades AM2s directly in-place (`+67%`) without creating 15 new buttons, and `Show hidden` sweeps away old tiers.
  - *Possible next simplification:* Add a single **"Upgrade all AM1 -> AM2"** / **"Hide Tier 1"** button or recipe-agnostic buildings if 50+ rows still feels busy.
- **Vanilla Ratios Note:**
  - `Green Science` (`3 iron + 3 gear + 2 circuit -> 2`), `Blue Science` (`3 redCircuit + 2 engine + 1 sulfur -> 2`), `Laser Turret` (`+12 battery`), and `Yellow Science` (`+2 battery`) now match core ratios; research `timeSec` remains scaled as base lab-seconds per tech (instead of `packs × timePerPack`) so browser sessions stay snappy, and Oil skips multi-fluid cracking (`Oil -> Plastic/Sulfur`) to keep the game simple.

---

## 3. Bus System Implementation (New)

The Main Bus system is now fully integrated:

- **Bus Lane Expansion:** Build `Bus Lane` buildings in the Logistics tab to add parallel lanes to the main bus (+15 items/s per lane). Each lane costs `20 Iron Plate + 15 Iron Gear` (scaling with lane count).
- **Belt Tier Upgrades:** Research `Logistics 2` to unlock Fast Transport Belts (30/s per lane) and `Logistics 3` for Express Transport Belts (45/s per lane).
- **Bus Telemetry:** The Logistics tab now shows:
  - Current bus lane count and tier
  - Total bus throughput (items/second)
  - Utilization percentage with color-coded progress bar (green < 50%, amber 50-80%, red > 80%)
- **Bus Allocation:** Resources can be assigned to specific bus channels to manage throughput. Each channel tracks its own utilization and highlights when saturated.

---

## 4. Belt Damage System (New)

The belt damage system now provides proportional speed effects:

- **Graduated Damage Levels (cumulative ratchet):** Damage is tracked on a 0-100 scale and **compounds across breaches** (v1 fix — the original one-shot gate made the upper tiers unreachable):
  - 0-24% damage: full speed
  - 25-49% damage: 75% speed (-25%)
  - 50-99% damage: 50% speed (half production)
  - 100% damage: Complete shutdown until repaired
- **Biter Attacks:** Breaching waves deal `min(40, 12 + waveStrength×0.15)` damage (early hits ~13, late hits cap at 40); tier crossings log warnings (25% / 50% / destroyed)
- **Visual Feedback:** The Defense tab shows belt integrity with:
  - Color-coded progress bar (green > 50%, amber 25-50%, red < 25%)
  - Integrity percentage display
  - Repair button (costs 15 Iron Plate)
- **Repair:** Full repair clears all damage and restores 100% belt speed

---

## 5. Multi-Stage Asteroid Mining (New)

The Space Age expansion now includes multi-stage asteroid processing:

- **Asteroid Crusher:** A new building that crushes asteroid chunks into Holmium Plate
  - Cost: 20 Steel Plate, 10 Iron Gear, 5 Pipe
  - Requires: Space Platform Hub
  - Rate: 0.5 Holmium Plate per second at 100% efficiency
  - Draws 100 kW, no pollution

- **Alternative Processing Paths for Space Science:**
  1. **Direct:** Asteroid Chunks → Space Science (faster, direct)
  2. **Holmium Route:** Asteroid Chunks → Holmium Plate → (via recycler) → Space Science (alternative path)

- **Integration with Fulgora:** The Holmium plates produced by crushers can feed into the recycler system for electromagnetic science

---

## 6. Artillery & Combat Expansion (New)

- **Cannon Shells:** New ammo resource (crafted from 4 Steel Plate + 2 Coal; Assembler 2 producer unlocked via `Military 2` + `Automation 2`).
- **Artillery Turret:** Long-range turret unlocked by `Military 2`. Each active turret fires at most 1 shell per biter wave for **+150 defense power**, need-gated so shells aren't wasted on waves lasers already handle. Consumption appears in the resource ledger.
- **Defense Tab UI:** Artillery count (`active/owned`) plus a cannon-shell stock row (amber when stocked, red at 0), visible once `Military 2` is researched or artillery owned.
- **Combat Bugfixes:** crushers no longer produce free output when starved of input; `busLane` active count now reads `state.busLanes`; `busUpgrade2` no longer appears a tech early.
- **Save Compat:** old saves migrate `damageLevel` safely and re-sync the legacy `damaged` flag.

---

## 7. Fortifications, Scrubbers & Nests (New)

Full defensive/offensive ecosystem layered on top of the combat loop:

- **Walls:** `Stone Wall` (400 HP, `Military`) and `Steel Wall` (2000 HP, `Automation 2` + `Military 2`) soak wave damage.
  - A standing wall converts an otherwise belt-damaging breach into wall wear (biters "battered against the fortification").
  - Repelled waves also grind walls down (`waveStrength × 2`); breaches cost `× 5` extra.
  - Milestone-only logging (first <50% integrity, breach at 0). Repair: full restore for 50 Steel Plate (`Repair Walls` button in the new Fortifications block).
- **Pollution Scrubbers:** Logistics building (`Electronics`, 90 kW) filters 120 pollution/min each while powered. Effective pollution drives evolution and wave progress; the Defense wave line shows `· Scrubbed X.X/m`.
- **Biter Nests:** `state.nests` (starts at 2, cap 12). Waves scale +12% strength per nest; nests regrow at each 0.1 evolution threshold. Artillery grinds them: 3 turret-repels = 1 nest destroyed.
- **UI:** Fortifications block (wall-integrity bar with green/amber/red states, nest counter, repair button), all fields null-guarded; 104 element IDs cross-verified.
- **Verified:** 70/70 sim wall tests, 39/39 DOM wall tests, 60/60 + 40/40 regression suites.

---

## 8. UI Hardening (New)

- All element IDs cross-verified between `index.html` and `ui.js` (zero dangling references).
- Logistics bus section fully null-guarded with sensible defaults; utilization bar color class now clears correctly when load drops.
- Top-bar belt indicator shows live integrity (`[BELTS 75% — Repair 15 Iron]`) whenever damage exists.

---

## 3. Space Age Expansion (Implemented)

The roadmap above is now built (see Section 1). Notes & deviations from the original sketch:

- **Foundry** is a `2x` tungsten smelter, not a general `+50% productivity` booster (a per-machine output multiplier would need fractional-output accounting; the recipe bakes the acceleration instead).
- **Platform "space" mechanics** are abstracted as regular buildings (`Space` tab) rather than a spatial hub/surface — gravity and orbital logistics are intentionally out of scope.
- **Fusion Power** reuses the nuclear power-path (buffer → `_consumeFuelBuffer` → `kwProduced`), just with `lithium` as the fuel and a 5-stage-ish unlock chain gated behind Aquilo.
- **Radar** now also scans Vulcanus/Fulgora/Gleba/Aquilo deposits as their techs are researched (`st.tech.<planet>` gates the find-list).
- **Planets are gated by techs**, not by travel; there is no planet-switching UI — build what your research unlocks.

### Open / future work (not yet done)

*None currently – all roadmap items implemented. See the v2 roadmap below.*

---

## 9. Version Plan

### Current version (v1) — HARDENING PASS ✅ COMPLETE
Full quality audit finished. Fixes applied:
- **Sim:** 12 bug fixes — electric smelters smelted free during brownouts (wrong saturation source); idle/blackout pollution still drove evolution; bus-utilization telemetry permanently 0 (`.total` bug); `_updateTelemetry` clobbered bus fields; corrupted-save NaN poisoning (resources, queue entries with free production, research tokens); `addResource(NaN)` guard; solar role missing rate output; busLane count/affordability off-by-ones
- **Belt damage redesigned:** cumulative ratchet (`min(40, 12 + ws×0.15)` per breach) — all documented tiers now reachable; was one-shot capped at 75
- **Sim:** dead code removed (duplicate green-sci defs, `upgradeBeltTier`, vestigial `beltStats`, 5 unused config constants)
- **UI:** hidden tabs no longer rebuilt per sync (1.35× faster); bus lane button counts + scaled costs; 2 missing CSS classes; 6 stale placeholders; corrupt-data null-guards
- **Verified:** sim_smoke 56/56 · sim_smoke_walls 66/66 · sim_audit 115/115 · dom_test 40/40 · wall_test 39/39 · edge_test 99/99 — all pass

### v2 tuning backlog (from audit balance report — judgment calls, not yet applied)
- Wall repair cost: flat 50 steel dominates at scale → scale with capacity or missing HP
- Full-scrub immunity: scrubbing to zero pollution stops waves entirely (bootstrap gate limits exploit) → consider capped scrubbing (~90%) or nest-driven minimum pressure
- Artillery: divide shell need by `powerSat`; consider idle-power discount (300 kW tax below evo ~0.3)
- Belt damage slows crafters/research/pollution but not drills — inconsistent
- `miningProdMult` applies to infinite sources (oil/asteroids) — thematically off

### Next version (v2) — long-term loop

#### Batch 1 ✅ COMPLETE (Achievements, Prestige, Offline)
- **15 Achievements** (`ACHIEVEMENT_DEFS`): first_plate → to_the_stars → ascension, unlocked via `st.stats` counters (plates produced, waves repelled/breached, nests destroyed, repairs, techs completed). Header button `🏆 N/M`, achievements modal with stats panel, hotkey `A`.
- **Prestige ("New Escape Pod")**: after 1+ rocket, reset the factory for permanent points (`techsCompleted + rockets×5`), each worth +10% production (drills/oil/crafters/research/backpressure/tooltips all scaled). Achievements + prestige survive the reset. Space-tab panel with confirm modal.
- **Offline progress**: `applyOfflineProgress()` on boot — 8h cap, 50% rate, positive net rates only, clamped at storage caps, double-call safe. **"While you were away" modal** lists gains. Key fix: net rates are snapshotted into `state.lastRates` ~1×/sec (persisted through saves) so a *fresh boot* can compute gains — runtime telemetry is empty at boot; v1 saves without a snapshot fall back to the legacy `simulateOffline` catch-up (XOR, never double-credited).
- **Verified:** v2_sim 140/140 · v2_ui 84/84 · v2_offline_boot 12/12 · all v1 suites still green (56+66+118+40+39+99 + ID cross-check)

#### Batch 2 ✅ COMPLETE (Requesters, Fluids, Balance Pass)
- **Requester Stations** (Logistics, `logistics` tech, 45 kW, 0.5/s, zero pollution): click ⚙ on an owned row → config modal (resource picker + target). Auto-produces the assigned item until target reached; clamped to storage cap and target headroom; prestige multiplies output only; idles with **zero power draw** at target; statuses `met`/`no config`/`full`/`no input`.
- **Storage Tank** (Factory/Power tab, `oilProcessing` tech): +5,000 crude-oil cap. **Overflow telemetry**: `tel.oilOverflow` at ≥95% cap + once-per-60s warning log; ledger row shows amber `⚠`.
- **Balance pass applied** (all 5 v1 audit items): wall repair scales with capacity (`max(10, 50×cap/2000)` steel, dynamic UI label) · scrubbing capped at 90% of raw pollution (wave immunity eliminated — a 12k-tick test proves the 10% leak still triggers waves) · artillery need-gate divides by power-sat + no idle nest grinding · belt damage now slows drills/oil too · mining multiplier no longer buffs infinite sources (oil/asteroids).
- **Verified:** batch2_sim 138/138 · batch2_ui 79/79 · all prior suites green after reconciliation (56+68+121+146+12+84+40+39+99 + ID cross-check)

#### Batch 3 ✅ COMPLETE (Rail network, playtesting, CI)
- **Rail network**: Train Depots enable rail lines — assign an ore for **+50% drill yield**, throttled by line throughput (10/s base + 5/s per assigned train, shared per-ore budget across drill types). Unassigned trains keep the +25% global bonus. Saturation warnings, EMA-smoothed utilization, `rail cap` status, import sanitization (trains clamped to owned count).
- **Rail UI**: Logistics network panel (utilization bars, −/+ train allocation, add-line modal with discovered-ore picker, remove confirm), assigned/unassigned train split display.
- **Playtester bot** (`tests/playtest_bot.js`, `npm run test:playtest`): heuristic AI player, 6 scenarios (300k-tick progression, 2 prestige cycles — cycle 2 was 5.48× faster — save/load soak with zero drift over 60 cycles, corrupt-save injection, AFK/offline drift). All 11 systems exercised. Findings drove 3 fixes below.
- **Playtest fixes**:
  1. **[crash]** Corrupt non-string `researchQueue` entries crashed every tick — importState now filters non-strings; `_stepResearch` has a runtime type guard (dequeue-and-continue).
  2. **[degenerate]** Walls were purchased at 0 HP ("breached" status; soak never engaged — playtest proof: 12k capacity absorbed nothing). Both purchase paths now grant full integrity via `_grantWallIntegrity`. Verified: RUN F re-run shows `wallHPAfterBuild: 1600`, `soakViolations: []`, 13 repels + 7 breaches soaked before walls fell.
  3. **[cosmetic]** `importState(null/garbage)` threw — now returns false with state untouched.
- **Rail hardening**: `_railLinesSafe()` accessor — all 7 rail readers/writers survive non-array `state.railLines` (hostile-state test + full def sweep).
- **Test infrastructure**: all 15 suites moved into `tests/` (1,225+ checks), `npm test` runner, **CI now runs tests on every push/PR** (`.github/workflows/test.yml`) — broken builds can no longer reach Firebase deploy or APK release. README/CHANGELOG created.
- **Known pacing note** (bot finding, not fixed): `steelProcessing` research gap ~66k–87k ticks mid-game (red-science pack-starved pre-electronics); self-resolves, tune if it feels bad in play.

#### Batch 4 ✅ COMPLETE (Accumulators, endgame goal, toasts)
- **Accumulators** (Factory/Power tab, `solarEnergy` tech, 10 iron + 10 copper + 5 plastic): 300 MJ each — buffers ~10–20 min of mid-game demand. Charges from surplus, discharges up to the current deficit; `powerSat` reflects storage so production/research/scrubbers/turrets all ride it out automatically. No feedback loop (discharge never touches demand or fuel burn — proven by test). Telemetry: stored/capacity/pct. Playtester now buys 20 and holds powerSat 1 through the brownout era.
- **"Protocol Complete" endgame goal**: 16th achievement — Promethium Mastery 5 + 10 rockets → **permanent +5% production that survives prestige**. Gold celebration banner + achievement toast on unlock.
- **Achievement toasts**: mid-session unlock notifications (top-right stack, max 3 with queueing, click/timer dismiss, reduced-motion aware). Seeded on load so saves/prestige resets never spam.
- **Grid chip**: top-bar `Grid: X / Y MJ (Z%)` with zero-layout-shift fill bar, shown only when accumulators exist.
- **Test infra**: `run_all.js` tolerates missing suites (SKIP); batch-4 suites registered; playtest bot updated (accumulator wish-list + milestone).
- **Verified:** batch4_sim 113/113 · batch4_ui 58/58 · all 17 suites via `npm test` · playtest Scenarios A & D re-run clean (D: 0 hits on corrupt-save injection).

#### Batch 5 ✅ COMPLETE (Difficulty modes, pacing fix, graphs)
- **Difficulty modes**: `normal` (byte-identical to pre-batch-5, pinned to 1e-12) / `expert` (1.5× evolution, 1.25× waves) / `nightmare` (2.2× / 1.6×). Applied in `_stepBiters` (evoMult on accrual, waveMult after nest scaling); survives prestige as a player preference; prototype-trap-safe import validation. UI: Defense-tab selector with tier modal + color-coded chip. Nightmare proof: 300k-tick run, evolution 2.1× normal, 101 waves repelled, 0 breaches.
- **steelProcessing pacing fix** (evidence-based): the bot's flagged ~20k-tick gap had three compounding causes — (1) bot queued the red-50 tech before electronics (red-30) with no prereqs, (2) reserve-threshold wedge: cheap pipe recipes (cost 1) permanently outbid gear chains (cost 2) under `minReserve` scarcity → 24 idle red-sci assemblers, (3) bot self-disabled its own handcraft floor. Fix: steelProcessing red-50 → **red-30** + three bot behavior fixes. Result: detector hits 20k-window → **0**, electronics −44%, steelProcessing −25%, brownouts recovered by 130k. The reserve wedge itself documented as a future mechanic candidate (fair-share rationing).
- **Production graphs**: UI-only ring-buffer sparklines (SPM / power prod+demand / pollution), 5-min window, DPR-aware canvases, cleared on wipe/prestige, hidden-tab skip.
- **Verified:** batch5_sim 142/142 · batch5_ui 87/87 · all 19 suites via `npm test` · full A–F playtest: only hit is the pre-existing late-game blue-science window (documented, out of scope).

#### Batch 6 ✅ COMPLETE (Sectioned building grid — readability)
- **Run-based section headers**: building grids group adjacent machine families (`ASSEMBLER 1 ×5`, `ELECTRIC DRILL ×5`…) before each contiguous run — no reordering (preserves hotkeys/unlock order; interleaved families get per-run headers only when the run has at least two rows). Conservative parser: `Machine (Product)` names where the product doesn't start with a digit (excludes `Nuclear Reactor (40 MW)` specs) and the machine ends in a digit or is in a known-family list; one-off buildings render ungrouped.
- **Short row titles**: grouped products become row titles (`Iron Gear`, `Red Circuit`); singleton rows keep full names so their family header cannot visually misclassify an unrelated item in the adjacent grid column. Full names are also preserved in tooltips + aria-labels.
- **Architecture**: rows-only row caches kept intact (every pre-existing suite passed unmodified); headers are separate keyed cache nodes (`hdr:<family>::<run>`); 20px fixed-height header rows; 34px row invariant + zero-reconcile-churn verified structurally.
- **Infra**: `run_all.js` auto-discovers new `*_test.js` suites (no more registration coordination).
- **Verified:** batch6_ui 101/101 · all 20 suites via `npm test` · zero assertion changes needed in pre-existing UI suites.

---
