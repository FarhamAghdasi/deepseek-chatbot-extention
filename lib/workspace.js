/**
 * Workspace folder: user grants a directory once (File System Access API),
 * handle is persisted in IndexedDB, read/write paths relative to that folder.
 * Exposed as window.DSWorkspace.
 */
(function () {
  "use strict";

  const DB_NAME = "ds_workspace";
  const STORE = "handles";
  const ROOT_KEY = "root";

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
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

  function splitPath(p) {
    return p.replace(/^\.\//, "").replace(/\\/g, "/").split("/").filter(Boolean);
  }

  const Workspace = {
    handle: null,
    _listeners: new Set(),

    on(cb) { this._listeners.add(cb); },
    emit() { for (const cb of this._listeners) cb(); },

    async init() {
      try {
        const h = await idbGet(ROOT_KEY);
        if (!h) return;
        this.handle = h;
        const perm = await h.queryPermission({ mode: "readwrite" });
        this.needsPermission = perm !== "granted";
      } catch (_) { /* ignore */ }
      this.emit();
    },

    async attach() {
      if (!window.showDirectoryPicker) {
        throw new Error("File System Access API not supported in this browser.");
      }
      const h = await window.showDirectoryPicker({ mode: "readwrite" });
      this.handle = h;
      this.needsPermission = false;
      await idbSet(ROOT_KEY, h);
      this.emit();
      return h;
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
  };

  window.DSWorkspace = Workspace;
  Workspace.init();
})();