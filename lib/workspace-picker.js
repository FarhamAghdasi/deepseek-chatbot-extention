/**
 * Workspace picker: toolbar pill + popup listing every registered
 * workspace. Attaching from here reuses the stored FileSystemDirectoryHandle
 * so the folder picker only appears when a brand-new folder is added.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BUTTON_CLASS = "ds-workspace-toggle-button";
  const STYLE_ID = "ds-workspace-picker-css";
  const STYLE_FILE = "styles/workspace-picker.css";
  let panelEl = null;
  let outsideHandler = null;
  let positionHandler = null;
  let positionAnchor = null;
  let _stylesLoaded = false;

  function close() {
    if (panelEl) panelEl.remove();
    panelEl = null;
    positionAnchor = null;
    if (outsideHandler) {
      document.removeEventListener("mousedown", outsideHandler, true);
      outsideHandler = null;
    }
    if (positionHandler) {
      window.removeEventListener("resize", positionHandler);
      window.removeEventListener("scroll", positionHandler, true);
      positionHandler = null;
    }
  }

  function positionPanel() {
    if (!panelEl || !positionAnchor) return;
    const rect = positionAnchor.getBoundingClientRect();
    const panelRect = panelEl.getBoundingClientRect();
    const margin = 8;
    const availableWidth = Math.max(240, window.innerWidth - margin * 2);
    const panelWidth = Math.min(panelRect.width || 360, availableWidth);
    let left = Math.min(rect.left, window.innerWidth - panelWidth - margin);
    left = Math.max(margin, left);

    let top = rect.bottom + 7;
    if (top + panelRect.height > window.innerHeight - margin) {
      top = rect.top - panelRect.height - 7;
    }
    top = Math.max(margin, Math.min(top, window.innerHeight - panelRect.height - margin));

    panelEl.style.left = left + "px";
    panelEl.style.top = top + "px";
    panelEl.style.visibility = "visible";
  }

  // Primary style injection via the background worker and
  // chrome.scripting.insertCSS. Browser-level injection is not affected by
  // the host page's Content-Security-Policy (unlike a <style> tag added by
  // the content script), so this is the reliable path. If the background
  // worker is unreachable, we fall back to fetching the stylesheet.
  function injectStyles() {
    if (_stylesLoaded) return;
    _stylesLoaded = true;

    let attemptedBackground = false;
    try {
      if (
        typeof chrome !== "undefined" &&
        chrome.runtime &&
        typeof chrome.runtime.sendMessage === "function"
      ) {
        attemptedBackground = true;
        chrome.runtime.sendMessage(
          { type: "ds-inject-css", files: [STYLE_FILE] },
          (res) => {
            const err =
              chrome.runtime && chrome.runtime.lastError
                ? chrome.runtime.lastError
                : null;
            if (err || !res || !res.ok) _fetchStyleFallback();
          }
        );
      }
    } catch (_) {
      // Fall through to the fetch fallback below.
    }

    if (!attemptedBackground) _fetchStyleFallback();
  }

  // Secondary style loader: fetch the stylesheet (declared in
  // web_accessible_resources) and append it as a <style> tag. Used only
  // when background injection is unavailable. May be blocked by the host
  // page's CSP on some sites; the primary path above is the reliable one.
  function _fetchStyleFallback() {
    if (document.getElementById(STYLE_ID)) return;
    try {
      const url = chrome.runtime.getURL(STYLE_FILE);
      fetch(url, { cache: "no-store" })
        .then((res) => (res.ok ? res.text() : ""))
        .then((css) => {
          if (!css) return;
          if (document.getElementById(STYLE_ID)) return;
          const style = document.createElement("style");
          style.id = STYLE_ID;
          style.textContent = css;
          (document.head || document.documentElement).appendChild(style);
        })
        .catch(() => {});
    } catch (_) {
      // chrome.runtime unavailable; nothing more we can do here.
    }
  }

  function renderButton(btn) {
    const target = btn || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;

    // Keep a dedicated label span so text-overflow: ellipsis works inside
    // the inline-flex pill. Anonymous text runs in a flex container do not
    // honour ellipsis, and the long workspace name would otherwise be
    // clipped abruptly (or squeeze the surrounding pills).
    let icon = target.querySelector(".ds-workspace-toggle-button__icon");
    if (!icon) {
      icon = document.createElement("span");
      icon.className = "ds-workspace-toggle-button__icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M1.5 4.25A1.25 1.25 0 0 1 2.75 3h3l1.35 1.5h6.15A1.25 1.25 0 0 1 14.5 5.75v6A1.25 1.25 0 0 1 13.25 13h-10A1.75 1.75 0 0 1 1.5 11.25v-7Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M1.75 6h12" stroke="currentColor" stroke-width="1.2"/></svg>';
      target.appendChild(icon);
    }
    let label = target.querySelector(".ds-workspace-toggle-button__label");
    if (!label) {
      label = document.createElement("span");
      label.className = "ds-workspace-toggle-button__label";
      target.appendChild(label);
    }

    const info = window.DSWorkspace ? window.DSWorkspace.getInfo() : null;
    if (info) {
      label.textContent = info.name || "Workspace";
      target.dataset.state = info.needsPermission ? "needs-perm" : "bound";
      target.title =
        "Workspace: " +
        info.name +
        (info.absPath ? " (" + info.absPath + ")" : "") +
        (info.needsPermission ? " — permission needed" : "");
    } else {
      label.textContent = "Choose workspace";
      target.dataset.state = "unbound";
      target.title = "No workspace attached to this chat";
    }
  }

  function createButton() {
    if (DS.utils && DS.utils.loadStyles) DS.utils.loadStyles("styles/theme.css");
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

  async function toggle(anchor) {
    if (panelEl) {
      close();
      return;
    }
    if (DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled()) return;
    // Registry reads (list(), getDefault(), getChatBinding()) are
    // synchronous over a cache that init() populates asynchronously. On a
    // fresh page load the click can beat that init, which used to render
    // an empty "No workspaces yet" list even though workspaces exist.
    if (DS.WorkspaceRegistry && typeof DS.WorkspaceRegistry.init === "function") {
      try {
        await DS.WorkspaceRegistry.init();
      } catch (_) {
        /* proceed with whatever cache state we have */
      }
    }
    if (panelEl || (DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled())) return;
    panelEl = buildPanel();
    positionAnchor = anchor;
    panelEl.setAttribute("data-ds-anim", "in");
    document.body.appendChild(panelEl);
    panelEl.style.position = "fixed";
    panelEl.style.visibility = "hidden";
    panelEl.style.left = "0px";
    panelEl.style.top = "0px";
    positionPanel();

    positionHandler = () => positionPanel();
    window.addEventListener("resize", positionHandler);
    window.addEventListener("scroll", positionHandler, true);

    setTimeout(() => {
      if (!panelEl) return;
      outsideHandler = (ev) => {
        const clickedAnchor = positionAnchor && positionAnchor.contains(ev.target);
        if (panelEl && !panelEl.contains(ev.target) && !clickedAnchor) close();
      };
      document.addEventListener("mousedown", outsideHandler, true);
    }, 0);
  }

  function refresh() {
    const wasOpen = !!panelEl;
    close();
    if (wasOpen && !(DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled())) {
      const btn = document.querySelector("." + BUTTON_CLASS);
      if (btn) toggle(btn);
    }
    renderButton();
  }

  function buildPanel() {
    const panel = document.createElement("div");
    panel.className = "ds-workspace-picker";

    const header = document.createElement("div");
    header.className = "ds-workspace-picker__header";
    header.textContent = "Workspaces";
    panel.appendChild(header);

    const reg = DS.WorkspaceRegistry;
    if (!reg) {
      const err = document.createElement("div");
      err.className = "ds-workspace-picker__empty";
      err.textContent = "workspace-registry.js not loaded.";
      panel.appendChild(err);
      return panel;
    }

    const info = window.DSWorkspace ? window.DSWorkspace.getInfo() : null;
    const current = document.createElement("div");
    current.className = "ds-workspace-picker__current";
    if (info) {
      current.textContent =
        "Current: " +
        info.name +
        (info.absPath ? " (" + info.absPath + ")" : "");
    } else {
      current.textContent = "No workspace attached to this chat.";
    }
    panel.appendChild(current);

    const defWrap = document.createElement("label");
    defWrap.className = "ds-workspace-picker__default";
    const defCb = document.createElement("input");
    defCb.type = "checkbox";
    defCb.checked = !!(info && info.id && reg.getDefault() === info.id);
    defCb.disabled = !(info && info.id);
    defCb.addEventListener("change", async () => {
      if (defCb.checked && info && info.id) await reg.setDefault(info.id);
      else if (!defCb.checked) await reg.setDefault(null);
      renderButton();
    });
    defWrap.appendChild(defCb);
    defWrap.appendChild(
      document.createTextNode(" Auto-bind new chats to current workspace")
    );
    panel.appendChild(defWrap);

    const list = document.createElement("div");
    list.className = "ds-workspace-picker__list";
    const workspaces = reg
      .list()
      .slice()
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
    if (workspaces.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ds-workspace-picker__empty";
      empty.textContent = "No workspaces yet. Attach a folder to start.";
      list.appendChild(empty);
    } else {
      const currentId = info ? info.id : null;
      for (const ws of workspaces) {
        list.appendChild(buildRow(ws, currentId, reg));
      }
    }
    panel.appendChild(list);

    const footer = document.createElement("div");
    footer.className = "ds-workspace-picker__footer";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className =
      "ds-workspace-picker__btn ds-workspace-picker__btn--primary";
    addBtn.textContent = "Attach folder…";
    addBtn.addEventListener("click", async () => {
      try {
        await window.DSWorkspace.attach();
        refresh();
      } catch (err) {
        if (err && err.name === "AbortError") return;
        console.warn("[DS-Mode] attach failed:", err);
      }
    });
    footer.appendChild(addBtn);
    panel.appendChild(footer);

    return panel;
  }

  function buildRow(ws, currentId, reg) {
    const row = document.createElement("div");
    row.className = "ds-workspace-picker__row";
    if (ws.id === currentId) {
      row.classList.add("ds-workspace-picker__row--current");
    }

    const info = document.createElement("div");
    info.className = "ds-workspace-picker__info";

    const nameLine = document.createElement("div");
    nameLine.className = "ds-workspace-picker__name-line";
    const name = document.createElement("span");
    name.className = "ds-workspace-picker__name";
    name.textContent = ws.name;
    nameLine.appendChild(name);

    if (reg.getDefault() === ws.id) {
      const star = document.createElement("span");
      star.className = "ds-workspace-picker__star";
      star.textContent = "★";
      star.title = "Default workspace";
      nameLine.appendChild(star);
    }
    if (ws.id === currentId) {
      const badge = document.createElement("span");
      badge.className = "ds-workspace-picker__badge";
      badge.textContent = "current";
      nameLine.appendChild(badge);
    }
    info.appendChild(nameLine);

    if (ws.absPath) {
      const path = document.createElement("div");
      path.className = "ds-workspace-picker__path";
      path.textContent = ws.absPath;
      path.title = ws.absPath;
      info.appendChild(path);
    }

    row.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "ds-workspace-picker__actions";

    if (ws.id !== currentId) {
      const attach = document.createElement("button");
      attach.type = "button";
      attach.className = "ds-workspace-picker__btn";
      attach.textContent = "Attach";
      attach.addEventListener("click", async () => {
        try {
          await window.DSWorkspace.attachExisting(ws.id);
          refresh();
        } catch (err) {
          console.warn("[DS-Mode] attachExisting failed:", err);
        }
      });
      actions.appendChild(attach);
    } else {
      const regrant = document.createElement("button");
      regrant.type = "button";
      regrant.className = "ds-workspace-picker__btn";
      regrant.textContent = "Re-grant";
      regrant.title = "Request read/write permission for this folder";
      regrant.addEventListener("click", async () => {
        try {
          await window.DSWorkspace.ensurePermission();
          refresh();
        } catch (_) {}
      });
      actions.appendChild(regrant);
    }

    const rename = document.createElement("button");
    rename.type = "button";
    rename.className =
      "ds-workspace-picker__btn ds-workspace-picker__btn--ghost";
    rename.textContent = "Rename";
    rename.addEventListener("click", () => {
      if (row.querySelector(".ds-workspace-picker__rename-input")) return;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "ds-workspace-picker__rename-input";
      input.value = ws.name;
      input.addEventListener("keydown", async (e) => {
        if (e.key === "Escape") {
          input.remove();
          return;
        }
        if (e.key === "Enter") {
          const next = input.value.trim();
          if (next && next !== ws.name) {
            await reg.rename(ws.id, next);
            refresh();
          } else {
            input.remove();
          }
        }
      });
      name.replaceWith(input);
      input.focus();
      input.select();
    });
    actions.appendChild(rename);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className =
      "ds-workspace-picker__btn ds-workspace-picker__btn--danger";
    remove.textContent = "Remove";
    remove.title =
      "Remove this workspace from the registry (unbinds every chat)";
    remove.addEventListener("click", async () => {
      if (remove.dataset.confirm !== "1") {
        remove.dataset.confirm = "1";
        remove.textContent = "Confirm?";
        setTimeout(() => {
          if (remove.isConnected) {
            remove.dataset.confirm = "0";
            remove.textContent = "Remove";
          }
        }, 3000);
        return;
      }
      await reg.remove(ws.id);
      refresh();
    });
    actions.appendChild(remove);

    row.appendChild(actions);

    const pathWrap = document.createElement("div");
    pathWrap.className = "ds-workspace-picker__path-edit";
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.className = "ds-workspace-picker__input";
    pathInput.placeholder = "Absolute path (e.g. /home/me/project)";
    pathInput.value = ws.absPath || "";
    pathInput.addEventListener("change", () => {
      reg.setAbsPath(ws.id, pathInput.value.trim() || null);
      renderButton();
    });
    pathWrap.appendChild(pathInput);
    row.appendChild(pathWrap);

    return row;
  }

  DS.WorkspacePicker = { BUTTON_CLASS, createButton, renderButton, toggle, close };

  if (window.DSWorkspace && typeof window.DSWorkspace.on === "function") {
    window.DSWorkspace.on(() => renderButton());
  }
})();