(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const CONFIG_KEY = "ds_mode_notifications_cfg";
  const MAX_HISTORY = 10;
  const DEFAULT_CONFIG = Object.freeze({
    enabled: true,
    finish: true,
    continue: true,
    error: true,
    notifyWhenFocused: false,
    inPageToast: true,
  });

  function readConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return Object.assign({}, DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      return {
        enabled: parsed.enabled !== false,
        finish: parsed.finish !== false,
        continue: parsed.continue !== false,
        error: parsed.error !== false,
        notifyWhenFocused: !!parsed.notifyWhenFocused,
        inPageToast: parsed.inPageToast !== false,
      };
    } catch (_) {
      return Object.assign({}, DEFAULT_CONFIG);
    }
  }

  let config = readConfig();
  let history = [];
  let _debug = false;

  function nlog(...args) {
    if (_debug) console.log("[DS-Notify]", ...args);
  }

  function persistConfig() {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch (_) {}
    try {
      window.dispatchEvent(
        new CustomEvent("ds:notifications-config-change", { detail: Object.assign({}, config) })
      );
    } catch (_) {}
  }

  function recordHistory(entry) {
    history.unshift(Object.assign({ at: Date.now() }, entry));
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    try {
      window.dispatchEvent(new CustomEvent("ds:notifications-history-change"));
    } catch (_) {}
  }

  // Strip the "- DeepSeek" suffix the tab title carries.
  function chatTitle() {
    const t = (document.title || "").trim();
    return (
      t.replace(/\s*[-\u2013|]\s*DeepSeek\s*$/i, "").trim() || "DeepSeek"
    );
  }

  function canUseChromeNotifications() {
    return !!(window.chrome && chrome.runtime && chrome.runtime.sendMessage);
  }

  function isEventEnabled(type) {
    if (!config.enabled) return false;
    if (!type) return true;
    const key = type === "ratelimit" ? "error" : String(type);
    if (key in DEFAULT_CONFIG) return !!config[key];
    return true;
  }

  function showToastFallback(title, body, isError) {
    if (!config.inPageToast) return;
    if (DS.ApplyPanel && typeof DS.ApplyPanel.toast === "function") {
      DS.ApplyPanel.toast(title + (body ? ": " + body : ""), !!isError);
    }
  }

  window.addEventListener("storage", (event) => {
    if (event.key === CONFIG_KEY) {
      config = readConfig();
      try {
        window.dispatchEvent(
          new CustomEvent("ds:notifications-config-change", { detail: Object.assign({}, config) })
        );
      } catch (_) {}
    }
  });

  const Notifications = {
    CONFIG_KEY,
    DEFAULT_CONFIG,

    init() {
      config = readConfig();
      if (!canUseChromeNotifications() && typeof Notification !== "undefined") {
        if (Notification.permission === "default") {
          try {
            Notification.requestPermission().catch(() => {});
          } catch (_) {}
        }
      }
    },

    getConfig() {
      return Object.assign({}, config);
    },

    setConfig(partial) {
      if (!partial || typeof partial !== "object") return this.getConfig();
      config = {
        enabled: "enabled" in partial ? !!partial.enabled : config.enabled,
        finish: "finish" in partial ? !!partial.finish : config.finish,
        continue: "continue" in partial ? !!partial.continue : config.continue,
        error: "error" in partial ? !!partial.error : config.error,
        notifyWhenFocused: "notifyWhenFocused" in partial ? !!partial.notifyWhenFocused : config.notifyWhenFocused,
        inPageToast: "inPageToast" in partial ? !!partial.inPageToast : config.inPageToast,
      };
      persistConfig();
      return this.getConfig();
    },

    isEnabled() {
      return !!config.enabled;
    },

    isEventEnabled,

    setEnabled(v) {
      this.setConfig({ enabled: !!v });
    },

    setDebug(on) {
      _debug = !!on;
      return _debug;
    },

    getHistory() {
      return history.slice();
    },

    clearHistory() {
      history = [];
      try {
        window.dispatchEvent(new CustomEvent("ds:notifications-history-change"));
      } catch (_) {}
    },

    /**
     * Fire a notification.
     * By default, only fires when the tab is hidden or unfocused unless
     * `notifyWhenFocused` is enabled or `bypassFocus: true` is passed.
     *
     * @param {{type?: string, title?: string, body?: string, priority?: number, bypassFocus?: boolean, tag?: string, requireInteraction?: boolean}} opts
     */
    notify(opts) {
      const type = opts && opts.type ? String(opts.type) : "";
      const bypassFocus = !!(opts && opts.bypassFocus);
      if (!bypassFocus && !isEventEnabled(type)) {
        nlog("skip: disabled for type=" + type);
        return;
      }
      if (!bypassFocus && !config.notifyWhenFocused && !document.hidden && document.hasFocus()) {
        nlog(
          "skip: focus-gated (hidden=" +
            document.hidden +
            ", hasFocus=" +
            document.hasFocus() +
            ")"
        );
        return;
      }

      const title = opts && opts.title ? opts.title : "Notification";
      const body = opts && opts.body ? opts.body : "";
      const priority =
        opts && typeof opts.priority === "number" ? opts.priority : 0;
      const tag = (opts && opts.tag) || type || "";
      const requireInteraction = !!(opts && (opts.requireInteraction || priority >= 2));
      const isError = type === "error" || type === "ratelimit" || priority >= 2;
      nlog("sending", { type, title, body, priority, bypassFocus, tag });

      if (canUseChromeNotifications()) {
        try {
          chrome.runtime.sendMessage(
            { type: "ds-notify", title, body, priority, tag, requireInteraction },
            (res) => {
              const err = chrome.runtime.lastError;
              if (err) {
                console.warn("[DS-Notify] sendMessage error:", err.message);
                recordHistory({ type: type || "info", title, body, status: "fallback-toast", error: err.message });
                showToastFallback(title, body, isError);
                return;
              }
              if (res && !res.ok) {
                console.warn("[DS-Notify] SW returned error:", res.error);
                recordHistory({ type: type || "info", title, body, status: "fallback-toast", error: res.error });
                showToastFallback(title, body, isError);
              } else {
                nlog("SW OK id=" + (res && res.id));
                recordHistory({ type: type || "info", title, body, status: "sent", via: "chrome" });
              }
            }
          );
          return;
        } catch (_) {
          // fall through to Web Notifications / toast fallback
        }
      }

      // Fallback: Web Notifications (requires granted permission).
      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        try {
          const n = new Notification("DeepSeek - " + title, {
            body,
            tag: tag ? "ds-" + tag : "ds-" + Date.now(),
          });
          n.onclick = () => {
            window.focus();
            n.close();
          };
          recordHistory({ type: type || "info", title, body, status: "sent", via: "web" });
          return;
        } catch (_) {}
      }

      recordHistory({ type: type || "info", title, body, status: "fallback-toast" });
      showToastFallback(title, body, isError);
    },

    /**
     * Fire a notification immediately, bypassing focus and toggle gates.
     * Returns a Promise<{ ok, id?, via?, error? }>.
     */
    test(title, body) {
      const t = title || "Test notification";
      const b = body || "Notifications are working.";
      return new Promise((resolve) => {
        if (canUseChromeNotifications()) {
          try {
            chrome.runtime.sendMessage(
              { type: "ds-notify", title: t, body: b, priority: 1, tag: "test" },
              (res) => {
                const err = chrome.runtime.lastError;
                if (err) {
                  const out = { ok: false, error: err.message || "sendMessage failed." };
                  recordHistory({ type: "test", title: t, body: b, status: "error", error: out.error });
                  resolve(out);
                  return;
                }
                const out = res || { ok: false, error: "No response from background." };
                recordHistory({
                  type: "test",
                  title: t,
                  body: b,
                  status: out.ok ? "sent" : "error",
                  via: "chrome",
                  error: out.error,
                });
                resolve(out);
              }
            );
            return;
          } catch (err) {
            const out = { ok: false, error: String(err && err.message ? err.message : err) };
            recordHistory({ type: "test", title: t, body: b, status: "error", error: out.error });
            resolve(out);
            return;
          }
        }
        if (
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          try {
            new Notification("DeepSeek - " + t, { body: b, tag: "ds-test" });
            recordHistory({ type: "test", title: t, body: b, status: "sent", via: "web" });
            resolve({ ok: true, via: "web" });
          } catch (err) {
            const out = { ok: false, error: String(err && err.message ? err.message : err) };
            recordHistory({ type: "test", title: t, body: b, status: "error", error: out.error });
            resolve(out);
          }
          return;
        }
        const out = {
          ok: false,
          error:
            "No notification path available " +
            "(chrome.notifications missing and Web permission not granted).",
        };
        recordHistory({ type: "test", title: t, body: b, status: "error", error: out.error });
        resolve(out);
      });
    },

    chatTitle,

    getDiagnostics() {
      return {
        enabled: config.enabled,
        config: this.getConfig(),
        chromeNotifications: canUseChromeNotifications(),
        webNotifications: typeof Notification !== "undefined",
        webPermission:
          typeof Notification !== "undefined"
            ? Notification.permission
            : "n/a",
        historyCount: history.length,
        debug: _debug,
      };
    },
  };

  DS.Notifications = Notifications;
})();
