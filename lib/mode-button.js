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
    const meta = CONFIG.MODE_META[state.mode];
    target.dataset.mode = state.mode;
    target.innerHTML = `<span class="ds-mode-dot"></span><span>${meta.label}</span>`;
    target.setAttribute("aria-pressed", state.mode !== CONFIG.MODE_OFF ? "true" : "false");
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