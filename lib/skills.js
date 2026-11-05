/**
 * Skills loader. Reads skills/index.json + skills/<name>/SKILL.md.
 */
(function () {
  "use strict";
  const DS = window.DS;
  const { CONFIG, state } = DS;

  const Skills = {
    _loadingPromise: null,
    _loaded: false,
    _lastIndexLoadSucceeded: false,
    _lastAttemptAt: 0,
    _retryDelayMs: 2500,

    async loadIndex() {
      this._lastIndexLoadSucceeded = false;
      try {
        if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.getURL) {
          throw new Error("Extension runtime is unavailable.");
        }
        const url = chrome.runtime.getURL(CONFIG.SKILLS_INDEX_URL);
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error("index.json returned HTTP " + res.status);
        const data = await res.json();
        if (!data || !Array.isArray(data.skills)) {
          throw new Error("index.json must contain a skills array.");
        }
        this._lastIndexLoadSucceeded = true;
        return data.skills;
      } catch (err) {
        // An unavailable index is not an empty-but-successful skill library.
        // Keep the loader retryable so a transient extension-resource failure
        // does not permanently disable skill injection for this page session.
        console.warn("[DS-Mode] Failed to load skills index; it will be retried:", err);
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
      if (this._loadingPromise) return this._loadingPromise;
      this._lastAttemptAt = Date.now();
      this._loadingPromise = (async () => {
        const names = await this.loadIndex();
        const indexLoaded = this._lastIndexLoadSucceeded;
        const results = await Promise.all(names.map((n) => this.loadOne(n)));
        state.availableSkills = results;
        // If a listed SKILL.md is temporarily unavailable, retry on the next
        // ensureLoaded() instead of caching a partial library forever.
        this._loaded = indexLoaded && results.every((skill) => skill.loaded);
        return results;
      })();
      try {
        return await this._loadingPromise;
      } finally {
        this._loadingPromise = null;
      }
    },

    async ensureLoaded() {
      if (this._loaded) return state.availableSkills;
      if (this._loadingPromise) return this._loadingPromise;
      // Avoid hammering the extension resource loader while still allowing
      // transient failures to recover without requiring a page reload.
      if (this._lastAttemptAt && Date.now() - this._lastAttemptAt < this._retryDelayMs) {
        return state.availableSkills;
      }
      return this.loadAll();
    },

    async reload() {
      this._loaded = false;
      this._lastAttemptAt = 0;
      this._loadingPromise = null;
      state.availableSkills = [];
      return this.loadAll();
    },

    getByName(name) {
      return state.availableSkills.find((s) => s.name === name);
    },
  };

  DS.Skills = Skills;
})();