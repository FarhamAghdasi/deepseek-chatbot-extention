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
          (c.aliases || []).some((a) => a.toLowerCase() === n)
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
        return { ok: false, error: "Unknown command: /" + name + ". Try /help." };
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
      return { ok: true, message: "Available commands:\n\n" + lines.join("\n") };
    },
  });

  Commands.register({
    name: "commit",
    description:
      "Snapshot the workspace, write the diff to .ds-commit-diff.patch and the clipboard, then copy the commit prompt",
    async run() {
      if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
        return {
          ok: false,
          error:
            'No workspace folder attached. Click "Attach folder" in the Diffs panel first.',
        };
      }
      if (!DS.WorkspaceSnapshot) {
        return { ok: false, error: "workspace-snapshot.js not loaded." };
      }

      let diff;
      try {
        diff = await DS.WorkspaceSnapshot.diffAgainstLast();
      } catch (err) {
        return {
          ok: false,
          error: "Snapshot failed: " + (err && err.message ? err.message : err),
        };
      }

      const changeCount = diff.added.length + diff.modified.length + diff.deleted.length;
      if (changeCount === 0) {
        return {
          ok: false,
          error:
            "No changes since last snapshot. Use /snapshot save to reset the baseline.",
        };
      }

      const PATCH_PATH = ".ds-commit-diff.patch";
      let wroteFile = false;
      try {
        await window.DSWorkspace.writeFile(PATCH_PATH, diff.patch);
        wroteFile = true;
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
        "Diff" +
        (wroteFile ? ` (also saved to ${PATCH_PATH})` : "") +
        ":\n\n" +
        diff.patch;

      let copied = false;
      try {
        await navigator.clipboard.writeText(prompt);
        copied = true;
      } catch (_) {
        copied = false;
      }

      try {
        const fresh = await DS.WorkspaceSnapshot.take();
        await DS.WorkspaceSnapshot.saveBaseline(fresh);
      } catch (err) {
        console.warn("[DS-Mode] Failed to save new baseline:", err);
      }

      // Auto-paste the commit prompt into the composer and submit it. Deferred
      // so the caller's composer cleanup (clearComposer in composer-commands.js)
      // has run first — otherwise the pasted text would be wiped.
      let autoSent = false;
      if (copied && DS.Composer && typeof DS.Composer.pasteAndSend === "function") {
        autoSent = true;
        setTimeout(() => {
          DS.Composer.pasteAndSend(prompt).catch((err) => {
            console.warn("[DS-Mode] /commit auto-send failed:", err);
          });
        }, 250);
      }

      const details =
        `Added: ${diff.added.length}, Modified: ${diff.modified.length}, Deleted: ${diff.deleted.length}` +
        (wroteFile ? `\nPatch written to: ${PATCH_PATH}` : "") +
        (copied
          ? autoSent
            ? "\nPrompt copied and auto-sent to the chat."
            : "\nPrompt copied to clipboard. Paste it into DeepSeek to get the commit message."
          : "\nClipboard copy failed — copy the patch file manually.");

      return { ok: true, message: details };
    },
  });

  Commands.register({
    name: "apply",
    description: "Apply all pending in-chat diffs to the attached workspace folder",
    async run() {
      if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
        return { ok: false, error: "No workspace folder attached." };
      }
      const panel = DS.ApplyPanel;
      if (!panel || panel.rawDiffs.length === 0) {
        return { ok: false, error: "No in-chat diffs to apply." };
      }
      const r = await panel.applyAll();
      return {
        ok: true,
        message: `Applied ${r.ok} file(s)${r.fail ? `, ${r.fail} failed` : ""}.`,
      };
    },
  });

  for (const mode of ["plan", "build", "off"]) {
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
    description: "Toggle a skill: /skill <name> | /skill on|off <name> | /skill reload",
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
      if (!skill.loaded) return { ok: false, error: "Skill failed to load: " + name };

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
            (n === 1 ? "" : "s")
        );
      }
      lines.push("");
      lines.push(
        "Export one or more: /save @3   |   /save md @1,3,5   |   /save @last"
      );
      return { ok: true, message: lines.join("\n") };
    },
  });

  Commands.register({
    name: "snapshot",
    description:
      "/snapshot save        — save current tree as baseline\n" +
      "/snapshot list        — list saved snapshots\n" +
      "/snapshot restore [n] — restore workspace to a snapshot (default: latest)\n" +
      "/snapshot clear       — clear baseline (does NOT touch files)",
    async run(args) {
      if (!window.DSWorkspace || !window.DSWorkspace.isAttached()) {
        return { ok: false, error: "No workspace folder attached." };
      }
      if (!DS.WorkspaceSnapshot) {
        return { ok: false, error: "workspace-snapshot.js not loaded." };
      }
      const sub = (args[0] || "save").toLowerCase();

      if (sub === "save") {
        const snap = await DS.WorkspaceSnapshot.take();
        await DS.WorkspaceSnapshot.saveBaseline(snap);
        return {
          ok: true,
          message:
            "Snapshot saved (" +
            Object.keys(snap.files).length +
            " files). Previous baseline pushed to history.",
        };
      }

      if (sub === "list") {
        const hist = await DS.WorkspaceSnapshot.listHistory();
        const base = await DS.WorkspaceSnapshot.loadBaseline();
        const lines = [];
        if (base) {
          lines.push(
            "current baseline : " +
              new Date(base.takenAt).toLocaleString() +
              " (" +
              Object.keys(base.files || {}).length +
              " files)"
          );
        } else {
          lines.push("current baseline : (none)");
        }
        if (hist.length === 0) {
          lines.push("history          : (empty)");
        } else {
          lines.push("history:");
          hist.forEach((h) => {
            lines.push(
              `  [${h.index}] ${new Date(h.takenAt).toLocaleString()}  (${h.files} files)`
            );
          });
        }
        return { ok: true, message: lines.join("\n") };
      }

      if (sub === "restore" || sub === "revert") {
        const arg = args[1];
        const index = arg == null ? undefined : parseInt(arg, 10);
        if (arg != null && Number.isNaN(index)) {
          return { ok: false, error: "Usage: /snapshot restore [index]" };
        }
        try {
          const r = await DS.WorkspaceSnapshot.restore(index);
          return {
            ok: true,
            message:
              `Restored snapshot from ${new Date(r.restoredAt).toLocaleString()}.\n` +
              `Files restored: ${r.filesRestored}, files deleted: ${r.filesDeleted}.`,
          };
        } catch (err) {
          return {
            ok: false,
            error: "Restore failed: " + (err && err.message ? err.message : err),
          };
        }
      }

      if (sub === "clear") {
        await DS.WorkspaceSnapshot.clearBaseline();
        return { ok: true, message: "Baseline cleared." };
      }

      return {
        ok: false,
        error: "Unknown subcommand: " + sub + ". Try /snapshot save|list|restore|clear.",
      };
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
        <div class="ds-command-palette__box" role="dialog" aria-label="Commands">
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
          !q ? true : c.name.toLowerCase().startsWith(q)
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
          it.classList.toggle("is-selected", i === selectedIndex)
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
        if (e.key === "Escape") { e.preventDefault(); this.close(); return; }
        if (e.key === "ArrowDown") { e.preventDefault(); moveSelection(1); return; }
        if (e.key === "ArrowUp") { e.preventDefault(); moveSelection(-1); return; }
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
          true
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