/**
 * Current-chat attachment meter.
 *
 * This intentionally does NOT estimate the entire account's or every chat's
 * token usage. It reports the active chat's locally observed attachment
 * metadata (real file byte sizes) and rendered message count.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const LIMITS = Object.freeze({
    // Observed in DeepSeek web chat's upload tooltip (November 2026).
    // These are not the separate DeepSeek API file limits.
    maxFilesPerChat: 50,
    maxFileBytes: 100 * 1000 * 1000,
  });

  let root = null;
  let details = null;
  let observer = null;
  let inputListenerInstalled = false;
  let refreshTimer = null;
  let lastSnapshot = "";

  function bytes(value) {
    const n = Math.max(0, Number(value) || 0);
    if (n < 1000) return n + " B";
    if (n < 1000 * 1000) return (n / 1000).toFixed(1) + " KB";
    if (n < 1000 * 1000 * 1000) return (n / (1000 * 1000)).toFixed(1) + " MB";
    return (n / (1000 * 1000 * 1000)).toFixed(2) + " GB";
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function currentChatFiles() {
    try {
      const files = DS.FileInterceptor && typeof DS.FileInterceptor.filesForChat === "function"
        ? DS.FileInterceptor.filesForChat()
        : [];
      return (Array.isArray(files) ? files : []).filter((f) => f && typeof f === "object");
    } catch (_) {
      return [];
    }
  }

  function currentChatMessageCount() {
    // DeepSeek virtualizes only the active conversation into this document;
    // no sidebar chat titles or other conversation records are inspected.
    const selectors = [
      // DeepSeek's current conversation message wrapper, also used by the
      // extension's response watcher. Prefer it to broad nested test-id hits.
      "div.ds-message",
      "[data-message-id]",
      '[data-testid*="message"]',
      '[data-testid*="response"]',
      '[class*="message-item"]',
      '[class*="chat-message"]',
      '[class*="message_"][class*="user"], [class*="message_"][class*="assistant"]',
    ];
    const ownUi = ".ds-extension-ui, .ds-apply-panel, .ds-diff-view, .ds-console-errors-overlay, .ds-workspace-picker, .ds-shell-settings";
    for (const selector of selectors) {
      try {
        const nodes = Array.from(document.querySelectorAll(selector)).filter((node) => !node.closest(ownUi));
        if (nodes.length) return new Set(nodes).size;
      } catch (_) {}
    }
    return 0;
  }

  function snapshot() {
    const files = currentChatFiles().map((entry) => ({
      id: entry.id || [entry.name, entry.size, entry.lastModified, entry.addedAt].join("|"),
      name: entry.name || "(unnamed file)",
      size: Math.max(0, Number(entry.size) || 0),
      type: entry.type || "",
      addedAt: Number(entry.addedAt) || 0,
    }));
    // Some DeepSeek DOM transitions briefly duplicate a chip/capture event.
    // Deduplicate by stable metadata identity, not just filename.
    const seen = new Set();
    const uniqueFiles = files.filter((file) => {
      if (seen.has(file.id)) return false;
      seen.add(file.id);
      return true;
    }).sort((a, b) => a.name.localeCompare(b.name) || a.size - b.size);
    const totalBytes = uniqueFiles.reduce((sum, file) => sum + file.size, 0);
    const messageCount = currentChatMessageCount();
    return {
      files: uniqueFiles,
      totalBytes,
      messageCount,
      overCount: uniqueFiles.length > LIMITS.maxFilesPerChat,
      oversized: uniqueFiles.filter((file) => file.size > LIMITS.maxFileBytes),
      nearCount: uniqueFiles.length >= LIMITS.maxFilesPerChat - 5,
    };
  }

  function makeDetailsRow(file) {
    const row = document.createElement("div");
    row.className = "ds-context-usage__file";
    const name = document.createElement("span");
    name.className = "ds-context-usage__file-name";
    name.textContent = file.name;
    name.title = file.name;
    const meta = document.createElement("span");
    meta.className = "ds-context-usage__file-size";
    meta.textContent = bytes(file.size);
    if (file.size > LIMITS.maxFileBytes) {
      row.classList.add("is-over-limit");
      meta.textContent += " · over 100 MB";
    }
    row.append(name, meta);
    return row;
  }

  function renderDetails(data) {
    if (!details) return;
    details.replaceChildren();

    const summary = document.createElement("div");
    summary.className = "ds-context-usage__summary";
    summary.innerHTML =
      '<div><span class="ds-context-usage__summary-label">Current chat messages</span><strong>' + data.messageCount + '</strong></div>' +
      '<div><span class="ds-context-usage__summary-label">Attached files</span><strong>' + data.files.length + " / " + LIMITS.maxFilesPerChat + '</strong></div>' +
      '<div><span class="ds-context-usage__summary-label">Total file size</span><strong>' + bytes(data.totalBytes) + '</strong></div>';
    details.appendChild(summary);

    const notice = document.createElement("div");
    notice.className = "ds-context-usage__notice";
    if (data.overCount || data.oversized.length) {
      notice.classList.add("is-warning");
      const parts = [];
      if (data.overCount) parts.push("This chat has more than 50 attached files.");
      if (data.oversized.length) parts.push(data.oversized.length + " file(s) exceed 100 MB.");
      notice.textContent = parts.join(" ") + " DeepSeek may reject these attachments.";
      details.appendChild(notice);
    } else if (data.nearCount) {
      notice.textContent = "You are close to the observed 50-file limit for one chat.";
      details.appendChild(notice);
    }

    const heading = document.createElement("div");
    heading.className = "ds-context-usage__list-heading";
    heading.textContent = data.files.length ? "Files in this chat" : "No files captured for this chat";
    details.appendChild(heading);

    const list = document.createElement("div");
    list.className = "ds-context-usage__file-list";
    data.files.forEach((file) => list.appendChild(makeDetailsRow(file)));
    details.appendChild(list);

    const footnote = document.createElement("p");
    footnote.className = "ds-context-usage__footnote";
    footnote.textContent = "Shows files detected by this extension in the current chat only. DeepSeek web limits are observed values (50 files, 100 MB each) and may change; this is not a token-count estimate.";
    details.appendChild(footnote);
  }

  function closeDetails() {
    if (!details) return;
    details.remove();
    details = null;
    if (root) root.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutsidePointer, true);
    document.removeEventListener("keydown", onDetailsKeydown, true);
  }

  function onOutsidePointer(event) {
    if (details && root && !details.contains(event.target) && !root.contains(event.target)) closeDetails();
  }

  function onDetailsKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeDetails();
      root?.focus();
    }
  }

  function openDetails() {
    if (details) { closeDetails(); return; }
    if (!root) return;
    const data = snapshot();
    details = document.createElement("section");
    details.className = "ds-context-usage__popover ds-extension-ui";
    details.setAttribute("role", "dialog");
    details.setAttribute("aria-label", "Current chat file usage");
    const top = document.createElement("div");
    top.className = "ds-context-usage__popover-top";
    const title = document.createElement("strong");
    title.textContent = "Current chat usage";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ds-context-usage__close";
    close.textContent = "×";
    close.setAttribute("aria-label", "Close usage details");
    close.addEventListener("click", closeDetails);
    top.append(title, close);
    details.appendChild(top);
    renderDetails(data);
    document.body.appendChild(details);
    root.setAttribute("aria-expanded", "true");
    const rect = root.getBoundingClientRect();
    const width = Math.min(390, window.innerWidth - 24);
    details.style.width = width + "px";
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    details.style.left = left + "px";
    details.style.top = Math.min(window.innerHeight - 16, rect.bottom + 8) + "px";
    requestAnimationFrame(() => {
      if (!details) return;
      const bounds = details.getBoundingClientRect();
      if (bounds.bottom > window.innerHeight - 12) {
        details.style.top = Math.max(12, rect.top - bounds.height - 8) + "px";
      }
    });
    setTimeout(() => document.addEventListener("pointerdown", onOutsidePointer, true), 0);
    document.addEventListener("keydown", onDetailsKeydown, true);
  }

  function paint() {
    if (!root) return;
    const data = snapshot();
    const signature = JSON.stringify({
      files: data.files.map((file) => [file.id, file.size]),
      messages: data.messageCount,
    });
    if (signature === lastSnapshot) return;
    lastSnapshot = signature;

    const count = root.querySelector(".ds-context-usage__count");
    const size = root.querySelector(".ds-context-usage__size");
    if (count) count.textContent = data.files.length + " files";
    if (size) size.textContent = bytes(data.totalBytes);
    root.classList.toggle("is-warning", data.overCount || data.oversized.length > 0);
    root.classList.toggle("is-near-limit", !data.overCount && !data.oversized.length && data.nearCount);
    root.title = data.messageCount + " messages · " + data.files.length + " files · " + bytes(data.totalBytes) + ". Click for per-file details.";
    root.setAttribute("aria-label", root.title);
    if (details) renderDetails(data);
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(paint, 250);
  }

  const TokenMeter = {
    LIMITS,
    create() {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ds-token-meter ds-context-usage";
      button.setAttribute("aria-expanded", "false");
      button.innerHTML =
        '<span class="ds-context-usage__icon" aria-hidden="true">◉</span>' +
        '<span class="ds-context-usage__count">0 files</span>' +
        '<span class="ds-context-usage__separator" aria-hidden="true">·</span>' +
        '<span class="ds-context-usage__size">0 B</span>';
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openDetails();
      });
      root = button;
      if (!inputListenerInstalled) {
        document.addEventListener("input", scheduleRefresh, true);
        inputListenerInstalled = true;
      }
      if (!observer && document.body) {
        observer = new MutationObserver(scheduleRefresh);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
      scheduleRefresh();
      return button;
    },
    refresh: scheduleRefresh,
    closePopup: closeDetails,
    // Kept for the turn exporter, which uses this light-weight heuristic for
    // its optional per-turn metadata. It is not shown as upload context usage.
    estimate(text) {
      const value = String(text || "");
      return Math.ceil(value.replace(/\s/g, "").length / 3.5 + (value.match(/\s/g) || []).length / 12);
    },
    computeDetailed: async () => ({ files: snapshot().files.map((file) => ({ label: file.name, size: file.size })), messageCount: snapshot().messageCount }),
  };

  DS.TokenMeter = TokenMeter;
})();
