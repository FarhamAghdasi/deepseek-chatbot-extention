(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  if (DS.utils.loadStyles) DS.utils.loadStyles("styles/shell.css");

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  // Characters that render as nothing but break JSON.parse (BOM,
  // zero-width joiner/non-joiner, word joiner, raw control chars). Also
  // normalise Unicode line/paragraph separators and Unicode spaces, which
  // DeepSeek's highlighter sometimes injects between tokens and which
  // JSON.parse rejects even though JS regex `\s` accepts them.
  function cleanText(text) {
    return String(text == null ? "" : text)
      .replace(/[\uFEFF\u200B-\u200D\u2060]/g, "")
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/[\u2028\u2029]/g, "\n")
      .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  }

  // Try JSON.parse on progressively more forgiving variants. The
  // intermediate steps handle common DeepSeek artifacts: stray trailing
  // commas and surrounding prose that was glued to the object.
  function tryParseJson(text) {
    const attempts = [text];
    // Trailing commas before a closing brace/bracket.
    attempts.push(text.replace(/,\s*([}\]])/g, "$1"));
    // Same, but also trim quotes that occasionally surround the whole
    // object (e.g. the model wrapped the JSON in a string).
    attempts.push(
      text
        .replace(/,\s*([}\]])/g, "$1")
        .replace(/^["'\u201C\u201D]([\s\S]*)["'\u201C\u201D]$/, "$1")
    );
    for (const t of attempts) {
      try {
        return JSON.parse(t);
      } catch (_) {
        // continue
      }
    }
    return null;
  }

  // Find the first balanced `{ ... }` substring. Handles the case where
  // the highlighter left prose or a stray bracket before/after the JSON,
  // which makes the outer JSON.parse fail even though the object itself
  // is well formed.
  function findBalancedObject(text) {
    const start = text.indexOf("{");
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (inString) {
        if (c === "\\") {
          escape = true;
        } else if (c === '"') {
          inString = false;
        }
        continue;
      }
      if (c === '"') {
        inString = true;
        continue;
      }
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  // Decode the JSON escape sequences we know about, while preserving literal
  // shell quotes in malformed model output. In particular, never strip quotes
  // that are part of commands such as: printf "%s" "a;b".
  function decodeStringFragment(raw) {
    return String(raw).replace(/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (token) => {
      try { return JSON.parse('"' + token + '"'); } catch (_) { return token; }
    });
  }

  function looksLikeJsonStringTerminator(text, quoteIndex) {
    const tail = text.slice(quoteIndex + 1);
    // In a command object the next item is another JSON property, or the
    // object/array closes. A comma followed by arbitrary shell text is not
    // treated as a terminator (it may be part of a command argument).
    return /^\s*(?:}\s*[,\]}]?|\]\s*[,}]?|,\s*"[A-Za-z_$][\w$]*"\s*:|$)/.test(tail);
  }

  function readStringValue(text, openingQuote) {
    if (text[openingQuote] !== '"') return null;
    let escaped = false;
    for (let i = openingQuote + 1; i < text.length; i++) {
      const ch = text[i];
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === '"' && looksLikeJsonStringTerminator(text, i)) {
        const raw = text.slice(openingQuote + 1, i);
        let value;
        try { value = JSON.parse('"' + raw + '"'); }
        catch (_) { value = decodeStringFragment(raw); }
        return { value, end: i + 1 };
      }
    }
    return null;
  }

  function findPropertyValue(text, property, fromIndex) {
    const re = new RegExp('"' + property.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&') + '"\\s*:', 'g');
    re.lastIndex = Math.max(0, fromIndex || 0);
    const match = re.exec(text);
    if (!match) return null;
    let quoteAt = re.lastIndex;
    while (/\s/.test(text[quoteAt] || "")) quoteAt++;
    const parsed = readStringValue(text, quoteAt);
    return parsed ? { ...parsed, keyStart: match.index } : null;
  }

  // Last-resort salvage for JSON-like blocks. The value scanner understands
  // escaped and embedded shell quotes and preserves ;, &&, pipes and spaces.
  function extractCommandsRegex(text) {
    const out = [];
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const found = findPropertyValue(text, "cmd", searchFrom);
      if (!found) break;
      const cmd = String(found.value || "").trim();
      if (cmd) {
        const reasonFound = findPropertyValue(text, "reason", found.end);
        out.push({
          cmd,
          reason: reasonFound ? String(reasonFound.value || "").trim() : "",
          timeoutMs: null,
        });
      }
      searchFrom = Math.max(found.end, found.keyStart + 5);
    }
    return out;
  }

  function splitPlainShellCommands(text) {
    const lines = String(text).split(/\r?\n/);
    const commands = [];
    let current = [];
    let quote = null;
    let escaped = false;

    function updateQuoteState(line) {
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (escaped) { escaped = false; continue; }
        if (ch === "\\") { escaped = true; continue; }
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'" || ch === "`") {
          quote = ch;
        }
      }
    }
    function flush() {
      const command = current.join("\n").trim();
      if (command && !command.split("\n").every((line) => line.trim().startsWith("#"))) commands.push(command);
      current = [];
    }

    for (const rawLine of lines) {
      const line = rawLine.replace(/\s+$/, "");
      if (!current.length && (!line.trim() || line.trim().startsWith("#"))) continue;
      const wasOpen = !!quote || escaped;
      current.push(line);
      updateQuoteState(line);
      const continued = /(?:\\|&&|\|\||\|)\s*$/.test(line.trim());
      if (!quote && !escaped && !continued && !wasOpen) flush();
    }
    flush();
    return commands;
  }

  function looksLikeShellBlock(block, code) {
    const parts = [
      block.className || "",
      code.className || "",
      block.getAttribute("data-language") || "",
      code.getAttribute("data-language") || "",
      block.getAttribute("data-lang") || "",
      code.getAttribute("data-lang") || "",
    ].join(" ");
    if (/ds-shell/.test(parts)) return true;
    const banner = block.querySelector(
      ".md-code-block-banner, [class*='banner' i], [class*='header' i]"
    );
    if (banner && /ds-shell/.test(banner.textContent || "")) return true;
    return false;
  }

  function parseSpec(text) {
    const cleaned = cleanText(text);
    const trimmed = cleaned.trim();
    if (!trimmed) return null;

    let json = tryParseJson(trimmed);
    if (!json) {
      // The highlighter sometimes leaves punctuation before/after the
      // object, so isolate the balanced `{ ... }` and retry.
      const balanced = findBalancedObject(trimmed);
      if (balanced) {
        json = tryParseJson(balanced);
      }
    }
    if (json && Array.isArray(json.commands)) {
      const commands = json.commands
        .map((c) => {
          if (typeof c === "string") {
            return { cmd: c.trim(), reason: "", timeoutMs: null };
          }
          return {
            cmd: String((c && c.cmd) || "").trim(),
            reason: String((c && c.reason) || "").trim(),
            timeoutMs: c && c.timeoutMs ? Number(c.timeoutMs) : null,
          };
        })
        .filter((c) => c.cmd.length > 0);
      if (commands.length === 0) return null;
      return {
        cwd: typeof json.cwd === "string" ? json.cwd : null,
        commands,
      };
    }

    // The model clearly intended JSON (it starts with `{` or `[`) but the
    // text is malformed. Extract what we can with a regex instead of
    // falling through to line-by-line parsing, which would try to run raw
    // JSON fragments as shell commands and produce nonsense failures.
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const salvaged = extractCommandsRegex(trimmed);
      if (salvaged.length > 0) {
        console.warn(
          "[DS-Mode] shell block was malformed JSON; salvaged " +
            salvaged.length +
            " command(s) with a regex."
        );
        return { cwd: null, commands: salvaged };
      }
      // Log enough to diagnose without dumping the whole block. If the
      // length in the warning does not match the length in the block's
      // data-ds-diff-sig attribute, the text was truncated before we saw
      // it (upstream, not a parser bug).
      console.warn(
        "[DS-Mode] shell block looks like JSON but could not be parsed. " +
          "length=" +
          trimmed.length +
          " preview=",
        JSON.stringify(trimmed.slice(0, 120))
      );
      return null;
    }

    // Plain-text fallback preserves shell continuations and quoted strings
    // across newlines instead of blindly splitting every physical line.
    const commands = splitPlainShellCommands(trimmed);
    if (commands.length === 0) return null;
    return {
      cwd: null,
      commands: commands.map((cmd) => ({ cmd, reason: "", timeoutMs: null })),
    };
  }

  // Resolve the cwd that will be handed to the native host, plus where it
  // came from so the card can surface the real directory (or warn when
  // the workspace path is missing and the host will use its default root).
  function resolveCwdInfo() {
    if (window.DSWorkspace && typeof window.DSWorkspace.getInfo === "function") {
      const info = window.DSWorkspace.getInfo();
      if (info && info.absPath) {
        // Repair stored paths that lost their leading slash (e.g. ".home/..."
        // or "home/..."). Without this, the cwd resolves against the native
        // host's own working directory, fails the allowedRoots check with a
        // nonexistent path, and the card reports the raw value — which makes
        // the typo hard to spot.
        let abs = String(info.absPath).trim();
        if (abs && !/^([A-Za-z]:[\\/]|\/)/.test(abs)) {
          const stripped = abs.replace(/^\.+/, "");
          if (/^([A-Za-z]:[\\/]|\/)/.test(stripped)) abs = stripped;
          else if (stripped.includes("/")) abs = "/" + stripped;
        }
        return { cwd: abs, source: "workspace", workspaceName: info.name || null };
      }
      if (info && info.name && DS.ShellConfig) {
        const configured = DS.ShellConfig.getWorkspacePath(info.name);
        if (configured) {
          return { cwd: configured, source: "config", workspaceName: info.name };
        }
      }
      if (info && info.name) {
        return { cwd: null, source: "missing", workspaceName: info.name };
      }
    }
    return { cwd: null, source: "none", workspaceName: null };
  }

  // ---- host / cwd permission helpers ----------------------------------
  // The native host refuses to run any command whose cwd is outside its
  // `allowedRoots`. That refusal is correct; this module makes it visible
  // *before* the command runs (and again with a help popup if the host
  // rejects it anyway because the config changed mid-session).

  function normalizeForCompare(p) {
    return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }

  function parentDir(p) {
    const raw = String(p || "").replace(/[\\/]+$/, "");
    if (!raw) return raw;
    const idx = Math.max(raw.lastIndexOf("\\"), raw.lastIndexOf("/"));
    if (idx <= 0) return raw;
    return raw.slice(0, idx);
  }

  function cwdAllowedByRoots(cwd, roots) {
    const c = normalizeForCompare(cwd);
    if (!c) return true;
    for (const r of roots || []) {
      const rr = normalizeForCompare(r);
      if (!rr) continue;
      if (c === rr) return true;
      if (c.startsWith(rr + "/")) return true;
    }
    return false;
  }

  async function checkHostAndCwd(cwd) {
    if (!DS.ShellExecutor || typeof DS.ShellExecutor.ping !== "function") {
      return { ok: true };
    }
    let reply;
    try {
      reply = await DS.ShellExecutor.ping();
    } catch (err) {
      return {
        ok: false,
        kind: "host",
        error: String(err && err.message ? err.message : err),
      };
    }
    const roots = (reply && reply.allowedRoots) || [];
    const configPath = (reply && reply.configPath) || null;
    const platform = (reply && reply.platform) || null;
    if (!cwd) return { ok: true, reply };
    if (cwdAllowedByRoots(cwd, roots)) return { ok: true, reply };
    return {
      ok: false,
      kind: "cwd",
      cwd,
      allowedRoots: roots,
      configPath,
      platform,
    };
  }

  function buildAllowedRootsSnippet(allowedRoots, cwd) {
    const parent = parentDir(cwd);
    const roots = Array.from(
      new Set([...(allowedRoots || []), parent].filter(Boolean))
    );
    return JSON.stringify({ allowedRoots: roots }, null, 2);
  }

  let _activePopup = null;

  function dismissPermissionPopup() {
    if (_activePopup) {
      _activePopup.remove();
      _activePopup = null;
    }
  }

  function showPermissionPopup(info, onFixSuccess) {
    if (_activePopup) _activePopup.remove();

    const overlay = document.createElement("div");
    overlay.className = "ds-permission-popup-overlay";
    overlay.addEventListener("mousedown", (ev) => {
      if (ev.target === overlay) dismissPermissionPopup();
    });
    overlay.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") dismissPermissionPopup();
    });

    const modal = document.createElement("div");
    modal.className = "ds-permission-popup";
    modal.setAttribute("role", "dialog");
    overlay.appendChild(modal);

    const h = document.createElement("h3");
    modal.appendChild(h);

    const p = (text) => {
      const el = document.createElement("p");
      el.textContent = text;
      modal.appendChild(el);
      return el;
    };

    const code = (text) => {
      const el = document.createElement("code");
      el.textContent = text;
      return el;
    };

    const pre = (text) => {
      const el = document.createElement("pre");
      el.textContent = text;
      modal.appendChild(el);
      return el;
    };

    const addActions = (buttons) => {
      const actions = document.createElement("div");
      actions.className = "ds-permission-popup-actions";
      for (const b of buttons) actions.appendChild(b);
      modal.appendChild(actions);
    };

    const mkBtn = (label, primary, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className =
        "ds-permission-popup-btn" +
        (primary ? " ds-permission-popup-btn--primary" : "");
      b.textContent = label;
      b.addEventListener("click", onClick);
      return b;
    };

    if (info.kind === "host") {
      h.textContent = "Shell host is not reachable";
      p(
        "The extension could not talk to the native messaging host. Either the host is not installed, or Chrome blocked it. Raw error:"
      );
      pre(info.error || "(empty)");
      p("Steps:");
      const ol = document.createElement("ol");
      for (const t of [
        "Run native-host/install.py with the unpacked extension ID.",
        "Check that the manifest path on chrome://extensions matches host.js.",
        "Reload the extension, then reload the DeepSeek tab.",
        "Open the Shell settings panel (\u2699 in the toolbar) to see the current error.",
      ]) {
        const li = document.createElement("li");
        li.textContent = t;
        ol.appendChild(li);
      }
      modal.appendChild(ol);
      addActions([mkBtn("Dismiss", false, () => dismissPermissionPopup())]);
      document.body.appendChild(overlay);
      _activePopup = overlay;
      return;
    }

    // cwd-not-allowed
    const configPath =
      info.configPath ||
      (info.platform === "win32"
        ? "%USERPROFILE%\\.ds-shell\\config.json"
        : "~/.ds-shell/config.json");
    const snippet = buildAllowedRootsSnippet(info.allowedRoots, info.cwd);

    h.textContent = "Shell host: folder not allowed";
    p(
      "The native host only runs commands in folders listed in allowedRoots. Your command was pointed at:"
    );
    pre(info.cwd || "(no cwd)");
    p("Currently allowed roots:");
    pre(
      info.allowedRoots && info.allowedRoots.length
        ? info.allowedRoots.join("\n")
        : "(none)"
    );

    const ol = document.createElement("ol");
    const s1 = document.createElement("li");
    s1.appendChild(document.createTextNode("Open (or create) "));
    s1.appendChild(code(configPath));
    ol.appendChild(s1);
    const s2 = document.createElement("li");
    s2.textContent = "Add the folder \u2014 or any parent \u2014 to allowedRoots:";
    ol.appendChild(s2);
    const s3 = document.createElement("li");
    s3.textContent =
      "Save the file. No restart needed \u2014 the host re-reads it on every request.";
    ol.appendChild(s3);
    const s4 = document.createElement("li");
    s4.textContent =
      "Click Approve All (or Retry on a row) in the shell card again.";
    ol.appendChild(s4);
    modal.appendChild(ol);
    pre(snippet);

    const autoFixBtn = mkBtn("Auto-fix", true, async () => {
      autoFixBtn.disabled = true;
      autoFixBtn.textContent = "Fixing...";
      try {
        // Add both the cwd and its parent to be safe.
        const rootsToAdd = [info.cwd];
        const parent = parentDir(info.cwd);
        if (parent && parent !== info.cwd) rootsToAdd.push(parent);

        const res = await DS.ShellExecutor.addAllowedRoot(rootsToAdd);
        if (res && res.type === "ok") {
          autoFixBtn.textContent = "Fixed!";
          autoFixBtn.classList.add("ds-permission-popup-btn--success");
          if (typeof onFixSuccess === "function") onFixSuccess();
          setTimeout(() => {
            dismissPermissionPopup();
            if (DS.ApplyPanel && DS.ApplyPanel.toast) {
              DS.ApplyPanel.toast(
                "Added to allowedRoots. Click Retry or Approve All.",
                false
              );
            }
          }, 1000);
        } else {
          autoFixBtn.textContent = "Failed";
          autoFixBtn.title = res && res.error ? res.error : "Unknown error";
          autoFixBtn.disabled = false;
        }
      } catch (err) {
        autoFixBtn.textContent = "Failed";
        autoFixBtn.title = String(err && err.message ? err.message : err);
        autoFixBtn.disabled = false;
      }
    });

    const copySnippet = mkBtn("Copy config snippet", false, async () => {
      try {
        await navigator.clipboard.writeText(snippet);
        copySnippet.textContent = "Copied!";
        setTimeout(() => (copySnippet.textContent = "Copy config snippet"), 1500);
      } catch (_) {
        copySnippet.textContent = "Copy failed";
      }
    });
    const copyPath = mkBtn("Copy config path", false, async () => {
      try {
        await navigator.clipboard.writeText(configPath);
        copyPath.textContent = "Copied!";
        setTimeout(() => (copyPath.textContent = "Copy config path"), 1500);
      } catch (_) {
        copyPath.textContent = "Copy failed";
      }
    });
    const close = mkBtn("Dismiss", false, () => dismissPermissionPopup());
    addActions([autoFixBtn, copySnippet, copyPath, close]);

    document.body.appendChild(overlay);
    _activePopup = overlay;
    close.focus();
  }

  function setStatus(row, text, kind) {
    if (!row || !row.status) return;
    row.status.textContent = text;
    row.status.className =
      "ds-shell-card__status ds-shell-card__status--" + (kind || "pending");
  }

  function buildCard(spec, externalActions, originalBannerHTML) {
    const cfg = DS.ShellConfig ? DS.ShellConfig.load() : {};
    const enabled = cfg.enabled !== false;
    const auto = cfg.policy === "auto";
    const executor = DS.ShellExecutor || null;
    const cwdInfo = resolveCwdInfo();
    const cwd = cwdInfo.cwd;

    const card = document.createElement("div");
    card.className = "ds-shell-card";

    const header = document.createElement("div");
    header.className = "ds-shell-card__header";
    const title = document.createElement("div");
    title.className = "ds-shell-card__title";
    title.textContent = "Shell commands";
    const hint = document.createElement("span");
    hint.className = "ds-shell-card__hint";
    hint.textContent = !enabled
      ? "shell disabled"
      : auto
        ? "auto-approve"
        : "runs on your machine";
    title.appendChild(hint);
    header.appendChild(title);
    card.appendChild(header);

    // Where will commands actually run? Shown before approval so the user
    // is not surprised by "C:\\Users\\<me>" in the result.
    const cwdLine = document.createElement("div");
    cwdLine.className = "ds-shell-card__cwd";
    if (cwdInfo.source === "workspace" || cwdInfo.source === "config") {
      cwdLine.textContent = "cwd: " + cwdInfo.cwd;
      cwdLine.title = "Commands will run in " + cwdInfo.cwd;
    } else if (cwdInfo.source === "missing") {
      cwdLine.textContent =
        "\u26A0 Workspace path not set \u2014 commands will run in the host's default directory. Set it in the workspace picker (\u2699).";
      cwdLine.title =
        "Open the workspace picker (\u2699) and enter the absolute path for " +
        cwdInfo.workspaceName;
      cwdLine.classList.add("ds-shell-card__cwd--warn");
    } else {
      cwdLine.textContent =
        "cwd: host default (no workspace attached)";
      cwdLine.title =
        "Attach a workspace folder to run commands inside it";
      cwdLine.classList.add("ds-shell-card__cwd--muted");
    }
    card.appendChild(cwdLine);

    // Update the cwd line in place after the host config changes. Used by
    // the popup's Auto-fix and by any manual fix that triggers a re-check.
    function refreshCwdLine() {
      if (!cwdLine) return;
      cwdLine.classList.remove(
        "ds-shell-card__cwd--warn",
        "ds-shell-card__cwd--muted",
        "ds-shell-card__cwd--ok"
      );
      cwdLine.innerHTML = "";
      cwdLine.textContent = "cwd: " + cwd;
      cwdLine.title = "Commands will run in " + cwd;
      cwdLine.classList.add("ds-shell-card__cwd--ok");
    }

    // Ask the host whether the resolved cwd is allowed, and decorate the
    // cwd line with the result. Skipped when the shell is disabled or no
    // cwd was resolved (in which case the host uses its own default).
    if (cwd && enabled) {
      setTimeout(async () => {
        if (!cwdLine.isConnected) return;
        const check = await checkHostAndCwd(cwd);
        if (check.ok) {
          cwdLine.classList.add("ds-shell-card__cwd--ok");
          return;
        }
        cwdLine.classList.remove("ds-shell-card__cwd--ok", "ds-shell-card__cwd--muted");
        cwdLine.classList.add("ds-shell-card__cwd--warn");
        cwdLine.innerHTML = "";
        const warn = document.createElement("span");
        warn.textContent =
          check.kind === "host"
            ? "\u26A0 Shell host is unreachable. "
            : "\u26A0 Host will block this: " + cwd + " is not in allowedRoots. ";
        cwdLine.appendChild(warn);
        const fix = document.createElement("button");
        fix.type = "button";
        fix.className = "ds-shell-card__cwd-fix";
        fix.textContent = "How to fix";
        fix.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          showPermissionPopup(check, refreshCwdLine);
        });
        cwdLine.appendChild(fix);
      }, 0);
    }

    const list = document.createElement("div");
    list.className = "ds-shell-card__list";
    card.appendChild(list);

    const rows = [];
    let busy = false;

    const approveAllBtn = document.createElement("button");
    approveAllBtn.type = "button";
    approveAllBtn.className =
      "ds-shell-card__btn ds-shell-card__btn--approve-all";
    approveAllBtn.textContent = "Approve All";
    approveAllBtn.disabled = !enabled;

    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "ds-shell-card__btn ds-shell-card__btn--primary";
    sendBtn.textContent = "Send results";
    sendBtn.disabled = true;
    sendBtn.addEventListener("click", async () => {
      const done = rows.filter((r) => r.result);
      if (done.length === 0) return;
      sendBtn.disabled = true;
      sendBtn.textContent = "Sending...";
      try {
        const text = DS.ShellExecutor.formatResults(done.map((r) => r.result));
        await DS.Composer.pasteAndSend(text);
        sendBtn.textContent = "Sent";
      } catch (err) {
        sendBtn.disabled = false;
        sendBtn.textContent = "Send results";
        if (DS.ApplyPanel && DS.ApplyPanel.toast) {
          DS.ApplyPanel.toast(
            "Send failed: " + (err && err.message ? err.message : err),
            true
          );
        }
      }
    });

    approveAllBtn.addEventListener("click", async () => {
      if (busy) return;
      const check = await checkHostAndCwd(cwd);
      if (!check.ok) {
        showPermissionPopup(check, refreshCwdLine);
        return;
      }
      busy = true;
      approveAllBtn.disabled = true;
      approveAllBtn.textContent = "Running...";
      try {
        for (const row of rows) {
          if (row.result || row.running) continue;
          await runRow(row, { skipCheck: true });
        }
      } finally {
        busy = false;
        approveAllBtn.disabled = !enabled;
        approveAllBtn.textContent = "Approve All";
      }
    });

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "ds-shell-card__btn";
    dismiss.textContent = "Dismiss";
    dismiss.addEventListener("click", () => {
      card.remove();
      if (card._pre) card._pre.style.display = "";
      if (externalActions && originalBannerHTML) {
        externalActions.innerHTML = originalBannerHTML;
        externalActions.classList.remove("ds-shell-card__banner-actions");
      }
    });

    if (externalActions) {
      externalActions.appendChild(approveAllBtn);
      externalActions.appendChild(sendBtn);
      externalActions.appendChild(dismiss);
    } else {
      const actions = document.createElement("div");
      actions.className = "ds-shell-card__actions";
      actions.appendChild(approveAllBtn);
      actions.appendChild(sendBtn);
      actions.appendChild(dismiss);
      card.appendChild(actions);
    }

    function updateSendState() {
      sendBtn.disabled = rows.filter((r) => r.result).length === 0;
    }

    async function runRow(row, opts) {
      if (!row || row.running) return;
      const live = DS.ShellConfig ? DS.ShellConfig.load() : {};
      if (live.enabled === false) {
        setStatus(row, "disabled", "blocked");
        return;
      }
      if (live.policy === "blocked") {
        setStatus(row, "blocked", "blocked");
        return;
      }
      if (!opts || !opts.skipCheck) {
        const check = await checkHostAndCwd(cwd);
        if (!check.ok) {
          setStatus(row, "blocked", "blocked");
          showPermissionPopup(check, refreshCwdLine);
          return;
        }
      }
      row.running = true;
      if (row.approve) {
        row.approve.disabled = true;
        row.approve.textContent = "Running...";
      }
      setStatus(row, "running", "running");
      try {
        const reply = await DS.ShellExecutor.run([row.cmd], {
          cwd: cwd || undefined,
        });
        const r = reply && reply.results && reply.results[0];
        if (!r) throw new Error("Empty result from host.");
        row.result = r;
        const ok = !r.blocked && r.code === 0;
        setStatus(
          row,
          r.blocked ? "blocked" : ok ? "ok" : "failed",
          r.blocked ? "blocked" : ok ? "ok" : "failed"
        );
        if (row.outEl && row.outEl.parentElement) row.outEl.remove();
        const out = document.createElement("pre");
        out.className = "ds-shell-card__output";
        out.textContent =
          (r.stdout || "") +
          (r.stderr ? (r.stdout ? "\n" : "") + "[stderr]\n" + r.stderr : "");
        row.el.appendChild(out);
        row.outEl = out;
        if (row.approve) {
          row.approve.textContent = "Run again";
          row.approve.disabled = false;
        }
      } catch (err) {
        setStatus(row, "error", "error");
        if (row.outEl && row.outEl.parentElement) row.outEl.remove();
        const out = document.createElement("pre");
        out.className = "ds-shell-card__output ds-shell-card__output--error";

        let msg = String(err && err.message ? err.message : err);
        // The host rejects cwd outside `allowedRoots` before spawning
        // anything. That is the correct security behavior, but the raw
        // message "cwd not allowed: <path>" is not actionable on its own.
        if (/cwd not allowed/i.test(msg)) {
          msg +=
            "\n\nThe native host only runs commands under folders listed in " +
            "its `allowedRoots` config. Edit `%USERPROFILE%\\.ds-shell\\config.json` " +
            "(Windows) or `~/.ds-shell/config.json` (macOS/Linux) and add " +
            JSON.stringify(cwd || "<the folder>") +
            " \u2014 or its parent \u2014 to `allowedRoots`, then click Retry.";
          // Defense in depth: if the pre-check passed but the host refused
          // anyway (config edited mid-session, or a stale cache), open the
          // same actionable popup with the copy-paste snippet.
          try {
            const check = await checkHostAndCwd(cwd);
            if (!check.ok) showPermissionPopup(check, refreshCwdLine);
          } catch (_) {
            // The popup is best-effort; the row error above is the fallback.
          }
        }

        out.textContent = msg;
        row.el.appendChild(out);
        row.outEl = out;
        if (row.approve) {
          row.approve.textContent = "Retry";
          row.approve.disabled = false;
        }
      } finally {
        row.running = false;
        updateSendState();
      }
    }

    function buildRow(c) {
      const row = {
        cmd: c.cmd,
        result: null,
        running: false,
        el: null,
        status: null,
        approve: null,
        outEl: null,
      };

      const wrap = document.createElement("div");
      wrap.className = "ds-shell-card__row";

      const top = document.createElement("div");
      top.className = "ds-shell-card__row-top";

      const code = document.createElement("code");
      code.className = "ds-shell-card__cmd";
      code.textContent = c.cmd;
      top.appendChild(code);

      const status = document.createElement("span");
      status.className = "ds-shell-card__status ds-shell-card__status--pending";
      status.textContent = enabled ? "pending" : "disabled";
      top.appendChild(status);
      row.status = status;

      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "ds-shell-card__btn ds-shell-card__btn--approve";
      approve.textContent = "Approve";
      approve.disabled = !enabled;
      approve.addEventListener("click", () => runRow(row));
      top.appendChild(approve);
      row.approve = approve;

      wrap.appendChild(top);

      if (c.reason) {
        const reason = document.createElement("div");
        reason.className = "ds-shell-card__reason";
        reason.textContent = c.reason;
        wrap.appendChild(reason);
      }

      row.el = wrap;
      return row;
    }

    for (const c of spec.commands) {
      const row = buildRow(c);
      rows.push(row);
      list.appendChild(row.el);
    }

    // Auto-approve: run each command once. Commands that already completed
    // in this session are shown as "ran" and are not offered again.
    if (enabled && auto && executor) {
      setTimeout(async () => {
        for (const row of rows) {
          if (executor.hasRun && executor.hasRun(row.cmd, cwd)) {
            setStatus(row, "ran", "ok");
            if (row.approve) {
              row.approve.disabled = true;
              row.approve.textContent = "Ran";
            }
            continue;
          }
          await runRow(row);
        }
      }, 0);
    }

    return card;
  }

  function processBlock(block) {
    const code = block.querySelector("pre");
    if (!code) return;
    if (block.dataset.dsShellDone === "1") return;
    if (!looksLikeShellBlock(block, code)) return;

    const spec = parseSpec(code.textContent || "");
    if (!spec) return;

    block.dataset.dsShellDone = "1";

    let bannerActions = null;
    let originalBannerHTML = null;
    const bannerRow = block.querySelector(".md-code-block-banner ._121d384");
    if (bannerRow) {
      const btnContainer = bannerRow.querySelector(".efa13877");
      if (btnContainer) {
        originalBannerHTML = btnContainer.innerHTML;
        btnContainer.innerHTML = "";
        bannerActions = btnContainer;
        bannerActions.classList.add("ds-shell-card__banner-actions");
      }
    }

    const card = buildCard(spec, bannerActions, originalBannerHTML);
    card._pre = code;
    code.style.display = "none";
    code.after(card);
  }

  const ShellCard = {
    processAll() {
      const blocks = new Set();
      for (const sel of [
        "div.md-code-block",
        "[data-testid*='code' i]",
        "pre",
      ]) {
        for (const el of document.querySelectorAll(sel)) {
          const wrap = el.closest("div.md-code-block") || el.parentElement;
          if (wrap) blocks.add(wrap);
        }
      }
      for (const b of blocks) processBlock(b);
    },
  };

  DS.ShellCard = ShellCard;
})();