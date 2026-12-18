/**
 * Floating "Diffs" panel: groups find/replace diffs by (turn, path), applies
 * them via patch-engine, and writes the result to the attached workspace
 * folder (or downloads as fallback).
 */
(function () {
  "use strict";
  const DS = window.DS;
  const { DiffRenderer, FileInterceptor } = DS;

  function getTurnContainer(el) {
    const byTestId = el.closest(
      '[data-testid*="message"], [data-testid*="response"]'
    );
    if (byTestId) return byTestId;
    const byDataId = el.closest("[data-message-id]");
    if (byDataId) return byDataId;
    let cur = el;
    while (cur && cur !== document.body) {
      for (const attr of cur.attributes || []) {
        if (/^data-/.test(attr.name) && /message|assistant|response/i.test(attr.name)) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    const main = document.querySelector("main") || document.body;
    cur = el;
    while (cur && cur.parentElement && cur.parentElement !== main) cur = cur.parentElement;
    return cur || el;
  }

  function countLines(s) {
    if (!s) return 0;
    let n = 0;
    for (const l of s.split("\n")) if (l.length > 0) n++;
    return n;
  }

  function diffStats(diffs) {
    let added = 0, removed = 0;
    for (const d of diffs) {
      added += countLines(d.replace);
      removed += countLines(d.find);
    }
    return { added, removed };
  }

  // Stable 32-bit FNV-1a hash, used to fingerprint diff bodies so a
  // previously-applied diff can be recognized across page reloads even
  // when DeepSeek's SPA has re-rendered the message DOM.
  function fnv1a(str) {
    let h = 0x811c9dc5;
    const s = String(str == null ? "" : str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return h.toString(16);
  }

  // Maximum number of applied-diff signatures retained per chat. Keeps
  // chrome.storage.local bounded without needing a background reaper.
  const LEDGER_LIMIT = 500;

  const ApplyPanel = {
    el: null,
    listEl: null,
    filtersEl: null,
    countEl: null,
    headerLabelEl: null,
    toastEl: null,
    applyAllBtn: null,
    rawDiffs: [],
    turns: [],
    groups: [],
    filterTurn: null,
    collapsed: false,
    ignoredKeys: new Set(),
    errors: [],
    errorBarEl: null,
    validationEl: null,
    _validationSig: "",
    autoSendErrors: true,
    _autoSendTimer: null,
    _sig: "",
    _ledgerChatId: null,
    _ledgerPromise: null,
    _ledgerPendingChat: null,
    _appliedSignatures: new Set(),
    // Cross-tab state
    _tabId: null,
    _bc: null,
    _remote: new Map(),       // tabId -> { label, groups, ts }
    remoteIgnored: new Set(), // "tabId|turn|path"

    _ledgerStorageKey(chatId) {
      return "ds_applied_diff_ledger:" + String(chatId || "default");
    },

    async _ensureAppliedLedger() {
      const chatId = window.DS && DS.utils ? DS.utils.getChatId() : "default";
      if (this._ledgerChatId === chatId && this._ledgerPromise) return this._ledgerPromise;
      this._ledgerChatId = chatId;
      this._ledgerPendingChat = chatId;
      this._appliedSignatures = new Set();
      const key = this._ledgerStorageKey(chatId);
      this._ledgerPromise = new Promise((resolve) => {
        let settled = false;
        const done = (items) => {
          if (settled) return;
          settled = true;
          if (this._ledgerPendingChat === chatId) {
            this._appliedSignatures = new Set(Array.isArray(items) ? items : []);
          }
          resolve();
        };
        try {
          if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
            chrome.storage.local.get(key, (result) => {
              done(result && result[key]);
            });
          } else {
            let items = [];
            try { items = JSON.parse(localStorage.getItem(key) || "[]"); } catch (_) {}
            done(items);
          }
        } catch (_) {
          done([]);
        }
      });
      return this._ledgerPromise;
    },

    _signatureFor(chatId, turn, path, kind, patchIndex, find, replace) {
      return fnv1a([
        String(chatId || "default"), String(turn), String(path), String(kind),
        String(patchIndex), String(find == null ? "" : find), String(replace == null ? "" : replace),
      ].join("\u0000"));
    },

    _markBlockPatchApplied(diff) {
      const block = diff && diff.blockEl;
      if (!block) return;
      if (diff.kind !== "patch") {
        block.dataset.dsAppliedSignature = String(diff.signature || "");
        return;
      }
      const entries = new Set((block.dataset.dsAppliedPatches || "").split(",").filter(Boolean));
      entries.add(String(diff.patchIndex) + ":" + String(diff.signature || ""));
      block.dataset.dsAppliedPatches = Array.from(entries).join(",");
    },

    async _persistAppliedSignatures(signatures) {
      const values = (signatures || []).filter(Boolean);
      if (values.length === 0) return;
      for (const value of values) this._appliedSignatures.add(value);
      while (this._appliedSignatures.size > LEDGER_LIMIT) {
        const first = this._appliedSignatures.values().next().value;
        this._appliedSignatures.delete(first);
      }
      const chatId = this._ledgerChatId || (DS.utils ? DS.utils.getChatId() : "default");
      const key = this._ledgerStorageKey(chatId);
      const payload = Array.from(this._appliedSignatures);
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          await chrome.storage.local.set({ [key]: payload });
        } else {
          localStorage.setItem(key, JSON.stringify(payload));
        }
      } catch (err) {
        console.warn("[DS-Mode] Could not persist applied diff ledger:", err);
      }
    },

    _tabLabel() {
      const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
      if (m) return m[1].slice(0, 8);
      return "tab " + (this._tabId || "").slice(0, 4);
    },

    _initCrossTab() {
      if (this._bc || !("BroadcastChannel" in window)) return;
      try {
        this._tabId =
          window.crypto && window.crypto.randomUUID
            ? window.crypto.randomUUID()
            : "t" + Math.random().toString(36).slice(2, 10);
        this._bc = new BroadcastChannel("ds-diffs");
        this._bc.onmessage = (e) => this._onCrossTabMessage(e.data);
        this._bc.postMessage({
          type: "hello",
          tabId: this._tabId,
          label: this._tabLabel(),
        });
        window.addEventListener("beforeunload", () => {
          try {
            this._bc.postMessage({ type: "bye", tabId: this._tabId });
          } catch (_) {
            /* ignore */
          }
        });
      } catch (_) {
        this._bc = null;
      }
    },

    _broadcast() {
      if (!this._bc) return;
      try {
        this._bc.postMessage({
          type: "diffs",
          tabId: this._tabId,
          label: this._tabLabel(),
          // `this.groups` already excludes applied diffs, so remote tabs
          // see only what is still pending.
          groups: this.groups.map((g) => ({
            turn: g.turn,
            path: g.path,
            applied: false,
            stats: g.stats,
            ignored: this.ignoredKeys.has(g.turn + "|" + g.path),
            diffs: g.diffs.map((d) => ({
              find: d.find,
              replace: d.replace,
              applied: false,
            })),
          })),
        });
      } catch (_) {
        /* channel closed */
      }
    },

    _onCrossTabMessage(msg) {
      if (!msg || !msg.tabId || msg.tabId === this._tabId) return;

      if (msg.type === "hello") {
        if (!this._remote.has(msg.tabId)) {
          this._remote.set(msg.tabId, { label: msg.label, groups: [], ts: Date.now() });
        }
        this._broadcast();
        return;
      }

      if (msg.type === "bye") {
        this._remote.delete(msg.tabId);
        this.refresh(true);
        return;
      }

      if (msg.type === "diffs") {
        this._remote.set(msg.tabId, {
          label: msg.label,
          groups: Array.isArray(msg.groups) ? msg.groups : [],
          ts: Date.now(),
        });
        this.refresh(true);
        return;
      }

      if (msg.type === "apply-request") {
        if (msg.targetTabId !== this._tabId) return;
        this._handleRemoteApplyRequest(msg);
        return;
      }

      if (msg.type === "apply-result") {
        if (msg.requestedBy !== this._tabId) return;
        if (msg.ok) this.toast("Remote apply succeeded.", false);
        else this.toast("Remote apply failed: " + (msg.error || "unknown"), true);
        return;
      }
    },

    async _handleRemoteApplyRequest(msg) {
      const key = msg.turn + "|" + msg.path;
      const group = this.groups.find(
        (g) => g.turn + "|" + g.path === key && !g.applied
      );
      if (!group) {
        try {
          this._bc.postMessage({
            type: "apply-result",
            tabId: this._tabId,
            requestedBy: msg.requestedBy,
            key,
            ok: false,
            error: "Group not found or already applied.",
          });
        } catch (_) { /* ignore */ }
        return;
      }
      const ok = await this.applyGroup(group, null, true);
      this.refresh(true);
      try {
        this._bc.postMessage({
          type: "apply-result",
          tabId: this._tabId,
          requestedBy: msg.requestedBy,
          key,
          ok: !!ok,
        });
      } catch (_) { /* ignore */ }
    },

    requestRemoteApply(targetTabId, turn, path) {
      if (!this._bc) return;
      try {
        this._bc.postMessage({
          type: "apply-request",
          tabId: this._tabId,
          requestedBy: this._tabId,
          targetTabId,
          turn,
          path,
        });
      } catch (_) { /* ignore */ }
    },

    remoteApplicableCount() {
      let n = 0;
      for (const [tabId, entry] of this._remote) {
        for (const g of entry.groups) {
          // `entry.groups` comes from a live broadcast and never contains
          // applied diffs, so no `g.applied` check is needed.
          const key = tabId + "|" + g.turn + "|" + g.path;
          if (!this.remoteIgnored.has(key)) n++;
        }
      }
      return n;
    },

    // Paths the panel never tracks. Markdown is excluded on purpose:
    // DeepSeek's chat renderer mangles markdown formatting (indentation,
    // list continuations, table pipes), so `.md` edits are applied by
    // hand instead of through the patch engine.
    _isIgnoredPath(path) {
      const p = String(path || "").toLowerCase();
      return p.endsWith(".md") || p.endsWith(".markdown");
    },

    async _readValidationSource(path) {
      if (window.DSWorkspace && window.DSWorkspace.isAttached() &&
          typeof window.DSWorkspace.readFile === "function") {
        try {
          const content = await window.DSWorkspace.readFile(path);
          if (typeof content === "string") return content;
        } catch (_) {
          // Permission may have lapsed; try the exact source uploaded to chat.
        }
      }
      if (FileInterceptor) {
        try {
          const entry = FileInterceptor.matchByPath(path);
          if (entry) {
            const stored = await FileInterceptor.getContent(entry.hash);
            if (stored && typeof stored.content === "string") return stored.content;
          }
        } catch (_) {}
      }
      return null;
    },

    async _offerPathRecovery(group, btn, silent) {
      if (!group || group._pathRecoveryTried || !window.DSWorkspace ||
          !window.DSWorkspace.isAttached() ||
          typeof window.DSWorkspace.findFilesContaining !== "function") return false;

      const candidates = (group.diffs || [])
        .filter((diff) => !diff.applied && typeof diff.find === "string" && diff.find.trim().length >= 8)
        .sort((a, b) => b.find.length - a.find.length);
      if (!candidates.length) return false;

      const originalPath = String(group.path || "")
        .replace(/\\/g, "/")
        .replace(/^\.\//, "")
        .toLowerCase();
      let matches = [];
      try {
        if (btn) btn.textContent = "Searching project…";
        // Scan the project once for several FIND blocks, rather than making
        // repeated recursive passes when the first block contains formatting
        // drift. Dependencies, generated output, and oversized files are skipped.
        matches = await window.DSWorkspace.findFilesContaining(
          candidates.slice(0, 8).map((diff) => diff.find),
          {
            maxResults: 10,
            maxFiles: 5000,
            maxDepth: 14,
            maxFileBytes: 2 * 1024 * 1024,
            maxTotalBytes: 512 * 1024 * 1024,
          }
        );
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        if (!silent) this.toast("Project search could not run: " + message, true);
        return false;
      }
      matches = matches.filter((item) => {
        const normalizedPath = String(item.path || "")
          .replace(/\\/g, "/")
          .replace(/^\.\//, "")
          .toLowerCase();
        return !originalPath || normalizedPath !== originalPath;
      });
      if (!matches.length) return false;

      const overlay = document.createElement("div");
      overlay.className = "ds-path-recovery-overlay ds-extension-ui";
      const dialog = document.createElement("section");
      dialog.className = "ds-path-recovery-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-label", "Choose a file for this diff");

      const header = document.createElement("header");
      header.className = "ds-path-recovery__header";
      const titleWrap = document.createElement("div");
      const title = document.createElement("h2");
      title.textContent = "File path could not be resolved";
      const subtitle = document.createElement("p");
      subtitle.textContent = "The FIND content was found in the project. Choose the file that should receive this change.";
      titleWrap.append(title, subtitle);
      const close = document.createElement("button");
      close.type = "button";
      close.className = "ds-path-recovery__close";
      close.textContent = "×";
      close.setAttribute("aria-label", "Close file selection");
      header.append(titleWrap, close);

      const list = document.createElement("div");
      list.className = "ds-path-recovery__list";
      const finish = () => {
        window.removeEventListener("keydown", onKeydown, true);
        overlay.remove();
        if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = "Apply"; }
      };
      const onKeydown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          finish();
        }
      };
      close.addEventListener("click", finish);
      overlay.addEventListener("pointerdown", (event) => { if (event.target === overlay) finish(); });
      window.addEventListener("keydown", onKeydown, true);

      matches.forEach((candidate) => {
        const item = document.createElement("article");
        item.className = "ds-path-recovery__candidate";
        const top = document.createElement("div");
        top.className = "ds-path-recovery__candidate-top";
        const path = document.createElement("strong");
        path.textContent = candidate.path;
        const meta = document.createElement("span");
        const matchedCount = Array.isArray(candidate.matchedNeedleIndices) ? candidate.matchedNeedleIndices.length : 1;
        meta.textContent = (candidate.matchType === "exact" ? "Exact match" : "Whitespace match") +
          " · " + matchedCount + (matchedCount === 1 ? " patch match" : " patch matches") +
          " · " + (candidate.size < 1024 * 1024 ? (candidate.size / 1024).toFixed(1) + " KB" : (candidate.size / (1024 * 1024)).toFixed(1) + " MB");
        top.append(path, meta);
        const snippet = document.createElement("pre");
        snippet.textContent = candidate.snippet || "Matching source content";
        const actions = document.createElement("div");
        actions.className = "ds-path-recovery__candidate-actions";
        const accept = document.createElement("button");
        accept.type = "button";
        accept.className = "ds-path-recovery__accept";
        accept.textContent = "Apply changes to this file";
        accept.addEventListener("click", () => {
          finish();
          const recoveredGroup = { ...group, path: candidate.path, _pathRecoveryTried: true };
          this.applyGroup(recoveredGroup, btn, silent);
        });
        actions.appendChild(accept);
        item.append(top, snippet, actions);
        list.appendChild(item);
      });

      const footer = document.createElement("div");
      footer.className = "ds-path-recovery__footer";
      footer.textContent = "No file is modified until you choose a candidate. The original generated path was: " + String(group.path || "(missing)");
      dialog.append(header, list, footer);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);
      requestAnimationFrame(() => { overlay.classList.add("is-visible"); close.focus(); });
      return true;
    },

    async _validateGroups() {
      if (!window.DSPatchEngine || typeof window.DSPatchEngine.applyPatch !== "function") return;
      for (const group of this.groups) {
        const allNew = group.diffs.length > 0 && group.diffs.every((d) => d.kind === "new-file");
        if (allNew) {
          for (const d of group.diffs) {
            d.validation = "valid";
            d.validationReason = "New file content can be written directly.";
          }
          continue;
        }

        const original = await this._readValidationSource(group.path);
        if (original == null) {
          for (const d of group.diffs) {
            d.validation = "unknown";
            d.validationReason = "Current file content is unavailable, so applicability could not be checked.";
          }
          continue;
        }

        let current = original;
        for (const d of group.diffs) {
          if (d.kind === "delete-file") {
            d.validation = "invalid";
            d.validationReason = "Delete-file changes are not supported by the current file writer.";
            continue;
          }
          if (d.kind === "new-file") {
            d.validation = "invalid";
            d.validationReason = "A new-file block cannot be combined with find/replace patches for an existing file.";
            continue;
          }
          const result = window.DSPatchEngine.applyPatch(current, d.find, d.replace);
          if (!result) {
            d.validation = "invalid";
            d.validationReason = "FIND block does not match the current file after earlier applicable patches.";
            // Keep later patches independent: a failed change must not poison
            // the current candidate content or automatically fail its siblings.
            continue;
          }
          d.validation = "valid";
          d.validationReason = "FIND block matches the current file.";
          current = result.result;
        }
      }
    },

    renderValidationNotice() {
      if (!this.validationEl) return;
      const invalid = this.groups.flatMap((g) => g.diffs
        .filter((d) => d.validation === "invalid")
        .map((d) => ({ path: g.path, patchIndex: d.patchIndex, reason: d.validationReason })));
      if (invalid.length === 0) {
        this.validationEl.hidden = true;
        this.validationEl.textContent = "";
        this.validationEl.removeAttribute("title");
        return;
      }
      this.validationEl.hidden = false;
      this.validationEl.textContent = "⚠ " + invalid.length +
        " change" + (invalid.length === 1 ? " cannot" : "s cannot") + " be applied";
      this.validationEl.title = invalid.map((item) =>
        item.path + " — patch " + (Number.isInteger(item.patchIndex) ? item.patchIndex + 1 : "?") + ": " + item.reason
      ).join("\n");
    },

    collect() {
      const blocks = document.querySelectorAll("div.md-code-block[data-ds-file-path]");
      const all = [];
      const turnKeys = new Map();
      let turnCounter = 0;
      const chatId = window.DS && DS.utils ? DS.utils.getChatId() : "default";
      for (const block of blocks) {
        if (block.dataset.dsIgnored === "1") continue;
        const path = block.dataset.dsFilePath;
        if (!path || this._isIgnoredPath(path)) continue;

        const pre = block.querySelector("pre");
        if (!pre) continue;
        const text = pre.textContent || "";
        const turnEl = getTurnContainer(block);
        let turn = turnKeys.get(turnEl);
        if (turn == null) {
          turn = ++turnCounter;
          turnKeys.set(turnEl, turn);
        }

        if (block.dataset.dsDelete === "1") {
          const signature = this._signatureFor(chatId, turn, path, "delete-file", 0, "", "");
          all.push({
            path, turn, kind: "delete-file", find: null, replace: null,
            blockEl: block, patchIndex: 0, signature,
            applied: this._appliedSignatures.has(signature) || block.dataset.dsAppliedSignature === signature || block.dataset.dsApplied === "1",
          });
          continue;
        }

        const patches = DiffRenderer.parseAll(text);
        if (patches.length > 0) {
          const appliedEntries = new Set((block.dataset.dsAppliedPatches || "").split(",").filter(Boolean));
          patches.forEach((patch, patchIndex) => {
            const signature = this._signatureFor(
              chatId, turn, path, "patch", patchIndex, patch.find, patch.replace
            );
            const legacyApplied = patches.length === 1 && block.dataset.dsApplied === "1";
            all.push({
              path, turn, kind: "patch", find: patch.find, replace: patch.replace,
              blockEl: block, patchIndex, signature,
              applied: legacyApplied || appliedEntries.has(String(patchIndex) + ":" + signature) || this._appliedSignatures.has(signature),
            });
          });
          continue;
        }

        // Without FIND/REPLACE delimiters, this block creates or overwrites a file.
        const content = DiffRenderer.normalizeText(text).replace(/\n+$/, "");
        if (!content.trim()) continue;
        const signature = this._signatureFor(chatId, turn, path, "new-file", 0, "", content);
        all.push({
          path, turn, kind: "new-file", find: null, replace: content,
          blockEl: block, patchIndex: 0, signature,
          applied: this._appliedSignatures.has(signature) || block.dataset.dsAppliedSignature === signature,
        });
      }
      this.rawDiffs = all;
      this.turns = Array.from(turnKeys.values());
    },

    buildGroups() {
      const map = new Map();
      for (const d of this.rawDiffs) {
        if (this.filterTurn != null && d.turn !== this.filterTurn) continue;
        // Diffs already written to disk (or dispatched to a remote tab) are
        // consumed, not pending. Drop them so they disappear from the panel
        // and stop counting toward Apply All.
        if (d.applied) continue;
        const key = d.turn + "|" + d.path;
        if (!map.has(key)) map.set(key, { turn: d.turn, path: d.path, diffs: [] });
        map.get(key).diffs.push(d);
      }
      const groups = Array.from(map.values());
      for (const g of groups) {
        g.applied = g.diffs.every((d) => d.applied);
        g.stats = diffStats(g.diffs);
      }
      const order = new Map();
      this.rawDiffs.forEach((d, i) => {
        const k = d.turn + "|" + d.path;
        if (!order.has(k)) order.set(k, i);
      });
      groups.sort(
        (a, b) => order.get(a.turn + "|" + a.path) - order.get(b.turn + "|" + b.path)
      );
      this.groups = groups;
    },

    async refresh(force) {
      this._initCrossTab();
      if (DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled()) {
        if (this.el) this.el.style.display = "none";
        return;
      }
      if (this.el) this.el.style.display = "";
      await this._ensureAppliedLedger();
      this.collect();
      this.buildGroups();

      const validationInputSig = JSON.stringify(this.groups.map((g) => [
        g.turn, g.path, g.diffs.map((d) => d.signature || (d.kind + ":" + String(d.find || "") + ":" + String(d.replace || ""))),
      ])) + "|" + (window.DSWorkspace && window.DSWorkspace.getInfo
        ? JSON.stringify(window.DSWorkspace.getInfo())
        : (window.DSWorkspace ? window.DSWorkspace.getName() : ""));
      if (force || validationInputSig !== this._validationSig) {
        await this._validateGroups();
        this._validationSig = validationInputSig;
      }

      const sig =
        JSON.stringify(
          this.groups.map((g) => [
            g.turn,
            g.path,
            g.diffs.map((d) => [
              d.signature || (fnv1a(String(d.find || "") + "\u0000" + String(d.replace || "")) + ":" + d.kind),
              d.validation || "unknown",
            ]),
          ])
        ) +
        "|" + this.filterTurn + "|" + this.collapsed + "|" +
        Array.from(this.ignoredKeys).sort().join(",") + "|" +
        (window.DSWorkspace ? window.DSWorkspace.getName() : "");

      if (!force && sig === this._sig) return;
      this._sig = sig;
      this.render();
      this._broadcast();
    },

    render() {
      if (!this.el) {
        this.el = this.build();
        document.body.appendChild(this.el);
      }
      const wsAttached = !!(window.DSWorkspace && window.DSWorkspace.isAttached());
      this.el.style.display = "";
      this.el.classList.toggle("ds-apply-panel--collapsed", this.collapsed);

      // Prefer getInfo(): it returns the folder name from the persisted
      // meta record even when the handle's permission has lapsed, so the
      // panel does not lie about which workspace this chat was bound to.
      let wsName = null;
      let wsNeedsPerm = false;
      if (window.DSWorkspace) {
        if (typeof window.DSWorkspace.getInfo === "function") {
          const info = window.DSWorkspace.getInfo();
          wsName = info && info.name ? info.name : null;
        } else {
          wsName = window.DSWorkspace.getName();
        }
        wsNeedsPerm = !!window.DSWorkspace.needsPermission;
      }
      this.headerLabelEl.textContent = wsName
        ? "Workspace: " + wsName + (wsNeedsPerm ? " — click to re-grant" : "")
        : "No workspace folder";

      this.countEl.textContent = this.rawDiffs.length
        ? "(" + this.rawDiffs.length + ")"
        : "";

      this.filtersEl.innerHTML = "";
      this.filtersEl.style.display = this.turns.length > 1 ? "" : "none";
      if (this.turns.length > 1) {
        this.filtersEl.appendChild(this.buildChip("All", null));
        for (const t of this.turns) {
          this.filtersEl.appendChild(this.buildChip("Turn " + t, t));
        }
      }

      this.listEl.innerHTML = "";

      if (!wsAttached && this.rawDiffs.length > 0) {
        const hint = document.createElement("div");
        hint.className = "ds-apply-panel__hint";
        hint.textContent =
          "Attach a project folder to write patched files directly to disk.";
        this.listEl.appendChild(hint);
      }

      if (this.groups.length === 0 && this._remote.size === 0) {
        const empty = document.createElement("div");
        empty.className = "ds-apply-panel__hint";
        empty.textContent =
          this.rawDiffs.length === 0 ? "No diffs yet." : "No diffs in this filter.";
        this.listEl.appendChild(empty);
      } else {
        for (const g of this.groups) this.listEl.appendChild(this.buildRow(g));
      }

      this.renderRemoteSection();
      this.renderValidationNotice();

      const applicableLocal = this.groups.filter(
        (g) => !g.applied && !g.diffs.every((d) => d.validation === "invalid") &&
          !this.ignoredKeys.has(g.turn + "|" + g.path)
      ).length;
      const applicable = applicableLocal + this.remoteApplicableCount();
      this.applyAllBtn.disabled = applicable === 0;
      this.applyAllBtn.textContent =
        applicable > 1 ? "Apply All (" + applicable + ")" : "Apply All";

      this.renderErrorBar();
    },

    renderErrorBar() {
      if (!this.errorBarEl) return;
      if (this.errors.length === 0) {
        this.errorBarEl.hidden = true;
        this.errorBarEl.innerHTML = "";
        return;
      }
      this.errorBarEl.hidden = false;
      this.errorBarEl.innerHTML = "";

      const msg = document.createElement("span");
      msg.className = "ds-apply-panel__errors-msg";
      msg.textContent =
        this.errors.length +
        " patch error" +
        (this.errors.length === 1 ? "" : "s");
      msg.title = this.errors.map((e) => e.path + ": " + e.reason).join("\n");
      this.errorBarEl.appendChild(msg);

      const send = document.createElement("button");
      send.type = "button";
      send.className = "ds-apply-panel__btn ds-apply-panel__btn--primary";
      send.textContent = "Send to chat";
      send.title =
        "Send a report of every failed patch back to the model so it can " +
        "provide corrected blocks.";
      send.addEventListener("click", () => this.sendErrors());
      this.errorBarEl.appendChild(send);

      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "ds-apply-panel__btn";
      clear.textContent = "Clear";
      clear.addEventListener("click", () => {
        this.errors = [];
        clearTimeout(this._autoSendTimer);
        this.refresh(true);
      });
      this.errorBarEl.appendChild(clear);

      // Auto-send runs by default; the checkbox turns it off for cases
      // where you'd rather send manually.
      const autoWrap = document.createElement("label");
      autoWrap.className = "ds-apply-panel__errors-auto";
      autoWrap.title =
        "When on, the panel sends the current file contents to the chat " +
        "as soon as a patch fails.";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!this.autoSendErrors;
      cb.addEventListener("change", () => {
        this.autoSendErrors = cb.checked;
        if (cb.checked && this.errors.length > 0) this._scheduleAutoSendErrors();
        else clearTimeout(this._autoSendTimer);
      });
      autoWrap.appendChild(cb);
      autoWrap.appendChild(document.createTextNode("Auto"));
      this.errorBarEl.appendChild(autoWrap);
    },

    ignoreAll() {
      for (const d of this.rawDiffs) {
        if (d.blockEl) d.blockEl.dataset.dsIgnored = "1";
      }
      this.ignoredKeys.clear();
      this.errors = [];
      this.filterTurn = null;
      this._sig = "";
      this.refresh(true);
      this.toast("Ignored all diffs. Waiting for new ones.", false);
    },

    async _recordError(group, kind, reason, detail, find, replace, patchIndex) {
      // Attach the file's current content so the model can see what it is
      // actually diffing against. Workspace wins; the captured upload is
      // the fallback when no folder is attached.
      let content = null;
      if (window.DSWorkspace && window.DSWorkspace.isAttached()) {
        try {
          content = await window.DSWorkspace.readFile(group.path);
        } catch (_) {
          /* fall through to interceptor */
        }
      }
      if (content == null && FileInterceptor) {
        const entry = FileInterceptor.matchByPath(group.path);
        if (entry) {
          try {
            const stored = await FileInterceptor.getContent(entry.hash);
            if (stored && typeof stored.content === "string") {
              content = stored.content;
            }
          } catch (_) {
            /* ignore */
          }
        }
      }

      this.errors.push({
        path: group.path,
        turn: group.turn,
        kind,
        reason,
        detail: detail || "",
        find: find || "",
        replace: replace || "",
        patchIndex: Number.isInteger(patchIndex) ? patchIndex : null,
        content,
        at: Date.now(),
      });

      this._scheduleAutoSendErrors();
    },

    // Batch consecutive failures into one correction request. A single
    // Apply All can fail on several files back-to-back; the debounce keeps
    // that as one message to the model rather than a stream.
    _scheduleAutoSendErrors() {
      if (!this.autoSendErrors) return;
      clearTimeout(this._autoSendTimer);
      this._autoSendTimer = setTimeout(() => {
        if (this.errors.length === 0) return;
        this.sendErrors();
      }, 1200);
    },

    async sendErrors() {
      if (this.errors.length === 0) return;
      // Only patch applicability failures belong in a correction request.
      // File permission/write errors are operational and must not cause the
      // model to regenerate already-valid changes or receive empty diff blocks.
      const patchErrors = this.errors.filter((error) =>
        error && error.kind === "no-match" &&
        typeof error.find === "string" && error.find.length > 0 &&
        typeof error.replace === "string"
      );
      if (patchErrors.length === 0) {
        this.toast("No failed FIND/REPLACE patches to send. Resolve file access or write errors locally.", true);
        return;
      }
      if (!DS.Composer || typeof DS.Composer.pasteAndSend !== "function") {
        this.toast("Composer helper not available.", true);
        return;
      }

      const byPath = new Map();
      for (const error of patchErrors) {
        const key = String(error.path || "unknown");
        if (!byPath.has(key)) byPath.set(key, []);
        byPath.get(key).push(error);
      }

      const lines = [
        "Some specific patches failed the pre-apply check. Correct ONLY the failed patches listed below; do not resend or rewrite successful changes.",
        "For every file, emit exactly one [FILE: path] marker and one fenced code block containing only the corrected FIND/REPLACE blocks for the failed patches.",
        "Keep unrelated and already-applied changes untouched. FIND must match the current file exactly.",
        "",
      ];

      for (const [path, failures] of byPath) {
        lines.push("[FILE: " + path + "]");
        lines.push("Failed patch count: " + failures.length);
        for (const error of failures) {
          lines.push("Patch " + (Number.isInteger(error.patchIndex) ? error.patchIndex + 1 : "?") + " failed: " + error.reason);
          if (error.detail) lines.push("Detail: " + error.detail);
        }
        const content = failures.map((e) => e.content).find((value) => typeof value === "string");
        if (content != null) {
          lines.push("Current file content (context only; do not rewrite the whole file):");
          lines.push("```text");
          lines.push(content);
          lines.push("```");
        }
        lines.push("Corrected versions of the failed patches only:");
        lines.push("```diff");
        for (const error of failures) {
          if (typeof error.find === "string" && error.find.length) {
            lines.push("<<<<<<< FIND");
            lines.push(error.find);
            lines.push("=======");
            lines.push(error.replace || "");
            lines.push(">>>>>>> REPLACE");
          }
        }
        lines.push("```");
        lines.push("");
      }

      try {
        await DS.Composer.pasteAndSend(lines.join("\n"));
        this.toast(
          "Sent " + patchErrors.length + " failed patch" + (patchErrors.length === 1 ? "" : "es") + " to the chat.",
          false
        );
        const sentErrors = new Set(patchErrors);
        this.errors = this.errors.filter((error) => !sentErrors.has(error));
        this.refresh(true);
      } catch (err) {
        this.toast("Send failed: " + (err && err.message ? err.message : err), true);
      }
    },

    renderRemoteSection() {
      if (this._remote.size === 0) return;
      let any = false;
      for (const entry of this._remote.values()) {
        if (entry.groups.length > 0) { any = true; break; }
      }
      if (!any) return;

      const header = document.createElement("div");
      header.className = "ds-apply-panel__section";
      header.textContent = "Other tabs";
      this.listEl.appendChild(header);

      for (const [tabId, entry] of this._remote) {
        for (const g of entry.groups) {
          this.listEl.appendChild(this.buildRemoteRow(tabId, entry.label, g));
        }
      }
    },

    openPreview(group) {
      if (!group || !group.path || !Array.isArray(group.diffs)) return;
      const existing = document.querySelector(".ds-diff-preview-overlay");
      if (existing) existing.remove();

      const overlay = document.createElement("div");
      overlay.className = "ds-diff-preview-overlay";
      const dialog = document.createElement("section");
      dialog.className = "ds-diff-preview";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-label", "Diff preview for " + group.path);

      const header = document.createElement("header");
      header.className = "ds-diff-preview__header";
      const heading = document.createElement("div");
      heading.className = "ds-diff-preview__heading";
      const file = document.createElement("div");
      file.className = "ds-diff-preview__file";
      file.textContent = group.path;
      const subtitle = document.createElement("div");
      subtitle.className = "ds-diff-preview__subtitle";
      subtitle.textContent = group.diffs.length + (group.diffs.length === 1 ? " change" : " changes") +
        " · all edits for this file are shown together";
      heading.append(file, subtitle);

      const actions = document.createElement("div");
      actions.className = "ds-diff-preview__actions";
      const copyAll = document.createElement("button");
      copyAll.type = "button";
      copyAll.className = "ds-diff-preview__action ds-diff-preview__action--primary";
      copyAll.textContent = "Copy combined diff";
      const combined = "[FILE: " + group.path + "]\n" + group.diffs.map((d, index) => {
        if (d.kind === "new-file" || (d.find == null && d.replace != null)) {
          return "// New file content — change " + (index + 1) + "\n" + String(d.replace || "");
        }
        if (d.kind === "delete-file") return "// Delete file: " + group.path;
        return "<<<<<<< FIND\n" + String(d.find || "") + "\n=======\n" + String(d.replace || "") + "\n>>>>>>> REPLACE";
      }).join("\n\n");
      copyAll.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(combined);
          copyAll.textContent = "Copied";
          setTimeout(() => { if (copyAll.isConnected) copyAll.textContent = "Copy combined diff"; }, 1200);
        } catch (_) {
          const ta = document.createElement("textarea");
          ta.value = combined;
          ta.style.cssText = "position:fixed;left:-9999px;top:0";
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand("copy"); copyAll.textContent = "Copied"; }
          catch (_) { copyAll.textContent = "Copy failed"; }
          ta.remove();
          setTimeout(() => { if (copyAll.isConnected) copyAll.textContent = "Copy combined diff"; }, 1200);
        }
      });
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "ds-diff-preview__close";
      closeBtn.textContent = "×";
      closeBtn.title = "Close diff preview";
      closeBtn.setAttribute("aria-label", "Close diff preview");
      actions.append(copyAll, closeBtn);
      header.append(heading, actions);

      const stats = diffStats(group.diffs);
      const summary = document.createElement("div");
      summary.className = "ds-diff-preview__summary";
      const count = document.createElement("span");
      count.textContent = group.diffs.length + (group.diffs.length === 1 ? " patch" : " patches");
      const added = document.createElement("span");
      added.className = "ds-apply-panel__added";
      added.textContent = "+" + stats.added;
      const removed = document.createElement("span");
      removed.className = "ds-apply-panel__removed";
      removed.textContent = "−" + stats.removed;
      summary.append(count, added, removed);

      const content = document.createElement("div");
      content.className = "ds-diff-preview__content";
      group.diffs.forEach((d, index) => {
        const patch = document.createElement("section");
        patch.className = "ds-diff-preview__patch";
        const patchHeader = document.createElement("div");
        patchHeader.className = "ds-diff-preview__patch-header";
        const patchTitle = document.createElement("span");
        patchTitle.textContent = group.diffs.length > 1 ? "Change " + (index + 1) + " of " + group.diffs.length : "Change preview";
        const patchStats = document.createElement("span");
        patchStats.className = "ds-diff-preview__patch-stats";
        if (d.kind === "new-file" || (d.find == null && d.replace != null)) {
          patchStats.textContent = "New file";
        } else {
          patchStats.textContent = "+" + countLines(d.replace) + "  −" + countLines(d.find);
        }
        patchHeader.append(patchTitle, patchStats);
        patch.appendChild(patchHeader);

        const pair = document.createElement("div");
        pair.className = "ds-diff-preview__pair";
        const makeSide = (kind, label, text) => {
          const side = document.createElement("div");
          side.className = "ds-diff-preview__side ds-diff-preview__side--" + kind;
          const sideHead = document.createElement("div");
          sideHead.className = "ds-diff-preview__side-header";
          const sideLabel = document.createElement("span");
          sideLabel.textContent = label;
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "ds-diff-preview__copy";
          copyBtn.textContent = "Copy";
          copyBtn.addEventListener("click", async () => {
            try {
              await navigator.clipboard.writeText(text);
              copyBtn.textContent = "Copied";
              setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "Copy"; }, 1000);
            } catch (_) {
              const ta = document.createElement("textarea");
              ta.value = text;
              ta.style.cssText = "position:fixed;left:-9999px;top:0";
              document.body.appendChild(ta); ta.select();
              try { document.execCommand("copy"); copyBtn.textContent = "Copied"; }
              catch (_) { copyBtn.textContent = "Copy failed"; }
              ta.remove();
              setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "Copy"; }, 1000);
            }
          });
          sideHead.append(sideLabel, copyBtn);
          const pre = document.createElement("pre");
          pre.className = "ds-diff-preview__code";
          pre.textContent = text;
          side.append(sideHead, pre);
          return side;
        };
        const isNew = d.kind === "new-file" || (d.find == null && d.replace != null);
        const oldText = d.kind === "delete-file" ? String(d.find || "") : isNew ? "(New file — no previous content)" : String(d.find || "");
        const newText = d.kind === "delete-file" ? "(This file is marked for deletion)" : String(d.replace || "");
        pair.append(makeSide("find", isNew ? "FILE STATUS" : "FIND / BEFORE", oldText));
        pair.append(makeSide("replace", isNew ? "NEW FILE CONTENT" : "REPLACE / AFTER", newText));
        patch.appendChild(pair);
        content.appendChild(patch);
      });

      dialog.append(header, summary, content);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add("is-visible"));
      const close = () => {
        overlay.classList.remove("is-visible");
        window.removeEventListener("keydown", onKeyDown, true);
        setTimeout(() => overlay.remove(), 180);
      };
      overlay.__dsClosePreview = close;
      const onKeyDown = (event) => {
        if (event.key === "Escape") { event.preventDefault(); close(); }
      };
      closeBtn.addEventListener("click", close);
      overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(); });
      window.addEventListener("keydown", onKeyDown, true);
      closeBtn.focus();
    },

    buildRemoteRow(tabId, label, g) {
      const key = tabId + "|" + g.turn + "|" + g.path;
      const isIgnored = this.remoteIgnored.has(key);

      const row = document.createElement("div");
      row.className = "ds-apply-panel__row ds-apply-panel__row--remote";
      if (isIgnored) row.classList.add("ds-apply-panel__row--ignored");

      const info = document.createElement("div");
      info.className = "ds-apply-panel__info";

      const pathLine = document.createElement("div");
      pathLine.className = "ds-apply-panel__path-line";

      const tabBadge = document.createElement("span");
      tabBadge.className = "ds-apply-panel__tab";
      tabBadge.textContent = label || "tab";
      tabBadge.title = "Opened in tab " + tabId.slice(0, 8);
      pathLine.appendChild(tabBadge);

      const path = document.createElement("span");
      path.className = "ds-apply-panel__path";
      path.textContent = g.path;
      path.title = g.path;
      pathLine.appendChild(path);

      info.appendChild(pathLine);

      const statsLine = document.createElement("div");
      statsLine.className = "ds-apply-panel__stats";
      if (g.stats && g.stats.added) {
        const a = document.createElement("span");
        a.className = "ds-apply-panel__added";
        a.textContent = "+" + g.stats.added;
        statsLine.appendChild(a);
      }
      if (g.stats && g.stats.removed) {
        const r = document.createElement("span");
        r.className = "ds-apply-panel__removed";
        r.textContent = "\u2212" + g.stats.removed;
        statsLine.appendChild(r);
      }
      info.appendChild(statsLine);

      info.classList.add("ds-apply-panel__info--preview");
      info.setAttribute("role", "button");
      info.setAttribute("tabindex", "0");
      info.title = "Open a full-screen preview of every change for this file";
      info.addEventListener("click", (event) => {
        event.stopPropagation();
        this.openPreview(g);
      });
      info.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          this.openPreview(g);
        }
      });
      row.addEventListener("click", (event) => {
        if (!event.target.closest("button")) this.openPreview(g);
      });
      row.appendChild(info);

      const ignoreBtn = document.createElement("button");
      ignoreBtn.type = "button";
      ignoreBtn.className = "ds-apply-panel__btn ds-apply-panel__btn--ignore";
      ignoreBtn.textContent = isIgnored ? "Unignore" : "Ignore";
      ignoreBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (this.remoteIgnored.has(key)) this.remoteIgnored.delete(key);
        else this.remoteIgnored.add(key);
        this.refresh(true);
      });
      row.appendChild(ignoreBtn);

      // Applied remote groups are filtered out of the broadcast payload in
      // _broadcast(), so this row is always actionable.
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ds-apply-panel__btn ds-apply-panel__btn--row";
      btn.textContent = "Apply";
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        btn.disabled = true;
        btn.textContent = "Sent...";
        this.requestRemoteApply(tabId, g.turn, g.path);
        setTimeout(() => {
          if (btn.isConnected) {
            btn.disabled = false;
            btn.textContent = "Apply";
          }
        }, 3000);
      });
      row.appendChild(btn);
      return row;
    },

    buildChip(label, value) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "ds-apply-panel__chip";
      if (this.filterTurn === value) chip.classList.add("is-active");
      chip.textContent = label;
      chip.addEventListener("click", () => {
        this.filterTurn = value;
        this.refresh(true);
      });
      return chip;
    },

    build() {
      const panel = document.createElement("div");
      panel.className = "ds-apply-panel";
      panel.setAttribute("data-ds-anim", "in");

      const header = document.createElement("div");
      header.className = "ds-apply-panel__header";

      const left = document.createElement("div");
      left.className = "ds-apply-panel__header-left";
      const title = document.createElement("div");
      title.className = "ds-apply-panel__title";
      title.innerHTML = 'Diffs <span class="ds-apply-panel__count"></span>';
      left.appendChild(title);
      const sub = document.createElement("div");
      sub.className = "ds-apply-panel__sub";
      left.appendChild(sub);
      header.appendChild(left);

      const attach = document.createElement("button");
      attach.type = "button";
      attach.className = "ds-apply-panel__btn ds-apply-panel__btn--ghost";
      attach.textContent = "Attach folder";
      attach.title = "Bind a folder to this chat (remembered across reloads)";
      attach.addEventListener("click", async () => {
        try {
          await window.DSWorkspace.attach();
          this.refresh(true);
        } catch (err) {
          if (err && err.name === "AbortError") return;
          this.toast(
            "Could not attach folder: " + (err && err.message ? err.message : err),
            true
          );
        }
      });
      header.appendChild(attach);

      const forget = document.createElement("button");
      forget.type = "button";
      forget.className = "ds-apply-panel__btn ds-apply-panel__btn--ghost";
      forget.textContent = "Forget";
      forget.title = "Unbind the folder from this chat (files are not touched)";
      forget.addEventListener("click", async () => {
        if (!window.DSWorkspace || typeof window.DSWorkspace.forget !== "function") return;
        if (!window.DSWorkspace.isAttached() && !window.DSWorkspace.getInfo()) {
          this.toast("No workspace bound to this chat.", false);
          return;
        }
        await window.DSWorkspace.forget();
        this.refresh(true);
        this.toast("Workspace unbound from this chat.", false);
      });
      header.appendChild(forget);

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "ds-apply-panel__toggle";
      toggle.textContent = "\u2212";
      toggle.title = "Collapse diff panel";
      toggle.setAttribute("aria-label", "Collapse diff panel");
      toggle.setAttribute("aria-expanded", "true");
      toggle.addEventListener("click", () => {
        this.collapsed = !this.collapsed;
        panel.classList.toggle("ds-apply-panel--collapsed", this.collapsed);
        toggle.textContent = this.collapsed ? "+" : "\u2212";
        toggle.title = this.collapsed ? "Expand diff panel" : "Collapse diff panel";
        toggle.setAttribute("aria-label", toggle.title);
        toggle.setAttribute("aria-expanded", String(!this.collapsed));
      });
      header.appendChild(toggle);
      panel.appendChild(header);

      const filters = document.createElement("div");
      filters.className = "ds-apply-panel__filters";
      panel.appendChild(filters);
      this.filtersEl = filters;

      const list = document.createElement("div");
      list.className = "ds-apply-panel__list";
      panel.appendChild(list);
      this.listEl = list;

      const validation = document.createElement("div");
      validation.className = "ds-apply-panel__validation";
      validation.hidden = true;
      validation.setAttribute("role", "status");
      panel.appendChild(validation);
      this.validationEl = validation;

      const errorBar = document.createElement("div");
      errorBar.className = "ds-apply-panel__errors";
      errorBar.hidden = true;
      panel.appendChild(errorBar);
      this.errorBarEl = errorBar;

      const actions = document.createElement("div");
      actions.className = "ds-apply-panel__actions";

      const applyAll = document.createElement("button");
      applyAll.type = "button";
      applyAll.className = "ds-apply-panel__btn ds-apply-panel__btn--primary";
      applyAll.textContent = "Apply All";
      applyAll.addEventListener("click", () => this.applyAll());
      actions.appendChild(applyAll);

      const ignoreAll = document.createElement("button");
      ignoreAll.type = "button";
      ignoreAll.className = "ds-apply-panel__btn";
      ignoreAll.textContent = "Ignore All";
      ignoreAll.title = "Forget every currently collected diff and wait for new ones";
      ignoreAll.addEventListener("click", () => this.ignoreAll());
      actions.appendChild(ignoreAll);

      const hint = document.createElement("span");
      hint.className = "ds-apply-panel__kbd-hint";
      hint.title = "Open the command palette (Ctrl+Shift+K) and run /commit";
      hint.textContent = "/commit";
      actions.appendChild(hint);

      panel.appendChild(actions);

      const toast = document.createElement("div");
      toast.className = "ds-apply-panel__toast";
      panel.appendChild(toast);
      this.toastEl = toast;

      this.countEl = header.querySelector(".ds-apply-panel__count");
      this.headerLabelEl = sub;
      this.applyAllBtn = applyAll;
      return panel;
    },

    buildRow(g) {
      const key = g.turn + "|" + g.path;
      const isIgnored = this.ignoredKeys.has(key);

      const row = document.createElement("div");
      row.className = "ds-apply-panel__row";
      if (isIgnored) row.classList.add("ds-apply-panel__row--ignored");

      const info = document.createElement("div");
      info.className = "ds-apply-panel__info";

      const pathLine = document.createElement("div");
      pathLine.className = "ds-apply-panel__path-line";

      if (this.turns.length > 1) {
        const badge = document.createElement("span");
        badge.className = "ds-apply-panel__turn";
        badge.textContent = "T" + g.turn;
        badge.title = "Turn " + g.turn;
        pathLine.appendChild(badge);
      }

      const path = document.createElement("span");
      path.className = "ds-apply-panel__path";
      path.textContent = g.path;
      path.title = g.path;
      pathLine.appendChild(path);

      if (g.diffs.some((d) => d.kind === "new-file")) {
        const nb = document.createElement("span");
        nb.className = "ds-apply-panel__new-badge";
        nb.textContent = "new";
        nb.title = "Brand-new file, written as-is";
        pathLine.appendChild(nb);
      }

      if (g.diffs.length > 1) {
        const n = document.createElement("span");
        n.className = "ds-apply-panel__count-badge";
        n.textContent = "\u00D7" + g.diffs.length;
        pathLine.appendChild(n);
      }
      const invalidPatches = g.diffs.filter((d) => d.validation === "invalid");
      if (invalidPatches.length) {
        const warning = document.createElement("span");
        warning.className = "ds-apply-panel__validation-warning";
        warning.textContent = "⚠ " + invalidPatches.length + " not applicable";
        warning.title = invalidPatches.map((d) =>
          "Patch " + (Number.isInteger(d.patchIndex) ? d.patchIndex + 1 : "?") + ": " + d.validationReason
        ).join("\n");
        pathLine.appendChild(warning);
      }
      info.appendChild(pathLine);

      const statsLine = document.createElement("div");
      statsLine.className = "ds-apply-panel__stats";
      if (g.stats.added) {
        const a = document.createElement("span");
        a.className = "ds-apply-panel__added";
        a.textContent = "+" + g.stats.added;
        statsLine.appendChild(a);
      }
      if (g.stats.removed) {
        const r = document.createElement("span");
        r.className = "ds-apply-panel__removed";
        r.textContent = "\u2212" + g.stats.removed;
        statsLine.appendChild(r);
      }
      info.appendChild(statsLine);

      info.classList.add("ds-apply-panel__info--preview");
      info.setAttribute("role", "button");
      info.setAttribute("tabindex", "0");
      info.title = "Open a full-screen preview of every change for this file";
      info.addEventListener("click", (event) => {
        event.stopPropagation();
        this.openPreview(g);
      });
      info.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          this.openPreview(g);
        }
      });
      row.addEventListener("click", (event) => {
        if (!event.target.closest("button")) this.openPreview(g);
      });
      row.appendChild(info);

      const ignoreBtn = document.createElement("button");
      ignoreBtn.type = "button";
      ignoreBtn.className = "ds-apply-panel__btn ds-apply-panel__btn--ignore";
      ignoreBtn.textContent = isIgnored ? "Unignore" : "Ignore";
      ignoreBtn.title = isIgnored
        ? "Include this group in Apply All"
        : "Skip this group in Apply All";
      ignoreBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (this.ignoredKeys.has(key)) this.ignoredKeys.delete(key);
        else this.ignoredKeys.add(key);
        this.refresh(true);
      });
      row.appendChild(ignoreBtn);

      // Applied groups never reach this point (buildGroups filters them
      // out), so the row is always actionable.
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ds-apply-panel__btn ds-apply-panel__btn--row";
      btn.textContent = "Apply";
      btn.addEventListener("click", async (event) => {
        event.stopPropagation();
        await this.applyGroup(g, btn);
        this.refresh(true);
      });
      row.appendChild(btn);
      return row;
    },

    async applyAll() {
      const pending = this.groups.filter(
        (g) => !g.applied && !g.diffs.every((d) => d.validation === "invalid") &&
          !this.ignoredKeys.has(g.turn + "|" + g.path)
      );

      // Collect remote groups that need to be dispatched to their owning tab.
      const remoteRequests = [];
      for (const [tabId, entry] of this._remote) {
        for (const g of entry.groups) {
          const key = tabId + "|" + g.turn + "|" + g.path;
          if (this.remoteIgnored.has(key)) continue;
          remoteRequests.push({ tabId, turn: g.turn, path: g.path });
        }
      }

      if (pending.length === 0 && remoteRequests.length === 0) {
        return { ok: 0, fail: 0 };
      }

      this.applyAllBtn.disabled = true;
      this.applyAllBtn.textContent = "Applying...";
      let ok = 0, fail = 0;
      for (const g of pending) {
        const r = await this.applyGroup(g, null, true);
        if (r) ok++; else fail++;
      }
      for (const r of remoteRequests) {
        this.requestRemoteApply(r.tabId, r.turn, r.path);
      }
      this.refresh(true);

      const remoteNote = remoteRequests.length
        ? ", " + remoteRequests.length + " request(s) sent to other tabs"
        : "";
      this.toast(
        "Applied " + ok + " file" + (ok === 1 ? "" : "s") +
          (fail ? ", " + fail + " failed" : "") + remoteNote,
        fail > 0
      );
      return { ok, fail };
    },

    async _applyNewFileGroup(group, btn, silent) {
      const content = group.diffs.map((d) => d.replace).join("\n");
      if (btn) btn.textContent = "Writing...";
      try {
        if (window.DSWorkspace && window.DSWorkspace.isAttached()) {
          const ok = await window.DSWorkspace.ensurePermission();
          if (!ok) throw new Error("Workspace permission denied.");
          await window.DSWorkspace.writeFile(group.path, content);
        } else {
          const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = group.path.split("/").pop();
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        }
        for (const d of group.diffs) {
          d.applied = true;
          this._markBlockPatchApplied(d);
        }
        await this._persistAppliedSignatures(group.diffs.map((d) => d.signature));
        group.applied = true;
        if (btn) { btn.textContent = "Saved"; btn.disabled = true; }
        return true;
      } catch (err) {
        const msg = "Write failed for " + group.path + ": " +
          (err && err.message ? err.message : err);
        if (btn) { btn.textContent = "Failed"; btn.title = msg; btn.disabled = false; }
        if (!silent) this.toast(msg, true);
        await this._recordError(
          group,
          "write-failed",
          "File write failed while creating a new file.",
          msg,
          null,
          null
        );
        this.refresh(true);
        return false;
      }
    },

    async applyGroup(group, btn, silent) {
      if (btn) { btn.disabled = true; btn.textContent = "Reading..."; }

      const allNew = group.diffs.every((d) => d.kind === "new-file");
      if (allNew) return this._applyNewFileGroup(group, btn, silent);

      let original = null;
      let sourceName = group.path;
      let sourceKind = null;

      if (window.DSWorkspace && window.DSWorkspace.isAttached()) {
        const ok = await window.DSWorkspace.ensurePermission();
        if (ok) {
          original = await window.DSWorkspace.readFile(group.path);
          if (original != null) sourceKind = "workspace";
        }
      }

      if (original == null && FileInterceptor) {
        const entry = FileInterceptor.matchByPath(group.path);
        if (entry) {
          const stored = await FileInterceptor.getContent(entry.hash);
          if (stored && typeof stored.content === "string") {
            original = stored.content;
            sourceName = stored.name;
            sourceKind = "upload";
          }
        }
      }

      if (original == null) {
        const offered = await this._offerPathRecovery(group, btn, silent);
        if (offered) return false;
        const msg = "No source for " + group.path + " (not found in the attached folder or uploaded files).";
        if (btn) { btn.textContent = "No source"; btn.title = msg; btn.disabled = false; }
        if (!silent) this.toast(msg, true);
        return false;
      }

      if (btn) btn.textContent = "Checking patches...";
      let current = original;
      const successful = [];
      const failed = [];

      for (const d of group.diffs) {
        if (d.applied) continue;
        if (d.kind === "delete-file") {
          failed.push({
            diff: d,
            reason: "Delete-file changes are not supported by the current file writer.",
            detail: "This change cannot be applied by the current patch engine.",
          });
          continue;
        }
        if (d.kind === "new-file") {
          failed.push({
            diff: d,
            reason: "A new-file block cannot be combined with find/replace patches for an existing file.",
            detail: "The file already has content, so this block was skipped.",
          });
          continue;
        }
        const result = window.DSPatchEngine.applyPatch(current, d.find, d.replace);
        if (!result) {
          const first = (String(d.find || "").split("\n")[0] || "").slice(0, 80);
          failed.push({
            diff: d,
            reason: "FIND block did not match the current file (tried exact, EOL, whitespace and indent variants).",
            detail: "Patch " + (Number.isInteger(d.patchIndex) ? d.patchIndex + 1 : "?") + " for " + group.path + " did not match. First FIND line: " + first,
          });
          d.validation = "invalid";
          d.validationReason = failed[failed.length - 1].reason;
          continue;
        }
        current = result.result;
        d.validation = "valid";
        d.validationReason = "FIND block matched and was applied.";
        successful.push(d);
      }

      if (successful.length === 0) {
        if (failed.length && !group._pathRecoveryTried) {
          const offered = await this._offerPathRecovery(group, btn, silent);
          if (offered) return false;
        }
        for (const failure of failed) {
          await this._recordError(
            group, "no-match", failure.reason, failure.detail,
            failure.diff.find, failure.diff.replace, failure.diff.patchIndex
          );
        }
        const msg = failed.length
          ? "No applicable patches in " + group.path + ". Failed patches were recorded individually."
          : "No unapplied patches found for " + group.path + ".";
        if (btn) { btn.textContent = failed.length ? "No match" : "Already applied"; btn.title = msg; btn.disabled = false; }
        if (!silent) this.toast(msg, failed.length > 0);
        this.refresh(true);
        return false;
      }

      if (btn) btn.textContent = "Writing...";
      try {
        if (sourceKind === "workspace") {
          await window.DSWorkspace.writeFile(group.path, current);
          if (btn) { btn.textContent = failed.length ? "Partially applied" : "Saved"; btn.disabled = failed.length === 0; }
        } else {
          const blob = new Blob([current], { type: "text/plain;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = sourceName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          if (btn) { btn.textContent = failed.length ? "Partially downloaded" : "Downloaded"; btn.disabled = failed.length === 0; }
        }

        for (const d of successful) {
          d.applied = true;
          this._markBlockPatchApplied(d);
        }
        await this._persistAppliedSignatures(successful.map((d) => d.signature));

        // Record only the individual patches that failed, after successful
        // siblings have been written, so their attached context is current.
        for (const failure of failed) {
          await this._recordError(
            group, "no-match", failure.reason, failure.detail,
            failure.diff.find, failure.diff.replace, failure.diff.patchIndex
          );
        }
        if (failed.length && !silent) {
          this.toast("Applied " + successful.length + " change(s); " + failed.length + " failed patch(es) remain flagged.", true);
        }
        this._validationSig = "";
        this.refresh(true);
        return failed.length === 0;
      } catch (err) {
        const msg = "File write failed for " + group.path + ": " + (err && err.message ? err.message : err);
        if (btn) { btn.textContent = "Failed"; btn.title = msg; btn.disabled = false; }
        if (!silent) this.toast(msg, true);
        await this._recordError(group, "write-failed", "File write failed after patching.", msg, null, null);
        // The file was not updated, but any FIND mismatches are still genuine
        // patch failures and should be reported individually for correction.
        for (const failure of failed) {
          await this._recordError(
            group, "no-match", failure.reason, failure.detail,
            failure.diff.find, failure.diff.replace, failure.diff.patchIndex
          );
        }
        this._validationSig = "";
        this.refresh(true);
        return false;
      }
    },

    generateCommit() {
      if (this.rawDiffs.length === 0) return false;
      const byPath = new Map();
      for (const d of this.rawDiffs) {
        if (!byPath.has(d.path)) byPath.set(d.path, []);
        byPath.get(d.path).push(d);
      }

      const lines = [];
      lines.push("You are a commit message generator.");
      lines.push("Based on the changes below, produce ONE conventional commit message.");
      lines.push("Format: <type>(<scope>): <short summary>");
      lines.push("Then a blank line, then bullet points describing what changed.");
      lines.push("");
      lines.push("Files changed:");
      for (const [p, ds] of byPath) {
        const st = diffStats(ds);
        lines.push("- " + p + "  (+" + st.added + " / -" + st.removed + ")");
      }
      lines.push("");
      lines.push("Full diffs:");
      lines.push("");
      for (const d of this.rawDiffs) {
        lines.push("[FILE: " + d.path + "]");
        lines.push("");
        if (d.kind === "new-file") {
          lines.push("(new file)");
          lines.push("```");
          lines.push(d.replace);
          lines.push("```");
        } else {
          lines.push("<<<<<<< FIND");
          lines.push(d.find);
          lines.push("=======");
          lines.push(d.replace);
          lines.push(">>>>>>> REPLACE");
        }
        lines.push("");
      }
      const prompt = lines.join("\n");

      return navigator.clipboard
        .writeText(prompt)
        .then(() => {
          this.toast("Commit prompt copied. Paste it into DeepSeek.", false);
          return true;
        })
        .catch(() => {
          this.toast("Copy failed.", true);
          return false;
        });
    },

    toast(msg, isError) {
      if (!this.toastEl) return;
      this.toastEl.textContent = msg;
      this.toastEl.classList.toggle("ds-apply-panel__toast--error", !!isError);
      this.toastEl.classList.add("ds-apply-panel__toast--visible");
      clearTimeout(this._toastT);
      this._toastT = setTimeout(() => {
        this.toastEl.classList.remove("ds-apply-panel__toast--visible");
      }, 3500);
    },
  };

  DS.ApplyPanel = ApplyPanel;
})();