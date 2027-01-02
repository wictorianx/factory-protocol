/**
 * Factory Protocol — UI Renderer & Controller (ui.js)
 *
 * Reads state from FactorySimulation and updates the DOM incrementally.
 * Interactive buttons are keyed and updated in-place so clicks never drop.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FactoryUI = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // v2 batch 4: toast timing / visibility limits
  const TOAST_DURATION_MS = 5000;        // achievement toasts
  const PROTOCOL_TOAST_DURATION_MS = 8000; // protocol-complete celebration
  const TOAST_EXIT_MS = 220;             // fade-out animation before DOM removal
  const TOAST_MAX_VISIBLE = 3;           // excess unlocks queue behind these

  // v2 batch 5: production sparkline ring buffer (UI-only — no sim changes).
  // render() runs at ~10 Hz (main.js UI_SYNC_INTERVAL_SEC), so ~10 renders
  // approximate one sim-second at 1x speed; 300 samples ≈ a 5-minute window.
  const GRAPH_SAMPLE_RENDERS = 10;
  const GRAPH_MAX_SAMPLES = 300;
  const GRAPH_W = 120;                   // CSS-px canvas size (matches HTML attrs)
  const GRAPH_H = 28;
  // Palette mirrors styles.css accent variables (canvas can't read CSS vars)
  const GRAPH_COLORS = {
    spm: '#61afef',                      // --accent-blue
    kwProduced: '#6fbf73',               // --accent-green
    kwDemand: '#d99b38',                 // --accent-amber
    pollution: '#e06c6c'                 // --accent-red
  };
  const GRAPH_FILLS = {
    spm: 'rgba(97, 175, 239, 0.14)',
    kwProduced: 'rgba(111, 191, 115, 0.16)',
    pollution: 'rgba(224, 108, 108, 0.14)'
  };
  // Graph wrap -> containing tab view (hidden-view draws are skipped)
  const GRAPH_VIEW_OF = {
    'spm-graph-wrap': 'view-science',
    'power-graph-wrap': 'view-factory',
    'pollution-graph-wrap': 'view-defense'
  };

  // v2 batch 6: machine-family section headers in building grids. Building
  // display names repeat the machine family on every row ("Assembler 1
  // (Iron Gear)", "Assembler 1 (Pipe)", ...); the PRODUCT is what matters,
  // the machine type is context. Grids therefore render a small section
  // header before each contiguous run of one family and shorten the row
  // title to the product (tooltips/aria keep the full original name).
  //
  // Family-parsing rule (conservative by design — a missed grouping is
  // cosmetic, a wrong grouping loses information):
  //   1. The name must match /^(.+?) \((.+)\)$/ (machine part, product part).
  //   2. The parenthetical must NOT start with a digit — "Nuclear Reactor
  //      (40 MW)" is a spec, not a product (the known false positive).
  //   3. The machine part must end with a digit (tiered machines:
  //      "Assembler 1", "Assembler 2") OR be listed in the known-family set
  //      below. Anything else renders as-is with no header — a new machine
  //      family joins the grouping only when added here.
  const KNOWN_BUILDING_FAMILIES = new Set([
    'Burner Drill', 'Stone Furnace', 'Steel Furnace', 'Electric Furnace',
    'Electric Drill', 'Chemical Plant', 'Centrifuge'
  ]);
  const RESOURCE_ICONS = {
    ironOre: '⛏', copperOre: '⛏', coal: '◆', stone: '◆', crudeOil: '🛢',
    uraniumOre: '☢', ironPlate: '▰', copperPlate: '▰', stoneBrick: '▦',
    steelPlate: '▰', ironGear: '⚙', copperCable: '〰', pipe: '◉',
    greenCircuit: '▣', plasticBar: '▤', sulfur: '🟡', battery: '🔋',
    redCircuit: '▣', engineUnit: '⚙', blueCircuit: '▣', lds: '▤',
    uraniumFuelCell: '☢', cannonShell: '💣', firearmMag: '▪',
    piercingMag: '▪', redScience: '🧪', greenScience: '🧪',
    blueScience: '🧪', purpleScience: '🧪', yellowScience: '🧪',
    spaceScience: '🧪', asteroidChunk: '☄', tungstenOre: '⛏',
    tungstenPlate: '▰', scrap: '▦', holmiumPlate: '▰',
    superconductor: '〰', yumako: '🍈', yumakoMash: '🧪',
    lithiumOre: '⛏', lithium: '🔋', metallurgicScience: '🧪',
    electromagneticScience: '🧪', agriculturalScience: '🧪',
    cryogenicScience: '🧪'
  };
  const ROLE_ICONS = {
    drill: '⛏', edrill: '⛏', smelter: '🔥', crafter: '⚙',
    power: '⚡', solar: '☀', nuclear: '☢', fusion: '⚡',
    accumulator: '🔋', storage: '▣', oil: '🛢', lab: '🔬',
    crusher: '◈', radar: '◉', scrubber: '♻', requester: '📥',
    train: '🚂', depot: '🚉', busLane: '⇢', beltUpgrade: '⇢',
    beltUpgrade2: '⇢', turret: '⌖', laser: '⌖', artillery: '✹',
    wall: '▦'
  };
  const BUILDING_CAT_LABELS = {
    extract: 'Mining & Extraction',
    smelt: 'Smelting',
    craft: 'Crafting',
    power: 'Power & Storage',
    platform: 'Platform & Support',
    vulcanus: 'Vulcanus',
    fulgora: 'Fulgora',
    gleba: 'Gleba',
    aquilo: 'Aquilo'
  };

  class FactoryUI {
    constructor(sim, callbacks) {
      this.sim = sim;
      this.simApi = rootSimApi();
      this.callbacks = callbacks || {};

      this.activeTab = 'factory';
      this.factorySubTab = 'all';
      this.showHidden = false;
      this.showBuildingIcons = false;
      this.buyMultiplier = 1;
      this.collapsedBuildingSections = new Set();
      this._lastLogVersion = -1;
      this._lastQueueKey = '';
      this._activeTooltipTarget = null;
      this._tooltipMap = new WeakMap();

      // v2 batch 4: milestone toast watchers. `null` = not yet seeded; the
      // first render() seeds the remembered sets from the loaded state so
      // pre-earned achievements / an already-complete protocol never spam
      // toasts — only genuine mid-session flips do. Prestige preserves
      // achievements, so a reset that keeps them produces no new ids and no
      // toasts (the remembered-set diff handles it).
      this._achSeen = null;
      this._protocolSeen = null;
      this._toasts = [];        // visible toast bookkeeping [{ id, el, timer, removeTimer }]
      this._toastQueue = [];    // queued toast options (max-visible overflow)
      this._toastSeq = 0;

      // v2 batch 5: sparkline ring buffer + canvas state. Samples are pushed
      // by _sampleGraphs() every ~1 sim-second (render-counter based) and
      // capped at GRAPH_MAX_SAMPLES. `_graphCtx` caches each canvas 2d
      // context (`false` = acquisition failed); `_graphFailed` tracks the
      // failures so their wraps stay hidden instead of flapping per render.
      this._graphSamples = [];
      this._graphRenderCount = 0;
      this._graphCtx = {};
      this._graphFailed = new Set();

      // Keyed DOM caches so active elements are never destroyed mid-click
      this._cache = {
        resources: new Map(),
        patches: new Map(),
        manuals: new Map(),
        buildings: new Map(),
        pocket: new Map(),
        techs: new Map(),
        infTechs: new Map(),
        resQueue: new Map(),
        logistics: new Map(),
        defense: new Map(),
        space: new Map(),
        belt: new Map(),
        busChannels: new Map(),
        railLines: new Map(),
        // v2 batch 6: machine-family section headers. Parallel to the row
        // caches above — the row caches stay rows-ONLY (so existing
        // size invariants like _cache.buildings.size === unlocked count
        // hold) and headers live in their own keyed maps.
        buildingHeaders: new Map(),
        logisticsHeaders: new Map(),
        defenseHeaders: new Map(),
        spaceHeaders: new Map()
      };

      // v2 batch 6: family parse + speed-hint memos (parse once per def name,
      // not per render) + WeakMap fallback so a grid rendered without an
      // explicit header cache still gets stable keyed headers.
      this._familyParseCache = new Map();
      this._familySpeedCache = new Map();
      this._headerCacheIndex = new WeakMap();

      this._el = this._collectElements();
      this._bindEvents();
    }

    _collectElements() {
      const ids = [
        'top-power', 'top-power-val', 'top-grid', 'top-grid-val', 'top-grid-bar',
        'top-coal-burn', 'top-coal-val',
        'top-evo', 'top-evo-val', 'top-rockets', 'top-rockets-val', 'top-low-fuel', 'top-damaged', 'top-damaged-val', 'btn-top-repair',
        'speed-controls', 'btn-save', 'btn-export', 'btn-wipe', 'btn-hotkeys', 'btn-achievements',
        'bus-indicator', 'resource-ledger', 'patch-section', 'patch-ledger',
        'save-status', 'spm-status',
        'main-tabs', 'tab-factory', 'tab-handcraft', 'tab-science', 'tab-logistics', 'tab-defense', 'tab-space',
        'view-factory', 'view-handcraft', 'view-science', 'view-logistics', 'view-defense', 'view-space',
        'space-rockets', 'space-platform-status', 'space-grid',
        'prestige-section', 'prestige-points', 'prestige-mult', 'prestige-avail',
        'prestige-count-row', 'prestige-count', 'btn-prestige',
        'manual-grid', 'factory-controls-bar', 'chk-smart-craft', 'show-hidden-wrap',
        'chk-show-hidden', 'hidden-count', 'qty-bar', 'btn-global-reserve', 'btn-alt-mode', 'buildings-divider',
        'factory-subtabs', 'buildings-grid', 'pocket-craft-grid',
        'active-tech-name', 'active-tech-stalled', 'btn-cancel-research', 'active-tech-progress', 'active-tech-bar',
        'research-queue-bar', 'research-queue-list', 'tech-grid',
        'infinite-tech-section', 'infinite-tech-grid',
        'radar-scan-text', 'radar-rate-text',
        'train-rate-text', 'logistics-grid',
        'bus-info-section', 'bus-lane-count', 'bus-throughput-text', 'bus-util-bar',
        'rail-section', 'rail-line-count', 'rail-empty-msg', 'rail-lines-list', 'btn-add-rail-line',
        'belt-damage-section', 'belt-damage-val', 'belt-damage-bar',
        'def-evo-val', 'def-wave-val', 'def-turret-val',
        'def-difficulty-row', 'def-difficulty-val', 'btn-difficulty-change', 'def-diff-chip',
        'spm-graph-wrap', 'graph-spm', 'power-graph-wrap', 'graph-power',
        'pollution-graph-wrap', 'graph-pollution',
        'def-artillery-section', 'def-artillery-val', 'def-shell-row', 'def-shell-val',
        'def-walls-section', 'def-wall-val', 'def-wall-bar', 'def-nest-val',
        'btn-repair-wrap', 'btn-defense-repair', 'btn-wall-repair', 'defense-grid',
        'btn-clear-queue', 'queue-idle-msg', 'queue-active-wrap',
        'queue-head-label', 'queue-head-pct', 'queue-head-bar', 'queue-next-line',
        'btn-clear-log', 'event-log',
        'kg-tooltip', 'tt-title', 'tt-desc', 'tt-costs',
        'toast-stack',
        'modal-backdrop', 'modal-title', 'modal-body', 'modal-footer', 'btn-modal-close'
      ];
      const map = {};
      for (const id of ids) {
        map[id] = document.getElementById(id);
      }
      return map;
    }

    _bindEvents() {
      // Speed controls
      this._el['speed-controls'].addEventListener('click', (e) => {
        const btn = e.target.closest('[data-speed]');
        if (!btn) return;
        const spd = Number(btn.dataset.speed);
        if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(spd);
      });

      // Header actions
      this._el['btn-save'].addEventListener('click', () => {
        if (this.callbacks.onSave) this.callbacks.onSave(true);
      });
      this._el['btn-export'].addEventListener('click', () => this.openExportModal());
      this._el['btn-wipe'].addEventListener('click', () => this.openResetModal());
      this._el['btn-hotkeys'].addEventListener('click', () => this.openHotkeysModal());
      this._el['btn-global-reserve'].addEventListener('click', () => this.openGlobalReserveModal());
      // Achievements modal (guarded: button may be absent in stripped-down hosts)
      const achBtn = this._el['btn-achievements'];
      if (achBtn) achBtn.addEventListener('click', () => this.openAchievementsModal());
      // Prestige confirmation (guarded: section/button may be absent mid sim.js refactor)
      const prestigeBtn = this._el['btn-prestige'];
      if (prestigeBtn) prestigeBtn.addEventListener('click', () => this.openPrestigeConfirmModal());
      // Difficulty change (v2 batch 5; guarded — the row stays hidden until the
      // sim difficulty API lands, but the binding is safe either way)
      const diffBtn = this._el['btn-difficulty-change'];
      if (diffBtn) diffBtn.addEventListener('click', () => this.openDifficultyModal());
      this._el['btn-top-repair'].addEventListener('click', () => this._act(() => this.sim.repairFactory()));
      this._el['btn-defense-repair'].addEventListener('click', () => this._act(() => this.sim.repairFactory()));
      // Wall repair (guarded: sim.repairWalls may not exist yet while sim.js updates land concurrently)
      const wallRepairBtn = this._el['btn-wall-repair'];
      if (wallRepairBtn) {
        wallRepairBtn.addEventListener('click', () => this._act(() => {
          if (typeof this.sim.repairWalls === 'function') this.sim.repairWalls();
        }));
      }

      // Rail network (v2 batch 3). Per-line −/+ /× buttons live in the
      // dynamic rows (#rail-lines-list) and bind their own listeners at
      // creation time; only the static Add button is wired here. Guarded:
      // the section may be absent in stripped-down hosts.
      const addRailBtn = this._el['btn-add-rail-line'];
      if (addRailBtn) {
        addRailBtn.addEventListener('click', () => this.openAddRailLineModal());
      }

      // Tabs
      this._el['main-tabs'].addEventListener('click', (e) => {
        const btn = e.target.closest('[data-tab]');
        if (!btn) return;
        this.switchTab(btn.dataset.tab);
      });

      // Smart craft checkbox, show-hidden, sub-tabs & buy multiplier
      this._el['chk-smart-craft'].addEventListener('change', (e) => {
        this.sim.toggleSmartCraft(e.target.checked);
        this.render();
      });

      this._el['chk-show-hidden'].addEventListener('change', (e) => {
        this.showHidden = !!e.target.checked;
        this.render();
      });

      this._el['factory-subtabs'].addEventListener('click', (e) => {
        const btn = e.target.closest('[data-fcat]');
        if (!btn) return;
        this.switchFactorySubTab(btn.dataset.fcat);
      });

      this._el['qty-bar'].addEventListener('click', (e) => {
        const btn = e.target.closest('[data-qty]');
        if (!btn) return;
        const raw = btn.dataset.qty;
        this.setBuyMultiplier(raw === 'max' ? 'max' : Number(raw));
      });
      this._el['btn-alt-mode'].addEventListener('click', () => {
        this.showBuildingIcons = !this.showBuildingIcons;
        this.render();
      });

      // Queue, Research & Log controls
      this._el['btn-clear-queue'].addEventListener('click', () => this._act(() => this.sim.cancelHandcraftQueue()));
      this._el['btn-cancel-research'].addEventListener('click', () => this._act(() => this.sim.cancelActiveResearch()));
      this._el['btn-clear-log'].addEventListener('click', () => this._act(() => this.sim.clearLogs()));

      // Modal close
      this._el['btn-modal-close'].addEventListener('click', () => this.closeModal());
      this._el['modal-backdrop'].addEventListener('click', (e) => {
        if (e.target === this._el['modal-backdrop']) this.closeModal();
      });

      // Delegated hover tooltips
      document.addEventListener('mouseover', (e) => {
        const target = e.target.closest('[data-tt]');
        if (target && this._tooltipMap.has(target)) {
          this._activeTooltipTarget = target;
          this._renderTooltipContent(this._tooltipMap.get(target));
          this._el['kg-tooltip'].classList.remove('hidden');
        }
      });

      document.addEventListener('mouseout', (e) => {
        if (!this._activeTooltipTarget) return;
        const target = e.target.closest('[data-tt]');
        if (target === this._activeTooltipTarget && !target.contains(e.relatedTarget)) {
          this._activeTooltipTarget = null;
          this._el['kg-tooltip'].classList.add('hidden');
        }
      });

      document.addEventListener('mousemove', (e) => {
        const tt = this._el['kg-tooltip'];
        if (tt.classList.contains('hidden')) return;
        const x = Math.min(window.innerWidth - tt.offsetWidth - 12, e.clientX + 14);
        const y = Math.min(window.innerHeight - tt.offsetHeight - 12, e.clientY + 14);
        tt.style.left = `${Math.max(8, x)}px`;
        tt.style.top = `${Math.max(8, y)}px`;
      });
    }

    _act(fn) {
      fn();
      this.render();
    }

    // -----------------------------------------------------------------------
    // View State Controls
    // -----------------------------------------------------------------------
    switchTab(tab) {
      this.activeTab = tab;
      for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space']) {
        this._el[`tab-${t}`].classList.toggle('kg-tab-active', t === tab);
        this._el[`view-${t}`].classList.toggle('hidden', t !== tab);
      }
      this.render();
    }

    switchFactorySubTab(cat) {
      this.factorySubTab = cat;
      for (const el of this._el['factory-subtabs'].querySelectorAll('[data-fcat]')) {
        el.classList.toggle('fp-subtab-active', el.dataset.fcat === cat);
      }
      this.render();
    }

    cycleBuyMultiplier() {
      const order = [1, 5, 10, 'max'];
      const next = order[(order.indexOf(this.buyMultiplier) + 1) % order.length];
      this.setBuyMultiplier(next);
    }

    toggleShowHidden() {
      if (this._el['show-hidden-wrap'].classList.contains('hidden')) return;
      this.showHidden = !this.showHidden;
      this.render();
    }

    isModalOpen() {
      return !this._el['modal-backdrop'].classList.contains('hidden');
    }

    setSpeedActive(spd) {
      const buttons = this._el['speed-controls'].querySelectorAll('[data-speed]');
      for (const btn of buttons) {
        btn.classList.toggle('kg-link-active', Number(btn.dataset.speed) === spd);
      }
    }

    setBuyMultiplier(mult) {
      this.buyMultiplier = mult;
      const buttons = this._el['qty-bar'].querySelectorAll('[data-qty]');
      for (const btn of buttons) {
        const val = btn.dataset.qty === 'max' ? 'max' : Number(btn.dataset.qty);
        btn.classList.toggle('kg-link-active', val === mult);
      }
      this.render();
    }

    setSaveStatus(text) {
      this._setText(this._el['save-status'], text);
    }

    // -----------------------------------------------------------------------
    // Incremental DOM Helpers (Zero unnecessary writes)
    // -----------------------------------------------------------------------
    _setText(el, val) {
      const str = String(val);
      if (el.textContent !== str) el.textContent = str;
    }

    _setHidden(el, hidden) {
      const isHidden = el.classList.contains('hidden');
      if (isHidden !== !!hidden) el.classList.toggle('hidden', !!hidden);
    }

    _setClass(el, className, active) {
      const has = el.classList.contains(className);
      if (has !== !!active) el.classList.toggle(className, !!active);
    }

    _reconcileList(container, cacheMap, items, createFn, updateFn) {
      const nextKeys = new Set(items.map(item => item.key));

      for (const [key, entry] of cacheMap.entries()) {
        if (!nextKeys.has(key)) {
          entry.el.remove();
          cacheMap.delete(key);
        }
      }

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        let entry = cacheMap.get(item.key);
        if (!entry) {
          entry = createFn(item);
          cacheMap.set(item.key, entry);
        }
        updateFn(entry, item);

        const currentAtIdx = container.children[i];
        if (currentAtIdx !== entry.el) {
          container.insertBefore(entry.el, currentAtIdx || null);
        }
      }
    }

    // -----------------------------------------------------------------------
    // Main Render Pass
    // -----------------------------------------------------------------------
    render() {
      const st = this.sim.state;
      const tel = this.sim.telemetry;
      const unlocks = this.sim.getUnlockState();

      // v2 batch 4: mid-session milestone watchers (toast stack). Cheap set
      // diffs; the very first render after load only seeds the remembered
      // sets, so loaded saves never spam toasts.
      this._watchAchievementToasts(st);
      this._watchProtocolToast(st);

      // v2 batch 5: push a sparkline sample (~1 sim-second cadence) before
      // the visible tab renders, so fresh data shows immediately.
      this._sampleGraphs(st, tel);

      this._renderTopBar(st, tel, unlocks);
      this._renderAchievementsButton();
      this._renderTabs(unlocks);
      this._renderLeftSidebar(st, tel, unlocks);
      this._renderSharedControls(st, unlocks);

      // Render active tab (plus always keep factory controls synced).
      // Inactive tabs are only re-rendered by switchTab(): rebuilding all six
      // grids on every UI sync (~10 Hz) wasted most of the reconcile work in
      // late game with 50+ buildings per tab.
      this._renderFactoryTab(st, unlocks);
      if (this.activeTab === 'handcraft') {
        this._renderHandcraftTab(st);
      }
      if (this.activeTab === 'science') {
        this._renderScienceTab(st, tel, unlocks);
      }
      if (this.activeTab === 'logistics') {
        this._renderLogisticsTab(st, tel);
      }
      if (this.activeTab === 'defense') {
        this._renderDefenseTab(st, tel);
      }
      if (this.activeTab === 'space') {
        this._renderSpaceTab(st);
      }

      this._renderEngineerQueue(st);
      this._renderEventLog(st);

      // v2 batch 5: draw sparklines for the VISIBLE tab only (cheap)
      this._renderGraphs();

      // Live-update open tooltip if cursor is hovering over a button
      if (this._activeTooltipTarget && document.contains(this._activeTooltipTarget)) {
        const ttData = this._tooltipMap.get(this._activeTooltipTarget);
        if (ttData) this._renderTooltipContent(ttData);
      } else if (this._activeTooltipTarget) {
        this._activeTooltipTarget = null;
        this._setHidden(this._el['kg-tooltip'], true);
      }
    }

    _renderTopBar(st, tel, unlocks) {
      this._setHidden(this._el['top-power'], !unlocks.hasPower);
      if (unlocks.hasPower) {
        const pEl = this._el['top-power-val'];
        this._setText(pEl, `${Math.round(tel.kwProduced)} / ${Math.round(tel.kwDemand)} kW`);
        this._setClass(pEl, 'text-red', tel.powerSat < 0.99);
        this._setClass(pEl, 'text-green', tel.powerSat >= 0.99);
        this._setClass(pEl, 'text-bright', false);
      }

      // v2 batch 4: accumulator grid storage readout. Contract APIs are
      // null-guarded (sim.js may lag): shown only once a capacity exists
      // (accumulators built); kJ → MJ display at one decimal.
      const gridEl = this._el['top-grid'];
      if (gridEl) {
        const capKJ = this._getAccumulatorCapacitySafe(tel);
        const showGrid = capKJ > 0;
        this._setHidden(gridEl, !showGrid);
        if (showGrid) {
          const storedKJ = (tel && Number.isFinite(tel.storedEnergyKJ)) ? Math.max(0, tel.storedEnergyKJ) : 0;
          let pct = (tel && Number.isFinite(tel.energyStoragePct)) ? tel.energyStoragePct : NaN;
          if (!Number.isFinite(pct)) pct = (storedKJ / capKJ) * 100;
          pct = Math.max(0, Math.min(100, pct));
          const valEl = this._el['top-grid-val'];
          if (valEl) {
            this._setText(valEl, `${(storedKJ / 1000).toFixed(1)} / ${(capKJ / 1000).toFixed(1)} MJ (${pct.toFixed(0)}%)`);
          }
          const bar = this._el['top-grid-bar'];
          if (bar) {
            const wStr = `${pct}%`;
            if (bar.style.width !== wStr) bar.style.width = wStr;
          }
        }
      }

      this._setHidden(this._el['top-coal-burn'], tel.coalBurnPerSec <= 0.001);
      if (tel.coalBurnPerSec > 0.001) {
        this._setText(this._el['top-coal-val'], `${tel.coalBurnPerSec.toFixed(2)}/s`);
      }

      this._setHidden(this._el['top-evo'], st.evolution < 0.005);
      if (st.evolution >= 0.005) {
        this._setText(this._el['top-evo-val'], `${(st.evolution * 100).toFixed(2)}%`);
      }

      this._setHidden(this._el['top-rockets'], !unlocks.showRockets);
      if (unlocks.showRockets) {
        this._setText(this._el['top-rockets-val'], st.rocketsLaunched || 0);
      }

      this._setHidden(this._el['top-low-fuel'], !(tel.hasBurners && tel.burnerSat < 0.05));

      // Belt damage indicator: show live integrity percentage when damaged
      const dmgLevel = st.damageLevel || 0;
      const isDamaged = dmgLevel > 0 || !!st.damaged;
      this._setHidden(this._el['top-damaged'], !isDamaged);
      if (isDamaged && this._el['top-damaged-val']) {
        this._setText(this._el['top-damaged-val'], `${Math.max(0, 100 - dmgLevel)}%`);
      }
    }

    _renderTabs(unlocks) {
      this._setHidden(this._el['tab-handcraft'], !unlocks.showHandcraftTab);
      this._setHidden(this._el['tab-science'], !unlocks.showScienceTab);
      this._setHidden(this._el['tab-logistics'], !unlocks.showLogisticsTab);
      this._setHidden(this._el['tab-defense'], !unlocks.showDefenseTab);
      this._setHidden(this._el['tab-space'], !unlocks.showSpaceTab);
    }

    _fmtCompact(n) {
      if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
      if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
      return `${Math.floor(n)}`;
    }

    _renderLeftSidebar(st, tel, unlocks) {
      const { RESOURCE_DEFS } = this.simApi;
      // v2 batch 2: crudeOil at ≥95% of cap sets tel.oilOverflow — flag its
      // ledger row with a subtle amber ⚠ (contract-null-guarded until the
      // sim side lands the telemetry field).
      const oilOverflow = !!(tel && tel.oilOverflow);
      const visibleRes = Object.keys(RESOURCE_DEFS)
        .filter(k => st.discovered[k])
        .map(k => ({
          key: k,
          name: RESOURCE_DEFS[k].name,
          val: st.resources[k] || 0,
          cap: this.sim.getStorageCap(k),
          reserve: this.sim.getMinReserve(k),
          rate: tel.rates[k] || 0,
          overflow: oilOverflow && k === 'crudeOil'
        }));

      this._reconcileList(
        this._el['resource-ledger'],
        this._cache.resources,
        visibleRes,
        (item) => {
          const el = document.createElement('div');
          el.className = 'fp-ledger-row';
          el.setAttribute('data-tt', '1');
          const nameEl = document.createElement('span');
          nameEl.className = 'fp-ledger-name';

          const valsEl = document.createElement('div');
          valsEl.className = 'fp-ledger-vals';

          const amtEl = document.createElement('span');
          amtEl.className = 'fp-ledger-amt';

          const rateEl = document.createElement('span');
          rateEl.className = 'fp-ledger-rate';

          valsEl.append(amtEl, rateEl);
          el.append(nameEl, valsEl);
          el.addEventListener('click', () => this.openResourceModal(item.key));
          return { el, nameEl, amtEl, rateEl };
        },
        (entry, item) => {
          const baseName = item.reserve > 0 ? `${item.name} [R]` : item.name;
          this._setText(entry.nameEl, item.overflow ? `${baseName} ⚠` : baseName);
          this._setClass(entry.nameEl, 'text-amber', !!item.overflow);
          this._setText(entry.amtEl, `${this._fmtCompact(item.val)}/${this._fmtCompact(item.cap)}`);
          const isFull = item.val >= item.cap - 0.5;
          this._setClass(entry.amtEl, 'text-amber', isFull);
          this._setClass(entry.amtEl, 'text-bright', !isFull);

          const absRate = Math.abs(item.rate);
          const rateText = absRate >= 0.01 ? `${item.rate > 0 ? '+' : ''}${item.rate.toFixed(2)}/s` : '';
          this._setText(entry.rateEl, rateText);
          this._setClass(entry.rateEl, 'text-green', item.rate > 0.01);
          this._setClass(entry.rateEl, 'text-red', item.rate < -0.01);
          this._setClass(entry.rateEl, 'text-dim', absRate <= 0.01);

          this._tooltipMap.set(entry.el, {
            kind: 'resource',
            resKey: item.key,
            name: item.name
          });
        }
      );

      this._setHidden(this._el['patch-section'], !unlocks.showPatches);
      if (unlocks.showPatches) {
        const patches = Object.entries(st.patches)
          .filter(([k]) => {
            if (k === 'uraniumOre') return st.tech.nuclearPower || st.discovered.uraniumOre;
            if (k === 'tungstenOre') return st.tech.vulcanus || st.discovered.tungstenOre;
            if (k === 'scrap') return st.tech.fulgora || st.discovered.scrap;
            if (k === 'yumako') return st.tech.gleba || st.discovered.yumako;
            if (k === 'lithiumOre') return st.tech.aquilo || st.discovered.lithiumOre;
            return true;
          })
          .map(([k, amt]) => ({
            key: k,
            name: RESOURCE_DEFS[k]?.name || k,
            amt
          }));
        this._reconcileList(
          this._el['patch-ledger'],
          this._cache.patches,
          patches,
          (item) => {
            const el = document.createElement('div');
            el.className = 'fp-patch-row';
            const nameEl = document.createElement('span');
            nameEl.textContent = item.name;
            const amtEl = document.createElement('span');
            el.append(nameEl, amtEl);
            return { el, amtEl };
          },
          (entry, item) => {
            this._setText(entry.amtEl, Math.floor(item.amt).toLocaleString());
            this._setClass(entry.amtEl, 'text-red', item.amt < 1000);
            this._setClass(entry.amtEl, 'text-muted', item.amt >= 1000);
          }
        );
      }

      this._setHidden(this._el['bus-indicator'], !unlocks.showBus);
      if (unlocks.showBus) {
        // Null-guarded: belt/bus telemetry fields may be absent on old saves
        // or mid sim.js refactor.
        this._setText(this._el['bus-indicator'], `Bus: ${(tel.beltUsed || 0).toFixed(1)}/${(tel.beltCap || 0).toFixed(0)}/s`);
        this._setClass(this._el['bus-indicator'], 'text-red', !!tel.busAnyBottleneck);
      }

      this._setHidden(this._el['spm-status'], !unlocks.showSpm);
      if (unlocks.showSpm) {
        this._setText(this._el['spm-status'], `${tel.spm.toFixed(1)} SPM`);
      }
    }

    _renderSharedControls(st, unlocks) {
      this._setHidden(this._el['qty-bar'], !unlocks.showQtyBar);
      this._setText(this._el['btn-global-reserve'], `Default reserve: ${this.sim.state.globalMinReserve || 0}`);
      const allBuildingTabs = ['factory', 'logistics', 'defense', 'space'];
      const hiddenBuildingCount = allBuildingTabs
        .flatMap(tab => this.sim.getUnlockedBuildings(tab))
        .filter(({ key }) => !!(st.hiddenBuildings && st.hiddenBuildings[key])).length;
      const hiddenManualCount = this.sim.getManualActions()
        .filter(({ id }) => !!(st.hiddenActions && st.hiddenActions[id])).length;
      const totalHidden = hiddenBuildingCount + hiddenManualCount;
      if (totalHidden === 0) this.showHidden = false;
      this._setHidden(this._el['show-hidden-wrap'], totalHidden === 0);
      this._setText(this._el['hidden-count'], totalHidden);
      if (this._el['chk-show-hidden'].checked !== this.showHidden) {
        this._el['chk-show-hidden'].checked = this.showHidden;
      }
      this._setText(this._el['btn-alt-mode'], `Alt mode: ${this.showBuildingIcons ? 'On' : 'Off'}`);
      this._el['btn-alt-mode'].setAttribute('aria-pressed', this.showBuildingIcons ? 'true' : 'false');
    }

    _renderFactoryTab(st, unlocks) {
      const allManuals = this.sim.getManualActions();
      const allUnlockedBlds = this.sim.getUnlockedBuildings('factory');

      // Manual actions
      const manuals = allManuals
        .filter(m => this.showHidden || !st.hiddenActions[m.id])
        .map(m => ({ key: m.id, ...m, isHidden: !!st.hiddenActions[m.id] }));

      this._reconcileList(
        this._el['manual-grid'],
        this._cache.manuals,
        manuals,
        (item) => {
          const row = document.createElement('div');
          row.className = 'fp-manual-row';

          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'kg-btn fp-bld-buy';
          btn.setAttribute('data-tt', '1');
          const labelEl = document.createElement('span');
          btn.appendChild(labelEl);
          btn.addEventListener('click', () => this._act(() => this.sim.performManualAction(item.id)));

          const hideBtn = document.createElement('button');
          hideBtn.type = 'button';
          hideBtn.className = 'kg-link fp-hide-btn';
          hideBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._act(() => this.sim.toggleHideAction(item.id));
          });

          row.append(btn, hideBtn);
          return { el: row, btn, labelEl, hideBtn };
        },
        (entry, item) => {
          this._setText(entry.labelEl, item.label);
          if (entry.btn.disabled !== !item.canDo) entry.btn.disabled = !item.canDo;
          this._setClass(entry.btn, 'kg-btn-disabled', !item.canDo);
          this._setClass(entry.el, 'fp-item-hidden', item.isHidden);
          this._setHidden(entry.hideBtn, !unlocks.showControls);
          this._setText(entry.hideBtn, item.isHidden ? '+' : '×');
          entry.hideBtn.title = item.isHidden ? 'Show button' : 'Hide button';
          this._tooltipMap.set(entry.btn, {
            title: item.label,
            desc: item.desc,
            costs: item.cost || item.costText || 'Free',
            mult: 1,
            usedSmart: false
          });
        }
      );

      this._setHidden(this._el['factory-controls-bar'], !unlocks.showControls);
      if (this._el['chk-smart-craft'].checked !== !!st.smartCraftOnBuild) {
        this._el['chk-smart-craft'].checked = !!st.smartCraftOnBuild;
      }
      // Factory sub-tabs & buildings
      this._setHidden(this._el['buildings-divider'], allUnlockedBlds.length === 0);
      this._setHidden(this._el['factory-subtabs'], allUnlockedBlds.length < 4);

      const visibleBlds = allUnlockedBlds.filter(({ def }) => {
        if (this.factorySubTab !== 'all' && def.cat !== this.factorySubTab) return false;
        return true;
      });
      this._renderBuildingGrid(this._el['buildings-grid'], this._cache.buildings, visibleBlds, true, true, this._cache.buildingHeaders);

      // v2 batch 5: power sparkline sits in the Factory tab power area — shown
      // once any power source exists (same gate as the top-bar power chip);
      // permanently hidden if the canvas 2d context failed to initialize.
      const pwWrap = this._el['power-graph-wrap'];
      if (pwWrap) {
        this._setHidden(pwWrap, !unlocks.hasPower || this._graphFailed.has('graph-power'));
      }
    }

    _formatRateShort(val) {
      if (val >= 10) return `${val.toFixed(1)}/s`;
      if (val >= 1) return `${val.toFixed(2)}/s`;
      return `${val.toFixed(2)}/s`;
    }

    // sim.addBusLane() charges base cost x current lane count (state.busLanes),
    // not the flat def.cost — mirror that here so the tooltip and the
    // affordability highlight match what the player is actually charged.
    // Keep in sync with addBusLane() in public/sim.js.
    _effectiveBuildingCost(def) {
      if (def && def.role === 'busLane' && def.cost) {
        const st = this.sim.state;
        const lanes = Math.max(1, Math.floor(Number(st && st.busLanes) || 1));
        if (lanes > 1) {
          const scaled = {};
          for (const k of Object.keys(def.cost)) scaled[k] = def.cost[k] * lanes;
          return scaled;
        }
      }
      return def ? def.cost : {};
    }

    // -----------------------------------------------------------------------
    // v2 batch 6: machine-family parsing + section headers for building grids
    // -----------------------------------------------------------------------

    /**
     * Parse a building display name into { family, product } or null.
     * Memoized per name (parse once per def, not per render). The parsing
     * rule + the "Nuclear Reactor (40 MW)" false-positive exclusion are
     * documented at KNOWN_BUILDING_FAMILIES above.
     */
    _parseBuildingFamily(name) {
      if (typeof name !== 'string') return null;
      if (this._familyParseCache.has(name)) return this._familyParseCache.get(name);
      let info = null;
      const m = /^(.+?) \((.+)\)$/.exec(name);
      if (m) {
        const family = m[1];
        const product = m[2];
        // "40 MW" is a spec, not a product — parentheticals starting with a
        // digit never group (this is the Nuclear Reactor exclusion).
        const specLike = /^[0-9]/.test(product);
        // Tiered machines ("Assembler 1", "Assembler 2") group by name shape;
        // everything else must be an explicitly known family.
        const tiered = /[0-9]$/.test(family);
        if (!specLike && (tiered || KNOWN_BUILDING_FAMILIES.has(family))) {
          info = { family, product };
        }
      }
      this._familyParseCache.set(name, info);
      return info;
    }

    _getBuildingSection(item) {
      const { key, def, fam } = item;
      if (fam) {
        return { key: `family:${fam.family}`, label: fam.family };
      }

      if (def.tab === 'factory' && (
        def.role === 'oil' ||
        key === 'storageTank' ||
        /oil|fluid|pumpjack/i.test(def.name)
      )) {
        return { key: 'general:oil-fluids', label: 'Oil & Fluids' };
      }
      if (def.tab === 'factory' && ['power', 'solar', 'nuclear', 'fusion'].includes(def.role)) {
        return { key: 'general:power-generation', label: 'Power Generation' };
      }
      if (def.tab === 'factory' && ['storage', 'accumulator'].includes(def.role)) {
        return { key: 'general:power-storage', label: 'Power & Storage' };
      }
      if (def.tab === 'logistics') {
        const transportRoles = ['train', 'depot', 'busLane', 'beltUpgrade', 'beltUpgrade2'];
        const label = transportRoles.includes(def.role) ? 'Logistics & Transport' : 'Factory Support';
        return { key: `general:${label.toLowerCase().replace(/[^a-z]+/g, '-')}`, label };
      }
      if (def.tab === 'defense') {
        return { key: 'general:defense', label: 'Defense & Fortifications' };
      }

      const label = BUILDING_CAT_LABELS[def.cat] || 'Other Buildings';
      return { key: `general:${(def.cat || 'other').toLowerCase()}`, label };
    }

    _getBuildingIcon(item) {
      const { RESOURCE_DEFS } = this.simApi;
      const outputKey = item.def.ore ||
        (item.rates && item.rates.outputs && item.rates.outputs[0] && item.rates.outputs[0].key) ||
        item.def.recipe;
      if (outputKey && RESOURCE_ICONS[outputKey]) return RESOURCE_ICONS[outputKey];
      return ROLE_ICONS[item.def.role] || (RESOURCE_DEFS[outputKey] ? '◆' : '⚙');
    }

    _toggleBuildingSection(container, sectionKey) {
      const stateKey = `${container.id || 'building-grid'}:${sectionKey}`;
      if (this.collapsedBuildingSections.has(stateKey)) {
        this.collapsedBuildingSections.delete(stateKey);
      } else {
        this.collapsedBuildingSections.add(stateKey);
      }
      this.render();
    }

    _toggleBuildingSectionHidden(items) {
      const hide = items.some(item => !item.isHidden);
      this._act(() => {
        for (const item of items) {
          if (item.isHidden !== hide) this.sim.toggleHideBuilding(item.key);
        }
      });
    }

    /**
     * Uniform tier hint for a family, derived read-only from BUILDING_DEFS
     * (guarded: missing defs / non-numeric or non-uniform speedMilli -> null).
     * Returns e.g. "0.5×" for Assembler 1 (speedMilli 500). "1×" hints are
     * omitted as noise; a family whose members disagree on speed gets none.
     */
    _getFamilySpeedHint(family) {
      if (this._familySpeedCache.has(family)) return this._familySpeedCache.get(family);
      let hint = null;
      const defs = (this.simApi && this.simApi.BUILDING_DEFS) || null;
      if (defs && typeof defs === 'object') {
        let uniformMilli = null;
        let mixed = false;
        for (const def of Object.values(defs)) {
          const fam = (def && typeof def.name === 'string') ? this._parseBuildingFamily(def.name) : null;
          if (!fam || fam.family !== family) continue;
          const milli = (def && typeof def.speedMilli === 'number' && Number.isFinite(def.speedMilli))
            ? def.speedMilli
            : null;
          if (milli === null) { mixed = true; break; } // member without a speed -> not uniform
          if (uniformMilli === null) uniformMilli = milli;
          else if (uniformMilli !== milli) { mixed = true; break; }
        }
        if (!mixed && uniformMilli !== null && uniformMilli !== 1000) {
          hint = `${Number((uniformMilli / 1000).toFixed(2))}×`;
        }
      }
      this._familySpeedCache.set(family, hint);
      return hint;
    }

    /** WeakMap fallback: header caches for grids rendered without an explicit one. */
    _headerCacheFor(cacheMap) {
      let m = this._headerCacheIndex.get(cacheMap);
      if (!m) { m = new Map(); this._headerCacheIndex.set(cacheMap, m); }
      return m;
    }

    /**
     * Keyed reconcile for grids that interleave building rows with family
     * section-header nodes. Mirrors _reconcileList exactly, except rows and
     * headers live in separate caches (row caches stay rows-only) over one
     * shared key space, and the DOM position of every item is reconciled by
     * index so the interleaved order is preserved.
     */
    _reconcileGroupedList(container, cacheMap, headerCacheMap, items, createFn, updateFn) {
      const nextKeys = new Set(items.map(item => item.key));

      for (const [key, entry] of cacheMap.entries()) {
        if (!nextKeys.has(key)) {
          entry.el.remove();
          cacheMap.delete(key);
        }
      }
      for (const [key, entry] of headerCacheMap.entries()) {
        if (!nextKeys.has(key)) {
          entry.el.remove();
          headerCacheMap.delete(key);
        }
      }

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const map = item.isHeader ? headerCacheMap : cacheMap;
        let entry = map.get(item.key);
        if (!entry) {
          entry = createFn(item);
          map.set(item.key, entry);
        }
        updateFn(entry, item);

        const currentAtIdx = container.children[i];
        if (currentAtIdx !== entry.el) {
          container.insertBefore(entry.el, currentAtIdx || null);
        }
      }
    }

    _renderBuildingGrid(container, cacheMap, unlockedBlds, useBuyMultiplier, allowHide = false, headerCacheMap = null) {
      const st = this.sim.state;
      const items = unlockedBlds.map(({ key, def }) => {
        const count = st.buildings[key] || 0;
        const cost = this._effectiveBuildingCost(def);
        const mult = useBuyMultiplier
          ? (this.buyMultiplier === 'max' ? Math.max(1, this.sim.getMaxSmartAffordable(cost)) : this.buyMultiplier)
          : 1;
        const smart = this.sim.canAffordOrSmartCraft(cost, mult);
        const active = this.sim.getActiveBuildingCount(key);
        const status = count > 0 ? this.sim.getBuildingStatus(key, def) : null;
        const rates = this.sim.getBuildingRates(key);
        const isHidden = !!st.hiddenBuildings[key];
        // Lane/belt-upgrade buildings keep their live count in state.busLanes /
        // state.beltTier (never st.buildings), so the owned count would always
        // read "(0)" — show the live count on the button label instead.
        let displayCount = count;
        if (def.role === 'busLane' || def.role === 'beltUpgrade' || def.role === 'beltUpgrade2') {
          const live = Number(active);
          if (Number.isFinite(live)) displayCount = live;
        }
        // v2 batch 6: family parse (memoized) + the row title. Grouped rows
        // get the product as title below; non-family rows keep the full name.
        const fam = (def && typeof def.name === 'string') ? this._parseBuildingFamily(def.name) : null;
        const item = {
          key, def, fam, title: fam ? fam.product : def.name,
          count, displayCount, cost, mult, smart, active, status, rates, isHidden
        };
        item.icon = this._getBuildingIcon(item);
        item.section = this._getBuildingSection(item);
        return item;
      });

      // Group related machines even when definitions are interleaved. Sections
      // follow the first unlocked member; row order within each section stays
      // stable so unlock and discovery order remains predictable.
      const sections = new Map();
      for (const item of items) {
        let section = sections.get(item.section.key);
        if (!section) {
          section = { ...item.section, items: [] };
          sections.set(item.section.key, section);
        }
        section.items.push(item);
      }

      const gridItems = [];
      const gridId = container.id || 'building-grid';
      for (const section of sections.values()) {
        const visibleItems = section.items.filter(item => this.showHidden || !item.isHidden);
        if (visibleItems.length === 0) continue;
        const collapsed = this.collapsedBuildingSections.has(`${gridId}:${section.key}`);
        const first = section.items[0];
        gridItems.push({
          key: `hdr:${section.key}`,
          isHeader: true,
          sectionKey: section.key,
          sectionItems: section.items,
          label: section.label,
          icon: first.icon,
          count: visibleItems.length,
          hiddenCount: section.items.filter(item => item.isHidden).length,
          allHidden: section.items.every(item => item.isHidden),
          collapsed,
          hint: first.fam ? this._getFamilySpeedHint(first.fam.family) : null
        });
        if (!collapsed) {
          gridItems.push(...visibleItems);
        }
      }

      this._reconcileGroupedList(
        container,
        cacheMap,
        headerCacheMap || this._headerCacheFor(cacheMap),
        gridItems,
        (item) => {
          if (item.isHeader) {
            const el = document.createElement('div');
            el.className = 'fp-bld-header';
            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'fp-bld-header-toggle';
            toggleBtn.addEventListener('click', () => this._toggleBuildingSection(container, item.sectionKey));
            const caretEl = document.createElement('span');
            caretEl.className = 'fp-bld-header-caret';
            const iconEl = document.createElement('span');
            iconEl.className = 'fp-bld-icon fp-bld-header-icon hidden';
            iconEl.setAttribute('aria-hidden', 'true');
            const labelEl = document.createElement('span');
            labelEl.className = 'fp-bld-header-label';
            const metaEl = document.createElement('span');
            metaEl.className = 'fp-bld-header-meta kg-mono';
            toggleBtn.append(caretEl, iconEl, labelEl, metaEl);
            const hideBtn = document.createElement('button');
            hideBtn.type = 'button';
            hideBtn.className = 'kg-link fp-hide-btn fp-bld-header-hide';
            const entry = { el, toggleBtn, caretEl, iconEl, labelEl, metaEl, hideBtn, sectionItems: item.sectionItems };
            hideBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              this._toggleBuildingSectionHidden(entry.sectionItems);
            });
            el.append(toggleBtn, hideBtn);
            return entry;
          }

          // Outer row wrapper
          const row = document.createElement('div');
          row.className = 'fp-bld-row';

          // Buy button (left)
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'kg-btn fp-bld-buy';
          btn.setAttribute('data-tt', '1');
          // batch 6: grouped rows show a shortened product title — the full
          // original name stays on the button for assistive tech (the hover
          // tooltip keeps it too). Static per row: set once at creation.
          btn.setAttribute('aria-label', item.def.name);

          const leftEl = document.createElement('span');
          leftEl.className = 'fp-bld-left';
          const iconEl = document.createElement('span');
          iconEl.className = 'fp-bld-icon hidden';
          iconEl.setAttribute('aria-hidden', 'true');
          const nameEl = document.createElement('span');
          nameEl.className = 'fp-bld-name';
          const smartMark = document.createElement('span');
          smartMark.className = 'text-amber fp-no-shrink';
          smartMark.style.fontSize = '10px';
          smartMark.textContent = ' *';
          const rateEl = document.createElement('span');
          rateEl.className = 'fp-dim-sub kg-mono fp-no-shrink';
          leftEl.append(iconEl, nameEl, smartMark, rateEl);

          const countEl = document.createElement('span');
          countEl.className = 'kg-mono text-muted fp-no-shrink';
          // Requester config label (v2 batch 2): owned requester rows show
          // '→ <Resource> (<target>)' right of the owned count. Hidden for
          // every other building (and for unconfigured requesters).
          const cfgEl = document.createElement('span');
          cfgEl.className = 'kg-mono fp-no-shrink text-amber';
          cfgEl.style.fontSize = '10.5px';
          btn.append(leftEl, countEl, cfgEl);
          btn.addEventListener('click', () => {
            const multArg = useBuyMultiplier ? this.buyMultiplier : 1;
            this._act(() => this.sim.buyBuilding(item.key, multArg));
          });

          // Shaded whole-button active slider (shown when count > 0 and machine can pause)
          const slider = document.createElement('div');
          slider.className = 'fp-slider-btn';
          slider.title = 'Click or drag horizontally to adjust active machines';

          const sliderFill = document.createElement('div');
          sliderFill.className = 'fp-slider-fill';
          const sliderLabel = document.createElement('span');
          sliderLabel.className = 'fp-slider-label kg-mono';
          slider.append(sliderFill, sliderLabel);

          let dragging = false;
          let moved = false;
          let startX = 0;
          const applyPointerRatio = (clientX) => {
            const ownedNow = this.sim.state.buildings[item.key] || 0;
            if (ownedNow <= 0) return;
            const rect = slider.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
            const target = Math.round(ratio * ownedNow);
            this._act(() => this.sim.setBuildingActive(item.key, target));
          };

          slider.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            dragging = true;
            moved = false;
            startX = e.clientX;
            if (slider.setPointerCapture) {
              try { slider.setPointerCapture(e.pointerId); } catch (_) {}
            }
            const ownedNow = this.sim.state.buildings[item.key] || 0;
            if (ownedNow > 1) applyPointerRatio(e.clientX);
          });

          slider.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            if (Math.abs(e.clientX - startX) >= 4) moved = true;
            const ownedNow = this.sim.state.buildings[item.key] || 0;
            if (ownedNow > 1 || moved) applyPointerRatio(e.clientX);
          });

          const endDrag = (e) => {
            if (!dragging) return;
            dragging = false;
            const ownedNow = this.sim.state.buildings[item.key] || 0;
            if (ownedNow === 1 && !moved) {
              const cur = this.sim.getActiveBuildingCount(item.key);
              this._act(() => this.sim.setBuildingActive(item.key, cur > 0 ? 0 : 1));
            }
          };
          slider.addEventListener('pointerup', endDrag);
          slider.addEventListener('pointercancel', () => { dragging = false; });

          // Config affordance for requester stations (v2 batch 2). There is no
          // existing buy-vs-configure precedent in building rows, so this small
          // trailing button follows the row's hide-toggle convention (same
          // fp-hide-btn chrome as the ×/＋ hide button) — buying stays on the
          // main button, configuring opens the modal. Shown only when owned
          // (def.role === 'requester' && count > 0).
          const cfgBtn = document.createElement('button');
          cfgBtn.type = 'button';
          cfgBtn.className = 'kg-link fp-hide-btn fp-bld-cfg';
          cfgBtn.textContent = '⚙';
          cfgBtn.title = 'Configure requester…';
          cfgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.openRequesterConfigModal(item.key);
          });

          const hideBtn = document.createElement('button');
          hideBtn.type = 'button';
          hideBtn.className = 'kg-link fp-hide-btn';
          hideBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._act(() => this.sim.toggleHideBuilding(item.key));
          });

          row.append(btn, slider, cfgBtn, hideBtn);

          return { el: row, btn, iconEl, nameEl, smartMark, rateEl, countEl, slider, sliderFill, sliderLabel, cfgBtn, cfgEl, hideBtn };
        },
        (entry, item) => {
          if (item.isHeader) {
            entry.sectionItems = item.sectionItems;
            this._setText(entry.labelEl, item.label);
            this._setText(entry.caretEl, item.collapsed ? '▸' : '▾');
            this._setText(entry.iconEl, item.icon);
            this._setHidden(entry.iconEl, !this.showBuildingIcons);
            entry.toggleBtn.setAttribute('aria-expanded', item.collapsed ? 'false' : 'true');
            const meta = [];
            meta.push(`${item.count} ${item.count === 1 ? 'item' : 'items'}`);
            if (item.hiddenCount > 0) meta.push(`${item.hiddenCount} hidden`);
            if (item.hint) meta.push(item.hint);
            this._setText(entry.metaEl, meta.join(' · '));
            this._setHidden(entry.hideBtn, !allowHide);
            this._setText(entry.hideBtn, item.allHidden ? '+' : '×');
            entry.hideBtn.title = item.allHidden ? 'Show section' : 'Hide section';
            entry.hideBtn.setAttribute('aria-label', entry.hideBtn.title);
            return;
          }

          // batch 6: grouped rows show the product ("Iron Gear") — the
          // machine family lives in the section header above. Non-family
          // rows keep the full name (item.title defaults to def.name).
          this._setText(entry.iconEl, item.icon);
          this._setHidden(entry.iconEl, !this.showBuildingIcons);
          this._setText(entry.nameEl, item.title);
          this._setHidden(entry.smartMark, !item.smart.usedSmart);
          this._setText(entry.countEl, `(${item.displayCount})`);
          this._setClass(entry.btn, 'kg-btn-disabled', !item.smart.ok);
          this._setClass(entry.el, 'fp-item-hidden', item.isHidden);

          let rateLabel = '';
          if (item.rates && item.rates.outputs.length > 0) {
            const multRate = item.active > 0 ? item.active : 1;
            rateLabel = `· ${this._formatRateShort(item.rates.outputs[0].perSec * multRate)}`;
          } else if (item.rates && item.rates.kwOut) {
            const kw = item.rates.kwOut * (item.active > 0 ? item.active : 1);
            rateLabel = `· ${kw >= 1000 ? (kw / 1000).toFixed(1) + ' MW' : kw + ' kW'}`;
          } else if (item.rates && item.rates.capBonus) {
            rateLabel = `· +${this._fmtCompact(item.rates.capBonus)} cap`;
          }
          this._setText(entry.rateEl, rateLabel);

          const showSlider = item.count > 0 && item.def.role !== 'storage';
          this._setHidden(entry.slider, !showSlider);
          if (showSlider) {
            const pct = Math.round((item.active / item.count) * 100);
            const wStr = `${pct}%`;
            if (entry.sliderFill.style.width !== wStr) entry.sliderFill.style.width = wStr;

            const tone = item.status ? item.status.tone : '';
            this._setClass(entry.slider, 'fp-slider-amber', tone === 'amber');
            this._setClass(entry.slider, 'fp-slider-red', tone === 'red');
            this._setClass(entry.slider, 'fp-slider-muted', tone === 'muted' || item.active === 0);

            const statusStr = item.status ? ` ${item.status.text}` : '';
            this._setText(entry.sliderLabel, `${item.active}/${item.count}${statusStr}`);
            this._setClass(entry.sliderLabel, 'text-red', tone === 'red');
            this._setClass(entry.sliderLabel, 'text-amber', tone === 'amber');
            this._setClass(entry.sliderLabel, 'text-muted', tone === 'muted' || item.active === 0);
            this._setClass(entry.sliderLabel, 'text-bright', !tone && item.active > 0);
          }

          // Requester station (v2 batch 2): owned rows get the ⚙ configure
          // affordance and show their live request config in the row label +
          // tooltip. All sim APIs are contract-null-guarded.
          let ttDesc = item.def.desc;
          if (item.def.role === 'requester') {
            const ownedReq = item.count > 0;
            this._setHidden(entry.cfgBtn, !ownedReq);
            const reqCfg = ownedReq ? this._getRequesterConfig(item.key) : null;
            // Shape guard: corrupt state (e.g. pre-migration saves) must never
            // leak garbage into the row label.
            const reqCfgOk = !!reqCfg &&
              typeof reqCfg.resource === 'string' &&
              Number.isFinite(reqCfg.target);
            this._setHidden(entry.cfgEl, !reqCfgOk);
            if (reqCfgOk) {
              const { RESOURCE_DEFS } = this.simApi;
              const resName = RESOURCE_DEFS[reqCfg.resource]
                ? RESOURCE_DEFS[reqCfg.resource].name
                : String(reqCfg.resource);
              this._setText(entry.cfgEl, `→ ${resName} (${reqCfg.target})`);
              ttDesc = `${item.def.desc} — Requesting ${resName} until ${reqCfg.target} in storage.`;
            }
          } else {
            this._setHidden(entry.cfgBtn, true);
            this._setHidden(entry.cfgEl, true);
          }

          this._setHidden(entry.hideBtn, !allowHide);
          if (allowHide) {
            this._setText(entry.hideBtn, item.isHidden ? '+' : '×');
            entry.hideBtn.title = item.isHidden ? 'Unhide machine' : 'Hide machine';
          }

          this._tooltipMap.set(entry.btn, {
            title: `${item.def.name} (${item.displayCount})`,
            desc: ttDesc,
            costs: item.cost,
            mult: item.mult,
            usedSmart: item.smart.usedSmart,
            showRaw: true,
            bKey: item.key
          });
        }
      );
    }

    // -----------------------------------------------------------------------
    // v2 batch 2: Requester station config helpers.
    // Contract APIs (sim.getRequesterConfig / st.requesterConfig) are
    // null-guarded throughout — sim.js may lag behind this UI revision.
    // -----------------------------------------------------------------------
    _getRequesterConfig(bKey) {
      try {
        if (typeof this.sim.getRequesterConfig === 'function') {
          const cfg = this.sim.getRequesterConfig(bKey);
          if (cfg && typeof cfg === 'object') return cfg;
        }
      } catch (_) { /* fall through to raw state */ }
      const st = this.sim.state;
      const raw = (st && st.requesterConfig) ? st.requesterConfig[bKey] : null;
      return (raw && typeof raw === 'object') ? raw : null;
    }

    // Producible resources = every recipe output key with a RESOURCE_DEFS
    // entry (RECIPES is exported by sim.js; guarded for mid-refactor safety).
    _getRequesterResourceOptions() {
      const { RECIPES, RESOURCE_DEFS } = this.simApi;
      const keys = [];
      const seen = new Set();
      if (RECIPES && typeof RECIPES === 'object') {
        for (const rec of Object.values(RECIPES)) {
          if (!rec || !rec.out || typeof rec.out !== 'object') continue;
          for (const k of Object.keys(rec.out)) {
            if (seen.has(k) || !RESOURCE_DEFS[k]) continue;
            seen.add(k);
            keys.push(k);
          }
        }
      }
      return keys;
    }

    _renderHandcraftTab(st) {
      const { POCKET_CRAFT_DEFS, RECIPES, SIM_CONFIG } = this.simApi;
      const items = POCKET_CRAFT_DEFS.filter(d => d.reqFn(st)).map(d => {
        const rec = RECIPES[d.key];
        const smart1 = this.sim.canAffordOrSmartCraft(rec.in, 1, true);
        return {
          key: d.key,
          label: d.label,
          rec,
          smart1,
          sec: (rec.ticks / SIM_CONFIG.tps).toFixed(1)
        };
      });

      this._reconcileList(
        this._el['pocket-craft-grid'],
        this._cache.pocket,
        items,
        (item) => {
          const row = document.createElement('div');
          row.className = 'fp-pocket-row';
          row.setAttribute('data-tt', '1');

          const mainBtn = document.createElement('button');
          mainBtn.type = 'button';
          mainBtn.className = 'fp-pocket-main';
          const titleSpan = document.createElement('span');
          const smartMark = document.createElement('span');
          smartMark.className = 'text-amber';
          smartMark.style.fontSize = '10px';
          smartMark.textContent = '*';
          const secSpan = document.createElement('span');
          secSpan.className = 'fp-dim-sub kg-mono';
          mainBtn.append(titleSpan, smartMark, secSpan);
          mainBtn.addEventListener('click', () => this._act(() => this.sim.enqueueHandcraft(item.key, 1)));

          const actions = document.createElement('div');
          actions.className = 'fp-pocket-actions kg-mono';
          const btn1 = document.createElement('button');
          btn1.type = 'button';
          btn1.className = 'kg-link';
          btn1.textContent = '+1';
          btn1.addEventListener('click', () => this._act(() => this.sim.enqueueHandcraft(item.key, 1)));

          const btn5 = document.createElement('button');
          btn5.type = 'button';
          btn5.className = 'kg-link';
          btn5.textContent = '+5';
          btn5.addEventListener('click', () => this._act(() => this.sim.enqueueHandcraft(item.key, 5)));

          const btn25 = document.createElement('button');
          btn25.type = 'button';
          btn25.className = 'kg-link';
          btn25.textContent = '+25';
          btn25.title = 'Click: +25  |  Shift+click: +100';
          btn25.addEventListener('click', (e) => this._act(() => this.sim.enqueueHandcraft(item.key, e.shiftKey ? 100 : 25)));

          actions.append(btn1, btn5, btn25);
          row.append(mainBtn, actions);
          return { el: row, titleSpan, smartMark, secSpan };
        },
        (entry, item) => {
          this._setText(entry.titleSpan, item.label);
          this._setHidden(entry.smartMark, !item.smart1.usedSmart);
          this._setText(entry.secSpan, `(${item.sec}s)`);
          this._setClass(entry.el, 'kg-btn-disabled', !item.smart1.ok);
          this._tooltipMap.set(entry.el, {
            title: item.label,
            desc: `Hand-crafts in ${item.sec}s.`,
            costs: item.rec.in,
            mult: 1,
            usedSmart: item.smart1.usedSmart,
            showRaw: true
          });
        }
      );
    }

    _renderScienceTab(st, tel, unlocks) {
      const { TECH_DEFS, INFINITE_TECH_DEFS } = this.simApi;
      this._setHidden(this._el['btn-cancel-research'], !st.activeResearch);
      this._setHidden(this._el['active-tech-stalled'], !(st.activeResearch && tel.researchStalled));

      let activePct = 0;
      if (!st.activeResearch) {
        this._setText(this._el['active-tech-name'], 'None');
        this._setText(this._el['active-tech-progress'], '0%');
      } else if (typeof st.activeResearch === 'string' && st.activeResearch.startsWith('inf:')) {
        const iKey = st.activeResearch.slice(4);
        const lvl = st.infiniteTech[iKey] || 0;
        const timeSec = 30 + lvl * 5;
        activePct = Math.min(100, Math.floor((st.researchProgressSec / timeSec) * 100));
        this._setText(this._el['active-tech-name'], `${INFINITE_TECH_DEFS[iKey]?.name || iKey} (Lvl ${lvl + 1})`);
        this._setText(this._el['active-tech-progress'], `${activePct}%`);
      } else {
        const tDef = TECH_DEFS[st.activeResearch];
        activePct = (tDef && tDef.timeSec > 0)
          ? Math.min(100, Math.floor((st.researchProgressSec / tDef.timeSec) * 100))
          : 0;
        this._setText(this._el['active-tech-name'], tDef ? tDef.name : String(st.activeResearch));
        this._setText(this._el['active-tech-progress'], `${activePct}%`);
      }
      const activeBarW = `${activePct}%`;
      if (this._el['active-tech-bar'].style.width !== activeBarW) {
        this._el['active-tech-bar'].style.width = activeBarW;
      }

      this._setHidden(this._el['research-queue-bar'], st.researchQueue.length === 0);
      const rqItems = st.researchQueue.map((token, idx) => ({
        key: `${idx}:${token}`,
        idx,
        label: typeof token === 'string' && token.startsWith('inf:')
          ? `${INFINITE_TECH_DEFS[token.slice(4)]?.name || token.slice(4)} ∞`
          : (TECH_DEFS[token] && TECH_DEFS[token].name) || String(token)
      }));
      this._reconcileList(
        this._el['research-queue-list'],
        this._cache.resQueue,
        rqItems,
        (item) => {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'fp-chip';
          chip.addEventListener('click', () => {
            this._act(() => this.sim.removeQueuedTech(chip._idx));
          });
          return { el: chip };
        },
        (entry, item) => {
          entry.el._idx = item.idx;
          this._setText(entry.el, `${item.idx + 1}. ${item.label} ×`);
        }
      );

      const techItems = this.sim.getUnlockedTechnologies().map(([key, def]) => ({
        key,
        def,
        isQueued: st.activeResearch === key || st.researchQueue.includes(key)
      }));

      this._reconcileList(
        this._el['tech-grid'],
        this._cache.techs,
        techItems,
        (item) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'kg-btn';
          btn.setAttribute('data-tt', '1');
          const nameEl = document.createElement('span');
          const timeEl = document.createElement('span');
          timeEl.className = 'kg-mono fp-muted-sub';
          btn.append(nameEl, timeEl);
          btn.addEventListener('click', () => this._act(() => this.sim.queueTech(item.key)));
          return { el: btn, nameEl, timeEl };
        },
        (entry, item) => {
          this._setText(entry.nameEl, item.def.name);
          this._setText(entry.timeEl, item.isQueued ? 'queued' : `${item.def.timeSec}s`);
          if (entry.el.disabled !== item.isQueued) entry.el.disabled = item.isQueued;
          this._setClass(entry.el, 'kg-btn-disabled', item.isQueued);
          this._tooltipMap.set(entry.el, {
            title: item.def.name,
            desc: item.def.desc,
            costs: item.def.packs,
            mult: 1,
            usedSmart: false
          });
        }
      );

      this._setHidden(this._el['infinite-tech-section'], !unlocks.showInfiniteTech);
      if (unlocks.showInfiniteTech) {
        const infItems = Object.entries(INFINITE_TECH_DEFS)
          .filter(([key, def]) => !def.reqTech || st.tech[def.reqTech])
          .map(([key, def]) => {
          const lvl = st.infiniteTech[key] || 0;
          const cost = this.sim.getInfiniteTechCost(key, lvl);
          const packsObj = Object.fromEntries(def.packs.map(p => [p, cost]));
          return { key, def, lvl, packsObj };
        });

        this._reconcileList(
          this._el['infinite-tech-grid'],
          this._cache.infTechs,
          infItems,
          (item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'kg-btn';
            btn.setAttribute('data-tt', '1');
            const nameEl = document.createElement('span');
            const lvlEl = document.createElement('span');
            lvlEl.className = 'kg-mono text-muted';
            btn.append(nameEl, lvlEl);
            btn.addEventListener('click', () => this._act(() => this.sim.queueInfiniteTech(item.key)));
            return { el: btn, nameEl, lvlEl };
          },
          (entry, item) => {
            this._setText(entry.nameEl, item.def.name);
            this._setText(entry.lvlEl, `(Lvl ${item.lvl})`);
            this._tooltipMap.set(entry.el, {
              title: `${item.def.name} (Lvl ${item.lvl})`,
              desc: item.def.desc,
              costs: item.packsObj,
              mult: 1,
              usedSmart: false
            });
          }
        );
      }
    }

    _renderLogisticsTab(st, tel) {
      const activeRadars = this.sim.getActiveBuildingCount('radar');
      const activeTrains = this.sim.getActiveBuildingCount('cargoTrain');
      const areaCost = this.sim.getRadarScanCost();
      this._setText(this._el['radar-scan-text'], `${st.radarScanProgress.toFixed(1)} / ${areaCost.toFixed(0)} (R=${st.sectorRadius})`);
      this._setText(this._el['radar-rate-text'], `${activeRadars}/${st.buildings.radar || 0} Radars (${(activeRadars * 1.5 * tel.powerSat).toFixed(1)} scan/s)`);

      // Train haulage (v2 batch 3): when rail lines exist, split active trains
      // into assigned / unassigned. The +25%/train ore-haul hint now applies to
      // the UNASSIGNED trains only (assigned ones haul via rail). All rail APIs
      // are contract-null-guarded — the text falls back to the exact legacy
      // format while the sim side hasn't landed or no lines exist.
      const split = this._getTrainSplit(st, activeTrains);
      const splitText = split ? ` · ${split.assigned} assigned / ${split.unassigned} unassigned` : '';
      const haulTrains = split ? split.unassigned : activeTrains;
      this._setText(
        this._el['train-rate-text'],
        `${activeTrains}/${st.buildings.cargoTrain || 0} Trains${splitText} (+${haulTrains * 25}% ore haul)`
      );

      // Update bus information display (guarded against missing elements / API gaps)
      const busSection = this._el['bus-info-section'];
      if (busSection) {
        const unlocks = this.sim.getUnlockState() || {};
        const showBus = !!unlocks.showBus;
        this._setHidden(busSection, !showBus);

        if (showBus) {
          // Null-guarded: bus throughput API may be absent mid sim.js refactor.
          const totalBusCap = typeof this.sim.getBusThroughputPerSec === 'function'
            ? (Number(this.sim.getBusThroughputPerSec()) || 0)
            : 0;
          const busUsed = (tel && tel.busThroughputUsed) || 0;
          const busUtil = totalBusCap > 0 ? Math.min(100, (busUsed / totalBusCap) * 100) : 0;

          // Sensible defaults: unlock-state values, falling back to raw sim state / BELT_TIERS
          const { BELT_TIERS } = this.simApi;
          const tierDef = BELT_TIERS ? BELT_TIERS[st.beltTier || 0] : null;
          const tierName = unlocks.beltTierName || (tierDef && tierDef.name) || 'Transport Belt';
          const laneCount = unlocks.busLaneCount || st.busLanes || 1;

          const laneEl = this._el['bus-lane-count'];
          if (laneEl) this._setText(laneEl, `${laneCount}x ${tierName}`);

          const thruEl = this._el['bus-throughput-text'];
          if (thruEl) {
            const throughputText = totalBusCap >= 1000
              ? `${(totalBusCap / 1000).toFixed(1)}k/s`
              : `${totalBusCap.toFixed(0)}/s`;
            this._setText(thruEl, `${throughputText} (${busUtil.toFixed(0)}%)`);
          }

          // Update utilization progress bar
          const bar = this._el['bus-util-bar'];
          if (bar) {
            const utilPercent = busUtil.toFixed(0);
            if (bar.style.width !== `${utilPercent}%`) {
              bar.style.width = `${utilPercent}%`;
            }
            // Color the progress bar based on utilization
            this._setClass(bar, 'fp-progress-amber', false);
            this._setClass(bar, 'fp-progress-green', false);
            this._setClass(bar, 'fp-progress-red', false);
            if (busUtil > 80) {
              this._setClass(bar, 'fp-progress-red', true);
            } else if (busUtil > 50) {
              this._setClass(bar, 'fp-progress-amber', true);
            } else {
              this._setClass(bar, 'fp-progress-green', true);
            }
          }
        }
      }

      // Rail network panel (v2 batch 3) — sits below the bus info section.
      this._renderRailSection(st);

      const unlockedLogistics = this.sim.getUnlockedBuildings('logistics');
      this._renderBuildingGrid(this._el['logistics-grid'], this._cache.logistics, unlockedLogistics, true, true, this._cache.logisticsHeaders);
    }

    // -----------------------------------------------------------------------
    // Rail Network (v2 batch 3) — contract-null-guarded throughout: every new
    // sim API (getMaxRailLines / getRailLines / createRailLine /
    // removeRailLine / setRailLineTrains / getAssignedTrains / st.railLines /
    // BUILDING_DEFS.trainDepot) may be absent while the sim side lands.
    // -----------------------------------------------------------------------

    /**
     * Normalized rail lines: [{ ore, trains, capacityPerSec, usedPerSec,
     * utilization, saturated }]. Source of truth is sim.getRailLines(); when
     * that hasn't landed we fall back to the contract state field st.railLines
     * (zeroed telemetry). Garbage entries (null / numbers / ore-less objects)
     * are filtered out so corrupt saves can never crash or leak text.
     */
    _getRailLinesSafe(st) {
      let raw = null;
      if (typeof this.sim.getRailLines === 'function') {
        try { raw = this.sim.getRailLines(); } catch (_) { raw = null; }
      }
      if (!Array.isArray(raw)) {
        const stLines = (st && Array.isArray(st.railLines)) ? st.railLines : [];
        raw = stLines.map((l) => ({
          ore: (l && typeof l === 'object') ? l.ore : undefined,
          trains: (l && typeof l === 'object') ? l.trains : undefined
        }));
      }
      const num = (v) => {
        const n = Number(v);
        return (Number.isFinite(n) && n >= 0) ? n : 0;
      };
      const out = [];
      for (const l of raw) {
        if (!l || typeof l !== 'object' || Array.isArray(l)) continue;
        if (typeof l.ore !== 'string' || !l.ore) continue;
        out.push({
          ore: l.ore,
          trains: Math.floor(num(l.trains)),
          capacityPerSec: num(l.capacityPerSec),
          usedPerSec: num(l.usedPerSec),
          utilization: num(l.utilization),
          saturated: !!l.saturated
        });
      }
      return out;
    }

    /**
     * Train split for the haulage readout (v2 batch 3). Returns null when no
     * rail lines exist (legacy behaviour: every train hauls ore, hint =
     * activeTrains × 25%). Otherwise { assigned, unassigned }: assigned comes
     * from sim.getAssignedTrains() — missing API falls back to the sum of the
     * normalized line trains, a throwing/garbage value falls back to 0 — and
     * is clamped to [0, activeTrains].
     * NOTE: the live sim may call getAssignedTrains internally during renders
     * (getBuildingRates → trainMult), so hostile-API variants of this helper
     * must be exercised directly, never through a hostile render shadow.
     */
    _getTrainSplit(st, activeTrains) {
      const lines = this._getRailLinesSafe(st);
      if (lines.length === 0) return null;
      let assigned = 0;
      if (typeof this.sim.getAssignedTrains === 'function') {
        try {
          const a = Number(this.sim.getAssignedTrains());
          if (Number.isFinite(a) && a >= 0) assigned = Math.floor(a);
        } catch (_) { assigned = 0; }
      } else {
        assigned = lines.reduce((s, l) => s + l.trains, 0);
      }
      assigned = Math.max(0, Math.min(assigned, activeTrains));
      return { assigned, unassigned: Math.max(0, activeTrains - assigned) };
    }

    /**
     * Max rail lines = active depot count (sim.getMaxRailLines). Fallback when
     * the API hasn't landed: owned trainDepot count (getActiveBuildingCount
     * can't be used — it returns 0 for unknown BUILDING_DEFS keys).
     */
    _getMaxRailLinesSafe(st) {
      let m = NaN;
      if (typeof this.sim.getMaxRailLines === 'function') {
        try { m = Number(this.sim.getMaxRailLines()); } catch (_) { m = NaN; }
      }
      if (!Number.isFinite(m) || m < 0) {
        m = (st && st.buildings && st.buildings.trainDepot) || 0;
      }
      return Math.max(0, Math.floor(m));
    }

    /**
     * Ore options for the Add Rail Line modal: resources that are BOTH
     * discovered (st.discovered) AND producible by a drill/edrill per
     * BUILDING_DEFS (role 'drill' | 'edrill' with an `ore` key). Deduped,
     * defs iteration order preserved. Read-only w.r.t. sim.js.
     */
    _getRailOreOptions(st) {
      const defs = this.simApi.BUILDING_DEFS || {};
      const discovered = (st && st.discovered) || {};
      const ores = [];
      for (const key of Object.keys(defs)) {
        const def = defs[key];
        if (!def || (def.role !== 'drill' && def.role !== 'edrill')) continue;
        const ore = def.ore;
        if (typeof ore !== 'string' || !ore) continue;
        if (!discovered[ore]) continue;
        if (!ores.includes(ore)) ores.push(ore);
      }
      return ores;
    }

    _renderRailSection(st) {
      const section = this._el['rail-section'];
      if (!section) return;

      // Visibility: shown once a depot is owned (so the Add button is always
      // reachable), or while leftover lines still exist (corrupt/legacy saves
      // — lets the player clean them up). Hidden on a fresh save with no
      // depots; hides again when the last depot AND last line are gone.
      const depotsOwned = (st.buildings && st.buildings.trainDepot) || 0;
      const lines = this._getRailLinesSafe(st);
      const showRail = depotsOwned > 0 || lines.length > 0;
      this._setHidden(section, !showRail);
      if (!showRail) return;

      const maxLines = this._getMaxRailLinesSafe(st);

      const countEl = this._el['rail-line-count'];
      if (countEl) this._setText(countEl, `${lines.length}/${maxLines}`);

      const emptyEl = this._el['rail-empty-msg'];
      if (emptyEl) this._setHidden(emptyEl, lines.length > 0);

      // Add button: enabled while under the depot cap (kg-btn-disabled is the
      // codebase's visual convention; .disabled adds the semantic state).
      const addBtn = this._el['btn-add-rail-line'];
      if (addBtn) {
        const canAdd = lines.length < maxLines;
        this._setClass(addBtn, 'kg-btn-disabled', !canAdd);
        if (addBtn.disabled !== !canAdd) addBtn.disabled = !canAdd;
        addBtn.title = canAdd
          ? 'Dedicate a train line to one ore'
          : (maxLines <= 0 ? 'Build and activate a Train Depot first' : 'All depot line slots are in use');
      }

      const listEl = this._el['rail-lines-list'];
      if (!listEl) return;

      const { RESOURCE_DEFS } = this.simApi;
      const items = lines.map((line, i) => ({ key: `ore:${line.ore}`, index: i, line }));

      this._reconcileList(
        listEl,
        this._cache.railLines,
        items,
        (item) => {
          const row = document.createElement('div');
          row.className = 'fp-rail-row';

          const oreEl = document.createElement('span');
          oreEl.className = 'fp-rail-ore kg-mono text-bright';

          // −/+ buttons read their line index from the data attribute at click
          // time (updateFn keeps it fresh), so row reuse across index shifts
          // after a removal can never fire with a stale index.
          const downBtn = document.createElement('button');
          downBtn.type = 'button';
          downBtn.className = 'kg-link fp-hide-btn';
          downBtn.textContent = '−';
          downBtn.title = 'Remove one train from this line';
          downBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = this._railIdxOf(downBtn);
            if (idx < 0) return;
            const live = this._getRailLinesSafe(this.sim.state);
            const cur = live[idx] ? live[idx].trains : 0;
            if (typeof this.sim.setRailLineTrains === 'function') {
              try { this.sim.setRailLineTrains(idx, Math.max(0, cur - 1)); }
              catch (_) { /* sim rejects — no-op */ }
            }
            this.render();
          });

          const countEl = document.createElement('span');
          countEl.className = 'fp-rail-count kg-mono text-bright';

          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'kg-link fp-hide-btn';
          upBtn.textContent = '+';
          upBtn.title = 'Add one train to this line';
          upBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = this._railIdxOf(upBtn);
            if (idx < 0) return;
            const live = this._getRailLinesSafe(this.sim.state);
            const cur = live[idx] ? live[idx].trains : 0;
            if (typeof this.sim.setRailLineTrains === 'function') {
              try { this.sim.setRailLineTrains(idx, cur + 1); }
              catch (_) { /* sim rejects — no-op */ }
            }
            this.render();
          });

          const rateEl = document.createElement('span');
          rateEl.className = 'fp-rail-rate kg-mono text-muted';

          const track = document.createElement('div');
          track.className = 'fp-progress-track fp-rail-bar';
          const bar = document.createElement('div');
          bar.className = 'fp-progress-fill fp-progress-green';
          bar.style.width = '0%';
          track.appendChild(bar);

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'kg-link fp-hide-btn fp-rail-remove';
          removeBtn.textContent = '×';
          removeBtn.title = 'Remove this rail line';
          removeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = this._railIdxOf(removeBtn);
            if (idx < 0) return;
            this.openRemoveRailLineModal(idx);
          });

          row.append(oreEl, downBtn, countEl, upBtn, rateEl, track, removeBtn);
          return { el: row, oreEl, downBtn, countEl, upBtn, rateEl, track, bar, removeBtn };
        },
        (entry, item) => {
          const line = item.line;
          this._setText(
            entry.oreEl,
            (RESOURCE_DEFS && RESOURCE_DEFS[line.ore] && RESOURCE_DEFS[line.ore].name) || line.ore
          );

          // Keep click-time indices fresh (reconcile may re-key rows on removal)
          const idxStr = String(item.index);
          if (entry.downBtn.getAttribute('data-rail-idx') !== idxStr) {
            entry.downBtn.setAttribute('data-rail-idx', idxStr);
            entry.upBtn.setAttribute('data-rail-idx', idxStr);
            entry.removeBtn.setAttribute('data-rail-idx', idxStr);
          }

          this._setText(entry.countEl, String(line.trains));

          // Utilization %: prefer capacity/used; fall back to the reported
          // utilization field (tolerating 0–1 fractions AND 0–100 percents).
          // Zero capacity / undefined utilization → 0%.
          const cap = line.capacityPerSec;
          const used = line.usedPerSec;
          let pct;
          if (cap > 0) {
            pct = Math.min(100, (used / cap) * 100);
          } else if (line.utilization > 0) {
            pct = Math.min(100, line.utilization <= 1.0001 ? line.utilization * 100 : line.utilization);
          } else {
            pct = 0;
          }
          if (!Number.isFinite(pct) || pct < 0) pct = 0;

          this._setText(
            entry.rateEl,
            `${cap.toFixed(1)}/s · ${used.toFixed(1)}/s (${pct.toFixed(0)}%)`
          );

          const wStr = `${pct.toFixed(1)}%`;
          if (entry.bar.style.width !== wStr) entry.bar.style.width = wStr;
          // Bus-bar color pattern: red > 80, amber > 50, else green. The
          // 'saturated' flag forces red regardless of the computed percent.
          const red = line.saturated || pct > 80;
          const amber = !red && pct > 50;
          this._setClass(entry.bar, 'fp-progress-red', red);
          this._setClass(entry.bar, 'fp-progress-amber', amber);
          this._setClass(entry.bar, 'fp-progress-green', !red && !amber);
        }
      );
    }

    /** Click-time line index from a rail button (−1 when missing/invalid). */
    _railIdxOf(btn) {
      const raw = btn.getAttribute('data-rail-idx');
      if (raw == null || raw === '') return -1;
      const idx = Number(raw);
      return Number.isInteger(idx) && idx >= 0 ? idx : -1;
    }

    openAddRailLineModal() {
      const st = this.sim.state;
      const { RESOURCE_DEFS } = this.simApi;
      const options = this._getRailOreOptions(st);
      const maxLines = this._getMaxRailLinesSafe(st);
      const lines = this._getRailLinesSafe(st);

      this._setText(this._el['modal-title'], 'Add Rail Line');
      const body = this._el['modal-body'];
      body.textContent = '';

      const help = document.createElement('p');
      help.className = 'text-muted';
      help.style.margin = '0';
      help.textContent = lines.length >= maxLines
        ? `All ${maxLines} depot ${maxLines === 1 ? 'slot' : 'slots'} are in use — build another Train Depot to extend the network.`
        : 'Dedicate trains to haul one ore by rail. Trains on a line stop contributing to general ore haulage.';
      body.appendChild(help);

      if (options.length === 0) {
        const none = document.createElement('div');
        none.className = 'text-muted';
        none.textContent = 'No drillable ore deposits discovered yet — scan sectors with Radar or build a drill first.';
        body.appendChild(none);
      }

      const oreRow = document.createElement('div');
      oreRow.className = 'fp-kv-row';
      const oreLbl = document.createElement('label');
      oreLbl.className = 'fp-kv-label';
      oreLbl.textContent = 'Ore:';
      const select = document.createElement('select');
      select.className = 'fp-select kg-mono';
      for (const k of options) {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = (RESOURCE_DEFS && RESOURCE_DEFS[k] && RESOURCE_DEFS[k].name) || k;
        select.appendChild(opt);
      }
      select.value = options[0] || '';
      oreRow.append(oreLbl, select);

      const errEl = document.createElement('div');
      errEl.className = 'fp-modal-err text-red';
      errEl.style.fontSize = '11px';
      this._setHidden(errEl, true);

      body.append(oreRow, errEl);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.className = 'kg-btn';
      createBtn.textContent = 'Create';
      if (options.length === 0) createBtn.disabled = true;
      createBtn.addEventListener('click', () => {
        const ore = select.value;
        const fail = (msg) => {
          this._setText(errEl, msg);
          this._setHidden(errEl, false);
        };
        if (!ore) { fail('Choose an ore to haul.'); return; }
        let ok = false;
        if (typeof this.sim.createRailLine === 'function') {
          try { ok = this.sim.createRailLine(ore) !== false; }
          catch (_) { ok = false; }
        }
        if (!ok) {
          fail(typeof this.sim.createRailLine === 'function'
            ? 'The depot rejected that rail line.'
            : 'Rail line API not available yet.');
          return;
        }
        this.closeModal();
        this.render();
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'kg-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.closeModal());

      foot.append(createBtn, cancelBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    openRemoveRailLineModal(index) {
      const st = this.sim.state;
      const lines = this._getRailLinesSafe(st);
      const line = lines[index];
      if (!line) return;
      const { RESOURCE_DEFS } = this.simApi;
      const oreName = (RESOURCE_DEFS && RESOURCE_DEFS[line.ore] && RESOURCE_DEFS[line.ore].name) || line.ore;

      // Destructive action → confirm modal (same pattern as reset/prestige).
      this._setText(this._el['modal-title'], 'Remove Rail Line');
      const body = this._el['modal-body'];
      body.textContent = '';

      const p = document.createElement('p');
      p.style.margin = '0';
      p.textContent = `Remove the ${oreName} rail line? Its ${line.trains} train${line.trains === 1 ? '' : 's'} will return to general haulage.`;
      body.appendChild(p);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'kg-btn kg-btn-danger';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => {
        if (typeof this.sim.removeRailLine === 'function') {
          try { this.sim.removeRailLine(index); }
          catch (_) { /* sim rejects — leave state untouched */ }
        }
        this.closeModal();
        this.render();
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'kg-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.closeModal());

      foot.append(removeBtn, cancelBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    _renderDefenseTab(st, tel) {
      const evoTier = st.evolution >= 0.9
        ? 'Behemoth Biters'
        : st.evolution >= 0.5
          ? 'Big Biters & Spitters'
          : st.evolution >= 0.2
            ? 'Medium Biters'
            : 'Small Biters';

      const activeGun = this.sim.getActiveBuildingCount('gunTurret');
      const activeLaser = this.sim.getActiveBuildingCount('laserTurret');
      this._setText(this._el['def-evo-val'], `${(st.evolution * 100).toFixed(3)}% (${evoTier})`);

      // v2 batch 5: difficulty row + evolution chip (contract-null-guarded —
      // the whole row hides while the sim difficulty API is absent)
      this._renderDifficulty(st);
      // Scrubber telemetry is null-guarded (tel.scrubbedPerMin may be undefined until sim.js updates land)
      const scrubbed = (tel && tel.scrubbedPerMin) || 0;
      const scrubSuffix = scrubbed > 0 ? ` · Scrubbed ${scrubbed.toFixed(1)}/m` : '';
      this._setText(this._el['def-wave-val'], `${tel.pollutionPerMin.toFixed(1)}/m${scrubSuffix} · Wave ${Math.floor(st.waveProgress)}%`);
      this._setText(
        this._el['def-turret-val'],
        `${activeGun}/${st.buildings.gunTurret || 0} Gun Turrets · ${activeLaser}/${st.buildings.laserTurret || 0} Laser Turrets`
      );

      // Artillery turrets (Military 2) + cannon shell stock
      const activeArtillery = this.sim.getActiveBuildingCount('artilleryTurret');
      const ownedArtillery = st.buildings.artilleryTurret || 0;
      const showArtillery = ownedArtillery > 0 || !!st.tech.military2;
      this._setHidden(this._el['def-artillery-section'], !showArtillery);
      if (showArtillery) {
        this._setText(this._el['def-artillery-val'], `${activeArtillery}/${ownedArtillery} Artillery Turrets`);
      }

      const showShells = ownedArtillery > 0;
      this._setHidden(this._el['def-shell-row'], !showShells);
      if (showShells) {
        const shells = Math.floor(st.resources.cannonShell || 0);
        const shellCap = this.sim.getStorageCap('cannonShell');
        this._setText(this._el['def-shell-val'], `${shells} / ${shellCap}`);
        this._setClass(this._el['def-shell-val'], 'text-red', shells <= 0);
        this._setClass(this._el['def-shell-val'], 'text-amber', shells > 0);
      }

      // Fortifications: wall integrity & biter nests.
      // Every new sim field/method is null-guarded so the UI never crashes
      // regardless of whether the concurrent sim.js updates have landed.
      const wallsSection = this._el['def-walls-section'];
      if (wallsSection) {
        const ownedStoneWall = (st.buildings && st.buildings.stoneWall) || 0;
        const ownedSteelWall = (st.buildings && st.buildings.steelWall) || 0;
        const wallHP = st.wallHP || 0;
        const showWalls = ownedStoneWall > 0 || ownedSteelWall > 0 || wallHP > 0;
        this._setHidden(wallsSection, !showWalls);

        if (showWalls) {
          const capacity = typeof this.sim.getWallCapacity === 'function'
            ? (Number(this.sim.getWallCapacity()) || 0)
            : 0;
          const hp = Math.max(0, Math.round(wallHP));
          const pct = capacity > 0 ? Math.min(100, (hp / capacity) * 100) : 0;

          const wallValEl = this._el['def-wall-val'];
          if (wallValEl) {
            this._setText(wallValEl, `${hp} / ${capacity}`);
            this._setClass(wallValEl, 'text-red', hp <= 0);
            this._setClass(wallValEl, 'text-amber', hp > 0 && pct < 50);
            this._setClass(wallValEl, 'text-green', hp > 0 && pct >= 50);
          }

          const wallBarEl = this._el['def-wall-bar'];
          if (wallBarEl) {
            const widthStr = `${pct.toFixed(1)}%`;
            if (wallBarEl.style.width !== widthStr) wallBarEl.style.width = widthStr;
            this._setClass(wallBarEl, 'fp-progress-red', pct <= 0);
            this._setClass(wallBarEl, 'fp-progress-amber', pct > 0 && pct < 50);
            this._setClass(wallBarEl, 'fp-progress-green', pct >= 50);
          }

          const nestValEl = this._el['def-nest-val'];
          if (nestValEl) {
            const nests = st.nests || 0;
            this._setText(nestValEl, `${nests} active`);
            this._setClass(nestValEl, 'text-amber', nests > 4);
          }
        }
      }

      // Update belt damage display. Mirrors the top-bar condition: show the
      // section whenever damage exists (including legacy saves where only the
      // `damaged` flag is set), so the repair button never dangles alone.
      const damageLevel = st.damageLevel || 0;
      const isDamaged = damageLevel > 0 || !!st.damaged;
      const integrity = Math.max(0, Math.min(100, 100 - damageLevel));

      this._setHidden(this._el['belt-damage-section'], !isDamaged);
      if (isDamaged) {
        this._setText(this._el['belt-damage-val'], `${integrity}%`);
        const bar = this._el['belt-damage-bar'];
        if (bar.style.width !== `${integrity}%`) {
          bar.style.width = `${integrity}%`;
        }
        // Color the damage bar
        this._setClass(bar, 'fp-progress-green', integrity > 50);
        this._setClass(bar, 'fp-progress-amber', integrity > 25 && integrity <= 50);
        this._setClass(bar, 'fp-progress-red', integrity <= 25);
      }
      
      this._setHidden(this._el['btn-repair-wrap'], !isDamaged);

      // Dynamic wall repair cost (v2 batch 2 contract: sim.getWallRepairCost()
      // replaces the flat 50). Falls back to the legacy 50 when the method
      // hasn't landed or returns garbage. No affordability dimming: the
      // existing button never had it (sim.repairWalls validates and no-ops).
      const wallRepairBtn = this._el['btn-wall-repair'];
      if (wallRepairBtn) {
        let wallCost = 50;
        if (typeof this.sim.getWallRepairCost === 'function') {
          try {
            const c = Number(this.sim.getWallRepairCost());
            if (Number.isFinite(c) && c > 0) wallCost = Math.round(c);
          } catch (_) { /* keep fallback 50 */ }
        }
        this._setText(wallRepairBtn, `Repair Walls (${wallCost} Steel Plates)`);
      }

      const unlockedDefense = this.sim.getUnlockedBuildings('defense');
      this._renderBuildingGrid(this._el['defense-grid'], this._cache.defense, unlockedDefense, true, true, this._cache.defenseHeaders);
    }

    _renderSpaceTab(st) {
      const activeHubs = (st.buildings.spacePlatformHub || 0);
      this._setText(this._el['space-rockets'], st.rocketsLaunched || 0);
      const hubStatus = activeHubs > 0
        ? `Deployed — ${activeHubs} hub(s) live`
        : 'Not deployed — build a Space Platform Hub';
      this._setText(this._el['space-platform-status'], hubStatus);

      this._renderPrestige(st);

      const unlockedSpace = this.sim.getUnlockedBuildings('space');
      this._renderBuildingGrid(this._el['space-grid'], this._cache.space, unlockedSpace, true, true, this._cache.spaceHeaders);
    }

    // -----------------------------------------------------------------------
    // v2: Achievements & Prestige
    // Every sim API below is contract-based and null-guarded (typeof checks +
    // try/catch) because sim.js may lag behind or reject malformed state.
    // -----------------------------------------------------------------------
    _getAchievementList() {
      try {
        if (typeof this.sim.getAchievementList !== 'function') return null;
        const list = this.sim.getAchievementList();
        return Array.isArray(list) ? list : null;
      } catch (_) {
        return null;
      }
    }

    _renderAchievementsButton() {
      const btn = this._el['btn-achievements'];
      if (!btn) return;
      const list = this._getAchievementList();
      if (!list) {
        // API not available yet — keep the button hidden instead of showing garbage
        this._setHidden(btn, true);
        return;
      }
      let earned = 0;
      for (const a of list) if (a && a.earned) earned++;
      this._setHidden(btn, false);
      this._setText(btn, `🏆 ${earned}/${list.length}`);
    }

    _renderPrestige(st) {
      const section = this._el['prestige-section'];
      if (!section) return;

      // Hide-safe when the prestige API hasn't landed in sim.js yet
      const hasApi = typeof this.sim.canPrestige === 'function' &&
        typeof this.sim.prestigePointsAvailable === 'function';
      this._setHidden(section, !hasApi);
      if (!hasApi) return;

      const points = Math.max(0, Math.floor(Number(st.prestigePoints) || 0));
      const count = Math.max(0, Math.floor(Number(st.prestigeCount) || 0));

      let mult = 1;
      if (typeof this.sim.getProductionMult === 'function') {
        try {
          const m = Number(this.sim.getProductionMult());
          if (Number.isFinite(m) && m > 0) mult = m;
        } catch (_) { /* keep base 1.0 */ }
      }

      let avail = 0;
      try {
        const a = Number(this.sim.prestigePointsAvailable());
        if (Number.isFinite(a) && a > 0) avail = Math.floor(a);
      } catch (_) { avail = 0; }

      this._setText(this._el['prestige-points'], String(points));
      this._setText(this._el['prestige-mult'], `+${Math.round((mult - 1) * 100)}%`);
      this._setText(this._el['prestige-avail'], `+${avail}`);

      const countRow = this._el['prestige-count-row'];
      if (countRow) {
        this._setHidden(countRow, count <= 0);
        this._setText(this._el['prestige-count'], String(count));
      }

      const btn = this._el['btn-prestige'];
      if (btn) {
        let can = false;
        try { can = !!this.sim.canPrestige(); } catch (_) { can = false; }
        if (btn.disabled !== !can) btn.disabled = !can;
        this._setClass(btn, 'kg-btn-disabled', !can);
        btn.title = can
          ? `Reset your factory for +${avail} permanent point(s), +10% production each. Achievements kept.`
          : 'Requires: 1 rocket launched + 1 prestige point';
      }
    }

    // -----------------------------------------------------------------------
    // v2 batch 5: difficulty selector (Defense tab).
    // Contract: st.difficulty ('normal'|'expert'|'nightmare'), sim.setDifficulty
    // (key) -> bool, sim.getDifficultyInfo() -> { key, name, desc, evoMult,
    // waveMult }, exported DIFFICULTY_DEFS constant. sim.js may lag: every
    // access is null-guarded and the row hides entirely without the API.
    // -----------------------------------------------------------------------

    /** Finite number or fallback. */
    _numOr(v, dflt) {
      const n = Number(v);
      return Number.isFinite(n) ? n : dflt;
    }

    /** Current difficulty info object, or null when the sim API is absent. */
    _getDifficultyInfo() {
      try {
        if (typeof this.sim.getDifficultyInfo === 'function') {
          const info = this.sim.getDifficultyInfo();
          if (info && typeof info === 'object' && typeof info.key === 'string' && info.key) return info;
        }
      } catch (_) { /* fall through */ }
      return null;
    }

    /** Active difficulty key: state field first, info object second. */
    _currentDifficultyKey() {
      const st = this.sim.state;
      const k = st ? st.difficulty : null;
      if (typeof k === 'string' && k) return k;
      const info = this._getDifficultyInfo();
      return info ? info.key : 'normal';
    }

    /**
     * Tier list for the modal: [{ key, name, desc, evoMult, waveMult }].
     * Source of truth is the exported DIFFICULTY_DEFS (object or array);
     * falls back to the three contract keys (current tier enriched from
     * getDifficultyInfo) so the modal always lists a full, valid tier set.
     */
    _getDifficultyTiers() {
      const defs = this.simApi ? this.simApi.DIFFICULTY_DEFS : null;
      const byKey = {};
      if (defs && typeof defs === 'object') {
        const list = Array.isArray(defs)
          ? defs
          : Object.entries(defs).map(([k, v]) => {
              if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
              return (typeof v.key === 'string' && v.key) ? v : Object.assign({ key: k }, v);
            });
        for (const def of list) {
          if (!def || typeof def !== 'object') continue;
          const key = (typeof def.key === 'string' && def.key) ? def.key : null;
          if (key) byKey[key] = def;
        }
      }

      const current = this._getDifficultyInfo();
      const tiers = [];
      const seen = new Set();
      const pushTier = (key, def) => {
        if (!key || seen.has(key)) return;
        seen.add(key);
        const d = (def && typeof def === 'object') ? def : {};
        const isCur = !!current && key === current.key;
        const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
        tiers.push({
          key,
          name: (typeof d.name === 'string' && d.name)
            ? d.name
            : (isCur && typeof current.name === 'string' && current.name) ? current.name : cap(key),
          desc: (typeof d.desc === 'string')
            ? d.desc
            : (isCur && typeof current.desc === 'string') ? current.desc : '',
          evoMult: this._numOr(d.evoMult != null ? d.evoMult : (isCur ? current.evoMult : NaN), 1),
          waveMult: this._numOr(d.waveMult != null ? d.waveMult : (isCur ? current.waveMult : NaN), 1)
        });
      };
      // Contract order first; any extra keys sim defines follow.
      pushTier('normal', byKey.normal);
      pushTier('expert', byKey.expert);
      pushTier('nightmare', byKey.nightmare);
      for (const key of Object.keys(byKey)) pushTier(key, byKey[key]);
      return tiers;
    }

    /**
     * Difficulty row + evolution chip (called from _renderDefenseTab). The row
     * hides entirely while the sim API is missing; the chip next to the
     * evolution display shows only for non-normal tiers (amber/red).
     */
    _renderDifficulty(st) {
      const row = this._el['def-difficulty-row'];
      const chip = this._el['def-diff-chip'];
      if (!row && !chip) return;

      const info = this._getDifficultyInfo();
      if (!info) {
        this._setHidden(row, true);
        this._setHidden(chip, true);
        return;
      }

      const name = (typeof info.name === 'string' && info.name) ? info.name : info.key;

      if (row) {
        this._setHidden(row, false);
        const valEl = this._el['def-difficulty-val'];
        if (valEl) {
          this._setText(valEl, name);
          // normal = green/muted, expert = amber, nightmare = red
          this._setClass(valEl, 'text-green', info.key === 'normal');
          this._setClass(valEl, 'text-amber', info.key === 'expert');
          this._setClass(valEl, 'text-red', info.key === 'nightmare');
        }
      }

      if (chip) {
        const show = info.key !== 'normal';
        this._setHidden(chip, !show);
        if (show) {
          this._setText(chip, name);
          this._setClass(chip, 'text-amber', info.key === 'expert');
          this._setClass(chip, 'text-red', info.key === 'nightmare');
          this._setClass(chip, 'text-green', false);
        }
      }
    }

    /** Difficulty modal: radio-style tier list + immediate-pressure warning. */
    openDifficultyModal() {
      const info = this._getDifficultyInfo();
      if (!info) return; // row is hidden without the API — nothing to open

      const tiers = this._getDifficultyTiers();
      let selected = this._currentDifficultyKey();
      if (!tiers.some(t => t.key === selected)) selected = tiers.length ? tiers[0].key : selected;

      this._setText(this._el['modal-title'], 'Difficulty');
      const body = this._el['modal-body'];
      body.textContent = '';

      const help = document.createElement('p');
      help.className = 'text-muted';
      help.style.margin = '0';
      help.textContent = 'Choose the biter pressure tier for this run. You can change it at any time.';
      body.appendChild(help);

      const radios = [];
      for (const tier of tiers) {
        const label = document.createElement('label');
        label.className = 'fp-diff-opt' + (tier.key === selected ? ' fp-diff-opt-selected' : '');

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'fp-difficulty';
        radio.value = tier.key;
        radio.checked = tier.key === selected;
        radio._optEl = label;
        radio.addEventListener('change', () => {
          selected = radio.value;
          for (const r of radios) {
            const isSel = r.value === selected;
            if (r.checked !== isSel) r.checked = isSel;
            if (r._optEl) this._setClass(r._optEl, 'fp-diff-opt-selected', isSel);
          }
        });

        const nameEl = document.createElement('span');
        nameEl.className = 'fp-diff-opt-name';
        this._setClass(nameEl, 'text-green', tier.key === 'normal');
        this._setClass(nameEl, 'text-amber', tier.key === 'expert');
        this._setClass(nameEl, 'text-red', tier.key === 'nightmare');
        this._setClass(nameEl, 'text-main', tier.key !== 'normal' && tier.key !== 'expert' && tier.key !== 'nightmare');
        nameEl.textContent = tier.name;

        const metaEl = document.createElement('span');
        metaEl.className = 'fp-diff-opt-meta kg-mono';
        metaEl.textContent = `evo ×${tier.evoMult} · waves ×${tier.waveMult}`;

        const descEl = document.createElement('span');
        descEl.className = 'fp-diff-opt-desc text-muted';
        descEl.textContent = tier.desc;

        label.append(radio, nameEl, metaEl, descEl);
        body.appendChild(label);
        radios.push(radio);
      }

      const warn = document.createElement('div');
      warn.className = 'fp-diff-warn text-amber';
      warn.textContent = '⚠ Changing difficulty affects biter pressure immediately.';
      body.appendChild(warn);

      const errEl = document.createElement('div');
      errEl.className = 'fp-modal-err text-red';
      errEl.style.fontSize = '11px';
      this._setHidden(errEl, true);
      body.appendChild(errEl);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'kg-btn';
      applyBtn.textContent = 'Apply';
      applyBtn.addEventListener('click', () => {
        const fail = (msg) => {
          this._setText(errEl, msg);
          this._setHidden(errEl, false);
        };
        if (typeof this.sim.setDifficulty !== 'function') {
          fail('Difficulty API not available yet.');
          return;
        }
        let ok = false;
        try { ok = this.sim.setDifficulty(selected) === true; }
        catch (_) { ok = false; }
        if (!ok) {
          fail('The simulation rejected that difficulty.');
          return;
        }
        this.closeModal();
        this.render();
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'kg-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.closeModal());

      foot.append(applyBtn, cancelBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    // -----------------------------------------------------------------------
    // v2 batch 5: production sparkline graphs (UI-only — no sim changes).
    // Ring-buffer sampler + tiny canvas renderer. Every telemetry read and
    // canvas API is null-guarded; a failed context hides that graph for good.
    // -----------------------------------------------------------------------

    /**
     * Push one ring-buffer sample every ~1 sim-second. sim.js exposes no tick
     * counter, so cadence is tracked with a render counter: render() runs at
     * ~10 Hz (main.js UI_SYNC_INTERVAL_SEC), hence GRAPH_SAMPLE_RENDERS renders
     * ≈ 1 sim-second at 1x. Samples are capped at GRAPH_MAX_SAMPLES (300 ≈ 5
     * minutes at 1/s). All telemetry reads are contract-null-guarded.
     */
    _sampleGraphs(st, tel) {
      this._graphRenderCount++;
      if (this._graphRenderCount % GRAPH_SAMPLE_RENDERS !== 0) return;

      const t = (tel && typeof tel === 'object') ? tel : {};
      // Contract samples tel.evolution*100; fall back to st.evolution while the
      // sim side hasn't landed the telemetry field (both are null-guarded).
      const evoRaw = Number.isFinite(Number(t.evolution)) ? Number(t.evolution)
        : (st && Number.isFinite(Number(st.evolution))) ? Number(st.evolution) : 0;
      const sample = {
        spm: Math.max(0, this._numOr(t.spm, 0)),
        kwProduced: Math.max(0, this._numOr(t.kwProduced, 0)),
        kwDemand: Math.max(0, this._numOr(t.kwDemand, 0)),
        pollution: Math.max(0, this._numOr(t.pollutionPerMin, 0)),
        evolution: Math.max(0, evoRaw * 100)
      };
      this._graphSamples.push(sample);
      if (this._graphSamples.length > GRAPH_MAX_SAMPLES) {
        this._graphSamples.splice(0, this._graphSamples.length - GRAPH_MAX_SAMPLES);
      }
    }

    /** Clear the ring buffer (save wipe / prestige reset). Safe any time. */
    clearGraphHistory() {
      this._graphSamples.length = 0;
      this._graphRenderCount = 0;
    }

    /** Draw sparklines for the VISIBLE tab only (cheap by design). */
    _renderGraphs() {
      if (this.activeTab === 'science') {
        this._drawSparkline('graph-spm', 'spm-graph-wrap', [
          { key: 'spm', color: GRAPH_COLORS.spm, fill: GRAPH_FILLS.spm }
        ]);
      } else if (this.activeTab === 'factory') {
        this._drawSparkline('graph-power', 'power-graph-wrap', [
          { key: 'kwProduced', color: GRAPH_COLORS.kwProduced, fill: GRAPH_FILLS.kwProduced },
          { key: 'kwDemand', color: GRAPH_COLORS.kwDemand, fill: null }
        ]);
      } else if (this.activeTab === 'defense') {
        this._drawSparkline('graph-pollution', 'pollution-graph-wrap', [
          { key: 'pollution', color: GRAPH_COLORS.pollution, fill: GRAPH_FILLS.pollution }
        ]);
      }
    }

    /** Cached 2d context for a canvas; `false` when acquisition failed. */
    _getGraphCtx(canvasId) {
      if (canvasId in this._graphCtx) return this._graphCtx[canvasId];
      const cv = this._el[canvasId];
      let ctx = false;
      try {
        if (cv && typeof cv.getContext === 'function') ctx = cv.getContext('2d') || false;
      } catch (_) { ctx = false; }
      // Require the full polyline API surface — a hostile/partial stub counts
      // as failure so the graph hides instead of crashing mid-draw.
      if (!ctx || typeof ctx.clearRect !== 'function' || typeof ctx.beginPath !== 'function' ||
          typeof ctx.moveTo !== 'function' || typeof ctx.lineTo !== 'function' ||
          typeof ctx.stroke !== 'function') {
        ctx = false;
      }
      this._graphCtx[canvasId] = ctx;
      return ctx;
    }

    /**
     * Draw one (or two) series into a small canvas: polyline + subtle fill,
     * devicePixelRatio-aware, auto-scaled to the window min/max with a zero
     * baseline floor. Zero-variance windows draw a flat line at mid-height;
     * a failed context hides the wrap permanently (no crash, no flapping).
     */
    _drawSparkline(canvasId, wrapId, series) {
      const cv = this._el[canvasId];
      const wrap = this._el[wrapId];
      if (!cv || !wrap) return;
      if (this._graphFailed.has(canvasId)) return;
      if (wrap.classList.contains('hidden')) return;
      // Tab view hidden → skip drawing (e.g. switched away mid-frame)
      const viewId = GRAPH_VIEW_OF[wrapId];
      const view = viewId ? this._el[viewId] : null;
      if (view && view.classList.contains('hidden')) return;

      const ctx = this._getGraphCtx(canvasId);
      if (!ctx) {
        this._graphFailed.add(canvasId);
        this._setHidden(wrap, true);
        return;
      }

      const cssW = this._graphCssSize(cv, 'width', GRAPH_W);
      const cssH = this._graphCssSize(cv, 'height', GRAPH_H);
      const dpr = (typeof window !== 'undefined' && Number(window.devicePixelRatio) > 0)
        ? Number(window.devicePixelRatio) : 1;
      const bw = Math.max(1, Math.round(cssW * dpr));
      const bh = Math.max(1, Math.round(cssH * dpr));
      if (cv.width !== bw) cv.width = bw;
      if (cv.height !== bh) cv.height = bh;
      if (cv.style) {
        if (cv.style.width !== cssW + 'px') cv.style.width = cssW + 'px';
        if (cv.style.height !== cssH + 'px') cv.style.height = cssH + 'px';
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, bw, bh);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const samples = this._graphSamples;
      const n = samples.length;
      if (n === 0) return; // cleared canvas only — nothing sampled yet

      const padX = 1, padTop = 2, padBottom = 2;
      const plotW = Math.max(1, cssW - padX * 2);
      const plotH = Math.max(1, cssH - padTop - padBottom);

      for (const s of series) {
        const vals = new Array(n);
        let vmin = Infinity, vmax = -Infinity;
        for (let i = 0; i < n; i++) {
          const v = Math.max(0, this._numOr(samples[i][s.key], 0));
          vals[i] = v;
          if (v < vmin) vmin = v;
          if (v > vmax) vmax = v;
        }

        ctx.beginPath();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 1;

        if (vmax === vmin) {
          // Zero-variance window (all-equal values, single sample included)
          // → flat line at mid-height (never divides by a zero span)
          const midY = padTop + plotH / 2;
          ctx.moveTo(padX, midY);
          ctx.lineTo(padX + plotW, midY);
          ctx.stroke();
          continue;
        }

        // Auto-scale to the window max with a zero baseline floor (production
        // stats are never negative) + small headroom above the peak.
        const range = vmax * 1.1 || 1;
        const xAt = (i) => padX + (i / (n - 1)) * plotW;
        const yAt = (v) => padTop + plotH - (v / range) * plotH;

        ctx.moveTo(xAt(0), yAt(vals[0]));
        for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(vals[i]));
        ctx.stroke();

        if (s.fill) {
          ctx.lineTo(xAt(n - 1), padTop + plotH);
          ctx.lineTo(xAt(0), padTop + plotH);
          ctx.closePath();
          ctx.fillStyle = s.fill;
          ctx.fill();
        }
      }
    }

    /** CSS-px canvas dimension from the width/height attribute (fallback: default). */
    _graphCssSize(cv, attr, dflt) {
      let v = NaN;
      if (cv.getAttribute) v = Number(cv.getAttribute(attr));
      if (!Number.isFinite(v) || v <= 0) v = dflt;
      return v;
    }

    // -----------------------------------------------------------------------
    // v2 batch 4: accumulator grid storage + milestone toasts.
    // Every new sim API (getAccumulatorCapacity / tel.storedEnergy* /
    // tel.energyStoragePct / st.protocolComplete) is contract-null-guarded —
    // sim.js may land these mid-session, so every read degrades gracefully.
    // -----------------------------------------------------------------------

    /**
     * Total accumulator capacity in kJ. Prefers sim.getAccumulatorCapacity()
     * (contract: 0 when none); falls back to tel.storedEnergyCapacity when
     * the API is absent, throws, or returns garbage. Never negative/NaN.
     */
    _getAccumulatorCapacitySafe(tel) {
      let cap = NaN;
      if (typeof this.sim.getAccumulatorCapacity === 'function') {
        try { cap = Number(this.sim.getAccumulatorCapacity()); } catch (_) { cap = NaN; }
      }
      if (!Number.isFinite(cap) || cap < 0) {
        cap = (tel && Number.isFinite(tel.storedEnergyCapacity)) ? Math.max(0, tel.storedEnergyCapacity) : 0;
      }
      return Math.max(0, cap);
    }

    /**
     * Currently-earned achievements as Map<id, {id, name, desc}>. Source of
     * truth is sim.getAchievementList() (name/desc included); falls back to
     * the raw st.achievements timestamp map when that API is unavailable.
     */
    _getEarnedAchievementMap(st) {
      const map = new Map();
      const list = this._getAchievementList();
      if (list) {
        for (const a of list) {
          if (a && a.earned && typeof a.id === 'string' && a.id) map.set(a.id, a);
        }
        return map;
      }
      const ach = (st && st.achievements && typeof st.achievements === 'object') ? st.achievements : {};
      for (const k of Object.keys(ach)) {
        if (ach[k]) map.set(k, { id: k, name: k, desc: '' });
      }
      return map;
    }

    /**
     * Achievement toast watcher (called every render). Diffs the earned-id
     * set against the remembered set; ids new since the last check toast.
     * The first call only seeds (loaded saves / first boot are silent), and
     * a prestige reset that preserves achievements yields no new ids — so
     * it never re-toasts preserved unlocks.
     */
    _watchAchievementToasts(st) {
      const current = this._getEarnedAchievementMap(st);
      if (this._achSeen === null) {
        this._achSeen = new Set(current.keys());
        return;
      }
      for (const [id, ach] of current) {
        if (this._achSeen.has(id)) continue;
        this._achSeen.add(id);
        this._pushToast({
          title: `🏆 ${ach.name || id}`,
          desc: (ach.desc && typeof ach.desc === 'string') ? ach.desc : '',
          duration: TOAST_DURATION_MS
        });
      }
    }

    /**
     * Protocol-complete watcher: celebrates the mid-session flip of
     * st.protocolComplete with a gold-toned banner. Seeded on first render
     * (an already-complete loaded save stays silent); re-arms when the flag
     * drops (wipe) so re-completion can celebrate again. The +5% production
     * bonus itself lives inside sim.getProductionMult() — the prestige
     * panel renders it via that API, so no separate UI math is needed.
     */
    _watchProtocolToast(st) {
      const done = !!(st && st.protocolComplete);
      if (this._protocolSeen === null) {
        this._protocolSeen = done;
        return;
      }
      if (done && !this._protocolSeen) {
        this._protocolSeen = true;
        this._pushToast({
          title: 'THE PROTOCOL IS COMPLETE — +5% permanent production.',
          gold: true,
          duration: PROTOCOL_TOAST_DURATION_MS
        });
      } else if (!done) {
        this._protocolSeen = false;
      }
    }

    /** Queue or show a toast. Overflow beyond TOAST_MAX_VISIBLE queues. */
    _pushToast(opts) {
      if (!this._el['toast-stack'] || !opts || !opts.title) return;
      if (this._toasts.length >= TOAST_MAX_VISIBLE) {
        this._toastQueue.push(opts);
        return;
      }
      this._spawnToast(opts);
    }

    _spawnToast(opts) {
      const stack = this._el['toast-stack'];
      if (!stack) return;
      const id = ++this._toastSeq;

      const el = document.createElement('div');
      el.className = 'fp-toast' + (opts.gold ? ' fp-toast-gold' : '');
      const titleEl = document.createElement('div');
      titleEl.className = 'fp-toast-title';
      titleEl.textContent = opts.title;
      el.appendChild(titleEl);
      if (opts.desc) {
        const descEl = document.createElement('div');
        descEl.className = 'fp-toast-desc';
        descEl.textContent = opts.desc;
        el.appendChild(descEl);
      }
      // Click-to-dismiss
      el.addEventListener('click', () => this._dismissToast(id));

      // insertBefore(el, null) === appendChild in real DOM and keeps
      // parentNode in sync under the test-DOM patch, so el.remove() works.
      stack.insertBefore(el, null);

      const entry = { id, el, timer: null, removeTimer: null };
      this._toasts.push(entry);
      const dur = Number(opts.duration);
      entry.timer = setTimeout(() => this._dismissToast(id), Number.isFinite(dur) && dur > 0 ? dur : TOAST_DURATION_MS);
    }

    /**
     * Dismiss a toast by id (timer expiry or click). Idempotent; frees the
     * visible slot immediately so a queued toast slides in while this one
     * fades out. The DOM removal itself waits for the exit animation.
     */
    _dismissToast(id) {
      const idx = this._toasts.findIndex((t) => t.id === id);
      if (idx < 0) return;
      const [entry] = this._toasts.splice(idx, 1);
      if (entry.timer != null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (this._toastQueue.length > 0) this._spawnToast(this._toastQueue.shift());
      entry.el.classList.add('fp-toast-out');
      entry.removeTimer = setTimeout(() => this._removeToastEl(entry.el), TOAST_EXIT_MS);
    }

    _removeToastEl(el) {
      if (!el) return;
      if (typeof el.remove === 'function') { el.remove(); return; }
      const parent = el.parentNode;
      if (parent && Array.isArray(parent.childNodes)) {
        const i = parent.childNodes.indexOf(el);
        if (i >= 0) parent.childNodes.splice(i, 1);
      }
    }

    _renderEngineerQueue(st) {
      const { RECIPES, RESOURCE_DEFS, BUILDING_DEFS, SIM_CONFIG } = this.simApi;
      const hasItems = st.handcraftQueue.length > 0;

      this._setHidden(this._el['btn-clear-queue'], !hasItems);
      this._setHidden(this._el['queue-idle-msg'], hasItems);
      this._setHidden(this._el['queue-active-wrap'], !hasItems);

      if (!hasItems) return;

      const head = st.handcraftQueue[0];
      let pct = 0;
      let headLabel = '';

      if (head.recipe) {
        const need = RECIPES[head.recipe].ticks * SIM_CONFIG.speedScale;
        pct = Math.min(100, Math.floor((st.handcraftProgress / need) * 100));
        headLabel = `${RESOURCE_DEFS[head.recipe]?.name || head.recipe} x${head.count}`;
      } else if (head.buildAfter) {
        headLabel = head.buildAfter.busLane
          ? 'Place Bus Lane'
          : `Place ${BUILDING_DEFS[head.buildAfter.bKey]?.name || head.buildAfter.bKey}`;
      }

      const formatQueueItem = (q) => {
        if (q.recipe) return `${RESOURCE_DEFS[q.recipe]?.name || q.recipe} x${q.count}`;
        if (q.buildAfter) {
          return q.buildAfter.busLane
            ? 'Place Bus Lane'
            : `Place ${BUILDING_DEFS[q.buildAfter.bKey]?.name || q.buildAfter.bKey}`;
        }
        return 'Task';
      };

      const extra = st.handcraftQueue.length > 1 ? ` (+${st.handcraftQueue.length - 1} more)` : '';
      this._setText(this._el['queue-head-label'], `${headLabel}${extra}`);
      this._setText(this._el['queue-head-pct'], `${pct}%`);
      const widthStr = `${pct}%`;
      if (this._el['queue-head-bar'].style.width !== widthStr) {
        this._el['queue-head-bar'].style.width = widthStr;
      }

      const nextLineEl = this._el['queue-next-line'];
      if (st.handcraftQueue.length > 1) {
        const nextItems = st.handcraftQueue.slice(1, 3).map(formatQueueItem);
        const suffix = st.handcraftQueue.length > 3 ? ', ...' : '';
        this._setText(nextLineEl, `Next: ${nextItems.join(' → ')}${suffix}`);
        this._setHidden(nextLineEl, false);
      } else {
        this._setHidden(nextLineEl, true);
      }
    }

    _renderEventLog(st) {
      if (this._lastLogVersion === this.sim.logVersion) return;
      this._lastLogVersion = this.sim.logVersion;

      const container = this._el['event-log'];
      container.textContent = '';

      const frag = document.createDocumentFragment();
      for (const entry of st.logs) {
        const div = document.createElement('div');
        const colorCls = entry.type === 'combat'
          ? 'text-red'
          : entry.type === 'tech'
            ? 'text-blue'
            : entry.type === 'good'
              ? 'text-green'
              : 'text-main';
        div.className = `fp-log-entry ${colorCls}`;
        div.textContent = entry.text;
        frag.appendChild(div);
      }
      container.appendChild(frag);
    }

    // -----------------------------------------------------------------------
    // Tooltips & Modals
    // -----------------------------------------------------------------------
    _renderTooltipContent(ttData) {
      if (ttData.kind === 'resource') {
        this._renderResourceTooltip(ttData);
        return;
      }

      const { RESOURCE_DEFS } = this.simApi;
      this._setText(this._el['tt-title'], ttData.title);
      const descText = (ttData.desc || '') + (ttData.usedSmart ? ' (*Auto-queues missing intermediates)' : '');
      this._setText(this._el['tt-desc'], descText);

      const costEl = this._el['tt-costs'];
      costEl.textContent = '';

      if (typeof ttData.costs === 'string') {
        const div = document.createElement('div');
        div.className = 'text-muted';
        div.textContent = ttData.costs;
        costEl.appendChild(div);
        return;
      }
      if (!ttData.costs || typeof ttData.costs !== 'object') return;

      const mult = ttData.mult || 1;
      for (const [k, v] of Object.entries(ttData.costs)) {
        const need = v * mult;
        const have = Math.floor(this.sim.state.resources[k] || 0);
        const ok = have >= need;

        const row = document.createElement('div');
        row.className = `fp-tt-cost-row ${ok ? 'text-green' : 'text-red'}`;

        const nameSpan = document.createElement('span');
        nameSpan.textContent = `${RESOURCE_DEFS[k]?.name || k}:`;

        const qtySpan = document.createElement('span');
        qtySpan.textContent = `${have} / ${need}`;

        row.append(nameSpan, qtySpan);
        costEl.appendChild(row);
      }

      if (ttData.showRaw) {
        const { raw, hasIntermediates } = this.sim.getTotalRawCost(ttData.costs, mult);
        if (hasIntermediates) {
          const rawHead = document.createElement('div');
          rawHead.className = 'fp-tt-raw-head';
          rawHead.textContent = 'Total raw (handcraftable):';
          costEl.appendChild(rawHead);

          for (const [k, rawQty] of Object.entries(raw)) {
            const have = Math.floor(this.sim.state.resources[k] || 0);
            const ok = have >= rawQty;
            const needFmt = Number.isInteger(rawQty) ? String(rawQty) : rawQty.toFixed(1);

            const row = document.createElement('div');
            row.className = `fp-tt-cost-row ${ok ? 'text-green' : 'text-red'}`;

            const nameSpan = document.createElement('span');
            nameSpan.textContent = `${RESOURCE_DEFS[k]?.name || k}:`;

            const qtySpan = document.createElement('span');
            qtySpan.textContent = `${have} / ${needFmt}`;

            row.append(nameSpan, qtySpan);
            costEl.appendChild(row);
          }
        }
      }

      if (ttData.bKey) {
        const rates = this.sim.getBuildingRates(ttData.bKey);
        if (rates && (rates.outputs.length > 0 || rates.inputs.length > 0 || rates.cycleSec)) {
          const rHead = document.createElement('div');
          rHead.className = 'fp-tt-raw-head';
          const cycleStr = rates.cycleSec ? ` · ${rates.cycleSec.toFixed(1)}s cycle` : '';
          const actStr = rates.active > 1 ? ` (1x / ${rates.active} active)` : ' (per 1x)';
          rHead.textContent = `Throughput${actStr}${cycleStr}:`;
          costEl.appendChild(rHead);

          const addRateRow = (cls, name, val) => {
            const row = document.createElement('div');
            row.className = `fp-tt-cost-row ${cls}`;
            const l = document.createElement('span');
            l.textContent = name;
            const r = document.createElement('span');
            r.textContent = val;
            row.append(l, r);
            costEl.appendChild(row);
          };

          for (const out of rates.outputs) {
            const totStr = rates.active > 1 ? ` (${(out.perSec * rates.active).toFixed(2)}/s)` : '';
            addRateRow('text-green', `+ ${RESOURCE_DEFS[out.key]?.name || out.key}:`, `+${out.perSec.toFixed(2)}/s${totStr}`);
          }
          for (const inp of rates.inputs) {
            const totStr = rates.active > 1 ? ` (-${(inp.perSec * rates.active).toFixed(2)}/s)` : '';
            addRateRow('text-muted', `− ${RESOURCE_DEFS[inp.key]?.name || inp.key}:`, `-${inp.perSec.toFixed(2)}/s${totStr}`);
          }
        }
      }
    }

    _renderResourceTooltip(ttData) {
      // Null-guarded: breakdown API may be absent mid sim.js refactor.
      const bd = this.sim.getResourceBreakdown(ttData.resKey) ||
        { producers: [], consumers: [], prodTotal: 0, consTotal: 0, net: 0 };
      const stored = this.sim.state.resources[ttData.resKey] || 0;
      const cap = this.sim.getStorageCap(ttData.resKey);
      const reserve = this.sim.getMinReserve(ttData.resKey);
      const hasOverride = Object.prototype.hasOwnProperty.call(this.sim.state.minReserve, ttData.resKey);

      this._setText(this._el['tt-title'], ttData.name);
      const storedStr = stored >= 1000 ? `${(stored / 1000).toFixed(2)}k` : stored.toFixed(1);
      const capStr = cap >= 1000 ? `${(cap / 1000).toFixed(1)}k` : cap;
      const resvStr = ` · Reserve: ${reserve}${hasOverride ? ' (resource override)' : ' (global default)'}`;
      this._setText(this._el['tt-desc'], `Stored: ${storedStr} / ${capStr}${resvStr} (click to configure)`);

      const costEl = this._el['tt-costs'];
      costEl.textContent = '';

      if (bd.producers.length === 0 && bd.consumers.length === 0) {
        const idle = document.createElement('div');
        idle.className = 'text-muted';
        idle.textContent = 'No active production or consumption.';
        costEl.appendChild(idle);
        return;
      }

      const addRow = (cls, label, valText) => {
        const row = document.createElement('div');
        row.className = cls;
        const l = document.createElement('span');
        l.textContent = label;
        const r = document.createElement('span');
        r.textContent = valText;
        row.append(l, r);
        costEl.appendChild(row);
      };

      if (bd.producers.length > 0) {
        addRow('fp-tt-cost-row text-green', 'Production', `+${bd.prodTotal.toFixed(2)}/s`);
        for (const p of bd.producers) {
          addRow('fp-tt-sub-row', p.name, `+${p.rate.toFixed(2)}/s`);
        }
      }

      if (bd.consumers.length > 0) {
        addRow('fp-tt-cost-row text-red', 'Consumption', `-${bd.consTotal.toFixed(2)}/s`);
        for (const c of bd.consumers) {
          addRow('fp-tt-sub-row', c.name, `-${c.rate.toFixed(2)}/s`);
        }
      }

      const netCls = bd.net > 0.005 ? 'text-green' : bd.net < -0.005 ? 'text-red' : 'text-muted';
      const netPrefix = bd.net > 0 ? '+' : '';
      addRow(`fp-tt-net-row ${netCls}`, 'Net', `${netPrefix}${bd.net.toFixed(2)}/s`);
    }

    openExportModal() {
      const stateJson = JSON.stringify(this.sim.exportState());
      const encoded = btoa(unescape(encodeURIComponent(stateJson)));

      this._setText(this._el['modal-title'], 'Export / Import Save');
      const body = this._el['modal-body'];
      body.textContent = '';

      const p = document.createElement('p');
      p.className = 'text-muted';
      p.style.margin = '0';
      p.textContent = 'Copy your save string or paste one below to import:';

      const textarea = document.createElement('textarea');
      textarea.id = 'export-textarea';
      textarea.className = 'fp-textarea kg-mono';
      textarea.value = encoded;

      body.append(p, textarea);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.className = 'kg-btn';
      importBtn.textContent = 'Import';
      importBtn.addEventListener('click', () => {
        if (this.callbacks.onImport) {
          this.callbacks.onImport(textarea.value.trim());
        }
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'kg-btn';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', () => this.closeModal());

      foot.append(importBtn, closeBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    openResourceModal(resKey) {
      const { RESOURCE_DEFS } = this.simApi;
      const def = RESOURCE_DEFS[resKey];
      if (!def) return;
      const stored = Math.floor(this.sim.state.resources[resKey] || 0);
      const cap = this.sim.getStorageCap(resKey);
      const hasOverride = Object.prototype.hasOwnProperty.call(this.sim.state.minReserve, resKey);
      const globalReserve = this.sim.state.globalMinReserve || 0;
      const curReserve = hasOverride ? this.sim.state.minReserve[resKey] : globalReserve;

      this._setText(this._el['modal-title'], `${def.name} — Storage & Reserve`);
      const body = this._el['modal-body'];
      body.textContent = '';

      const capRow = document.createElement('div');
      capRow.className = 'fp-kv-row';
      capRow.innerHTML = `<span class="fp-kv-label">Stored / Max Storage:</span><span class="kg-mono text-bright">${stored.toLocaleString()} / ${cap.toLocaleString()}</span>`;

      const help = document.createElement('p');
      help.className = 'text-muted';
      help.style.margin = '0';
      help.textContent = `Production keeps this amount in reserve. Global default: ${globalReserve}. A resource-specific value overrides it; use Global to inherit again.`;

      const inputRow = document.createElement('div');
      inputRow.className = 'fp-kv-row';
      const lbl = document.createElement('label');
      lbl.className = 'fp-kv-label';
      lbl.textContent = 'Keep Minimum:';
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '10';
      input.className = 'fp-input kg-mono';
      input.value = String(curReserve);
      inputRow.append(lbl, input);

      const presets = document.createElement('div');
      presets.className = 'fp-reserve-presets kg-mono';
      for (const pVal of [0, 25, 50, 100, 250, 500]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'fp-chip';
        b.textContent = pVal === 0 ? 'Off (0)' : String(pVal);
        b.addEventListener('click', () => {
          input.value = String(pVal);
        });
        presets.appendChild(b);
      }

      body.append(capRow, help, inputRow, presets);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'kg-btn';
      saveBtn.textContent = 'Apply';
      saveBtn.addEventListener('click', () => {
        if (!input.value.trim() || !this.sim.setMinReserve(resKey, input.value)) {
          help.textContent = 'Enter a valid non-negative whole number.';
          help.classList.add('text-red');
          return;
        }
        this.closeModal();
        this.render();
      });

      const inheritBtn = document.createElement('button');
      inheritBtn.type = 'button';
      inheritBtn.className = 'kg-btn';
      inheritBtn.textContent = `Use Global (${globalReserve})`;
      inheritBtn.disabled = !hasOverride;
      inheritBtn.addEventListener('click', () => {
        this.sim.clearMinReserveOverride(resKey);
        this.closeModal();
        this.render();
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'kg-btn';
      closeBtn.textContent = 'Cancel';
      closeBtn.addEventListener('click', () => this.closeModal());

      foot.append(saveBtn, inheritBtn, closeBtn);
      this._setHidden(this._el['modal-backdrop'], false);
      input.focus();
    }

    openGlobalReserveModal() {
      const globalReserve = this.sim.state.globalMinReserve || 0;
      this._setText(this._el['modal-title'], 'Global Resource Reserve');
      const body = this._el['modal-body'];
      body.textContent = '';

      const help = document.createElement('p');
      help.className = 'text-muted';
      help.style.margin = '0';
      help.textContent = 'Production keeps this amount of each resource. Individual resource settings override this default.';

      const inputRow = document.createElement('div');
      inputRow.className = 'fp-kv-row';
      const label = document.createElement('label');
      label.className = 'fp-kv-label';
      label.textContent = 'Default minimum:';
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '1';
      input.className = 'fp-input kg-mono';
      input.value = String(globalReserve);
      inputRow.append(label, input);

      const presets = document.createElement('div');
      presets.className = 'fp-reserve-presets kg-mono';
      for (const value of [0, 5, 10, 25, 50, 100]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'fp-chip';
        button.textContent = String(value);
        button.addEventListener('click', () => { input.value = String(value); });
        presets.appendChild(button);
      }
      body.append(help, inputRow, presets);

      const foot = this._el['modal-footer'];
      foot.textContent = '';
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'kg-btn';
      apply.textContent = 'Apply Default';
      apply.addEventListener('click', () => {
        if (!input.value.trim() || !this.sim.setGlobalMinReserve(input.value)) {
          help.textContent = 'Enter a valid non-negative whole number.';
          help.classList.add('text-red');
          return;
        }
        this.closeModal();
        this.render();
      });
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'kg-btn';
      close.textContent = 'Cancel';
      close.addEventListener('click', () => this.closeModal());
      foot.append(apply, close);
      this._setHidden(this._el['modal-backdrop'], false);
      input.focus();
    }

    openRequesterConfigModal(bKey) {
      const { BUILDING_DEFS, RESOURCE_DEFS } = this.simApi;
      const def = BUILDING_DEFS[bKey];
      const cfg = this._getRequesterConfig(bKey);

      this._setText(
        this._el['modal-title'],
        `${(def && def.name) || 'Requester Station'} — Configure`
      );
      const body = this._el['modal-body'];
      body.textContent = '';

      // Current machine status (getBuildingStatus returns null when healthy;
      // sim API is contract-guarded).
      let status = null;
      try {
        if (typeof this.sim.getBuildingStatus === 'function' && def) {
          status = this.sim.getBuildingStatus(bKey, def) || null;
        }
      } catch (_) { status = null; }

      const statusRow = document.createElement('div');
      statusRow.className = 'fp-kv-row';
      const statusLbl = document.createElement('span');
      statusLbl.className = 'fp-kv-label';
      statusLbl.textContent = 'Status:';
      const statusVal = document.createElement('span');
      statusVal.className = 'kg-mono text-bright';
      if (status) {
        if (status.tone === 'red') statusVal.className = 'kg-mono text-red';
        else if (status.tone === 'amber') statusVal.className = 'kg-mono text-amber';
        else if (status.tone === 'muted') statusVal.className = 'kg-mono text-muted';
        statusVal.textContent = String(status.text);
      } else {
        statusVal.textContent = 'operational';
      }
      statusRow.append(statusLbl, statusVal);
      body.appendChild(statusRow);

      // Current recipe (informational — getRequesterRecipe may be absent).
      let recipeKey = null;
      try {
        if (typeof this.sim.getRequesterRecipe === 'function') {
          const rk = this.sim.getRequesterRecipe(bKey);
          if (typeof rk === 'string' && rk) recipeKey = rk;
        }
      } catch (_) { recipeKey = null; }
      if (recipeKey) {
        const recRow = document.createElement('div');
        recRow.className = 'fp-kv-row';
        const recLbl = document.createElement('span');
        recLbl.className = 'fp-kv-label';
        recLbl.textContent = 'Recipe:';
        const recVal = document.createElement('span');
        recVal.className = 'kg-mono text-bright';
        recVal.textContent = RESOURCE_DEFS[recipeKey] ? RESOURCE_DEFS[recipeKey].name : recipeKey;
        recRow.append(recLbl, recVal);
        body.appendChild(recRow);
      }

      const help = document.createElement('p');
      help.className = 'text-muted';
      help.style.margin = '0';
      help.textContent = 'Auto-requests the selected item until local storage reaches the target amount.';
      body.appendChild(help);

      // Resource select — producible resources derived from recipe outputs.
      const options = this._getRequesterResourceOptions();
      const resRow = document.createElement('div');
      resRow.className = 'fp-kv-row';
      const resLbl = document.createElement('label');
      resLbl.className = 'fp-kv-label';
      resLbl.textContent = 'Request Resource:';
      const select = document.createElement('select');
      select.className = 'fp-select kg-mono';
      for (const k of options) {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = RESOURCE_DEFS[k] ? RESOURCE_DEFS[k].name : k;
        select.appendChild(opt);
      }
      if (cfg && cfg.resource && options.indexOf(cfg.resource) === -1 && RESOURCE_DEFS[cfg.resource]) {
        // Saved config references a resource outside the derived list — keep
        // it selectable so the prefill never lies about the current setting.
        const opt = document.createElement('option');
        opt.value = cfg.resource;
        opt.textContent = RESOURCE_DEFS[cfg.resource].name;
        select.insertBefore(opt, select.firstChild || null);
      }
      select.value = (cfg && cfg.resource) || options[0] || '';
      resRow.append(resLbl, select);

      // Target input (min 1). Unconfigured stations default to 500.
      const tgtRow = document.createElement('div');
      tgtRow.className = 'fp-kv-row';
      const tgtLbl = document.createElement('label');
      tgtLbl.className = 'fp-kv-label';
      tgtLbl.textContent = 'Request Target:';
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '1';
      input.step = '10';
      input.className = 'fp-input kg-mono';
      const tgtNum = cfg ? Math.floor(Number(cfg.target)) : NaN;
      input.value = String(Number.isFinite(tgtNum) && tgtNum >= 1 ? tgtNum : 500);
      tgtRow.append(tgtLbl, input);

      const errEl = document.createElement('div');
      errEl.className = 'fp-modal-err text-red';
      errEl.style.fontSize = '11px';
      this._setHidden(errEl, true);

      body.append(resRow, tgtRow, errEl);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'kg-btn';
      saveBtn.textContent = 'Save';
      if (options.length === 0) saveBtn.disabled = true;
      saveBtn.addEventListener('click', () => {
        const resource = select.value;
        const target = Number(String(input.value).trim());
        const fail = (msg) => {
          this._setText(errEl, msg);
          this._setHidden(errEl, false);
        };
        if (!resource) { fail('Choose a resource to request.'); return; }
        if (!Number.isFinite(target) || target < 1) {
          fail('Target must be a number of 1 or more.');
          return;
        }
        let ok = false;
        if (typeof this.sim.setRequesterConfig === 'function') {
          try { ok = this.sim.setRequesterConfig(bKey, resource, target) !== false; }
          catch (_) { ok = false; }
        }
        if (!ok) {
          fail(typeof this.sim.setRequesterConfig === 'function'
            ? 'Requester rejected that configuration.'
            : 'Configuration API not available yet.');
          return;
        }
        this.closeModal();
        this.render();
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'kg-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.closeModal());

      foot.append(saveBtn, cancelBtn);
      this._setHidden(this._el['modal-backdrop'], false);
      input.focus();
    }

    openHotkeysModal() {
      this._setText(this._el['modal-title'], 'Keyboard & Mouse Shortcuts');
      const body = this._el['modal-body'];
      body.textContent = '';

      const rows = [
        ['Space', 'Pause / Resume simulation'],
        ['[ / ] or - / =', 'Decrease / Increase speed'],
        ['1 - 6', 'Switch unlocked main tabs'],
        ['Q / W / E / R / T', 'Factory sub-tabs (All / Extract / Smelt / Craft / Power)'],
        ['M', 'Cycle Buy multiplier (1x / 5x / 10x / max)'],
        ['G', 'Toggle Auto-queue missing intermediates'],
        ['H', 'Toggle Show hidden items'],
        ['A', 'Toggle achievements & statistics'],
        ['Shift + X', 'Cancel Engineer handcraft queue'],
        ['Shift + R', 'Cancel active research'],
        ['?', 'Toggle this shortcuts window'],
        ['Esc', 'Close open dialog'],
        ['Drag slider', 'Set partial active machine count (click 1x to toggle)']
      ];

      for (const [key, desc] of rows) {
        const r = document.createElement('div');
        r.className = 'fp-hotkey-row';
        const kSpan = document.createElement('span');
        kSpan.className = 'fp-kbd kg-mono';
        kSpan.textContent = key;
        const dSpan = document.createElement('span');
        dSpan.className = 'text-main';
        dSpan.textContent = desc;
        r.append(kSpan, dSpan);
        body.appendChild(r);
      }

      const foot = this._el['modal-footer'];
      foot.textContent = '';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'kg-btn';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', () => this.closeModal());
      foot.appendChild(closeBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    openResetModal() {
      this._setText(this._el['modal-title'], 'Reset Save');
      const body = this._el['modal-body'];
      body.textContent = '';

      const p = document.createElement('p');
      p.style.margin = '0';
      p.textContent = 'Wipe your save and restart from the crash site?';
      body.appendChild(p);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'kg-btn kg-btn-danger';
      resetBtn.textContent = 'Yes, Reset';
      resetBtn.addEventListener('click', () => {
        if (this.callbacks.onWipe) this.callbacks.onWipe();
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'kg-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.closeModal());

      foot.append(resetBtn, cancelBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    openAchievementsModal() {
      const list = this._getAchievementList() || [];
      let earned = 0;
      for (const a of list) if (a && a.earned) earned++;

      this._setText(
        this._el['modal-title'],
        list.length > 0 ? `Achievements — ${earned}/${list.length} Earned` : 'Achievements'
      );
      const body = this._el['modal-body'];
      body.textContent = '';

      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'text-muted';
        empty.textContent = 'Achievement data unavailable.';
        body.appendChild(empty);
      } else {
        const grid = document.createElement('div');
        grid.className = 'fp-ach-grid';
        for (const a of list) {
          if (!a) continue;
          const item = document.createElement('div');
          item.className = a.earned ? 'fp-ach-item fp-ach-item-earned' : 'fp-ach-item';

          const nameEl = document.createElement('div');
          nameEl.className = 'fp-ach-name';
          nameEl.textContent = `${a.earned ? '🏆' : '🔒'} ${a.name || a.id || 'Achievement'}`;

          const metaEl = document.createElement('div');
          if (a.earned) {
            // Bright earned entry: show the date it was unlocked
            const ts = Number(a.earnedAt);
            metaEl.className = 'fp-ach-meta kg-mono text-amber';
            metaEl.textContent = (Number.isFinite(ts) && ts > 0)
              ? new Date(ts).toLocaleDateString()
              : 'Earned';
          } else {
            // Dimmed locked entry: show the requirement description
            metaEl.className = 'fp-ach-meta kg-mono text-muted';
            metaEl.textContent = a.desc || '';
          }

          item.append(nameEl, metaEl);
          grid.appendChild(item);
        }
        body.appendChild(grid);
      }

      // Lifetime statistics (st.stats is null-guarded — absent on pre-v2 saves)
      const stats = (this.sim.state && this.sim.state.stats) || {};
      const statSec = document.createElement('div');
      statSec.className = 'fp-sub-section';
      const head = document.createElement('div');
      head.className = 'fp-sec-title';
      head.textContent = 'Statistics';
      statSec.appendChild(head);

      const statRows = [
        ['Techs Completed', stats.techsCompleted],
        ['Waves Repelled', stats.wavesRepelled],
        ['Waves Breached', stats.wavesBreached],
        ['Nests Destroyed', stats.nestsDestroyed],
        ['Belt Repairs', stats.beltRepairs],
        ['Wall Repairs', stats.wallRepairs],
        ['Plates Produced', stats.platesProduced]
      ];
      for (const [label, raw] of statRows) {
        const n = Math.max(0, Math.floor(Number(raw) || 0));
        const row = document.createElement('div');
        row.className = 'fp-kv-row';
        const l = document.createElement('span');
        l.className = 'fp-kv-label';
        l.textContent = label;
        const v = document.createElement('span');
        v.className = 'kg-mono text-bright';
        v.textContent = n.toLocaleString();
        row.append(l, v);
        statSec.appendChild(row);
      }
      body.appendChild(statSec);

      const foot = this._el['modal-footer'];
      foot.textContent = '';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'kg-btn';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', () => this.closeModal());
      foot.appendChild(closeBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    openPrestigeConfirmModal() {
      let avail = 0;
      try {
        if (typeof this.sim.prestigePointsAvailable === 'function') {
          const a = Number(this.sim.prestigePointsAvailable());
          if (Number.isFinite(a) && a > 0) avail = Math.floor(a);
        }
      } catch (_) { avail = 0; }

      this._setText(this._el['modal-title'], 'New Escape Pod');
      const body = this._el['modal-body'];
      body.textContent = '';

      const p = document.createElement('p');
      p.style.margin = '0';
      p.textContent = `Reset your entire factory? You keep achievements and gain +${avail} permanent points (+10% each). This cannot be undone.`;
      body.appendChild(p);

      const foot = this._el['modal-footer'];
      foot.textContent = '';

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'kg-btn kg-btn-danger';
      confirmBtn.textContent = 'Confirm';
      confirmBtn.addEventListener('click', () => {
        let reset = false;
        if (typeof this.sim.doPrestige === 'function') {
          try {
            reset = this.sim.doPrestige() !== false;
          } catch (err) {
            console.error('doPrestige failed:', err);
            reset = false;
          }
        }
        // v2 batch 5: prestige resets every production counter — drop stale
        // sparkline samples so the 5-minute window restarts from zero.
        if (reset) this.clearGraphHistory();
        this.closeModal();
        this.render();
        // If the reset hid the current tab (space unlocks vanish with the factory),
        // fall back to the Factory tab like the wipe flow does.
        if (this.activeTab === 'space' && typeof this.sim.getUnlockState === 'function') {
          const unlocks = this.sim.getUnlockState() || {};
          if (unlocks.showSpaceTab === false) this.switchTab('factory');
        }
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'kg-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.closeModal());

      foot.append(confirmBtn, cancelBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    _fmtDuration(sec) {
      const s = Math.max(0, Math.floor(Number(sec) || 0));
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const ss = s % 60;
      if (h > 0) return (m > 0 || ss > 0) ? `${h}h ${m}m` : `${h}h`;
      if (m > 0) return ss > 0 ? `${m}m ${ss}s` : `${m}m`;
      return `${ss}s`;
    }

    _fmtGainQty(q) {
      const n = Number(q);
      if (!Number.isFinite(n) || n <= 0) return '0';
      if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
      if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
      return Number.isInteger(n) ? String(n) : n.toFixed(1);
    }

    showOfflineSummary(report) {
      if (!report) return;
      const { RESOURCE_DEFS } = this.simApi;

      const elapsedSec = Math.max(0, Number(report.elapsedSec) || 0);
      const cappedRaw = Number(report.cappedSec);
      const cappedSec = Number.isFinite(cappedRaw) ? Math.max(0, cappedRaw) : elapsedSec;
      const gains = (report.gains && typeof report.gains === 'object') ? report.gains : {};

      this._setText(this._el['modal-title'], 'While You Were Away');
      const body = this._el['modal-body'];
      body.textContent = '';

      const head = document.createElement('p');
      head.style.margin = '0';
      head.textContent = `While you were away (${this._fmtDuration(elapsedSec)}):`;
      body.appendChild(head);

      const gainKeys = Object.keys(gains).filter(k => Number(gains[k]) > 0);
      if (gainKeys.length === 0) {
        const none = document.createElement('div');
        none.className = 'text-muted';
        none.textContent = 'No resources produced while away.';
        body.appendChild(none);
      } else {
        const list = document.createElement('div');
        list.className = 'fp-tt-costs';
        for (const k of gainKeys) {
          const row = document.createElement('div');
          row.className = 'fp-tt-cost-row text-green';
          const nameSpan = document.createElement('span');
          nameSpan.textContent = RESOURCE_DEFS[k]?.name || k;
          const qtySpan = document.createElement('span');
          qtySpan.textContent = `+${this._fmtGainQty(gains[k])}`;
          row.append(nameSpan, qtySpan);
          list.appendChild(row);
        }
        body.appendChild(list);
      }

      if (cappedSec < elapsedSec - 0.5) {
        const capNote = document.createElement('div');
        capNote.className = 'text-amber';
        capNote.textContent = `Offline gains capped at ${this._fmtDuration(cappedSec)}.`;
        body.appendChild(capNote);
      }

      const rateNote = document.createElement('div');
      rateNote.className = 'text-muted';
      rateNote.style.fontSize = '11px';
      rateNote.textContent = 'Gains calculated at 50% offline rate.';
      body.appendChild(rateNote);

      const foot = this._el['modal-footer'];
      foot.textContent = '';
      const collectBtn = document.createElement('button');
      collectBtn.type = 'button';
      collectBtn.className = 'kg-btn';
      collectBtn.textContent = 'Collect';
      collectBtn.addEventListener('click', () => this.closeModal());
      foot.appendChild(collectBtn);
      this._setHidden(this._el['modal-backdrop'], false);
    }

    closeModal() {
      this._setHidden(this._el['modal-backdrop'], true);
    }
  }

  function rootSimApi() {
    if (typeof FactorySim !== 'undefined') return FactorySim;
    if (typeof require === 'function') return require('./sim.js');
    throw new Error('FactorySim must be loaded before FactoryUI');
  }

  return FactoryUI;
}));
