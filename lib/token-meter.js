/**
 * Current-chat token budget & attachment meter.
 *
 * Uses a local script-aware heuristic (Latin/prose, code punctuation, digits,
 * Arabic/Persian/Cyrillic, and CJK) plus exact observed file byte sizes.
 * All token numbers are clearly marked as local estimates (`~`).
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const LIMITS = Object.freeze({
    maxFilesPerChat: 50,
    maxFileBytes: 100 * 1000 * 1000,
  });
  const BUDGET_KEY = "ds_mode_token_budget";
  const BUDGET_PRESETS = [64000, 128000, 200000];
  const DEFAULT_BUDGET = 64000;

  let root = null;
  let details = null;
  let observer = null;
  let inputListenerInstalled = false;
  let refreshTimer = null;
  let lastSnapshot = "";

  function readBudget() {
    try {
      const n = Number(localStorage.getItem(BUDGET_KEY));
      if (Number.isFinite(n) && n >= 4000 && n <= 1000000) return Math.round(n);
    } catch (_) {}
    return DEFAULT_BUDGET;
  }

  function setBudget(value) {
    const n = Math.max(4000, Math.min(1000000, Math.round(Number(value) || DEFAULT_BUDGET)));
    try { localStorage.setItem(BUDGET_KEY, String(n)); } catch (_) {}
    lastSnapshot = "";
    paint();
    return n;
  }

  function bytes(value) {
    const n = Math.max(0, Number(value) || 0);
    if (n < 1000) return n + " B";
    if (n < 1000 * 1000) return (n / 1000).toFixed(1) + " KB";
    if (n < 1000 * 1000 * 1000) return (n / (1000 * 1000)).toFixed(1) + " MB";
    return (n / (1000 * 1000 * 1000)).toFixed(2) + " GB";
  }

  function compactTokens(value) {
    const n = Math.max(0, Math.round(Number(value) || 0));
    if (n < 1000) return String(n);
    if (n < 1000 * 1000) {
      const k = n / 1000;
      return (k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")) + "k";
    }
    return (n / (1000 * 1000)).toFixed(2) + "M";
  }

  // Script-aware token estimator tuned for English, code, Persian/Arabic, and CJK.
  function estimate(text) {
    const value = String(text || "");
    if (!value) return 0;
    let cjk = 0;
    let rtlOrNonLatin = 0;
    let codeSym = 0;
    let digits = 0;
    let latin = 0;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code <= 32) continue;
      if (
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0x3040 && code <= 0x30ff) ||
        (code >= 0xac00 && code <= 0xd7af)
      ) {
        cjk++;
      } else if (
        (code >= 0x0600 && code <= 0x06ff) ||
        (code >= 0x0750 && code <= 0x077f) ||
        (code >= 0x0590 && code <= 0x05ff) ||
        (code >= 0x0400 && code <= 0x04ff) ||
        code > 0x07ff
      ) {
        rtlOrNonLatin++;
      } else if (code >= 48 && code <= 57) {
        digits++;
      } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
        latin++;
      } else {
        codeSym++;
      }
    }
    return Math.ceil(
      cjk / 1.2 +
      rtlOrNonLatin / 2.0 +
      codeSym / 2.4 +
      digits / 3.0 +
      latin / 4.0
    );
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

  function findChatMessageNodes() {
    const selectors = [
      "div.ds-message",
      "[data-message-id]",
      '[data-testid*="message"]',
      '[data-testid*="response"]',
      '[class*="message-item"]',
      '[class*="chat-message"]',
    ];
    const ownUi = ".ds-extension-ui, .ds-apply-panel, .ds-diff-view, .ds-console-errors-overlay, .ds-workspace-picker, .ds-shell-settings";
    for (const selector of selectors) {
      try {
        const nodes = Array.from(document.querySelectorAll(selector)).filter((node) => !node.closest(ownUi));
        if (nodes.length) return Array.from(new Set(nodes));
      } catch (_) {}
    }
    return [];
  }

  function measureMessageTokens(nodes) {
    let total = 0;
    for (const node of nodes) {
      let raw = "";
      if (node.querySelector && node.querySelector(".ds-token-badge, .ds-turn-export-btn, .ds-diff-view, .ds-shell-card, .ds-qcard")) {
        const clone = node.cloneNode(true);
        clone.querySelectorAll(".ds-token-badge, .ds-turn-export-btn, .ds-diff-view, .ds-shell-card, .ds-qcard, .ds-file-badge").forEach((el) => el.remove());
        raw = clone.textContent || "";
      } else {
        raw = node.textContent || "";
      }
      total += estimate(raw);
    }
    return total;
  }

  function snapshot() {
    const files = currentChatFiles().map((entry) => ({
      id: entry.id || [entry.name, entry.size, entry.lastModified, entry.addedAt].join("|"),
      name: entry.name || "(unnamed file)",
      size: Math.max(0, Number(entry.size) || 0),
      type: entry.type || "",
      addedAt: Number(entry.addedAt) || 0,
      contentCaptured: !!entry.contentCaptured,
      tokenEstimate: Number.isFinite(entry.tokenEstimate) ? entry.tokenEstimate : null,
    }));
    const seen = new Set();
    const uniqueFiles = files.filter((file) => {
      if (seen.has(file.id)) return false;
      seen.add(file.id);
      return true;
    }).sort((a, b) => a.name.localeCompare(b.name) || a.size - b.size);
    const totalBytes = uniqueFiles.reduce((sum, file) => sum + file.size, 0);
    const fileTokens = uniqueFiles.reduce((sum, file) => {
      if (file.tokenEstimate != null) return sum + file.tokenEstimate;
      const textLike = DS.FileInterceptor && typeof DS.FileInterceptor.isTextLike === "function"
        ? DS.FileInterceptor.isTextLike(file)
        : false;
      return textLike ? sum + Math.ceil(file.size / 4) : sum;
    }, 0);
    const nodes = findChatMessageNodes();
    const chatTokens = measureMessageTokens(nodes);
    const totalTokens = chatTokens + fileTokens;
    const budget = readBudget();
    const budgetRatio = budget > 0 ? totalTokens / budget : 0;
    return {
      files: uniqueFiles,
      totalBytes,
      messageCount: nodes.length,
      chatTokens,
      fileTokens,
      totalTokens,
      budget,
      budgetRatio,
      overCount: uniqueFiles.length > LIMITS.maxFilesPerChat,
      oversized: uniqueFiles.filter((file) => file.size > LIMITS.maxFileBytes),
      nearCount: uniqueFiles.length >= LIMITS.maxFilesPerChat - 5,
      budgetWarn: budgetRatio >= 0.75 && budgetRatio < 0.95,
      budgetOver: budgetRatio >= 0.95,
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
    const tokPart = file.tokenEstimate != null ? " · ~" + compactTokens(file.tokenEstimate) : "";
    meta.textContent = bytes(file.size) + tokPart;
    if (file.size > LIMITS.maxFileBytes) {
      row.classList.add("is-over-limit");
      meta.textContent += " · over 100 MB";
    }
    row.append(name, meta);
    if (DS.FileInterceptor && typeof DS.FileInterceptor.removeFile === "function") {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "ds-context-usage__file-remove";
      rm.textContent = "×";
      rm.title = "Remove " + file.name + " from index";
      rm.setAttribute("aria-label", "Remove " + file.name);
      rm.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        DS.FileInterceptor.removeFile(file.id);
      });
      row.appendChild(rm);
    }
    return row;
  }

  function renderDetails(data) {
    if (!details) return;
    details.replaceChildren();

    const summary = document.createElement("div");
    summary.className = "ds-context-usage__summary";
    summary.innerHTML =
      '<div><span class="ds-context-usage__summary-label">Messages</span><strong>' + data.messageCount + "</strong></div>" +
      '<div><span class="ds-context-usage__summary-label">Files</span><strong>' + data.files.length + " / " + LIMITS.maxFilesPerChat + "</strong></div>" +
      '<div><span class="ds-context-usage__summary-label">Est. tokens</span><strong>~' + compactTokens(data.totalTokens) + "</strong></div>";
    details.appendChild(summary);

    const budgetBox = document.createElement("div");
    budgetBox.className = "ds-context-usage__budget" + (data.budgetOver ? " is-over" : data.budgetWarn ? " is-warn" : "");
    const budgetHead = document.createElement("div");
    budgetHead.className = "ds-context-usage__budget-head";
    const pct = Math.min(100, Math.round(data.budgetRatio * 100));
    const budgetLabel = document.createElement("span");
    budgetLabel.textContent =
      "Budget: ~" + compactTokens(data.totalTokens) + " / " + compactTokens(data.budget) + " (" + pct + "%)";
    const select = document.createElement("select");
    select.className = "ds-context-usage__budget-select";
    select.setAttribute("aria-label", "Context token budget");
    for (const preset of BUDGET_PRESETS) {
      const opt = document.createElement("option");
      opt.value = String(preset);
      opt.textContent = compactTokens(preset);
      opt.selected = data.budget === preset;
      select.appendChild(opt);
    }
    select.addEventListener("change", () => setBudget(select.value));
    budgetHead.append(budgetLabel, select);
    const bar = document.createElement("div");
    bar.className = "ds-context-usage__budget-bar";
    const fill = document.createElement("div");
    fill.className = "ds-context-usage__budget-fill";
    fill.style.width = pct + "%";
    bar.appendChild(fill);
    const breakdown = document.createElement("div");
    breakdown.className = "ds-context-usage__budget-meta";
    breakdown.textContent =
      "Chat: ~" + compactTokens(data.chatTokens) + " · Text files: ~" + compactTokens(data.fileTokens) + " · Total size: " + bytes(data.totalBytes);
    budgetBox.append(budgetHead, bar, breakdown);
    details.appendChild(budgetBox);

    if (data.overCount || data.oversized.length || data.budgetOver) {
      const notice = document.createElement("div");
      notice.className = "ds-context-usage__notice is-warning";
      const parts = [];
      if (data.overCount) parts.push("More than 50 attached files.");
      if (data.oversized.length) parts.push(data.oversized.length + " file(s) exceed 100 MB.");
      if (data.budgetOver) parts.push("Estimated tokens are near/above your selected budget.");
      notice.textContent = parts.join(" ");
      details.appendChild(notice);
    } else if (data.nearCount || data.budgetWarn) {
      const notice = document.createElement("div");
      notice.className = "ds-context-usage__notice";
      notice.textContent = data.budgetWarn
        ? "Approaching your token budget. Consider /compact or a new chat."
        : "Close to the observed 50-file limit for one chat.";
      details.appendChild(notice);
    }

    const listHead = document.createElement("div");
    listHead.className = "ds-context-usage__list-head";
    const heading = document.createElement("span");
    heading.className = "ds-context-usage__list-heading";
    heading.textContent = data.files.length ? "Files in this chat" : "No files captured for this chat";
    listHead.appendChild(heading);
    if (data.files.length && DS.FileInterceptor && typeof DS.FileInterceptor.clearChatFiles === "function") {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "ds-context-usage__clear";
      clearBtn.textContent = "Clear chat files";
      clearBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        DS.FileInterceptor.clearChatFiles();
      });
      listHead.appendChild(clearBtn);
    }
    details.appendChild(listHead);

    const list = document.createElement("div");
    list.className = "ds-context-usage__file-list";
    data.files.forEach((file) => list.appendChild(makeDetailsRow(file)));
    details.appendChild(list);

    const footnote = document.createElement("p");
    footnote.className = "ds-context-usage__footnote";
    footnote.textContent = "File sizes are exact; token counts are local script-aware estimates (~). Binary files count toward size only.";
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
    details.setAttribute("aria-label", "Current chat usage and tokens");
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
    const width = Math.min(400, window.innerWidth - 24);
    details.style.width = width + "px";
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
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
      files: data.files.map((file) => [file.id, file.size, file.tokenEstimate]),
      messages: data.messageCount,
      chatTokens: data.chatTokens,
      budget: data.budget,
    });
    if (signature === lastSnapshot) return;
    lastSnapshot = signature;

    const count = root.querySelector(".ds-context-usage__count");
    const size = root.querySelector(".ds-context-usage__size");
    const tok = root.querySelector(".ds-context-usage__tokens");
    const tokSep = root.querySelector(".ds-context-usage__tokens-sep");
    if (count) count.textContent = data.files.length + " files";
    if (size) size.textContent = bytes(data.totalBytes);
    if (tok && tokSep) {
      const show = data.totalTokens > 0;
      tok.hidden = !show;
      tokSep.hidden = !show;
      if (show) tok.textContent = "~" + compactTokens(data.totalTokens);
    }
    root.classList.toggle("is-warning", data.overCount || data.oversized.length > 0 || data.budgetOver);
    root.classList.toggle("is-near-limit", !data.overCount && !data.oversized.length && !data.budgetOver && (data.nearCount || data.budgetWarn));
    root.title =
      data.messageCount + " messages · " +
      data.files.length + " files (" + bytes(data.totalBytes) + ") · ~" +
      compactTokens(data.totalTokens) + " / " + compactTokens(data.budget) + " tokens. Click for details.";
    root.setAttribute("aria-label", root.title);
    if (details) renderDetails(data);
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(paint, 250);
  }

  function mutationIsOwnUi(records) {
    if (!records || !records.length) return false;
    for (const r of records) {
      const target = r.target && r.target.nodeType === 1 ? r.target : r.target && r.target.parentElement;
      if (!target || !target.closest) return false;
      if (!target.closest(".ds-context-usage__popover, .ds-token-meter, .ds-token-badge")) {
        return false;
      }
    }
    return true;
  }

  const TokenMeter = {
    LIMITS,
    BUDGET_KEY,
    BUDGET_PRESETS,
    create() {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ds-token-meter ds-context-usage";
      button.setAttribute("aria-expanded", "false");
      button.innerHTML =
        '<span class="ds-context-usage__icon" aria-hidden="true">◉</span>' +
        '<span class="ds-context-usage__count">0 files</span>' +
        '<span class="ds-context-usage__separator" aria-hidden="true">·</span>' +
        '<span class="ds-context-usage__size">0 B</span>' +
        '<span class="ds-context-usage__separator ds-context-usage__tokens-sep" aria-hidden="true" hidden>·</span>' +
        '<span class="ds-context-usage__tokens" hidden>~0</span>';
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
        observer = new MutationObserver((records) => {
          if (mutationIsOwnUi(records)) return;
          scheduleRefresh();
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
      scheduleRefresh();
      return button;
    },
    refresh: scheduleRefresh,
    closePopup: closeDetails,
    estimate,
    getBudget: readBudget,
    setBudget,
    computeDetailed: async () => {
      const data = snapshot();
      return {
        files: data.files.map((file) => ({ label: file.name, size: file.size, tokens: file.tokenEstimate })),
        messageCount: data.messageCount,
        chatTokens: data.chatTokens,
        fileTokens: data.fileTokens,
        totalTokens: data.totalTokens,
        budget: data.budget,
      };
    },
  };

  DS.TokenMeter = TokenMeter;
})();
