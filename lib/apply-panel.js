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
    autoSendErrors: true,
    _autoSendTimer: null,
    _sig: "",
    // Cross-tab state
    _tabId: null,
    _bc: null,
    _remote: new Map(),       // tabId -> { label, groups, ts }
    remoteIgnored: new Set(), // "tabId|turn|path"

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

    collect() {
      const blocks = document.querySelectorAll("div.md-code-block[data-ds-file-path]");
      const all = [];
      const turnKeys = new Map();
      let turnCounter = 0;
      for (const block of blocks) {
        // Blocks the user dismissed via Ignore All stay in the page but
        // are excluded from every future collection pass.
        if (block.dataset.dsIgnored === "1") continue;
        const path = block.dataset.dsFilePath;
        if (!path) continue;
        if (this._isIgnoredPath(path)) continue;

        const pre = block.querySelector("pre");
        if (!pre) continue;
        const text = pre.textContent || "";

        const turnEl = getTurnContainer(block);
        let turn = turnKeys.get(turnEl);
        if (turn == null) {
          turn = ++turnCounter;
          turnKeys.set(turnEl, turn);
        }

        if (text.includes("<<<<<<< FIND")) {
          const diff = DiffRenderer.parse(text);
          if (!diff) continue;
          all.push({
            path,
            turn,
            kind: "patch",
            find: diff.find,
            replace: diff.replace,
            blockEl: block,
            applied: block.dataset.dsApplied === "1",
          });
        } else {
          // No find/replace delimiters: treat the whole block as a
          // create-or-overwrite for a new file. This is how a brand-new
          // file (which has nothing to FIND) is recognized.
          const content = text.replace(/\n+$/, "");
          if (!content.trim()) continue;
          all.push({
            path,
            turn,
            kind: "new-file",
            find: null,
            replace: content,
            blockEl: block,
            applied: block.dataset.dsApplied === "1",
          });
        }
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
      this.collect();
      this.buildGroups();

      const sig =
        JSON.stringify(
          this.groups.map((g) => [
            g.turn,
            g.path,
            g.diffs.map(
              (d) =>
                (d.find == null ? 0 : d.find.length) +
                ":" +
                d.replace.length +
                ":" +
                d.kind
            ),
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

      const applicableLocal = this.groups.filter(
        (g) => !g.applied && !this.ignoredKeys.has(g.turn + "|" + g.path)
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

    async _recordError(group, kind, reason, detail, find, replace) {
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
      if (!DS.Composer || typeof DS.Composer.pasteAndSend !== "function") {
        this.toast("Composer helper not available.", true);
        return;
      }

      const lines = [];
      lines.push(
        "Some of your previous find/replace blocks did not apply cleanly."
      );
      lines.push(
        "For each failing case below, provide a corrected find/replace block."
      );
      lines.push("Rules:");
      lines.push("- Use the same [FILE: ...] marker and the usual");
      lines.push("  <<<<<<< FIND / ======= / >>>>>>> REPLACE delimiters.");
      lines.push("- The FIND content must match the current file exactly.");
      lines.push("  Whitespace, indentation and line endings matter.");
      lines.push("- If the file has changed since you last saw it, base the new");
      lines.push("  FIND on the most recent content you have.");
      lines.push("- Provide exactly one corrected block per file below.");
      lines.push("");
      lines.push("Failing cases:");
      lines.push("");

      for (const e of this.errors) {
        lines.push("---");
        lines.push("[FILE: " + e.path + "]");
        lines.push("Reason: " + e.reason);
        if (e.content) {
          lines.push(
            "Current content of " + e.path + " (most recent version):"
          );
          lines.push("```");
          lines.push(e.content);
          lines.push("```");
          lines.push("");
        }
        if (e.find) {
          lines.push("FIND block that did not match:");
          lines.push("```");
          lines.push(e.find);
          lines.push("```");
        }
        lines.push("");
      }

      const prompt = lines.join("\n");

      try {
        await DS.Composer.pasteAndSend(prompt);
        this.toast(
          "Sent " +
            this.errors.length +
            " error" +
            (this.errors.length === 1 ? "" : "s") +
            " to the chat.",
          false
        );
        this.errors = [];
        this.refresh(true);
      } catch (err) {
        this.toast(
          "Send failed: " + (err && err.message ? err.message : err),
          true
        );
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

      row.appendChild(info);

      const ignoreBtn = document.createElement("button");
      ignoreBtn.type = "button";
      ignoreBtn.className = "ds-apply-panel__btn ds-apply-panel__btn--ignore";
      ignoreBtn.textContent = isIgnored ? "Unignore" : "Ignore";
      ignoreBtn.addEventListener("click", () => {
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
      btn.addEventListener("click", () => {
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
      toggle.title = "Collapse";
      toggle.addEventListener("click", () => {
        this.collapsed = !this.collapsed;
        panel.classList.toggle("ds-apply-panel--collapsed", this.collapsed);
        toggle.textContent = this.collapsed ? "+" : "\u2212";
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

      // --- Snapshot / Revert buttons -----------------------------------
      const snapBtn = document.createElement("button");
      snapBtn.type = "button";
      snapBtn.className = "ds-apply-panel__btn";
      snapBtn.textContent = "Snapshot";
      snapBtn.title = "Save current workspace as baseline (so you can revert later)";
      snapBtn.addEventListener("click", async () => {
        if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
          this.toast("Attach a workspace folder first.", true);
          return;
        }
        if (!DS.WorkspaceSnapshot) {
          this.toast("Snapshot module not loaded.", true);
          return;
        }
        try {
          const snap = await DS.WorkspaceSnapshot.take();
          await DS.WorkspaceSnapshot.saveBaseline(snap);
          const n = Object.keys(snap.files).length;
          this.toast("Snapshot saved (" + n + " files).", false);
        } catch (err) {
          this.toast("Snapshot failed: " + (err.message || err), true);
        }
      });
      actions.appendChild(snapBtn);

      const revertBtn = document.createElement("button");
      revertBtn.type = "button";
      revertBtn.className = "ds-apply-panel__btn";
      revertBtn.textContent = "Revert";
      revertBtn.title = "Revert workspace to the most recent snapshot";
      revertBtn.addEventListener("click", async () => {
        if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
          this.toast("Attach a workspace folder first.", true);
          return;
        }
        if (!DS.WorkspaceSnapshot) {
          this.toast("Snapshot module not loaded.", true);
          return;
        }
        try {
          const r = await DS.WorkspaceSnapshot.restore();
          this.toast(
            "Reverted " + r.filesRestored + " file(s), " +
              r.filesDeleted + " deleted.",
            false
          );
          this.refresh(true);
        } catch (err) {
          this.toast("Revert failed: " + (err.message || err), true);
        }
      });
      actions.appendChild(revertBtn);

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

      row.appendChild(info);

      const ignoreBtn = document.createElement("button");
      ignoreBtn.type = "button";
      ignoreBtn.className = "ds-apply-panel__btn ds-apply-panel__btn--ignore";
      ignoreBtn.textContent = isIgnored ? "Unignore" : "Ignore";
      ignoreBtn.title = isIgnored
        ? "Include this group in Apply All"
        : "Skip this group in Apply All";
      ignoreBtn.addEventListener("click", () => {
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
      btn.addEventListener("click", async () => {
        await this.applyGroup(g, btn);
        this.refresh(true);
      });
      row.appendChild(btn);
      return row;
    },

    async applyAll() {
      const pending = this.groups.filter(
        (g) => !g.applied && !this.ignoredKeys.has(g.turn + "|" + g.path)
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
          if (d.blockEl) d.blockEl.dataset.dsApplied = "1";
        }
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

      // New-file groups have nothing to patch against. Write the block's
      // content straight to disk (or download it when no folder is
      // attached) and mark the group consumed.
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
        const msg =
          "No source for " + group.path +
          " (not found in attached folder and never uploaded to the chat).";
        if (btn) { btn.textContent = "No source"; btn.title = msg; btn.disabled = false; }
        if (!silent) this.toast(msg, true);
        return false;
      }

      if (btn) btn.textContent = "Patching...";
      let current = original;
      for (let i = 0; i < group.diffs.length; i++) {
        const d = group.diffs[i];
        if (d.applied) continue;
        const res = window.DSPatchEngine.applyPatch(current, d.find, d.replace);
        if (!res) {
          const first = (d.find.split("\n")[0] || "").slice(0, 80);
          const msg =
            "Patch " + (i + 1) + "/" + group.diffs.length + " for " + group.path +
            " did not match.\nFirst find line: " + first + "\n" +
            "Tried: exact \u2192 EOL-normalized \u2192 trailing-whitespace \u2192 indent-insensitive.";
          if (btn) { btn.textContent = "No match"; btn.title = msg; btn.disabled = false; }
          if (!silent) this.toast("No match in " + group.path + " \u2014 see row tooltip.", true);
          await this._recordError(
            group,
            "no-match",
            "FIND block did not match the file (tried exact, EOL, whitespace and indent variants).",
            msg,
            d.find,
            d.replace
          );
          this.refresh(true);
          return false;
        }
        current = res.result;
        d.applied = true;
        d.blockEl.dataset.dsApplied = "1";
      }

      if (btn) btn.textContent = "Writing...";
      try {
        if (sourceKind === "workspace") {
          await window.DSWorkspace.writeFile(group.path, current);
          if (btn) { btn.textContent = "Saved"; btn.disabled = true; }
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
          if (btn) { btn.textContent = "Downloaded"; btn.disabled = true; }
        }
        group.applied = true;
        return true;
      } catch (err) {
        const msg = "Write failed for " + group.path + ": " +
          (err && err.message ? err.message : err);
        if (btn) { btn.textContent = "Failed"; btn.title = msg; btn.disabled = false; }
        if (!silent) this.toast(msg, true);
        await this._recordError(
          group,
          "write-failed",
          "File write failed after patching.",
          msg,
          null,
          null
        );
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