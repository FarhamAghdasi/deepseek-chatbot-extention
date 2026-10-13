# DeepSeek Plan/Build Mode

A Chrome extension (Manifest V3) that turns the DeepSeek chat page into a
structured coding workspace. It adds a Plan/Build mode toggle, a skills
system, slash commands, an always-on prompt prefix, and a floating diffs
panel that can apply find/replace blocks straight to a local folder.

## Features

- **Plan / Build / Off mode toggle** in the composer toolbar. Build mode
  instructs the model to emit concrete code as find/replace blocks; Plan
  mode restricts it to analysis and planning.
- **Skills.** Markdown skills under `skills/` are loaded from disk and
  injected into the conversation as a one-time delta per chat. Toggle them
  from the toolbar panel or with `/skill`.
- **Slash commands** typed directly into the DeepSeek composer. The message
  is intercepted and never sent to the model. Includes `/help`, `/commit`,
  `/apply`, `/snapshot`, `/skill`, and `/skills`.
- **Diff viewer.** Any code block containing a `<<<<<<< FIND ... >>>>>>> REPLACE`
  block is replaced with a side-by-side diff with copy buttons.
- **Floating Diffs panel.** Collects every diff grouped by turn and file
  path, and applies them to the attached workspace folder using a
  multi-strategy patch engine (exact match, EOL-normalized, trailing
  whitespace, indent-insensitive). Rows can be individually ignored.
- **Workspace folder.** Uses the File System Access API to read and write
  files relative to a folder the user grants once. The handle is persisted
  in IndexedDB.
- **Snapshots and revert.** A snapshot of the workspace is stored in
  IndexedDB and can be restored later. `/commit` writes a unified diff to
  `.ds-commit-diff.patch`, builds a commit-message prompt, and auto-pastes
  it into the composer.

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
`localStorage` and prepended to every outgoing message along with the
global rules.

### Skills

Skills live under `skills/<name>/SKILL.md` and are listed in
`skills/index.json`. Open the Skills panel from the toolbar to enable or
pin them. Pinned skills are automatically active across sessions. The
first message in a chat after enabling a skill injects its full content
inside `[SKILL: name] ... [/SKILL]` markers.

### Slash commands

Type a `/` in the composer to open the inline autocomplete. Commands are
handled locally and never reach DeepSeek.

| Command | Description |
| --- | --- |
| `/help` | List all registered commands. |
| `/commit` | Snapshot the workspace, write the diff to `.ds-commit-diff.patch`, copy the commit prompt, and auto-send it. |
| `/apply` | Apply all pending in-chat diffs to the attached workspace folder. |
| `/snapshot save` | Save the current tree as the new baseline. |
| `/snapshot list` | List the saved snapshots. |
| `/snapshot restore [n]` | Restore the workspace to a snapshot (default: latest). |
| `/snapshot clear` | Clear the baseline without touching files. |
| `/skill <name>` | Toggle a skill on or off. |
| `/skill on\|off <name>` | Explicitly enable or disable a skill. |
| `/skill reload` | Reload all skills from disk. |
| `/skills` | List every skill and its current state. |
| `/plan`, `/build`, `/off` | Switch the active mode. |

The command palette is also reachable with `Ctrl+Shift+K`.

### Diffs panel

The floating panel at the bottom right collects every find/replace block
found in the conversation and groups them by `(turn, path)`. Each row
shows the file path, a line-count summary, and an Apply button. Use the
Ignore button to skip a group; ignored rows are excluded from Apply All.
The panel also exposes Snapshot and Revert actions.

When no workspace folder is attached, applying a diff falls back to
downloading the patched file.

### Chat export

`/save` walks the current conversation and writes it out in one of four
formats:
/save -> chat-<timestamp>.md
/save txt -> chat-<timestamp>.txt
/save json mychat.json -> mychat.json
/save html -> chat-<timestamp>.html

text

The exporter prefers the attached workspace folder and writes the file
under its root; when no folder is attached, it falls back to a browser
download. Our own injected UI (diff views, badges, banners, the command
palette) is stripped from the output, and the `[FILE: path]` marker ahead
of each tracked code block is preserved.

Format inference: when the first argument is a known format name it is
used as the format and the second argument (if any) becomes the filename.
Otherwise the first argument is treated as a filename and its extension
selects the format (defaulting to markdown).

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
│   └── composer-banner.css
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
button (with a synthetic Enter keydown as a fallback).

### Patch engine

`DSPatchEngine.applyPatch(content, find, replace)` tries four strategies
in order and returns the first that succeeds:

1. Exact substring match.
2. Line-ending normalized match.
3. Per-line comparison ignoring trailing whitespace.
4. Per-line comparison ignoring all leading and trailing whitespace.

If none match, it returns `null` and the caller surfaces the first find
line as a diagnostic.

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

- Inspect the page console. All modules log under the `[DS-Mode]` prefix.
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