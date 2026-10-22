/**
 * Git-style diff for the attached workspace.
 *
 * Walks the workspace with .gitignore filtering, compares against a
 * baseline kept in a dedicated IndexedDB database, and emits a unified
 * diff (diff --git / --- / +++ / @@ hunks). Used by the /commit command.
 *
 * Limitations vs. real git: no nested .gitignore files, no .git/info/exclude
 * or global excludes, no rename detection, no binary diffs. The default
 * context is 3 lines, matching `git diff -U3`.
 */
(function () {
  "use strict";

  function init(DS) {
    const DB_NAME = "ds_git_diff";
    const DB_VERSION = 1;
    const STORE = "baselines";
    const MAX_FILE_BYTES = 2 * 1024 * 1024;

    // Directories git itself never tracks.
    const ALWAYS_IGNORE_DIRS = new Set([".git", ".hg", ".svn"]);

    // Fallback ignores used only when no .gitignore is present, so a
    // fresh project does not walk node_modules or build output.
    const FALLBACK_IGNORE_DIRS = new Set([
      "node_modules", ".venv", "venv", "__pycache__", ".cache",
      "dist", "build", "target", "out", ".next", ".nuxt",
    ]);

    const TEXT_EXT = new Set([
      "js","mjs","cjs","ts","tsx","jsx","py","rb","go","rs","java","kt","kts",
      "c","h","cc","cpp","hpp","cs","php","swift","scala","sh","bash","zsh",
      "md","markdown","json","jsonc","yml","yaml","toml","ini","cfg","conf",
      "html","htm","css","scss","sass","less","vue","svelte","astro",
      "xml","svg","sql","txt","env","editorconfig","gitignore","gitattributes",
      "dockerfile","makefile","mk","gradle","properties","lock",
    ]);

    // ---------------------------------------------------------------- IDB
    function openDB() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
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

    // ------------------------------------------------------------- Utils
    function isTextFile(name) {
      const dot = name.lastIndexOf(".");
      if (dot < 0) {
        return /^(Dockerfile|Makefile|README|LICENSE|CHANGELOG|AUTHORS)$/i.test(name);
      }
      return TEXT_EXT.has(name.slice(dot + 1).toLowerCase());
    }

    function fnv1a(str) {
      let h = 0x811c9dc5;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = (h * 0x01000193) >>> 0;
      }
      return h.toString(16);
    }

    // -------------------------------------------------------- .gitignore
    // Convert a gitignore glob body to a regex source string. Supports
    // *, **, ?, and [...] character classes. Escapes everything else.
    function globToRegexBody(pattern) {
      let body = "";
      let i = 0;
      while (i < pattern.length) {
        const c = pattern[i];
        if (c === "*") {
          if (pattern[i + 1] === "*") {
            body += ".*";
            i += 2;
            if (pattern[i] === "/") i++;
            continue;
          }
          body += "[^/]*";
        } else if (c === "?") {
          body += "[^/]";
        } else if (c === "[") {
          let cls = "[";
          i++;
          if (pattern[i] === "!" || pattern[i] === "^") { cls += "^"; i++; }
          while (i < pattern.length && pattern[i] !== "]") {
            const cc = pattern[i++];
            if (cc === "\\" || cc === "^" || cc === "]") cls += "\\" + cc;
            else cls += cc;
          }
          cls += "]";
          body += cls;
        } else if (".+^$|(){}\\".includes(c)) {
          body += "\\" + c;
        } else {
          body += c;
        }
        i++;
      }
      return body;
    }

    // Parse a .gitignore into a matcher function `matches(path, isDir)`.
    // Rules are applied in order; the last matching rule wins, which is
    // how git resolves negation (!pattern).
    function parseGitignore(text) {
      const rules = [];
      for (let line of text.split("\n")) {
        line = line.replace(/\r$/, "");
        if (!line || line.startsWith("#")) continue;
        let negated = false;
        if (line.startsWith("!")) { negated = true; line = line.slice(1); }
        let dirOnly = false;
        if (line.endsWith("/")) { dirOnly = true; line = line.slice(0, -1); }
        if (!line) continue;
        // Anchored if it starts with "/" or contains "/" anywhere else:
        // git treats slashed patterns as relative to the .gitignore root.
        let anchored = false;
        if (line.startsWith("/")) {
          anchored = true;
          line = line.slice(1);
        } else if (line.includes("/")) {
          anchored = true;
        }
        const body = globToRegexBody(line);
        const prefix = anchored ? "^" : "(^|/)";
        const suffix = "(/|$)";
        rules.push({ re: new RegExp(prefix + body + suffix), negated, dirOnly });
      }
      return function matches(path, isDir) {
        let result = false;
        for (const r of rules) {
          if (r.dirOnly && !isDir) continue;
          if (r.re.test(path)) result = !r.negated;
        }
        return result;
      };
    }

    // ------------------------------------------------------------- Walk
    async function walkDir(dirHandle, prefix, out, matcher) {
      for await (const [name, handle] of dirHandle.entries()) {
        const path = prefix ? prefix + "/" + name : name;
        if (handle.kind === "directory") {
          if (ALWAYS_IGNORE_DIRS.has(name)) continue;
          if (matcher) {
            if (matcher(path, true)) continue;
          } else if (FALLBACK_IGNORE_DIRS.has(name)) {
            continue;
          }
          await walkDir(handle, path, out, matcher);
        } else {
          if (matcher && matcher(path, false)) continue;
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

    // ------------------------------------------------------------- Diff
    function splitLines(s) {
      return s.split("\n");
    }

    // Myers-style LCS with per-line numbering. Returns op objects so the
    // hunk builder can emit correct @@ headers.
    function lineDiffOps(a, b) {
      const A = splitLines(a);
      const B = splitLines(b);
      const n = A.length, m = B.length;
      const CAP = 2000;
      if (n > CAP || m > CAP) {
        const ops = [];
        let oldNo = 1, newNo = 1;
        for (const l of A) ops.push({ op: "-", line: l, oldNo: oldNo++, newNo: 0 });
        for (const l of B) ops.push({ op: "+", line: l, oldNo: 0, newNo: newNo++ });
        return ops;
      }
      const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i][j] = A[i] === B[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const ops = [];
      let i = 0, j = 0, oldNo = 1, newNo = 1;
      while (i < n && j < m) {
        if (A[i] === B[j]) {
          ops.push({ op: " ", line: A[i], oldNo: oldNo++, newNo: newNo++ });
          i++; j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          ops.push({ op: "-", line: A[i], oldNo: oldNo++, newNo: 0 });
          i++;
        } else {
          ops.push({ op: "+", line: B[j], oldNo: 0, newNo: newNo++ });
          j++;
        }
      }
      while (i < n) ops.push({ op: "-", line: A[i++], oldNo: oldNo++, newNo: 0 });
      while (j < m) ops.push({ op: "+", line: B[j++], oldNo: 0, newNo: newNo++ });
      return ops;
    }

    // Collapse ops into unified hunks with `context` lines around each
    // change, merging hunks closer than 2*context.
    function buildHunks(ops, context) {
      const N = ops.length;
      const changed = new Array(N);
      let anyChange = false;
      for (let i = 0; i < N; i++) {
        changed[i] = ops[i].op !== " ";
        if (changed[i]) anyChange = true;
      }
      if (!anyChange) return [];
      const ranges = [];
      let start = -1;
      for (let i = 0; i < N; i++) {
        if (!changed[i]) continue;
        if (start === -1) start = i;
        else if (i - start > context * 2 + 1) {
          ranges.push([start, i - 1]);
          start = i;
        }
      }
      if (start !== -1) ranges.push([start, N - 1]);
      const hunks = [];
      for (const [s, e] of ranges) {
        const hStart = Math.max(0, s - context);
        const hEnd = Math.min(N - 1, e + context);
        let oldStart = 0, newStart = 0, oldCount = 0, newCount = 0;
        const lines = [];
        for (let k = hStart; k <= hEnd; k++) {
          const o = ops[k];
          if (o.op === " ") {
            if (!oldStart) oldStart = o.oldNo;
            if (!newStart) newStart = o.newNo;
            oldCount++; newCount++;
          } else if (o.op === "-") {
            if (!oldStart) oldStart = o.oldNo;
            oldCount++;
          } else if (o.op === "+") {
            if (!newStart) newStart = o.newNo;
            newCount++;
          }
          lines.push(o.op + o.line);
        }
        if (oldStart === 0) oldStart = 1;
        if (newStart === 0) newStart = 1;
        hunks.push(
          `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n` +
            lines.join("\n")
        );
      }
      return hunks;
    }

    const DEFAULT_CONTEXT = 3;

    function makeModifiedPatch(path, oldText, newText) {
      const ops = lineDiffOps(oldText, newText);
      const hunks = buildHunks(ops, DEFAULT_CONTEXT);
      if (hunks.length === 0) return null;
      return (
        `diff --git a/${path} b/${path}\n` +
        `--- a/${path}\n` +
        `+++ b/${path}\n` +
        hunks.join("\n") + "\n"
      );
    }

    function makeNewFilePatch(path, text) {
      const lines = text.split("\n");
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      const count = lines.length;
      const body = lines.map((l) => "+" + l).join("\n");
      return (
        `diff --git a/${path} b/${path}\n` +
        `new file mode 100644\n` +
        `--- /dev/null\n` +
        `+++ b/${path}\n` +
        `@@ -0,0 +1,${count} @@\n` +
        body + "\n"
      );
    }

    function makeDeletedFilePatch(path, text) {
      const lines = text.split("\n");
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      const count = lines.length;
      const body = lines.map((l) => "-" + l).join("\n");
      return (
        `diff --git a/${path} b/${path}\n` +
        `deleted file mode 100644\n` +
        `--- a/${path}\n` +
        `+++ /dev/null\n` +
        `@@ -1,${count} +0,0 @@\n` +
        body + "\n"
      );
    }

    // ------------------------------------------------------------- API
    async function snapshotWorkspace(matcher) {
      const ws = window.DSWorkspace;
      const out = { files: {}, contents: {} };
      await walkDir(ws.handle, "", out, matcher);
      return out;
    }

    async function readGitignoreMatcher() {
      const ws = window.DSWorkspace;
      try {
        const text = await ws.readFile(".gitignore");
        if (text) return parseGitignore(text);
      } catch (_) { /* no .gitignore or unreadable */ }
      return null;
    }

    // Baselines are keyed by a stable workspace id so that two workspaces
    // with the same folder name do not overwrite each other. Falls back to
    // the folder name when the registry has not assigned an id yet.
    function baselineKey(ws) {
      const id = typeof ws.getId === "function" ? ws.getId() : null;
      if (id) return "workspace:" + id;
      return ws.getName();
    }

    // Copy a legacy name-keyed baseline to the id-keyed slot the first time
    // the workspace is used after the registry migration. Idempotent.
    async function migrateLegacyBaseline(ws) {
      const id = typeof ws.getId === "function" ? ws.getId() : null;
      if (!id) return;
      const name = ws.getName();
      if (!name) return;
      const oldKey = name;
      const newKey = "workspace:" + id;
      try {
        const existing = await idbGet(newKey);
        if (existing) return;
        const legacy = await idbGet(oldKey);
        if (!legacy) return;
        await idbSet(newKey, legacy);
      } catch (_) {}
    }

    const GitDiff = {
      async generate() {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) {
          throw new Error("No workspace folder attached.");
        }
        const ok = await ws.ensurePermission();
        if (!ok) throw new Error("Workspace permission denied.");

        const matcher = await readGitignoreMatcher();
        const current = await snapshotWorkspace(matcher);
        const baseline = await idbGet(ws.getName());

        // No baseline yet: diff against the empty tree so the first
        // /commit still produces a real patch (every tracked file shows
        // up as an addition) instead of refusing to run.
        const baseFiles = baseline ? (baseline.files || {}) : {};
        const baseContents = baseline ? (baseline.contents || {}) : {};
        const added = [], modified = [], deleted = [];

        for (const path of Object.keys(current.files)) {
          const cur = current.files[path];
          if (!baseFiles[path]) added.push(path);
          else if (baseFiles[path].hash !== cur.hash) modified.push(path);
        }
        for (const path of Object.keys(baseFiles)) {
          if (!current.files[path]) deleted.push(path);
        }

        const chunks = [];
        for (const path of added) {
          chunks.push(makeNewFilePatch(path, current.contents[path] || ""));
        }
        for (const path of modified) {
          const p = makeModifiedPatch(
            path,
            baseContents[path] || "",
            current.contents[path] || ""
          );
          if (p) chunks.push(p);
        }
        for (const path of deleted) {
          chunks.push(makeDeletedFilePatch(path, baseContents[path] || ""));
        }

        const patch = chunks.join("\n");
        const base = baseline || null;
        return {
          initialized: !!base,
          patch,
          added, modified, deleted,
          fileCount: added.length + modified.length + deleted.length,
          lineCount: patch ? patch.split("\n").length : 0,
          takenAt: base && base.takenAt ? base.takenAt : null,
        };
      },

      async resetBaseline() {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) {
          throw new Error("No workspace folder attached.");
        }
        const matcher = await readGitignoreMatcher();
        const current = await snapshotWorkspace(matcher);
        await idbSet(ws.getName(), {
          takenAt: Date.now(),
          files: current.files,
          contents: current.contents,
        });
        return {
          fileCount: Object.keys(current.files).length,
          takenAt: Date.now(),
        };
      },

      async baselineInfo() {
        const ws = window.DSWorkspace;
        if (!ws || !ws.isAttached()) return null;
        const b = await idbGet(ws.getName());
        if (!b) return null;
        return {
          takenAt: b.takenAt,
          fileCount: Object.keys(b.files || {}).length,
        };
      },
    };

    DS.GitDiff = GitDiff;
  }

  if (window.DS) init(window.DS);
  else window.addEventListener("ds:core-ready", () => init(window.DS), { once: true });
})();