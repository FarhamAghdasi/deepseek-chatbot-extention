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
      "js","mjs","cjs","ts","tsx","jsx","mts","cts","py","pyi","rb","go","rs",
      "java","kt","kts","groovy","gradle","c","h","cc","cpp","cxx","hpp","hh",
      "cs","fs","vb","php","swift","scala","sh","bash","zsh","fish","ps1","bat","cmd",
      "md","markdown","mdx","rst","tex","json","jsonc","json5","jsonl","yml","yaml",
      "toml","ini","cfg","conf","properties","env","html","htm","css","scss","sass",
      "less","vue","svelte","astro","xml","svg","sql","graphql","gql","prisma","proto",
      "tf","hcl","nix","lua","r","dart","zig","ex","exs","erl","clj","hs","ml","sol",
      "csv","tsv","log","txt","lock","ipynb","gitignore","dockerignore","dockerfile","makefile",
    ]),
    SPECIAL_NAMES: new Set([
      "dockerfile","makefile","readme","license","changelog","procfile","gemfile",
      "rakefile","jenkinsfile","vagrantfile","justfile",".gitignore",".gitattributes",
      ".dockerignore",".editorconfig",".eslintrc",".prettierrc",".babelrc",".npmrc",".env",
    ]),
    TEXT_MIME_EXTRA: new Set([
      "application/json","application/xml","application/javascript","application/x-javascript",
      "application/typescript","application/x-yaml","application/yaml","application/toml",
      "application/x-sh","application/sql","application/graphql","application/ld+json",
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
      await this._pruneOrphanBlobs();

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

    async _pruneOrphanBlobs() {
      try {
        const all = await chrome.storage.local.get(null);
        const keep = new Set(
          this.files.map((f) => (f && f.hash ? "ds_file_" + f.hash : null)).filter(Boolean)
        );
        const stale = Object.keys(all).filter(
          (k) => k.startsWith("ds_file_") && !keep.has(k)
        );
        if (stale.length) await chrome.storage.local.remove(stale);
      } catch (_) {}
    },

    resetFiles() {
      this.files = [];
      try {
        chrome.storage.local.set({ ds_files_index: [] });
      } catch (_) {}
      this._pruneOrphanBlobs();
      if (DS.TokenMeter) DS.TokenMeter.refresh();
      if (DS.ApplyPanel) DS.ApplyPanel.refresh(true);
    },

    async removeFile(id) {
      if (!id) return false;
      const before = this.files.length;
      this.files = this.files.filter((f) => f && f.id !== id);
      if (this.files.length === before) return false;
      try {
        await chrome.storage.local.set({ ds_files_index: this.files });
      } catch (_) {}
      await this._pruneOrphanBlobs();
      if (DS.TokenMeter) DS.TokenMeter.refresh();
      if (DS.ApplyPanel) DS.ApplyPanel.refresh(true);
      return true;
    },

    async clearChatFiles() {
      const chatId = this._chatId();
      const before = this.files.length;
      this.files = this.files.filter((f) => f && f.chatId !== chatId);
      if (this.files.length === before) return 0;
      try {
        await chrome.storage.local.set({ ds_files_index: this.files });
      } catch (_) {}
      await this._pruneOrphanBlobs();
      if (DS.TokenMeter) DS.TokenMeter.refresh();
      if (DS.ApplyPanel) DS.ApplyPanel.refresh(true);
      return before - this.files.length;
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
      if (!file) return false;
      const mime = String(file.type || "").split(";")[0].trim().toLowerCase();
      if (mime.startsWith("text/") || this.TEXT_MIME_EXTRA.has(mime)) return true;
      const rawName = String(file.name || "").replace(/\\/g, "/").split("/").pop() || "";
      const lower = rawName.toLowerCase();
      if (this.SPECIAL_NAMES.has(lower) || lower.startsWith(".env.")) return true;
      const dot = lower.lastIndexOf(".");
      if (dot > 0) {
        const ext = lower.slice(dot + 1);
        return this.TEXT_EXT.has(ext);
      }
      return false;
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
          entry.tokenEstimate = (DS.TokenMeter && typeof DS.TokenMeter.estimate === "function")
            ? DS.TokenMeter.estimate(content)
            : Math.ceil(content.length / 4);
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
      m = scoped.find((f) => {
        const lf = f.name.toLowerCase();
        return lowerClean === lf || lowerClean.endsWith("/" + lf);
      });
      return m || null;
    },
  };

  DS.FileInterceptor = FileInterceptor;
})();