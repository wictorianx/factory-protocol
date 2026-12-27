# Factory Protocol

A Factorio-inspired incremental game that runs entirely in the browser — no build step, no dependencies, no server. Wrap it for Android with Capacitor and deploy it anywhere static files work.

You crash-land on Nauvis with nothing but salvageable iron outcrops. Mine, smelt, automate, automate the automation, research a 37-tech tree across five space-age planets, hold off evolving biter waves, launch rockets, and ascend — resetting your factory for permanent production bonuses.

## Play

Open `public/index.html` in any modern browser. That's it.

```
# or serve it locally
npx serve public
```

### Android (Capacitor)

```
npx cap sync android
npx cap open android   # then build/run from Android Studio
```

### Deploy

- **Web**: pushes to `main` deploy to Firebase Hosting (`factory-protocol` project) via GitHub Actions; PRs get preview channels.
- **Android**: every push to `main` builds a debug APK and publishes a GitHub Release (`build_apk.yml`), auto-incrementing the version tag.

## Architecture

Zero-dependency, zero-DOM simulation core with an incremental-DOM UI layer:

| File | Role |
|---|---|
| `public/sim.js` | Pure 60-TPS engine. No DOM/window/localStorage access. Deterministic `stepSingleTick()` loop, rate-window telemetry, save serialization. |
| `public/ui.js` | Incremental DOM renderer — keyed reconcile, hidden-tab render gating, modal system, tooltips. |
| `public/main.js` | Shell: rAF loop, speed controls, localStorage autosave, hotkeys, offline-progress boot. |
| `public/index.html` / `styles.css` | Layout + styling (dark industrial theme). |

Design rules worth preserving:

- **sim.js never touches the DOM.** Everything the UI shows comes from state + telemetry + query methods (`getBuildingRates`, `getBuildingStatus`, `getUnlockState`, ...).
- **Every new state field needs save migration** in `importState` (old saves, corrupt values, NaN clamping). This has caught real bugs repeatedly.
- **Buildings are data.** Adding content usually means a `BUILDING_DEFS` entry + a role branch in `_stepProduction`/`getBuildingRates`/`getBuildingStatus`/`_isBuildingStalled`.

## Features

**Core loop** — handcraft → burners → assemblers → smelting → science → rockets, with max-storage backpressure, min-reserve protection, partial-active sliders, and smart-craft (auto-queues ingredient chains for expensive purchases).

**Logistics** — main bus with expandable lanes and three belt tiers, per-channel utilization telemetry, requester stations that auto-produce any item to a target stock, cargo trains, and (batch 3) rail lines: assign an ore for +50% drill yield, throttled by line throughput.

**Combat** — pollution drives biter evolution and wave attacks. Gun/laser/artillery turrets with ammo economy, walls that soak breaches, graduated belt damage with proportional slowdown, pollution scrubbers, and biter nests that scale waves and can be ground down by artillery fire.

**Space Age** — space platforms, asteroid collectors/crushers, and four planets (Vulcanus, Fulgora, Gleba, Aquilo) with unique materials and science packs, plus Promethium infinite research.

**Long-term** — 15 achievements with stats tracking, prestige ("New Escape Pod": permanent +10%/point production), and capped offline progress with a "while you were away" report.

## Hotkeys

`Space` pause/resume · `1`–`6` tabs · `[` `]` speed · `Q/W/E/R/T` qty presets · `M`/`G`/`H` toggles · `A` achievements · `?` help · `Esc` close

## Testing

The whole suite runs headlessly with plain Node (no framework):

```
npm test        # runs all 15 suites (tests/run_all.js)
```

- **Sim suites** (`sim_smoke`, `sim_audit`, `v2_sim_test`, `batch*_sim_test`, ...) exercise the engine directly: save integrity, role coverage, NaN/corruption guards, each feature's mechanics.
- **UI suites** (`dom_test`, `edge_test`, `batch*_ui_test`, ...) run the real `index.html` + `ui.js` + `sim.js` against a patched minimal DOM (`node-html-parser`), scanning every render for `NaN`/`undefined`/layout garbage on fresh, max, and junk saves.
- **CI** runs `npm test` on every push and PR (`.github/workflows/test.yml`).

**Playtester bot** (optional, long-running):

```
npm run test:playtest        # all scenarios (several minutes)
node tests/playtest_bot.js F --quick   # single scenario, fast
```

A heuristic AI player that runs 6 scenarios — 300k-tick progression, 2 prestige cycles (measuring per-cycle speedup), save/load soak, corrupt-save injection, and AFK/offline drift — with detectors for NaN, softlocks, degenerate loops, and state leaks. Findings go to `tests/playtest_out/`.

See `progress.md` for the full feature history, design decisions, and roadmap.

## License

ISC