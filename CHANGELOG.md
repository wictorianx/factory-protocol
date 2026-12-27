# Changelog

All notable changes to Factory Protocol. Format loosely follows Keep a Changelog.

## [Unreleased] — v2

### Batch 6 — Sectioned building grid (readability)
- **Run-based section headers**: machine families (`ASSEMBLER 1 ×5`, `ELECTRIC DRILL ×5`…) head each contiguous run in building grids; conservative name parser excludes spec-style parentheticals (`Nuclear Reactor (40 MW)`); one-off buildings stay ungrouped.
- **Short row titles**: products are the row titles now (`Iron Gear`); full names preserved in tooltips and aria-labels. Early-game single-family grids stay uncluttered.
- No reordering — hotkeys, unlock order, and the 34px zero-layout-shift invariant preserved; zero changes needed to pre-existing UI suites.
- `run_all.js` auto-discovers new test suites.

### Batch 5 — Difficulty modes, pacing fix, production graphs
- **Difficulty modes**: Normal / Expert (1.5× evolution, 1.25× waves) / Nightmare (2.2× / 1.6×) — selectable mid-game from the Defense tab, survives prestige, prototype-trap-safe imports. Normal mode is byte-identical to previous behavior.
- **steelProcessing pacing fix**: red-science cost 50 → 30 (evidence: three compounding causes — bot queue inversion, reserve-threshold wedge, bot self-disable). Playtest detector hits in the 66k–87k window → 0; electronics −44%, steelProcessing −25%.
- **Production sparklines**: SPM (Science tab), power produced/demand (Factory), pollution (Defense) — 5-min rolling canvases, auto-cleared on wipe/prestige.
- **Playtester bot**: queue-order guard, narrowed handcraft floor, jam-aware stall boost, brownout stone rationing, `--difficulty` CLI.

### Batch 4 — Accumulators & endgame goal
- **Accumulators**: 300 MJ energy storage building (`solarEnergy` tech) — charges from surplus power, discharges during brownouts (mitigates the measured powerSat 0.24–0.45 era); storage-aware `powerSat` flows to all electric buildings; top-bar `Grid: X / Y MJ (Z%)` chip.
- **"Protocol Complete" endgame goal**: 16th achievement (Promethium Mastery 5 + 10 rockets) granting a **permanent +5% production bonus that survives prestige**; gold celebration banner.
- **Achievement toasts**: mid-session unlock notifications (queued stack, max 3, click/timer dismiss, reduced-motion aware, load/prestige-spam safe).
- Playtester bot buys accumulators; `run_all.js` tolerates missing suites (SKIP) and registers batch-4 suites.

### Batch 3 — Rail network & playtesting
- **Rail network**: Train Depots enable rail lines — assign an ore for +50% drill yield, throttled by line throughput (10/s base + 5/s per assigned train, shared per-ore budget). Saturation warnings, EMA utilization telemetry, `rail cap` status, assigned/unassigned train split for the global +25% mining bonus.
- **Rail UI panel**: Logistics-tab network manager with utilization bars, train allocation, add/remove line modals.
- **Playtester bot** (`npm run test:playtest`): heuristic AI player — 300k-tick progression, 2 prestige cycles (cycle 2 measured 5.48× faster), save/load soak (zero drift), corrupt-save injection, AFK/offline drift.
- **CI test workflow**: `npm test` (17 suites, 1,400+ checks in `tests/`) runs on every push/PR — deploys can no longer ship broken builds.
- README + CHANGELOG.

#### Fixed (playtest findings)
- Crash: corrupt non-string `researchQueue` entries killed every tick — import filter + runtime type guard in `_stepResearch`.
- Degenerate: walls purchased at 0 HP so the soak mechanic never engaged — both purchase paths now grant full integrity.
- Cosmetic: `importState(null/garbage)` threw instead of returning false.
- Hardening: all rail readers/writers survive non-array `state.railLines`.

## [v2] — Long-term loop & automation

### Batch 2 — Requesters, fluids, balance
- **Requester Stations**: auto-produce any assigned item to a target stock (0.5/s, prestige-aware, zero idle power draw at target); config modal with resource picker + validation.
- **Storage Tank** (+5,000 crude oil) and oil-overflow telemetry with ledger warning.
- **Balance pass** (v1 audit backlog applied):
  - Wall repair cost scales with capacity — `max(10, 50 × cap/2000)` steel
  - Scrubbing capped at 90% of raw pollution (wave immunity eliminated)
  - Artillery need-gate accounts for power saturation; no idle nest grinding
  - Belt damage now slows drills/oil extraction (was crafters-only)
  - Mining multiplier no longer buffs infinite sources (oil/asteroids)

### Batch 1 — Achievements, prestige, offline
- **15 achievements** with stats tracking, header counter, modal, `A` hotkey.
- **Prestige**: "New Escape Pod" reset — permanent points (`techs + rockets×5`), +10% production each, applied to outputs/research/backpressure/tooltips; achievements survive.
- **Offline progress**: 8h-capped, 50%-rate catch-up on load with "while you were away" modal. Net rates are snapshotted to persistent state (~1×/s) so fresh boots can compute gains; v1 saves fall back to the legacy catch-up path.

### Hardening pass (pre-v2)
- 12 sim bug fixes: brownout free-smelting, blackout pollution, dead bus telemetry, `_updateTelemetry` clobbering, NaN/corrupt-save poisoning (incl. a free-production exploit via corrupt handcraft queue), NaN resource guards, solar rates, bus off-by-ones.
- Belt damage redesigned as a cumulative ratchet (`min(40, 12 + ws×0.15)`/breach) — all documented tiers reachable.
- UI: hidden-tab render gating (1.35× faster sync), bus lane counts/costs corrected, missing CSS classes, stale placeholders, corrupt-data guards.

## [v1] — Feature sprints

### Fortifications & environment
- **Walls** (stone/steel): soak breaches as wall wear instead of belt damage; integrity bar, milestone logs, repair button.
- **Pollution scrubbers**: filter 120 pollution/min each (power-limited); effective pollution drives evolution/waves.
- **Biter nests**: waves scale +12%/nest; nests regrow at evolution milestones; artillery grinds them down.

### Combat expansion
- **Artillery Turret** + **Cannon Shell** ammo (recipe + assembler); +150 defense power/turret, need-gated shell consumption; defense-tab artillery + shell stock display.

### Multi-stage asteroid mining
- **Asteroid Crusher**: chunks → holmium plates; alternative Space Science path.

### Main bus system
- **Bus lanes** (+15/s each, scaling cost), **belt tier upgrades** (Fast 30/s, Express 45/s via Logistics 2/3), utilization telemetry with color-coded bars.

### Graduated belt damage
- 0–100 damage scale with proportional production slowdown (1.0 / 0.75 / 0.5 / 0); biter breaches apply damage; integrity bar + repair.

### Space Age (pre-existing, expanded since)
- Space platforms, asteroid collectors, Vulcanus/Fulgora/Gleba/Aquilo planets, unique science packs, Promethium infinite research.

## Legacy

Base game (pre-tracker): 60-TPS engine, 28 techs, 59 buildings, storage backpressure, min reserves, handcraft/smart-craft queue, hotkeys, save/export/import, biter evolution, rocket silo. See `progress.md` §1 for the full inventory.