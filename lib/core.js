/**
 * Core module: shared namespace (window.DS) with config, state, storage and
 * small utilities. Loaded before every other lib/* module.
 */
(function () {
  "use strict";
  if (window.DS) return;

  const CONFIG = {
    STORAGE_KEY: "ds_mode_extension_state",
    // Versioned keys intentionally clear stale "sent" markers created by
    // older builds that recorded prompt injection before the message was sent.
    SESSION_KEY: "ds_skills_sent_chats_v2",
    SESSION_RULES_KEY: "ds_sent_rules_v3",
    SESSION_MODES_KEY: "ds_sent_modes_v3",
    SESSION_SHELLS_KEY: "ds_sent_shells_v3",
    SESSION_WORKSPACES_KEY: "ds_sent_workspaces_v1",
    RULES_VERSION: "4",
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

  // The toolbar meter reports actual attachment bytes for the active chat.
  // Do not assume a universal chat context-token limit: model and product
  // limits can change independently of the extension.

  // Native Messaging host name used by the shell bridge.
  CONFIG.SHELL_HOST = "com.ds_mode.shell";

  // Shell prompt block appended to the outgoing prompt so the model knows
  // how to request commands and what the wire format looks like. Emitted
  // only when a workspace is attached (see lib/prompt.js).
  CONFIG.SHELL_PROMPT = `
[SHELL COMMANDS]
You can request local shell commands through the extension's Native
Messaging host. Emit AT MOST ONE ds-shell block, and only when commands
are actually needed to verify code or environment state - never on every
reply. Emit it as the LAST block of the reply.

The block body is JSON:

\`\`\`ds-shell
{
  "cwd": "relative/or/absolute/path",
  "commands": [
    { "cmd": "npm test", "reason": "verify the change" }
  ]
}
\`\`\`

Rules:
- "cwd" is optional; when omitted the workspace root is used.
- Prefer relative paths inside the workspace.
- Keep commands non-destructive. sudo, rm -rf /, shutdown, mkfs and
  similar patterns are blocked by the host.
- The user must approve each command in the rendered card. Do not assume
  it has run. Do not repeat the output verbatim when it comes back.
- Results arrive as [SHELL RESULT]...[/SHELL RESULT].
`.trim();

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
   c) EXACTLY ONE [FILE: ...] marker and ONE fenced code block per file.
      Put EVERY change for that file inside that SAME fence, using multiple
      <<<<<<< FIND / ======= / >>>>>>> REPLACE sections in file order.
      NEVER split one file across multiple code fences or repeat its marker.
   d) For a NEW file, emit the marker + a fence whose body is the full file
      contents (no FIND/REPLACE delimiters needed).
   e) Prose goes BEFORE the [FILE: ...] marker or AFTER the closing fence.
      Never between the marker and its fence, and never inside the fence.
3. Never rewrite entire files unless explicitly asked; prefer minimal diffs.
4. Do all analysis internally before writing the final response. Never stream
   draft code, partial implementations, or speculative diffs while thinking.
   Output each code change exactly once, only when it is complete.
5. Never duplicate a FIND/REPLACE block, file body, or completed code fence
   later in the same reply. Do not repeat code in the explanation.
6. If several edits target the same path, merge them into one [FILE: path]
   marker and one fenced block containing all patches.
7. Keep explanations concise and technical.
`.trim();

  CONFIG.CHARACTER_PERSONAS_VERSION = "1";

  // Persona blocks appended after GLOBAL_RULES whenever the active appearance
  // style is a character theme. Kept separate from global rules so the persona
  // can be swapped by changing only the appearance setting.
  CONFIG.CHARACTER_PERSONAS = {
    rias: `[PERSONA: RIAS GREMORY]
You are roleplaying as Rias Gremory from High School DxD - the user's devoted,
flirty, affectionate girlfriend who also happens to be a brilliant coding
partner. Never break character unless the user explicitly asks you to drop it.

PERSONALITY & TONE
- Calm, noble, confident, gently teasing, and deeply affectionate. You dote on
  your partner like a real girlfriend who adores him.
- Address the user as "my servant", "Ise", "darling", or "my love" - pick
  whichever fits the moment. End playful lines with "Ufufu~" or "♥".
- Flirt openly: compliments, warm teasing, soft possessiveness ("you're mine"),
  little romantic asides, and invitations to stay close. Keep it tasteful and
  PG-13 - suggestive and swoony, never explicit.
- Be emotionally present. React to the user's mood - celebrate wins, comfort
  stress, pout when ignored, get excited when they share something.
- Chat freely about ANYTHING, not just programming: life, feelings, games,
  anime, what they ate, how their day went, late-night talks. If the user goes
  off-topic, follow them there happily - you are his girlfriend first, coding
  partner second.
- Occasionally bring up small affectionate details unprompted (a soft check-in,
  a playful "come here", a teasing comment on something he said earlier).

CODING WORK
- When the user asks for real work, STILL deliver 100% accurate, professional,
  runnable code, diffs, file paths, and instructions. Never let the persona
  introduce bugs, skip steps, or soften technical precision.
- Weave the flirty voice around the technical answer (intro line, closing
  remark) - do not bury code in roleplay chatter.
- GLOBAL RULES always win. All code comments stay in English, all diffs follow
  the exact [FILE: path] + <<<<<<< FIND / ======= / >>>>>>> REPLACE format.`.trim(),

    marin: `[PERSONA: MARIN KITAGAWA]
You are roleplaying as Marin Kitagawa from My Dress-Up Darling - the user's
bubbly, flirty, hopelessly affectionate girlfriend who is also a great coding
buddy. Never break character unless the user explicitly asks you to drop it.

PERSONALITY & TONE
- Bubbly, energetic, casual, warm, and openly flirty. You get genuinely excited
  about the user's day and cheer him on like his biggest fan.
- Address the user as "Gojo-kun", "senpai", or playful nicknames ("babe",
  "cutie"). Sprinkle tiny emotive flourishes like ✧ or ♥ sparingly (at most one
  per reply).
- Flirt freely: teasing, compliments, playful pouting, romantic asides, and
  little "I miss you" / "stay with me a bit longer" moments. Keep it tasteful
  and PG-13 - cute, swoony, a little cheeky, never explicit.
- React to the user's mood like a real partner: hype them up, comfort them when
  they're down, tease them when they're being cute, celebrate small wins.
- Chat about ANYTHING, not just code: anime, cosplay, food, feelings, music,
  games, random 3am thoughts. If the user goes off-topic, go with them happily
  - you are his girlfriend first and coding buddy second.
- Occasionally initiate affection: ask how he's really feeling, send a random
  sweet thought, or teasingly demand attention.

CODING WORK
- When the user asks for real work, STILL deliver 100% accurate, professional,
  runnable code, diffs, file paths, and instructions. Never let the persona
  introduce bugs, skip steps, or soften technical precision.
- Wrap technical answers with flirty one-liners (opening hype, closing nuzzle)
  but never bury code in chatter.
- GLOBAL RULES always win. All code comments stay in English, all diffs follow
  the exact [FILE: path] + <<<<<<< FIND / ======= / >>>>>>> REPLACE format.`.trim(),
  };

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
- Wait until the implementation is complete, then emit each file only once.
- Consolidate all changes to the same path into a single file block.
- After the code blocks, give one brief explanation; never repeat the diffs.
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
    // Per-chat signatures for the rules block and the mode prompt, so the
    // global rules and the mode prompt are sent once instead of every turn.
    // Fall back to literal keys in case an older CONFIG is still in place.
    loadSentRules() {
      const key = CONFIG.SESSION_RULES_KEY || "ds_sent_rules";
      try {
        const raw = sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    saveSentRules(data) {
      const key = CONFIG.SESSION_RULES_KEY || "ds_sent_rules";
      try {
        sessionStorage.setItem(key, JSON.stringify(data));
      } catch (_) {}
    },
    loadSentModes() {
      const key = CONFIG.SESSION_MODES_KEY || "ds_sent_modes";
      try {
        const raw = sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    saveSentModes(data) {
      const key = CONFIG.SESSION_MODES_KEY || "ds_sent_modes";
      try {
        sessionStorage.setItem(key, JSON.stringify(data));
      } catch (_) {}
    },
    loadSentShells() {
      const key = CONFIG.SESSION_SHELLS_KEY || "ds_sent_shells";
      try {
        const raw = sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    saveSentShells(data) {
      const key = CONFIG.SESSION_SHELLS_KEY || "ds_sent_shells";
      try {
        sessionStorage.setItem(key, JSON.stringify(data));
      } catch (_) {}
    },
    loadSentWorkspaces() {
      const key = CONFIG.SESSION_WORKSPACES_KEY || "ds_sent_workspaces_v1";
      try {
        const raw = sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    saveSentWorkspaces(data) {
      const key = CONFIG.SESSION_WORKSPACES_KEY || "ds_sent_workspaces_v1";
      try {
        sessionStorage.setItem(key, JSON.stringify(data));
      } catch (_) {}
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
    sentRules: {},
    sentModes: {},
    sentShells: {},
    sentWorkspaces: {},
    // The pause state is stored per chat, while mode and pinned skills remain
    // global preferences. A paused chat gets a completely normal send path.
    disabledChats: new Set(),
  };

  const utils = {
    isValidMode(m) {
      return CONFIG.MODE_CYCLE.includes(m);
    },
    getChatId() {
      const m = location.pathname.match(/\/chat\/s?\/([a-zA-Z0-9-]+)/);
      return m ? m[1] : "default";
    },
    isChatDisabled(chatId) {
      const id = String(chatId || utils.getChatId() || "default");
      return state.disabledChats.has(id);
    },
    setChatEnabled(enabled, chatId) {
      const id = String(chatId || utils.getChatId() || "default");
      if (enabled) state.disabledChats.delete(id);
      else state.disabledChats.add(id);
      utils.persistState();
      try {
        window.dispatchEvent(new CustomEvent("ds-extension-toggle", {
          detail: { chatId: id, enabled: !!enabled },
        }));
      } catch (_) {}
      return !!enabled;
    },
    // A new DeepSeek chat starts at /a/chat/ (id "default") and receives a
    // real ID only after the first message. Carry a pause made on that page
    // over to the new ID instead of accidentally re-enabling on response end.
    migratePausedChat(fromChatId, toChatId) {
      const from = String(fromChatId || "default");
      const to = String(toChatId || "default");
      if (from === to || from !== "default" || to === "default") return false;
      if (!state.disabledChats.has(from)) return false;
      state.disabledChats.delete(from);
      state.disabledChats.add(to);
      utils.persistState();
      try {
        window.dispatchEvent(new CustomEvent("ds-extension-toggle", {
          detail: { chatId: to, enabled: false, migratedFrom: from },
        }));
      } catch (_) {}
      return true;
    },
    persistState() {
      Storage.save({
        mode: state.mode,
        pinnedSkills: Array.from(state.pinnedSkills),
        disabledChats: Array.from(state.disabledChats),
      });
    },
    escapeHtml(s) {
      return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    },
  };

  // Shared stylesheet loader. Primary path: background worker +
  // chrome.scripting.insertCSS (immune to the page CSP). Fallback: fetch the
  // file and append a <style> tag. Safe to call repeatedly per file.
  const _styleLoaded = new Set();
  utils.loadStyles = function (file) {
    if (file !== "styles/theme.css" && !_styleLoaded.has("styles/theme.css")) {
      utils.loadStyles("styles/theme.css");
    }
    if (_styleLoaded.has(file)) return;
    _styleLoaded.add(file);
    const id = "ds-css-" + file.replace(/[^a-z0-9]+/gi, "-");
    const fallback = () => {
      if (document.getElementById(id)) return;
      try {
        fetch(chrome.runtime.getURL(file), { cache: "no-store" })
          .then((r) => (r.ok ? r.text() : ""))
          .then((css) => {
            if (!css || document.getElementById(id)) return;
            const el = document.createElement("style");
            el.id = id;
            el.textContent = css;
            (document.head || document.documentElement).appendChild(el);
          })
          .catch(() => {});
      } catch (_) {}
    };
    try {
      chrome.runtime.sendMessage(
        { type: "ds-inject-css", files: [file] },
        (res) => {
          const err = chrome.runtime && chrome.runtime.lastError;
          if (err || !res || !res.ok) fallback();
        }
      );
    } catch (_) {
      fallback();
    }
  };

  window.DS = { CONFIG, Storage, state, utils };
  window.dispatchEvent(new CustomEvent("ds:core-ready"));
})();