/**
 * DeepSeek Plan/Build Mode + Skills Extension - Content Script
 * Injects mode toggle (Off/Plan/Build) and a skills panel.
 * Prepends rules, mode prompt, and skill content to outgoing messages.
 * Skill content is sent only once per chat (or as a delta if new skills activate).
 */
(function () {
  "use strict";

  // ===========================================================================
  // CONFIG
  // ===========================================================================

  const CONFIG = {
    STORAGE_KEY: "ds_mode_extension_state",
    SESSION_KEY: "ds_skills_sent_chats",
    SKILLS_INDEX_URL: "skills/index.json",
    SKILL_BASE_URL: "skills/",
    MODE_OFF: "off",
    MODE_PLAN: "plan",
    MODE_BUILD: "build",
  };

  CONFIG.MODE_CYCLE = [CONFIG.MODE_OFF, CONFIG.MODE_PLAN, CONFIG.MODE_BUILD];

  CONFIG.GLOBAL_RULES = `
[GLOBAL RULES - ALWAYS APPLY]
1. All code comments MUST be written in English.
2. When modifying existing code, ALWAYS present changes as find/replace blocks.
   Format:
   <<<<<<< FIND
   ...original code...
   =======
   ...new code...
   >>>>>>> REPLACE
3. Never rewrite entire files unless explicitly asked; prefer minimal diffs.
4. Keep explanations concise and technical.
5. Before EVERY code block that creates, modifies, or deletes a file, output a
   file path marker line on its own, followed by a blank line, then the code
   block. Marker format (literal, no extra characters):
     [FILE: relative/path/to/file.ext]
   Example:

   [FILE: src/utils/helpers.js]

   \`\`\`javascript
   <<<<<<< FIND
   ...
   =======
   ...
   >>>>>>> REPLACE
   \`\`\`
`.trim();

  CONFIG.MODE_PROMPTS = {
    [CONFIG.MODE_PLAN]: `
[MODE: PLAN]
You are currently in PLAN mode.
- Do NOT write or modify code yet.
- Analyze the request, list assumptions, ask clarifying questions if needed.
- Produce a step-by-step plan with file names, function names, and logic outline.
- Wait for the user to switch to BUILD mode before producing code.
`.trim(),
    [CONFIG.MODE_BUILD]: `
[MODE: BUILD]
You are currently in BUILD mode.
- Produce concrete, runnable code.
- Follow the GLOBAL RULES for comments and find/replace format.
- After code, briefly explain what changed and why.
`.trim(),
  };

  CONFIG.MODE_META = {
    [CONFIG.MODE_OFF]: {
      label: "Mode: Off",
      title: "Extension disabled. Click to enable Plan mode.",
    },
    [CONFIG.MODE_PLAN]: {
      label: "Plan",
      title: "Plan mode: AI plans only. Click to switch to Build.",
    },
    [CONFIG.MODE_BUILD]: {
      label: "Build",
      title: "Build mode: AI writes code. Click to disable.",
    },
  };

  // ===========================================================================
  // STORAGE
  // ===========================================================================

  const Storage = {
    load() {
      try {
        const raw = localStorage.getItem(CONFIG.STORAGE_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
      } catch (_) {
        return null;
      }
    },
    save(data) {
      try {
        localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(data));
      } catch (_) {
        /* ignore */
      }
    },
    loadSentChats() {
      try {
        const raw = sessionStorage.getItem(CONFIG.SESSION_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    saveSentChats(data) {
      try {
        sessionStorage.setItem(CONFIG.SESSION_KEY, JSON.stringify(data));
      } catch (_) {
        /* ignore */
      }
    },
  };

  // ===========================================================================
  // STATE
  // ===========================================================================

  const state = {
    mode: CONFIG.MODE_OFF,
    // Skills available on disk: [{ name, content, loaded }]
    availableSkills: [],
    // Skills currently active in this session: Set<string>
    activeSkills: new Set(),
    // Skills pinned as always-on: Set<string>
    pinnedSkills: new Set(),
    // chatId -> Set<string> of skill names already sent in that chat
    sentChats: {},
  };

  function isValidMode(m) {
    return CONFIG.MODE_CYCLE.includes(m);
  }

  function getChatId() {
    // DeepSeek URLs: /a/chat/s/<id> or /chat/<id>
    const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
    return m ? m[1] : "default";
  }

  // ===========================================================================
  // SKILLS
  // ===========================================================================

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

  // ===========================================================================
  // PROMPT BUILDER
  // ===========================================================================

  const Prompt = {
    /**
     * Build the prefix for the next message.
     * Returns { text, skillsIncluded } where skillsIncluded is a list
     * of skill names added in this call (for delta tracking).
     */
    build() {
      const parts = [];
      const chatId = getChatId();
      const alreadySent = new Set(state.sentChats[chatId] || []);

      // 1) Skills delta: any active skill not yet sent for this chat.
      const skillsToSend = [];
      for (const name of state.activeSkills) {
        if (!alreadySent.has(name)) {
          const skill = Skills.getByName(name);
          if (skill && skill.loaded) {
            skillsToSend.push(skill);
          }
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

      const prefix = parts.length > 0 ? parts.join("\n\n") + "\n\n[USER MESSAGE]\n" : "";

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

  // ===========================================================================
  // DIFF RENDERER
  // Parses find/replace blocks in rendered code blocks, hides the raw <pre>,
  // and renders a two-column FIND/REPLACE viewer with copy buttons.
  // ===========================================================================

  const DiffRenderer = {
    DIFF_HEADER: /^\s*<{7}\s*FIND\s*$/,
    DIFF_SEP: /^\s*={7}\s*$/,
    DIFF_END: /^\s*>{7}\s*REPLACE\s*$/,

    parse(text) {
      const lines = text.split("\n");
      const find = [];
      const replace = [];
      let state = "idle";
      for (const line of lines) {
        if (state === "idle") {
          if (this.DIFF_HEADER.test(line)) state = "find";
        } else if (state === "find") {
          if (this.DIFF_SEP.test(line)) state = "sep";
          else find.push(line);
        } else if (state === "sep") {
          if (this.DIFF_END.test(line)) {
            state = "done";
            break;
          }
          replace.push(line);
        }
      }
      if (state !== "done") return null;
      return {
        find: find.join("\n"),
        replace: replace.join("\n"),
        unified:
          find.map((l) => "- " + l).join("\n") +
          (find.length && replace.length ? "\n" : "") +
          replace.map((l) => "+ " + l).join("\n"),
      };
    },

    processAll() {
      const blocks = document.querySelectorAll("div.md-code-block");
      for (const block of blocks) this.processOne(block);
    },

    processOne(block) {
      const pre = block.querySelector("pre");
      if (!pre) return;
      const text = pre.textContent || "";

      // Signature to detect content change during streaming.
      const sig = text.length + ":" + text.slice(-64);
      if (block.dataset.dsDiffSig === sig) return;
      block.dataset.dsDiffSig = sig;

      if (!text.includes("<<<<<<< FIND")) return;
      const diff = this.parse(text);
      if (!diff) return;

      // Remove any previous view.
      const oldView = block.querySelector(".ds-diff-view");
      if (oldView) oldView.remove();

      const view = this.buildView(diff);
      pre.style.display = "none";
      pre.after(view);

      this.addBannerButtons(block, diff);
    },

    buildView(diff) {
      const wrap = document.createElement("div");
      wrap.className = "ds-diff-view";
      wrap.setAttribute("dir", "ltr");
      wrap.appendChild(this.buildSide("FIND", diff.find, "find"));
      wrap.appendChild(this.buildSide("REPLACE", diff.replace, "replace"));
      return wrap;
    },

    buildSide(label, content, kind) {
      const side = document.createElement("div");
      side.className = "ds-diff-side ds-diff-side--" + kind;

      const header = document.createElement("div");
      header.className = "ds-diff-side__header";
      const lbl = document.createElement("span");
      lbl.textContent = label;
      header.appendChild(lbl);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "ds-diff-copy";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(content);
          copyBtn.textContent = "Copied!";
          setTimeout(() => (copyBtn.textContent = "Copy"), 1200);
        } catch (_) {
          /* ignore */
        }
      });
      header.appendChild(copyBtn);

      const body = document.createElement("pre");
      body.className = "ds-diff-side__content";
      body.textContent = content;

      side.appendChild(header);
      side.appendChild(body);
      return side;
    },

    addBannerButtons(block, diff) {
      const actions = block.querySelector(".md-code-block-banner ._246a029");
      if (!actions) return;
      if (actions.querySelector(".ds-diff-banner-group")) return;

      const mkBtn = (label, text) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ds-diff-banner-btn";
        b.textContent = label;
        b.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(text);
            const orig = b.textContent;
            b.textContent = "Copied!";
            setTimeout(() => (b.textContent = orig), 1200);
          } catch (_) {
            /* ignore */
          }
        });
        return b;
      };

      const group = document.createElement("div");
      group.className = "ds-diff-banner-group";
      group.appendChild(mkBtn("Copy FIND", diff.find));
      group.appendChild(mkBtn("Copy REPLACE", diff.replace));
      group.appendChild(mkBtn("Copy Patch", diff.unified));
      actions.appendChild(group);
    },
  };

  // ===========================================================================
  // FILE TRACKER
  // Scans for [FILE: path] markers in messages, hides them, attaches a badge to
  // the following code block, and shows a floating sidebar of active files.
  // ===========================================================================

  const FileTracker = {
    PATTERN: /\[FILE:\s*([^\]\r\n]+?)\s*\]/gi,
    files: [],
    sidebarEl: null,

    scanAll() {
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode: (n) => {
            if (!n.nodeValue || !n.nodeValue.includes("[FILE:")) {
              return NodeFilter.FILTER_REJECT;
            }
            const p = n.parentElement;
            if (!p || p.closest(".md-code-block")) {
              return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
          },
        }
      );
      const nodes = [];
      let node;
      while ((node = walker.nextNode())) nodes.push(node);
      for (const n of nodes) this.processTextNode(n);
      this.refreshSidebar();
    },

    processTextNode(textNode) {
      const raw = textNode.nodeValue;
      this.PATTERN.lastIndex = 0;
      const match = this.PATTERN.exec(raw);
      if (!match) return;
      const path = match[1].trim();

      // Find the closest block-level wrapper.
      let p = textNode.parentElement;
      while (p && !["P", "DIV", "LI"].includes(p.tagName)) p = p.parentElement;
      if (!p) return;
      if (p.dataset.dsFileMarkerDone === "1") return;

      // Only handle markers that are the sole content of the paragraph.
      if (p.textContent.trim() !== match[0].trim()) return;

      p.dataset.dsFileMarkerDone = "1";
      const block = this.findNextCodeBlock(p);
      p.style.display = "none";
      if (block) this.attachFileToBlock(block, path);
    },

    findNextCodeBlock(startEl) {
      let el = startEl.nextElementSibling;
      while (el) {
        if (el.matches && el.matches("div.md-code-block")) return el;
        const inner = el.querySelector && el.querySelector("div.md-code-block");
        if (inner) return inner;
        el = el.nextElementSibling;
      }
      const parent = startEl.parentElement;
      if (parent) {
        el = parent.nextElementSibling;
        while (el) {
          if (el.matches && el.matches("div.md-code-block")) return el;
          const inner = el.querySelector && el.querySelector("div.md-code-block");
          if (inner) return inner;
          el = el.nextElementSibling;
        }
      }
      return null;
    },

    attachFileToBlock(block, path) {
      if (block.dataset.dsFilePath === path) return;
      block.dataset.dsFilePath = path;

      // Insert file badge into the code block banner (next to language name).
      const bannerRow = block.querySelector(".md-code-block-banner ._121d384");
      if (bannerRow && !bannerRow.querySelector(".ds-file-badge")) {
        const badge = document.createElement("div");
        badge.className = "ds-file-badge";
        badge.title = path;
        badge.textContent = "\uD83D\uDCC4 " + path;
        bannerRow.insertBefore(badge, bannerRow.firstChild);
      }
    },

    refreshSidebar() {
      const blocks = document.querySelectorAll(
        "div.md-code-block[data-ds-file-path]"
      );
      const seen = new Set();
      this.files = [];
      for (const b of blocks) {
        const path = b.dataset.dsFilePath;
        if (seen.has(path)) continue;
        seen.add(path);
        this.files.push({ path, blockEl: b });
      }
      this.renderSidebar();
    },

    renderSidebar() {
      if (this.files.length === 0) {
        if (this.sidebarEl) this.sidebarEl.style.display = "none";
        return;
      }
      if (!this.sidebarEl) {
        this.sidebarEl = this.buildSidebar();
        document.body.appendChild(this.sidebarEl);
      }
      this.sidebarEl.style.display = "";

      const list = this.sidebarEl.querySelector(".ds-file-list");
      list.innerHTML = "";
      for (const f of this.files) {
        const item = document.createElement("div");
        item.className = "ds-file-item";
        item.title = f.path;
        item.textContent = f.path;
        item.addEventListener("click", () => {
          f.blockEl.scrollIntoView({ behavior: "smooth", block: "center" });
          f.blockEl.classList.add("ds-file-highlight");
          setTimeout(
            () => f.blockEl.classList.remove("ds-file-highlight"),
            1200
          );
        });
        list.appendChild(item);
      }

      const count = this.sidebarEl.querySelector(".ds-file-header__count");
      if (count) count.textContent = "(" + this.files.length + ")";
    },

    buildSidebar() {
      const panel = document.createElement("div");
      panel.className = "ds-file-sidebar";

      const header = document.createElement("div");
      header.className = "ds-file-header";
      const title = document.createElement("span");
      title.className = "ds-file-header__title";
      title.innerHTML =
        'Active Files <span class="ds-file-header__count"></span>';
      header.appendChild(title);

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "ds-file-header__toggle";
      toggle.textContent = "\u2212";
      toggle.addEventListener("click", () => {
        panel.classList.toggle("ds-file-sidebar--collapsed");
        toggle.textContent = panel.classList.contains(
          "ds-file-sidebar--collapsed"
        )
          ? "+"
          : "\u2212";
      });
      header.appendChild(toggle);
      panel.appendChild(header);

      const list = document.createElement("div");
      list.className = "ds-file-list";
      panel.appendChild(list);

      return panel;
    },
  };

  // ===========================================================================
  // UI: MODE BUTTON
  // ===========================================================================

  const BUTTON_CLASS = "ds-mode-toggle-button";
  const SKILLS_BUTTON_CLASS = "ds-skills-toggle-button";
  const SKILLS_PANEL_CLASS = "ds-skills-panel";

  function createModeButton() {
    const btn = document.createElement("div");
    btn.className = BUTTON_CLASS;
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    renderModeButton(btn);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = CONFIG.MODE_CYCLE.indexOf(state.mode);
      state.mode = CONFIG.MODE_CYCLE[(idx + 1) % CONFIG.MODE_CYCLE.length];
      persistState();
      renderModeButton(btn);
    });

    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        btn.click();
      }
    });

    return btn;
  }

  function renderModeButton(btn) {
    const meta = CONFIG.MODE_META[state.mode];
    btn.dataset.mode = state.mode;
    btn.innerHTML = `<span class="ds-mode-dot"></span><span>${meta.label}</span>`;
    btn.setAttribute("aria-pressed", state.mode !== CONFIG.MODE_OFF ? "true" : "false");
    btn.setAttribute("title", meta.title);
  }

  function persistState() {
    Storage.save({
      mode: state.mode,
      pinnedSkills: Array.from(state.pinnedSkills),
    });
  }

  // ===========================================================================
  // UI: SKILLS BUTTON + PANEL
  // ===========================================================================

  function createSkillsButton() {
    const btn = document.createElement("div");
    btn.className = SKILLS_BUTTON_CLASS;
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    btn.setAttribute("title", "Manage skills");
    renderSkillsButton(btn);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleSkillsPanel(btn);
    });

    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        btn.click();
      }
    });

    return btn;
  }

  function renderSkillsButton(btn) {
    const count = state.activeSkills.size;
    btn.innerHTML = `<span>⚙ Skills${count > 0 ? ` (${count})` : ""}</span>`;
    btn.dataset.active = count > 0 ? "true" : "false";
  }

  let skillsPanelEl = null;

  function toggleSkillsPanel(anchor) {
    if (skillsPanelEl) {
      skillsPanelEl.remove();
      skillsPanelEl = null;
      return;
    }
    skillsPanelEl = buildSkillsPanel();
    document.body.appendChild(skillsPanelEl);

    // Position the panel ABOVE the anchor (open upward).
    // Use visibility hidden first so we can measure its height.
    skillsPanelEl.style.position = "fixed";
    skillsPanelEl.style.visibility = "hidden";
    skillsPanelEl.style.left = "0px";
    skillsPanelEl.style.top = "0px";

    const rect = anchor.getBoundingClientRect();
    const panelRect = skillsPanelEl.getBoundingClientRect();
    const gap = 6;

    // Horizontal: align with anchor's left, clamp to viewport.
    let left = rect.left;
    const maxLeft = window.innerWidth - panelRect.width - 8;
    if (left > maxLeft) left = Math.max(8, maxLeft);

    // Vertical: place above the anchor. If it doesn't fit, place below.
    let top = rect.top - panelRect.height - gap;
    if (top < 8) {
      top = rect.bottom + gap;
    }

    skillsPanelEl.style.left = `${left}px`;
    skillsPanelEl.style.top = `${top}px`;
    skillsPanelEl.style.visibility = "visible";

    // Close on outside click.
    setTimeout(() => {
      const onDocClick = (ev) => {
        if (skillsPanelEl && !skillsPanelEl.contains(ev.target) && ev.target !== anchor) {
          skillsPanelEl.remove();
          skillsPanelEl = null;
          document.removeEventListener("mousedown", onDocClick, true);
        }
      };
      document.addEventListener("mousedown", onDocClick, true);
    }, 0);
  }

  function buildSkillsPanel() {
    const panel = document.createElement("div");
    panel.className = SKILLS_PANEL_CLASS;

    const header = document.createElement("div");
    header.className = "ds-skills-panel__header";
    header.textContent = "Skills";
    panel.appendChild(header);

    const list = document.createElement("div");
    list.className = "ds-skills-panel__list";

    if (state.availableSkills.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ds-skills-panel__empty";
      empty.textContent = "No skills found.";
      list.appendChild(empty);
    } else {
      for (const skill of state.availableSkills) {
        list.appendChild(buildSkillRow(skill));
      }
    }
    panel.appendChild(list);

    const footer = document.createElement("div");
    footer.className = "ds-skills-panel__footer";
    const reloadBtn = document.createElement("button");
    reloadBtn.textContent = "Reload from disk";
    reloadBtn.className = "ds-skills-panel__reload";
    reloadBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      reloadBtn.disabled = true;
      reloadBtn.textContent = "Loading...";
      await Skills.reload();
      // Reset sent tracking so skills are re-sent.
      state.sentChats = {};
      Storage.saveSentChats(state.sentChats);
      reloadBtn.disabled = false;
      reloadBtn.textContent = "Reload from disk";
      // Refresh panel.
      if (skillsPanelEl) {
        skillsPanelEl.remove();
        skillsPanelEl = null;
      }
      const anchor = document.querySelector("." + SKILLS_BUTTON_CLASS);
      if (anchor) toggleSkillsPanel(anchor);
      const skillsBtn = document.querySelector("." + SKILLS_BUTTON_CLASS);
      if (skillsBtn) renderSkillsButton(skillsBtn);
    });
    footer.appendChild(reloadBtn);
    panel.appendChild(footer);

    return panel;
  }

  function buildSkillRow(skill) {
    const row = document.createElement("div");
    row.className = "ds-skills-panel__row";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = state.activeSkills.has(skill.name);
    cb.disabled = !skill.loaded;
    cb.addEventListener("change", () => {
      if (cb.checked) state.activeSkills.add(skill.name);
      else state.activeSkills.delete(skill.name);
      const btn = document.querySelector("." + SKILLS_BUTTON_CLASS);
      if (btn) renderSkillsButton(btn);
    });

    const label = document.createElement("label");
    label.className = "ds-skills-panel__label";
    label.appendChild(cb);
    label.appendChild(document.createTextNode(" " + skill.name));
    if (!skill.loaded) {
      const warn = document.createElement("span");
      warn.className = "ds-skills-panel__warn";
      warn.textContent = " (missing)";
      label.appendChild(warn);
    }

    const pin = document.createElement("span");
    pin.className = "ds-skills-panel__pin";
    pin.textContent = state.pinnedSkills.has(skill.name) ? "★" : "☆";
    pin.title = "Pin as always-on";
    pin.addEventListener("click", () => {
      if (state.pinnedSkills.has(skill.name)) {
        state.pinnedSkills.delete(skill.name);
        state.activeSkills.delete(skill.name);
      } else {
        state.pinnedSkills.add(skill.name);
        state.activeSkills.add(skill.name);
      }
      persistState();
      pin.textContent = state.pinnedSkills.has(skill.name) ? "★" : "☆";
      cb.checked = state.activeSkills.has(skill.name);
      const btn = document.querySelector("." + SKILLS_BUTTON_CLASS);
      if (btn) renderSkillsButton(btn);
    });

    row.appendChild(label);
    row.appendChild(pin);
    return row;
  }

  // ===========================================================================
  // MOUNT
  // ===========================================================================

  function findToggleBar() {
    const known = document.querySelector("div._58b31c9");
    if (known) return known;

    const deepThink = Array.from(document.querySelectorAll("span")).find(
      (el) => el.textContent.trim() === "DeepThink"
    );
    if (deepThink) {
      return (
        deepThink.closest("div._58b31c9") ||
        deepThink.closest("div[class*='_58b']") ||
        deepThink.parentElement?.parentElement
      );
    }
    return null;
  }

  function mountButtons() {
    const bar = findToggleBar();
    if (!bar) return false;

    if (!bar.querySelector("." + BUTTON_CLASS)) {
      bar.appendChild(createModeButton());
    }
    if (!bar.querySelector("." + SKILLS_BUTTON_CLASS)) {
      bar.appendChild(createSkillsButton());
    }
    return true;
  }

  // ===========================================================================
  // COMPOSER INTERCEPTION
  // ===========================================================================

  let isInjecting = false;

  function getComposerTextarea() {
    return (
      document.querySelector('textarea[name="search"]') ||
      document.querySelector("textarea._27c9245") ||
      document.querySelector("textarea[placeholder='Message DeepSeek']")
    );
  }

  function setNativeValue(element, value) {
    const proto = Object.getPrototypeOf(element);
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(element, value);
    else element.value = value;
  }

  function attachComposerInterceptor() {
    const ta = getComposerTextarea();
    if (!ta || ta.dataset.dsModeIntercepted === "1") return !!ta;
    ta.dataset.dsModeIntercepted = "1";

    ta.addEventListener(
      "keydown",
      (e) => {
        if (isInjecting) return;
        if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) {
          return;
        }
        if (!hasAnythingToInject()) return;

        const value = ta.value;
        if (!value || !value.trim()) return;

        e.preventDefault();
        e.stopPropagation();

        const { text, skillsIncluded, chatId } = Prompt.build();
        Prompt.markSent(chatId, skillsIncluded);

        isInjecting = true;
        setNativeValue(ta, text + value);
        ta.dispatchEvent(new Event("input", { bubbles: true }));

        setTimeout(() => {
          const enterEvent = new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          });
          ta.dispatchEvent(enterEvent);
          isInjecting = false;
        }, 0);
      },
      true
    );
  }

  function hasAnythingToInject() {
    if (state.mode !== CONFIG.MODE_OFF) return true;
    const chatId = getChatId();
    const alreadySent = new Set(state.sentChats[chatId] || []);
    for (const name of state.activeSkills) {
      if (!alreadySent.has(name)) return true;
    }
    return false;
  }

  function attachSendButtonInterceptor() {
    if (document.__dsModeSendHook) return;
    document.__dsModeSendHook = true;

    document.addEventListener(
      "click",
      (e) => {
        if (isInjecting) return;
        if (!hasAnythingToInject()) return;

        const btn = e.target.closest(
          'div[role="button"]._52c986b, div[role="button"][class*="_52c986b"]'
        );
        if (!btn) return;

        const ta = getComposerTextarea();
        if (!ta) return;
        const value = ta.value;
        if (!value || !value.trim()) return;
        if (value.startsWith(CONFIG.GLOBAL_RULES.slice(0, 30))) return;

        e.preventDefault();
        e.stopPropagation();

        const { text, skillsIncluded, chatId } = Prompt.build();
        Prompt.markSent(chatId, skillsIncluded);

        isInjecting = true;
        setNativeValue(ta, text + value);
        ta.dispatchEvent(new Event("input", { bubbles: true }));

        setTimeout(() => {
          btn.click();
          isInjecting = false;
        }, 0);
      },
      true
    );
  }

  // ===========================================================================
  // OBSERVER
  // ===========================================================================

  function startObserver() {
    // Debounce the heavy DOM processing so streaming chunks are batched.
    let pending = false;
    const observer = new MutationObserver(() => {
      mountButtons();
      attachComposerInterceptor();
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        DiffRenderer.processAll();
        FileTracker.scanAll();
      }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    mountButtons();
    attachComposerInterceptor();
    attachSendButtonInterceptor();
    DiffRenderer.processAll();
    FileTracker.scanAll();
  }

  // ===========================================================================
  // BOOT
  // ===========================================================================

  async function boot() {
    // Load persisted state.
    const saved = Storage.load();
    if (saved) {
      if (isValidMode(saved.mode)) state.mode = saved.mode;
      if (Array.isArray(saved.pinnedSkills)) {
        state.pinnedSkills = new Set(saved.pinnedSkills);
        // Pinned skills are auto-active.
        for (const n of saved.pinnedSkills) state.activeSkills.add(n);
      }
    }

    // Load skills (async).
    await Skills.loadAll();

    // Restore sent-chats tracking for this session.
    state.sentChats = Storage.loadSentChats();

    startObserver();

    // React to state changes coming from the popup.
    window.addEventListener("ds-mode-change", (e) => {
      const saved = Storage.load();
      if (saved) {
        if (isValidMode(saved.mode)) state.mode = saved.mode;
        if (Array.isArray(saved.pinnedSkills)) {
          state.pinnedSkills = new Set(saved.pinnedSkills);
          for (const n of saved.pinnedSkills) state.activeSkills.add(n);
        }
        const btn = document.querySelector("." + BUTTON_CLASS);
        if (btn) renderModeButton(btn);
        const sBtn = document.querySelector("." + SKILLS_BUTTON_CLASS);
        if (sBtn) renderSkillsButton(sBtn);
      }
    });

    // Debug API.
    window.__dsModeExt = {
      get mode() {
        return state.mode;
      },
      set mode(v) {
        if (isValidMode(v)) {
          state.mode = v;
          persistState();
          const btn = document.querySelector("." + BUTTON_CLASS);
          if (btn) renderModeButton(btn);
        }
      },
      get activeSkills() {
        return Array.from(state.activeSkills);
      },
      get pinnedSkills() {
        return Array.from(state.pinnedSkills);
      },
      reloadSkills: () => Skills.reload(),
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();