"use strict";

// MV3 service worker: bridges content-script messages to the native host.
// One-shot sendNativeMessage keeps the bridge stateless across SW restarts.

const HOST_NAME = "com.ds_mode.shell";
const notificationTargets = new Map();

if (chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener((id) => {
    const target = notificationTargets.get(id);
    if (!target) return;
    notificationTargets.delete(id);
    if (chrome.windows && target.windowId != null) {
      chrome.windows.update(target.windowId, { focused: true }, () => {
        void chrome.runtime.lastError;
      });
    }
    if (chrome.tabs && target.tabId != null) {
      chrome.tabs.update(target.tabId, { active: true }, () => {
        void chrome.runtime.lastError;
      });
    }
    chrome.notifications.clear(id, () => {
      void chrome.runtime.lastError;
    });
  });
}

if (chrome.notifications && chrome.notifications.onClosed) {
  chrome.notifications.onClosed.addListener((id) => {
    notificationTargets.delete(id);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  // Browser-level CSS injection. Called by UI modules (e.g. the workspace
  // picker) to guarantee their stylesheet is applied even when the manifest
  // content_scripts CSS is missing or the host page's CSP blocks <style>
  // tags created from a content script. chrome.scripting.insertCSS bypasses
  // page CSP entirely and is idempotent for the same file, so repeated
  // calls are safe.
  if (msg.type === "ds-inject-css") {
    const files = Array.isArray(msg.files) ? msg.files : [];
    if (files.length === 0) {
      sendResponse({ ok: false, error: "No files specified." });
      return;
    }
    if (!sender || !sender.tab || sender.tab.id == null) {
      sendResponse({ ok: false, error: "No sender tab." });
      return;
    }
    if (
      !chrome.scripting ||
      typeof chrome.scripting.insertCSS !== "function"
    ) {
      sendResponse({ ok: false, error: "chrome.scripting unavailable." });
      return;
    }
    try {
      chrome.scripting
        .insertCSS({ target: { tabId: sender.tab.id }, files })
        .then(
          () => sendResponse({ ok: true }),
          (err) =>
            sendResponse({
              ok: false,
              error: String(err && err.message ? err.message : err),
            })
        );
    } catch (err) {
      sendResponse({
        ok: false,
        error: String(err && err.message ? err.message : err),
      });
    }
    return true;
  }

  if (msg.type === "ds-notify") {
    try {
      const tabId = sender && sender.tab ? sender.tab.id : null;
      const windowId = sender && sender.tab ? sender.tab.windowId : null;
      const safeTag = msg.tag ? String(msg.tag).replace(/[^a-z0-9_-]/gi, "").slice(0, 32) : "";
      const id = safeTag
        ? "ds-" + (tabId || 0) + "-" + safeTag
        : "ds-" + (tabId || 0) + "-" + Date.now();
      const createOpts = {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon/icon128.png"),
        title: "DeepSeek - " + (msg.title || "Notification"),
        message: msg.body || "",
        priority: typeof msg.priority === "number" ? msg.priority : 0,
        requireInteraction: !!msg.requireInteraction,
      };
      // Clear matching prior notification so replacing the same tag raises cleanly.
      const issue = () => {
        chrome.notifications.create(id, createOpts, () => {
          const err = chrome.runtime.lastError;
          if (err) {
            console.error(
              "[DS-Notify] chrome.notifications.create failed:",
              err.message
            );
            sendResponse({
              ok: false,
              id,
              error: err.message || "Notification create failed.",
            });
          } else {
            if (tabId != null) notificationTargets.set(id, { tabId, windowId });
            sendResponse({ ok: true, id });
          }
        });
      };
      if (safeTag) {
        chrome.notifications.clear(id, () => {
          void chrome.runtime.lastError;
          issue();
        });
      } else {
        issue();
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: String(err && err.message ? err.message : err),
      });
    }
    return true;
  }

  if (msg.type !== "ds-native") return;
  try {
    chrome.runtime.sendNativeMessage(HOST_NAME, msg.payload, (reply) => {
      if (chrome.runtime.lastError) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError.message || "Native messaging error.",
        });
        return;
      }
      sendResponse({ ok: true, reply: reply || null });
    });
  } catch (err) {
    sendResponse({
      ok: false,
      error: String(err && err.message ? err.message : err),
    });
  }
  return true; // keep sendResponse alive for the async reply
});