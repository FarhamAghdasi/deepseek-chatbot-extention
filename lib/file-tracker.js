/**
 * Detects [FILE: path] markers in messages, hides them, and attaches a
 * file-path badge to the following code block.
 */
(function () {
  "use strict";
  const DS = window.DS;

  const FileTracker = {
    PATTERN: /\[FILE:\s*([^\]\r\n]+?)\s*\]/gi,
    DELETE_PATTERN: /\[DELETE:\s*([^\]\r\n]+?)\s*\]/gi,

    scanAll() {
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode: (n) => {
            if (!n.nodeValue || !/\[file:/i.test(n.nodeValue)) {
              return NodeFilter.FILTER_REJECT;
            }
            const p = n.parentElement;
            if (!p || p.closest(".md-code-block, .ds-extension-ui, .ds-apply-panel")) {
              return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
          },
        }
      );
      const nodes = [];
      let node;
      while ((node = walker.nextNode())) nodes.push(node);
      for (const n of nodes) this.processTextNode(n);
    },

    processTextNode(textNode) {
      const raw = textNode.nodeValue;
      this.PATTERN.lastIndex = 0;
      const match = this.PATTERN.exec(raw);
      if (!match) return;
      const path = match[1].trim();

      let p = textNode.parentElement;
      while (p && !["P", "DIV", "LI"].includes(p.tagName)) p = p.parentElement;
      if (!p) return;
      if (p.dataset.dsFileMarkerDone === "1") return;

      const cleaned = p.textContent.trim().replace(/^[`\s]+|[`:\s]+$/g, "");
      if (cleaned.toLowerCase() !== match[0].trim().toLowerCase()) return;

      p.dataset.dsFileMarkerDone = "1";
      const block = this.findNextCodeBlock(p);
      p.style.display = "none";
      if (block) this.attachFileToBlock(block, path);
    },

    findNextCodeBlock(startEl) {
      let el = startEl.nextElementSibling;
      while (el) {
        if (el.matches && el.matches("div.md-code-block")) return el;
        const inner = el.querySelector && el.querySelector("div.md-code-block");
        if (inner) return inner;
        el = el.nextElementSibling;
      }
      const parent = startEl.parentElement;
      if (parent) {
        el = parent.nextElementSibling;
        while (el) {
          if (el.matches && el.matches("div.md-code-block")) return el;
          const inner =
            el.querySelector && el.querySelector("div.md-code-block");
          if (inner) return inner;
          el = el.nextElementSibling;
        }
      }
      return null;
    },

    attachFileToBlock(block, path) {
      if (block.dataset.dsFilePath === path) return;
      block.dataset.dsFilePath = path;

      const bannerRow =
        block.querySelector(".md-code-block-banner ._121d384") ||
        block.querySelector(".md-code-block-banner");
      if (bannerRow && !bannerRow.querySelector(".ds-file-badge")) {
        const badge = document.createElement("div");
        badge.className = "ds-file-badge";
        badge.title = path;
        badge.textContent = "\uD83D\uDCC4 " + path;
        bannerRow.insertBefore(badge, bannerRow.firstChild);
      }
    },
  };

  DS.FileTracker = FileTracker;
})();