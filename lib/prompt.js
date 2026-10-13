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
      const parts = [];
      const chatId = utils.getChatId();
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

      // 2) Mode + global rules (only if mode is active).
      if (state.mode !== CONFIG.MODE_OFF) {
        parts.push(CONFIG.GLOBAL_RULES);
        parts.push(CONFIG.MODE_PROMPTS[state.mode]);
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
      };
    },

    markSent(chatId, skillNames) {
      if (!state.sentChats[chatId]) state.sentChats[chatId] = [];
      for (const n of skillNames) {
        if (!state.sentChats[chatId].includes(n)) {
          state.sentChats[chatId].push(n);
        }
      }
      Storage.saveSentChats(state.sentChats);
    },
  };

  DS.Prompt = Prompt;
})();