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

    // Non-empty line count, matching the apply-panel's convention.
    countLines(s) {
      if (!s) return 0;
      let n = 0;
      for (const l of s.split("\n")) if (l.length > 0) n++;
      return n;
    },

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
    },

    buildView(diff, block) {
      const wrap = document.createElement("div");
      wrap.className = "ds-diff-view";
      wrap.setAttribute("dir", "ltr");

      // --- Toolbar (title, change counts, close) ------------------------
      const toolbar = document.createElement("div");
      toolbar.className = "ds-diff-view__toolbar";

      const title = document.createElement("span");
      title.className = "ds-diff-view__title";
      title.textContent = "Diff";
      toolbar.appendChild(title);

      const right = document.createElement("div");
      right.className = "ds-diff-view__toolbar-right";

      const stats = document.createElement("span");
      stats.className = "ds-diff-view__stats";
      const removed = this.countLines(diff.find);
      const added = this.countLines(diff.replace);
      if (added) {
        const a = document.createElement("span");
        a.className = "ds-diff-view__added";
        a.textContent = "+" + added;
        stats.appendChild(a);
      }
      if (removed) {
        const r = document.createElement("span");
        r.className = "ds-diff-view__removed";
        r.textContent = "\u2212" + removed;
        stats.appendChild(r);
      }
      right.appendChild(stats);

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
      right.appendChild(closeBtn);

      toolbar.appendChild(right);
      wrap.appendChild(toolbar);

      // --- Split body ---------------------------------------------------
      const splitBody = document.createElement("div");
      splitBody.className = "ds-diff-view__body ds-diff-view__body--split";
      splitBody.appendChild(this.buildSide("FIND", diff.find, "find"));
      splitBody.appendChild(this.buildSide("REPLACE", diff.replace, "replace"));
      wrap.appendChild(splitBody);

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

  };

  DS.DiffRenderer = DiffRenderer;
})();