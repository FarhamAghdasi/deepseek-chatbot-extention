/**
 * DeepSeek Plan/Build Mode + Skills + Commands — bootstrap.
 */
(function () {
  "use strict";

  const DS = window.DS;
  if (!DS) {
    console.error("[DS-Mode] core.js did not initialize — content.js aborted.");
    return;
  }

  const { Storage, state, utils } = DS;

  (function assertModules() {
    const required = [
      ["ModeButton", "lib/mode-button.js"],
      ["SkillsPanel", "lib/skills-panel.js"],
      ["Commands", "lib/commands.js"],
      ["CommandPalette", "lib/commands.js"],
      ["ApplyPanel", "lib/apply-panel.js"],
      ["DiffRenderer", "lib/diff-renderer.js"],
      ["FileTracker", "lib/file-tracker.js"],
      ["FileInterceptor", "lib/file-interceptor.js"],
      ["ContextSaver", "lib/context-saver.js"],
      ["TokenMeter", "lib/token-meter.js"],
      ["QuestionCard", "lib/question-card.js"],
      ["TurnExporter", "lib/turn-exporter.js"],
      ["Skills", "lib/skills.js"],
      ["Prompt", "lib/prompt.js"],
    ];
    const missing = required.filter(([k]) => !DS[k]);
    if (missing.length > 0) {
      console.error(
        "[DS-Mode] Missing modules — check manifest.json load order:\n" +
          missing.map(([k, f]) => `  ${k}  (expected from ${f})`).join("\n")
      );
    }
  })();

  function removeLegacyCommandButton() {
    document
      .querySelectorAll(".ds-command-toggle-button")
      .forEach((el) => el.remove());
  }

  function findToggleBar() {
    const known = document.querySelector("div._58b31c9");
    if (known) return known;

    const deepThink = Array.from(document.querySelectorAll("span")).find(
      (el) => el.textContent.trim() === "DeepThink"
    );
    if (deepThink) {
      return (
        deepThink.closest("div._58b31c9") ||
        deepThink.closest("div[class*='_58b']") ||
        deepThink.parentElement?.parentElement
      );
    }
    return null;
  }

  function mountButtons() {
    removeLegacyCommandButton();

    const bar = findToggleBar();
    if (!bar) return false;

    if (DS.ModeButton && !bar.querySelector("." + DS.ModeButton.BUTTON_CLASS)) {
      bar.appendChild(DS.ModeButton.create());
    }
    if (DS.SkillsPanel && !bar.querySelector("." + DS.SkillsPanel.BUTTON_CLASS)) {
      bar.appendChild(DS.SkillsPanel.createButton());
    }
    if (DS.TokenMeter && !bar.querySelector(".ds-token-meter")) {
      bar.appendChild(DS.TokenMeter.create());
    }
    return true;
  }

  function installPaletteShortcut() {
    window.addEventListener(
      "keydown",
      (e) => {
        const k = e.key ? e.key.toLowerCase() : "";
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === "k") {
          e.preventDefault();
          e.stopPropagation();
          if (DS.CommandPalette) DS.CommandPalette.toggle();
        }
      },
      true
    );
  }

  function startObserver() {
    let pending = false;
    const observer = new MutationObserver(() => {
      mountButtons();
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        if (DS.DiffRenderer) DS.DiffRenderer.processAll();
        if (DS.FileTracker) DS.FileTracker.scanAll();
        if (DS.TurnExporter) DS.TurnExporter.scan();
        if (DS.QuestionCard) DS.QuestionCard.processAll();
        if (DS.ApplyPanel) DS.ApplyPanel.refresh(false);
      }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    mountButtons();
    if (DS.DiffRenderer) DS.DiffRenderer.processAll();
    if (DS.FileTracker) DS.FileTracker.scanAll();
    if (DS.TurnExporter) DS.TurnExporter.scan();
    if (DS.QuestionCard) DS.QuestionCard.processAll();
    if (DS.ApplyPanel) DS.ApplyPanel.refresh();
  }

  function applySavedState() {
    const saved = Storage.load();
    if (!saved) return;
    if (utils.isValidMode(saved.mode)) state.mode = saved.mode;
    if (Array.isArray(saved.pinnedSkills)) {
      state.pinnedSkills = new Set(saved.pinnedSkills);
      for (const n of saved.pinnedSkills) state.activeSkills.add(n);
    }
  }

  function syncUiFromState() {
    if (DS.ModeButton) DS.ModeButton.render();
    if (DS.SkillsPanel) DS.SkillsPanel.renderButton();
  }

  async function boot() {
    applySavedState();

    if (DS.Skills) await DS.Skills.loadAll();
    state.sentChats = Storage.loadSentChats();

    if (DS.FileInterceptor) DS.FileInterceptor.init();
    installPaletteShortcut();

    if (window.DSWorkspace && DS.ApplyPanel) {
      window.DSWorkspace.on(() => DS.ApplyPanel.refresh(true));
    }

    startObserver();

    window.addEventListener("ds-mode-change", () => {
      applySavedState();
      syncUiFromState();
    });

    window.__dsModeExt = {
      get mode() { return state.mode; },
      set mode(v) {
        if (utils.isValidMode(v)) {
          state.mode = v;
          utils.persistState();
          if (DS.ModeButton) DS.ModeButton.render();
        }
      },
      get activeSkills() { return Array.from(state.activeSkills); },
      get pinnedSkills() { return Array.from(state.pinnedSkills); },
      reloadSkills: () => DS.Skills && DS.Skills.reload(),
      commands: DS.Commands,
      palette: DS.CommandPalette,
      snapshot: () => DS.WorkspaceSnapshot,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();