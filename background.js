"use strict";

// MV3 service worker: bridges content-script messages to the native host.
// One-shot sendNativeMessage keeps the bridge stateless across SW restarts.

const HOST_NAME = "com.ds_mode.shell";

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