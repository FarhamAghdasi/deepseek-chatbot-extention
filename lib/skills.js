/**
 * Skills loader. Reads skills/index.json + skills/<name>/SKILL.md.
 */
(function () {
  "use strict";
  const DS = window.DS;
  const { CONFIG, state } = DS;

  const Skills = {
    async loadIndex() {
      try {
        const url = chrome.runtime.getURL(CONFIG.SKILLS_INDEX_URL);
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error("index.json not found");
        const data = await res.json();
        return Array.isArray(data.skills) ? data.skills : [];
      } catch (err) {
        console.warn("[DS-Mode] Failed to load skills index:", err);
        return [];
      }
    },

    async loadOne(name) {
      try {
        const url = chrome.runtime.getURL(
          CONFIG.SKILL_BASE_URL + name + "/SKILL.md"
        );
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error("SKILL.md not found for " + name);
        const content = await res.text();
        return { name, content, loaded: true };
      } catch (err) {
        console.warn("[DS-Mode] Failed to load skill:", name, err);
        return { name, content: "", loaded: false };
      }
    },

    async loadAll() {
      const names = await this.loadIndex();
      const results = await Promise.all(names.map((n) => this.loadOne(n)));
      state.availableSkills = results;
      return results;
    },

    async reload() {
      state.availableSkills = [];
      return this.loadAll();
    },

    getByName(name) {
      return state.availableSkills.find((s) => s.name === name);
    },
  };

  DS.Skills = Skills;
})();