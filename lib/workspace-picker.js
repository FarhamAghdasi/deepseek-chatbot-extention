/**
 * Full-screen workspace center. It combines per-chat workspace selection,
 * persistent workspace management, and the workspace -> chats tree view.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BUTTON_CLASS = "ds-workspace-toggle-button";
  let overlayEl = null;
  let panelEl = null;
  let contentEl = null;
  let navEl = null;
  let activeTab = "overview";
  let selectedWorkspaceId = null;
  let previousOverflow = "";
  let keyHandler = null;

  const $ = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };

  function registry() { return DS.WorkspaceRegistry || null; }
  function currentChatId() { return DS.utils?.getChatId?.() || "default"; }

  function close() {
    if (overlayEl) overlayEl.remove();
    overlayEl = panelEl = contentEl = navEl = null;
    if (keyHandler) window.removeEventListener("keydown", keyHandler, true);
    keyHandler = null;
    document.documentElement.style.overflow = previousOverflow;
    renderButton();
  }

  function setView(tab, workspaceId) {
    activeTab = tab || "overview";
    selectedWorkspaceId = workspaceId || null;
    renderNavigation();
    renderContent();
  }

  function renderButton(buttonOverride) {
    const target = buttonOverride || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;
    const info = window.DSWorkspace?.getInfo?.() || null;
    target.replaceChildren();
    const icon = $("span", "ds-workspace-toggle-button__icon", "▱");
    icon.setAttribute("aria-hidden", "true");
    const label = $("span", "ds-workspace-toggle-button__label", info?.name || "No workspace");
    target.append(icon, label);
    target.dataset.state = info ? (info.needsPermission ? "needs-perm" : "bound") : "unbound";
    target.title = info ? "Workspace: " + info.name + " — open workspace center" : "No workspace attached — open workspace center";
  }

  function createButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON_CLASS;
    renderButton(button);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle(button);
    });
    return button;
  }

  async function toggle(_anchor, options) {
    if (overlayEl) { close(); return; }
    if (DS.utils?.isChatDisabled?.()) return;
    if (registry()?.init) {
      try { await registry().init(); } catch (_) {}
    }
    if (overlayEl || DS.utils?.isChatDisabled?.()) return;
    activeTab = options?.tab || "overview";
    selectedWorkspaceId = options?.workspaceId || null;
    buildShell();
    renderNavigation();
    renderContent();
  }

  function buildShell() {
    previousOverflow = document.documentElement.style.overflow;
    overlayEl = $("div", "ds-workspace-picker__overlay");
    overlayEl.setAttribute("role", "presentation");
    panelEl = $("section", "ds-workspace-picker");
    panelEl.setAttribute("role", "dialog");
    panelEl.setAttribute("aria-modal", "true");
    panelEl.setAttribute("aria-label", "Workspace center");
    const shell = $("div", "ds-workspace-picker__shell");

    const topbar = $("header", "ds-workspace-picker__topbar");
    const heading = $("div", "ds-workspace-picker__heading");
    heading.append(
      $("h1", "", "Workspace center"),
      $("p", "", "Choose where this chat works, review linked conversations, and manage project access.")
    );
    const topActions = $("div", "ds-workspace-picker__top-actions");
    const add = $("button", "ds-workspace-picker__action ds-workspace-picker__btn--primary", "+ Attach folder");
    add.type = "button";
    add.addEventListener("click", attachNewWorkspace);
    const closeButton = $("button", "ds-workspace-picker__close", "×");
    closeButton.type = "button";
    closeButton.title = "Close workspace center";
    closeButton.setAttribute("aria-label", "Close workspace center");
    closeButton.addEventListener("click", close);
    topActions.append(add, closeButton);
    topbar.append(heading, topActions);

    const body = $("div", "ds-workspace-picker__body");
    navEl = $("aside", "ds-workspace-picker__nav");
    contentEl = $("main", "ds-workspace-picker__content");
    body.append(navEl, contentEl);
    shell.append(topbar, body);
    panelEl.appendChild(shell);
    overlayEl.appendChild(panelEl);
    document.body.appendChild(overlayEl);
    document.documentElement.style.overflow = "hidden";

    keyHandler = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", keyHandler, true);
    closeButton.focus();
  }

  function renderNavigation() {
    if (!navEl) return;
    navEl.replaceChildren();
    navEl.appendChild($("div", "ds-workspace-picker__nav-label", "Workspace views"));
    const overview = $("button", "ds-workspace-picker__nav-item", "⌂  Overview");
    overview.type = "button";
    overview.setAttribute("aria-current", activeTab === "overview" ? "page" : "false");
    overview.addEventListener("click", () => setView("overview"));
    navEl.appendChild(overview);

    const none = $("button", "ds-workspace-picker__nav-item", "○  No workspace");
    none.type = "button";
    none.setAttribute("aria-current", activeTab === "none" ? "page" : "false");
    none.addEventListener("click", () => setView("none"));
    navEl.appendChild(none);

    navEl.appendChild($("div", "ds-workspace-picker__nav-label", "Project tree"));
    const reg = registry();
    const workspaces = reg ? reg.list().slice().sort((a, b) => (a.name || "").localeCompare(b.name || "")) : [];
    if (!workspaces.length) {
      navEl.appendChild($("p", "ds-workspace-picker__muted", "No saved workspaces yet."));
      return;
    }
    const currentId = window.DSWorkspace?.getInfo?.()?.id || null;
    for (const ws of workspaces) {
      const group = $("div", "ds-workspace-picker__tree-group");
      const workspaceButton = $("button", "ds-workspace-picker__tree-item", "▱  " + (ws.name || "Unnamed workspace"));
      workspaceButton.type = "button";
      workspaceButton.setAttribute("aria-current", activeTab === "workspace" && selectedWorkspaceId === ws.id ? "true" : "false");
      const count = $("span", "ds-workspace-picker__tree-count", String(reg.getChatsFor(ws.id).filter((chat) => chat.chatId !== "default").length));
      workspaceButton.appendChild(count);
      workspaceButton.addEventListener("click", () => setView("workspace", ws.id));
      group.appendChild(workspaceButton);
      const chats = reg.getChatsFor(ws.id).filter((chat) => chat.chatId && chat.chatId !== "default");
      if (chats.length) {
        const children = $("div", "ds-workspace-picker__tree-children");
        for (const chat of chats) {
          const link = $("a", "ds-workspace-picker__tree-chat", chat.title || "Untitled chat");
          link.href = "/a/chat/s/" + encodeURIComponent(chat.chatId);
          link.title = chat.title || "Untitled chat";
          if (chat.chatId === currentChatId()) link.setAttribute("aria-current", "true");
          children.appendChild(link);
        }
        group.appendChild(children);
      }
      if (currentId === ws.id) workspaceButton.dataset.current = "true";
      navEl.appendChild(group);
    }
  }

  function renderContent() {
    if (!contentEl) return;
    contentEl.replaceChildren();
    const inner = $("div", "ds-workspace-picker__content-inner");
    contentEl.appendChild(inner);
    if (activeTab === "workspace" && selectedWorkspaceId) {
      renderWorkspaceDetails(inner, selectedWorkspaceId);
    } else if (activeTab === "none") {
      renderNoWorkspace(inner);
    } else {
      renderOverview(inner);
    }
  }

  function makeSectionHeader(parent, title, subtitle) {
    parent.append($("h2", "ds-workspace-picker__section-title", title));
    parent.append($("p", "ds-workspace-picker__section-subtitle", subtitle));
  }

  function currentInfoCard(parent) {
    const info = window.DSWorkspace?.getInfo?.() || null;
    const card = $("section", "ds-workspace-picker__workspace-card" + (info ? " ds-workspace-picker__workspace-card--current" : ""));
    const top = $("div", "ds-workspace-picker__workspace-top");
    const description = $("div");
    description.append($("h3", "ds-workspace-picker__workspace-name", info?.name || "No workspace attached"));
    description.append($("div", "ds-workspace-picker__workspace-path", info?.absPath || (info ? "Folder access is available for this chat." : "This chat can run without a project folder.")));
    const actions = $("div", "ds-workspace-picker__workspace-actions");
    if (info) {
      const manage = $("button", "", "Manage workspace");
      manage.type = "button";
      manage.addEventListener("click", () => setView("workspace", info.id));
      actions.appendChild(manage);
      const detach = $("button", "ds-workspace-picker__btn--danger", "Use no workspace");
      detach.type = "button";
      detach.addEventListener("click", useNoWorkspace);
      actions.appendChild(detach);
    } else {
      const attach = $("button", "ds-workspace-picker__btn--primary", "Attach folder");
      attach.type = "button";
      attach.addEventListener("click", attachNewWorkspace);
      actions.appendChild(attach);
    }
    top.append(description, actions);
    card.appendChild(top);
    parent.appendChild(card);
  }

  function renderOverview(parent) {
    const reg = registry();
    const workspaces = reg ? reg.list() : [];
    const chatCount = reg ? workspaces.reduce((sum, ws) => sum + reg.getChatsFor(ws.id).filter((chat) => chat.chatId !== "default").length, 0) : 0;
    makeSectionHeader(parent, "Your workspace setup", "Each DeepSeek chat can use a project folder, switch between saved folders, or stay completely independent.");
    currentInfoCard(parent);

    const stats = $("div", "ds-workspace-picker__stats");
    for (const [value, label] of [[String(workspaces.length), "Saved workspaces"], [String(chatCount), "Linked chats"], [window.DSWorkspace?.isAttached?.() ? "Connected" : "Independent", "This chat"]]) {
      const stat = $("div", "ds-workspace-picker__stat");
      stat.append($("strong", "", value), $("span", "", label));
      stats.appendChild(stat);
    }
    parent.appendChild(stats);

    parent.append($("h2", "ds-workspace-picker__section-title", "Workspace tree"));
    parent.append($("p", "ds-workspace-picker__section-subtitle", "Select a project to edit its settings, or open any linked chat directly."));
    if (!workspaces.length) {
      const empty = $("div", "ds-workspace-picker__empty-state");
      empty.append($("h3", "", "No workspaces created"), $("p", "", "Attach a folder to create your first project workspace. You can also keep using this chat without one."));
      parent.appendChild(empty);
      return;
    }
    for (const ws of workspaces.slice().sort((a, b) => (a.name || "").localeCompare(b.name || ""))) {
      const chats = reg.getChatsFor(ws.id).filter((chat) => chat.chatId !== "default");
      const card = $("section", "ds-workspace-picker__workspace-card");
      const top = $("div", "ds-workspace-picker__workspace-top");
      const meta = $("div");
      meta.append($("h3", "ds-workspace-picker__workspace-name", ws.name || "Unnamed workspace"));
      meta.append($("div", "ds-workspace-picker__workspace-path", ws.absPath || "Folder path not configured"));
      const actions = $("div", "ds-workspace-picker__workspace-actions");
      const open = $("button", "", "Open settings");
      open.type = "button";
      open.addEventListener("click", () => setView("workspace", ws.id));
      actions.appendChild(open);
      if (window.DSWorkspace?.getInfo?.()?.id !== ws.id) {
        const attach = $("button", "ds-workspace-picker__btn--primary", "Use for this chat");
        attach.type = "button";
        attach.addEventListener("click", () => attachWorkspace(ws.id));
        actions.appendChild(attach);
      }
      top.append(meta, actions);
      card.append(top);
      const footer = $("div", "ds-workspace-picker__muted", chats.length + (chats.length === 1 ? " linked chat" : " linked chats"));
      card.append(footer);
      if (chats.length) {
        const list = $("div", "ds-workspace-picker__chat-list");
        for (const chat of chats.slice(0, 5)) list.appendChild(makeChatLink(chat));
        if (chats.length > 5) list.append($("p", "ds-workspace-picker__muted", "+ " + (chats.length - 5) + " more chats — see the project tree."));
        card.appendChild(list);
      }
      parent.appendChild(card);
    }
  }

  function makeChatLink(chat) {
    const link = $("a", "ds-workspace-picker__chat-link");
    link.href = "/a/chat/s/" + encodeURIComponent(chat.chatId);
    link.append($("span", "", "▹"), $("span", "", chat.title || "Untitled chat"));
    if (chat.chatId === currentChatId()) link.append($("span", "ds-workspace-picker__badge", "Current"));
    return link;
  }

  function renderNoWorkspace(parent) {
    makeSectionHeader(parent, "Use DeepSeek without a workspace", "Workspace access is optional. Build, Plan, question cards, and chat features continue to work without attaching a local folder.");
    const card = $("section", "ds-workspace-picker__workspace-card");
    card.append($("h3", "ds-workspace-picker__workspace-name", "Independent chat"));
    card.append($("p", "ds-workspace-picker__muted", "When no workspace is attached, file patches can still be reviewed and downloaded when their source is available from chat uploads. Local project scanning and direct writes require a workspace."));
    const active = !window.DSWorkspace?.isAttached?.();
    const action = $("button", "ds-workspace-picker__action ds-workspace-picker__btn--primary", active ? "Already using no workspace" : "Continue without a workspace");
    action.type = "button";
    action.disabled = active;
    action.addEventListener("click", useNoWorkspace);
    card.appendChild(action);
    parent.appendChild(card);
  }

  function renderWorkspaceDetails(parent, id) {
    const reg = registry();
    const ws = reg?.get(id);
    if (!ws) { setView("overview"); return; }
    const info = window.DSWorkspace?.getInfo?.() || null;
    const current = info?.id === id;
    const chats = reg.getChatsFor(id).filter((chat) => chat.chatId !== "default");
    makeSectionHeader(parent, ws.name || "Workspace settings", "Manage this saved folder and see every conversation linked to it.");

    const card = $("section", "ds-workspace-picker__workspace-card" + (current ? " ds-workspace-picker__workspace-card--current" : ""));
    const top = $("div", "ds-workspace-picker__workspace-top");
    const detail = $("div");
    detail.append($("h3", "ds-workspace-picker__workspace-name", ws.name || "Unnamed workspace"));
    detail.append($("div", "ds-workspace-picker__workspace-path", ws.absPath || "No absolute path saved"));
    const actions = $("div", "ds-workspace-picker__workspace-actions");
    if (!current) {
      const attach = $("button", "ds-workspace-picker__btn--primary", "Use for this chat");
      attach.type = "button";
      attach.addEventListener("click", () => attachWorkspace(id));
      actions.appendChild(attach);
    } else if (window.DSWorkspace?.needsPermission) {
      const regrant = $("button", "", "Re-grant access");
      regrant.type = "button";
      regrant.addEventListener("click", async () => {
        try { await window.DSWorkspace.ensurePermission(); refresh(); } catch (error) { notify(error); }
      });
      actions.appendChild(regrant);
    }
    top.append(detail, actions);
    card.appendChild(top);

    const details = $("div", "ds-workspace-picker__workspace-details");
    const nameField = $("div", "ds-workspace-picker__field");
    const nameLabel = $("label", "", "Workspace name");
    const nameInput = $("input");
    nameInput.type = "text";
    nameInput.value = ws.name || "";
    nameInput.addEventListener("change", async () => {
      if (nameInput.value.trim()) { await reg.rename(id, nameInput.value.trim()); refresh(); }
    });
    nameField.append(nameLabel, nameInput);
    const pathField = $("div", "ds-workspace-picker__field");
    const pathLabel = $("label", "", "Absolute path (optional)");
    const pathInput = $("input");
    pathInput.type = "text";
    pathInput.placeholder = "C:/Projects/my-app or /home/me/my-app";
    pathInput.value = ws.absPath || "";
    pathInput.addEventListener("change", () => {
      const raw = pathInput.value.trim();
      if (!raw) {
        reg.setAbsPath(id, null);
        return;
      }
      // Accept only absolute paths (Unix "/..." or Windows "C:\..." / "C:/...").
      // Relative paths (e.g. ".home/farzamv/...") break the native shell spawn
      // because Node resolves them against the host's own cwd, producing a
      // nonexistent directory and the misleading "spawn /bin/sh ENOENT" error.
      // Repair common typos automatically, then reject anything still relative.
      const absRe = /^([A-Za-z]:[\\/]|\/)/;
      let normalized = raw;
      if (!absRe.test(normalized)) {
        const stripped = normalized.replace(/^\.+/, "");
        if (absRe.test(stripped)) {
          // ".home/..." -> "/home/..." (leading dots were the typo)
          normalized = stripped;
        } else if (stripped.includes("/") && !stripped.startsWith("/")) {
          // "home/user/..." -> "/home/user/..." (missing leading slash)
          normalized = "/" + stripped;
        }
      }
      if (!absRe.test(normalized)) {
        // Still not absolute - reject and revert to the last stored value.
        pathInput.value = ws.absPath || "";
        pathInput.classList.add("is-invalid");
        setTimeout(() => pathInput.classList.remove("is-invalid"), 1500);
        return;
      }
      pathInput.value = normalized;
      reg.setAbsPath(id, normalized);
    });
    pathField.append(pathLabel, pathInput);
    details.append(nameField, pathField);
    card.appendChild(details);

    const defaultWrap = $("label", "ds-workspace-picker__default");
    const defaultCb = $("input");
    defaultCb.type = "checkbox";
    defaultCb.checked = reg.getDefault() === id;
    defaultCb.addEventListener("change", async () => {
      await reg.setDefault(defaultCb.checked ? id : null);
      renderNavigation();
    });
    defaultWrap.append(defaultCb, document.createTextNode(" Use this workspace automatically for new chats"));
    card.appendChild(defaultWrap);

    const removeWrap = $("div", "ds-workspace-picker__footer");
    const remove = $("button", "ds-workspace-picker__action ds-workspace-picker__btn--danger", "Remove saved workspace");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      if (remove.dataset.confirm !== "yes") {
        remove.dataset.confirm = "yes";
        remove.textContent = "Confirm removal?";
        return;
      }
      await reg.remove(id);
      if (current) await window.DSWorkspace.forget();
      setView("overview");
    });
    removeWrap.appendChild(remove);
    card.appendChild(removeWrap);
    parent.appendChild(card);

    parent.append($("h2", "ds-workspace-picker__section-title", "Linked chats"));
    parent.append($("p", "ds-workspace-picker__section-subtitle", chats.length + (chats.length === 1 ? " chat uses this workspace." : " chats use this workspace.")));
    if (!chats.length) {
      parent.appendChild($("div", "ds-workspace-picker__empty-state", "No chats are linked to this workspace yet."));
    } else {
      const list = $("div", "ds-workspace-picker__chat-list");
      chats.forEach((chat) => list.appendChild(makeChatLink(chat)));
      parent.appendChild(list);
    }
  }

  async function attachNewWorkspace() {
    try {
      await window.DSWorkspace.attach();
      refresh();
    } catch (error) {
      if (error?.name !== "AbortError") notify(error);
    }
  }

  async function attachWorkspace(id) {
    try {
      await window.DSWorkspace.attachExisting(id);
      setView("overview");
    } catch (error) { notify(error); }
  }

  async function useNoWorkspace() {
    try {
      await window.DSWorkspace.forget();
      renderButton();
      setView("none");
    } catch (error) { notify(error); }
  }

  function notify(error) {
    const message = error?.message || String(error || "Workspace operation failed.");
    if (DS.ApplyPanel?.toast) DS.ApplyPanel.toast(message, true);
    else console.warn("[DS-Extension:workspace]", message);
  }

  function refresh() {
    renderButton();
    if (!overlayEl) return;
    if (activeTab === "workspace" && selectedWorkspaceId && !registry()?.get(selectedWorkspaceId)) {
      activeTab = "overview";
      selectedWorkspaceId = null;
    }
    renderNavigation();
    renderContent();
  }

  DS.WorkspacePicker = {
    BUTTON_CLASS,
    createButton,
    renderButton,
    toggle,
    close,
    openManager: (tab, workspaceId) => toggle(null, { tab: tab || "overview", workspaceId: workspaceId || null }),
    refresh,
  };
  if (window.DSWorkspace && typeof window.DSWorkspace.on === "function") {
    window.DSWorkspace.on(() => renderButton());
  }
})();
