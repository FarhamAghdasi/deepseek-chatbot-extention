/**
 * Prompt builder: assembles the prefix that gets prepended to the outgoing
 * user message (skills delta + mode + global rules).
 */
(function () {
  "use strict";
  const DS = window.DS;
  const { CONFIG, Storage, state, utils } = DS;

  const Prompt = {
    /**
     * Build the prefix for the next message.
     * Returns { text, skillsIncluded, chatId }.
     */
    build(opts) {
      const quiet = !!(opts && opts.quiet);
      const forceAll = !!(opts && opts.forceAll);
      const parts = [];
      const chatId = utils.getChatId();
      if (utils.isChatDisabled && utils.isChatDisabled(chatId)) {
        return {
          text: "",
          skillsIncluded: [],
          chatId,
          rulesSignature: null,
          modeSignature: null,
          shellSignature: null,
          disabled: true,
        };
      }
      const alreadySent = new Set(state.sentChats[chatId] || []);

      // 1) Skills delta: any active skill not yet sent for this chat.
      const skillsToSend = [];
      for (const name of state.activeSkills) {
        if (!alreadySent.has(name)) {
          const skill = DS.Skills.getByName(name);
          if (skill && skill.loaded) skillsToSend.push(skill);
        }
      }

      if (skillsToSend.length > 0) {
        parts.push(
          skillsToSend
            .map((s) => `[SKILL: ${s.name}]\n${s.content}\n[/SKILL]`)
            .join("\n\n")
        );
      }

      // 2) Workspace context is sent only when it changes for this chat.
      // Repeating an identical workspace name/path on every message wastes
      // tokens, especially after mode switching.
      state.sentWorkspaces = state.sentWorkspaces || {};
      const prevWorkspace = state.sentWorkspaces[chatId] || null;
      let workspaceSignature = "none";
      try {
        const wsInfo =
          window.DSWorkspace && typeof window.DSWorkspace.getInfo === "function"
            ? window.DSWorkspace.getInfo()
            : null;
        if (wsInfo && wsInfo.name) {
          let wsLine = "[WORKSPACE: " + wsInfo.name + "]";
          if (wsInfo.id) wsLine += "\n[WORKSPACE_ID: " + wsInfo.id + "]";
          const abs =
            wsInfo.absPath ||
            (DS.ShellConfig && typeof DS.ShellConfig.getWorkspacePath === "function"
              ? DS.ShellConfig.getWorkspacePath(wsInfo.name)
              : null);
          if (abs) wsLine += "\n[WORKSPACE_PATH: " + abs + "]";
          workspaceSignature = JSON.stringify({ id: wsInfo.id || "", name: wsInfo.name, path: abs || "" });
          if (forceAll || prevWorkspace !== workspaceSignature) parts.push(wsLine);
        } else if (prevWorkspace && prevWorkspace !== "none") {
          // Explicitly revoke a stale workspace context after detaching it.
          parts.push("[WORKSPACE: none]\nNo workspace folder is currently attached to this chat.");
        }
      } catch (_) {
        // Workspace context is best-effort; never break prompt building.
      }

      // Shell is only advertised while it is enabled and not blocked.
      // Shell is only advertised while it is enabled and not blocked.
      const shellCfg = DS.ShellConfig ? DS.ShellConfig.load() : null;
      const shellOn =
        !!shellCfg && shellCfg.enabled !== false && shellCfg.policy !== "blocked";

      state.sentRules = state.sentRules || {};
      state.sentModes = state.sentModes || {};
      state.sentShells = state.sentShells || {};

      const rulesSig = "v" + (CONFIG.RULES_VERSION || "1");
      const modeSig = state.mode;
      const shellSig = shellOn ? "shell" : "noshell";

      const prevRules = state.sentRules[chatId] || null;
      const storedModes = state.sentModes[chatId];
      // Older builds stored a single string (the most recent mode). Migrate
      // that value in memory to a history so switching back won't resend it.
      const sentModesForChat = Array.isArray(storedModes)
        ? storedModes.map(String)
        : storedModes ? [String(storedModes)] : [];
      const modeAlreadySent = sentModesForChat.includes(String(modeSig));
      const prevShell = state.sentShells[chatId] || null;

      // Each unique rules/mode/shell block is sent at most once per chat.
      // Switching modes no longer re-injects an earlier mode prompt and burns
      // tokens; a mode that has never been used in this chat is still added.
      if (state.mode !== CONFIG.MODE_OFF) {
        if (forceAll || prevRules !== rulesSig) {
          parts.push(CONFIG.GLOBAL_RULES);
        }
        if (forceAll || !modeAlreadySent) {
          parts.push(CONFIG.MODE_PROMPTS[state.mode]);
        }
        if (shellOn && (forceAll || prevShell !== shellSig)) {
          parts.push(CONFIG.SHELL_PROMPT);
        }
      }

      const prefix =
        parts.length > 0 ? parts.join("\n\n") + "\n\n[USER MESSAGE]\n" : "";

      if (!quiet) {
        console.log("[DS-Mode] Prompt.build", {
          mode: state.mode,
          activeSkills: Array.from(state.activeSkills),
          alreadySent: Array.from(alreadySent),
          skillsToSend: skillsToSend.map((s) => s.name),
          hasPrefix: prefix.length > 0,
          prefixLength: prefix.length,
          chatId,
        });
      }

      return {
        text: prefix,
        skillsIncluded: skillsToSend.map((s) => s.name),
        chatId,
        rulesSignature: state.mode === CONFIG.MODE_OFF ? null : rulesSig,
        modeSignature: state.mode === CONFIG.MODE_OFF ? null : modeSig,
        shellSignature: state.mode === CONFIG.MODE_OFF || !shellOn ? null : shellSig,
        workspaceSignature,
      };
    },

    markSent(chatId, skillNames, meta) {
      if (!state.sentChats[chatId]) state.sentChats[chatId] = [];
      for (const n of skillNames) {
        if (!state.sentChats[chatId].includes(n)) {
          state.sentChats[chatId].push(n);
        }
      }
      Storage.saveSentChats(state.sentChats);

      if (!meta) return;
      state.sentRules = state.sentRules || {};
      state.sentModes = state.sentModes || {};
      state.sentShells = state.sentShells || {};
      if (meta.rulesSignature) {
        state.sentRules[chatId] = meta.rulesSignature;
        if (Storage.saveSentRules) Storage.saveSentRules(state.sentRules);
      }
      if (meta.modeSignature) {
        const stored = state.sentModes[chatId];
        const history = Array.isArray(stored)
          ? stored.map(String)
          : stored ? [String(stored)] : [];
        if (!history.includes(String(meta.modeSignature))) {
          history.push(String(meta.modeSignature));
        }
        state.sentModes[chatId] = history;
        if (Storage.saveSentModes) Storage.saveSentModes(state.sentModes);
      }
      if (meta.shellSignature) {
        state.sentShells[chatId] = meta.shellSignature;
        if (Storage.saveSentShells) Storage.saveSentShells(state.sentShells);
      }
      if (meta.workspaceSignature) {
        state.sentWorkspaces = state.sentWorkspaces || {};
        state.sentWorkspaces[chatId] = meta.workspaceSignature;
        if (Storage.saveSentWorkspaces) Storage.saveSentWorkspaces(state.sentWorkspaces);
      }
    },
  };

  DS.Prompt = Prompt;
})();