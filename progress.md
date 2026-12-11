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
  - Instant queuing (`+1`, `+5`, `+25`, `Shift+click +25` = `+100`) without confirmation popups; hotkeys (`Space`, `[`/`]`, `1`–`5`, `Q/W/E/R/T`, `M`, `G`, `H`, `Shift+X`, `Shift+R`, `?`, `Esc`).
- **Ore Safety Net & Balanced Biters:**
  - `20%` deep-seam drill trickle + residual manual mining on `0`-ore patches; Radar prioritizes low patches (`< 3,000`) and unlocks Uranium finds after `Nuclear Power`; Biters prefer `Piercing Mag` (`24` dmg) over `Firearm Mag` (`12` dmg) with no repel evo penalty.

---

## 2. Design Notes on Open Questions

- **Scaling & Micromanagement (Pro vs Con):**
  - *Verdict:* Fine-grained sliders are great as an **optional emergency/tuning tool**, whereas **needing** to micromanage ratios manually to scale up is a *con* in an incremental game.
  - *What already helps:* Max Storage auto-pauses overflowing production, Min Reserve protects key stockpiles (`Coal`, `Iron Plate`), Shaded Sliders set any ratio in one drag, `Automation 3` upgrades AM2s directly in-place (`+67%`) without creating 15 new buttons, and `Show hidden` sweeps away old tiers.
  - *Possible next simplification:* Add a single **"Upgrade all AM1 -> AM2"** / **"Hide Tier 1"** button or recipe-agnostic buildings if 50+ rows still feels busy.
- **Vanilla Ratios Note:**
  - `Green Science` (`3 iron + 3 gear + 2 circuit -> 2`), `Blue Science` (`3 redCircuit + 2 engine + 1 sulfur -> 2`), `Laser Turret` (`+12 battery`), and `Yellow Science` (`+2 battery`) now match core ratios; research `timeSec` remains scaled as base lab-seconds per tech (instead of `packs × timePerPack`) so browser sessions stay snappy, and Oil skips multi-fluid cracking (`Oil -> Plastic/Sulfur`) to keep the game simple.

---

## 3. Space Age Expansion Roadmap (Next Phase)

1. **Space Platforms & Planetary Logistics:** Unlockable after first `Rocket Silo` launch (`rocketsLaunched >= 1`); automated Asteroid Collectors & Space Science platform generation.
2. **Inner Planets (Clean, Minimalist Scope):**
   - **Vulcanus:** Foundry (`+50%` productivity smelting), Tungsten Ore, Big Mining Drills, Metallurgic Science.
   - **Fulgora:** Scrap Recycling -> Holmium / Superconductors, Electromagnetic Plant, Electromagnetic Science.
   - **Gleba:** Biochamber & Agricultural Science (simple decay-free or gentle bio-loop adapted for idle play).
3. **Outer Frontier & Victory:**
   - **Aquilo:** Cryogenic Plant, Fusion Power, Cryogenic Science.
   - **Shattered Planet / Promethium:** Endgame infinite research powered by all Space Age science packs.
