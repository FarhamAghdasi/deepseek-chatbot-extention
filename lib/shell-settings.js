(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BUTTON_CLASS = "ds-shell-toggle-button";
  let overlayEl = null;
  let previousFocus = null;

  function close() {
    if (!overlayEl) return;
    const closing = overlayEl;
    overlayEl = null;
    window.removeEventListener("keydown", onKeydown, true);
    closing.remove();
    document.documentElement.classList.remove("ds-settings-open");
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
    previousFocus = null;
  }

  function onKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  function renderButton(btn) {
    const target = btn || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;
    const cfg = DS.ShellConfig ? DS.ShellConfig.load() : { policy: "manual" };
    const enabled = cfg.enabled !== false;
    target.innerHTML = `<span class="ds-toolbar-icon" aria-hidden="true">⌘</span><span class="ds-toolbar-label">${enabled ? "Shell" : "Shell off"}</span>`;
    target.dataset.state = !enabled ? "blocked" : cfg.policy === "blocked" ? "blocked" : cfg.policy === "auto" ? "auto" : "on";
    target.title = "Shell settings — " + (enabled ? "policy: " + (cfg.policy || "manual") : "disabled");
    target.setAttribute("aria-label", target.title);
  }

  function createButton() {
    if (DS.utils.loadStyles) DS.utils.loadStyles("styles/shell.css");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = BUTTON_CLASS;
    renderButton(btn);
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle(btn);
    });
    return btn;
  }

  function toggle() {
    if (overlayEl) { close(); return; }
    if (DS.utils.isChatDisabled && DS.utils.isChatDisabled()) return;
    if (DS.utils.loadStyles) DS.utils.loadStyles("styles/shell.css");
    previousFocus = document.activeElement;
    overlayEl = buildPanel();
    document.body.appendChild(overlayEl);
    document.documentElement.classList.add("ds-settings-open");
    window.addEventListener("keydown", onKeydown, true);
    requestAnimationFrame(() => {
      if (!overlayEl) return;
      overlayEl.classList.add("is-visible");
      const first = overlayEl.querySelector(".ds-shell-settings__close");
      if (first) first.focus();
    });
  }

  function buildRadio(label, key, current, options) {
    const wrap = document.createElement("fieldset");
    wrap.className = "ds-shell-settings__field ds-shell-settings__field--" + key;
    const legend = document.createElement("legend");
    legend.className = "ds-shell-settings__label";
    legend.textContent = label;
    wrap.appendChild(legend);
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
      const copy = document.createElement("span");
      copy.textContent = text;
      row.append(input, copy);
      wrap.appendChild(row);
    }
    return wrap;
  }

  function buildPanel() {
    const cfg = DS.ShellConfig.load();
    const overlay = document.createElement("div");
    overlay.className = "ds-shell-settings ds-extension-ui";
    overlay.setAttribute("role", "presentation");

    const shell = document.createElement("section");
    shell.className = "ds-shell-settings__shell";
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-modal", "true");
    shell.setAttribute("aria-label", "Shell settings");

    const header = document.createElement("header");
    header.className = "ds-shell-settings__topbar";
    const headingWrap = document.createElement("div");
    headingWrap.className = "ds-shell-settings__heading";
    const eyebrow = document.createElement("span");
    eyebrow.textContent = "DEEPSEEK EXTENSION";
    const title = document.createElement("h2");
    title.textContent = "Shell settings";
    const subtitle = document.createElement("p");
    subtitle.textContent = "Configure command execution and workspace behavior.";
    headingWrap.append(eyebrow, title, subtitle);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ds-shell-settings__close";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "Close settings");
    closeBtn.addEventListener("click", close);
    header.append(headingWrap, closeBtn);

    const body = document.createElement("div");
    body.className = "ds-shell-settings__body";
    const nav = document.createElement("nav");
    nav.className = "ds-shell-settings__nav";
    nav.setAttribute("aria-label", "Shell settings sections");
    const content = document.createElement("div");
    content.className = "ds-shell-settings__content";

    const sections = [
      { id: "general", label: "General", icon: "◉" },
      { id: "workspace", label: "Workspace", icon: "▣" },
      { id: "safety", label: "Execution policy", icon: "◇" },
    ];
    function switchSection(id) {
      nav.querySelectorAll("button").forEach((button) => {
        const active = button.dataset.section === id;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-current", active ? "page" : "false");
      });
      content.querySelectorAll("[data-settings-section]").forEach((section) => {
        section.hidden = section.dataset.settingsSection !== id;
      });
    }
    sections.forEach((section) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.section = section.id;
      button.innerHTML = `<span aria-hidden="true">${section.icon}</span><span>${section.label}</span>`;
      button.addEventListener("click", () => switchSection(section.id));
      nav.appendChild(button);
    });

    const general = document.createElement("section");
    general.className = "ds-shell-settings__section";
    general.dataset.settingsSection = "general";
    const generalTitle = document.createElement("h3");
    generalTitle.textContent = "Shell availability";
    const generalDesc = document.createElement("p");
    generalDesc.textContent = "Enable or disable the extension's local command runner for this browser profile.";
    const enableWrap = document.createElement("label");
    enableWrap.className = "ds-shell-settings__switch";
    const enableCb = document.createElement("input");
    enableCb.type = "checkbox";
    enableCb.checked = cfg.enabled !== false;
    const switchText = document.createElement("span");
    switchText.textContent = "Enable shell commands";
    enableCb.addEventListener("change", () => {
      const next = DS.ShellConfig.load();
      next.enabled = enableCb.checked;
      DS.ShellConfig.save(next);
      renderButton();
      general.querySelectorAll(".ds-shell-settings__policy-control input").forEach((input) => { input.disabled = !enableCb.checked; });
    });
    enableWrap.append(enableCb, switchText);
    general.append(generalTitle, generalDesc, enableWrap);

    const policy = buildRadio("Default execution policy", "policy", cfg.policy, [
      ["manual", "Manual approval — review each command before running"],
      ["auto", "Automatic — run commands without per-command approval"],
      ["blocked", "Blocked — never execute shell commands"],
    ]);
    policy.classList.add("ds-shell-settings__policy-control");
    policy.querySelectorAll("input").forEach((input) => { input.disabled = cfg.enabled === false; });
    general.appendChild(policy);

    const workspace = document.createElement("section");
    workspace.className = "ds-shell-settings__section";
    workspace.dataset.settingsSection = "workspace";
    const workspaceTitle = document.createElement("h3");
    workspaceTitle.textContent = "Working directory";
    const workspaceDesc = document.createElement("p");
    workspaceDesc.textContent = "Optionally provide an absolute path for the native host to use as the command working directory.";
    workspace.append(workspaceTitle, workspaceDesc);
    const wsWrap = document.createElement("label");
    wsWrap.className = "ds-shell-settings__field";
    const wsLabel = document.createElement("span");
    wsLabel.className = "ds-shell-settings__label";
    wsLabel.textContent = "Workspace absolute path";
    const wsInput = document.createElement("input");
    wsInput.type = "text";
    wsInput.className = "ds-shell-settings__input";
    wsInput.placeholder = "/home/me/project";
    const info = window.DSWorkspace && window.DSWorkspace.getInfo ? window.DSWorkspace.getInfo() : null;
    const wsName = info && info.name ? info.name : (window.DSWorkspace?.getName ? window.DSWorkspace.getName() : null);
    wsInput.value = wsName ? (cfg.workspacePaths?.[wsName] || "") : "";
    wsInput.disabled = !wsName;
    wsInput.addEventListener("change", () => {
      if (wsName) DS.ShellConfig.setWorkspacePath(wsName, wsInput.value.trim());
    });
    wsWrap.append(wsLabel, wsInput);
    workspace.appendChild(wsWrap);
    if (!wsName) {
      const note = document.createElement("div");
      note.className = "ds-shell-settings__note";
      note.textContent = "No workspace is bound to this chat. Attach a folder in Workspace Center to configure a working directory.";
      workspace.appendChild(note);
    }
    workspace.appendChild(buildRadio("Auto-send command results", "autoSend", cfg.autoSend, [
      ["never", "Never — I will review and send results manually"],
      ["confirm", "Confirm before sending (not currently available)"],
      ["auto", "Automatically send results (not currently available)"],
    ]));

    const safety = document.createElement("section");
    safety.className = "ds-shell-settings__section";
    safety.dataset.settingsSection = "safety";
    const safetyTitle = document.createElement("h3");
    safetyTitle.textContent = "Execution environment";
    const safetyDesc = document.createElement("p");
    safetyDesc.textContent = "Commands run through the locally installed native host. Review generated commands before approving them.";
    const host = document.createElement("div");
    host.className = "ds-shell-settings__host";
    host.textContent = "Native host: checking connection…";
    if (DS.ShellExecutor) {
      DS.ShellExecutor.ping().then((result) => {
        if (!host.isConnected) return;
        host.textContent = "Native host connected · v" + (result?.version || "?") + " · " + (result?.platform || "unknown platform");
        host.classList.add("is-connected");
      }, (error) => {
        if (!host.isConnected) return;
        host.textContent = "Native host unavailable · " + (error?.message || "connection failed");
        host.classList.add("is-error");
      });
    }
    const safetyNote = document.createElement("div");
    safetyNote.className = "ds-shell-settings__note";
    safetyNote.textContent = "The extension applies its command restrictions before forwarding a command. Automatic execution is not recommended for unreviewed output.";
    safety.append(safetyTitle, safetyDesc, host, safetyNote);

    content.append(general, workspace, safety);
    body.append(nav, content);
    shell.append(header, body);
    overlay.appendChild(shell);
    overlay.addEventListener("pointerdown", (event) => { if (event.target === overlay) close(); });
    switchSection("general");
    return overlay;
  }

  DS.ShellSettings = { BUTTON_CLASS, createButton, renderButton, toggle, close };
})();
