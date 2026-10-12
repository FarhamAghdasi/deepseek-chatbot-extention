/**
 * Workspace snapshot + diff + restore.
 *
 * Persists in IndexedDB store `snapshots` keyed by workspace folder name.
 * A second store `history` keeps the previous N snapshots so the user can
 * revert the workspace to an earlier state.
 */
(function () {
  "use strict";

  function init(DS) {
    const DB_NAME = "ds_workspace";
    const STORE = "snapshots";
    const HISTORY = "snapshot_history";
    const MAX_FILE_BYTES = 2 * 1024 * 1024;
    const HISTORY_LIMIT = 20;

    const IGNORE_DIRS = new Set([
      ".git", "node_modules", ".next", ".nuxt", "dist", "build", "out",
      "coverage", ".cache", ".turbo", ".parcel-cache", ".vercel",
      ".idea", ".vscode", "__pycache__", ".pytest_cache", ".mypy_cache",
      "target", "bin", "obj", ".gradle", ".dart_tool", ".expo",
    ]);

    const IGNORE_FILES = new Set([
      ".DS_Store", "Thumbs.db", "package-lock.json", "yarn.lock",
      "pnpm-lock.yaml", "bun.lockb", "Cargo.lock", "poetry.lock",
      "Pipfile.lock", "composer.lock", "Gemfile.lock",
    ]);

    const TEXT_EXT = new Set([
      "js","mjs","cjs","ts","tsx","jsx","py","rb","go","rs","java","kt","kts",
      "c","h","cc","cpp","hpp","cs","php","swift","scala","sh","bash","zsh",
      "md","markdown","json","jsonc","yml","yaml","toml","ini","cfg","conf",
      "html","htm","css","scss","sass","less","vue","svelte","astro",
      "xml","svg","sql","txt","env","editorconfig","gitignore","gitattributes",
      "dockerfile","makefile","mk","gradle","properties","lock",
    ]);

    function openDB() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 3);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("handles")) db.createObjectStore("handles");
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
          if (!db.objectStoreNames.contains(HISTORY)) db.createObjectStore(HISTORY);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async function idbGet(store, key) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readonly");
        const req = tx.objectStore(store).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async function idbSet(store, key, value) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    function isTextFile(name) {
      const dot = name.lastIndexOf(".");
      if (dot < 0) {
        return /^(Dockerfile|Makefile|README|LICENSE|CHANGELOG|AUTHORS)$/i.test(name);
      }
      const ext = name.slice(dot + 1).toLowerCase();
      return TEXT_EXT.has(ext);
    }

    function fnv1a(str) {
      let h = 0x811c9dc5;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = (h * 0x01000193) >>> 0;
      }
      return h.toString(16);
    }

    async function walkDir(dirHandle, prefix, out) {
      for await (const [name, handle] of dirHandle.entries()) {
        const path = prefix ? prefix + "/" + name : name;
        if (handle.kind === "directory") {
          if (IGNORE_DIRS.has(name)) continue;
          await walkDir(handle, path, out);
        } else {
          if (IGNORE_FILES.has(name)) continue;
          if (!isTextFile(name)) continue;
          try {
            const file = await handle.getFile();
            if (file.size > MAX_FILE_BYTES) continue;
            const text = await file.text();
            out.files[path] = { hash: fnv1a(text), size: file.size };
            out.contents[path] = text;
          } catch (_) {
            /* unreadable — skip */
          }
        }
      }
    }

    function splitLines(s) {
      return s.split("\n");
    }

    function lineDiff(a, b) {
      const A = splitLines(a);
      const B = splitLines(b);
      const n = A.length,
        m = B.length;
      const CAP = 800;
      if (n > CAP || m > CAP) {
        return [
          "--- (file too large for line diff; showing full replace) ---",
          ...A.map((l) => "-" + l),
          ...B.map((l) => "+" + l),
        ];
      }
      const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i][j] =
            A[i] === B[j]
              ? dp[i + 1][j + 1] + 1
              : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const out = [];
      let i = 0,
        j = 0;
      while (i < n && j < m) {
        if (A[i] === B[j]) {
          out.push(" " + A[i]);
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          out.push("-" + A[i]);
          i++;
        } else {
          out.push("+" + B[j]);
          j++;
        }
      }
      while (i < n) out.push("-" + A[i++]);
      while (j < m) out.push("+" + B[j++]);
      return out;
    }

    function makeFilePatch(path, oldText, newText) {
      const lines = lineDiff(oldText, newText);
      if (!lines.some((l) => l.startsWith("+") || l.startsWith("-"))) return null;
      return (
        `diff --ds a/${path} b/${path}\n` +
        `--- a/${path}\n` +
        `+++ b/${path}\n` +
        lines.join("\n") +
        "\n"
      );
    }

    const Snapshot = {
      async take() {
        if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
          throw new Error("No workspace folder attached.");
        }
        const ok = await window.DSWorkspace.ensurePermission();
        if (!ok) throw new Error("Workspace permission denied.");
        const root = window.DSWorkspace.handle;
        const out = { files: {}, contents: {} };
        await walkDir(root, "", out);
        return out;
      },

      async loadBaseline() {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) return null;
        try {
          return (await idbGet(STORE, ws.getName())) || null;
        } catch (_) {
          return null;
        }
      },

      /** Save the given snapshot as baseline AND push the previous one to history. */
      async saveBaseline(snap) {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) return;
        const key = ws.getName();

        // Push current baseline (if any) into history.
        try {
          const prev = await idbGet(STORE, key);
          if (prev) {
            const hist = (await idbGet(HISTORY, key)) || [];
            hist.push({
              takenAt: prev.takenAt,
              files: prev.files || {},
              contents: prev.contents || {},
            });
            while (hist.length > HISTORY_LIMIT) hist.shift();
            await idbSet(HISTORY, key, hist);
          }
        } catch (_) {
          /* ignore */
        }

        await idbSet(STORE, key, {
          takenAt: Date.now(),
          files: snap.files || {},
          contents: snap.contents || {},
        });
      },

      async clearBaseline() {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) return;
        try {
          await idbSet(STORE, ws.getName(), null);
        } catch (_) {
          /* ignore */
        }
      },

      async listHistory() {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) return [];
        try {
          const hist = (await idbGet(HISTORY, ws.getName())) || [];
          return hist.map((h, i) => ({
            index: i,
            takenAt: h.takenAt,
            files: Object.keys(h.files || {}).length,
          }));
        } catch (_) {
          return [];
        }
      },

      /**
       * Revert the workspace to a given history entry. If `index` is omitted,
       * the most recent history entry is used.
       */
      async restore(index) {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) {
          throw new Error("No workspace folder attached.");
        }
        const ok = await ws.ensurePermission();
        if (!ok) throw new Error("Workspace permission denied.");

        const hist = (await idbGet(HISTORY, ws.getName())) || [];
        if (hist.length === 0) {
          throw new Error("No snapshot history available to restore.");
        }
        const idx = index == null ? hist.length - 1 : index;
        if (idx < 0 || idx >= hist.length) {
          throw new Error("History index out of range.");
        }
        const target = hist[idx];

        // Current state (so we don't lose it): write deleted files back too.
        const current = await this.take();

        // Restore every file from the target snapshot.
        for (const [path, content] of Object.entries(target.contents || {})) {
          await ws.writeFile(path, content);
        }
        // Delete files that exist now but did not exist then.
        const removed = [];
        for (const path of Object.keys(current.files)) {
          if (!(path in (target.files || {}))) {
            removed.push(path);
            try {
              await this.deleteFile(path);
            } catch (_) {
              /* best effort */
            }
          }
        }

        // Update the baseline to the restored state, but do NOT push history
        // again (the restore is reversible by picking another entry).
        await idbSet(STORE, ws.getName(), {
          takenAt: Date.now(),
          files: target.files || {},
          contents: target.contents || {},
        });

        return {
          restoredAt: target.takenAt,
          filesRestored: Object.keys(target.files || {}).length,
          filesDeleted: removed.length,
        };
      },

      /** Delete a single file relative to the workspace root. */
      async deleteFile(path) {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) throw new Error("No workspace folder attached.");
        const parts = path.replace(/^\.\//, "").replace(/\\/g, "/").split("/").filter(Boolean);
        if (parts.length === 0) return;
        let dir = ws.handle;
        for (let i = 0; i < parts.length - 1; i++) {
          dir = await dir.getDirectoryHandle(parts[i]);
        }
        await dir.removeEntry(parts[parts.length - 1], { recursive: false });
      },

      async diffAgainstLast() {
        const current = await this.take();
        const baseline = await this.loadBaseline();

        const added = [];
        const modified = [];
        const deleted = [];
        const unchanged = [];

        const baseFiles = baseline ? baseline.files : {};
        const baseContents = baseline ? baseline.contents : {};

        for (const path of Object.keys(current.files)) {
          const cur = current.files[path];
          if (!baseFiles[path]) added.push(path);
          else if (baseFiles[path].hash !== cur.hash) modified.push(path);
          else unchanged.push(path);
        }
        for (const path of Object.keys(baseFiles)) {
          if (!current.files[path]) deleted.push(path);
        }

        const chunks = [];

        for (const path of added) {
          const text = current.contents[path] || "";
          chunks.push(
            `diff --ds a/${path} b/${path}\n` +
              `new file\n` +
              `--- /dev/null\n` +
              `+++ b/${path}\n` +
              text.split("\n").map((l) => "+" + l).join("\n") +
              "\n"
          );
        }

        for (const path of modified) {
          const oldText = baseContents[path] || "";
          const newText = current.contents[path] || "";
          const p = makeFilePatch(path, oldText, newText);
          if (p) chunks.push(p);
        }

        for (const path of deleted) {
          const text = baseContents[path] || "";
          chunks.push(
            `diff --ds a/${path} b/${path}\n` +
              `deleted file\n` +
              `--- a/${path}\n` +
              `+++ /dev/null\n` +
              text.split("\n").map((l) => "-" + l).join("\n") +
              "\n"
          );
        }

        return {
          patch: chunks.join("\n"),
          added,
          modified,
          deleted,
          unchanged,
          files: current.files,
          contents: current.contents,
          baselineTakenAt: baseline ? baseline.takenAt : null,
        };
      },
    };

    DS.WorkspaceSnapshot = Snapshot;
  }

  if (window.DS) init(window.DS);
  else window.addEventListener("ds:core-ready", () => init(window.DS), { once: true });
})();