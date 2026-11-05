"use strict";

// MV3 service worker: bridges content-script messages to the native host.
// One-shot sendNativeMessage keeps the bridge stateless across SW restarts.

const HOST_NAME = "com.ds_mode.shell";

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  // Install the diagnostics hook in the page's MAIN world. This avoids
  // website CSP restrictions and lets it observe console calls made by the
  // page rather than only calls made in the content script's isolated world.
  if (msg.type === "ds-install-console-hook") {
    if (!sender || !sender.tab || sender.tab.id == null) {
      sendResponse({ ok: false, error: "No sender tab." });
      return;
    }
    if (!chrome.scripting || typeof chrome.scripting.executeScript !== "function") {
      sendResponse({ ok: false, error: "chrome.scripting unavailable." });
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      world: "MAIN",
      files: ["lib/console-page-hook.js"],
    }).then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) })
    );
    return true;
  }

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
      const tabId = sender && sender.tab ? sender.tab.id : 0;
      const id = "ds-" + (tabId || 0) + "-" + Date.now();
      chrome.notifications.create(
        id,
        {
          type: "basic",
          iconUrl: chrome.runtime.getURL("icon/icon128.png"),
          title: "DeepSeek \u2014 " + (msg.title || "Notification"),
          message: msg.body || "",
          priority: typeof msg.priority === "number" ? msg.priority : 0,
        },
        () => {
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
            sendResponse({ ok: true, id });
          }
        }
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