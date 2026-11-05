/**
 * Toolbar mode toggle: cycles Off -> Plan -> Build -> Off.
 */
(function () {
  "use strict";
  const DS = window.DS;
  const { CONFIG, state, utils } = DS;

  const BUTTON_CLASS = "ds-mode-toggle-button";

  function render(btn) {
    const target = btn || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;
    const mode = state.mode;
    // Fall back to a neutral label when MODE_META has no entry for the
    // current mode (e.g. a mode was removed or a partial config update).
    // render() runs from event handlers; throwing here would leave the
    // button half-updated with stale data-mode/label.
    const meta =
      (CONFIG.MODE_META && CONFIG.MODE_META[mode]) || {
        label: mode ? String(mode) : "Mode",
        title: "Click to switch mode.",
      };
    target.dataset.mode = mode || "";
    const icons = { off: "⏻", plan: "◷", build: "⌘", compact: "≡" };
    target.innerHTML = `<span class="ds-toolbar-icon" aria-hidden="true">${icons[mode] || "◈"}</span><span class="ds-mode-dot"></span><span class="ds-toolbar-label">${meta.label}</span>`;
    target.setAttribute(
      "aria-pressed",
      mode && mode !== CONFIG.MODE_OFF ? "true" : "false"
    );
    target.setAttribute("title", meta.title);
  }

  function create() {
    const btn = document.createElement("div");
    btn.className = BUTTON_CLASS;
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    render(btn);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = CONFIG.MODE_CYCLE.indexOf(state.mode);
      state.mode = CONFIG.MODE_CYCLE[(idx + 1) % CONFIG.MODE_CYCLE.length];
      utils.persistState();
      render(btn);
    });

    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        btn.click();
      }
    });

    return btn;
  }

  DS.ModeButton = { create, render, BUTTON_CLASS };
})();