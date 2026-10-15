/**
 * Core module: shared namespace (window.DS) with config, state, storage and
 * small utilities. Loaded before every other lib/* module.
 */
(function () {
  "use strict";
  if (window.DS) return;

  const CONFIG = {
    STORAGE_KEY: "ds_mode_extension_state",
    SESSION_KEY: "ds_skills_sent_chats",
    SKILLS_INDEX_URL: "skills/index.json",
    SKILL_BASE_URL: "skills/",
    MODE_OFF: "off",
    MODE_PLAN: "plan",
    MODE_BUILD: "build",
    MODE_COMPACT: "compact",
  };

  CONFIG.MODE_CYCLE = [
    CONFIG.MODE_OFF,
    CONFIG.MODE_PLAN,
    CONFIG.MODE_BUILD,
    CONFIG.MODE_COMPACT,
  ];

  // Approximate context window in tokens. DeepSeek v4.1 advertises a 1M
  // window; lower this if you talk to a smaller variant.
  CONFIG.CONTEXT_LIMIT = 1000000;
  // Percentage of the limit at which the meter switches to the warning style.
  CONFIG.CONTEXT_WARN_PCT = 80;

  // The rules block is prepended to every outgoing user message whenever a
  // mode other than "off" is active. It MUST be explicit about the exact
  // wire format the extension parses, otherwise the model invents its own
  // marker spelling and the Diffs panel sees nothing.
  CONFIG.GLOBAL_RULES = `
[GLOBAL RULES - ALWAYS APPLY]
1. All code comments MUST be written in English.
2. Every file change MUST be emitted as a [FILE: path] marker on its own
   line, IMMEDIATELY followed by a fenced code block containing the diff.
   The marker belongs OUTSIDE the fence; the diff belongs INSIDE it.

   Canonical structure (marker line, then opening fence, then body, then
   closing fence):

   [FILE: relative/path/to/file.ext]
   \`\`\`<lang>
   <<<<<<< FIND
   ...original code...
   =======
   ...new code...
   >>>>>>> REPLACE
   \`\`\`

   Hard requirements:
   a) Marker spelling is EXACTLY [FILE: path] - square brackets, uppercase
      FILE, colon, space, path. Not "File:", not "FILE:", not a markdown
      header, not a bold line.
   b) The diff MUST be inside a fenced code block. Never paste it as plain
      text, a bullet list, a numbered list, or a blockquote - the renderer
      splits the delimiters and the change is lost.
   c) One [FILE: ...] marker + one fence may carry MULTIPLE
      <<<<<<< FIND / >>>>>>> REPLACE blocks for the SAME file. Emit the
      marker once, then as many blocks as needed.
   d) For a NEW file, emit the marker + a fence whose body is the full file
      contents (no FIND/REPLACE delimiters needed).
   e) Prose goes BEFORE the [FILE: ...] marker or AFTER the closing fence.
      Never between the marker and its fence, and never inside the fence.
3. Never rewrite entire files unless explicitly asked; prefer minimal diffs.
4. Keep explanations concise and technical.
`.trim();

  CONFIG.MODE_PROMPTS = {
    [CONFIG.MODE_PLAN]: `
[MODE: PLAN]
You are currently in PLAN mode.
- Do NOT write or modify code yet.
- Analyze the request, list assumptions, and ask clarifying questions if needed.
- Produce a step-by-step plan with file names, function names, and logic outline.
- Wait for the user to switch to BUILD mode before producing code.

When you need answers from the user, emit ONE fenced code block with the
language tag \`ds-question\` containing valid JSON, and nothing else inside
the fence. The extension renders it as an interactive answer card; the user
picks options or types answers and submits them back to you as a single
message wrapped in [ANSWERS]...[/ANSWERS]. Do not ask the same question in
prose as well.

JSON shape:
{
  "title": "optional short heading",
  "questions": [
    { "id": "q1", "text": "Question text?",
      "type": "single", "options": ["A", "B", "C"], "other": true },
    { "id": "q2", "text": "Pick any that apply.",
      "type": "multi", "options": ["X", "Y", "Z"] },
    { "id": "q3", "text": "Anything else?",
      "type": "text" }
  ]
}

Rules:
- "type" is "single" (default), "multi", or "text".
- "options" is required for single/multi; omit it for text.
- "other": true adds an "Other..." free-text field (default true).
- Use stable ids; keep to at most ~5 questions per block.
- Emit the block as the LAST thing in your reply.
`.trim(),
    [CONFIG.MODE_BUILD]: `
[MODE: BUILD]
You are currently in BUILD mode.
- Produce concrete, runnable code.
- Follow the GLOBAL RULES for comments and find/replace format.
- After code, briefly explain what changed and why.
`.trim(),
    [CONFIG.MODE_COMPACT]: `
[MODE: COMPACT]
You are currently in COMPACT mode.
- Produce a single compact summary of the conversation above.
- Preserve all essential state: goals, decisions, file paths, function
  names, unresolved questions, and the current mode/skills.
- Output ONLY the summary, wrapped between [COMPACT] and [/COMPACT]
  markers. No preamble, no text outside the markers.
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
      title: "Build mode: AI writes code. Click to switch to Compact.",
    },
    [CONFIG.MODE_COMPACT]: {
      label: "Compact",
      title: "Compact mode: AI summarises the session. Click to disable.",
    },
  };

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
      } catch (_) {}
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
      } catch (_) {}
    },
  };

  const state = {
    mode: CONFIG.MODE_OFF,
    availableSkills: [],
    activeSkills: new Set(),
    pinnedSkills: new Set(),
    sentChats: {},
  };

  const utils = {
    isValidMode(m) {
      return CONFIG.MODE_CYCLE.includes(m);
    },
    getChatId() {
      const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
      return m ? m[1] : "default";
    },
    persistState() {
      Storage.save({
        mode: state.mode,
        pinnedSkills: Array.from(state.pinnedSkills),
      });
    },
    escapeHtml(s) {
      return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    },
  };

  window.DS = { CONFIG, Storage, state, utils };
  window.dispatchEvent(new CustomEvent("ds:core-ready"));
})();