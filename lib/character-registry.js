/**
 * Character registry: built-in character themes (Rias, Marin) plus
 * user-defined custom characters stored in chrome.storage.local.
 *
 * A custom character has: id, name, fullName, imageDataUrl (or asset),
 * accent (hex), quotes[], longQuotes[], persona (string).
 *
 * The registry is the single source of truth for character data. Other
 * modules (widget, logo swap, prompt persona, appearance) query it.
 */
(function () {
  "use strict";
  if (window.__dsCharacterRegistryInstalled) return;
  window.__dsCharacterRegistryInstalled = true;

  const DS = window.DS;
  if (!DS) return;

  const STORAGE_KEY = "ds_mode_custom_characters";

  // Built-in characters. These cannot be edited or deleted. Their persona
  // prompts come from CONFIG.CHARACTER_PERSONAS and their images from
  // packaged assets. Quotes live here so the widget / logo swap have
  // everything in one place.
  const BUILT_IN = [
    {
      id: "rias",
      name: "Rias",
      fullName: "Rias Gremory",
      asset: "assets/rias.png",
      accent: "#b01030",
      builtIn: true,
      quotes: [
        "Kneel, servant.",
        "My adorable Ise~",
        "Crimson is my color.",
        "All yours tonight.",
        "Ufufu~♥",
      ],
      longQuotes: [
        "Kneel. You've earned my favor.",
        "My Switch-Princess belongs to you.",
        "Touch me all you want. Every inch is yours.",
        "Stay by my side tonight. That's an order.",
      ],
    },
    {
      id: "marin",
      name: "Marin",
      fullName: "Marin Kitagawa",
      asset: "assets/marin.png",
      accent: "#e11d74",
      builtIn: true,
      quotes: [
        "Cosplay time!",
        "Stare all you want~",
        "Gojo-kun~♥",
        "Like what you see?",
        "Let's get closer!",
      ],
      longQuotes: [
        "Let's cosplay together!",
        "Be honest — which one says 'ruin my life in the best way'?",
        "Wanna play the Pocky Game with me?",
        "You're staring, Gojo-kun~ Like what you see?",
      ],
    },
  ];

  let _custom = [];
  let _loaded = false;
  let _loadPromise = null;

  function _fire() {
    try {
      window.dispatchEvent(new CustomEvent("ds:characters-change"));
    } catch (_) {}
  }

  function _save() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: _custom }, () => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  function load() {
    if (_loadPromise) return _loadPromise;
    _loadPromise = new Promise((resolve) => {
      try {
        chrome.storage.local.get([STORAGE_KEY], (result) => {
          const list = result && result[STORAGE_KEY];
          _custom = Array.isArray(list) ? list : [];
          _loaded = true;
          _fire();
          resolve(_custom);
        });
      } catch (_) {
        _loaded = true;
        resolve(_custom);
      }
    });
    return _loadPromise;
  }

  function isBuiltIn(id) {
    return BUILT_IN.some((c) => c.id === id);
  }

  function list() {
    return [...BUILT_IN, ..._custom];
  }

  function get(id) {
    if (!id) return null;
    const found = BUILT_IN.find((c) => c.id === id);
    if (found) return found;
    return _custom.find((c) => c.id === id) || null;
  }

  function generateId() {
    return "custom-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
  }

  async function add(character) {
    const id = character.id || generateId();
    const entry = {
      id,
      name: String(character.name || "Custom Character").trim(),
      fullName: String(character.fullName || character.name || "Custom Character").trim(),
      imageDataUrl: character.imageDataUrl || null,
      accent: character.accent || "#b01030",
      quotes: Array.isArray(character.quotes) ? character.quotes.filter(Boolean) : [],
      longQuotes: Array.isArray(character.longQuotes) ? character.longQuotes.filter(Boolean) : [],
      persona: String(character.persona || ""),
      createdAt: Date.now(),
      builtIn: false,
    };
    _custom.push(entry);
    await _save();
    _fire();
    return entry;
  }

  async function update(id, patch) {
    if (isBuiltIn(id)) return null;
    const idx = _custom.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    _custom[idx] = { ..._custom[idx], ...patch, id }; // id cannot change
    await _save();
    _fire();
    return _custom[idx];
  }

  async function remove(id) {
    if (isBuiltIn(id)) return false;
    const idx = _custom.findIndex((c) => c.id === id);
    if (idx === -1) return false;
    _custom.splice(idx, 1);
    await _save();
    _fire();
    return true;
  }

  // Returns a URL string suitable for <img src>. Supports both data URLs
  // (custom characters) and packaged asset paths (built-ins).
  function getImageUrl(character) {
    if (!character) return "";
    if (character.imageDataUrl) return character.imageDataUrl;
    if (character.asset) {
      try {
        return chrome.runtime.getURL(character.asset);
      } catch (_) {
        return "";
      }
    }
    return "";
  }

  // Returns the persona prompt string for a character, or "" if none.
  // Built-in personas come from CONFIG.CHARACTER_PERSONAS and already
  // include the [PERSONA: ...] header. Custom personas are wrapped here.
  function getPersona(character) {
    if (!character) return "";
    if (character.builtIn && DS.CONFIG && DS.CONFIG.CHARACTER_PERSONAS) {
      return DS.CONFIG.CHARACTER_PERSONAS[character.id] || "";
    }
    if (character.persona) {
      const header = "[PERSONA: " + String(character.fullName || character.name || "CHARACTER").toUpperCase() + "]";
      return header + "\n" + character.persona.trim();
    }
    return "";
  }

  function listStyleIds() {
    return list().map((c) => c.id);
  }

  DS.Characters = {
    STORAGE_KEY,
    BUILT_IN,
    load,
    isBuiltIn,
    list,
    get,
    add,
    update,
    remove,
    getImageUrl,
    getPersona,
    listStyleIds,
    isLoaded: () => _loaded,
  };

  // Kick off initial load immediately so prompt/appearance can find it.
  load();
})();