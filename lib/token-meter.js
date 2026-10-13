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
    ".ds-skills-panel, .ds-composer-banner";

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

  // Sum the character length of every text file the FileInterceptor has
  // captured for this browser profile. These uploads count against the
  // model's context whenever they are attached to a message.
  async function countAttachmentTokens() {
    if (!DS.FileInterceptor || !Array.isArray(DS.FileInterceptor.files)) return 0;
    const seen = new Set();
    let chars = 0;
    for (const entry of DS.FileInterceptor.files) {
      if (!entry || !entry.hash || seen.has(entry.hash)) continue;
      seen.add(entry.hash);
      try {
        const stored = await DS.FileInterceptor.getContent(entry.hash);
        if (stored && typeof stored.content === "string") {
          chars += stored.content.length;
        }
      } catch (_) {
        /* storage miss; skip */
      }
    }
    return Math.ceil(chars / 3.5);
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
        const built = DS.Prompt.build({ quiet: true });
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

  function buildPopupRows(tokens, limit, pct) {
    const rows = [
      ["History (messages)", tokens.historyTokens],
      ["Composer input", tokens.composerTokens],
      ["Staged attachments", tokens.stagedTokens],
      ["Uploaded files", tokens.attachmentTokens],
      ["Prompt prefix", tokens.prefixTokens],
    ];
    let html = "";
    for (const [label, value] of rows) {
      html +=
        '<div class="ds-token-meter__popup-row">' +
        '<span class="ds-token-meter__popup-label">' +
        label +
        "</span>" +
        '<span class="ds-token-meter__popup-value">~' +
        fmtNum(value) +
        "</span>" +
        "</div>";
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
    const pop = document.createElement("div");
    pop.className = "ds-token-meter__popup";
    pop.innerHTML =
      '<div class="ds-token-meter__popup-title">Context usage</div>' +
      '<div class="ds-token-meter__popup-rows"></div>';
    document.body.appendChild(pop);
    popEl = pop;

    const limit = CONFIG.CONTEXT_LIMIT || 1000000;
    const tokens = _lastTokens || compute();
    const pct = Math.min(100, Math.round((tokens.total / limit) * 100));
    pop.querySelector(".ds-token-meter__popup-rows").innerHTML =
      buildPopupRows(tokens, limit, pct);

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

      span.appendChild(bar);
      span.appendChild(t);

      el = span;
      fill = f;
      textEl = t;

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
  };

  DS.TokenMeter = TokenMeter;
})();