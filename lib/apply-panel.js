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
    _sig: "",

    collect() {
      const blocks = document.querySelectorAll("div.md-code-block[data-ds-file-path]");
      const all = [];
      const turnKeys = new Map();
      let turnCounter = 0;
      for (const block of blocks) {
        const pre = block.querySelector("pre");
        if (!pre) continue;
        const text = pre.textContent || "";
        if (!text.includes("<<<<<<< FIND")) continue;
        const diff = DiffRenderer.parse(text);
        if (!diff) continue;
        const turnEl = getTurnContainer(block);
        let turn = turnKeys.get(turnEl);
        if (turn == null) {
          turn = ++turnCounter;
          turnKeys.set(turnEl, turn);
        }
        all.push({
          path: block.dataset.dsFilePath,
          turn,
          find: diff.find,
          replace: diff.replace,
          blockEl: block,
          applied: block.dataset.dsApplied === "1",
        });
      }
      this.rawDiffs = all;
      this.turns = Array.from(turnKeys.values());
    },

    buildGroups() {
      const map = new Map();
      for (const d of this.rawDiffs) {
        if (this.filterTurn != null && d.turn !== this.filterTurn) continue;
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
      this.collect();
      this.buildGroups();

      const sig =
        JSON.stringify(
          this.groups.map((g) => [
            g.turn,
            g.path,
            g.diffs.map(
              (d) => d.find.length + ":" + d.replace.length + ":" + (d.applied ? 1 : 0)
            ),
          ])
        ) +
        "|" + this.filterTurn + "|" + this.collapsed + "|" +
        Array.from(this.ignoredKeys).sort().join(",") + "|" +
        (window.DSWorkspace ? window.DSWorkspace.getName() : "");

      if (!force && sig === this._sig) return;
      this._sig = sig;
      this.render();
    },

    render() {
      if (!this.el) {
        this.el = this.build();
        document.body.appendChild(this.el);
      }
      const wsAttached = !!(window.DSWorkspace && window.DSWorkspace.isAttached());
      this.el.style.display = "";
      this.el.classList.toggle("ds-apply-panel--collapsed", this.collapsed);

      const wsName = window.DSWorkspace ? window.DSWorkspace.getName() : null;
      this.headerLabelEl.textContent = wsName
        ? "Workspace: " + wsName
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

      if (this.groups.length === 0) {
        const empty = document.createElement("div");
        empty.className = "ds-apply-panel__hint";
        empty.textContent =
          this.rawDiffs.length === 0 ? "No diffs yet." : "No diffs in this filter.";
        this.listEl.appendChild(empty);
      } else {
        for (const g of this.groups) this.listEl.appendChild(this.buildRow(g));
      }

      const applicable = this.groups.filter(
        (g) => !g.applied && !this.ignoredKeys.has(g.turn + "|" + g.path)
      );
      this.applyAllBtn.disabled = applicable.length === 0;
      this.applyAllBtn.textContent =
        applicable.length > 1 ? "Apply All (" + applicable.length + ")" : "Apply All";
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

      const actions = document.createElement("div");
      actions.className = "ds-apply-panel__actions";

      const applyAll = document.createElement("button");
      applyAll.type = "button";
      applyAll.className = "ds-apply-panel__btn ds-apply-panel__btn--primary";
      applyAll.textContent = "Apply All";
      applyAll.addEventListener("click", () => this.applyAll());
      actions.appendChild(applyAll);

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

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ds-apply-panel__btn ds-apply-panel__btn--row";

      if (g.applied) {
        btn.textContent = "Applied";
        btn.disabled = true;
      } else {
        btn.textContent = "Apply";
        btn.addEventListener("click", async () => {
          await this.applyGroup(g, btn);
          this.refresh(true);
        });
      }
      row.appendChild(btn);
      return row;
    },

    async applyAll() {
      const pending = this.groups.filter(
        (g) => !g.applied && !this.ignoredKeys.has(g.turn + "|" + g.path)
      );
      if (pending.length === 0) return { ok: 0, fail: 0 };
      this.applyAllBtn.disabled = true;
      this.applyAllBtn.textContent = "Applying...";
      let ok = 0, fail = 0;
      for (const g of pending) {
        const r = await this.applyGroup(g, null, true);
        if (r) ok++; else fail++;
      }
      this.refresh(true);
      this.toast(
        "Applied " + ok + " file" + (ok === 1 ? "" : "s") +
          (fail ? ", " + fail + " failed" : ""),
        fail > 0
      );
      return { ok, fail };
    },

    async applyGroup(group, btn, silent) {
      if (btn) { btn.disabled = true; btn.textContent = "Reading..."; }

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
        lines.push("<<<<<<< FIND");
        lines.push(d.find);
        lines.push("=======");
        lines.push(d.replace);
        lines.push(">>>>>>> REPLACE");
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