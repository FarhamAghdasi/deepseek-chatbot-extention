/* Runs in the page's MAIN world at document_start to passively mirror
 * DeepSeek's own history_messages responses so the message rail knows all
 * turns in a virtualized chat immediately on load. Zero extra requests. */
(function () {
  "use strict";
  if (window.__dsRailHistoryHookInstalled) return;
  window.__dsRailHistoryHookInstalled = true;

  function extractPrompt(msg) {
    if (!msg || typeof msg !== "object") return "";
    if (typeof msg.content === "string" && msg.content.trim()) return msg.content;
    if (Array.isArray(msg.fragments)) {
      const parts = [];
      for (const f of msg.fragments) {
        if (!f || typeof f !== "object") continue;
        if (f.type === "REQUEST" && typeof f.content === "string") parts.push(f.content);
        else if (typeof f.content === "string" && !/think|response/i.test(String(f.type || ""))) {
          parts.push(f.content);
        }
      }
      if (parts.length) return parts.join(" ");
    }
    return "";
  }

  function extractChatId(url) {
    const m = String(url || "").match(/chat_session_id=([a-zA-Z0-9-]+)/);
    if (m) return m[1];
    const p = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
    return p ? p[1] : "";
  }

  function findMessageArray(json) {
    if (!json || typeof json !== "object") return null;
    if (Array.isArray(json.data && json.data.biz_data && json.data.biz_data.chat_messages)) {
      return json.data.biz_data.chat_messages;
    }
    if (Array.isArray(json.data && json.data.chat_messages)) {
      return json.data.chat_messages;
    }
    if (Array.isArray(json.chat_messages)) {
      return json.chat_messages;
    }
    return null;
  }

  const pendingByChat = new Map();

  function emitFromJson(url, json) {
    try {
      const rawMessages = findMessageArray(json);
      if (!rawMessages || !rawMessages.length) return;
      const chatId =
        extractChatId(url) ||
        (json.data && json.data.biz_data && json.data.biz_data.chat_session && json.data.biz_data.chat_session.id) ||
        "";
      if (!chatId) return;

      const userTurns = [];
      for (const msg of rawMessages) {
        const role = String((msg && msg.role) || "").toLowerCase();
        if (role !== "user") continue;
        const prompt = extractPrompt(msg).replace(/\s+/g, " ").trim();
        if (!prompt) continue;
        const id = msg.message_id != null ? String(msg.message_id) : (msg.id != null ? String(msg.id) : "");
        userTurns.push({ id, prompt });
      }
      if (!userTurns.length) return;

      if (userTurns.every((t) => /^\d+$/.test(t.id))) {
        userTurns.sort((a, b) => Number(a.id) - Number(b.id));
      }

      const payload = {
        __dsRailHistory: true,
        chatId: String(chatId),
        turns: userTurns,
      };
      if (!pendingByChat.has(payload.chatId)) pendingByChat.set(payload.chatId, []);
      pendingByChat.get(payload.chatId).push(payload);
      window.postMessage(payload, "*");
    } catch (_) {}
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.__dsRailHistoryReady !== true) return;
    pendingByChat.forEach((list) => {
      list.forEach((payload) => {
        try { window.postMessage(payload, "*"); } catch (_) {}
      });
    });
  });

  const origFetch = window.fetch;
  if (typeof origFetch !== "function") return;

  window.fetch = function (...args) {
    const req = args[0];
    const url = typeof req === "string" ? req : (req && req.url) || "";
    const promise = origFetch.apply(this, args);
    if (/\/chat\/history_messages(?:\?|$)/i.test(url)) {
      promise
        .then((res) => {
          if (!res || !res.ok || typeof res.clone !== "function") return;
          res
            .clone()
            .json()
            .then((json) => emitFromJson(url, json))
            .catch(() => {});
        })
        .catch(() => {});
    }
    return promise;
  };
})();
