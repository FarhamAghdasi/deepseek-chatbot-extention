(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const ERROR_BAR_SEL = "div._11d6b3a, span._1ce76f5, [role='alert']";
  const RATE_LIMIT_RE = /too frequent|try again later|rate limit/i;
  const ERROR_TEXT_RE =
    /error|failed|cannot|unable|something went wrong|too frequent|try again later|rate limit/i;
  const CONTINUE_RE = /^\s*continue(\s+generating)?\s*$/i;

  // Completion is based on elapsed time, never on MutationObserver callback
  // counts. DeepSeek can emit many DOM mutations in a single frame while a
  // response is still streaming (especially in DeepThink mode).
  const POLL_INTERVAL_MS = 450;
  // Completion needs both a quiet text stream and a settled generation state.
  // The fallback is deliberately conservative for DeepSeek UI versions that
  // hide the stop control while long reasoning is still running.
  const TEXT_SETTLE_MS = 2400;
  const GENERATION_STOP_GRACE_MS = 2500;
  const FALLBACK_SETTLE_MS = 16000;
  const MIN_RESPONSE_AGE_MS = 1800;
  const THROTTLE_MS = 2500;

  let _debug = true;
  function log(...args) {
    if (_debug) console.log("[DS-Watcher]", ...args);
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
      return false;
    }
    const rects = typeof el.getClientRects === "function" ? el.getClientRects() : null;
    if (rects && rects.length) return true;
    // offsetParent is useful in test fixtures and browsers where rects are not
    // populated yet. Fixed-position controls can legitimately have no parent.
    return el.offsetParent !== null || (style && style.position === "fixed");
  }

  function hasGenerationIndicator() {
    // Prefer accessibility attributes / test ids, which are less fragile than
    // DeepSeek's generated class names. Keep this query intentionally scoped to
    // visible controls so stale hidden buttons cannot hold notifications back.
    const selectors = [
      'button[aria-label*="stop" i]',
      '[role="button"][aria-label*="stop" i]',
      'button[title*="stop" i]',
      '[role="button"][title*="stop" i]',
      'button[aria-label*="cancel" i]',
      '[role="button"][aria-label*="cancel" i]',
      'button[title*="cancel" i]',
      '[role="button"][title*="cancel" i]',
      '[data-testid*="stop" i]',
      '[data-testid*="cancel-generation" i]',
      '[data-testid*="abort" i]',
      'button[class*="stop" i]',
      '[role="button"][class*="stop" i]',
      '[aria-label*="停止"]',
      '[title*="停止"]',
    ];
    const seen = new Set();
    for (const selector of selectors) {
      let candidates = [];
      try { candidates = document.querySelectorAll(selector); } catch (_) {}
      for (const el of candidates) {
        if (seen.has(el) || !isVisible(el)) continue;
        seen.add(el);
        const label = [
          el.getAttribute("aria-label") || "",
          el.getAttribute("title") || "",
          el.getAttribute("data-testid") || "",
          el.className && typeof el.className === "string" ? el.className : "",
        ].join(" ").toLowerCase();
        if (/stop|cancel-generation|stopgeneration|stop-generation/.test(label)) {
          return true;
        }
      }
    }

    // Some UI builds expose generation state on the streaming response rather
    // than on the stop button. These markers are consulted only when visible.
    const stateSelectors = [
      '[data-streaming="true"]',
      '[data-generating="true"]',
      '[data-state="streaming"]',
      '[aria-busy="true"]',
    ];
    for (const selector of stateSelectors) {
      let candidates = [];
      try { candidates = document.querySelectorAll(selector); } catch (_) {}
      for (const el of candidates) {
        if (el === document.body || el === document.documentElement) continue;
        if (isVisible(el)) return true;
      }
    }
    return false;
  }

  function hasThinkingIndicator() {
    const selectors = [
      '[role="status"]',
      '[aria-live="polite"]',
      '[data-testid*="thinking" i]',
      '[data-testid*="reasoning" i]',
      '[aria-label*="thinking" i]',
      '[aria-label*="reasoning" i]',
      '[title*="thinking" i]',
      '[title*="reasoning" i]',
    ];
    for (const selector of selectors) {
      let candidates = [];
      try { candidates = document.querySelectorAll(selector); } catch (_) {}
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = [
          el.getAttribute("aria-label") || "",
          el.getAttribute("title") || "",
          el.getAttribute("data-testid") || "",
          (el.textContent || "").slice(0, 120),
        ].join(" ");
        if (/\b(thinking|reasoning|processing|generating)\b|正在思考|推理中|生成中/i.test(label)) {
          return true;
        }
      }
    }
    return false;
  }

  const ChatStateWatcher = {
    _observer: null,
    _pollTimer: null,
    _navTimer: null,
    _started: false,

    _lastNode: null,
    _lastText: null,
    _lastChangeAt: 0,
    _firstChangeAt: 0,
    _changeCount: 0,
    _notified: false,
    _sawGeneration: false,
    _generationInactiveSince: 0,
    _generationActive: false,
    _lastPathname: location.pathname,

    _notifiedErrors: new WeakMap(),
    _notifiedContinue: new WeakSet(),
    _lastNotifyAt: {},

    start() {
      if (this._started) return;
      this._started = true;

      const main = document.querySelector("main") || document.body;
      this._observer = new MutationObserver(() => this._check());
      this._observer.observe(main, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["aria-label", "title", "data-testid", "disabled", "class"],
      });

      this._pollTimer = setInterval(() => this._check(), POLL_INTERVAL_MS);
      this._navTimer = setInterval(() => this._checkNavigation(), 500);

      console.log("[DS-Watcher] ChatStateWatcher started (time-based completion detection)");
      log("initial msgs:", document.querySelectorAll("div.ds-message").length);
    },

    setDebug(on) {
      _debug = !!on;
      console.log("[DS-Watcher] debug", _debug ? "ON" : "OFF");
      return _debug;
    },

    status() {
      const msgs = document.querySelectorAll("div.ds-message");
      const lastText = msgs.length ? (msgs[msgs.length - 1].textContent || "") : "";
      return {
        debug: _debug,
        messages: msgs.length,
        lastTextLen: lastText.length,
        hash: lastText.length + "::" + lastText.slice(-80),
        changeCount: this._changeCount,
        stableCount: this._lastChangeAt ? Math.floor((Date.now() - this._lastChangeAt) / POLL_INTERVAL_MS) : 0,
        notified: this._notified,
        lastChangeAgoMs: this._lastChangeAt ? Date.now() - this._lastChangeAt : null,
        firstChangeAgoMs: this._firstChangeAt ? Date.now() - this._firstChangeAt : null,
        generationActive: this._generationActive,
        sawGeneration: this._sawGeneration,
        hidden: document.hidden,
        hasFocus: document.hasFocus(),
        notifications: DS.Notifications ? DS.Notifications.getDiagnostics() : null,
      };
    },

    debugDom() {
      const sels = [
        "div.ds-message",
        "div._63c77b1",
        "[data-message-id]",
        "[data-virtual-list-item-key]",
        'button[aria-label*="stop" i]',
        'button[title*="stop" i]',
        'button[data-testid*="stop" i]',
      ];
      const counts = {};
      for (const s of sels) {
        try { counts[s] = document.querySelectorAll(s).length; }
        catch (_) { counts[s] = "err"; }
      }
      console.log("[DS-Watcher] DOM counts:", counts);
      const msgs = document.querySelectorAll("div.ds-message");
      if (msgs.length) {
        const last = msgs[msgs.length - 1];
        console.log("[DS-Watcher] last .ds-message:", {
          cls: String(last.className).slice(0, 120),
          textLen: (last.textContent || "").length,
          tail: (last.textContent || "").slice(-120),
          generationIndicator: hasGenerationIndicator(),
        });
      }
      return counts;
    },

    forceNotify(type, detail) {
      this._lastNotifyAt[type] = 0;
      log("forceNotify(" + type + ") — bypassing throttle and focus gate");
      const chat = DS.Notifications.chatTitle();
      const payloads = {
        finish: { type: "finish", title: "Response ready", body: chat, priority: 0, tag: "finish" },
        continue: { type: "continue", title: "Continue available", body: chat, priority: 1, tag: "continue" },
        error: { type: "error", title: "Error", body: chat + (detail ? " - " + detail.slice(0, 150) : ""), priority: 2, tag: "error", requireInteraction: true },
        ratelimit: { type: "ratelimit", title: "Rate limited", body: chat + (detail ? " - " + detail.slice(0, 150) : ""), priority: 2, tag: "ratelimit", requireInteraction: true },
      };
      const p = payloads[type] || { title: type, body: chat };
      DS.Notifications.notify(Object.assign({}, p, { bypassFocus: true }));
      return p;
    },

    _checkNavigation() {
      if (location.pathname !== this._lastPathname) {
        this._lastPathname = location.pathname;
        this._reset();
      }
    },

    _reset() {
      if (this._lastNode || this._lastText !== null) log("reset (path or empty)");
      this._lastNode = null;
      this._lastText = null;
      this._lastChangeAt = 0;
      this._firstChangeAt = 0;
      this._changeCount = 0;
      this._notified = false;
      this._sawGeneration = false;
      this._generationInactiveSince = 0;
      this._generationActive = false;
    },

    _check() {
      this._checkStreaming();
      this._checkError();
      this._checkContinue();
    },

    _checkStreaming() {
      const now = Date.now();
      const thinking = hasThinkingIndicator();
      const active = hasGenerationIndicator() || thinking;
      const wasGenerationActive = this._generationActive;
      this._generationActive = active;
      // Fire on every edge so the thinking-only indicator stops the moment
      // reasoning ends and the answer starts streaming.
      if (wasGenerationActive !== active || this._lastThinking !== thinking) {
        this._lastThinking = thinking;
        try {
          window.dispatchEvent(new CustomEvent("ds:generation-state", {
            detail: { active, thinking },
          }));
        } catch (_) {}
      }
      if (active && this._notified && !wasGenerationActive) {
        // A deliberate Continue/retry can reuse the same assistant message
        // node. Treat a new generation edge as a new response segment.
        this._notified = false;
        this._lastChangeAt = 0;
        this._firstChangeAt = 0;
        this._changeCount = 0;
      }
      if (active) {
        this._sawGeneration = true;
        this._generationInactiveSince = 0;
      } else if (this._sawGeneration && !this._generationInactiveSince) {
        this._generationInactiveSince = now;
      }

      const msgs = document.querySelectorAll("div.ds-message");
      if (!msgs.length) {
        this._reset();
        return;
      }

      const last = msgs[msgs.length - 1];
      const text = last.textContent || "";

      // A new message node establishes a baseline but does not itself count as
      // streamed content. This avoids treating the user's just-sent prompt as
      // a completed assistant response during request startup.
      if (last !== this._lastNode) {
        this._lastNode = last;
        this._lastText = text;
        this._lastChangeAt = 0;
        this._firstChangeAt = 0;
        this._changeCount = 0;
        this._notified = false;
        this._sawGeneration = active;
        this._generationInactiveSince = 0;
        log("new last message node; baseline textLen=" + text.length + ", generation=" + active);
        return;
      }

      // Compare the complete text, not just length + tail, so edits to an
      // earlier paragraph cannot be mistaken for a stable response.
      if (text !== this._lastText) {
        this._lastText = text;
        this._lastChangeAt = now;
        if (!this._firstChangeAt) this._firstChangeAt = now;
        this._changeCount++;
        log("response text changed (#" + this._changeCount + ", len=" + text.length + ")");
        return;
      }

      if (!this._changeCount || this._notified || !this._lastChangeAt) return;
      const textIdleMs = now - this._lastChangeAt;
      const responseAgeMs = now - this._firstChangeAt;
      if (responseAgeMs < MIN_RESPONSE_AGE_MS) return;

      // If DeepSeek exposes its Stop/Cancel generation control, never notify
      // while it remains visible, even if text pauses during long reasoning.
      if (active) return;

      if (this._sawGeneration) {
        const inactiveMs = this._generationInactiveSince
          ? now - this._generationInactiveSince
          : 0;
        if (textIdleMs < TEXT_SETTLE_MS || inactiveMs < GENERATION_STOP_GRACE_MS) return;
      } else {
        // Conservative fallback for UI builds whose stop button has no stable
        // accessibility attributes. This is time-based, so DOM mutation bursts
        // cannot accelerate it; the longer timeout reduces mid-thinking alerts.
        if (textIdleMs < FALLBACK_SETTLE_MS) return;
      }

      this._notified = true;
      log("response finished: textIdleMs=" + textIdleMs + ", generationObserved=" + this._sawGeneration);
      this._fire("finish");
    },

    _checkError() {
      const els = document.querySelectorAll(ERROR_BAR_SEL);
      const seenTexts = new Set();
      for (const el of els) {
        if (el.closest && el.closest(".ds-extension-ui, .ds-apply-panel, .ds-composer-banner")) continue;
        const text = (el.textContent || "").trim();
        if (!text || text.length > 300 || seenTexts.has(text)) {
          if (text) seenTexts.add(text);
          continue;
        }
        if (this._notifiedErrors.get(el) === text) continue;
        // Store the latest text, not just the first element seen. DeepSeek
        // can reuse one DOM node for a new error message after a retry.
        this._notifiedErrors.set(el, text);
        if (!ERROR_TEXT_RE.test(text)) {
          seenTexts.add(text);
          continue;
        }
        seenTexts.add(text);
        const isRateLimit = RATE_LIMIT_RE.test(text);
        this._fire(isRateLimit ? "ratelimit" : "error", text);
      }
    },

    _checkContinue() {
      const buttons = document.querySelectorAll("button, [role='button'], .ds-button");
      for (const btn of buttons) {
        if (this._notifiedContinue.has(btn)) continue;
        const text = (btn.textContent || "").trim();
        if (!CONTINUE_RE.test(text) || !isVisible(btn)) continue;
        this._notifiedContinue.add(btn);
        this._fire("continue");
        break;
      }
    },

    _throttled(type) {
      const now = Date.now();
      const last = this._lastNotifyAt[type] || 0;
      if (now - last < THROTTLE_MS) {
        log("_fire(" + type + ") — throttled (" + (now - last) + "ms < " + THROTTLE_MS + "ms)");
        return true;
      }
      this._lastNotifyAt[type] = now;
      return false;
    },

    _fire(type, detail) {
      if (this._throttled(type)) return;
      const chat = DS.Notifications.chatTitle();
      const payloads = {
        finish: { type: "finish", title: "Response ready", body: chat, priority: 0, tag: "finish" },
        continue: { type: "continue", title: "Continue available", body: chat, priority: 1, tag: "continue" },
        error: { type: "error", title: "Error", body: chat + (detail ? " - " + detail.slice(0, 150) : ""), priority: 2, tag: "error", requireInteraction: true },
        ratelimit: { type: "ratelimit", title: "Rate limited", body: chat + (detail ? " - " + detail.slice(0, 150) : ""), priority: 2, tag: "ratelimit", requireInteraction: true },
      };
      const p = payloads[type];
      if (!p) return;
      log("_fire(" + type + ") → notify", p);
      DS.Notifications.notify(p);
    },

    debug() {
      const msgs = document.querySelectorAll("div.ds-message");
      const errors = document.querySelectorAll(ERROR_BAR_SEL);
      const continueBtns = [];
      document.querySelectorAll("button, [role='button'], .ds-button").forEach((b) => {
        const t = (b.textContent || "").trim();
        if (CONTINUE_RE.test(t) && isVisible(b)) continueBtns.push(b);
      });
      const info = {
        messages: msgs.length,
        lastTextLen: msgs.length ? (msgs[msgs.length - 1].textContent || "").length : 0,
        changeCount: this._changeCount,
        lastChangeAgoMs: this._lastChangeAt ? Date.now() - this._lastChangeAt : null,
        firstChangeAgoMs: this._firstChangeAt ? Date.now() - this._firstChangeAt : null,
        sawGeneration: this._sawGeneration,
        generationActive: this._generationActive,
        notified: this._notified,
        errors: errors.length,
        continueBtns: continueBtns.length,
        notifications: DS.Notifications.getDiagnostics(),
      };
      console.log("[DS-Watcher] debug", info);
      return info;
    },

    testFire(type, detail) {
      this._lastNotifyAt[type] = 0;
      this._fire(type, detail);
      return type;
    },
  };

  DS.ChatStateWatcher = ChatStateWatcher;

  // Failsafe: if content.js never calls start(), auto-start once <main> exists.
  if (!ChatStateWatcher._started) {
    let waited = 0;
    const poller = setInterval(() => {
      waited += 500;
      if (ChatStateWatcher._started) {
        clearInterval(poller);
        return;
      }
      if (waited > 15000) {
        clearInterval(poller);
        return;
      }
      if (document.querySelector("main")) {
        clearInterval(poller);
        console.log("[DS-Watcher] auto-starting (content.js boot() call missing)");
        try { ChatStateWatcher.start(); }
        catch (err) { console.warn("[DS-Watcher] auto-start failed:", err); }
      }
    }, 500);
  }
})();
