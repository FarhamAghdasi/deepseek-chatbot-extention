/**
 * Injects a "Workspaces" section above the date-based groups in the
 * DeepSeek sidebar. Each registered workspace with at least one bound
 * chat becomes a collapsible group whose items link to /a/chat/s/<id>.
 *
 * The section is additive: the existing Today / 7 Days / etc. groups are
 * left untouched, so nothing about DeepSeek's own list changes. If no
 * chat is bound to any workspace the section is not injected at all.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  if (DS.utils && DS.utils.loadStyles) {
    DS.utils.loadStyles("styles/sidebar-workspaces.css");
  }

  const SECTION_CLASS = "ds-sidebar-ws-section";
  const TITLE_CLASS = "ds-sidebar-ws-section-title";
  const GROUP_CLASS = "ds-sidebar-ws-group";
  const HEADER_CLASS = "ds-sidebar-ws-header";
  const TOGGLE_CLASS = "ds-sidebar-ws-toggle";
  const LIST_CLASS = "ds-sidebar-ws-list";
  const ITEM_CLASS = "ds-sidebar-ws-item";
  const ACTIVE_CLASS = "ds-sidebar-ws-item--active";

  let sectionEl = null;
  let observer = null;
  let renderTimer = null;
  let lastSignature = "";
  let started = false;
  let starting = false;
  let enabled = true;
  const COLLAPSE_KEY = "ds_sidebar_workspace_collapse_v1";
  let collapsedAll = false;
  const collapsedWorkspaceIds = new Set();
  try {
    const savedCollapse = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || "{}");
    collapsedAll = !!savedCollapse.all;
    if (Array.isArray(savedCollapse.ids)) {
      savedCollapse.ids.forEach((id) => collapsedWorkspaceIds.add(String(id)));
    }
  } catch (_) {}

  function persistCollapseState() {
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify({
        all: collapsedAll,
        ids: Array.from(collapsedWorkspaceIds),
      }));
    } catch (_) {}
  }

  function currentChatId() {
    try {
      const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
      return m ? m[1] : "default";
    } catch (_) {
      return "default";
    }
  }

  // The sidebar's date groups all sit under the same parent, and the first
  // group header (.f3d18f6a) is a stable anchor: its parent is a group, and
  // that group's parent is the container we prepend to.
  function getSidebarContainer() {
    const header = document.querySelector(".f3d18f6a");
    if (!header) return null;
    const group = header.parentElement;
    if (!group) return null;
    return group.parentElement;
  }

  // Prefer the visible title from DeepSeek's own sidebar link so a chat
  // renamed after its binding was stored still shows the current name.
  function lookupTitleInDom(chatId) {
    try {
      const link = document.querySelector(
        'a[href="/a/chat/s/' + chatId + '"]'
      );
      if (!link) return null;
      const text = (link.textContent || "").trim();
      return text && text.length < 200 ? text : null;
    } catch (_) {
      return null;
    }
  }

  function buildItem(chatId, registryTitle) {
    const a = document.createElement("a");
    a.className = ITEM_CLASS;
    a.href = "/a/chat/s/" + chatId;
    a.dataset.dsWsChatId = chatId;
    if (chatId === currentChatId()) a.classList.add(ACTIVE_CLASS);

    const domTitle = lookupTitleInDom(chatId);
    const finalTitle = domTitle || registryTitle || "(untitled chat)";

    const label = document.createElement("div");
    label.className = "ds-sidebar-ws-item-title";
    label.textContent = finalTitle;
    label.title = finalTitle;
    a.appendChild(label);
    return a;
  }

  function buildGroup(ws, chats) {
    const group = document.createElement("div");
    group.className = GROUP_CLASS;
    group.dataset.dsWsId = ws.id;
    const initiallyCollapsed = collapsedWorkspaceIds.has(String(ws.id));
    if (initiallyCollapsed) group.classList.add(GROUP_CLASS + "--collapsed");

    const header = document.createElement("div");
    header.className = HEADER_CLASS;

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = TOGGLE_CLASS;
    toggle.title = initiallyCollapsed ? "Expand workspace chats" : "Collapse workspace chats";
    toggle.textContent = initiallyCollapsed ? "\u25B8" : "\u25BE";
    toggle.setAttribute("aria-expanded", String(!initiallyCollapsed));
    toggle.setAttribute("aria-label", (initiallyCollapsed ? "Expand " : "Collapse ") + (ws.name || "workspace"));
    header.appendChild(toggle);

    const name = document.createElement("span");
    name.className = "ds-sidebar-ws-name";
    name.textContent = ws.name || "(workspace)";
    name.title = ws.absPath ? ws.name + " \u2014 " + ws.absPath : ws.name;
    header.appendChild(name);

    group.appendChild(header);

    const list = document.createElement("div");
    list.className = LIST_CLASS;
    for (const c of chats) {
      list.appendChild(buildItem(c.chatId, c.title));
    }
    group.appendChild(list);

    toggle.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const collapsed = group.classList.toggle(GROUP_CLASS + "--collapsed");
      if (collapsed) collapsedWorkspaceIds.add(String(ws.id));
      else collapsedWorkspaceIds.delete(String(ws.id));
      persistCollapseState();
      toggle.textContent = collapsed ? "\u25B8" : "\u25BE";
      toggle.title = collapsed ? "Expand workspace chats" : "Collapse workspace chats";
      toggle.setAttribute("aria-expanded", String(!collapsed));
    });

    return group;
  }

  function buildSection(workspacesWithChats) {
    const section = document.createElement("div");
    section.className = SECTION_CLASS;
    section.dataset.dsWsInjected = "1";

    const titleEl = document.createElement("div");
    titleEl.className = TITLE_CLASS;

    const sectionToggle = document.createElement("button");
    sectionToggle.type = "button";
    sectionToggle.className = "ds-sidebar-ws-section-toggle";
    sectionToggle.textContent = collapsedAll ? "\u25B8" : "\u25BE";
    sectionToggle.title = collapsedAll ? "Expand all workspaces" : "Collapse all workspaces";
    sectionToggle.setAttribute("aria-expanded", String(!collapsedAll));
    sectionToggle.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      collapsedAll = !collapsedAll;
      section.classList.toggle(SECTION_CLASS + "--collapsed", collapsedAll);
      sectionToggle.textContent = collapsedAll ? "\u25B8" : "\u25BE";
      sectionToggle.title = collapsedAll ? "Expand all workspaces" : "Collapse all workspaces";
      sectionToggle.setAttribute("aria-expanded", String(!collapsedAll));
      persistCollapseState();
    });
    titleEl.appendChild(sectionToggle);

    const label = document.createElement("span");
    label.textContent = "Workspaces";
    titleEl.appendChild(label);

    const view = document.createElement("button");
    view.type = "button";
    view.className = "ds-sidebar-ws-view";
    view.title = "View workspace tree and linked chats";
    view.textContent = "View";
    view.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (DS.WorkspacePicker) DS.WorkspacePicker.openManager("overview");
    });
    titleEl.appendChild(view);

    const manage = document.createElement("button");
    manage.type = "button";
    manage.className = "ds-sidebar-ws-manage";
    manage.title = "Workspace settings";
    manage.setAttribute("aria-label", "Workspace settings");
    manage.textContent = "\u2699";
    manage.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (DS.WorkspacePicker) {
        const info = window.DSWorkspace && window.DSWorkspace.getInfo ? window.DSWorkspace.getInfo() : null;
        DS.WorkspacePicker.openManager(info && info.id ? "workspace" : "overview", info && info.id ? info.id : null);
      }
    });
    titleEl.appendChild(manage);

    section.appendChild(titleEl);
    if (collapsedAll) section.classList.add(SECTION_CLASS + "--collapsed");

    for (const entry of workspacesWithChats) {
      section.appendChild(buildGroup(entry.ws, entry.chats));
    }
    return section;
  }

  function render() {
    if (!enabled) {
      if (sectionEl && sectionEl.parentElement) sectionEl.parentElement.removeChild(sectionEl);
      sectionEl = null;
      lastSignature = "";
      return;
    }
    const container = getSidebarContainer();
    if (!container) return;

    const reg = DS.WorkspaceRegistry;
    if (!reg) return;

    const workspaces = reg
      .list()
      .slice()
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));

    const withChats = [];
    const sigParts = [];
    for (const ws of workspaces) {
      // "default" is a synthetic id used while the user is on the new-chat
      // page (URL has no /chat/s/<id> yet). Binding a workspace there creates
      // a root:default record that is not a real chat and must not appear as
      // a sidebar item once a real chat is eventually created.
      const chats = reg
        .getChatsFor(ws.id)
        .filter((c) => c && c.chatId && c.chatId !== "default");
      if (chats.length === 0) continue;
      withChats.push({ ws, chats });
      sigParts.push(
        ws.id +
          "|" +
          ws.name +
          "|" +
          chats.map((c) => c.chatId + ":" + (c.title || "")).join(",")
      );
    }

    const sig = sigParts.join(";") + "|" + currentChatId();

    if (
      sig === lastSignature &&
      sectionEl &&
      sectionEl.isConnected &&
      container.contains(sectionEl)
    ) {
      return;
    }
    lastSignature = sig;

    if (sectionEl) {
      if (sectionEl.parentElement) {
        sectionEl.parentElement.removeChild(sectionEl);
      }
      sectionEl = null;
    }

    if (withChats.length === 0) return;

    const section = buildSection(withChats);
    container.insertBefore(section, container.firstChild);
    sectionEl = section;
  }

  function scheduleRender(delay) {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      renderTimer = null;
      try {
        render();
      } catch (err) {
        console.warn("[DS-Mode] sidebar workspaces render failed:", err);
      }
    }, delay == null ? 150 : delay);
  }

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (
          sectionEl &&
          (r.target === sectionEl || sectionEl.contains(r.target))
        ) {
          continue;
        }

        const target = r.target;
        const isInSidebar =
          (sectionEl &&
            sectionEl.parentElement &&
            sectionEl.parentElement.contains &&
            sectionEl.parentElement.contains(target)) ||
          target === document.body ||
          (target.querySelector && target.querySelector(".f3d18f6a"));

        if (isInSidebar) {
          scheduleRender(200);
          return;
        }

        if (r.type === "childList" && r.addedNodes) {
          for (const n of r.addedNodes) {
            if (
              n.nodeType === 1 &&
              n.querySelector &&
              n.querySelector(".f3d18f6a")
            ) {
              scheduleRender(200);
              return;
            }
          }
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function startPolling() {
    setInterval(() => scheduleRender(50), 4000);
  }

  function startNavigationWatch() {
    let lastPath = location.pathname;
    window.addEventListener("popstate", () => scheduleRender(100));
    setInterval(() => {
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        scheduleRender(100);
      }
    }, 500);
  }

  const SidebarWorkspaces = {
    start() {
      if (started || starting) return;
      starting = true;
      (async () => {
        const reg = DS.WorkspaceRegistry;
        if (reg && typeof reg.init === "function") {
          try {
            await reg.init();
          } catch (_) {}
        }
        startObserver();
        startPolling();
        startNavigationWatch();
        if (
          window.DSWorkspace &&
          typeof window.DSWorkspace.on === "function"
        ) {
          window.DSWorkspace.on(() => scheduleRender(50));
        }
        started = true;
        starting = false;
        scheduleRender(300);
      })();
    },
    refresh: scheduleRender,
    setEnabled(value) {
      enabled = !!value;
      if (!enabled) {
        if (sectionEl && sectionEl.parentElement) sectionEl.parentElement.removeChild(sectionEl);
        sectionEl = null;
        lastSignature = "";
      } else {
        scheduleRender(50);
      }
    },
  };

  DS.SidebarWorkspaces = SidebarWorkspaces;
  SidebarWorkspaces.start();
})();