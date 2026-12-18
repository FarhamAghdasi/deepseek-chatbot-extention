/**
 * Captures files added through the DeepSeek composer (file input, drag/drop,
 * and clipboard paste), stores their text content in chrome.storage.local keyed by
 * an FNV-1a hash, and later matches them against [FILE: path] markers.
 */
(function () {
  "use strict";
  const DS = window.DS;

  const FileInterceptor = {
    files: [],
    TEXT_EXT: new Set([
      "js","mjs","cjs","ts","tsx","jsx","py","rb","go","rs","java","kt","kts",
      "c","h","cc","cpp","hpp","cs","php","swift","scala","sh","bash","zsh",
      "md","markdown","json","jsonc","yml","yaml","toml","ini","cfg","conf",
      "html","htm","css","scss","sass","less","vue","svelte","astro",
      "xml","svg","sql","txt","env","gitignore","dockerfile","makefile",
    ]),
    _initialized: false,

    async init() {
      if (this._initialized) return;
      this._initialized = true;

      try {
        const r = await chrome.storage.local.get("ds_files_index");
        this.files = Array.isArray(r.ds_files_index) ? r.ds_files_index : [];
      } catch (_) {
        this.files = [];
      }

      // Keep attachment metadata associated with its originating chat. The
      // context meter filters by chatId, so old files from other chats never
      // inflate the current-chat view. Prune only very old metadata records.
      const now = Date.now();
      const RETENTION = 90 * 24 * 60 * 60 * 1000;
      const before = this.files.length;
      this.files = this.files.filter((f) => !f.addedAt || now - f.addedAt <= RETENTION);
      if (this.files.length !== before) {
        try { await chrome.storage.local.set({ ds_files_index: this.files }); } catch (_) {}
      }

      document.addEventListener("change", (e) => this.onChange(e), true);
      document.addEventListener("drop", (e) => this.onDrop(e), true);
      document.addEventListener("paste", (e) => this.onPaste(e), true);
      if (DS.TokenMeter) DS.TokenMeter.refresh();

      let lastChatId = this._chatId();
      setInterval(() => {
        const next = this._chatId();
        if (next !== lastChatId) {
          lastChatId = next;
          this.claimDefaultFiles();
        }
      }, 1000);
    },

    claimDefaultFiles() {
      const id = this._chatId();
      if (id === "default") return false;
      let changed = false;
      const now = Date.now();
      const ONE_HOUR = 60 * 60 * 1000;
      for (const f of this.files) {
        // Only claim files uploaded in the "default" (home page) context
        // within the last hour. Do not claim legacy files (missing chatId)
        // or older "default" files from previous sessions.
        if (f.chatId === "default" && f.addedAt && now - f.addedAt < ONE_HOUR) {
          f.chatId = id;
          changed = true;
        }
      }
      if (changed) {
        try {
          chrome.storage.local.set({ ds_files_index: this.files });
        } catch (_) {}
        if (DS.TokenMeter) DS.TokenMeter.refresh();
        if (DS.ApplyPanel) DS.ApplyPanel.refresh(true);
      }
      return changed;
    },

    resetFiles() {
      this.files = [];
      try {
        chrome.storage.local.set({ ds_files_index: [] });
      } catch (_) {}
      if (DS.TokenMeter) DS.TokenMeter.refresh();
      if (DS.ApplyPanel) DS.ApplyPanel.refresh(true);
    },

    async onChange(e) {
      const el = e.target;
      if (!el || el.tagName !== "INPUT" || el.type !== "file") return;
      const list = Array.from(el.files || []);
      for (const f of list) await this.capture(f);
    },

    async onDrop(e) {
      const list = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      for (const f of list) await this.capture(f);
    },

    async onPaste(e) {
      const clipboard = e.clipboardData;
      if (!clipboard) return;
      let list = Array.from(clipboard.files || []);
      if (!list.length && clipboard.items) {
        list = Array.from(clipboard.items)
          .filter((item) => item && item.kind === "file")
          .map((item) => {
            try { return item.getAsFile(); } catch (_) { return null; }
          })
          .filter(Boolean);
      }
      for (const file of list) await this.capture(file);
    },

    isTextLike(file) {
      if (file.type && file.type.startsWith("text/")) return true;
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      return this.TEXT_EXT.has(ext);
    },

    _chatId() {
      try {
        return DS && DS.utils && typeof DS.utils.getChatId === "function"
          ? DS.utils.getChatId()
          : "default";
      } catch (_) {
        return "default";
      }
    },

    // Strictly scope the metadata list to the active chat. Files belonging
    // to other conversations are never exposed to the context meter.
    filesForChat() {
      const id = this._chatId();
      // Ignore legacy unscoped entries; they cannot be attributed safely.
      return this.files.filter((f) => f.chatId === id);
    },

    async capture(file) {
      if (!file || typeof file.size !== "number") return;
      const chatId = this._chatId();
      const now = Date.now();
      const lastModified = Number(file.lastModified) || 0;
      const mimeExt = ({
        "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
        "image/gif": "gif", "application/pdf": "pdf",
      })[file.type] || "bin";
      const fileName = (typeof file.name === "string" && file.name.trim())
        ? file.name.trim() : `pasted-file-${now}.${mimeExt}`;
      const duplicate = this.files.find((entry) =>
        entry && entry.chatId === chatId &&
        entry.name === fileName && Number(entry.size) === Number(file.size) &&
        Number(entry.lastModified || 0) === lastModified &&
        now - Number(entry.addedAt || 0) < 8000
      );
      if (duplicate) return;

      // Always register file metadata (including PDFs, images and files too
      // large for local text capture). The meter relies on this exact byte size.
      const entry = {
        id: "file_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 9),
        name: fileName,
        size: Number(file.size) || 0,
        type: file.type || "",
        lastModified,
        chatId,
        addedAt: now,
        hash: null,
        contentCaptured: false,
      };

      // Text extraction is only for the existing apply-diff fallback feature;
      // it is deliberately not required for accurate attachment accounting.
      if (this.isTextLike({ name: fileName, type: file.type || "" }) && file.size <= 5 * 1024 * 1024) {
        try {
          const content = await file.text();
          const hash = this.hash(content);
          const stored = await chrome.storage.local.get("ds_file_" + hash).catch(() => ({}));
          if (!stored["ds_file_" + hash]) {
            await chrome.storage.local.set({
              ["ds_file_" + hash]: { name: fileName, content },
            });
          }
          entry.hash = hash;
          entry.contentCaptured = true;
        } catch (err) {
          // Metadata still counts even when content storage is unavailable.
          console.warn("[DS-Extension] Text capture unavailable for", fileName, err);
        }
      }

      this.files.push(entry);
      try {
        await chrome.storage.local.set({ ds_files_index: this.files });
      } catch (err) {
        console.warn("[DS-Extension] Could not persist file metadata:", err);
      }
      if (DS.ApplyPanel) DS.ApplyPanel.refresh(true);
      if (DS.TokenMeter) DS.TokenMeter.refresh();
    },

    hash(text) {
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = (h * 0x01000193) >>> 0;
      }
      return h.toString(16);
    },

    async getContent(hash) {
      const key = "ds_file_" + hash;
      try {
        const r = await chrome.storage.local.get(key);
        return r[key] || null;
      } catch (_) {
        return null;
      }
    },

    matchByPath(path) {
      if (!path) return null;
      const scoped = this.filesForChat().filter((file) => file && file.hash);
      if (scoped.length === 0) return null;
      const clean = path.replace(/^\.\//, "").replace(/\\/g, "/");
      const base = clean.split("/").pop();
      const lowerBase = base.toLowerCase();
      const lowerClean = clean.toLowerCase();

      let m = scoped.find((f) => f.name === base);
      if (m) return m;
      m = scoped.find((f) => f.name.toLowerCase() === lowerBase);
      if (m) return m;
      m = scoped.find((f) => lowerClean.endsWith(f.name.toLowerCase()));
      return m || null;
    },
  };

  DS.FileInterceptor = FileInterceptor;
})();