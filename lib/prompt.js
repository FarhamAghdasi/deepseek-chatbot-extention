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

      // Character persona block follows the active appearance style. It is
      // tracked independently of Plan/Build mode so the persona applies in
      // normal chats (MODE_OFF) too, not only when a mode is active.
      const personaStyle =
        DS.Appearance && typeof DS.Appearance.getStyle === "function"
          ? DS.Appearance.getStyle()
          : "";
      // Resolve the persona prompt through the character registry so both
      // built-in characters (whose prompts live in CONFIG.CHARACTER_PERSONAS)
      // and custom user-defined characters work uniformly.
      let personaBlock = "";
      if (DS.Characters && DS.Characters.get && DS.Characters.getPersona) {
        const character = DS.Characters.get(personaStyle);
        if (character) {
          personaBlock = DS.Characters.getPersona(character);
        }
      }
      if (!personaBlock && CONFIG.CHARACTER_PERSONAS && CONFIG.CHARACTER_PERSONAS[personaStyle]) {
        personaBlock = CONFIG.CHARACTER_PERSONAS[personaStyle];
      }
      // Hash the persona text into the signature so any edit to the persona
      // forces a re-send on the next message in existing chats.
      let personaHash = "";
      if (personaBlock) {
        let h = 5381;
        for (let i = 0; i < personaBlock.length; i++) {
          h = ((h << 5) + h + personaBlock.charCodeAt(i)) | 0;
        }
        personaHash = (h >>> 0).toString(36);
      }
      const personaSigForChat = personaBlock
        ? personaStyle + "." + personaHash
        : "";
      state.sentPersonas = state.sentPersonas || {};
      const prevPersona = state.sentPersonas[chatId] || "";
      const personaChanged = forceAll || prevPersona !== personaSigForChat;

      const rulesSig = "v" + (CONFIG.RULES_VERSION || "1");
      const modeSig = state.mode;
      const shellSig = shellOn ? "shell" : "noshell";

      const prevRules = state.sentRules[chatId] || null;
      const storedModes = state.sentModes[chatId];
      // Normalize legacy string or array entries into { history, last } so we
      // keep sending the full mode prompt only once per chat (saving tokens),
      // while ALWAYS emitting a concise switch directive whenever the active
      // mode changes back to a previously used mode (e.g. Plan -> Build -> Plan).
      const modeState = Array.isArray(storedModes)
        ? { history: storedModes.map(String), last: storedModes.length ? String(storedModes[storedModes.length - 1]) : null }
        : storedModes && typeof storedModes === "object"
          ? {
              history: Array.isArray(storedModes.history) ? storedModes.history.map(String) : [],
              last: storedModes.last ? String(storedModes.last) : null,
            }
          : storedModes
            ? { history: [String(storedModes)], last: String(storedModes) }
            : { history: [], last: null };
      const modeAlreadySent = modeState.history.includes(String(modeSig));
      const modeChanged = modeState.last !== String(modeSig);
      const prevShell = state.sentShells[chatId] || null;

      const SWITCH_DIRECTIVES = {
        [CONFIG.MODE_PLAN]: "[MODE: PLAN]\nSwitched back to PLAN mode. Follow the PLAN rules from earlier in this chat: plan only, do NOT write or modify code yet.",
        [CONFIG.MODE_BUILD]: "[MODE: BUILD]\nSwitched back to BUILD mode. Follow the BUILD rules from earlier in this chat: produce concrete, runnable code and diffs now.",
        [CONFIG.MODE_COMPACT]: "[MODE: COMPACT]\nSwitched back to COMPACT mode. Output ONLY the summary wrapped in [COMPACT]...[/COMPACT].",
      };

      if (state.mode !== CONFIG.MODE_OFF && (forceAll || prevRules !== rulesSig)) {
        parts.push(CONFIG.GLOBAL_RULES);
      }
      // Persona runs independent of the mode gate so it applies in normal
      // chats (MODE_OFF) too. Still follows the same "send once, then only
      // on change" contract as the other blocks.
      if (personaChanged && personaBlock) {
        parts.push(personaBlock);
      }
      if (state.mode !== CONFIG.MODE_OFF) {
        if (forceAll || !modeAlreadySent) {
          parts.push(CONFIG.MODE_PROMPTS[state.mode]);
        } else if (modeChanged && SWITCH_DIRECTIVES[state.mode]) {
          parts.push(SWITCH_DIRECTIVES[state.mode]);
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
        personaSignature: personaSigForChat,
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
          : stored && typeof stored === "object" && Array.isArray(stored.history)
            ? stored.history.map(String)
            : stored ? [String(stored)] : [];
        if (!history.includes(String(meta.modeSignature))) {
          history.push(String(meta.modeSignature));
        }
        state.sentModes[chatId] = { history, last: String(meta.modeSignature) };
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
      // Persona is tracked separately from rules so it can fire even when
      // mode is OFF. An empty string tracks "no persona active", so switching
      // Editorial -> Rias will re-send correctly.
      if (meta.personaSignature !== undefined) {
        state.sentPersonas = state.sentPersonas || {};
        state.sentPersonas[chatId] = meta.personaSignature;
        if (Storage.saveSentPersonas) Storage.saveSentPersonas(state.sentPersonas);
      }
    },
  };

  DS.Prompt = Prompt;
})();