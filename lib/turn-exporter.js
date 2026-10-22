(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BTN_CLASS = "ds-turn-export-btn";
  const BTN_TITLE = "Export this exchange";

  function turnIndexForNode(targetNode, nodes) {
    let users = 0;
    for (let i = 0; i < nodes.length; i++) {
      if (DS.ContextSaver.dom.detectRole(nodes[i], i) === "user") users++;
      if (nodes[i] === targetNode) return users > 0 ? users : null;
    }
    return null;
  }

  function ensurePositioned(node) {
    const cs = window.getComputedStyle(node);
    if (cs.position === "static") node.style.position = "relative";
  }

  async function exportTurn(turnIndex) {
    if (!DS.ContextSaver) return;
    const set = new Set([turnIndex]);
    const res = await DS.ContextSaver.save("md", null, { turns: set });
    if (res && !res.ok && DS.ApplyPanel && DS.ApplyPanel.toast) {
      DS.ApplyPanel.toast(res.error || "Export failed.", true);
    } else if (res && res.ok && DS.ApplyPanel && DS.ApplyPanel.toast) {
      DS.ApplyPanel.toast(res.message || "Exported.", false);
    }
  }

  function injectButtons() {
    if (!DS.ContextSaver || !DS.ContextSaver.dom) return;
    const nodes = DS.ContextSaver.dom.findMessageNodes();
    if (nodes.length === 0) return;

    nodes.forEach((node, i) => {
      const role = DS.ContextSaver.dom.detectRole(node, i);
      if (role !== "assistant") return;
      if (node.dataset.dsExportInjected === "1") return;

      const turnIndex = turnIndexForNode(node, nodes);
      if (turnIndex == null) return;

      node.dataset.dsExportInjected = "1";
      ensurePositioned(node);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = BTN_CLASS;
      btn.textContent = "Export";
      btn.title = BTN_TITLE + " (turn " + turnIndex + ")";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.disabled = true;
        btn.textContent = "…";
        exportTurn(turnIndex).finally(() => {
          if (btn.isConnected) {
            btn.disabled = false;
            btn.textContent = "Export";
          }
        });
      });
      node.appendChild(btn);
    });
  }

  // ---------------------------------------------------------------------
  // Per-response token estimate badge.
  //
  // Driven from the action rows (.ds-flex._0a3d93b), not from the message
  // nodes, because DeepSeek's [data-message-id] wrapper does not always
  // contain the footer. Each footer is correlated to its response by
  // walking up to the wrapper and stripping our own UI plus the footer
  // itself before counting.
  // ---------------------------------------------------------------------

  const OWN_UI_SELECTORS = [
    ".ds-token-badge",
    ".ds-turn-export-btn",
    ".ds-apply-panel",
    ".ds-diff-view",
    ".ds-shell-card",
    ".ds-qcard",
    ".ds-composer-banner",
    ".ds-file-badge",
    ".ds-permission-popup-overlay",
  ];

  // Class name of the action row. DeepSeek hashes it, but the current hash
  // is stable enough that a substring probe works. If they rotate it, the
  // fallback (find a row that contains the Copy button) still fires.
  const ACTION_ROW_PROBE = 'div[class*="_0a3d93b"]';

  function findActionRows() {
    const rows = new Set();
    for (const el of document.querySelectorAll(ACTION_ROW_PROBE)) rows.add(el);
    if (rows.size > 0) return rows;
    // Fallback: any flex row whose button set looks like Copy/Regenerate.
    for (const el of document.querySelectorAll('div.ds-flex')) {
      const btns = el.querySelectorAll(":scope > div > [role='button']");
      if (btns.length >= 3) {
        const svgs = el.querySelectorAll(":scope > div > [role='button'] svg");
        if (svgs.length >= 3) rows.add(el);
      }
    }
    return rows;
  }

  function measureNodeText(wrapper) {
    const clone = wrapper.cloneNode(true);
    // Drop action row(s) inside the clone before counting.
    for (const el of clone.querySelectorAll('[class*="_0a3d93b"]')) el.remove();
    // Drop our own injected UI.
    for (const sel of OWN_UI_SELECTORS) {
      for (const el of clone.querySelectorAll(sel)) el.remove();
    }
    const holder = document.createElement("div");
    holder.style.cssText =
      "position:absolute;left:-99999px;top:0;width:900px;opacity:0;pointer-events:none;";
    holder.appendChild(clone);
    document.body.appendChild(holder);
    let text = "";
    try {
      text = clone.innerText || clone.textContent || "";
    } finally {
      holder.remove();
    }
    return text.replace(/\n{3,}/g, "\n\n").trim();
  }

  function injectTokenBadges() {
    if (!DS.TokenMeter || typeof DS.TokenMeter.estimate !== "function") return;
    const rows = findActionRows();
    if (rows.size === 0) return;

    for (const row of rows) {
      if (row.dataset.dsTokensInjected === "1") continue;

      // The wrapper is the parent of the action row.
      let wrapper = row.parentElement;
      if (!wrapper) continue;

      let text = "";
      try {
        text = measureNodeText(wrapper);
      } catch (_) {
        text = "";
      }

      const tokens = DS.TokenMeter.estimate(text);
      if (tokens < 5) continue;

      const badge = document.createElement("span");
      badge.className = "ds-token-badge";
      badge.title = "Approx tokens in this response";
      badge.textContent = "~" + tokens + " tokens";

      // Insert before the trailing flex spacer so the badge sits on the
      // left with the action buttons, not pushed to the right edge.
      const spacer = row.querySelector('div[style*="flex: 1 1 0%"]');
      if (spacer && spacer.parentElement === row) {
        row.insertBefore(badge, spacer);
      } else {
        row.appendChild(badge);
      }

      row.dataset.dsTokensInjected = "1";
    }
  }

  function scanAll() {
    try { injectButtons(); } catch (_) {}
    try { injectTokenBadges(); } catch (_) {}
  }

  DS.TurnExporter = {
    scan: scanAll,
  };
})();