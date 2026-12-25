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
    subtitle.textContent = "Configure appearance, command execution, and workspace behavior.";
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
      { id: "appearance", label: "Appearance", icon: "◐" },
      { id: "notifications", label: "Notifications", icon: "◎" },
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

    const appearance = document.createElement("section");
    appearance.className = "ds-shell-settings__section";
    appearance.dataset.settingsSection = "appearance";
    const appearanceTitle = document.createElement("h3");
    appearanceTitle.textContent = "Pick a theme color";
    const appearanceDesc = document.createElement("p");
    appearanceDesc.textContent = "Choose a base mode swatch or custom accent color. Light and dark polarity follows DeepSeek automatically.";

    const styleApi = DS.Appearance;
    const swatches = styleApi && Array.isArray(styleApi.THEME_SWATCHES) ? styleApi.THEME_SWATCHES : [];
    const swatchGrid = document.createElement("div");
    swatchGrid.className = "ds-theme-grid";
    swatchGrid.setAttribute("role", "radiogroup");
    swatchGrid.setAttribute("aria-label", "Pick a theme color");

    const swatchReadout = document.createElement("div");
    swatchReadout.className = "ds-shell-settings__note";

    const swatchBtns = [];
    for (const item of swatches) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ds-theme-swatch";
      btn.dataset.swatchId = item.id;
      btn.title = item.label;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-label", item.label);
      btn.innerHTML =
        `<span class="ds-theme-swatch__circle" aria-hidden="true" style="--sw-top:${item.top};--sw-left:${item.left};--sw-right:${item.right};"></span>` +
        `<span class="ds-theme-swatch__check" aria-hidden="true"><svg viewBox="0 0 16 16" width="11" height="11" fill="none"><path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
      btn.addEventListener("click", () => {
        if (!styleApi || !styleApi.selectThemeSwatch) return;
        styleApi.selectThemeSwatch(item.id);
        syncSwatchUi();
        syncRadiusUi();
      });
      swatchBtns.push({ btn, item });
      swatchGrid.appendChild(btn);
    }

    // Custom color picker tile styled as Chrome's eyedropper circle.
    const customWrap = document.createElement("label");
    customWrap.className = "ds-theme-swatch ds-theme-swatch--custom";
    customWrap.title = "Custom color";
    customWrap.setAttribute("aria-label", "Pick a custom theme color");
    const customInput = document.createElement("input");
    customInput.type = "color";
    customInput.className = "ds-theme-swatch__picker";
    customInput.value = "#3b82f6";
    const customCircle = document.createElement("span");
    customCircle.className = "ds-theme-swatch__custom-circle";
    customCircle.setAttribute("aria-hidden", "true");
    customCircle.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>';
    const customCheck = document.createElement("span");
    customCheck.className = "ds-theme-swatch__check";
    customCheck.setAttribute("aria-hidden", "true");
    customCheck.innerHTML = '<svg viewBox="0 0 16 16" width="11" height="11" fill="none"><path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    customInput.addEventListener("input", () => {
      if (!styleApi || !styleApi.selectThemeSwatch) return;
      styleApi.selectThemeSwatch(customInput.value);
      syncSwatchUi();
    });
    customWrap.append(customInput, customCircle, customCheck);
    swatchGrid.appendChild(customWrap);

    function syncSwatchUi() {
      const style = styleApi ? styleApi.getStyle() : "editorial";
      const accent = styleApi && styleApi.getAccent ? styleApi.getAccent() : null;
      const isCustomHex = !!(accent && accent.startsWith("#"));
      const activeId = accent || style;
      for (const entry of swatchBtns) {
        const active = !isCustomHex && entry.item.id === activeId;
        entry.btn.classList.toggle("is-active", active);
        entry.btn.setAttribute("aria-checked", active ? "true" : "false");
      }
      customWrap.classList.toggle("is-active", isCustomHex);
      if (isCustomHex) customInput.value = accent;
      const activeItem = swatches.find((s) => s.id === activeId);
      swatchReadout.textContent = isCustomHex
        ? ("Active: Custom (" + accent + ")")
        : ("Active: " + (activeItem ? activeItem.label : activeId) + " · Switch anytime with /style 01, /style 02, or /style toggle.");
    }
    syncSwatchUi();

    const styleNote = swatchReadout;

    // Corner sharpness slider affecting all extension and host boxes live.
    const radiusHeading = document.createElement("h3");
    radiusHeading.className = "ds-shell-settings__subhead";
    radiusHeading.textContent = "Corner sharpness";
    const radiusDesc = document.createElement("p");
    radiusDesc.textContent = "Adjust corner radius for cards, buttons, inputs, bubbles, and toolbar boxes.";

    const radiusPanel = document.createElement("div");
    radiusPanel.className = "ds-radius-panel";
    const radiusHead = document.createElement("div");
    radiusHead.className = "ds-order-slider-head";
    const radiusLabel = document.createElement("span");
    radiusLabel.className = "ds-order-slider-label";
    radiusLabel.textContent = "All boxes corner radius";
    const radiusReadout = document.createElement("span");
    radiusReadout.className = "ds-order-slider-pos";
    radiusHead.append(radiusLabel, radiusReadout);

    const radiusSlider = document.createElement("input");
    radiusSlider.type = "range";
    radiusSlider.className = "ds-order-slider";
    radiusSlider.min = String(styleApi && typeof styleApi.RADIUS_MIN === "number" ? styleApi.RADIUS_MIN : 0);
    radiusSlider.max = String(styleApi && typeof styleApi.RADIUS_MAX === "number" ? styleApi.RADIUS_MAX : 24);
    radiusSlider.step = "1";
    radiusSlider.setAttribute("aria-label", "Corner sharpness radius in pixels");

    const radiusMarks = document.createElement("div");
    radiusMarks.className = "ds-radius-marks";
    radiusMarks.innerHTML = "<span>0px</span><span>24px</span>";

    const radiusPreviewRow = document.createElement("div");
    radiusPreviewRow.className = "ds-radius-preview";
    radiusPreviewRow.innerHTML =
      '<span class="ds-radius-sample ds-radius-sample--sm">Button</span>' +
      '<span class="ds-radius-sample ds-radius-sample--md">Card</span>' +
      '<span class="ds-radius-sample ds-radius-sample--lg">Composer</span>';

    const radiusActions = document.createElement("div");
    radiusActions.className = "ds-order-actions";
    const resetRadiusBtn = document.createElement("button");
    resetRadiusBtn.type = "button";
    resetRadiusBtn.className = "ds-shell-card__btn ds-order-reset";
    resetRadiusBtn.textContent = "Reset to mode default";
    radiusActions.appendChild(resetRadiusBtn);
    radiusPanel.append(radiusHead, radiusSlider, radiusMarks, radiusPreviewRow, radiusActions);

    function syncRadiusUi(radiusVal) {
      const stored = radiusVal !== undefined ? radiusVal : (styleApi && styleApi.getRadius ? styleApi.getRadius() : null);
      const effective = stored !== null && stored !== undefined
        ? stored
        : (styleApi && styleApi.getDefaultRadiusForStyle ? styleApi.getDefaultRadiusForStyle() : 8);
      radiusSlider.value = String(effective);
      radiusReadout.textContent = stored !== null && stored !== undefined
        ? effective + "px"
        : effective + "px (default)";
      resetRadiusBtn.disabled = stored === null || stored === undefined;
    }

    radiusSlider.addEventListener("input", () => {
      if (!styleApi || !styleApi.setRadius) return;
      const next = styleApi.setRadius(Number(radiusSlider.value));
      syncRadiusUi(next);
    });
    resetRadiusBtn.addEventListener("click", () => {
      if (!styleApi || !styleApi.resetRadius) return;
      styleApi.resetRadius();
      syncRadiusUi(null);
    });
    syncRadiusUi();

    // Character visuals toggle (floating portrait widget + sidebar logo swap).
    const charHeading = document.createElement("h3");
    charHeading.className = "ds-shell-settings__subhead";
    charHeading.textContent = "Character visuals";
    const charDesc = document.createElement("p");
    charDesc.textContent = "Opt-in: show the Rias / Marin floating portraits and swap the sidebar logo when a character style is active.";
    const charSwitch = document.createElement("label");
    charSwitch.className = "ds-shell-settings__switch";
    const charCb = document.createElement("input");
    charCb.type = "checkbox";
    charCb.checked = styleApi && styleApi.getCharacterVisuals ? !!styleApi.getCharacterVisuals() : false;
    const charText = document.createElement("span");
    charText.textContent = "Enable character visuals";
    charCb.addEventListener("change", () => {
      if (styleApi && styleApi.setCharacterVisuals) {
        styleApi.setCharacterVisuals(charCb.checked);
      }
    });
    charSwitch.append(charCb, charText);
    const charBlock = document.createElement("div");
    charBlock.className = "ds-character-visuals-setting";
    charBlock.append(charHeading, charDesc, charSwitch);

    // "Manage characters" button opens the Character Manager modal.
    const manageBtn = document.createElement("button");
    manageBtn.type = "button";
    manageBtn.className = "ds-shell-card__btn";
    manageBtn.textContent = "Manage characters";
    manageBtn.addEventListener("click", () => {
      if (DS.CharacterEditor && DS.CharacterEditor.open) {
        DS.CharacterEditor.open();
      }
    });
    charBlock.appendChild(manageBtn);

    appearance.append(charBlock);

    const onRadiusSync = (event) => {
      if (!overlay.isConnected) {
        window.removeEventListener("ds:radius-change", onRadiusSync);
        return;
      }
      syncRadiusUi(event && event.detail ? event.detail.radius : undefined);
    };
    window.addEventListener("ds:radius-change", onRadiusSync);

    // Toolbar box ordering with live preview strip and pointer drag-and-drop.
    const orderHeading = document.createElement("h3");
    orderHeading.className = "ds-shell-settings__subhead";
    orderHeading.textContent = "Toolbar box order";
    const orderDesc = document.createElement("p");
    orderDesc.textContent = "Drag any box directly with the mouse, or select a box and use the move buttons to reorder your composer bar live.";

    const orderWrap = document.createElement("div");
    orderWrap.className = "ds-order-panel";
    const orderStrip = document.createElement("div");
    orderStrip.className = "ds-order-preview";
    orderStrip.setAttribute("role", "listbox");
    orderStrip.setAttribute("aria-label", "Toolbar box order");

    const orderActions = document.createElement("div");
    orderActions.className = "ds-order-actions";
    const moveLeftBtn = document.createElement("button");
    moveLeftBtn.type = "button";
    moveLeftBtn.className = "ds-shell-card__btn";
    moveLeftBtn.textContent = "Move left";
    const moveRightBtn = document.createElement("button");
    moveRightBtn.type = "button";
    moveRightBtn.className = "ds-shell-card__btn";
    moveRightBtn.textContent = "Move right";
    const resetOrderBtn = document.createElement("button");
    resetOrderBtn.type = "button";
    resetOrderBtn.className = "ds-shell-card__btn ds-order-reset";
    resetOrderBtn.textContent = "Reset order";
    orderActions.append(moveLeftBtn, moveRightBtn, resetOrderBtn);
    orderWrap.append(orderStrip, orderActions);

    const itemLabels = new Map(
      ((styleApi && styleApi.TOOLBAR_ITEMS) || []).map((item) => [item.id, item.label])
    );
    let currentOrder = styleApi && styleApi.getToolbarOrder ? styleApi.getToolbarOrder() : [];
    let selectedBoxId = currentOrder[0] || "";
    let pointerDrag = null;

    function findTargetChipIndex(clientX, clientY, chips) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < chips.length; i++) {
        const r = chips[i].getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          return i;
        }
        const dx = clientX - (r.left + r.width / 2);
        const dy = clientY - (r.top + r.height / 2);
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      return bestIdx;
    }

    function cleanupPointerDrag() {
      if (!pointerDrag) return;
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      if (pointerDrag.ghost) pointerDrag.ghost.remove();
      if (pointerDrag.sourceChip) pointerDrag.sourceChip.classList.remove("is-dragging");
      orderStrip.querySelectorAll(".is-drop-target").forEach((n) => n.classList.remove("is-drop-target"));
      pointerDrag = null;
    }

    function onPointerMove(e) {
      if (!pointerDrag || e.pointerId !== pointerDrag.pointerId) return;
      const dx = e.clientX - pointerDrag.startX;
      const dy = e.clientY - pointerDrag.startY;
      if (!pointerDrag.active) {
        if (dx * dx + dy * dy < 16) return;
        pointerDrag.active = true;
        pointerDrag.sourceChip.classList.add("is-dragging");
        const ghost = pointerDrag.sourceChip.cloneNode(true);
        ghost.classList.remove("is-dragging", "is-drop-target");
        ghost.classList.add("ds-order-ghost");
        ghost.style.width = pointerDrag.rect.width + "px";
        document.body.appendChild(ghost);
        pointerDrag.ghost = ghost;
      }
      e.preventDefault();
      pointerDrag.ghost.style.left = (e.clientX - pointerDrag.offsetX) + "px";
      pointerDrag.ghost.style.top = (e.clientY - pointerDrag.offsetY) + "px";
      const chips = Array.from(orderStrip.querySelectorAll(".ds-order-chip"));
      const targetIdx = findTargetChipIndex(e.clientX, e.clientY, chips);
      pointerDrag.targetIdx = targetIdx;
      chips.forEach((c, i) => {
        c.classList.toggle("is-drop-target", i === targetIdx && c.dataset.boxId !== pointerDrag.id);
      });
    }

    function onPointerUp(e) {
      if (!pointerDrag || e.pointerId !== pointerDrag.pointerId) return;
      const drag = pointerDrag;
      cleanupPointerDrag();
      selectedBoxId = drag.id;
      if (drag.active && drag.targetIdx >= 0 && styleApi && styleApi.moveToolbarItem) {
        const next = styleApi.moveToolbarItem(drag.id, drag.targetIdx);
        renderOrderUi(next);
      } else {
        renderOrderUi(currentOrder);
      }
    }

    function onPointerCancel() {
      cleanupPointerDrag();
    }

    function renderOrderUi(orderOverride) {
      currentOrder = orderOverride || (styleApi && styleApi.getToolbarOrder ? styleApi.getToolbarOrder() : []);
      if (!currentOrder.includes(selectedBoxId)) selectedBoxId = currentOrder[0] || "";
      orderStrip.replaceChildren();
      currentOrder.forEach((id, idx) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ds-order-chip" + (id === selectedBoxId ? " is-selected" : "");
        chip.dataset.boxId = id;
        chip.draggable = false;
        chip.setAttribute("role", "option");
        chip.setAttribute("aria-selected", id === selectedBoxId ? "true" : "false");
        chip.innerHTML = `<span class="ds-order-chip__idx">${idx + 1}</span><span class="ds-order-chip__name">${itemLabels.get(id) || id}</span>`;
        chip.addEventListener("dragstart", (e) => e.preventDefault());
        chip.addEventListener("pointerdown", (e) => {
          if (e.button !== 0 && e.pointerType === "mouse") return;
          e.preventDefault();
          cleanupPointerDrag();
          const rect = chip.getBoundingClientRect();
          pointerDrag = {
            id,
            pointerId: e.pointerId,
            sourceChip: chip,
            startX: e.clientX,
            startY: e.clientY,
            offsetX: e.clientX - rect.left,
            offsetY: e.clientY - rect.top,
            rect,
            active: false,
            targetIdx: idx,
            ghost: null,
          };
          window.addEventListener("pointermove", onPointerMove, true);
          window.addEventListener("pointerup", onPointerUp, true);
          window.addEventListener("pointercancel", onPointerCancel, true);
        });
        chip.addEventListener("keydown", (e) => {
          if (e.key === "ArrowLeft" && idx > 0 && styleApi && styleApi.moveToolbarItem) {
            e.preventDefault();
            selectedBoxId = id;
            renderOrderUi(styleApi.moveToolbarItem(id, idx - 1));
            const focusEl = orderStrip.querySelector(`[data-box-id="${id}"]`);
            if (focusEl) focusEl.focus();
          } else if (e.key === "ArrowRight" && idx < currentOrder.length - 1 && styleApi && styleApi.moveToolbarItem) {
            e.preventDefault();
            selectedBoxId = id;
            renderOrderUi(styleApi.moveToolbarItem(id, idx + 1));
            const focusEl = orderStrip.querySelector(`[data-box-id="${id}"]`);
            if (focusEl) focusEl.focus();
          }
        });
        orderStrip.appendChild(chip);
      });

      const pos = currentOrder.indexOf(selectedBoxId);
      moveLeftBtn.disabled = pos <= 0;
      moveRightBtn.disabled = pos < 0 || pos >= currentOrder.length - 1;
    }

    moveLeftBtn.addEventListener("click", () => {
      const pos = currentOrder.indexOf(selectedBoxId);
      if (pos > 0 && styleApi && styleApi.moveToolbarItem) {
        renderOrderUi(styleApi.moveToolbarItem(selectedBoxId, pos - 1));
      }
    });
    moveRightBtn.addEventListener("click", () => {
      const pos = currentOrder.indexOf(selectedBoxId);
      if (pos >= 0 && pos < currentOrder.length - 1 && styleApi && styleApi.moveToolbarItem) {
        renderOrderUi(styleApi.moveToolbarItem(selectedBoxId, pos + 1));
      }
    });
    resetOrderBtn.addEventListener("click", () => {
      if (!styleApi || !styleApi.resetToolbarOrder) return;
      renderOrderUi(styleApi.resetToolbarOrder());
    });
    renderOrderUi(currentOrder);

    // Right-side message rail style selector (C default, A, B).
    const railHeading = document.createElement("h3");
    railHeading.className = "ds-shell-settings__subhead";
    railHeading.textContent = "Message rail style";
    const railDesc = document.createElement("p");
    railDesc.textContent = "Choose how the right-side conversation jump rail looks and previews turns.";

    const railOptions = styleApi && Array.isArray(styleApi.RAIL_STYLES) ? styleApi.RAIL_STYLES : [];
    const railGrid = document.createElement("div");
    railGrid.className = "ds-style-grid";
    railGrid.setAttribute("role", "radiogroup");
    railGrid.setAttribute("aria-label", "Message rail style");

    const railCards = [];
    for (const item of railOptions) {
      const card = document.createElement("label");
      card.className = "ds-style-card";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "ds-rail-style";
      radio.value = item.id;
      const top = document.createElement("div");
      top.className = "ds-style-card__top";
      const title = document.createElement("strong");
      title.textContent = item.label + (item.id === (styleApi && styleApi.DEFAULT_RAIL_STYLE) ? " (default)" : "");
      top.appendChild(title);
      const small = document.createElement("small");
      small.textContent = item.desc;
      card.append(radio, top, small);
      radio.addEventListener("change", () => {
        if (!radio.checked || !styleApi || !styleApi.setRailStyle) return;
        styleApi.setRailStyle(item.id);
        syncRailUi(item.id);
      });
      railCards.push({ card, radio, id: item.id });
      railGrid.appendChild(card);
    }

    function syncRailUi(val) {
      const active = val || (styleApi && styleApi.getRailStyle ? styleApi.getRailStyle() : "ruler");
      for (const entry of railCards) {
        const on = entry.id === active;
        entry.radio.checked = on;
        entry.card.classList.toggle("is-active", on);
      }
    }
    syncRailUi();

    const onRailSync = (event) => {
      if (!overlay.isConnected) {
        window.removeEventListener("ds:rail-style-change", onRailSync);
        return;
      }
      syncRailUi(event && event.detail ? event.detail.railStyle : undefined);
    };
    window.addEventListener("ds:rail-style-change", onRailSync);

    appearance.append(appearanceTitle, appearanceDesc, swatchGrid, styleNote, railHeading, railDesc, railGrid, radiusHeading, radiusDesc, radiusPanel, orderHeading, orderDesc, orderWrap);

    const onOrderSync = (event) => {
      if (!overlay.isConnected) {
        window.removeEventListener("ds:toolbar-order-change", onOrderSync);
        return;
      }
      renderOrderUi(event && event.detail && event.detail.order);
    };
    window.addEventListener("ds:toolbar-order-change", onOrderSync);

    // Notifications section with persisted toggles, test button, and history.
    const notifications = document.createElement("section");
    notifications.className = "ds-shell-settings__section";
    notifications.dataset.settingsSection = "notifications";
    const notifTitle = document.createElement("h3");
    notifTitle.textContent = "Notifications";
    const notifDesc = document.createElement("p");
    notifDesc.textContent = "Control browser alerts for finished responses, continue prompts, and errors. Clicking a Chrome notification jumps back to its tab.";
    notifications.append(notifTitle, notifDesc);

    const notifyApi = DS.Notifications;
    const notifCfg = notifyApi && notifyApi.getConfig ? notifyApi.getConfig() : {
      enabled: true, finish: true, continue: true, error: true, notifyWhenFocused: false, inPageToast: true,
    };
    const notifCheckboxes = [];
    function makeNotifSwitch(key, labelText, isMaster) {
      const wrap = document.createElement("label");
      wrap.className = "ds-shell-settings__switch ds-notif-switch";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!notifCfg[key];
      const text = document.createElement("span");
      text.textContent = labelText;
      cb.addEventListener("change", () => {
        if (notifyApi && notifyApi.setConfig) {
          notifyApi.setConfig({ [key]: cb.checked });
        }
        if (isMaster) {
          for (const entry of notifCheckboxes) {
            if (!entry.isMaster) entry.cb.disabled = !cb.checked;
          }
        }
      });
      notifCheckboxes.push({ key, cb, isMaster: !!isMaster });
      wrap.append(cb, text);
      return wrap;
    }

    const masterSwitch = makeNotifSwitch("enabled", "Enable desktop notifications", true);
    const eventBox = document.createElement("fieldset");
    eventBox.className = "ds-shell-settings__field";
    const eventLegend = document.createElement("legend");
    eventLegend.className = "ds-shell-settings__label";
    eventLegend.textContent = "Alert triggers and delivery";
    eventBox.append(
      eventLegend,
      makeNotifSwitch("finish", "Response ready", false),
      makeNotifSwitch("continue", "Continue button available", false),
      makeNotifSwitch("error", "Errors and rate limits", false),
      makeNotifSwitch("notifyWhenFocused", "Notify even when this tab is focused", false),
      makeNotifSwitch("inPageToast", "Fall back to in-page toast if OS notifications fail", false)
    );
    for (const entry of notifCheckboxes) {
      if (!entry.isMaster) entry.cb.disabled = !notifCfg.enabled;
    }

    const testRow = document.createElement("div");
    testRow.className = "ds-notif-actions";
    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.className = "ds-shell-settings__btn--primary";
    testBtn.textContent = "Send test notification";
    const clearHistBtn = document.createElement("button");
    clearHistBtn.type = "button";
    clearHistBtn.className = "ds-shell-card__btn";
    clearHistBtn.textContent = "Clear log";
    const testStatus = document.createElement("span");
    testStatus.className = "ds-notif-status";
    testRow.append(testBtn, clearHistBtn, testStatus);

    const histBox = document.createElement("div");
    histBox.className = "ds-notif-history";
    function renderHistory() {
      const items = notifyApi && notifyApi.getHistory ? notifyApi.getHistory() : [];
      histBox.replaceChildren();
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "ds-notif-history__empty";
        empty.textContent = "No notifications sent in this tab yet. Click Send test notification to verify alerts.";
        histBox.appendChild(empty);
        return;
      }
      for (const item of items) {
        const row = document.createElement("div");
        row.className = "ds-notif-history__row";
        const time = new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        const main = document.createElement("span");
        main.className = "ds-notif-history__main";
        main.textContent = item.title + (item.body ? " - " + item.body : "");
        const meta = document.createElement("span");
        meta.className = "ds-notif-history__meta" + (item.status === "error" ? " is-error" : "");
        meta.textContent = time + " · " + item.status;
        row.append(main, meta);
        histBox.appendChild(row);
      }
    }
    testBtn.addEventListener("click", async () => {
      if (!notifyApi || !notifyApi.test) return;
      testBtn.disabled = true;
      testStatus.textContent = "Sending…";
      const res = await notifyApi.test("Test notification", "If you see this, alerts and click-to-focus are ready.");
      testBtn.disabled = false;
      testStatus.textContent = res && res.ok ? ("Sent via " + (res.via || "chrome") + ".") : ((res && res.error) || "Failed.");
      testStatus.classList.toggle("is-error", !(res && res.ok));
      renderHistory();
    });
    clearHistBtn.addEventListener("click", () => {
      if (notifyApi && notifyApi.clearHistory) notifyApi.clearHistory();
      renderHistory();
    });
    const onNotifHist = () => {
      if (!overlay.isConnected) {
        window.removeEventListener("ds:notifications-history-change", onNotifHist);
        return;
      }
      renderHistory();
    };
    window.addEventListener("ds:notifications-history-change", onNotifHist);
    renderHistory();

    notifications.append(masterSwitch, eventBox, testRow, histBox);

    const onStyleSync = () => {
      if (!overlay.isConnected) {
        window.removeEventListener("ds:style-change", onStyleSync);
        window.removeEventListener("ds:accent-change", onStyleSync);
        return;
      }
      syncSwatchUi();
      syncRadiusUi();
    };
    window.addEventListener("ds:style-change", onStyleSync);
    window.addEventListener("ds:accent-change", onStyleSync);

    content.append(general, appearance, notifications, workspace, safety);
    body.append(nav, content);
    shell.append(header, body);
    overlay.appendChild(shell);
    overlay.addEventListener("pointerdown", (event) => { if (event.target === overlay) close(); });
    switchSection("general");
    return overlay;
  }

  DS.ShellSettings = { BUTTON_CLASS, createButton, renderButton, toggle, close };
})();
