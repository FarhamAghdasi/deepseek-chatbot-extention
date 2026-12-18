/**
 * Slash-command registry. Commands are typed directly into the DeepSeek
 * composer — see composer-commands.js for the interception logic.
 */
(function () {
  "use strict";

  if (!window.DS) {
    console.error("[DS-Mode] commands.js loaded before core.js — aborting.");
    return;
  }

  const DS = window.DS;
  const state = DS.state;
  const utils = DS.utils;
  const Storage = DS.Storage;

  const Commands = {
    registry: [],

    register(def) {
      if (!def || !def.name) return;
      this.registry.push(def);
    },

    find(name) {
      const n = String(name || "").toLowerCase();
      return this.registry.find(
        (c) =>
          c.name.toLowerCase() === n ||
          (c.aliases || []).some((a) => a.toLowerCase() === n),
      );
    },

    list() {
      return this.registry.slice();
    },

    async run(raw) {
      const text = (raw || "").trim();
      if (!text) return { ok: false, error: "Empty command." };
      const parts = text.split(/\s+/);
      let name = parts[0];
      if (!name.startsWith("/")) {
        return { ok: false, error: "Commands must start with /  (try /help)." };
      }
      name = name.slice(1);
      const cmd = this.find(name);
      if (!cmd) {
        return {
          ok: false,
          error: "Unknown command: /" + name + ". Try /help.",
        };
      }
      const args = parts.slice(1);
      try {
        const out = await cmd.run(args, { raw: text });
        return out || { ok: true, message: "Done." };
      } catch (err) {
        return {
          ok: false,
          error: err && err.message ? err.message : String(err),
        };
      }
    },
  };

  Commands.register({
    name: "help",
    description: "List available commands",
    run() {
      const lines = Commands.list()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => `/${c.name.padEnd(14)} ${c.description}`);
      return {
        ok: true,
        message: "Available commands:\n\n" + lines.join("\n"),
      };
    },
  });

  Commands.register({
    name: "extension",
    aliases: ["ext"],
    description: "Pause/resume this extension in the current chat: /extension on|off|toggle",
    run(args) {
      const action = String(args[0] || "toggle").toLowerCase();
      if (!["on", "off", "toggle"].includes(action)) {
        return { ok: false, error: "Usage: /extension on | /extension off | /extension toggle" };
      }
      const enabled = action === "on" ? true
        : action === "off" ? false
        : !!(utils.isChatDisabled && utils.isChatDisabled());
      utils.setChatEnabled(enabled);
      return {
        ok: true,
        message: enabled
          ? "Extension resumed for this chat. Plan/Build prompts and extension tools are active."
          : "Extension paused for this chat. Your messages will be sent normally.",
      };
    },
  });

  Commands.register({
    name: "commit",
    description:
      "Generate a git-style diff from the workspace and send a commit prompt to the chat",
    async run() {
      if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
        return {
          ok: false,
          error:
            'No workspace folder attached. Click "Attach folder" in the Diffs panel first.',
        };
      }
      if (!DS.GitDiff) {
        return { ok: false, error: "git-diff.js not loaded." };
      }

      let diff;
      try {
        diff = await DS.GitDiff.generate();
      } catch (err) {
        console.error("[DS-Mode] /commit diff generation failed:", err);
        return {
          ok: false,
          error:
            "Diff generation failed: " +
            (err && err.message ? err.message : err) +
            (err && err.stack ? "\n" + err.stack : ""),
        };
      }

      // Persist the patch so the user can inspect it, then build the prompt.
      const PATCH_PATH = ".ds-commit-diff.patch";
      try {
        await window.DSWorkspace.writeFile(PATCH_PATH, diff.patch);
      } catch (err) {
        console.warn("[DS-Mode] Could not write patch file:", err);
      }

      const summaryLines = [
        "Files added:    " + diff.added.length,
        "Files modified: " + diff.modified.length,
        "Files deleted:  " + diff.deleted.length,
      ].join("\n");

      const prompt =
        "You are a commit message generator.\n" +
        "Read the diff below and produce ONE conventional commit message.\n" +
        "Format: <type>(<scope>): <short summary>\n" +
        "Then a blank line, then bullet points describing what changed.\n" +
        "Do not include any other text.\n\n" +
        "Summary:\n" +
        summaryLines +
        "\n\n" +
        "Diff:\n\n" +
        diff.patch;

      let copied = false;
      try {
        await navigator.clipboard.writeText(prompt);
        copied = true;
      } catch (_) {
        copied = false;
      }

      // Auto-paste the commit prompt into the composer and submit it. Deferred
      // so the caller's composer cleanup (clearComposer in composer-commands.js)
      // has run first — otherwise the pasted text would be wiped.
      let autoSent = false;
      if (
        copied &&
        DS.Composer &&
        typeof DS.Composer.pasteAndSend === "function"
      ) {
        autoSent = true;
        setTimeout(() => {
          DS.Composer.pasteAndSend(prompt).catch((err) => {
            console.warn("[DS-Mode] /commit auto-send failed:", err);
          });
        }, 250);
      }

      // Advance the baseline only after a successful send attempt, so a
      // failed send leaves the diff intact for a retry.
      try {
        await DS.GitDiff.resetBaseline();
      } catch (err) {
        console.warn("[DS-Mode] Baseline advance failed:", err);
      }

      const details =
        `Added: ${diff.added.length}, Modified: ${diff.modified.length}, Deleted: ${diff.deleted.length}` +
        `\nPatch written to: ${PATCH_PATH} (${diff.lineCount} lines)` +
        (copied
          ? autoSent
            ? "\nPrompt copied and auto-sent to the chat."
            : "\nPrompt copied to clipboard. Paste it into DeepSeek to get the commit message."
          : "\nClipboard copy failed — copy the patch file manually.");

      return { ok: true, message: details };
    },
  });

  Commands.register({
    name: "commit-reset",
    description: "Reset the git-diff baseline to the current workspace state",
    async run() {
      if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
        return { ok: false, error: "No workspace folder attached." };
      }
      if (!DS.GitDiff) {
        return { ok: false, error: "git-diff.js not loaded." };
      }
      try {
        const r = await DS.GitDiff.resetBaseline();
        return {
          ok: true,
          message: "Baseline reset (" + r.fileCount + " files).",
        };
      } catch (err) {
        return {
          ok: false,
          error: "Reset failed: " + (err && err.message ? err.message : err),
        };
      }
    },
  });

  Commands.register({
    name: "apply",
    description:
      "Apply pending in-chat diffs to the workspace, or download patched files when no workspace is attached",
    async run() {
      const panel = DS.ApplyPanel;
      if (!panel || panel.rawDiffs.length === 0) {
        return { ok: false, error: "No in-chat diffs to apply." };
      }
      const r = await panel.applyAll();
      return {
        ok: true,
        message: `Processed ${r.ok} file(s)${r.fail ? `, ${r.fail} failed` : ""}.` +
          (window.DSWorkspace && window.DSWorkspace.isAttached()
            ? " Saved to the workspace where possible."
            : " Files without a workspace were downloaded."),
      };
    },
  });

  for (const mode of ["plan", "build", "compact", "off"]) {
    Commands.register({
      name: mode,
      description: `Switch to ${mode} mode`,
      run() {
        state.mode = mode;
        utils.persistState();
        if (DS.ModeButton) DS.ModeButton.render();
        return { ok: true, message: `Mode set to ${mode}.` };
      },
    });
  }

  Commands.register({
    name: "skills",
    description: "List all skills and their state",
    run() {
      if (state.availableSkills.length === 0) {
        return { ok: true, message: "No skills found in skills/index.json." };
      }
      const lines = state.availableSkills.map((s) => {
        const active = state.activeSkills.has(s.name) ? "[x]" : "[ ]";
        const pin = state.pinnedSkills.has(s.name) ? "★" : " ";
        const miss = s.loaded ? "" : " (missing)";
        return `${pin} ${active} ${s.name}${miss}`;
      });
      return {
        ok: true,
        message:
          "Skills:\n" +
          lines.join("\n") +
          "\n\nUse /skill <name>, /skill on <name>, /skill off <name>, or /skill reload.",
      };
    },
  });

  Commands.register({
    name: "skill",
    description:
      "Toggle a skill: /skill <name> | /skill on|off <name> | /skill reload",
    async run(args) {
      if (args.length === 0) {
        return {
          ok: false,
          error:
            "Usage: /skill <name> | /skill on <name> | /skill off <name> | /skill reload",
        };
      }
      if (args[0] === "reload") {
        await DS.Skills.reload();
        state.sentChats = {};
        Storage.saveSentChats(state.sentChats);
        if (DS.SkillsPanel) DS.SkillsPanel.renderButton();
        return { ok: true, message: "Skills reloaded from disk." };
      }

      let action = "toggle";
      let name = args[0];
      if (args[0] === "on" || args[0] === "off") {
        action = args[0];
        name = args[1];
      }
      if (!name) return { ok: false, error: "Missing skill name." };

      const skill = DS.Skills.getByName(name);
      if (!skill) return { ok: false, error: "Unknown skill: " + name };
      if (!skill.loaded)
        return { ok: false, error: "Skill failed to load: " + name };

      if (action === "on") state.activeSkills.add(name);
      else if (action === "off") state.activeSkills.delete(name);
      else {
        if (state.activeSkills.has(name)) state.activeSkills.delete(name);
        else state.activeSkills.add(name);
      }
      if (DS.SkillsPanel) DS.SkillsPanel.renderButton();
      return {
        ok: true,
        message: `Skill "${name}" is now ${
          state.activeSkills.has(name) ? "ON" : "OFF"
        }.`,
      };
    },
  });

  Commands.register({
    name: "save",
    aliases: ["export"],
    description:
      "Export the current chat: /save [md|txt|json|html] [filename] [@turn|@1,3,5|@2-4|@last|@all]",
    async run(args) {
      if (!DS.ContextSaver) {
        return { ok: false, error: "context-saver.js not loaded." };
      }

      // Pull out the @turn filter first so it can appear anywhere in the
      // argument list. Everything else is format and/or filename.
      let turnSpec = null;
      const rest = [];
      for (const a of args) {
        if (a.startsWith("@")) turnSpec = a.slice(1);
        else rest.push(a);
      }

      let fmt = "md";
      let name;
      const first = rest[0];
      if (first) {
        if (DS.ContextSaver.isFormat(first)) {
          fmt = first;
          name = rest[1];
        } else {
          name = first;
          const m = String(first).match(/\.([a-z0-9]+)$/i);
          fmt = m ? m[1] : "md";
        }
      }

      const opts = {};
      if (turnSpec) {
        const turns = DS.ContextSaver.listTurns();
        const total = turns.length;
        if (total === 0) {
          return { ok: false, error: "No turns found in the conversation." };
        }
        const set = DS.ContextSaver.parseTurnSpec(turnSpec, total);
        if (set.size === 0) {
          return {
            ok: false,
            error:
              "Turn filter matched nothing. Valid range is 1 to " +
              total +
              ". Use /turns to list them.",
          };
        }
        opts.turns = set;
      }

      return DS.ContextSaver.save(fmt, name, opts);
    },
  });

  Commands.register({
    name: "turns",
    aliases: ["chats"],
    description: "List every exchange in the current chat with its turn index",
    run() {
      if (!DS.ContextSaver || typeof DS.ContextSaver.listTurns !== "function") {
        return { ok: false, error: "context-saver.js not loaded." };
      }
      const turns = DS.ContextSaver.listTurns();
      if (turns.length === 0) {
        return { ok: true, message: "No turns found in this chat." };
      }
      const lines = ["Turns in this chat:"];
      for (const t of turns) {
        const user = t.user ? '"' + t.user + '"' : "(no user message)";
        const n = t.assistantCount;
        lines.push(
          "  [" +
            t.index +
            "] U: " +
            user +
            "  →  A: " +
            n +
            " message" +
            (n === 1 ? "" : "s"),
        );
      }
      lines.push("");
      lines.push(
        "Export one or more: /save @3   |   /save md @1,3,5   |   /save @last",
      );
      return { ok: true, message: lines.join("\n") };
    },
  });

  Commands.register({
    name: "shell",
    description: "Open the shell settings panel (policy, auto-send, workspace path)",
    run() {
      if (!DS.ShellSettings) {
        return { ok: false, error: "shell-settings.js not loaded." };
      }
      const btn = document.querySelector("." + DS.ShellSettings.BUTTON_CLASS);
      if (btn) btn.click();
      return { ok: true, message: "Shell settings toggled." };
    },
  });

  Commands.register({
    name: "shell-status",
    description: "Check the native shell host and current execution policy",
    async run() {
      if (!DS.ShellExecutor) {
        return { ok: false, error: "shell-executor.js not loaded." };
      }
      const cfg = DS.ShellConfig ? DS.ShellConfig.load() : {};
      let hostLine;
      try {
        const r = await DS.ShellExecutor.ping();
        hostLine =
          "Host: v" +
          (r && r.version ? r.version : "?") +
          " (" +
          (r && r.platform ? r.platform : "?") +
          ")";
      } catch (err) {
        hostLine =
          "Host: " + (err && err.message ? err.message : "unavailable");
      }
      const wsName =
        window.DSWorkspace && window.DSWorkspace.getName
          ? window.DSWorkspace.getName()
          : null;
      const wsPath =
        wsName && DS.ShellConfig ? DS.ShellConfig.getWorkspacePath(wsName) : null;
      return {
        ok: true,
        message:
          hostLine +
          "\nPolicy: " + (cfg.policy || "manual") +
          "\nAuto-send: " + (cfg.autoSend || "never") +
          "\nWorkspace: " + (wsName || "(none)") +
          (wsPath ? "\nWorkspace path: " + wsPath : ""),
      };
    },
  });

  Commands.register({
    name: "style",
    aliases: ["ui-style"],
    description: "Switch extension UI style: /style instrument (01) | editorial (02) | toggle",
    run(args) {
      if (!DS.Appearance) {
        return { ok: false, error: "Appearance bridge not loaded." };
      }
      const action = String(args[0] || "toggle").toLowerCase();
      if (action === "toggle") {
        const next = DS.Appearance.toggleStyle();
        return {
          ok: true,
          message: "UI style switched to " + (next === "instrument" ? "01 · Signal Instrument" : "02 · Editorial Drafting") + ".",
        };
      }
      const normalized = DS.Appearance.normalizeStyle(action);
      if (!normalized) {
        return { ok: false, error: "Usage: /style instrument (or 01) | editorial (or 02) | toggle" };
      }
      DS.Appearance.setStyle(normalized);
      return {
        ok: true,
        message: "UI style set to " + (normalized === "instrument" ? "01 · Signal Instrument" : "02 · Editorial Drafting") + ".",
      };
    },
  });

  Commands.register({
    name: "clear-files",
    description: "Clear the captured file index (fixes inflated token meter)",
    run() {
      if (DS.FileInterceptor && typeof DS.FileInterceptor.resetFiles === "function") {
        DS.FileInterceptor.resetFiles();
        return { ok: true, message: "File capture index cleared." };
      }
      return { ok: false, error: "FileInterceptor not loaded." };
    },
  });

  Commands.register({
    name: "workspaces",
    description: "List every registered workspace and how many chats are bound to each",
    run() {
      const reg = DS.WorkspaceRegistry;
      if (!reg) return { ok: false, error: "workspace-registry.js not loaded." };
      const workspaces = reg.list();
      if (workspaces.length === 0) {
        return {
          ok: true,
          message:
            "No workspaces registered. Open the toolbar picker to attach a folder.",
        };
      }
      const lines = ["Workspaces:"];
      for (const ws of workspaces) {
        const chats = reg.getChatsFor(ws.id);
        const isDefault = reg.getDefault() === ws.id ? " *" : "";
        const abs = ws.absPath ? "  (" + ws.absPath + ")" : "";
        lines.push(
          "  " +
            ws.name +
            isDefault +
            abs +
            "  [" +
            chats.length +
            " chat" +
            (chats.length === 1 ? "" : "s") +
            "]"
        );
      }
      lines.push("");
      lines.push("Asterisk marks the default workspace for new chats.");
      return { ok: true, message: lines.join("\n") };
    },
  });

  Commands.register({
    name: "workspace-chats",
    aliases: ["chats-by-workspace"],
    description: "List chats grouped by workspace",
    run() {
      const reg = DS.WorkspaceRegistry;
      if (!reg) return { ok: false, error: "workspace-registry.js not loaded." };
      const workspaces = reg.list();
      if (workspaces.length === 0) {
        return { ok: true, message: "No workspaces registered yet." };
      }
      const lines = [];
      for (const ws of workspaces) {
        const chats = reg.getChatsFor(ws.id);
        if (chats.length === 0) continue;
        lines.push("[" + ws.name + "]");
        for (const c of chats) {
          lines.push(
            "  " + (c.title || "(untitled)") + "  <" + c.chatId + ">"
          );
        }
        lines.push("");
      }
      if (lines.length === 0) {
        return { ok: true, message: "No chats bound to any workspace." };
      }
      return { ok: true, message: lines.join("\n").trimEnd() };
    },
  });

  Commands.register({
    name: "diag",
    description: "Show notification and chat-state-watcher diagnostics",
    run() {
      const lines = [];
      try {
        const perms = chrome.runtime.getManifest().permissions || [];
        lines.push("Manifest permissions: " + perms.join(", "));
        lines.push(
          "  notifications: " +
            (perms.includes("notifications") ? "PRESENT" : "MISSING — fix manifest.json and reload the extension")
        );
      } catch (err) {
        lines.push("Manifest read failed: " + (err && err.message ? err.message : err));
      }
      lines.push("");
      if (DS.Notifications) {
        const d = DS.Notifications.getDiagnostics();
        lines.push("Notifications module: loaded");
        lines.push("  enabled:            " + d.enabled);
        lines.push("  chromeNotifications:" + " " + d.chromeNotifications);
        lines.push("  webNotifications:   " + d.webNotifications);
        lines.push("  webPermission:      " + d.webPermission);
      } else {
        lines.push("Notifications module: NOT LOADED");
      }
      if (DS.ChatStateWatcher) {
        lines.push("");
        lines.push("ChatStateWatcher: loaded");
        try {
          const info = DS.ChatStateWatcher.debug();
          lines.push("  messages:          " + info.messages);
          lines.push("  stableCount:       " + info.stableCount);
          lines.push("  sawChange:         " + info.sawChange);
          lines.push("  notified:          " + info.notified);
          lines.push("  errors:            " + info.errors);
          lines.push("  continueBtns:      " + info.continueBtns);
        } catch (err) {
          lines.push("  debug() failed: " + (err && err.message ? err.message : err));
        }
      } else {
        lines.push("");
        lines.push("ChatStateWatcher: NOT LOADED");
      }
      return { ok: true, message: lines.join("\n") };
    },
  });

  Commands.register({
    name: "notify-test",
    description: "Fire a test notification (verifies permission + background bridge)",
    async run() {
      if (!DS.Notifications) {
        return { ok: false, error: "notifications.js not loaded — check manifest.json array." };
      }
      const res = await DS.Notifications.test(
        "Test notification",
        "If you see this OS toast, notifications work."
      );
      return res && res.ok
        ? { ok: true, message: "Notification dispatched (" + (res.via || "chrome") + ")." }
        : { ok: false, error: (res && res.error) || "No notification path available." };
    },
  });

  Commands.register({
    name: "watch-status",
    description: "Detailed ChatStateWatcher state + focus + notification diagnostics",
    run() {
      if (!DS.ChatStateWatcher) return { ok: false, error: "Watcher not loaded." };
      const s = DS.ChatStateWatcher.status();
      const lines = [];
      lines.push("messages:     " + s.messages);
      lines.push("lastTextLen:  " + s.lastTextLen);
      lines.push("hash:         " + (s.hash ? String(s.hash).slice(0, 40) : "(none)"));
      lines.push("changeCount:  " + s.changeCount + "  (need >= " + 2 + " to fire)");
      lines.push("stableCount:  " + s.stableCount);
      lines.push("notified:     " + s.notified);
      lines.push("hidden:       " + s.hidden);
      lines.push("hasFocus:     " + s.hasFocus + "  " + (s.hasFocus && !s.hidden ? "(will skip notify — switch tab)" : ""));
      if (s.notifications) {
        lines.push("notif.enabled: " + s.notifications.enabled);
        lines.push("notif.chrome:  " + s.notifications.chromeNotifications);
      }
      return { ok: true, message: lines.join("\n") };
    },
  });

  Commands.register({
    name: "force-finish",
    description: "Force fire a finish notification (bypasses throttle + focus gate)",
    run() {
      if (!DS.ChatStateWatcher) return { ok: false, error: "Watcher not loaded." };
      DS.ChatStateWatcher.forceNotify("finish");
      return {
        ok: true,
        message:
          "Force fired 'finish'. If no OS toast appears, the problem is " +
          "the browser ↔ OS bridge (see service worker console), not the watcher.",
      };
    },
  });

  Commands.register({
    name: "watch-debug",
    description: "Toggle ChatStateWatcher console logging: /watch-debug on|off",
    run(args) {
      if (!DS.ChatStateWatcher) return { ok: false, error: "Watcher not loaded." };
      const on = !args[0] || args[0] === "on";
      DS.ChatStateWatcher.setDebug(on);
      return { ok: true, message: "Watcher debug " + (on ? "ON" : "OFF") + "." };
    },
  });

  Commands.register({
    name: "workspace",
    description: "Open the workspace picker",
    run() {
      if (!DS.WorkspacePicker) {
        return { ok: false, error: "workspace-picker.js not loaded." };
      }
      const btn = document.querySelector("." + DS.WorkspacePicker.BUTTON_CLASS);
      if (btn) btn.click();
      return { ok: true, message: "Workspace picker toggled." };
    },
  });

  const Palette = {
    el: null,
    _outside: null,

    toggle() {
      if (this.el) this.close();
      else this.open();
    },

    open() {
      if (this.el) return;
      const el = document.createElement("div");
      el.className = "ds-command-palette";
      el.innerHTML = `
        <div class="ds-command-palette__box" data-ds-anim="in" role="dialog" aria-label="Commands">
          <input class="ds-command-palette__input" type="text" autocomplete="off"
                 spellcheck="false" placeholder="Type a command… e.g. /commit" />
          <div class="ds-command-palette__suggestions"></div>
          <div class="ds-command-palette__result" hidden></div>
          <div class="ds-command-palette__hint">Enter to run · Esc to close · ↑↓ to navigate</div>
        </div>
      `;
      document.body.appendChild(el);
      this.el = el;

      const input = el.querySelector(".ds-command-palette__input");
      const sugg = el.querySelector(".ds-command-palette__suggestions");
      const result = el.querySelector(".ds-command-palette__result");

      const showResult = (msg, isError) => {
        sugg.hidden = true;
        result.hidden = false;
        result.textContent = msg;
        result.classList.toggle("ds-command-palette__result--error", !!isError);
      };

      const clearResult = () => {
        result.hidden = true;
        result.textContent = "";
        result.classList.remove("ds-command-palette__result--error");
        sugg.hidden = false;
      };

      let selectedIndex = 0;

      const renderSuggestions = () => {
        const raw = input.value;
        const q = raw.replace(/^\//, "").split(/\s+/)[0].toLowerCase();
        const matches = Commands.list().filter((c) =>
          !q ? true : c.name.toLowerCase().startsWith(q),
        );
        sugg.innerHTML = "";
        selectedIndex = 0;
        matches.forEach((c, i) => {
          const item = document.createElement("div");
          item.className = "ds-command-palette__item";
          if (i === selectedIndex) item.classList.add("is-selected");
          const cmd = document.createElement("span");
          cmd.className = "ds-command-palette__cmd";
          cmd.textContent = "/" + c.name;
          const desc = document.createElement("span");
          desc.className = "ds-command-palette__desc";
          desc.textContent = c.description;
          item.appendChild(cmd);
          item.appendChild(desc);
          item.addEventListener("click", () => {
            input.value = "/" + c.name + " ";
            input.focus();
            clearResult();
            renderSuggestions();
          });
          sugg.appendChild(item);
        });
      };

      const moveSelection = (delta) => {
        const items = sugg.querySelectorAll(".ds-command-palette__item");
        if (items.length === 0) return;
        selectedIndex = (selectedIndex + delta + items.length) % items.length;
        items.forEach((it, i) =>
          it.classList.toggle("is-selected", i === selectedIndex),
        );
        const sel = items[selectedIndex];
        if (sel) sel.scrollIntoView({ block: "nearest" });
      };

      const stopAll = (e) => e.stopPropagation();
      input.addEventListener("keydown", stopAll);
      input.addEventListener("keyup", stopAll);
      input.addEventListener("keypress", stopAll);
      el.addEventListener("mousedown", (e) => {
        if (e.target === el) this.close();
      });

      input.addEventListener("input", () => {
        clearResult();
        renderSuggestions();
      });

      input.addEventListener("keydown", async (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          this.close();
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          moveSelection(1);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          moveSelection(-1);
          return;
        }
        if (e.key === "Tab") {
          const items = sugg.querySelectorAll(".ds-command-palette__item");
          const sel = items[selectedIndex];
          if (sel) {
            e.preventDefault();
            const name = sel
              .querySelector(".ds-command-palette__cmd")
              .textContent.replace(/^\//, "");
            input.value = "/" + name + " ";
            clearResult();
            renderSuggestions();
          }
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const value = input.value.trim();
          if (!value) return;
          const res = await Commands.run(value);
          if (!res) return;
          if (res.ok) {
            showResult(res.message || "OK", false);
            if (DS.SkillsPanel) DS.SkillsPanel.renderButton();
            if (DS.ModeButton) DS.ModeButton.render();
          } else {
            showResult(res.error || "Error", true);
          }
        }
      });

      setTimeout(() => {
        document.addEventListener(
          "mousedown",
          (this._outside = (ev) => {
            if (this.el && !this.el.contains(ev.target)) this.close();
          }),
          true,
        );
      }, 0);

      renderSuggestions();
      input.focus();
    },

    close() {
      if (!this.el) return;
      this.el.remove();
      this.el = null;
      if (this._outside) {
        document.removeEventListener("mousedown", this._outside, true);
        this._outside = null;
      }
    },
  };

  DS.Commands = Commands;
  DS.CommandPalette = Palette;

  // Notify order-independent consumers (composer-commands.js) that the
  // registry is now available.
  window.dispatchEvent(new CustomEvent("ds:commands-ready"));
})();
