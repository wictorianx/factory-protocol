# Factory Protocol — Feature & Roadmap Tracker

Plain HTML/CSS/JS Factorio-inspired incremental game (`sim.js` pure 60-TPS engine + `ui.js` incremental DOM + `main.js` rAF/save shell).

---

## 1. Implemented Features

- **Core 60-TPS Engine (`sim.js`):** Zero DOM/window/localStorage access; deterministic `stepSingleTick()` loop; speed controls (`0x`, `1x`, `2x`, `5x`, `10x`); `localStorage` auto-save + Base64 export/import + wipe.
- **Progressive Unlocks & Automation Tiers:**
  - Manual mining/smelting -> Burner Drills & Stone Furnaces (`1.0x`) -> Steel Furnaces (`2.0x` at Steel Processing) -> Steam Power & Labs -> Assembler 1 (`0.5x`, including Pipe automation) -> `Automation 2` (`0.75x` Assembler 2 across Gears, Cables, Pipes, Circuits, Science, Ammo, and late-game recipes) -> Oil/Plastics/Sulfur -> Advanced Science -> Infinite Research.
- **Cycle-Start Production & Status Tags:**
  - Smelters/crafters consume ingredients at cycle start (`crafterLoaded`) so shared-input machines don't freeze mid-cycle; building status tags show `off`, `depleted 20%`, `no fuel`, `low power`, `no packs`, or `no input`.
- **Machine Throughput & Production/Time Display:**
  - Building rows display live output rate (`/s` or `kW`/`MW`), and hover tooltips show exact cycle time, inputs/s, and outputs/s (`getBuildingRates`) for both `1x` and total active count.
- **Factory Sub-Tabs & Hide/Show Hidden Controls:**
  - Sub-tabs (`All`, `Extraction`, `Smelting`, `Crafting`, `Power`) filter the 41 Factory buildings cleanly, and `[×]` / `Show hidden (N)` lets you hide obsolete manual buttons, Burner Drills, Stone Furnaces, and AM1s (`hiddenActions` / `hiddenBuildings` saved).
- **Handcraft & Smart-Craft Escrow:** Engineer Queue (`enqueueHandcraft`, `canAffordOrSmartCraft`, `SMART_CRAFTABLE`) auto-queues missing gears/cables/pipes/circuits, holds escrowed materials across cancel, and confirms large queues (`> 25` crafts or `> 20s`).
- **Total Raw & Resource Rate Breakdowns:** Hover tooltips expand `HANDCRAFTABLE_RECIPES` for Total Raw, and resource ledger rows break down per-building production vs consumption `/s`.
- **Ore Safety Net & Radars:** Larger starting deposits (`35k/28k/30k/20k`), `20%` deep-seam trickle + residual manual mining on `0`-ore patches (preventing coal/iron softlocks), faster/richer Radar scans prioritizing low patches (`< 3,000`), and Cargo Trains (`+25%` ore haul).
- **Balanced Biters & Defense:** Pollution raises evolution and triggers warnings (`1.5%`) and waves (`2.5%`), repelling waves adds no extra evolution penalty, Gun Turrets fire up to `5` mags (`60` power) per turret, Laser Turrets deal `45` power, breaches slow factory speed by `-25%` (`damageMult: 0.75`) without crippling ammo automation.
- **QoL Controls:** Active building counters (`−` / `active/owned` / `+`, `Shift+click` for 0/all), `max` smart-buy, and keyboard shortcuts (`Space` pause/resume, `1`–`5` switch unlocked tabs).

---

## 2. Recent Removals / Deferred Systems

- **Bus Throughput Cap & Channel Allocation (Ditched for now):**
  - *Why removed:* Throttled 60 stone furnaces down to an arbitrary `3/s` overflow cap when unallocated, gave belts a non-Factorio `+15%`–`+60%` machine speed bonus, and omitted 11 items.
  - *Cleanup note:* `BELT_TIERS`, `BUS_CHANNELS`, `busLanes`, `busAlloc`, `addBusLane()`, `upgradeBeltTier()`, and `logistics`/`logistics2`/`logistics3` tech payoffs remain as structural stubs until Logistics is redesigned.

---

## 3. Vanilla Factorio Ratio & Content Mismatches (`sim.js`)

| Item / System | Current `sim.js` | Vanilla Factorio (1.1 / 2.0) | Status |
| :--- | :--- | :--- | :--- |
| **Research timing (`_stepResearch`)** | `timeSec` is **total** tech duration (e.g. Automation = 10s total @ 1 Lab) | `timeSec` is **per pack** (`10 packs × 10s = 100 lab-sec`) | Pending review |
| **Green Science (`greenScience`)** | `2 ironPlate + 1 ironGear + 1 greenCircuit` -> 1 (6s) | 1 Inserter + 1 Belt (`1.5 ironPlate + 1.5 ironGear + 1 greenCircuit` per pack) | Pending review |
| **Blue Science (`blueScience`)** | `2 redCircuit + 3 engineUnit + 1 sulfur` -> 2 (24s) | **`3 redCircuit + 2 engineUnit + 1 sulfur`** -> 2 (24s) | Pending review |
| **Purple Science (`purpleScience`)** | `15 steel + 15 stoneBrick + 5 redCircuit` -> 3 (21s) | `1 Electric Furnace + 1 Prod Module 1 + 30 Rails` -> 3 (21s) | Pending review |
| **Yellow Science (`yellowScience`)** | `2 blueCircuit + 3 lds` -> 3 (21s) | `2 blueCircuit + 3 lds + 1 Flying Robot Frame` -> 3 (21s) | Pending review |
| **Oil / Chemistry** | `plasticBar` & `sulfur` consume raw `crudeOil`; flat `10/s` pumpjacks forever | Oil Refinery (`crudeOil` -> `petroleumGas`), chemical cracking, pumpjack yield decay | Pending review |
| **Blue Circuit (`blueCircuit`)** | `20 greenCircuit + 2 redCircuit` (10s) | Missing `5 sulfuricAcid` | Pending review |
| **Assembler 2 & Electric Furnace / AM3** | AM2 costs `2 steel + 5 gear + 3 circuit`; no Electric Furnace or AM3 (`1.25x`) | Vanilla AM2 also consumes `1 AM1`; missing Electric Furnace & AM3 | Partially addressed (Steel Furnace + full AM2 added) |
| **Laser Turret cost** | `20 steel + 20 greenCircuit` | Missing `12 Batteries` | Pending review |

---

## 4. Known Shortcomings & Backlog

- [ ] **Dead `logistics` / `logistics2` / `logistics3` tech payoffs:** Currently only gate `railway` (`Cargo Train`). Need meaningful Logistics rewards (e.g. Construction/Logistic Robots, faster ore delivery, or tech tree cleanup).
- [ ] **No Rocket Silo / Win Condition:** Progression loops into infinite research after `utilityScience`.
- [ ] **Flat Building Costs:** Building costs stay constant (Factorio-style), allowing huge late-game jumps via `max` buy.
- [ ] **Offline Catch-Up Tail (`simulateOffline`):** Beyond `90,000` ticks (`25 min`), extrapolates net rates only (no research, radar, coal burn, or biter simulation).
- [ ] **Single-Item Queue Cancel & Per-Tab Multipliers:** Only full-queue cancel exists, and Logistics/Defense tabs hardcode `1x` building purchases.


# User input
add max storage
limit min item count - dont use this until we have x
button size should be changing while playing
really solid rn, we need to expand
we are missing material
after base game is done lets add space age
ui is cluttery not sure how to fix or do we need to fix
scaling is hard - you need to manually micromanage, is this a pro or con