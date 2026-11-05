/**
 * Context budget meter. Estimates token usage of (history + composer +
 * uploaded files + prompt prefix) with a fast heuristic and shows it in
 * the toolbar. Clicking the pill opens a popup with the breakdown.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;
  const { CONFIG } = DS;

  // Char-count heuristic. Real tokenizers average roughly 3.5 chars per
  // token on code and 4 on prose; we bias toward fewer chars per token so
  // the warning fires early rather than late.
  function estimate(text) {
    if (!text) return 0;
    const s = String(text);
    let wordish = 0;
    let ws = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) ws++;
      else wordish++;
    }
    return Math.ceil(wordish / 3.5 + ws / 12);
  }

  function fmtNum(n) {
    if (n < 1000) return String(n);
    if (n < 10000) return (n / 1000).toFixed(1) + "k";
    return Math.round(n / 1000) + "k";
  }

  let el = null;
  let fill = null;
  let textEl = null;
  let popEl = null;
  let _outsideHandler = null;
  let _lastScrape = 0;
  let _cachedHistory = "";
  let _timer = null;
  let _lastTokens = null;

  // Same selector strategy as context-saver: probe a handful of message
  // container patterns and concatenate the text of every match. This sees
  // the full conversation, not just what happens to be scrolled into view
  // (DeepSeek renders messages lazily, so `main.innerText` under-counts).
  const MESSAGE_SELECTORS = [
    "[data-message-id]",
    '[data-testid*="message"]',
    '[data-testid*="response"]',
    '[class*="message-item"]',
    '[class*="chat-message"]',
    '[class*="message_"][class*="user"], [class*="message_"][class*="assistant"]',
  ];
  const OWN_UI =
    ".ds-apply-panel, .ds-diff-view, .ds-command-palette, .ds-cmd-autocomplete, " +
    ".ds-skills-panel, .ds-composer-banner, .ds-shell-card, .ds-shell-settings";

  function findMessageNodes() {
    for (const sel of MESSAGE_SELECTORS) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(sel)).filter(
          (n) => !n.closest(OWN_UI)
        );
      } catch (_) {
        continue;
      }
      if (nodes.length > 0) return nodes;
    }
    return [];
  }

  function scrapeHistoryText() {
    // innerText on a large pane is O(n) in the DOM, so cache briefly.
    const now = Date.now();
    if (now - _lastScrape < 800) return _cachedHistory;
    _lastScrape = now;

    const nodes = findMessageNodes();
    if (nodes.length === 0) {
      // Fallback when no structured container is found: use the whole pane.
      const main = document.querySelector("main") || document.body;
      _cachedHistory = main ? main.innerText || "" : "";
      return _cachedHistory;
    }

    let text = "";
    for (const n of nodes) {
      const t = n.innerText || n.textContent || "";
      if (t) text += t + "\n";
    }
    _cachedHistory = text;
    return _cachedHistory;
  }

  // Return per-file token estimates for every text file the FileInterceptor
  // has captured. Uses the same estimate() heuristic as the summary so the
  // detailed breakdown reconciles exactly with the "Uploaded files" row.
  async function computeFileBreakdown() {
    const out = [];
    if (!DS.FileInterceptor || !Array.isArray(DS.FileInterceptor.files)) return out;
    const entries =
      typeof DS.FileInterceptor.filesForChat === "function"
        ? DS.FileInterceptor.filesForChat()
        : DS.FileInterceptor.files;
    const seen = new Set();
    for (const entry of entries) {
      if (!entry || !entry.hash || seen.has(entry.hash)) continue;
      seen.add(entry.hash);
      try {
        const stored = await DS.FileInterceptor.getContent(entry.hash);
        if (stored && typeof stored.content === "string") {
          out.push({
            name: stored.name || entry.name || "(unnamed)",
            hash: entry.hash,
            tokens: estimate(stored.content),
          });
        }
      } catch (_) {
        /* storage miss; skip */
      }
    }
    out.sort((a, b) => b.tokens - a.tokens);
    return out;
  }

  // Sum of computeFileBreakdown() tokens. Kept as the single source of
  // truth for the "Uploaded files" summary row.
  async function countAttachmentTokens() {
    const rows = await computeFileBreakdown();
    let total = 0;
    for (const r of rows) total += r.tokens;
    return total;
  }

  // Per-turn token estimates derived from the same message list used by
  // the History summary. Falls back to an empty list when context-saver
  // is unavailable.
  function computeHistoryBreakdown() {
    try {
      if (!DS.ContextSaver || typeof DS.ContextSaver.groupTurns !== "function") {
        return [];
      }
      const messages = DS.ContextSaver.collectMessages();
      if (!messages.length) return [];
      const turns = DS.ContextSaver.groupTurns(messages);
      const out = [];
      for (const t of turns) {
        let text = "";
        if (t.user) text += t.user.content + "\n";
        for (const a of t.assistants) text += a.content + "\n";
        const preview = t.user
          ? t.user.content.split("\n")[0].slice(0, 60)
          : (t.assistants[0] ? t.assistants[0].content.split("\n")[0].slice(0, 60) : "");
        out.push({ index: t.index, tokens: estimate(text), preview });
      }
      out.sort((a, b) => b.tokens - a.tokens);
      return out;
    } catch (_) {
      return [];
    }
  }

  // Split the prompt prefix into labelled sections using the markers that
  // core.js emits ("[SKILL: …]", "[GLOBAL RULES …", "[MODE: …", "[USER
  // MESSAGE]"). If the shape changes, everything collapses into a single
  // "Prefix" row, which is a safe degradation.
  function computePrefixBreakdown() {
    try {
      if (!DS.Prompt || typeof DS.Prompt.build !== "function") return [];
      const built = DS.Prompt.build({ quiet: true, forceAll: true });
      const text = built && built.text ? built.text : "";
      if (!text) return [];

      const markers = [
        { re: /^\[SKILL:\s*([^\]]+)\]/m, label: (m) => "Skill: " + m[1] },
        { re: /^\[GLOBAL RULES/m, label: () => "Global rules" },
        { re: /^\[MODE:\s*([^\]]+)\]/m, label: (m) => "Mode: " + m[1] },
        { re: /^\[USER MESSAGE\]/m, label: () => "User message wrapper" },
      ];

      const hits = [];
      for (const mk of markers) {
        const g = new RegExp(mk.re.source, "gm");
        let m;
        while ((m = g.exec(text))) {
          hits.push({ at: m.index, end: g.lastIndex, label: mk.label(m) });
        }
      }
      if (hits.length === 0) {
        return [{ label: "Prefix", tokens: estimate(text) }];
      }
      hits.sort((a, b) => a.at - b.at);
      const out = [];
      for (let i = 0; i < hits.length; i++) {
        const start = hits[i].at;
        const end = i + 1 < hits.length ? hits[i + 1].at : text.length;
        const slice = text.slice(start, end);
        if (!slice.trim()) continue;
        out.push({ label: hits[i].label, tokens: estimate(slice) });
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  // Files currently staged in the DeepSeek composer as attachment chips.
  // The exact markup shifts between releases, so we probe a few selectors
  // and count text nodes inside the matched chip.
  function stagedAttachmentText() {
    const selectors = [
      '[data-testid*="attachment"]',
      '[class*="attachment"]',
      '[class*="file-chip"]',
      '[class*="file-tag"]',
      '[class*="upload-item"]',
    ];
    const seen = new Set();
    let chars = 0;
    for (const sel of selectors) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const n of nodes) {
        if (n.closest(".ds-apply-panel, .ds-command-palette, .ds-skills-panel")) continue;
        if (seen.has(n)) continue;
        seen.add(n);
        // A chip usually shows only the filename; the real content is
        // counted separately by countAttachmentTokens().
        chars += (n.innerText || "").length;
      }
    }
    return Math.ceil(chars / 3.5);
  }

  function getComposerText() {
    const composer = document.querySelector(
      'textarea, div[contenteditable="true"]'
    );
    if (!composer) return "";
    if (composer.tagName === "TEXTAREA") return composer.value || "";
    return composer.innerText || composer.textContent || "";
  }

  let _lastAttachmentTokens = 0;
  let _attachmentRefreshing = false;

  async function refreshAttachmentTokens() {
    if (_attachmentRefreshing) return;
    _attachmentRefreshing = true;
    try {
      if (DS.FileInterceptor && typeof DS.FileInterceptor.claimDefaultFiles === "function") {
        DS.FileInterceptor.claimDefaultFiles();
      }
      const t = await countAttachmentTokens();
      if (t !== _lastAttachmentTokens) {
        _lastAttachmentTokens = t;
        scheduleUpdate();
      }
    } finally {
      _attachmentRefreshing = false;
    }
  }

  function compute() {
    const historyTokens = estimate(scrapeHistoryText());
    const composerTokens = estimate(getComposerText());
    const stagedTokens = stagedAttachmentText();
    const attachmentTokens = _lastAttachmentTokens;
    let prefixTokens = 0;
    try {
      if (DS.Prompt && typeof DS.Prompt.build === "function") {
        const built = DS.Prompt.build({ quiet: true, forceAll: true });
        prefixTokens = estimate(built.text || "");
      }
    } catch (_) {
      /* ignore */
    }
    return {
      historyTokens,
      composerTokens,
      stagedTokens,
      attachmentTokens,
      prefixTokens,
      total:
        historyTokens +
        composerTokens +
        stagedTokens +
        attachmentTokens +
        prefixTokens,
    };
  }

  // Maximum number of detail rows rendered per section before collapsing
  // into "… (N more)".
  const DETAIL_ROW_LIMIT = 10;

  // Section descriptors. Each entry pairs a summary row (label, tokens)
  // with a key into the optional `detailed` object produced by the popup
  // expander. Order matches the popup layout.
  const SUMMARY_ROWS = [
    { key: "historyTokens",    label: "History (messages)", detailKey: "history" },
    { key: "composerTokens",   label: "Composer input",     detailKey: null },
    { key: "stagedTokens",     label: "Staged attachments", detailKey: null },
    { key: "attachmentTokens", label: "Uploaded files",     detailKey: "files" },
    { key: "prefixTokens",     label: "Prompt prefix",      detailKey: "prefix" },
  ];

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  // Build the indented subrows for one section. Entries are already
  // sorted by descending tokens by the compute helpers.
  function buildSubRows(entries) {
    if (!entries || entries.length === 0) return "";
    let html = "";
    const shown = entries.slice(0, DETAIL_ROW_LIMIT);
    for (const e of shown) {
      html +=
        '<div class="ds-token-meter__popup-subrow">' +
        '<span class="ds-token-meter__popup-subrow-label" title="' +
        escapeHtml(e.label) +
        '">' +
        escapeHtml(e.label) +
        "</span>" +
        '<span class="ds-token-meter__popup-subrow-value">~' +
        fmtNum(e.tokens) +
        "</span>" +
        "</div>";
    }
    if (entries.length > shown.length) {
      html +=
        '<div class="ds-token-meter__popup-subrow ds-token-meter__popup-subrow--more">' +
        '<span class="ds-token-meter__popup-subrow-label">… (' +
        (entries.length - shown.length) +
        " more)</span>" +
        '<span class="ds-token-meter__popup-subrow-value"></span>' +
        "</div>";
    }
    return html;
  }

  // Render the summary rows, and, when `detailed` is provided, append the
  // indented subrows under each section that has a breakdown.
  function buildPopupRows(tokens, limit, pct, detailed) {
    let html = "";
    for (const row of SUMMARY_ROWS) {
      html +=
        '<div class="ds-token-meter__popup-row">' +
        '<span class="ds-token-meter__popup-label">' +
        row.label +
        "</span>" +
        '<span class="ds-token-meter__popup-value">~' +
        fmtNum(tokens[row.key] || 0) +
        "</span>" +
        "</div>";

      if (detailed && row.detailKey) {
        html += buildSubRows(detailed[row.detailKey]);
      }
    }
    html +=
      '<div class="ds-token-meter__popup-row ds-token-meter__popup-row--total">' +
      '<span class="ds-token-meter__popup-label">Total</span>' +
      '<span class="ds-token-meter__popup-value">~' +
      fmtNum(tokens.total) +
      " / " +
      fmtNum(limit) +
      " (" +
      pct +
      "%)</span>" +
      "</div>";
    return html;
  }

  function paint(tokens) {
    if (!el) return;
    _lastTokens = tokens;
    const limit = CONFIG.CONTEXT_LIMIT || 1000000;
    const warnPct = CONFIG.CONTEXT_WARN_PCT || 80;
    const pct = Math.min(100, Math.round((tokens.total / limit) * 100));

    el.classList.toggle("ds-token-meter--warn", pct >= warnPct);
    el.classList.toggle("ds-token-meter--over", pct >= 100);
    if (fill) fill.style.width = pct + "%";
    if (textEl) textEl.textContent = fmtNum(tokens.total) + " / " + fmtNum(limit);
    el.setAttribute(
      "aria-label",
      "Context usage " + pct + " percent, approx " + tokens.total + " tokens"
    );
    el.title = "Approx context usage: " + fmtNum(tokens.total) + " / " + fmtNum(limit) +
      " tokens (" + pct + "%). Click for details.";
    if (popEl) {
      popEl.querySelector(".ds-token-meter__popup-rows").innerHTML =
        buildPopupRows(tokens, limit, pct);
    }
  }

  function positionPopup() {
    if (!popEl || !el) return;
    popEl.style.visibility = "hidden";
    popEl.style.display = "block";
    const r = el.getBoundingClientRect();
    const w = popEl.offsetWidth;
    const h = popEl.offsetHeight;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    let left = r.left;
    const maxLeft = window.innerWidth - w - 8;
    if (left > maxLeft) left = Math.max(8, maxLeft);
    popEl.style.left = left + "px";
    popEl.style.top = top + "px";
    popEl.style.visibility = "visible";
  }

  function closePopup() {
    if (!popEl) return;
    popEl.remove();
    popEl = null;
    if (_outsideHandler) {
      document.removeEventListener("mousedown", _outsideHandler, true);
      _outsideHandler = null;
    }
  }

  function togglePopup() {
    if (popEl) { closePopup(); return; }
    // Recompute right before opening so the popup shows fresh numbers.
    try { paint(compute()); } catch (_) {}

    const pop = document.createElement("div");
    pop.className = "ds-token-meter__popup";
    pop.innerHTML =
      '<div class="ds-token-meter__popup-title">' +
        '<span>Context usage</span>' +
        '<button class="ds-token-meter__popup-expand" type="button" ' +
          'aria-expanded="false" title="Show per-file / per-turn breakdown">+</button>' +
      "</div>" +
      '<div class="ds-token-meter__popup-rows"></div>';
    document.body.appendChild(pop);
    popEl = pop;

    const limit = CONFIG.CONTEXT_LIMIT || 1000000;
    const tokens = _lastTokens || compute();
    const pct = Math.min(100, Math.round((tokens.total / limit) * 100));
    const rowsEl = pop.querySelector(".ds-token-meter__popup-rows");
    rowsEl.innerHTML = buildPopupRows(tokens, limit, pct);

    // Detailed state is scoped to this popup instance and discarded when
    // closePopup() removes the element.
    let detailed = null;
    let expanded = false;
    let expanding = false;

    const expandBtn = pop.querySelector(".ds-token-meter__popup-expand");
    if (expandBtn) {
      expandBtn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (expanding) return;
        expanded = !expanded;
        expandBtn.textContent = expanded ? "\u2212" : "+";
        expandBtn.setAttribute("aria-expanded", expanded ? "true" : "false");

        if (!expanded) {
          pop.classList.remove("ds-token-meter__popup--detailed");
          rowsEl.innerHTML = buildPopupRows(tokens, limit, pct);
          positionPopup();
          return;
        }

        pop.classList.add("ds-token-meter__popup--detailed");
        if (!detailed) {
          expanding = true;
          expandBtn.disabled = true;
          try {
            const fileRows = await computeFileBreakdown().catch(() => []);
            const histRows = (function () {
              try { return computeHistoryBreakdown() || []; } catch (_) { return []; }
            })();
            const prefRows = (function () {
              try { return computePrefixBreakdown() || []; } catch (_) { return []; }
            })();
            detailed = {
              files: fileRows.map((r) => ({ label: r.name, tokens: r.tokens })),
              history: histRows.map((r) => ({
                label: "Turn " + r.index + (r.preview ? " \u2014 " + r.preview : ""),
                tokens: r.tokens,
              })),
              prefix: prefRows,
            };
          } catch (_) {
            detailed = { files: [], history: [], prefix: [] };
          } finally {
            expanding = false;
            expandBtn.disabled = false;
          }
        }

        // Re-read tokens so the summary lines reflect any file added
        // while the async reads were in flight.
        let fresh = tokens;
        try { fresh = compute(); } catch (_) {}
        const freshPct = Math.min(100, Math.round((fresh.total / limit) * 100));
        rowsEl.innerHTML = buildPopupRows(fresh, limit, freshPct, detailed);
        positionPopup();
      });
    }

    positionPopup();

    setTimeout(() => {
      _outsideHandler = (ev) => {
        if (popEl && !popEl.contains(ev.target) && ev.target !== el) closePopup();
      };
      document.addEventListener("mousedown", _outsideHandler, true);
    }, 0);
  }

  function scheduleUpdate() {
    clearTimeout(_timer);
    _timer = setTimeout(() => paint(compute()), 400);
  }

  const TokenMeter = {
    create() {
      const span = document.createElement("span");
      span.className = "ds-token-meter";
      span.setAttribute("role", "status");
      span.setAttribute("tabindex", "0");
      span.title = "Approx context usage";

      const bar = document.createElement("span");
      bar.className = "ds-token-meter__bar";
      const f = document.createElement("span");
      f.className = "ds-token-meter__fill";
      bar.appendChild(f);

      const t = document.createElement("span");
      t.className = "ds-token-meter__text";
      t.textContent = "-- / --";

      const icon = document.createElement("span");
      icon.className = "ds-token-meter__icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "◉";
      span.appendChild(icon);
      span.appendChild(bar);
      span.appendChild(t);

      el = span;
      fill = f;
      textEl = t;

      span.addEventListener("click", () => togglePopup());
      span.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          togglePopup();
        }
      });

      document.addEventListener("input", () => scheduleUpdate(), true);

      const main = document.querySelector("main");
      if (main) {
        const mo = new MutationObserver(() => scheduleUpdate());
        mo.observe(main, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }

      scheduleUpdate();
      refreshAttachmentTokens();
      // Re-scan uploaded files periodically: FileInterceptor may capture
      // new files at any time and we do not receive an event for that.
      setInterval(refreshAttachmentTokens, 5000);

      return span;
    },
    refresh: scheduleUpdate,
    closePopup,
    estimate,
    // Programmatic drill-down used by the popup expander and available to
    // any other module that wants the same breakdown.
    computeDetailed: async () => {
      const files = await computeFileBreakdown().catch(() => []);
      const history = (function () {
        try { return computeHistoryBreakdown() || []; } catch (_) { return []; }
      })();
      const prefix = (function () {
        try { return computePrefixBreakdown() || []; } catch (_) { return []; }
      })();
      return {
        files: files.map((r) => ({ label: r.name, tokens: r.tokens })),
        history: history.map((r) => ({
          label: "Turn " + r.index + (r.preview ? " \u2014 " + r.preview : ""),
          tokens: r.tokens,
        })),
        prefix,
      };
    },
  };

  DS.TokenMeter = TokenMeter;
})();