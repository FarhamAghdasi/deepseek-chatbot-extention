(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BUTTON_CLASS = "ds-shell-toggle-button";
  let panelEl = null;
  let outsideHandler = null;

  function close() {
    if (panelEl) panelEl.remove();
    panelEl = null;
    if (outsideHandler) {
      document.removeEventListener("mousedown", outsideHandler, true);
      outsideHandler = null;
    }
  }

  function renderButton(btn) {
    const target = btn || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;
    const cfg = DS.ShellConfig ? DS.ShellConfig.load() : { policy: "manual" };
    const enabled = cfg.enabled !== false;
    target.innerHTML = `<span class="ds-toolbar-icon" aria-hidden="true">⌘</span><span class="ds-toolbar-label">${enabled ? "Shell" : "Shell off"}</span>`;
    target.dataset.state = !enabled
      ? "blocked"
      : cfg.policy === "blocked"
        ? "blocked"
        : cfg.policy === "auto"
          ? "auto"
          : "on";
    target.title =
      "Shell settings — " +
      (enabled ? "policy: " + (cfg.policy || "manual") : "disabled");
  }

  function createButton() {
    if (DS.utils.loadStyles) DS.utils.loadStyles("styles/shell.css");
    const btn = document.createElement("div");
    btn.className = BUTTON_CLASS;
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    renderButton(btn);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggle(btn);
    });
    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        btn.click();
      }
    });
    return btn;
  }

  function toggle(anchor) {
    if (panelEl) {
      close();
      return;
    }
    if (DS.utils.isChatDisabled && DS.utils.isChatDisabled()) return;
    if (DS.utils.loadStyles) DS.utils.loadStyles("styles/shell.css");
    panelEl = buildPanel();
    panelEl.setAttribute("data-ds-anim", "in");
    document.body.appendChild(panelEl);
    panelEl.style.position = "fixed";
    panelEl.style.visibility = "hidden";
    panelEl.style.left = "0px";
    panelEl.style.top = "0px";

    const rect = anchor.getBoundingClientRect();
    const pr = panelEl.getBoundingClientRect();
    let left = Math.min(rect.left, window.innerWidth - pr.width - 8);
    if (left < 8) left = 8;
    let top = rect.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - pr.height - 6);
    }
    panelEl.style.left = left + "px";
    panelEl.style.top = top + "px";
    panelEl.style.visibility = "visible";

    setTimeout(() => {
      if (!panelEl) return;
      outsideHandler = (ev) => {
        if (panelEl && !panelEl.contains(ev.target) && ev.target !== anchor) close();
      };
      document.addEventListener("mousedown", outsideHandler, true);
    }, 0);
  }

  function buildRadio(label, key, current, options) {
    const wrap = document.createElement("div");
    wrap.className = "ds-shell-settings__field ds-shell-settings__field--" + key;
    const lbl = document.createElement("div");
    lbl.className = "ds-shell-settings__label";
    lbl.textContent = label;
    wrap.appendChild(lbl);
    for (const [value, text] of options) {
      const row = document.createElement("label");
      row.className = "ds-shell-settings__radio";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "ds-shell-" + key;
      input.value = value;
      input.checked = current === value;
      input.addEventListener("change", () => {
        if (!input.checked) return;
        const next = DS.ShellConfig.load();
        next[key] = value;
        DS.ShellConfig.save(next);
        renderButton();
      });
      row.appendChild(input);
      row.appendChild(document.createTextNode(" " + text));
      wrap.appendChild(row);
    }
    return wrap;
  }

  function buildPanel() {
    const cfg = DS.ShellConfig.load();
    const panel = document.createElement("div");
    panel.className = "ds-shell-settings";

    const header = document.createElement("div");
    header.className = "ds-shell-settings__header";
    header.textContent = "Shell settings";
    panel.appendChild(header);

    const enableWrap = document.createElement("label");
    enableWrap.className = "ds-shell-settings__radio ds-shell-settings__enable";
    const enableCb = document.createElement("input");
    enableCb.type = "checkbox";
    enableCb.checked = cfg.enabled !== false;
    enableCb.addEventListener("change", () => {
      const next = DS.ShellConfig.load();
      next.enabled = enableCb.checked;
      DS.ShellConfig.save(next);
      renderButton();
      const policyField = panel.querySelector(".ds-shell-settings__field--policy");
      if (policyField) {
        policyField.querySelectorAll("input").forEach((el) => {
          el.disabled = !enableCb.checked;
        });
      }
    });
    enableWrap.appendChild(enableCb);
    enableWrap.appendChild(document.createTextNode(" Enable shell commands"));
    panel.appendChild(enableWrap);

    const host = document.createElement("div");
    host.className = "ds-shell-settings__host";
    host.textContent = "Host: checking...";
    panel.appendChild(host);
    if (DS.ShellExecutor) {
      DS.ShellExecutor.ping().then(
        (r) => {
          host.textContent =
            "Host: v" +
            (r && r.version ? r.version : "?") +
            " (" +
            (r && r.platform ? r.platform : "?") +
            ")";
          host.classList.add("ds-shell-settings__host--ok");
        },
        (err) => {
          host.textContent =
            "Host: " + (err && err.message ? err.message : "unavailable");
          host.classList.add("ds-shell-settings__host--err");
        }
      );
    }

    const policyField = buildRadio("Policy", "policy", cfg.policy, [
      ["manual", "Manual — approve each command"],
      ["auto", "Auto — run every command without asking"],
      ["blocked", "Blocked — do not execute"],
    ]);
    policyField.querySelectorAll("input").forEach((el) => {
      el.disabled = cfg.enabled === false;
    });
    panel.appendChild(policyField);
    panel.appendChild(
      buildRadio("Auto-send (MVP: disabled)", "autoSend", cfg.autoSend, [
        ["never", "Never — user clicks Send results"],
        ["confirm", "Confirm (not yet wired)"],
        ["auto", "Auto (not yet wired)"],
      ])
    );

    const wsWrap = document.createElement("div");
    wsWrap.className = "ds-shell-settings__field";
    const wsLabel = document.createElement("label");
    wsLabel.className = "ds-shell-settings__label";
    wsLabel.textContent = "Workspace absolute path (optional cwd)";
    const wsInput = document.createElement("input");
    wsInput.type = "text";
    wsInput.className = "ds-shell-settings__input";
    wsInput.placeholder = "/home/me/project";
    const wsName =
      window.DSWorkspace && window.DSWorkspace.getName
        ? window.DSWorkspace.getName()
        : null;
    wsInput.value = wsName ? cfg.workspacePaths[wsName] || "" : "";
    wsInput.disabled = !wsName;
    wsInput.addEventListener("change", () => {
      if (!wsName) return;
      DS.ShellConfig.setWorkspacePath(wsName, wsInput.value.trim());
    });
    wsLabel.appendChild(wsInput);
    wsWrap.appendChild(wsLabel);
    if (!wsName) {
      const note = document.createElement("div");
      note.className = "ds-shell-settings__note";
      note.textContent = "Attach a workspace folder to set its absolute path.";
      wsWrap.appendChild(note);
    }
    panel.appendChild(wsWrap);

    const help = document.createElement("div");
    help.className = "ds-shell-settings__note";
    help.textContent =
      "Requires the native host (native-host/README.md). Denylisted " +
      "commands are always blocked. Auto-send is not wired in MVP.";
    panel.appendChild(help);

    return panel;
  }

  DS.ShellSettings = { BUTTON_CLASS, createButton, renderButton, toggle, close };
})();