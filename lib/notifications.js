(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  let enabled = true;

  let _debug = true;
  function nlog(...args) {
    if (_debug) console.log("[DS-Notify]", ...args);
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

  const Notifications = {
    init() {
      // With the `notifications` extension permission, chrome.notifications
      // requires no user-facing prompt. This hook exists so we can later
      // add probing / telemetry without touching call sites.
      if (!canUseChromeNotifications() && typeof Notification !== "undefined") {
        if (Notification.permission === "default") {
          try {
            Notification.requestPermission().catch(() => {});
          } catch (_) {}
        }
      }
    },

    isEnabled() {
      return enabled;
    },

    // Programmatic kill-switch (e.g. for debugging or a future settings UI).
    setEnabled(v) {
      enabled = !!v;
    },

    setDebug(on) {
      _debug = !!on;
      return _debug;
    },

    /**
     * Fire a notification.
     * By default, only fires when the tab is hidden or unfocused, to avoid
     * spamming the user while they watch the stream. Callers can pass
     * { bypassFocus: true } to skip that check (used by /force-finish).
     *
     * @param {{title?: string, body?: string, priority?: number, bypassFocus?: boolean}} opts
     */
    notify(opts) {
      if (!enabled) {
        nlog("skip: disabled via setEnabled(false)");
        return;
      }
      const bypassFocus = !!(opts && opts.bypassFocus);
      if (!bypassFocus && !document.hidden && document.hasFocus()) {
        nlog(
          "skip: focus-gated (hidden=" +
            document.hidden +
            ", hasFocus=" +
            document.hasFocus() +
            "). Switch tab or use forceNotify()."
        );
        return;
      }

      const title = opts && opts.title ? opts.title : "Notification";
      const body = opts && opts.body ? opts.body : "";
      const priority =
        opts && typeof opts.priority === "number" ? opts.priority : 0;
      nlog("sending", { title, body, priority, bypassFocus });

      if (canUseChromeNotifications()) {
        try {
          chrome.runtime.sendMessage(
            { type: "ds-notify", title, body, priority },
            (res) => {
              const err = chrome.runtime.lastError;
              if (err) {
                console.warn("[DS-Notify] sendMessage error:", err.message);
                return;
              }
              if (res && !res.ok) {
                console.warn("[DS-Notify] SW returned error:", res.error);
              } else {
                nlog("SW OK id=" + (res && res.id));
              }
            }
          );
          return;
        } catch (_) {
          // fall through to Web Notifications
        }
      }

      // Fallback: Web Notifications (requires granted permission).
      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        try {
          const n = new Notification("DeepSeek \u2014 " + title, {
            body,
            tag: "ds-" + Date.now(),
          });
          n.onclick = () => {
            window.focus();
            n.close();
          };
        } catch (_) {}
      }
    },

    /**
     * Fire a notification immediately, bypassing the focus gate.
     * Returns a Promise<{ ok, id?, error? }> so the caller can report the
     * real outcome (used by /notify-test).
     */
    test(title, body) {
      const t = title || "Test notification";
      const b = body || "If you can see this, notifications are working.";
      return new Promise((resolve) => {
        if (canUseChromeNotifications()) {
          try {
            chrome.runtime.sendMessage(
              { type: "ds-notify", title: t, body: b, priority: 1 },
              (res) => {
                const err = chrome.runtime.lastError;
                if (err) {
                  resolve({
                    ok: false,
                    error: err.message || "sendMessage failed.",
                  });
                  return;
                }
                resolve(
                  res || { ok: false, error: "No response from background." }
                );
              }
            );
            return;
          } catch (err) {
            resolve({
              ok: false,
              error: String(err && err.message ? err.message : err),
            });
            return;
          }
        }
        if (
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          try {
            new Notification("DeepSeek \u2014 " + t, { body: b });
            resolve({ ok: true, via: "web" });
          } catch (err) {
            resolve({
              ok: false,
              error: String(err && err.message ? err.message : err),
            });
          }
          return;
        }
        resolve({
          ok: false,
          error:
            "No notification path available " +
            "(chrome.notifications missing and Web permission not granted).",
        });
      });
    },

    chatTitle,

    getDiagnostics() {
      return {
        enabled,
        chromeNotifications: canUseChromeNotifications(),
        webNotifications: typeof Notification !== "undefined",
        webPermission:
          typeof Notification !== "undefined"
            ? Notification.permission
            : "n/a",
        debug: _debug,
      };
    },
  };

  DS.Notifications = Notifications;
})();