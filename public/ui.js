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

  class FactoryUI {
    constructor(sim, callbacks) {
      this.sim = sim;
      this.simApi = rootSimApi();
      this.callbacks = callbacks || {};

      this.activeTab = 'factory';
      this.factorySubTab = 'all';
      this.showHidden = false;
      this.buyMultiplier = 1;
      this._lastLogVersion = -1;
      this._lastQueueKey = '';
      this._activeTooltipTarget = null;
      this._tooltipMap = new WeakMap();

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
        belt: new Map(),
        busChannels: new Map()
      };

      this._el = this._collectElements();
      this._bindEvents();
    }

    _collectElements() {
      const ids = [
        'top-power', 'top-power-val', 'top-coal-burn', 'top-coal-val',
        'top-evo', 'top-evo-val', 'top-rockets', 'top-rockets-val', 'top-low-fuel', 'top-damaged', 'btn-top-repair',
        'speed-controls', 'btn-save', 'btn-export', 'btn-wipe', 'btn-hotkeys',
        'bus-indicator', 'resource-ledger', 'patch-section', 'patch-ledger',
        'save-status', 'spm-status',
        'main-tabs', 'tab-factory', 'tab-handcraft', 'tab-science', 'tab-logistics', 'tab-defense',
        'view-factory', 'view-handcraft', 'view-science', 'view-logistics', 'view-defense',
        'manual-grid', 'factory-controls-bar', 'chk-smart-craft', 'show-hidden-wrap',
        'chk-show-hidden', 'hidden-count', 'qty-bar', 'buildings-divider',
        'factory-subtabs', 'buildings-grid', 'pocket-craft-grid',
        'active-tech-name', 'active-tech-stalled', 'btn-cancel-research', 'active-tech-progress', 'active-tech-bar',
        'research-queue-bar', 'research-queue-list', 'tech-grid',
        'infinite-tech-section', 'infinite-tech-grid',
        'radar-scan-text', 'radar-rate-text',
        'train-rate-text', 'logistics-grid',
        'def-evo-val', 'def-wave-val', 'def-turret-val', 'btn-repair-wrap',
        'btn-defense-repair', 'defense-grid',
        'btn-clear-queue', 'queue-idle-msg', 'queue-active-wrap',
        'queue-head-label', 'queue-head-pct', 'queue-head-bar', 'queue-next-line',
        'btn-clear-log', 'event-log',
        'kg-tooltip', 'tt-title', 'tt-desc', 'tt-costs',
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
      this._el['btn-top-repair'].addEventListener('click', () => this._act(() => this.sim.repairFactory()));
      this._el['btn-defense-repair'].addEventListener('click', () => this._act(() => this.sim.repairFactory()));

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
      for (const t of ['factory', 'handcraft', 'science', 'logistics', 'defense']) {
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

      this._renderTopBar(st, tel, unlocks);
      this._renderTabs(unlocks);
      this._renderLeftSidebar(st, tel, unlocks);

      // Render active tab (plus always keep factory controls synced)
      this._renderFactoryTab(st, unlocks);
      if (this.activeTab === 'handcraft' || unlocks.showHandcraftTab) {
        this._renderHandcraftTab(st);
      }
      if (this.activeTab === 'science' || unlocks.showScienceTab) {
        this._renderScienceTab(st, tel, unlocks);
      }
      if (this.activeTab === 'logistics' || unlocks.showLogisticsTab) {
        this._renderLogisticsTab(st, tel);
      }
      if (this.activeTab === 'defense' || unlocks.showDefenseTab) {
        this._renderDefenseTab(st, tel);
      }

      this._renderEngineerQueue(st);
      this._renderEventLog(st);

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
      this._setHidden(this._el['top-damaged'], !st.damaged);
    }

    _renderTabs(unlocks) {
      this._setHidden(this._el['tab-handcraft'], !unlocks.showHandcraftTab);
      this._setHidden(this._el['tab-science'], !unlocks.showScienceTab);
      this._setHidden(this._el['tab-logistics'], !unlocks.showLogisticsTab);
      this._setHidden(this._el['tab-defense'], !unlocks.showDefenseTab);
    }

    _fmtCompact(n) {
      if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
      if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
      return `${Math.floor(n)}`;
    }

    _renderLeftSidebar(st, tel, unlocks) {
      const { RESOURCE_DEFS } = this.simApi;
      const visibleRes = Object.keys(RESOURCE_DEFS)
        .filter(k => st.discovered[k])
        .map(k => ({
          key: k,
          name: RESOURCE_DEFS[k].name,
          val: st.resources[k] || 0,
          cap: this.sim.getStorageCap(k),
          reserve: st.minReserve[k] || 0,
          rate: tel.rates[k] || 0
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
          this._setText(entry.nameEl, item.reserve > 0 ? `${item.name} [R]` : item.name);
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
          .filter(([k]) => k !== 'uraniumOre' || st.tech.nuclearPower || st.discovered.uraniumOre)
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
        this._setText(this._el['bus-indicator'], `Bus: ${tel.beltUsed.toFixed(1)}/${tel.beltCap.toFixed(0)}/s`);
        this._setClass(this._el['bus-indicator'], 'text-red', !!tel.busAnyBottleneck);
      }

      this._setHidden(this._el['spm-status'], !unlocks.showSpm);
      if (unlocks.showSpm) {
        this._setText(this._el['spm-status'], `${tel.spm.toFixed(1)} SPM`);
      }
    }

    _renderFactoryTab(st, unlocks) {
      const allManuals = this.sim.getManualActions();
      const allUnlockedBlds = this.sim.getUnlockedBuildings('factory');

      const hiddenManualCount = allManuals.filter(m => !!st.hiddenActions[m.id]).length;
      const hiddenBldCount = allUnlockedBlds.filter(({ key }) => !!st.hiddenBuildings[key]).length;
      const totalHidden = hiddenManualCount + hiddenBldCount;
      if (totalHidden === 0 && this.showHidden) {
        this.showHidden = false;
      }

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
      this._setHidden(this._el['show-hidden-wrap'], totalHidden === 0);
      this._setText(this._el['hidden-count'], totalHidden);
      if (this._el['chk-show-hidden'].checked !== this.showHidden) {
        this._el['chk-show-hidden'].checked = this.showHidden;
      }
      this._setHidden(this._el['qty-bar'], !unlocks.showQtyBar);

      // Factory sub-tabs & buildings
      this._setHidden(this._el['buildings-divider'], allUnlockedBlds.length === 0);
      this._setHidden(this._el['factory-subtabs'], allUnlockedBlds.length < 4);

      const visibleBlds = allUnlockedBlds.filter(({ key, def }) => {
        if (this.factorySubTab !== 'all' && def.cat !== this.factorySubTab) return false;
        return this.showHidden || !st.hiddenBuildings[key];
      });
      this._renderBuildingGrid(this._el['buildings-grid'], this._cache.buildings, visibleBlds, true, true);
    }

    _formatRateShort(val) {
      if (val >= 10) return `${val.toFixed(1)}/s`;
      if (val >= 1) return `${val.toFixed(2)}/s`;
      return `${val.toFixed(2)}/s`;
    }

    _renderBuildingGrid(container, cacheMap, unlockedBlds, useBuyMultiplier, allowHide = false) {
      const st = this.sim.state;
      const items = unlockedBlds.map(({ key, def }) => {
        const count = st.buildings[key] || 0;
        const mult = useBuyMultiplier
          ? (this.buyMultiplier === 'max' ? Math.max(1, this.sim.getMaxSmartAffordable(def.cost)) : this.buyMultiplier)
          : 1;
        const smart = this.sim.canAffordOrSmartCraft(def.cost, mult);
        const active = this.sim.getActiveBuildingCount(key);
        const status = count > 0 ? this.sim.getBuildingStatus(key, def) : null;
        const rates = this.sim.getBuildingRates(key);
        const isHidden = !!st.hiddenBuildings[key];
        return { key, def, count, mult, smart, active, status, rates, isHidden };
      });

      this._reconcileList(
        container,
        cacheMap,
        items,
        (item) => {
          // Outer row wrapper
          const row = document.createElement('div');
          row.className = 'fp-bld-row';

          // Buy button (left)
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'kg-btn fp-bld-buy';
          btn.setAttribute('data-tt', '1');

          const leftEl = document.createElement('span');
          leftEl.className = 'fp-bld-left';
          const nameEl = document.createElement('span');
          nameEl.className = 'fp-bld-name';
          const smartMark = document.createElement('span');
          smartMark.className = 'text-amber fp-no-shrink';
          smartMark.style.fontSize = '10px';
          smartMark.textContent = ' *';
          const rateEl = document.createElement('span');
          rateEl.className = 'fp-dim-sub kg-mono fp-no-shrink';
          leftEl.append(nameEl, smartMark, rateEl);

          const countEl = document.createElement('span');
          countEl.className = 'kg-mono text-muted fp-no-shrink';
          btn.append(leftEl, countEl);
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

          const hideBtn = document.createElement('button');
          hideBtn.type = 'button';
          hideBtn.className = 'kg-link fp-hide-btn';
          hideBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._act(() => this.sim.toggleHideBuilding(item.key));
          });

          row.append(btn, slider, hideBtn);

          return { el: row, btn, nameEl, smartMark, rateEl, countEl, slider, sliderFill, sliderLabel, hideBtn };
        },
        (entry, item) => {
          this._setText(entry.nameEl, item.def.name);
          this._setHidden(entry.smartMark, !item.smart.usedSmart);
          this._setText(entry.countEl, `(${item.count})`);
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

          this._setHidden(entry.hideBtn, !allowHide);
          if (allowHide) {
            this._setText(entry.hideBtn, item.isHidden ? '+' : '×');
            entry.hideBtn.title = item.isHidden ? 'Unhide machine' : 'Hide machine';
          }

          this._tooltipMap.set(entry.btn, {
            title: `${item.def.name} (${item.count})`,
            desc: item.def.desc,
            costs: item.def.cost,
            mult: item.mult,
            usedSmart: item.smart.usedSmart,
            showRaw: true,
            bKey: item.key
          });
        }
      );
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
      } else if (st.activeResearch.startsWith('inf:')) {
        const iKey = st.activeResearch.slice(4);
        const lvl = st.infiniteTech[iKey] || 0;
        const timeSec = 30 + lvl * 5;
        activePct = Math.min(100, Math.floor((st.researchProgressSec / timeSec) * 100));
        this._setText(this._el['active-tech-name'], `${INFINITE_TECH_DEFS[iKey].name} (Lvl ${lvl + 1})`);
        this._setText(this._el['active-tech-progress'], `${activePct}%`);
      } else {
        const tDef = TECH_DEFS[st.activeResearch];
        activePct = Math.min(100, Math.floor((st.researchProgressSec / tDef.timeSec) * 100));
        this._setText(this._el['active-tech-name'], tDef.name);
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
        label: token.startsWith('inf:')
          ? `${INFINITE_TECH_DEFS[token.slice(4)].name} ∞`
          : TECH_DEFS[token].name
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
        const infItems = Object.entries(INFINITE_TECH_DEFS).map(([key, def]) => {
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
      this._setText(this._el['train-rate-text'], `${activeTrains}/${st.buildings.cargoTrain || 0} Trains (+${activeTrains * 25}% ore haul)`);

      const unlockedLogistics = this.sim.getUnlockedBuildings('logistics');
      this._renderBuildingGrid(this._el['logistics-grid'], this._cache.logistics, unlockedLogistics, false);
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
      this._setText(this._el['def-wave-val'], `${tel.pollutionPerMin.toFixed(1)}/m · Wave ${Math.floor(st.waveProgress)}%`);
      this._setText(
        this._el['def-turret-val'],
        `${activeGun}/${st.buildings.gunTurret || 0} Gun Turrets · ${activeLaser}/${st.buildings.laserTurret || 0} Laser Turrets`
      );
      this._setHidden(this._el['btn-repair-wrap'], !st.damaged);

      const unlockedDefense = this.sim.getUnlockedBuildings('defense');
      this._renderBuildingGrid(this._el['defense-grid'], this._cache.defense, unlockedDefense, false);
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
          : `Place ${BUILDING_DEFS[head.buildAfter.bKey].name}`;
      }

      const formatQueueItem = (q) => {
        if (q.recipe) return `${RESOURCE_DEFS[q.recipe]?.name || q.recipe} x${q.count}`;
        if (q.buildAfter) {
          return q.buildAfter.busLane
            ? 'Place Bus Lane'
            : `Place ${BUILDING_DEFS[q.buildAfter.bKey].name}`;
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
      const descText = ttData.desc + (ttData.usedSmart ? ' (*Auto-queues missing intermediates)' : '');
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
      const bd = this.sim.getResourceBreakdown(ttData.resKey);
      const stored = this.sim.state.resources[ttData.resKey] || 0;
      const cap = this.sim.getStorageCap(ttData.resKey);
      const reserve = this.sim.state.minReserve[ttData.resKey] || 0;

      this._setText(this._el['tt-title'], ttData.name);
      const storedStr = stored >= 1000 ? `${(stored / 1000).toFixed(2)}k` : stored.toFixed(1);
      const capStr = cap >= 1000 ? `${(cap / 1000).toFixed(1)}k` : cap;
      const resvStr = reserve > 0 ? ` · Reserve: ${reserve}` : '';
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
      const curReserve = this.sim.state.minReserve[resKey] || 0;

      this._setText(this._el['modal-title'], `${def.name} — Storage & Reserve`);
      const body = this._el['modal-body'];
      body.textContent = '';

      const capRow = document.createElement('div');
      capRow.className = 'fp-kv-row';
      capRow.innerHTML = `<span class="fp-kv-label">Stored / Max Storage:</span><span class="kg-mono text-bright">${stored.toLocaleString()} / ${cap.toLocaleString()}</span>`;

      const help = document.createElement('p');
      help.className = 'text-muted';
      help.style.margin = '0';
      help.textContent = 'Min reserve: smelters and assemblers will not consume this item below X (kept for manual builds/power).';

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
        this.sim.setMinReserve(resKey, input.value);
        this.closeModal();
        this.render();
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'kg-btn';
      closeBtn.textContent = 'Cancel';
      closeBtn.addEventListener('click', () => this.closeModal());

      foot.append(saveBtn, closeBtn);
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
        ['1 – 5', 'Switch unlocked main tabs'],
        ['Q / W / E / R / T', 'Factory sub-tabs (All / Extract / Smelt / Craft / Power)'],
        ['M', 'Cycle Buy multiplier (1x / 5x / 10x / max)'],
        ['G', 'Toggle Auto-queue missing intermediates'],
        ['H', 'Toggle Show hidden items'],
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
