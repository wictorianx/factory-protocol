/**
 * Factory Protocol — Application Shell & Main Loop (main.js)
 *
 * Handles persistence (localStorage), simulation speed controls (0x/1x/2x/5x/10x),
 * and the requestAnimationFrame 60-TPS accumulator loop.
 */
(function () {
  'use strict';

  const SAVE_KEY = 'factory_protocol_save_v1';
  const AUTO_SAVE_INTERVAL_MS = 15000;
  const UI_SYNC_INTERVAL_SEC = 0.1;
  const MAX_TICKS_PER_FRAME = 600;

  const { SIM_CONFIG, FactorySimulation } = window.FactorySim;

  function loadSavedState() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      console.error('Failed to read saved state:', err);
      return null;
    }
  }

  function persistState(sim, ui, manual = false) {
    try {
      const snapshot = sim.exportState();
      localStorage.setItem(SAVE_KEY, JSON.stringify(snapshot));
      if (ui) {
        const label = manual
          ? 'Saved!'
          : `Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        ui.setSaveStatus(label);
      }
    } catch (err) {
      console.error('Failed to save state:', err);
    }
  }

  function bootstrap() {
    const saved = loadSavedState();
    const sim = new FactorySimulation(saved);

    // v2 offline progress: apply gains ONCE during bootstrap, before the first
    // render/tick (contract: sim.applyOfflineProgress() -> report | null, and
    // the gains are already applied by the sim — the modal is informational).
    let offlineReport = null;
    if (typeof sim.applyOfflineProgress === 'function') {
      try {
        offlineReport = sim.applyOfflineProgress() || null;
      } catch (err) {
        console.error('applyOfflineProgress failed:', err);
        offlineReport = null;
      }
    }

    // Legacy v1 catch-up fallback: applyOfflineProgress reads live telemetry
    // rates, which stay empty until the first tick — so on a fresh boot it
    // returns null even after long absences. Fall back to simulateOffline so
    // players never regress below v1 offline behavior. Safe to combine: when
    // the v2 call succeeds it consumes lastSaveTime and returns non-null,
    // which skips this branch entirely (no double-crediting).
    if (!offlineReport && saved && saved.lastSaveTime && typeof sim.simulateOffline === 'function') {
      const elapsedSec = (Date.now() - saved.lastSaveTime) / 1000;
      sim.simulateOffline(elapsedSec);
    }

    let simSpeed = 1;
    let lastNonzeroSpeed = 1;
    let ui = null;

    const callbacks = {
      onSpeedChange(spd) {
        if (![0, 1, 2, 5, 10].includes(spd)) return;
        simSpeed = spd;
        if (spd > 0) lastNonzeroSpeed = spd;
        ui.setSpeedActive(spd);
      },
      onSave(manual) {
        persistState(sim, ui, manual);
      },
      onImport(encoded) {
        try {
          const parsed = JSON.parse(decodeURIComponent(escape(atob(encoded))));
          sim.importState(parsed);
          persistState(sim, ui, true);
          ui.closeModal();
          ui.render();
        } catch (err) {
          sim.addLog('Invalid save string.', 'combat');
          ui.closeModal();
          ui.render();
        }
      },
      onWipe() {
        localStorage.removeItem(SAVE_KEY);
        sim.importState(sim.getInitialState());
        simSpeed = 1;
        ui.setSpeedActive(1);
        // v2 batch 5: fresh factory → the sparkline ring buffer starts empty
        // (guarded: ui may be a pre-batch-5 instance in exotic hosts)
        if (typeof ui.clearGraphHistory === 'function') ui.clearGraphHistory();
        ui.switchTab('factory');
        ui.setSaveStatus('Ready');
        ui.closeModal();
        ui.render();
      }
    };

    ui = new window.FactoryUI(sim, callbacks);
    ui.setSpeedActive(simSpeed);
    ui.render();

    // Informational summary of the offline gains applied above (non-null only
    // when the sim actually simulated away-time production).
    if (offlineReport) ui.showOfflineSummary(offlineReport);

    // Keyboard shortcuts
    const tabOrder = ['factory', 'handcraft', 'science', 'logistics', 'defense', 'space'];
    const speedSteps = [0, 1, 2, 5, 10];
    const subTabKeys = { q: 'all', w: 'extract', e: 'smelt', r: 'craft', t: 'power' };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ui.isModalOpen()) {
        ui.closeModal();
        return;
      }

      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        if (ui.isModalOpen()) ui.closeModal();
        else ui.openHotkeysModal();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        callbacks.onSpeedChange(simSpeed > 0 ? 0 : lastNonzeroSpeed);
        return;
      }

      if (e.key === '[' || e.key === '-') {
        const curIdx = speedSteps.indexOf(simSpeed);
        if (curIdx > 0) callbacks.onSpeedChange(speedSteps[curIdx - 1]);
        return;
      }
      if (e.key === ']' || e.key === '=') {
        const curIdx = speedSteps.indexOf(simSpeed);
        if (curIdx >= 0 && curIdx < speedSteps.length - 1) callbacks.onSpeedChange(speedSteps[curIdx + 1]);
        return;
      }

      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < tabOrder.length && e.key >= '1' && e.key <= '6') {
        const tabName = tabOrder[idx];
        const tabBtn = document.getElementById(`tab-${tabName}`);
        if (tabBtn && !tabBtn.classList.contains('hidden')) {
          ui.switchTab(tabName);
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (e.shiftKey) {
        if (lower === 'x') {
          sim.cancelHandcraftQueue();
          ui.render();
        } else if (lower === 'r') {
          sim.cancelActiveResearch();
          ui.render();
        }
        return;
      }

      if (ui.activeTab === 'factory' && subTabKeys[lower]) {
        ui.switchFactorySubTab(subTabKeys[lower]);
        return;
      }
      if (lower === 'm') {
        ui.cycleBuyMultiplier();
      } else if (lower === 'g') {
        sim.toggleSmartCraft(!sim.state.smartCraftOnBuild);
        ui.render();
      } else if (lower === 'h') {
        ui.toggleShowHidden();
      } else if (lower === 'a') {
        if (ui.isModalOpen()) ui.closeModal();
        else ui.openAchievementsModal();
      }
    });

    // Auto-save timer and page-exit save
    setInterval(() => persistState(sim, ui, false), AUTO_SAVE_INTERVAL_MS);
    window.addEventListener('beforeunload', () => persistState(sim, null, false));

    // 60-TPS simulation accumulator + throttled UI sync via requestAnimationFrame
    let lastFrameTime = performance.now();
    let tickAccumulator = 0;
    let uiSyncTimer = 0;

    function frame(now) {
      const dtSec = Math.min(0.25, Math.max(0, (now - lastFrameTime) / 1000));
      lastFrameTime = now;

      if (simSpeed > 0) {
        tickAccumulator += dtSec * SIM_CONFIG.tps * simSpeed;
        const ticksToRun = Math.min(MAX_TICKS_PER_FRAME, Math.floor(tickAccumulator));
        tickAccumulator -= ticksToRun;

        for (let i = 0; i < ticksToRun; i++) {
          sim.stepSingleTick();
        }
      }

      uiSyncTimer += dtSec;
      if (uiSyncTimer >= UI_SYNC_INTERVAL_SEC) {
        uiSyncTimer = 0;
        ui.render();
      }

      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);

    // Expose debug handle for manual console inspection if desired
    window.factoryGame = { sim, ui };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}());

