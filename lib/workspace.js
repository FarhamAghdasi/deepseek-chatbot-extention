/**
 * Workspace folder: user grants a directory once (File System Access API).
 * Backed by two stores:
 *   - DS.WorkspaceRegistry: the authoritative multi-workspace list + the
 *     chat -> workspace bindings (IndexedDB "ds_workspace_registry").
 *   - A small per-chat legacy IndexedDB ("ds_workspace") kept only so a
 *     handle survives a reload before the registry binding is written.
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
  // A per-chat tombstone prevents the default workspace from being silently
  // re-attached after the user explicitly chose Forget for this chat.
  const FORGOTTEN_SUFFIX = ":explicitly-forgotten";

  // Current chat id resolved through DS.utils when available, falling back
  // to the URL when this module runs before DS.utils is wired up.
  function currentChatId() {
    try {
      const DS = window.DS;
      if (DS && DS.utils && typeof DS.utils.getChatId === "function") {
        return DS.utils.getChatId() || "default";
      }
      const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
      return m ? m[1] : "default";
    } catch (_) {
      return "default";
    }
  }

  // Resolve the IndexedDB key for the workspace bound to the current chat.
  function chatKey() {
    return "root:" + currentChatId();
  }

  function registry() {
    return window.DS ? window.DS.WorkspaceRegistry : null;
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

  // Find (or create) the registry entry for a freshly-granted handle. Two
  // handles for the same folder compare equal via isSameEntry even across
  // reloads, so a folder re-attached by name+identity reuses its row
  // instead of appearing twice in the picker.
  async function findOrCreateRegistryEntry(reg, handle) {
    const candidates = reg.findByName(handle.name);

    // 1) Exact identity match: the same folder re-picked in a new chat.
    for (const c of candidates) {
      if (!c.handle) continue;
      try {
        if (await handle.isSameEntry(c.handle)) {
          c.handle = handle; // refresh with the live handle instance
          await reg._writeWorkspace(c);
          return c;
        }
      } catch (_) {
        /* isSameEntry can throw if a handle is stale; fall through */
      }
    }

    // 2) No identity match. Reuse a same-named entry that lost its handle
    //    (browsers drop directory handles across restarts) instead of
    //    piling up duplicates. Distinct folders that happen to share a
    //    name still create new entries because their handles would have
    //    matched via isSameEntry above.
    const handleLess = candidates.filter((c) => !c.handle);
    if (handleLess.length > 0) {
      handleLess.sort(
        (a, b) => reg.getChatsFor(b.id).length - reg.getChatsFor(a.id).length
      );
      const c = handleLess[0];
      c.handle = handle;
      c.lastUsedAt = Date.now();
      await reg._writeWorkspace(c);
      return c;
    }

    return reg.add({ name: handle.name, handle, absPath: null });
  }

  const Workspace = {
    handle: null,
    id: null,
    _listeners: new Set(),

    on(cb) { this._listeners.add(cb); },
    emit() { for (const cb of this._listeners) cb(); },

    async _checkPermission(handle) {
      try {
        const q = await handle.queryPermission({ mode: "readwrite" });
        return q !== "granted";
      } catch (_) {
        return true;
      }
    },

    // Adopt a legacy (pre-registry) handle: wraps the handle in a registry
    // entry, binds the current chat to it, and persists it under the
    // legacy key so readFile/writeFile/init keep working the same way.
    async _adoptLegacyHandle(h, key) {
      this.handle = h;
      this._boundKey = key;
      this.needsPermission = await this._checkPermission(h);
      let meta = null;
      try { meta = await idbGet(key + META_SUFFIX); } catch (_) {}
      this._meta = meta || { name: h.name, attachedAt: null };

      const reg = registry();
      if (reg) {
        try {
          await reg.init();
          const ws = await findOrCreateRegistryEntry(reg, h);
          this.id = ws.id;
          await reg.bindChat(currentChatId(), ws.id, document.title || null);
        } catch (_) {
          /* registry unavailable; handle still works for file I/O */
        }
      }
    },

    async init() {
      const chatId = currentChatId();
      const key = "root:" + chatId;
      const reg = registry();
      let explicitlyForgotten = false;
      try { explicitlyForgotten = !!(await idbGet(key + FORGOTTEN_SUFFIX)); } catch (_) {}

      // Registry-first: if this chat already has a binding, trust it —
      // it is the single source of truth for "which workspace is this".
      if (reg) {
        try {
          await reg.init();
          let binding = reg.getChatBinding(chatId);
          if (explicitlyForgotten) {
            if (binding) {
              try { await reg.unbindChat(chatId); } catch (_) {}
              binding = null;
            }
          } else if (!binding && chatId !== "default") {
            const defaultBinding = reg.getChatBinding("default");
            if (defaultBinding) {
              binding = defaultBinding;
              await reg.bindChat(chatId, binding.primaryId, document.title || null);
              try { await reg.unbindChat("default"); } catch (_) {}
            }
          }
          if (binding && !explicitlyForgotten) {
            const ws = reg.get(binding.primaryId);
            if (ws) {
              this.id = ws.id;
              this.handle = ws.handle || null;
              this._boundKey = key;
              this.needsPermission = ws.handle
                ? await this._checkPermission(ws.handle)
                : true;
              this._meta = { name: ws.name, attachedAt: ws.addedAt || null };
              this.emit();
              return;
            }
          }
        } catch (_) {
          /* fall through to legacy lookup below */
        }
      }

      let h = null;
      try {
        h = explicitlyForgotten ? null : await idbGet(key);
        if (!explicitlyForgotten && !h) {
          // One-time migration: adopt the legacy single-workspace handle
          // for the chat the user is currently in.
          const legacy = await idbGet(LEGACY_ROOT_KEY);
          if (legacy) {
            h = legacy;
            await idbSet(key, h);
            try { await idbDelete(LEGACY_ROOT_KEY); } catch (_) {}
          }
        }
        if (!explicitlyForgotten && !h && key !== DEFAULT_KEY) {
          // Adopt a folder that was attached on the new-chat page before
          // the URL gained a chat id.
          const pending = await idbGet(DEFAULT_KEY);
          if (pending) {
            h = pending;
            await idbSet(key, h);
            try { await idbDelete(DEFAULT_KEY); } catch (_) {}
          }
        }

        if (h) {
          await this._adoptLegacyHandle(h, key);
          this.emit();
          return;
        }

        // Nothing bound yet anywhere for this chat. If the user has
        // designated a default workspace, auto-bind new chats to it so a
        // brand-new chat starts attached instead of empty.
        if (reg && !explicitlyForgotten) {
          const defId = reg.getDefault();
          if (defId) {
            const ws = reg.get(defId);
            if (ws) {
              this.id = ws.id;
              this.handle = ws.handle || null;
              this._boundKey = key;
              this.needsPermission = ws.handle
                ? await this._checkPermission(ws.handle)
                : true;
              this._meta = { name: ws.name, attachedAt: ws.addedAt || null };
              try { await reg.bindChat(chatId, ws.id, document.title || null); } catch (_) {}
              this.emit();
              return;
            }
          }
        }

        this.handle = null;
        this.id = null;
        this._boundKey = key;
        this.needsPermission = false;
        this._meta = null;
      } catch (_) {
        this.handle = null;
        this.id = null;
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
      try { await idbDelete(key + FORGOTTEN_SUFFIX); } catch (_) {}
      this.handle = h;
      this.needsPermission = false;
      this._boundKey = key;
      await idbSet(key, h);
      this._meta = { name: h.name, attachedAt: Date.now() };
      try { await idbSet(key + META_SUFFIX, this._meta); } catch (_) {}

      const reg = registry();
      this.id = null;
      if (reg) {
        try {
          await reg.init();
          const ws = await findOrCreateRegistryEntry(reg, h);
          this.id = ws.id;
          await reg.bindChat(currentChatId(), ws.id, document.title || null);
          await reg.touch(ws.id);
        } catch (_) {
          /* registry unavailable; handle still usable for this chat */
        }
      }
      this.emit();
      return h;
    },

    // Bind the current chat to an already-registered workspace (picked
    // from the workspace-picker list) instead of opening a new folder
    // picker dialog.
    async attachExisting(id) {
      const reg = registry();
      if (!reg) throw new Error("Workspace registry unavailable.");
      await reg.init();
      const ws = reg.get(id);
      if (!ws) throw new Error("That workspace no longer exists.");
      if (!ws.handle) {
        throw new Error(
          "This workspace needs permission re-granted — use \u201cAttach folder\u2026\u201d to pick it again."
        );
      }

      let needsPermission = await this._checkPermission(ws.handle);
      if (needsPermission) {
        try {
          const r = await ws.handle.requestPermission({ mode: "readwrite" });
          needsPermission = r !== "granted";
        } catch (_) {
          /* keep needsPermission true */
        }
      }

      const key = chatKey();
      try { await idbDelete(key + FORGOTTEN_SUFFIX); } catch (_) {}
      this.handle = ws.handle;
      this.id = ws.id;
      this.needsPermission = needsPermission;
      this._boundKey = key;
      this._meta = { name: ws.name, attachedAt: ws.addedAt || null };

      try {
        await idbSet(key, ws.handle);
        await idbSet(key + META_SUFFIX, this._meta);
      } catch (_) {}

      await reg.bindChat(currentChatId(), ws.id, document.title || null);
      await reg.touch(ws.id);
      this.emit();
      return ws.handle;
    },

    // Metadata for the current binding: { name, attachedAt, id, needsPermission } or null.
    getInfo() {
      const reg = registry();
      const ws = reg && this.id ? reg.get(this.id) : null;
      if (this._meta || ws) {
        return {
          name: (ws && ws.name) || (this._meta && this._meta.name) || null,
          attachedAt: (this._meta && this._meta.attachedAt) || null,
          id: this.id || null,
          absPath: (ws && ws.absPath) || null,
          needsPermission: !!this.needsPermission,
        };
      }
      if (this.handle) {
        return { name: this.handle.name, attachedAt: null, id: null, absPath: null, needsPermission: !!this.needsPermission };
      }
      return null;
    },

    // Drop the binding for the current chat. Does not touch the files or
    // remove the workspace from the registry — only this chat's binding.
    async forget() {
      const key = chatKey();
      try { await idbDelete(key); } catch (_) {}
      try { await idbDelete(key + META_SUFFIX); } catch (_) {}
      // Persist the tombstone in its own transaction. It must survive even
      // when an older/malformed handle record cannot be removed cleanly.
      try { await idbSet(key + FORGOTTEN_SUFFIX, true); } catch (_) {}
      const reg = registry();
      if (reg) {
        try { await reg.unbindChat(currentChatId()); } catch (_) {}
      }
      this.handle = null;
      this.id = null;
      this._meta = null;
      this._boundKey = key;
      this.emit();
    },

    async ensurePermission() {
      if (!this.handle) return false;
      const q = await this.handle.queryPermission({ mode: "readwrite" });
      if (q === "granted") { this.needsPermission = false; return true; }
      const r = await this.handle.requestPermission({ mode: "readwrite" });
      if (r === "granted") {
        this.needsPermission = false;
        const reg = registry();
        if (reg && this.id) { try { await reg.touch(this.id); } catch (_) {} }
        this.emit();
        return true;
      }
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

    /**
     * Search the attached project for a distinctive FIND block. This is used
     * only as a user-confirmed recovery when a generated diff references a
     * missing or incorrect filename. It never writes files on its own.
     */
    async findFilesContaining(needle, options) {
      if (!this.handle) return [];
      const targets = (Array.isArray(needle) ? needle : [needle])
        .map((value) => String(value == null ? "" : value).trim())
        .filter((value) => value.length >= 8)
        .slice(0, 8);
      if (!targets.length) return [];
      if (!(await this.ensurePermission())) throw new Error("Workspace permission is required to search the project.");

      const opts = options || {};
      const maxResults = Math.max(1, Math.min(20, Number(opts.maxResults) || 10));
      const maxFiles = Math.max(50, Math.min(5000, Number(opts.maxFiles) || 5000));
      const maxDepth = Math.max(1, Math.min(20, Number(opts.maxDepth) || 14));
      const maxFileBytes = Math.max(64 * 1024, Math.min(5 * 1024 * 1024, Number(opts.maxFileBytes) || 2 * 1024 * 1024));
      const maxTotalBytes = Math.max(16 * 1024 * 1024, Math.min(1024 * 1024 * 1024, Number(opts.maxTotalBytes) || 512 * 1024 * 1024));
      const ignoredDirs = new Set([
        ".git", ".svn", ".hg", "node_modules", "vendor", "dist", "build",
        "coverage", ".next", ".nuxt", ".output", ".cache", "target",
        "bin", "obj", ".idea", ".vscode", "__pycache__", ".venv", "venv",
      ]);
      const textExtensions = new Set([
        "js", "mjs", "cjs", "jsx", "ts", "tsx", "vue", "svelte", "astro",
        "php", "py", "rb", "go", "rs", "java", "kt", "kts", "c", "h",
        "cc", "cpp", "hpp", "cs", "swift", "scala", "sh", "bash", "zsh",
        "html", "htm", "css", "scss", "sass", "less", "json", "jsonc",
        "yaml", "yml", "toml", "ini", "cfg", "conf", "xml", "sql", "txt",
        "md", "markdown", "env", "dockerfile", "makefile", "gitignore",
      ]);
      const normalizeWithMap = (value) => {
        let normalized = "";
        const positions = [];
        let inWhitespace = true;
        for (let i = 0; i < value.length; i++) {
          const ch = value[i];
          if (/\s/.test(ch)) {
            if (!inWhitespace) {
              normalized += " ";
              positions.push(i);
              inWhitespace = true;
            }
          } else {
            normalized += ch;
            positions.push(i);
            inWhitespace = false;
          }
        }
        return { text: normalized.trim(), positions };
      };
      const normalizedTargets = targets.map((value) => normalizeWithMap(value).text);
      const results = [];
      let scanned = 0;
      let scannedBytes = 0;

      const visit = async (directory, prefix, depth) => {
        if (depth > maxDepth || scanned >= maxFiles || scannedBytes >= maxTotalBytes || results.length >= maxResults) return;
        for await (const [name, handle] of directory.entries()) {
          if (scanned >= maxFiles || scannedBytes >= maxTotalBytes || results.length >= maxResults) break;
          if (handle.kind === "directory") {
            if (ignoredDirs.has(name.toLowerCase())) continue;
            await visit(handle, prefix ? prefix + "/" + name : name, depth + 1);
            continue;
          }
          if (handle.kind !== "file") continue;
          const lower = name.toLowerCase();
          const extension = lower.includes(".") ? lower.split(".").pop() : lower;
          if (!textExtensions.has(extension) && !["dockerfile", "makefile", ".gitignore"].includes(lower)) continue;
          scanned++;
          try {
            const file = await handle.getFile();
            if (file.size > maxFileBytes || scannedBytes + file.size > maxTotalBytes) continue;
            scannedBytes += file.size;
            const content = await file.text();
            let normalizedFile = null;
            const matchedNeedleIndices = [];
            let firstMatchIndex = -1;
            let bestMatchType = "whitespace-normalized";

            for (let i = 0; i < targets.length; i++) {
              const exactIndex = content.indexOf(targets[i]);
              if (exactIndex >= 0) {
                matchedNeedleIndices.push(i);
                if (firstMatchIndex < 0) firstMatchIndex = exactIndex;
                bestMatchType = "exact";
                continue;
              }
              if (!normalizedTargets[i] || normalizedTargets[i].length < 8) continue;
              if (!normalizedFile) normalizedFile = normalizeWithMap(content);
              const normalizedIndex = normalizedFile.text.indexOf(normalizedTargets[i]);
              if (normalizedIndex >= 0) {
                matchedNeedleIndices.push(i);
                if (firstMatchIndex < 0) {
                  firstMatchIndex = normalizedFile.positions[normalizedIndex] ?? 0;
                }
              }
            }
            if (!matchedNeedleIndices.length) continue;

            const start = Math.max(0, firstMatchIndex - 180);
            const end = Math.min(content.length, firstMatchIndex + 540);
            results.push({
              path: prefix ? prefix + "/" + name : name,
              name,
              size: file.size,
              matchType: bestMatchType,
              matchedNeedleIndices,
              snippet: content.slice(start, end).trim(),
            });
          } catch (_) {
            // Skip unreadable or permission-protected individual files.
          }
        }
      };

      await visit(this.handle, "", 0);
      return results;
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
      chatId: currentChatId(),
      boundKey: Workspace._boundKey || null,
      hasHandle: !!Workspace.handle,
      handleName: Workspace.handle ? Workspace.handle.name : null,
      registryId: Workspace.id || null,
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
  let lastChatId = currentChatId();
  let lastTitle = document.title;
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      const nextId = currentChatId();
      if (nextId !== lastChatId) {
        lastChatId = nextId;
        lastTitle = document.title;
        Workspace.init();
        return;
      }
    }
    // DeepSeek sets the real chat title asynchronously after the first
    // reply; keep the registry's binding title (shown in the workspace
    // picker's chat list) in sync so it doesn't stay "(untitled chat)".
    if (document.title !== lastTitle) {
      lastTitle = document.title;
      const reg = registry();
      if (reg && typeof reg.updateTitle === "function") {
        try { reg.updateTitle(lastChatId, document.title); } catch (_) {}
      }
    }
  }, 500);
})();
