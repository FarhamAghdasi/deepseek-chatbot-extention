/**
 * Chat context exporter. Scrapes the current conversation from the DOM and
 * writes it to a file in the requested format (markdown, plain text, JSON,
 * or HTML). Uses the attached workspace folder when available, otherwise
 * falls back to a browser download.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  // Canonical formats after normalization.
  const SUPPORTED = ["md", "txt", "json", "html"];

  // Aliases accepted on input and normalized to the canonical form.
  const EXT = {
    markdown: "md",
    text: "txt",
    htm: "html",
  };

  const MIME = {
    md: "text/markdown;charset=utf-8",
    txt: "text/plain;charset=utf-8",
    json: "application/json;charset=utf-8",
    html: "text/html;charset=utf-8",
  };

  function normalizeFormat(fmt) {
    let f = String(fmt == null ? "md" : fmt)
      .toLowerCase()
      .replace(/^\./, "");
    if (EXT[f]) f = EXT[f];
    return f;
  }

  function isFormat(s) {
    return SUPPORTED.includes(normalizeFormat(s));
  }

  // --- DOM scraping ------------------------------------------------------

  function findMessageNodes() {
    // Try increasingly broad selectors until one yields results. DeepSeek's
    // exact markup shifts between releases, so we probe a handful of
    // candidates and use the first that returns anything usable.
    const selectors = [
      "[data-message-id]",
      '[data-testid*="message"]',
      '[data-testid*="response"]',
      '[class*="message-item"]',
      '[class*="chat-message"]',
      '[class*="message_"][class*="user"], [class*="message_"][class*="assistant"]',
    ];
    const ownUi =
      ".ds-apply-panel, .ds-diff-view, .ds-command-palette, .ds-cmd-autocomplete, " +
      ".ds-skills-panel, .ds-composer-banner, .ds-shell-card, .ds-shell-settings";
    for (const sel of selectors) {
      try {
        const nodes = Array.from(document.querySelectorAll(sel)).filter(
          (n) => !n.closest(ownUi)
        );
        if (nodes.length > 0) return nodes;
      } catch (_) {
        /* invalid selector in this browser; skip */
      }
    }
    return [];
  }

  function detectRole(el, index) {
    const cls = String(el.className || "").toLowerCase();
    if (/\buser\b/.test(cls) && !/assistant/.test(cls)) return "user";
    if (/assistant|bot|\bai\b/.test(cls)) return "assistant";

    // Look for a role/author/sender data attribute.
    for (const attr of el.attributes || []) {
      const name = attr.name.toLowerCase();
      if (!/role|author|sender/.test(name)) continue;
      const v = String(attr.value || "").toLowerCase();
      if (v.includes("user")) return "user";
      if (v.includes("assistant") || v.includes("bot") || v.includes("ai")) {
        return "assistant";
      }
    }

    // Fallback: assume the conversation starts with the user and alternates.
    return index % 2 === 0 ? "user" : "assistant";
  }

  function cleanClone(el) {
    const clone = el.cloneNode(true);

    // Remove our own injected UI.
    clone
      .querySelectorAll(
        ".ds-apply-panel, .ds-diff-view, .ds-command-palette, .ds-cmd-autocomplete, " +
          ".ds-skills-panel, .ds-composer-banner, .ds-file-badge, .ds-diff-banner-group"
      )
      .forEach((n) => n.remove());

    // Re-show the original `pre` inside code blocks (hidden when a diff view
    // is displayed in its place), then drop DeepSeek's per-block banner so
    // the language chip and Copy buttons do not pollute the export.
    clone.querySelectorAll("pre").forEach((p) => {
      p.style.display = "";
    });
    clone.querySelectorAll(".md-code-block-banner").forEach((n) => n.remove());

    // Restore the [FILE: path] marker ahead of each tracked code block so
    // the exported text preserves which file the block belongs to.
    clone.querySelectorAll("div.md-code-block[data-ds-file-path]").forEach((block) => {
      const path = block.dataset.dsFilePath;
      if (!path) return;
      const marker = document.createElement("p");
      marker.textContent = "[FILE: " + path + "]";
      block.parentNode.insertBefore(marker, block);
    });

    return clone;
  }

  function extractText(el) {
    const clone = cleanClone(el);

    // innerText needs the element to be rendered to preserve line breaks
    // between block-level children. Attach the clone to an off-screen,
    // fully transparent holder so the browser computes layout, then drop it.
    const holder = document.createElement("div");
    holder.style.cssText =
      "position:absolute;left:-99999px;top:0;width:900px;opacity:0;pointer-events:none;";
    holder.appendChild(clone);
    document.body.appendChild(holder);

    let text = "";
    try {
      text = clone.innerText || clone.textContent || "";
    } finally {
      holder.remove();
    }

    return text.replace(/\n{3,}/g, "\n\n").trim();
  }

  // --- Formatters --------------------------------------------------------

  function fmtMarkdown(messages, meta) {
    const lines = [];
    lines.push("# Chat export");
    lines.push("");
    lines.push("- Exported: " + meta.exportedAt);
    if (meta.scope) lines.push("- Scope: " + meta.scope);
    if (meta.title) lines.push("- Title: " + meta.title);
    if (meta.url) lines.push("- Source: " + meta.url);
    lines.push("");
    lines.push("---");
    lines.push("");
    for (const m of messages) {
      const role =
        m.role === "user" ? "User" : m.role === "assistant" ? "Assistant" : "Message";
      lines.push("## " + role);
      lines.push("");
      lines.push(m.content);
      lines.push("");
    }
    return lines.join("\n");
  }

  function fmtText(messages) {
    const out = [];
    for (const m of messages) {
      const tag =
        m.role === "user" ? "[User]" : m.role === "assistant" ? "[Assistant]" : "[Message]";
      out.push(tag);
      out.push(m.content);
      out.push("");
    }
    return out.join("\n").trimEnd() + "\n";
  }

  function fmtJson(messages, meta) {
    return (
      JSON.stringify(
        {
          exportedAt: meta.exportedAt,
          scope: meta.scope || "all",
          title: meta.title || null,
          url: meta.url || null,
          messageCount: messages.length,
          messages: messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        },
        null,
        2
      ) + "\n"
    );
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function fmtHtml(messages, meta) {
    const rows = messages
      .map((m) => {
        const cls = m.role === "user" ? "user" : m.role === "assistant" ? "assistant" : "other";
        const label = m.role === "user" ? "User" : m.role === "assistant" ? "Assistant" : "Message";
        return (
          '<section class="msg msg--' +
          cls +
          '">\n<h2>' +
          label +
          "</h2>\n<pre>" +
          escapeHtml(m.content) +
          "</pre>\n</section>"
        );
      })
      .join("\n");
    const head =
      '<!doctype html>\n<html><head><meta charset="utf-8">\n' +
      "<title>Chat export</title>\n" +
      "<style>body{font-family:system-ui,sans-serif;max-width:820px;margin:2rem auto;padding:0 1rem}" +
      ".msg{border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}" +
      ".msg--user{background:#f6f8fa}.msg--assistant{background:#fff}" +
      "pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,monospace;font-size:13px}" +
      "</style>\n</head><body>\n<h1>Chat export</h1>\n";
    const meta_line =
      "<p>Exported: " +
      escapeHtml(meta.exportedAt) +
      (meta.title ? " | Title: " + escapeHtml(meta.title) : "") +
      (meta.url ? " | Source: " + escapeHtml(meta.url) : "") +
      "</p>\n";
    return head + meta_line + rows + "\n</body></html>\n";
  }

  // --- File output -------------------------------------------------------

  function sanitizeFilename(name) {
    return String(name)
      .replace(/[<>:"|?*\x00-\x1f]/g, "_")
      .replace(/\\/g, "/")
      .replace(/\/+/g, "/")
      .replace(/^\/+/, "")
      .trim();
  }

  function timestampName(fmt) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      d.getFullYear() +
      pad(d.getMonth() + 1) +
      pad(d.getDate()) +
      "-" +
      pad(d.getHours()) +
      pad(d.getMinutes()) +
      pad(d.getSeconds());
    return "chat-" + stamp + "." + fmt;
  }

  async function writeOut(path, content, mime) {
    if (window.DSWorkspace && window.DSWorkspace.isAttached()) {
      const ok = await window.DSWorkspace.ensurePermission();
      if (ok) {
        await window.DSWorkspace.writeFile(path, content);
        return { kind: "workspace", path };
      }
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = path.split("/").pop();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { kind: "download", path: a.download };
  }

  // --- Public API --------------------------------------------------------

  function preview(text, max) {
    if (!text) return "";
    const first = text.split("\n").find((l) => l.trim().length > 0) || "";
    const s = first.trim();
    return s.length > (max || 70) ? s.slice(0, max || 70) + "…" : s;
  }

  const ContextSaver = {
    formats: SUPPORTED.slice(),
    isFormat,

    // Expose the DOM traversal so other modules (turn-exporter) can reuse
    // the same node-detection and role logic.
    dom: {
      findMessageNodes,
      detectRole,
      extractText,
    },

    // Group a flat message list into exchanges. A turn starts at a user
    // message and includes every following assistant message up to the next
    // user message. Leading assistant messages (if any) form a pseudo-turn.
    groupTurns(messages) {
      const turns = [];
      let current = null;
      for (const m of messages) {
        if (m.role === "user") {
          current = { index: turns.length + 1, user: m, assistants: [] };
          turns.push(current);
        } else if (current) {
          current.assistants.push(m);
        } else {
          current = { index: turns.length + 1, user: null, assistants: [m] };
          turns.push(current);
        }
      }
      return turns;
    },

    /**
     * Parse a turn spec like "3", "1,3,5", "2-4", "last" or "all" against a
     * total count. Returns a Set of 1-based indices, clamped to range.
     */
    parseTurnSpec(spec, totalTurns) {
      const out = new Set();
      const parts = String(spec == null ? "" : spec)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        if (p === "last") { out.add(totalTurns); continue; }
        if (p === "all" || p === "*") {
          for (let i = 1; i <= totalTurns; i++) out.add(i);
          continue;
        }
        const m = p.match(/^(\d+)\s*-\s*(\d+)$/);
        if (m) {
          let a = parseInt(m[1], 10);
          let b = parseInt(m[2], 10);
          if (a > b) { const t = a; a = b; b = t; }
          for (let i = a; i <= b; i++) out.add(i);
          continue;
        }
        const n = parseInt(p, 10);
        if (!Number.isNaN(n)) out.add(n);
      }
      const valid = new Set();
      for (const n of out) if (n >= 1 && n <= totalTurns) valid.add(n);
      return valid;
    },

    filterByTurns(messages, turnSet) {
      const turns = this.groupTurns(messages);
      const out = [];
      for (const t of turns) {
        if (!turnSet.has(t.index)) continue;
        if (t.user) out.push(t.user);
        for (const a of t.assistants) out.push(a);
      }
      return out;
    },

    // Enumerate turns with short previews, for `/turns` and the picker.
    listTurns() {
      const messages = this.collectMessages();
      const turns = this.groupTurns(messages);
      return turns.map((t) => ({
        index: t.index,
        user: t.user ? preview(t.user.content) : null,
        assistantCount: t.assistants.length,
        assistant: t.assistants[0] ? preview(t.assistants[0].content) : null,
      }));
    },

    collectMessages() {
      const nodes = findMessageNodes();
      const messages = [];
      nodes.forEach((el, i) => {
        const text = extractText(el);
        if (!text) return;
        messages.push({ role: detectRole(el, i), content: text });
      });
      // If structured nodes could not be found, fall back to the whole
      // main pane as a single undifferentiated blob.
      if (messages.length === 0) {
        const main = document.querySelector("main") || document.body;
        const text = extractText(main);
        if (text) messages.push({ role: "unknown", content: text });
      }
      return messages;
    },

    format(messages, fmt, meta) {
      const f = normalizeFormat(fmt);
      if (f === "txt") return fmtText(messages);
      if (f === "json") return fmtJson(messages, meta);
      if (f === "html") return fmtHtml(messages, meta);
      return fmtMarkdown(messages, meta);
    },

    /**
     * Export the current chat. `fmt` is the target format ("md", "txt",
     * "json", "html" plus common aliases), `explicitName` an optional
     * filename that overrides the generated timestamp name.
     *
     * `opts.turns` is an optional Set of 1-based turn indices to include;
     * omit it to export the whole conversation.
     */
    async save(fmt, explicitName, opts) {
      const f = normalizeFormat(fmt);
      if (!SUPPORTED.includes(f)) {
        return {
          ok: false,
          error:
            "Unsupported format: " +
            fmt +
            ". Use one of: " +
            SUPPORTED.join(", ") +
            ".",
        };
      }

      const allMessages = this.collectMessages();
      if (allMessages.length === 0) {
        return { ok: false, error: "No chat messages found on the page." };
      }

      let messages = allMessages;
      let scope = "all";
      if (opts && opts.turns && opts.turns.size > 0) {
        messages = this.filterByTurns(allMessages, opts.turns);
        if (messages.length === 0) {
          return {
            ok: false,
            error: "No messages matched the selected turn filter.",
          };
        }
        scope =
          "turns " +
          Array.from(opts.turns)
            .sort((a, b) => a - b)
            .join(",");
      }

      const meta = {
        exportedAt: new Date().toISOString(),
        url: location.href,
        scope,
        title: (document.title || "")
          .replace(/\s*[-–|]\s*DeepSeek\s*$/i, "")
          .trim(),
      };

      let filename = explicitName ? sanitizeFilename(explicitName) : "";
      if (!filename) filename = timestampName(f);
      if (!/\.[a-z0-9]+$/i.test(filename)) filename += "." + f;

      const content = this.format(messages, f, meta);
      const mime = MIME[f] || "text/plain;charset=utf-8";

      try {
        const res = await writeOut(filename, content, mime);
        const where =
          res.kind === "workspace"
            ? "workspace file " + res.path
            : "download " + res.path;
        return {
          ok: true,
          message:
            "Saved " +
            messages.length +
            " message" +
            (messages.length === 1 ? "" : "s") +
            " (" +
            scope +
            ") to " +
            where +
            ".",
        };
      } catch (err) {
        return {
          ok: false,
          error: "Save failed: " + (err && err.message ? err.message : err),
        };
      }
    },
  };

  DS.ContextSaver = ContextSaver;
})();