(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  // DeepSeek renders error banners inside these containers; the rate-limit
  // message ("Messages too frequent. Try again later.") lives in span._1ce76f5.
  const ERROR_BAR_SEL = "div._11d6b3a, span._1ce76f5";
  const RATE_LIMIT_RE = /too frequent|try again later|rate limit/i;
  const ERROR_TEXT_RE =
    /error|failed|cannot|unable|something went wrong|too frequent|try again later|rate limit/i;
  const CONTINUE_RE = /^\s*continue(\s+generating)?\s*$/i;

  // 3 stable polls at 800 ms ≈ 2.4 s of no DOM text change → "finished".
  const STABLE_THRESHOLD = 3;
  // Require at least 2 distinct text changes before treating a stable state
  // as "streaming completed". Prevents a false fire right after the user
  // sends a message (before the model starts responding).
  const MIN_CHANGES = 2;
  // Minimum gap between two notifications of the same kind (same tab).
  const THROTTLE_MS = 2000;

  let _debug = true;
  function log(...args) {
    if (_debug) console.log("[DS-Watcher]", ...args);
  }

  const ChatStateWatcher = {
    _observer: null,
    _pollTimer: null,
    _started: false,

    _lastHash: null,
    _stableCount: 0,
    _notified: false,
    _sawChange: false,
    _changeCount: 0,
    _lastPathname: location.pathname,

    _notifiedErrors: new WeakSet(),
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
      });

      this._pollTimer = setInterval(() => this._check(), 800);
      setInterval(() => this._checkNavigation(), 500);

      console.log("[DS-Watcher] ChatStateWatcher started (debug ON)");
      log("initial msgs:", document.querySelectorAll("div.ds-message").length);
    },

    setDebug(on) {
      _debug = !!on;
      console.log("[DS-Watcher] debug", _debug ? "ON" : "OFF");
      return _debug;
    },

    status() {
      const msgs = document.querySelectorAll("div.ds-message");
      return {
        debug: _debug,
        messages: msgs.length,
        lastTextLen: msgs.length
          ? (msgs[msgs.length - 1].textContent || "").length
          : 0,
        hash: this._lastHash,
        changeCount: this._changeCount,
        stableCount: this._stableCount,
        notified: this._notified,
        hidden: document.hidden,
        hasFocus: document.hasFocus(),
        notifications: DS.Notifications
          ? DS.Notifications.getDiagnostics()
          : null,
      };
    },

    debugDom() {
      const sels = [
        "div.ds-message",
        "div._63c77b1",
        "[data-message-id]",
        "[data-virtual-list-item-key]",
      ];
      const counts = {};
      for (const s of sels) {
        try {
          counts[s] = document.querySelectorAll(s).length;
        } catch (_) {
          counts[s] = "err";
        }
      }
      console.log("[DS-Watcher] DOM counts:", counts);
      const msgs = document.querySelectorAll("div.ds-message");
      if (msgs.length) {
        const last = msgs[msgs.length - 1];
        console.log("[DS-Watcher] last .ds-message:", {
          cls: String(last.className).slice(0, 120),
          textLen: (last.textContent || "").length,
          tail: (last.textContent || "").slice(-120),
        });
      }
      return counts;
    },

    // Fire a notification bypassing the throttle and focus gate.
    // Called by /force-finish.
    forceNotify(type, detail) {
      this._lastNotifyAt[type] = 0;
      log("forceNotify(" + type + ") — bypassing throttle and focus gate");
      const chat = DS.Notifications.chatTitle();
      const payloads = {
        finish: { title: "Response ready", body: chat, priority: 0 },
        continue: { title: "Continue available", body: chat, priority: 1 },
        error: {
          title: "Error",
          body: chat + (detail ? " \u2014 " + detail.slice(0, 150) : ""),
          priority: 2,
        },
        ratelimit: {
          title: "Rate limited",
          body: chat + (detail ? " \u2014 " + detail.slice(0, 150) : ""),
          priority: 2,
        },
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
      if (this._lastHash !== null) log("reset (path or empty)");
      this._lastHash = null;
      this._stableCount = 0;
      this._notified = false;
      this._sawChange = false;
      this._changeCount = 0;
    },

    _check() {
      this._checkStreaming();
      this._checkError();
      this._checkContinue();
    },

    _checkStreaming() {
      const msgs = document.querySelectorAll("div.ds-message");
      if (msgs.length === 0) {
        this._reset();
        return;
      }
      const last = msgs[msgs.length - 1];
      const text = last.textContent || "";
      const hash = text.length + "::" + text.slice(-80);

      // First observation after reset — record, don't count as change.
      if (this._lastHash === null) {
        this._lastHash = hash;
        this._stableCount = 0;
        this._notified = false;
        this._sawChange = false;
        this._changeCount = 0;
        log("init msgs=" + msgs.length + " textLen=" + text.length);
        return;
      }

      // Change detected — streaming is (still) happening.
      if (hash !== this._lastHash) {
        this._lastHash = hash;
        this._stableCount = 0;
        this._notified = false;
        this._sawChange = true;
        this._changeCount++;
        if (this._changeCount === 1) {
          log("change #1 detected — tracking streaming");
        } else if (this._changeCount % 5 === 0) {
          log("change #" + this._changeCount);
        }
        return;
      }

      // No change and we never saw a change — idle, nothing to do.
      if (this._changeCount === 0) return;

      this._stableCount++;
      if (
        this._stableCount >= STABLE_THRESHOLD &&
        !this._notified &&
        this._changeCount >= MIN_CHANGES
      ) {
        this._notified = true;
        log(
          "STABLE for " +
            this._stableCount +
            " polls after " +
            this._changeCount +
            " changes → FIRE finish"
        );
        this._changeCount = 0;
        this._fire("finish");
      } else if (
        this._stableCount >= STABLE_THRESHOLD &&
        this._changeCount < MIN_CHANGES
      ) {
        log(
          "stable but only " +
            this._changeCount +
            " change(s) (<" +
            MIN_CHANGES +
            ") — likely just a send, not a completion; skipping"
        );
        this._changeCount = 0;
      }
    },

    _checkError() {
      const els = document.querySelectorAll(ERROR_BAR_SEL);
      const seenTexts = new Set();
      for (const el of els) {
        if (this._notifiedErrors.has(el)) continue;
        const text = (el.textContent || "").trim();
        // Ignore empty / absurdly long text; don't add to the WeakSet so a
        // later text mutation can still trigger a fire.
        if (!text || text.length > 300 || seenTexts.has(text)) {
          if (text) seenTexts.add(text);
          continue;
        }
        if (!ERROR_TEXT_RE.test(text)) {
          seenTexts.add(text);
          continue;
        }
        seenTexts.add(text);
        this._notifiedErrors.add(el);
        const isRateLimit = RATE_LIMIT_RE.test(text);
        this._fire(isRateLimit ? "ratelimit" : "error", text);
      }
    },

    _checkContinue() {
      const buttons = document.querySelectorAll(
        "button, [role='button'], .ds-button"
      );
      for (const btn of buttons) {
        if (this._notifiedContinue.has(btn)) continue;
        const text = (btn.textContent || "").trim();
        if (!CONTINUE_RE.test(text)) continue;
        if (btn.offsetParent === null) continue;
        this._notifiedContinue.add(btn);
        this._fire("continue");
        break;
      }
    },

    _throttled(type) {
      const now = Date.now();
      const last = this._lastNotifyAt[type] || 0;
      if (now - last < THROTTLE_MS) {
        log(
          "_fire(" +
            type +
            ") — throttled (" +
            (now - last) +
            "ms < " +
            THROTTLE_MS +
            "ms)"
        );
        return true;
      }
      this._lastNotifyAt[type] = now;
      return false;
    },

    _fire(type, detail) {
      if (this._throttled(type)) return;
      const chat = DS.Notifications.chatTitle();
      const payloads = {
        finish: { title: "Response ready", body: chat, priority: 0 },
        continue: { title: "Continue available", body: chat, priority: 1 },
        error: {
          title: "Error",
          body: chat + (detail ? " \u2014 " + detail.slice(0, 150) : ""),
          priority: 2,
        },
        ratelimit: {
          title: "Rate limited",
          body: chat + (detail ? " \u2014 " + detail.slice(0, 150) : ""),
          priority: 2,
        },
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
      document
        .querySelectorAll("button, [role='button'], .ds-button")
        .forEach((b) => {
          const t = (b.textContent || "").trim();
          if (CONTINUE_RE.test(t) && b.offsetParent !== null) {
            continueBtns.push(b);
          }
        });
      const info = {
        messages: msgs.length,
        lastTextLen: msgs.length
          ? (msgs[msgs.length - 1].textContent || "").length
          : 0,
        changeCount: this._changeCount,
        stableCount: this._stableCount,
        sawChange: this._sawChange,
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

  // Failsafe: if content.js never calls start() (e.g. a patch was skipped),
  // auto-start once <main> exists. Idempotent — start() returns early if
  // already started.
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
        console.log(
          "[DS-Watcher] auto-starting (content.js boot() call missing)"
        );
        try {
          ChatStateWatcher.start();
        } catch (err) {
          console.warn("[DS-Watcher] auto-start failed:", err);
        }
      }
    }, 500);
  }
})();