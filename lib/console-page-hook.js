/* Runs in the page's MAIN world so page-owned console calls can be observed. */
(function () {
  "use strict";
  if (window.__dsPageConsoleHookInstalled) return;
  window.__dsPageConsoleHookInstalled = true;

  function stringify(value) {
    if (value instanceof Error) return value.stack || (value.name + ": " + value.message);
    if (typeof value === "string") return value;
    try {
      const result = JSON.stringify(value, (_key, item) => {
        if (item instanceof Error) return { name: item.name, message: item.message, stack: item.stack };
        return item;
      }, 2);
      return result === undefined ? String(value) : result;
    } catch (_) {
      try { return String(value); } catch (_) { return "[unprintable value]"; }
    }
  }

  function report(source, message, location, stack, severity) {
    try {
      window.postMessage({
        __dsConsoleMonitor: true,
        source,
        message: String(message || "Unknown error"),
        location: String(location || ""),
        stack: String(stack || ""),
        severity: severity || (source === "window.warning" ? "warning" : "error"),
      }, "*");
    } catch (_) {}
  }

  function resourceDetails(target) {
    if (!target || target === window || !target.tagName) return null;
    const tag = String(target.tagName).toUpperCase();
    const resourceTags = new Set(["SCRIPT", "LINK", "IMG", "IFRAME", "VIDEO", "AUDIO", "SOURCE", "TRACK", "OBJECT", "EMBED"]);
    if (!resourceTags.has(tag)) return null;
    const url = target.currentSrc || target.src || target.href || target.data || "";
    const id = target.id ? "#" + target.id : "";
    return { tag, url: String(url || ""), id };
  }

  window.addEventListener("error", function (event) {
    // Resource load errors are Event objects (not ErrorEvents). Their useful
    // URL lives on event.target, while event.message/filename are usually blank.
    const resource = resourceDetails(event.target);
    if (resource) {
      const location = resource.url || (resource.tag.toLowerCase() + resource.id);
      report(
        "resource.error",
        resource.tag + " resource failed to load" + (resource.url ? ": " + resource.url : resource.id ? " (" + resource.id + ")" : "."),
        location,
        "",
        "error"
      );
      return;
    }

    const error = event.error;
    const location = event.filename
      ? event.filename + (event.lineno ? ":" + event.lineno : "") + (event.colno ? ":" + event.colno : "")
      : "";
    const message = event.message || (error && error.message) || "";

    // Chromium reports this layout warning through the global error event,
    // although it is not a thrown JavaScript exception. Keep it visible but
    // identify it as a warning so it is not confused with a fatal script error.
    if (/ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i.test(message)) {
      report(
        "window.warning",
        message + "\nThis is a layout/resize warning, commonly non-fatal. Check whether it also occurs with this extension paused; the event alone does not identify which page script triggered it.",
        location,
        error && error.stack,
        "warning"
      );
      return;
    }

    const fallback = "Script error (details unavailable; browser security may hide the original source for cross-origin scripts).";
    report("window.error", message || (error && error.message) || fallback, location, error && error.stack, "error");
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    report("unhandledrejection", stringify(event.reason), "", event.reason instanceof Error ? event.reason.stack : "", "error");
  });

  const original = console.error;
  console.error = function (...args) {
    try {
      const stack = args.find((value) => value instanceof Error);
      report("console.error", args.map(stringify).join(" "), "", stack && stack.stack, "error");
    } catch (_) {}
    return original.apply(this, args);
  };
})();
