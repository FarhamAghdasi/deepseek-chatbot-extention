/**
 * Captures files uploaded through the DeepSeek composer (input[type=file] and
 * drag & drop), stores their text content in chrome.storage.local keyed by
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

      // Purge files older than 1 day to prevent legacy captures from
      // inflating the token meter. Older files from previous chats that
      // were mistakenly claimed by the old claimDefaultFiles logic will
      // also be unbound here.
      const now = Date.now();
      const ONE_DAY = 24 * 60 * 60 * 1000;
      let purged = false;
      for (const f of this.files) {
        if (f.addedAt && now - f.addedAt > ONE_DAY) {
          f.chatId = "legacy"; // Unbind from any active chat
          purged = true;
        }
      }
      if (purged) {
        try {
          await chrome.storage.local.set({ ds_files_index: this.files });
        } catch (_) {}
      }

      document.addEventListener("change", (e) => this.onChange(e), true);
      document.addEventListener("drop", (e) => this.onDrop(e), true);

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

    // Entries captured under this chat id, plus any legacy entry with no
    // chatId at all (files captured before this field existed). Every
    // consumer (token-meter's "Uploaded files" total, matchByPath) should
    // go through this instead of the raw `files` array, which accumulates
    // every file ever uploaded in every chat for the life of the profile.
    filesForChat() {
      const id = this._chatId();
      // Strictly per-chat. Legacy entries captured before chat tracking
      // existed are ignored, otherwise they leak into every chat and
      // inflate the context meter.
      return this.files.filter((f) => f.chatId === id);
    },

    async capture(file) {
      if (!this.isTextLike(file)) return;
      if (file.size > 5 * 1024 * 1024) {
        console.warn("[DS-Mode] File too large to capture:", file.name);
        return;
      }
      let content;
      try {
        content = await file.text();
      } catch (_) {
        return;
      }
      const chatId = this._chatId();
      const hash = this.hash(content);
      if (this.files.some((x) => x.hash === hash && x.chatId === chatId)) return;

      try {
        await chrome.storage.local.set({
          ["ds_file_" + hash]: { name: file.name, content },
        });
      } catch (err) {
        console.warn("[DS-Mode] storage.local write failed:", err);
        return;
      }

      const entry = { name: file.name, size: file.size, hash, chatId, addedAt: Date.now() };
      this.files.push(entry);
      try {
        await chrome.storage.local.set({ ds_files_index: this.files });
      } catch (_) {
        /* ignore quota error on index write */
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
      const scoped = this.filesForChat();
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