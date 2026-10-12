/**
 * Renders find/replace blocks in code blocks as an advanced diff viewer with
 * split/unified toggle, close button, and copy buttons.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const DiffRenderer = {
    DIFF_HEADER: /^\s*<{7}\s*FIND\s*$/,
    DIFF_SEP: /^\s*={7}\s*$/,
    DIFF_END: /^\s*>{7}\s*REPLACE\s*$/,

    parse(text) {
      const lines = text.split("\n");
      const find = [];
      const replace = [];
      let st = "idle";
      for (const line of lines) {
        if (st === "idle") {
          if (this.DIFF_HEADER.test(line)) st = "find";
        } else if (st === "find") {
          if (this.DIFF_SEP.test(line)) st = "sep";
          else find.push(line);
        } else if (st === "sep") {
          if (this.DIFF_END.test(line)) {
            st = "done";
            break;
          }
          replace.push(line);
        }
      }
      if (st !== "done") return null;
      return {
        find: find.join("\n"),
        replace: replace.join("\n"),
        unified:
          find.map((l) => "- " + l).join("\n") +
          (find.length && replace.length ? "\n" : "") +
          replace.map((l) => "+ " + l).join("\n"),
      };
    },

    processAll() {
      const blocks = document.querySelectorAll("div.md-code-block");
      for (const block of blocks) this.processOne(block);
    },

    processOne(block) {
      const pre = block.querySelector("pre");
      if (!pre) return;
      const text = pre.textContent || "";

      const sig = text.length + ":" + text.slice(-64);
      if (block.dataset.dsDiffSig === sig) return;
      block.dataset.dsDiffSig = sig;

      if (!text.includes("<<<<<<< FIND")) return;
      const diff = this.parse(text);
      if (!diff) return;

      const oldView = block.querySelector(".ds-diff-view");
      if (oldView) oldView.remove();

      const view = this.buildView(diff, block);
      pre.style.display = "none";
      pre.after(view);

      this.addBannerButtons(block, diff);
    },

    buildView(diff, block) {
      const wrap = document.createElement("div");
      wrap.className = "ds-diff-view";
      wrap.setAttribute("dir", "ltr");

      // --- Toolbar (mode toggle + close) --------------------------------
      const toolbar = document.createElement("div");
      toolbar.className = "ds-diff-view__toolbar";

      const title = document.createElement("span");
      title.className = "ds-diff-view__title";
      title.textContent = "Diff";
      toolbar.appendChild(title);

      const modeSwitch = document.createElement("div");
      modeSwitch.className = "ds-diff-view__mode";
      const splitBtn = document.createElement("button");
      splitBtn.type = "button";
      splitBtn.textContent = "Split";
      splitBtn.classList.add("is-active");
      const unifiedBtn = document.createElement("button");
      unifiedBtn.type = "button";
      unifiedBtn.textContent = "Unified";
      modeSwitch.appendChild(splitBtn);
      modeSwitch.appendChild(unifiedBtn);
      toolbar.appendChild(modeSwitch);

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "ds-diff-view__close";
      closeBtn.title = "Close diff view";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", () => {
        wrap.remove();
        const pre = block.querySelector("pre");
        if (pre) pre.style.display = "";
      });
      toolbar.appendChild(closeBtn);
      wrap.appendChild(toolbar);

      // --- Split body ---------------------------------------------------
      const splitBody = document.createElement("div");
      splitBody.className = "ds-diff-view__body ds-diff-view__body--split";
      splitBody.appendChild(this.buildSide("FIND", diff.find, "find"));
      splitBody.appendChild(this.buildSide("REPLACE", diff.replace, "replace"));
      wrap.appendChild(splitBody);

      // --- Unified body -------------------------------------------------
      const unifiedBody = document.createElement("div");
      unifiedBody.className = "ds-diff-view__body ds-diff-view__body--unified";
      unifiedBody.hidden = true;

      const unifiedGrid = this.buildUnifiedGrid(diff.find, diff.replace);
      unifiedBody.appendChild(unifiedGrid);
      wrap.appendChild(unifiedBody);

      // --- Mode switching ----------------------------------------------
      splitBtn.addEventListener("click", () => {
        splitBody.hidden = false;
        unifiedBody.hidden = true;
        splitBtn.classList.add("is-active");
        unifiedBtn.classList.remove("is-active");
      });
      unifiedBtn.addEventListener("click", () => {
        splitBody.hidden = true;
        unifiedBody.hidden = false;
        unifiedBtn.classList.add("is-active");
        splitBtn.classList.remove("is-active");
      });

      return wrap;
    },

    buildSide(label, content, kind) {
      const side = document.createElement("div");
      side.className = "ds-diff-side ds-diff-side--" + kind;

      const header = document.createElement("div");
      header.className = "ds-diff-side__header";
      const lbl = document.createElement("span");
      lbl.textContent = label;
      header.appendChild(lbl);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "ds-diff-copy";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(content);
          copyBtn.textContent = "Copied!";
          setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
        } catch (_) {
          /* ignore */
        }
      });
      header.appendChild(copyBtn);

      const body = document.createElement("pre");
      body.className = "ds-diff-side__content";
      body.textContent = content;

      side.appendChild(header);
      side.appendChild(body);
      return side;
    },

    /** Line-aligned grid with red/green highlighting for the unified view. */
    buildUnifiedGrid(findText, replaceText) {
      const findLines = findText.split("\n");
      const replaceLines = replaceText.split("\n");
      const rows = this.alignLines(findLines, replaceLines);

      const wrap = document.createElement("div");
      wrap.className = "ds-diff-unified";

      const header = document.createElement("div");
      header.className = "ds-diff-unified__header";
      const label = document.createElement("span");
      label.textContent = "UNIFIED";
      header.appendChild(label);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "ds-diff-copy";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        const unified = rows
          .map((r) => {
            if (r.kind === "context") return "  " + r.left;
            if (r.kind === "remove") return "- " + r.left;
            if (r.kind === "add") return "+ " + r.right;
            return "~ " + r.left + "  →  " + r.right;
          })
          .join("\n");
        try {
          await navigator.clipboard.writeText(unified);
          copyBtn.textContent = "Copied!";
          setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
        } catch (_) {
          /* ignore */
        }
      });
      header.appendChild(copyBtn);
      wrap.appendChild(header);

      const grid = document.createElement("div");
      grid.className = "ds-diff-unified__grid";

      for (const row of rows) {
        const rowEl = document.createElement("div");
        rowEl.className = "ds-diff-unified__row ds-diff-unified__row--" + row.kind;

        const leftCell = document.createElement("pre");
        leftCell.className = "ds-diff-unified__cell ds-diff-unified__cell--left";
        leftCell.textContent = row.left == null ? "" : row.left;

        const rightCell = document.createElement("pre");
        rightCell.className = "ds-diff-unified__cell ds-diff-unified__cell--right";
        rightCell.textContent = row.right == null ? "" : row.right;

        rowEl.appendChild(leftCell);
        rowEl.appendChild(rightCell);
        grid.appendChild(rowEl);
      }
      wrap.appendChild(grid);
      return wrap;
    },

    /** Very small LCS-based line aligner for the unified view. */
    alignLines(a, b) {
      const n = a.length,
        m = b.length;
      const CAP = 600;
      if (n > CAP || m > CAP) {
        const out = [];
        const max = Math.max(n, m);
        for (let i = 0; i < max; i++) {
          const left = i < n ? a[i] : null;
          const right = i < m ? b[i] : null;
          if (left != null && right != null) {
            out.push({ kind: left === right ? "context" : "change", left, right });
          } else if (left != null) {
            out.push({ kind: "remove", left, right: null });
          } else {
            out.push({ kind: "add", left: null, right });
          }
        }
        return out;
      }
      const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i][j] =
            a[i] === b[j]
              ? dp[i + 1][j + 1] + 1
              : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const rows = [];
      let i = 0,
        j = 0;
      while (i < n && j < m) {
        if (a[i] === b[j]) {
          rows.push({ kind: "context", left: a[i], right: b[j] });
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          rows.push({ kind: "remove", left: a[i], right: null });
          i++;
        } else {
          rows.push({ kind: "add", left: null, right: b[j] });
          j++;
        }
      }
      while (i < n) rows.push({ kind: "remove", left: a[i++], right: null });
      while (j < m) rows.push({ kind: "add", left: null, right: b[j++] });

      // Merge adjacent remove/add pairs into "change" rows for cleaner display.
      const merged = [];
      for (let k = 0; k < rows.length; k++) {
        const cur = rows[k];
        const nxt = rows[k + 1];
        if (
          cur.kind === "remove" &&
          nxt &&
          nxt.kind === "add"
        ) {
          merged.push({ kind: "change", left: cur.left, right: nxt.right });
          k++;
        } else {
          merged.push(cur);
        }
      }
      return merged;
    },

    addBannerButtons(block, diff) {
      const actions = block.querySelector(".md-code-block-banner ._246a029");
      if (!actions) return;
      if (actions.querySelector(".ds-diff-banner-group")) return;

      const mkBtn = (label, text) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ds-diff-banner-btn";
        b.textContent = label;
        b.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(text);
            const orig = b.textContent;
            b.textContent = "Copied!";
            setTimeout(() => (b.textContent = orig), 1200);
          } catch (_) {
            /* ignore */
          }
        });
        return b;
      };

      const group = document.createElement("div");
      group.className = "ds-diff-banner-group";
      group.appendChild(mkBtn("Copy FIND", diff.find));
      group.appendChild(mkBtn("Copy REPLACE", diff.replace));
      group.appendChild(mkBtn("Copy Patch", diff.unified));
      actions.appendChild(group);
    },
  };

  DS.DiffRenderer = DiffRenderer;
})();