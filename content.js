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
      ["ChatToggle", "lib/chat-toggle.js"],
      ["SkillsPanel", "lib/skills-panel.js"],
      ["Commands", "lib/commands.js"],
      ["CommandPalette", "lib/commands.js"],
      ["ApplyPanel", "lib/apply-panel.js"],
      ["DiffRenderer", "lib/diff-renderer.js"],
      ["FileTracker", "lib/file-tracker.js"],
      ["FileInterceptor", "lib/file-interceptor.js"],
      ["ContextSaver", "lib/context-saver.js"],
      ["GitDiff", "lib/git-diff.js"],
      ["TokenMeter", "lib/token-meter.js"],
      ["QuestionCard", "lib/question-card.js"],
      ["TurnExporter", "lib/turn-exporter.js"],
      ["ChatRail", "lib/chat-rail.js"],
      ["RtlMode", "lib/rtl-mode.js"],
      ["WorkspacePicker", "lib/workspace-picker.js"],
      ["SidebarWorkspaces", "lib/sidebar-workspaces.js"],
      ["ShellConfig", "lib/shell-config.js"],
      ["ShellExecutor", "lib/shell-executor.js"],
      ["ShellSettings", "lib/shell-settings.js"],
      ["ShellCard", "lib/shell-card.js"],
      ["Skills", "lib/skills.js"],
      ["Prompt", "lib/prompt.js"],
      ["Notifications", "lib/notifications.js"],
      ["ConsoleMonitor", "lib/console-monitor.js"],
      ["ChatStateWatcher", "lib/chat-state-watcher.js"],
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

  function isChatEnabled() {
    return !(utils.isChatDisabled && utils.isChatDisabled());
  }

  let lastObservedChatId = utils.getChatId();
  function reconcileChatIdentity() {
    const nextChatId = utils.getChatId();
    if (nextChatId === lastObservedChatId) return;
    const previousChatId = lastObservedChatId;
    lastObservedChatId = nextChatId;
    if (utils.migratePausedChat) {
      utils.migratePausedChat(previousChatId, nextChatId);
    }
  }

  function mountContextUsage() {
    const header = document.querySelector("div.f8d1e4c0.the-header") || document.querySelector(".the-header");
    if (!header) return false;
    if (!isChatEnabled()) {
      if (DS.TokenMeter && typeof DS.TokenMeter.closePopup === "function") DS.TokenMeter.closePopup();
      header.querySelectorAll(":scope > .ds-token-meter").forEach((el) => el.remove());
      return false;
    }
    if (DS.TokenMeter && !header.querySelector(":scope > .ds-token-meter")) {
      header.appendChild(DS.TokenMeter.create());
    }
    return true;
  }

  function mountButtons() {
    reconcileChatIdentity();
    removeLegacyCommandButton();
    mountContextUsage();

    const bar = findToggleBar();
    if (!bar) return false;

    if (DS.ChatToggle && !bar.querySelector("." + DS.ChatToggle.BUTTON_CLASS)) {
      bar.appendChild(DS.ChatToggle.createButton());
    }
    if (DS.ConsoleMonitor && !bar.querySelector("." + DS.ConsoleMonitor.BUTTON_CLASS)) {
      bar.appendChild(DS.ConsoleMonitor.createButton());
    }

    // Keep only the pause/resume control in a disabled chat. That leaves an
    // obvious way back in, while all other extension controls disappear.
    if (!isChatEnabled()) {
      bar.querySelectorAll(
        ".ds-mode-toggle-button, .ds-skills-toggle-button, " +
        ".ds-workspace-toggle-button, .ds-shell-toggle-button"
      ).forEach((el) => el.remove());
      return true;
    }

    if (DS.ModeButton && !bar.querySelector("." + DS.ModeButton.BUTTON_CLASS)) {
      bar.appendChild(DS.ModeButton.create());
    }
    if (DS.SkillsPanel && !bar.querySelector("." + DS.SkillsPanel.BUTTON_CLASS)) {
      bar.appendChild(DS.SkillsPanel.createButton());
    }
    if (DS.WorkspacePicker && !bar.querySelector("." + DS.WorkspacePicker.BUTTON_CLASS)) {
      bar.appendChild(DS.WorkspacePicker.createButton());
    }
    if (DS.ShellSettings && !bar.querySelector("." + DS.ShellSettings.BUTTON_CLASS)) {
      bar.appendChild(DS.ShellSettings.createButton());
    }
    if (DS.Appearance && typeof DS.Appearance.applyToolbarOrder === "function") {
      DS.Appearance.applyToolbarOrder(bar);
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

  function processPageFeatures() {
    const enabled = isChatEnabled();
    document.documentElement.dataset.dsExtensionPaused = enabled ? "0" : "1";
    if (!enabled) {
      // Restore native code blocks and close stateful extension popups so this
      // chat behaves like the unmodified DeepSeek page while paused.
      document.querySelectorAll(".ds-diff-preview-overlay").forEach((overlay) => {
        if (typeof overlay.__dsClosePreview === "function") overlay.__dsClosePreview();
        else overlay.remove();
      });
      document.querySelectorAll("div.md-code-block").forEach((block) => {
        const view = block.querySelector(".ds-diff-view");
        if (view) view.remove();
        delete block.dataset.dsDiffSig;
      });
      document.querySelectorAll("div.md-code-block pre").forEach((pre) => {
        pre.style.display = "";
      });
      document.querySelectorAll('[data-ds-file-marker-done="1"]').forEach((marker) => {
        marker.style.display = "";
        delete marker.dataset.dsFileMarkerDone;
      });
      if (DS.ApplyPanel && DS.ApplyPanel.el) DS.ApplyPanel.el.style.display = "none";
      if (DS.SkillsPanel && typeof DS.SkillsPanel.close === "function") DS.SkillsPanel.close();
      if (DS.CommandPalette && typeof DS.CommandPalette.close === "function") DS.CommandPalette.close();
      if (DS.WorkspacePicker && typeof DS.WorkspacePicker.close === "function") DS.WorkspacePicker.close();
      if (DS.ShellSettings && typeof DS.ShellSettings.close === "function") DS.ShellSettings.close();
      if (DS.SidebarWorkspaces && typeof DS.SidebarWorkspaces.setEnabled === "function") DS.SidebarWorkspaces.setEnabled(false);
      if (DS.ChatRail && typeof DS.ChatRail.setEnabled === "function") DS.ChatRail.setEnabled(false);
      if (DS.RtlMode && typeof DS.RtlMode.setEnabled === "function") DS.RtlMode.setEnabled(false);
      if (typeof DS.closeComposerAutocomplete === "function") DS.closeComposerAutocomplete();
      return;
    }
    if (DS.ApplyPanel && DS.ApplyPanel.el) DS.ApplyPanel.el.style.display = "";
    if (DS.DiffRenderer) DS.DiffRenderer.processAll();
    if (DS.FileTracker) DS.FileTracker.scanAll();
    if (DS.TurnExporter) DS.TurnExporter.scan();
    if (DS.ChatRail) {
      DS.ChatRail.setEnabled(true);
    }
    if (DS.RtlMode && typeof DS.RtlMode.syncFromAppearance === "function") {
      DS.RtlMode.syncFromAppearance();
    }
    if (DS.QuestionCard) DS.QuestionCard.processAll();
    if (DS.ShellCard) DS.ShellCard.processAll();
    // Let the panel's own signature check skip no-op renders. Forcing a full
    // render here creates DOM mutations that feed back into this observer.
    if (DS.ApplyPanel) DS.ApplyPanel.refresh(false);
  }

  function startObserver() {
    let pending = false;
    const observer = new MutationObserver(() => {
      mountButtons();
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        processPageFeatures();
      }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    window.addEventListener("ds-extension-toggle", (event) => {
      const chatId = event && event.detail && event.detail.chatId;
      if (chatId && String(chatId) !== String(utils.getChatId())) return;
      mountButtons();
      processPageFeatures();
      if (DS.ChatToggle) DS.ChatToggle.renderButton();
    });

    window.addEventListener("ds:toolbar-order-change", () => {
      const bar = findToggleBar();
      if (bar && DS.Appearance && typeof DS.Appearance.applyToolbarOrder === "function") {
        DS.Appearance.applyToolbarOrder(bar);
      }
    });

    mountButtons();
    processPageFeatures();
  }

  function applySavedState() {
    const saved = Storage.load();
    if (!saved) return;
    if (utils.isValidMode(saved.mode)) state.mode = saved.mode;
    if (Array.isArray(saved.pinnedSkills)) {
      state.pinnedSkills = new Set(saved.pinnedSkills);
      for (const n of saved.pinnedSkills) state.activeSkills.add(n);
    }
    if (Array.isArray(saved.disabledChats)) {
      state.disabledChats = new Set(saved.disabledChats.map(String));
    }
  }

  function syncUiFromState() {
    if (DS.ModeButton) DS.ModeButton.render();
    if (DS.SkillsPanel) DS.SkillsPanel.renderButton();
  }

  async function boot() {
    applySavedState();

    if (DS.Skills) await DS.Skills.ensureLoaded();
    state.sentChats = Storage.loadSentChats();
    // Defensive: a stale core.js (browser cache, partial patch) would leave
    // these helpers undefined and kill boot. Fall back to empty maps so the
    // extension keeps working; rules will simply be re-sent each turn.
    state.sentRules =
      typeof Storage.loadSentRules === "function" ? Storage.loadSentRules() : {};
    state.sentModes =
      typeof Storage.loadSentModes === "function" ? Storage.loadSentModes() : {};
    state.sentShells =
      typeof Storage.loadSentShells === "function" ? Storage.loadSentShells() : {};
    state.sentWorkspaces =
      typeof Storage.loadSentWorkspaces === "function" ? Storage.loadSentWorkspaces() : {};

    if (DS.FileInterceptor) DS.FileInterceptor.init();
    if (DS.Notifications) DS.Notifications.init();
    if (DS.ChatStateWatcher) DS.ChatStateWatcher.start();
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
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();