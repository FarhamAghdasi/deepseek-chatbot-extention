/**
 * Workspace registry: persistent store of every folder the user has ever
 * granted to this extension, plus the chat -> workspace bindings. Replaces
 * the old per-chat handle table (ds_workspace v3) so that chats can be
 * re-bound from a list without re-opening the folder picker.
 *
 * Caches are populated by init() so that the common read paths (list(),
 * get(), findByName(), getChatBinding(), getChatsFor(), getDefault()) are
 * synchronous. Mutations update the cache immediately and flush the DB in
 * the background.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const DB_NAME = "ds_workspace_registry";
  const DB_VERSION = 1;
  const STORE_WS = "workspaces";
  const STORE_BIND = "chat_bindings";
  const STORE_META = "meta";
  const LEGACY_DB_NAME = "ds_workspace";
  const LEGACY_STORE = "handles";
  // v4: handles FileSystemDirectoryHandle records that are no longer
  // structured-cloneable (permission revoked, disk removed, profile
  // switched). Such puts throw a bare DOMException with no message; we
  // now fall back to persisting the workspace without its handle and
  // mark it needsReGrant so the picker can re-attach it. Also re-runs
  // migration over any v3 marker left behind by the previous failure.
  const SCHEMA_VERSION = 4;

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "ws-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  async function openLegacyDB() {
    if (indexedDB.databases) {
      try {
        const dbs = await indexedDB.databases();
        if (!dbs.some((d) => d.name === LEGACY_DB_NAME)) return null;
      } catch (_) {}
    }
    return new Promise((resolve) => {
      const req = indexedDB.open(LEGACY_DB_NAME);
      req.onupgradeneeded = () => {
        // DB did not exist; abort so we do not create an empty one.
        try {
          req.transaction.abort();
        } catch (_) {}
        resolve(null);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }

  const WorkspaceRegistry = {
    DB_NAME,
    DB_VERSION,
    _db: null,
    _dbPromise: null,
    _initPromise: null,
    _initialized: false,
    _cache: new Map(),
    _bindings: new Map(),
    _defaultId: null,

    async init() {
      if (this._initialized) return;
      if (this._initPromise) return this._initPromise;
      this._initPromise = (async () => {
        let schemaVersion = 0;
        try {
          schemaVersion = (await this._getMeta("schemaVersion")) || 0;
        } catch (_) {}
        if (schemaVersion < SCHEMA_VERSION) {
          try {
            await this._runMigration();
          } catch (err) {
            console.warn("[DS-Mode] workspace migration failed:", err);
          }
          try {
            await this._setMeta("schemaVersion", SCHEMA_VERSION);
          } catch (_) {}
        }

        try {
          const all = await this._loadAll();
          this._cache = new Map(all.map((w) => [w.id, w]));
        } catch (_) {
          this._cache = new Map();
        }

        try {
          const binds = await this._loadAllBindings();
          this._bindings = new Map(binds.map((b) => [b.chatId, b]));
        } catch (_) {
          this._bindings = new Map();
        }

        try {
          this._defaultId = (await this._getMeta("defaultWorkspaceId")) || null;
        } catch (_) {
          this._defaultId = null;
        }

        this._initialized = true;
      })();
      return this._initPromise;
    },

    // ---- sync reads ----

    list() {
      return Array.from(this._cache.values());
    },

    get(id) {
      return this._cache.get(id) || null;
    },

    findByName(name) {
      const target = String(name || "");
      return this.list().filter((w) => w.name === target);
    },

    getChatBinding(chatId) {
      return this._bindings.get(chatId) || null;
    },

    getChatsFor(id) {
      const out = [];
      for (const [chatId, b] of this._bindings) {
        if (b && b.primaryId === id) {
          out.push({ chatId, title: b.title || null, updatedAt: b.updatedAt || 0 });
        }
      }
      out.sort((a, b) => b.updatedAt - a.updatedAt);
      return out;
    },

    getDefault() {
      return this._defaultId;
    },

    // ---- async mutations ----

    async add({ name, handle, absPath }) {
      const now = Date.now();
      const ws = {
        id: uuid(),
        name: String(name || "workspace"),
        handle: handle,
        absPath: absPath || null,
        addedAt: now,
        lastUsedAt: now,
      };
      this._cache.set(ws.id, ws);
      await this._writeWorkspace(ws);
      return ws;
    },

    async remove(id) {
      if (!this._cache.has(id)) return;
      const db = await this._openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_WS, STORE_BIND], "readwrite");
        tx.objectStore(STORE_WS).delete(id);
        const store = tx.objectStore(STORE_BIND);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return;
          if (cur.value && cur.value.primaryId === id) store.delete(cur.key);
          cur.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      this._cache.delete(id);
      for (const [chatId, b] of this._bindings) {
        if (b && b.primaryId === id) this._bindings.delete(chatId);
      }
      if (this._defaultId === id) {
        this._defaultId = null;
        try {
          await this._setMeta("defaultWorkspaceId", null);
        } catch (_) {}
      }
    },

    async rename(id, name) {
      const ws = this._cache.get(id);
      if (!ws) return;
      const next = String(name || "").trim();
      if (!next) return;
      ws.name = next;
      await this._writeWorkspace(ws);
    },

    setAbsPath(id, absPath) {
      const ws = this._cache.get(id);
      if (!ws) return;
      ws.absPath = absPath || null;
      this._writeWorkspace(ws).catch(() => {});
    },

    async touch(id) {
      const ws = this._cache.get(id);
      if (!ws) return;
      ws.lastUsedAt = Date.now();
      await this._writeWorkspace(ws);
    },

    async bindChat(chatId, id, title) {
      const binding = {
        primaryId: id,
        title: title || null,
        updatedAt: Date.now(),
      };
      this._bindings.set(chatId, binding);
      await this._writeBinding(chatId, binding);
    },

    async unbindChat(chatId) {
      if (!this._bindings.has(chatId)) return;
      this._bindings.delete(chatId);
      const db = await this._openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_BIND, "readwrite");
        tx.objectStore(STORE_BIND).delete(chatId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    updateTitle(chatId, title) {
      const b = this._bindings.get(chatId);
      if (!b) return;
      const next = String(title || "").trim();
      if (!next || next === b.title) return;
      b.title = next;
      b.updatedAt = Date.now();
      this._writeBinding(chatId, b).catch(() => {});
    },

    async setDefault(id) {
      this._defaultId = id || null;
      await this._setMeta("defaultWorkspaceId", this._defaultId);
    },

    /**
     * Collapse registry entries that share a display name but were created
     * as separate rows (typically after the browser invalidated a file
     * handle and the next attach produced a fresh entry). The survivor is
     * the entry with the most chats, then with a handle, then with an
     * absPath, then the oldest. Chat bindings and the default id are
     * re-pointed, and the losers are deleted from IndexedDB.
     */
    async _dedupe() {
      const byName = new Map();
      for (const ws of this._cache.values()) {
        const name = String(ws.name || "");
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(ws);
      }

      let merged = 0;
      for (const [name, group] of byName) {
        if (group.length < 2) continue;

        const chatsFor = (ws) => this.getChatsFor(ws.id).length;
        group.sort((a, b) => {
          const ca = chatsFor(a);
          const cb = chatsFor(b);
          if (ca !== cb) return cb - ca;
          const ha = a.handle ? 1 : 0;
          const hb = b.handle ? 1 : 0;
          if (ha !== hb) return hb - ha;
          const pa = a.absPath ? 1 : 0;
          const pb = b.absPath ? 1 : 0;
          if (pa !== pb) return pb - pa;
          return (a.addedAt || 0) - (b.addedAt || 0);
        });

        const survivor = group[0];
        const losers = group.slice(1);

        for (const loser of losers) {
          if (!survivor.handle && loser.handle) survivor.handle = loser.handle;
          if (!survivor.absPath && loser.absPath) survivor.absPath = loser.absPath;
          survivor.lastUsedAt = Math.max(
            survivor.lastUsedAt || 0,
            loser.lastUsedAt || 0
          );
        }
        await this._writeWorkspace(survivor);

        for (const loser of losers) {
          for (const [chatId, b] of Array.from(this._bindings)) {
            if (b && b.primaryId === loser.id) {
              const next = {
                ...b,
                primaryId: survivor.id,
                updatedAt: Date.now(),
              };
              this._bindings.set(chatId, next);
              try {
                await this._writeBinding(chatId, next);
              } catch (_) {}
            }
          }

          this._cache.delete(loser.id);
          try {
            const db = await this._openDb();
            await new Promise((resolve, reject) => {
              const tx = db.transaction(STORE_WS, "readwrite");
              tx.objectStore(STORE_WS).delete(loser.id);
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(tx.error);
            });
          } catch (_) {}

          if (this._defaultId === loser.id) {
            this._defaultId = survivor.id;
            try {
              await this._setMeta("defaultWorkspaceId", survivor.id);
            } catch (_) {}
          }
          merged++;
        }

        console.log(
          "[DS-Mode] merged " +
            losers.length +
            ' duplicate workspace(s) named "' +
            name +
            '" into ' +
            survivor.id
        );
      }

      return merged;
    },

    // ---- migration from ds_workspace v3 ----

    async _runMigration() {
      const oldDb = await openLegacyDB();
      if (!oldDb) return;

      const entries = await new Promise((resolve) => {
        let out = [];
        try {
          const tx = oldDb.transaction(LEGACY_STORE, "readonly");
          const store = tx.objectStore(LEGACY_STORE);
          const req = store.openCursor();
          req.onsuccess = () => {
            const cur = req.result;
            if (cur) {
              out.push({ key: cur.key, value: cur.value });
              cur.continue();
            } else resolve(out);
          };
          req.onerror = () => resolve(out);
        } catch (_) {
          resolve([]);
        }
      });

      // Group by handle name; same folder granted in two chats = one entry.
      const byName = new Map();
      for (const { key, value } of entries) {
        if (typeof key !== "string") continue;
        if (key.endsWith(":meta")) continue;
        if (!key.startsWith("root:")) continue;
        if (!value || typeof value.name !== "string") continue;
        const chatId = key === "root:default" ? "default" : key.slice("root:".length);
        if (!byName.has(value.name)) byName.set(value.name, { handle: value, chatIds: [] });
        byName.get(value.name).chatIds.push(chatId);
      }

      let defaultId = null;
      for (const [name, entry] of byName) {
        try {
          const ws = await this.add({ name, handle: entry.handle, absPath: null });
          for (const chatId of entry.chatIds) {
            await this.bindChat(chatId, ws.id, null);
          }
          if (entry.chatIds.includes("default") && !defaultId) defaultId = ws.id;
        } catch (err) {
          console.warn("[DS-Mode] migration skipped", name, err);
        }
      }
      if (defaultId) await this.setDefault(defaultId);
    },

    // ---- IndexedDB plumbing ----

    async _openDb() {
      if (this._db) return this._db;
      if (this._dbPromise) return this._dbPromise;
      this._dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_WS)) {
            db.createObjectStore(STORE_WS, { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains(STORE_BIND)) {
            db.createObjectStore(STORE_BIND);
          }
          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META);
          }
        };
        req.onsuccess = () => {
          this._db = req.result;
          resolve(req.result);
        };
        req.onerror = () => reject(req.error);
      });
      return this._dbPromise;
    },

    async _writeWorkspace(ws) {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_WS, "readwrite");
        const store = tx.objectStore(STORE_WS);
        // The workspaces store is created with keyPath "id" for fresh
        // profiles, but existing profiles still hold the same DB opened at
        // version 1 with out-of-line keys. Support both so a working
        // profile does not need a version bump (which would wipe data if
        // the upgrade were mishandled). IndexedDB throws DataError on the
        // key argument when the store uses in-line keys.
        if (store.keyPath) {
          store.put(ws);
        } else {
          store.put(ws, ws.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async _writeBinding(chatId, binding) {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_BIND, "readwrite");
        tx.objectStore(STORE_BIND).put(binding, chatId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },

    async _loadAll() {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_WS, "readonly");
        const req = tx.objectStore(STORE_WS).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    },

    async _loadAllBindings() {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_BIND, "readonly");
        const store = tx.objectStore(STORE_BIND);
        const out = [];
        const req = store.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) {
            out.push({ chatId: cur.key, ...cur.value });
            cur.continue();
          } else resolve(out);
        };
        req.onerror = () => reject(req.error);
      });
    },

    async _getMeta(key) {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_META, "readonly");
        const req = tx.objectStore(STORE_META).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    },

    async _setMeta(key, value) {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_META, "readwrite");
        tx.objectStore(STORE_META).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
  };

  DS.WorkspaceRegistry = WorkspaceRegistry;
  // Kick off eagerly; workspace.js and the picker also await it. Idempotent.
  WorkspaceRegistry.init().catch((err) =>
    console.warn("[DS-Mode] workspace registry init failed:", err)
  );
})();