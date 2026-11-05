/**
 * Renders one or more FIND/REPLACE patches in a code block. The viewer can
 * switch between the parsed side-by-side diff and the untouched source text.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  function hashText(value) {
    let hash = 0x811c9dc5;
    const text = String(value == null ? "" : value);
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16);
  }

  function normalizeText(text) {
    return String(text == null ? "" : text)
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => {
        // Some model/page combinations preserve encoded indentation as text.
        // Decode only leading whitespace entities, never entities inside code.
        const prefix = line.match(/^(?:(?:&#x20;|&#32;|&nbsp;|&#160;))+/i);
        if (!prefix) return line.replace(/\u00a0/g, " ");
        const entities = prefix[0].match(/&#x20;|&#32;|&nbsp;|&#160;/gi) || [];
        return " ".repeat(entities.length) + line.slice(prefix[0].length).replace(/\u00a0/g, " ");
      })
      .join("\n");
  }

  const DiffRenderer = {
    DIFF_HEADER: /^\s*<{7}\s*FIND\s*$/,
    DIFF_SEP: /^\s*={7}\s*$/,
    DIFF_END: /^\s*>{7}\s*REPLACE\s*$/,

    countLines(s) {
      if (!s) return 0;
      let n = 0;
      for (const line of s.split("\n")) if (line.length > 0) n++;
      return n;
    },

    normalizeText,

    parseAll(text) {
      const lines = normalizeText(text).split("\n");
      const patches = [];
      let i = 0;

      while (i < lines.length) {
        if (!this.DIFF_HEADER.test(lines[i])) { i++; continue; }
        i++;

        const find = [];
        while (i < lines.length && !this.DIFF_SEP.test(lines[i])) {
          // Recover from a malformed/incomplete block instead of consuming
          // the next complete patch as part of this FIND section.
          if (this.DIFF_HEADER.test(lines[i])) break;
          find.push(lines[i++]);
        }
        if (i >= lines.length || !this.DIFF_SEP.test(lines[i])) continue;
        i++;

        const replace = [];
        while (i < lines.length && !this.DIFF_END.test(lines[i])) {
          if (this.DIFF_HEADER.test(lines[i])) break;
          replace.push(lines[i++]);
        }
        if (i >= lines.length || !this.DIFF_END.test(lines[i])) continue;
        i++;

        patches.push({
          index: patches.length,
          find: find.join("\n"),
          replace: replace.join("\n"),
          unified:
            find.map((line) => "- " + line).join("\n") +
            (find.length && replace.length ? "\n" : "") +
            replace.map((line) => "+ " + line).join("\n"),
        });
      }
      return patches;
    },

    // Kept for compatibility with older call sites; new code should use parseAll.
    parse(text) {
      return this.parseAll(text)[0] || null;
    },

    processAll() {
      if (DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled()) return;
      const blocks = document.querySelectorAll("div.md-code-block");
      for (const block of blocks) this.processOne(block);
    },

    processOne(block) {
      const pre = block.querySelector("pre");
      if (!pre) return;
      const rawText = pre.textContent || "";
      const sig = rawText.length + ":" + hashText(rawText);
      if (block.dataset.dsDiffSig === sig) return;

      const patches = this.parseAll(rawText);
      block.dataset.dsDiffSig = sig;
      if (patches.length === 0) {
        const previous = block.querySelector(".ds-diff-view");
        if (previous) previous.remove();
        pre.style.display = "";
        return;
      }

      const oldView = block.querySelector(".ds-diff-view");
      if (oldView) oldView.remove();
      const view = this.buildView(patches, block, rawText);
      pre.style.display = "none";
      pre.after(view);
    },

    buildView(patches, block, rawText) {
      const wrap = document.createElement("div");
      wrap.className = "ds-diff-view";
      wrap.setAttribute("dir", "ltr");

      const toolbar = document.createElement("div");
      toolbar.className = "ds-diff-view__toolbar";

      const title = document.createElement("span");
      title.className = "ds-diff-view__title";
      title.textContent = patches.length > 1 ? `Diff · ${patches.length} patches` : "Diff";
      toolbar.appendChild(title);

      const mode = document.createElement("div");
      mode.className = "ds-diff-view__mode";
      mode.setAttribute("role", "group");
      mode.setAttribute("aria-label", "Diff display mode");
      const diffBtn = document.createElement("button");
      diffBtn.type = "button";
      diffBtn.textContent = "Diff";
      diffBtn.className = "is-active";
      diffBtn.setAttribute("aria-pressed", "true");
      const codeBtn = document.createElement("button");
      codeBtn.type = "button";
      codeBtn.textContent = "Code";
      codeBtn.setAttribute("aria-pressed", "false");
      mode.append(diffBtn, codeBtn);
      toolbar.appendChild(mode);

      const right = document.createElement("div");
      right.className = "ds-diff-view__toolbar-right";
      const stats = document.createElement("span");
      stats.className = "ds-diff-view__stats";
      const removed = patches.reduce((sum, patch) => sum + this.countLines(patch.find), 0);
      const added = patches.reduce((sum, patch) => sum + this.countLines(patch.replace), 0);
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
      closeBtn.setAttribute("aria-label", "Close diff view");
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", () => {
        wrap.remove();
        const original = block.querySelector("pre");
        if (original) original.style.display = "";
        block.dataset.dsDiffClosed = "1";
      });
      right.appendChild(closeBtn);
      toolbar.appendChild(right);
      wrap.appendChild(toolbar);

      const diffBody = document.createElement("div");
      diffBody.className = "ds-diff-view__patches";
      patches.forEach((patch, index) => {
        const section = document.createElement("section");
        section.className = "ds-diff-view__patch";
        if (patches.length > 1) {
          const label = document.createElement("div");
          label.className = "ds-diff-view__patch-label";
          label.textContent = "Patch " + (index + 1);
          section.appendChild(label);
        }
        const pair = document.createElement("div");
        pair.className = "ds-diff-view__body ds-diff-view__body--split";
        pair.appendChild(this.buildSide("FIND", patch.find, "find"));
        pair.appendChild(this.buildSide("REPLACE", patch.replace, "replace"));
        section.appendChild(pair);
        diffBody.appendChild(section);
      });
      wrap.appendChild(diffBody);

      const codeBody = document.createElement("div");
      codeBody.className = "ds-diff-view__code";
      codeBody.hidden = true;
      const code = document.createElement("pre");
      code.className = "ds-diff-view__code-content";
      code.textContent = normalizeText(rawText);
      codeBody.appendChild(code);
      wrap.appendChild(codeBody);

      const setView = (viewName) => {
        const showingDiff = viewName === "diff";
        diffBody.hidden = !showingDiff;
        codeBody.hidden = showingDiff;
        diffBtn.classList.toggle("is-active", showingDiff);
        codeBtn.classList.toggle("is-active", !showingDiff);
        diffBtn.setAttribute("aria-pressed", String(showingDiff));
        codeBtn.setAttribute("aria-pressed", String(!showingDiff));
        title.textContent = (showingDiff ? "Diff" : "Code") + (patches.length > 1 ? ` · ${patches.length} patches` : "");
      };
      diffBtn.addEventListener("click", () => setView("diff"));
      codeBtn.addEventListener("click", () => setView("code"));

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
          /* Clipboard access can be unavailable on some origins. */
        }
      });
      header.appendChild(copyBtn);

      const body = document.createElement("pre");
      body.className = "ds-diff-side__content";
      body.textContent = content;
      side.append(header, body);
      return side;
    },
  };

  DS.DiffRenderer = DiffRenderer;
})();
