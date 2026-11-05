/**
 * In-page console/error collector with copyable diagnostics.
 * Keeps the browser's original console behavior intact.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BUTTON_CLASS = "ds-console-errors-button";
  const MAX_ITEMS = 120;
  const entries = [];
  let panel = null;
  let listEl = null;
  let countEl = null;
  let previousFocus = null;
  let lastFingerprint = "";
  let lastFingerprintAt = 0;

  function stringify(value) {
    if (value instanceof Error) return value.stack || (value.name + ": " + value.message);
    if (typeof value === "string") return value;
    try {
      const json = JSON.stringify(value, (_key, item) => {
        if (item instanceof Error) return { name: item.name, message: item.message, stack: item.stack };
        return item;
      }, 2);
      return json === undefined ? String(value) : json;
    } catch (_) {
      try { return String(value); } catch (_) { return "[unprintable value]"; }
    }
  }

  function copy(text) {
    const content = String(text == null ? "" : text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(content).catch(() => fallbackCopy(content));
    }
    return Promise.resolve(fallbackCopy(content));
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) {}
    ta.remove();
    if (!ok) throw new Error("Clipboard permission is unavailable.");
  }

  function entryText(entry) {
    const when = new Date(entry.time).toLocaleTimeString();
    return "[" + when + "] [" + entry.source + "] " + entry.message +
      (entry.location ? "\nLocation: " + entry.location : "") +
      (entry.stack ? "\n" + entry.stack : "");
  }

  function syncButton(buttonOverride) {
    const button = buttonOverride || document.querySelector("." + BUTTON_CLASS);
    if (!button) return;
    const errorCount = entries.filter((entry) => entry.severity !== "warning").length;
    const warningCount = entries.length - errorCount;
    // Hide the toolbar control entirely while diagnostics are empty; warnings
    // count as diagnostics and keep the control available.
    button.hidden = entries.length === 0;
    const badge = button.querySelector(".ds-console-errors-button__count");
    if (badge) {
      badge.textContent = entries.length > 99 ? "99+" : String(entries.length);
      badge.hidden = entries.length === 0;
    }
    button.dataset.hasErrors = errorCount ? "true" : "false";
    button.dataset.hasWarnings = warningCount ? "true" : "false";
    button.title = errorCount
      ? "Console errors (" + errorCount + ") — open diagnostics"
      : warningCount
        ? "Console diagnostics — " + warningCount + (warningCount === 1 ? " warning" : " warnings")
        : "Console diagnostics — no errors captured";
  }

  function appendEntry(entry) {
    const message = String(entry.message || "Unknown error");
    const fingerprint = entry.source + "|" + message + "|" + String(entry.location || "");
    const now = Date.now();
    // The same exception is often reported through both console.error and the
    // global error event. Collapse that immediate duplicate without suppressing
    // repeated errors later in the session.
    if (fingerprint === lastFingerprint && now - lastFingerprintAt < 250) return;
    lastFingerprint = fingerprint;
    lastFingerprintAt = now;

    entries.push({ ...entry, severity: entry.severity || (entry.source === "window.warning" ? "warning" : "error"), message, time: now });
    while (entries.length > MAX_ITEMS) entries.shift();
    syncButton();
    if (panel) renderEntries();
  }

  function close() {
    if (!panel) return;
    panel.classList.remove("is-visible");
    const closing = panel;
    panel = null;
    listEl = null;
    countEl = null;
    window.removeEventListener("keydown", onKeyDown, true);
    setTimeout(() => closing.remove(), 180);
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
    previousFocus = null;
  }

  function onKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  function buildEntry(entry, index) {
    const item = document.createElement("article");
    item.className = "ds-console-errors__entry";
    item.dataset.severity = entry.severity === "warning" || entry.source === "window.warning" ? "warning" : "error";
    const top = document.createElement("div");
    top.className = "ds-console-errors__entry-top";
    const meta = document.createElement("div");
    meta.className = "ds-console-errors__meta";
    const type = document.createElement("span");
    type.className = "ds-console-errors__type";
    type.textContent = entry.severity === "warning" ? "WARNING · " + entry.source : entry.source;
    const time = document.createElement("time");
    time.textContent = new Date(entry.time).toLocaleTimeString();
    meta.append(type, time);
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "ds-console-errors__copy";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", async () => {
      try {
        await copy(entryText(entry));
        copyBtn.textContent = "Copied";
        setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "Copy"; }, 1100);
      } catch (_) {
        copyBtn.textContent = "Copy failed";
        setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "Copy"; }, 1500);
      }
    });
    top.append(meta, copyBtn);
    const message = document.createElement("pre");
    message.className = "ds-console-errors__message";
    message.textContent = entry.message +
      (entry.location ? "\n\nLocation: " + entry.location : "") +
      (entry.stack ? "\n\n" + entry.stack : "");
    item.dataset.index = String(index);
    item.append(top, message);
    return item;
  }

  function renderEntries() {
    if (!panel || !listEl) return;
    listEl.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement("div");
      empty.className = "ds-console-errors__empty";
      empty.textContent = "No console errors captured in this tab yet.";
      listEl.appendChild(empty);
    } else {
      entries.slice().reverse().forEach((entry, index) => listEl.appendChild(buildEntry(entry, entries.length - 1 - index)));
    }
    if (countEl) {
      const errorCount = entries.filter((entry) => entry.severity !== "warning").length;
      const warningCount = entries.length - errorCount;
      countEl.textContent = errorCount + (errorCount === 1 ? " error" : " errors") +
        (warningCount ? " · " + warningCount + (warningCount === 1 ? " warning" : " warnings") : "");
    }
    syncButton();
  }

  function open() {
    if (panel) { close(); return; }
    previousFocus = document.activeElement;
    panel = document.createElement("div");
    panel.className = "ds-console-errors-overlay";
    panel.setAttribute("role", "presentation");
    const dialog = document.createElement("section");
    dialog.className = "ds-console-errors-panel";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Console error diagnostics");

    const header = document.createElement("header");
    header.className = "ds-console-errors__header";
    const titleWrap = document.createElement("div");
    titleWrap.className = "ds-console-errors__title-wrap";
    const title = document.createElement("h2");
    title.textContent = "Console diagnostics";
    const subtitle = document.createElement("p");
    subtitle.textContent = "Capture, copy, and share browser errors to debug the extension.";
    titleWrap.append(title, subtitle);
    const actions = document.createElement("div");
    actions.className = "ds-console-errors__actions";
    const copyAll = document.createElement("button");
    copyAll.type = "button";
    copyAll.className = "ds-console-errors__action ds-console-errors__action--primary";
    copyAll.textContent = "Copy all";
    copyAll.addEventListener("click", async () => {
      try {
        await copy(entries.map(entryText).join("\n\n"));
        copyAll.textContent = "Copied";
        setTimeout(() => { if (copyAll.isConnected) copyAll.textContent = "Copy all"; }, 1200);
      } catch (_) {
        copyAll.textContent = "Copy failed";
        setTimeout(() => { if (copyAll.isConnected) copyAll.textContent = "Copy all"; }, 1500);
      }
    });
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "ds-console-errors__action";
    clear.textContent = "Clear";
    clear.addEventListener("click", () => { entries.splice(0); renderEntries(); });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ds-console-errors__close";
    closeBtn.textContent = "×";
    closeBtn.title = "Close diagnostics";
    closeBtn.setAttribute("aria-label", "Close diagnostics");
    closeBtn.addEventListener("click", close);
    actions.append(copyAll, clear, closeBtn);
    header.append(titleWrap, actions);

    const summary = document.createElement("div");
    summary.className = "ds-console-errors__summary";
    const count = document.createElement("span");
    countEl = count;
    summary.appendChild(count);
    const list = document.createElement("div");
    list.className = "ds-console-errors__list";
    listEl = list;
    dialog.append(header, summary, list);
    panel.appendChild(dialog);
    panel.addEventListener("mousedown", (event) => { if (event.target === panel) close(); });
    document.body.appendChild(panel);
    requestAnimationFrame(() => { if (panel) panel.classList.add("is-visible"); });
    window.addEventListener("keydown", onKeyDown, true);
    renderEntries();
    closeBtn.focus();
  }

  function createButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON_CLASS;
    button.innerHTML = '<span class="ds-console-errors-button__icon" aria-hidden="true">⚠</span><span class="ds-toolbar-label ds-console-errors-button__label">Errors</span><span class="ds-console-errors-button__count" hidden></span>';
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      open();
    });
    syncButton(button);
    return button;
  }

  function injectMainWorldHook() {
    try {
      if (window.__dsPageConsoleHookRequested) return;
      window.__dsPageConsoleHookRequested = true;
      const runtime = typeof chrome !== "undefined" && chrome.runtime;
      if (!runtime || typeof runtime.sendMessage !== "function") return;
      runtime.sendMessage({ type: "ds-install-console-hook" }, (result) => {
        const lastError = runtime.lastError;
        if (!lastError && result && result.ok) return;
        // Compatibility fallback for builds where MAIN-world injection is
        // unavailable. The resource is web-accessible in manifest.json.
        try {
          const script = document.createElement("script");
          script.src = runtime.getURL("lib/console-page-hook.js");
          script.async = false;
          script.onload = () => script.remove();
          script.onerror = () => script.remove();
          (document.documentElement || document.head || document.body).appendChild(script);
        } catch (_) {}
      });
    } catch (_) {}
  }

  function installHooks() {
    if (window.__dsConsoleMonitorInstalled) return;
    window.__dsConsoleMonitorInstalled = true;

    // The main-world bridge sees console calls made by DeepSeek itself; this
    // listener receives only its structured diagnostics, not arbitrary events.
    window.addEventListener("message", (event) => {
      if (event.source !== window || !event.data || event.data.__dsConsoleMonitor !== true) return;
      appendEntry({
        source: event.data.source || "page",
        message: event.data.message || "Unknown error",
        location: event.data.location || "",
        stack: event.data.stack || "",
        severity: event.data.severity || (event.data.source === "window.warning" ? "warning" : "error"),
      });
    });

    // Keep a direct hook for exceptions thrown by code that runs in the
    // extension's isolated world as well.
    const original = console.error;
    console.error = function (...args) {
      try {
        appendEntry({ source: "extension.console.error", message: args.map(stringify).join(" "), location: "", stack: args.find((v) => v instanceof Error)?.stack || "" });
      } catch (_) {}
      return original.apply(this, args);
    };
    injectMainWorldHook();
  }

  installHooks();
  DS.ConsoleMonitor = { BUTTON_CLASS, createButton, open, close, entries };
})();
