/**
 * Workspace folder: user grants a directory once (File System Access API),
 * handle is persisted in IndexedDB, read/write paths relative to that folder.
 * Exposed as window.DSWorkspace.
 */
(function () {
  "use strict";

  const DB_NAME = "ds_workspace";
  const STORE = "handles";
  // Legacy single-workspace key, migrated to a per-chat key on first use.
  const LEGACY_ROOT_KEY = "root";
  // Key used when the URL has no chat id yet (new-chat page). Adopted by
  // the first real chat that opens without a workspace of its own.
  const DEFAULT_KEY = "root:default";
  // Suffix for the small JSON record that stores the folder name so it can
  // be displayed even before the user re-grants handle permission on reload.
  const META_SUFFIX = ":meta";

  // Resolve the IndexedDB key for the workspace bound to the current chat.
  function chatKey() {
    let id = "default";
    try {
      const DS = window.DS;
      if (DS && DS.utils && typeof DS.utils.getChatId === "function") {
        id = DS.utils.getChatId() || "default";
      } else {
        const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
        if (m) id = m[1];
      }
    } catch (_) {}
    return "root:" + id;
  }

  // Must match the version used by lib/workspace-snapshot.js. Opening at a
  // lower version than the DB currently has throws VersionError on every
  // refresh, which init()'s try/catch swallows and the handle is dropped.
  const DB_VERSION = 3;

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        // Create only what is missing. Never recreate an existing store:
        // snapshots and snapshot_history belong to workspace-snapshot.js
        // and may hold user data.
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbDelete(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function splitPath(p) {
    return p.replace(/^\.\//, "").replace(/\\/g, "/").split("/").filter(Boolean);
  }

  const Workspace = {
    handle: null,
    _listeners: new Set(),

    on(cb) { this._listeners.add(cb); },
    emit() { for (const cb of this._listeners) cb(); },

    async init() {
      const key = chatKey();
      let h = null;
      try {
        h = await idbGet(key);
        if (!h) {
          // One-time migration: adopt the legacy single-workspace handle
          // for the chat the user is currently in.
          const legacy = await idbGet(LEGACY_ROOT_KEY);
          if (legacy) {
            h = legacy;
            await idbSet(key, h);
            try {
              await idbDelete(LEGACY_ROOT_KEY);
            } catch (_) {}
          }
        }
        if (!h && key !== DEFAULT_KEY) {
          // Adopt a folder that was attached on the new-chat page before
          // the URL gained a chat id.
          const pending = await idbGet(DEFAULT_KEY);
          if (pending) {
            h = pending;
            await idbSet(key, h);
            try {
              await idbDelete(DEFAULT_KEY);
            } catch (_) {}
          }
        }
        this.handle = h || null;
        this._boundKey = key;
        if (h) {
          const perm = await h.queryPermission({ mode: "readwrite" });
          this.needsPermission = perm !== "granted";
        } else {
          this.needsPermission = false;
        }
        // Load the display record alongside the handle. The record holds
        // only the folder name and a timestamp, so it always reads back
        // cleanly even when the handle's permission has been reset.
        let meta = null;
        try {
          meta = await idbGet(key + META_SUFFIX);
        } catch (_) {}
        this._meta = meta || (h ? { name: h.name, attachedAt: null } : null);
      } catch (_) {
        this.handle = null;
        this._meta = null;
      }
      this.emit();
    },

    async attach() {
      if (!window.showDirectoryPicker) {
        throw new Error("File System Access API not supported in this browser.");
      }
      const h = await window.showDirectoryPicker({ mode: "readwrite" });
      const key = chatKey();
      this.handle = h;
      this.needsPermission = false;
      this._boundKey = key;
      await idbSet(key, h);
      this._meta = { name: h.name, attachedAt: Date.now() };
      try {
        await idbSet(key + META_SUFFIX, this._meta);
      } catch (_) {}
      this.emit();
      return h;
    },

    // Metadata for the current binding: { name, attachedAt } or null.
    getInfo() {
      if (this._meta) return this._meta;
      if (this.handle) return { name: this.handle.name, attachedAt: null };
      return null;
    },

    // Drop the binding for the current chat. Does not touch the files.
    async forget() {
      const key = chatKey();
      try {
        await idbDelete(key);
        await idbDelete(key + META_SUFFIX);
      } catch (_) {}
      this.handle = null;
      this._meta = null;
      this._boundKey = key;
      this.emit();
    },

    async ensurePermission() {
      if (!this.handle) return false;
      const q = await this.handle.queryPermission({ mode: "readwrite" });
      if (q === "granted") { this.needsPermission = false; return true; }
      const r = await this.handle.requestPermission({ mode: "readwrite" });
      if (r === "granted") { this.needsPermission = false; this.emit(); return true; }
      return false;
    },

    isAttached() { return !!this.handle; },
    getName() { return this.handle ? this.handle.name : null; },

    async readFile(path) {
      if (!this.handle) return null;
      const parts = splitPath(path);
      if (parts.length === 0) return null;
      try {
        let dir = this.handle;
        for (let i = 0; i < parts.length - 1; i++) {
          dir = await dir.getDirectoryHandle(parts[i]);
        }
        const fh = await dir.getFileHandle(parts[parts.length - 1]);
        const file = await fh.getFile();
        return await file.text();
      } catch (_) {
        return null;
      }
    },

    async writeFile(path, content) {
      if (!this.handle) throw new Error("No workspace folder attached.");
      const parts = splitPath(path);
      if (parts.length === 0) throw new Error("Empty path.");
      let dir = this.handle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i], { create: true });
      }
      const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
      const w = await fh.createWritable();
      await w.write(content);
      await w.close();
    },

    async pathExists(path) {
      if (!this.handle) return false;
      const parts = splitPath(path);
      if (parts.length === 0) return false;
      try {
        let dir = this.handle;
        for (let i = 0; i < parts.length - 1; i++) {
          dir = await dir.getDirectoryHandle(parts[i]);
        }
        await dir.getFileHandle(parts[parts.length - 1]);
        return true;
      } catch (_) {
        return false;
      }
    },

    async deleteFile(path) {
      if (!this.handle) throw new Error("No workspace folder attached.");
      const parts = splitPath(path);
      if (parts.length === 0) throw new Error("Empty path.");
      let dir = this.handle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      await dir.removeEntry(parts[parts.length - 1], { recursive: false });
    },
  };

  window.DSWorkspace = Workspace;
  Workspace.init();

  // Diagnostic helper: reports the current binding state without needing
  // a DevTools context switch. Callable as DS.workspaceDiag() from any
  // script in the content-script world.
  function workspaceDiag() {
    return {
      path: location.pathname,
      chatId:
        window.DS && DS.utils && typeof DS.utils.getChatId === "function"
          ? DS.utils.getChatId()
          : "?",
      boundKey: Workspace._boundKey || null,
      hasHandle: !!Workspace.handle,
      handleName: Workspace.handle ? Workspace.handle.name : null,
      needsPermission: !!Workspace.needsPermission,
      meta: Workspace._meta || null,
      dbVersion: DB_VERSION,
    };
  }
  Workspace.diag = workspaceDiag;
  if (window.DS) window.DS.workspaceDiag = workspaceDiag;

  // SPA route changes do not reload the page, so poll the pathname and
  // re-bind when the user switches chats. The chat id is checked too, so
  // navigating between two URLs that resolve to the same chat does not
  // trigger a needless re-init (which would drop the handle momentarily).
  let lastPath = location.pathname;
  let lastChatId = null;
  try {
    lastChatId = window.DS && window.DS.utils ? window.DS.utils.getChatId() : null;
  } catch (_) {}
  setInterval(() => {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    let nextId = null;
    try {
      nextId = window.DS && window.DS.utils ? window.DS.utils.getChatId() : null;
    } catch (_) {}
    if (nextId === lastChatId) return;
    lastChatId = nextId;
    Workspace.init();
  }, 500);
})();