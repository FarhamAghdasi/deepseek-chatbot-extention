/**
 * Adds a small "Export" button in the corner of every assistant message.
 * Clicking it writes just that exchange (its user prompt plus the assistant
 * reply) using the same formatter as /save.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BTN_CLASS = "ds-turn-export-btn";
  const BTN_TITLE = "Export this exchange";

  // Compute the 1-based turn index for a given message node by counting
  // user messages up to and including it. Returns null before any user
  // message is seen (a leading assistant is not part of a turn).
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

  DS.TurnExporter = {
    scan: injectButtons,
  };
})();