# DeepSeek Plan/Build Mode — v1.9.0

This release rebuilds the extension appearance system, moves active-chat attachment accounting into the conversation header, adds an optional-workspace full-screen center, improves diff path recovery and shell parsing, and limits diagnostics to extension-owned errors.

A Chrome extension (Manifest V3) that turns the DeepSeek chat page into a
structured coding workspace. It adds a Plan/Build mode toggle, a skills
system, slash commands, an always-on prompt prefix, a floating diffs
panel that applies find/replace blocks straight to a local folder, and a
chat exporter that can save whole conversations or single exchanges.

## Features

- **Plan / Build / Off mode toggle** in the composer toolbar. Build mode
  instructs the model to emit concrete code as find/replace blocks; Plan
  mode restricts it to analysis and planning.
- **Skills.** Markdown skills under `skills/` are loaded from disk and
  injected into the conversation as a one-time delta per chat. Toggle them
  from the toolbar panel or with `/skill`.
- **Slash commands** typed directly into the DeepSeek composer. The message
  is intercepted and never sent to the model. Includes `/help`, `/commit`,
  `/apply`, `/save`, `/turns`, `/snapshot`, `/skill`, and `/skills`.
- **Unified appearance system.** Extension controls and panels share a
  consistent light/dark token system, accessible focus states, responsive
  layouts, and reduced-motion support.
- **Extension-only diagnostics.** The diagnostics panel captures errors from
  the extension's isolated content-script world and extension-origin stack
  traces. DeepSeek page errors and resource failures are intentionally ignored. Copy one entry or all entries.
- **Full-screen file diff preview.** Clicking a Diffs row opens every patch for
  that `(turn, path)` group in one side-by-side preview, including groups marked
  `×N`; each side and the combined patch set can be copied.
- **Active-chat usage.** The conversation header shows captured file count and
  total attachment size for the current chat only. Its details view lists each
  filename and exact byte-derived size, plus the active chat's message count.
- **Per-chat pause.** Use the `Extension On/Off` toolbar switch or `/extension off`
  to send normal messages without prompt injection or injected UI in that chat;
  `/extension on` resumes the tools. The global mode and pinned skills are kept.
- **Diff viewer.** A code block may contain multiple `<<<<<<< FIND ... >>>>>>> REPLACE`
  patches. Each patch is shown in a single grouped viewer with copy buttons and
  aggregate `+added −removed` counts; the toolbar switches between **Diff** and
  the original **Code** text.
- **Floating Diffs panel.** Collects every diff grouped by turn and file
  path, and applies them to the attached workspace folder using a
  multi-strategy patch engine (exact match, EOL-normalized, trailing
  whitespace, indent-insensitive). If a generated path is missing or its
  patches do not match, the extension can search the project for the FIND
  content and ask before applying to a candidate file.
- **Cross-tab coordination.** Every DeepSeek tab broadcasts its pending
  diffs over a `BroadcastChannel`; the panel merges them under an
  "Other tabs" section and Apply All dispatches requests to the tab that
  owns each group.
- **Shell command parsing.** Shell cards preserve quotes, escaped content,
  semicolons, pipes, and multiline continuations in valid and partially
  malformed command blocks.
- **Question-card architecture preference.** The review step includes an
  extension-owned option, enabled by default, that asks the model to choose
  the best-fit architecture based on requirements and project constraints.
- **Workspace center.** A full-screen tree view manages saved folders, their
  linked chats, per-workspace settings, and the active chat's workspace. A
  chat can explicitly use **No workspace**; local project scanning and direct
  file writes are available only when a folder is attached.
- **Snapshots and revert.** A snapshot of the workspace is stored in
  IndexedDB and can be restored later. `/commit` writes a unified diff to
  `.ds-commit-diff.patch`, builds a commit-message prompt, and auto-pastes
  it into the composer.
- **Chat export.** `/save` walks the current conversation and writes it
  to the attached workspace folder (or downloads it) as markdown, plain
  text, JSON, or HTML. Specific exchanges can be selected with `@turns`
  or exported from a per-response button.

## Installation

1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the project root.
5. Open `https://chat.deepseek.com/`.

## Usage

### Mode toggle

The toolbar next to the message box shows a mode button that cycles
`Off -> Plan -> Build -> Off`. The current mode is persisted in
`localStorage`. Global rules, each mode prompt, shell instructions, and
workspace context are tracked per chat and only re-injected when their
signature changes; a successful composer submission is required before the
sent state is recorded.

### Skills

Skills live under `skills/<name>/SKILL.md` and are listed in
`skills/index.json`. Open the Skills panel from the toolbar to enable or
pin them. Pinned skills are automatically active across sessions. The
first message in a chat after enabling a skill injects its full content
inside `[SKILL: name] ... [/SKILL]` markers.

### Current-chat attachment usage

The usage pill is mounted in DeepSeek's conversation title header, not beside
DeepThink/Search. It reports attachment metadata observed in the active chat:
file count, total size, a per-file filename/size list, and the current chat's
rendered message count. Files from other chats are excluded, and the meter does
not present a token-window estimate.

The current browser-chat warning thresholds are based on observed upload UI
values (50 files per chat and 100 MB per file), not an official permanent
product guarantee. DeepSeek can change these values, so the detail view labels
them as observed limits. They are distinct from the DeepSeek API file limits.

### Slash commands

Type a `/` in the composer to open the inline autocomplete. Commands are
handled locally and never reach DeepSeek.

| Command | Description |
| --- | --- |
| `/help` | List all registered commands. |
| `/commit` | Snapshot the workspace, write the diff to `.ds-commit-diff.patch`, copy the commit prompt, and auto-send it. |
| `/apply` | Apply all pending in-chat diffs to the workspace, or download patched files when no workspace is attached. |
| `/save [fmt] [file] [@turns]` | Export the current chat or selected turns. `fmt` is `md` (default), `txt`, `json`, or `html`; `file` overrides the generated `chat-<timestamp>.<ext>` name; `@turns` filters by exchange, e.g. `@3`, `@1,3,5`, `@2-4`, `@last`, `@all`. Alias: `/export`. |
| `/turns` | List every exchange in the current chat with its turn index and preview. Alias: `/chats`. |
| `/snapshot save` | Save the current tree as the new baseline. |
| `/snapshot list` | List the saved snapshots. |
| `/snapshot restore [n]` | Restore the workspace to a snapshot (default: latest). |
| `/snapshot clear` | Clear the baseline without touching files. |
| `/skill <name>` | Toggle a skill on or off. |
| `/skill on\|off <name>` | Explicitly enable or disable a skill. |
| `/skill reload` | Reload all skills from disk. |
| `/skills` | List every skill and its current state. |
| `/extension on\|off\|toggle` (`/ext`) | Pause or resume the extension in this chat only. |
| `/plan`, `/build`, `/off` | Switch the active mode. |

The command palette is also reachable with `Ctrl+Shift+K`.

### Diffs panel

The floating panel at the bottom right collects every find/replace block
found in the conversation and groups them by `(turn, path)`. Each row
shows the file path, a line-count summary, and an Apply button. Click the row or
its file details to open a full-screen preview containing all changes for that
file in the group; a `×N` group is previewed as one combined view.

- Applied patches are recorded in a per-chat persistent ledger so they do not
  reappear as pending after a refresh.
- **Ignore / Unignore** per row, or **Ignore All** to forget every
  current diff and wait for new ones.
- **New files.** A code block tagged `[FILE: path]` that has no
  `<<<<<<< FIND / >>>>>>> REPLACE` delimiters is treated as a new file.
  Its content is written verbatim under the given path. These rows show a
  small `NEW` badge.
- **Markdown files.** Any path ending in `.md` or `.markdown` is skipped
  by the panel. DeepSeek's chat renderer mangles markdown formatting, so
  `.md` edits are applied by hand instead of through the patch engine.
- **Error reporting.** Failed patches (no-match or write-failed) are
  collected into an error bar above the actions row. It offers
  **Send to chat** (builds a correction prompt with the failing FIND
  block and the file's current content) and **Clear**. An **Auto**
  checkbox sends the correction automatically after a short debounce.
- **Same-file output.** Build prompts require one `[FILE: path]` marker and one
  fenced code block per file, with all of that file’s `FIND/REPLACE` changes
  combined into the same block. Duplicate diffs and duplicate final code are
  explicitly discouraged.
- **Cross-tab.** Groups from other open DeepSeek tabs appear under
  "Other tabs" with a per-tab badge. Apply dispatches a request to the
  owning tab; Apply All fans out to every pending local and remote group.

A workspace is optional for normal chat, Plan/Build prompts, and question cards.
When no workspace folder is attached, project-wide path recovery and direct
writes are unavailable; changes based on captured uploaded source files can
still be reviewed and downloaded.

### Chat export

`/save` walks the current conversation and writes it out in one of four
formats:

```
/save                     -> chat-<timestamp>.md
/save txt                 -> chat-<timestamp>.txt
/save json mychat.json    -> mychat.json
/save html                -> chat-<timestamp>.html
```

The exporter prefers the attached workspace folder and writes the file
under its root; when no folder is attached, it falls back to a browser
download. Our own injected UI (diff views, badges, banners, the command
palette, the per-response export button) is stripped from the output, and
the `[FILE: path]` marker ahead of each tracked code block is preserved.

Format inference: when the first argument is a known format name it is
used as the format and the second argument (if any) becomes the filename.
Otherwise the first argument is treated as a filename and its extension
selects the format (defaulting to markdown).

Turn-scoped export: prefix a spec with `@` to export only specific
exchanges. Run `/turns` first to see the numbering.

```
/save @3                 -> the third exchange, markdown
/save @1,3,5 txt         -> turns 1, 3 and 5, plain text
/save json @2-4 out.json -> turns 2 through 4, JSON, named file
/save @last              -> the most recent exchange
```

Every assistant message also shows a small **Export** button on hover.
Clicking it writes just that exchange using the same formatter and file
resolution as `/save`.

### File markers

Before any code block that creates or modifies a file, the model is
instructed to emit a marker on its own line:

```
[FILE: relative/path/to/file.ext]
```

The extension hides the marker and attaches the path to the following
code block so the diffs panel can resolve it to a real file.

## Project layout

```
.
├── manifest.json                 Chrome MV3 manifest
├── content.js                    Bootstrap: mounts toolbar buttons, observer, boot
├── lib/
│   ├── core.js                   Shared namespace, config, state, storage
│   ├── patch-engine.js           Find/replace matching strategies
│   ├── workspace.js              File System Access API wrapper
│   ├── workspace-snapshot.js     Snapshot, diff, restore (IndexedDB)
│   ├── skills.js                 Skill loader
│   ├── prompt.js                 Builds the outgoing prompt prefix
│   ├── diff-renderer.js          Replaces find/replace blocks with a diff view
│   ├── file-tracker.js           Detects [FILE: path] markers
│   ├── file-interceptor.js       Captures uploaded files for offline patching
│   ├── context-saver.js          Exports the chat as md / txt / json / html
│   ├── token-meter.js            Current-chat attachment usage
│   ├── turn-exporter.js          Per-response Export button
│   ├── apply-panel.js            Floating diffs panel
│   ├── mode-button.js            Toolbar mode toggle
│   ├── skills-panel.js           Toolbar skills popup
│   ├── commands.js               Slash-command registry + palette
│   └── composer-commands.js      Composer interception and prompt injection
├── styles/
│   ├── toolbar.css
│   ├── skills-panel.css
│   ├── diff-viewer.css
│   ├── apply-panel.css
│   ├── command-palette.css
│   ├── composer-banner.css
│   └── turn-exporter.css
├── skills/
│   ├── index.json                List of available skills
│   └── <name>/SKILL.md           Individual skill documents
└── icon/
    └── icon128.png
```

## Architecture notes

All modules share a single namespace on `window.DS`. `core.js` is loaded
first and dispatches `ds:core-ready`; `composer-commands.js` waits for
`ds:commands-ready` before wiring up the composer listeners. Load order
matters and is fixed in `manifest.json`.

### Prompt injection

`composer-commands.js` intercepts Enter key presses and send-button clicks
on the DeepSeek composer. Non-command messages are prefixed with the
output of `DS.Prompt.build()`, which combines:

1. Any active skills not yet sent for the current chat.
2. The global rules block (`CONFIG.GLOBAL_RULES`).
3. The active mode prompt (`CONFIG.MODE_PROMPTS`).

After the prefix is set, the message is re-sent by clicking the send
button (with a synthetic Enter keydown as a fallback). A `bypassPrefix`
guard prevents the re-triggered send from being intercepted again. The
textarea value is set through the native `HTMLTextAreaElement.prototype.value`
setter so React's controlled input picks up the change.

### Patch engine

`DSPatchEngine.applyPatch(content, find, replace)` tries four strategies
in order and returns the first that succeeds:

1. Exact substring match.
2. Line-ending normalized match.
3. Per-line comparison ignoring trailing whitespace.
4. Per-line comparison ignoring all leading and trailing whitespace.

If none match, it returns `null` and the caller surfaces the first find
line as a diagnostic and records the failure for the correction prompt.

### Snapshots

Snapshots are stored in IndexedDB under the database `ds_workspace`. The
`snapshots` store holds the current baseline per workspace folder name,
and `snapshot_history` keeps the previous 20 baselines so the user can
revert to an earlier state. Both text files up to 2 MB are captured;
directories such as `node_modules`, `.git`, and `dist` are ignored.

## Development

There is no build step. Edit the files and reload the extension from
`chrome://extensions`. Reload the DeepSeek tab to pick up the changes.

Debugging tips:

- Inspect the page console. Most modules log under the `[DS-Mode]` prefix;
  the composer interception logs under `[DS-Inject]`.
- `DS.setDebug(false)` silences the `[DS-Inject]` logs.
- `DS.debugInject()` forces the prompt-prefix injection without typing.
- `DS.testSetValue("hi")` writes to the composer and reports whether the
  send button enables.
- `DS.dumpComposerButtons()` lists every control in the composer bar with
  its aria-label, testid and class.
- Set `window.__dsDebug = true` before loading to run the patch engine's
  self-checks.
- `window.__dsModeExt` exposes the current mode, active skills, the
  command registry, and the snapshot module for manual testing.

## Permissions

- `storage` — persists mode, pinned skills, the sent-skills delta, and
  captured uploaded files.
- `host_permissions: https://chat.deepseek.com/*` — required to run the
  content scripts on the chat page.

The extension does not send any network requests of its own.