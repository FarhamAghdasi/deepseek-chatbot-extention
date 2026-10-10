/**
 * Popup for the DeepSeek Mode extension.
 * Reads/writes the same localStorage state used by the content script.
 * Since localStorage is per-origin, we communicate via chrome.scripting
 * (executeScript) to read/write values inside the chat.deepseek.com tab.
 * Falls back to chrome.storage if no tab is available.
 */
(function () {
  "use strict";

  const CONFIG = {
    STORAGE_KEY: "ds_mode_extension_state",
    SKILLS_INDEX_URL: "skills/index.json",
    MODE_OFF: "off",
    MODE_PLAN: "plan",
    MODE_BUILD: "build",
  };

  function getActiveTab() {
    return new Promise((resolve) => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        resolve(tabs[0]);
      });
    });
  }

  function isDeepSeekUrl(url) {
    return typeof url === "string" && url.includes("chat.deepseek.com");
  }

  async function readStateFromTab(tabId) {
    return new Promise((resolve) => {
      chrome.scripting.executeScript(
        {
          target: { tabId },
          func: (key) => {
            try {
              const raw = localStorage.getItem(key);
              return raw ? JSON.parse(raw) : null;
            } catch (_) {
              return null;
            }
          },
          args: [CONFIG.STORAGE_KEY],
        },
        (results) => {
          if (chrome.runtime.lastError || !results || !results[0]) {
            resolve(null);
          } else {
            resolve(results[0].result);
          }
        }
      );
    });
  }

  async function writeStateToTab(tabId, state) {
    return new Promise((resolve) => {
      chrome.scripting.executeScript(
        {
          target: { tabId },
          func: (key, value) => {
            try {
              localStorage.setItem(key, JSON.stringify(value));
              // Notify content script to re-render buttons.
              window.dispatchEvent(
                new CustomEvent("ds-mode-change", { detail: value })
              );
            } catch (_) {
              /* ignore */
            }
          },
          args: [CONFIG.STORAGE_KEY, state],
        },
        () => resolve()
      );
    });
  }

  async function loadSkillsList() {
    try {
      const url = chrome.runtime.getURL(CONFIG.SKILLS_INDEX_URL);
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data.skills) ? data.skills : [];
    } catch (_) {
      return [];
    }
  }

  function renderSkills(names, pinned) {
    const container = document.getElementById("skills-list");
    container.innerHTML = "";
    if (names.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No skills found.";
      container.appendChild(empty);
      return;
    }
    for (const name of names) {
      const label = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = pinned.includes(name);
      cb.dataset.skill = name;
      label.appendChild(cb);
      label.appendChild(document.createTextNode(name));
      container.appendChild(label);
    }
  }

  let currentTabId = null;
  let currentState = { mode: CONFIG.MODE_OFF, pinnedSkills: [] };

  async function refresh() {
    const tab = await getActiveTab();
    if (!tab || !isDeepSeekUrl(tab.url)) {
      document.getElementById("mode-options").style.opacity = "0.4";
      document.getElementById("mode-options").style.pointerEvents = "none";
      document.getElementById("skills-list").innerHTML =
        '<div class="empty">Open chat.deepseek.com first.</div>';
      return;
    }

    currentTabId = tab.id;
    const saved = await readStateFromTab(tab.id);
    if (saved) {
      currentState.mode = saved.mode || CONFIG.MODE_OFF;
      currentState.pinnedSkills = saved.pinnedSkills || [];
    }

    // Render mode.
    for (const r of document.querySelectorAll('input[name="mode"]')) {
      r.checked = r.value === currentState.mode;
    }

    // Render skills.
    const names = await loadSkillsList();
    renderSkills(names, currentState.pinnedSkills);
  }

  async function persistAndRefresh() {
    if (currentTabId == null) return;
    await writeStateToTab(currentTabId, currentState);
  }

  document.addEventListener("DOMContentLoaded", async () => {
    await refresh();

    // Mode change.
    for (const r of document.querySelectorAll('input[name="mode"]')) {
      r.addEventListener("change", async (e) => {
        if (!e.target.checked) return;
        currentState.mode = e.target.value;
        await persistAndRefresh();
      });
    }

    // Skill pin toggle.
    document.getElementById("skills-list").addEventListener("change", async (e) => {
      const cb = e.target;
      if (cb.type !== "checkbox") return;
      const name = cb.dataset.skill;
      if (!name) return;
      const set = new Set(currentState.pinnedSkills);
      if (cb.checked) set.add(name);
      else set.delete(name);
      currentState.pinnedSkills = Array.from(set);
      await persistAndRefresh();
    });

    // Open chat button.
    document.getElementById("open-chat").addEventListener("click", () => {
      chrome.tabs.create({ url: "https://chat.deepseek.com/" });
    });
  });
})();