# DeepSeek Plan/Build Mode — v1.9.0

A Chrome and Firefox extension (Manifest V3) that turns the DeepSeek chat
page into a structured coding workspace. It adds a Plan/Build mode toggle,
a skills system, slash commands, an always-on prompt prefix, a floating
diffs panel that applies find/replace blocks straight to a local folder, a
chat exporter, two anime-style character themes (Rias Gremory and Marin
Kitagawa) with girlfriend personas, and an optional native shell executor
for running commands from approved cards.

> **New since v1.9.0**
>
> - Character themes + personas: *Crimson Noble (Rias)* and
>   *Golden Cosplay (Marin)*, with matching girlfriend-style prompt blocks.
> - Opt-in character visuals: floating portrait widget + sidebar wordmark
>   swap.
> - Shell execution via a native messaging host, with Chrome and Firefox
>   installers.
> - Firefox / Zen Browser support (separate manifest, installer, section
>   below).
> - Workspace path sanitization that prevents the `spawn /bin/sh ENOENT`
>   class of failure.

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
- **Character themes.** Two additional appearance styles: *03 · Crimson
  Noble (Rias Gremory)* and *04 · Golden Cosplay (Marin Kitagawa)*. Each
  has its own light and dark palettes, radii, accent, and hover chrome.
  Pick from the Appearance swatches or the floating widget. Switching back
  to Editorial restores the base palette.
- **Character personas.** While a character style is active, the prompt
  prefix injects a `[PERSONA: …]` block that turns the model into a
  devoted, flirty, girlfriend-style partner for Rias or Marin. The persona
  fires in **every** mode (including Off) and re-sends automatically
  whenever the persona text or active style changes (the prompt signature
  includes a hash of the persona text).
- **Character visuals (opt-in).** Off by default. When enabled from
  Settings → Appearance → *Enable character visuals*, a floating widget
  appears bottom-left with circular Rias and Marin portraits, and the
  DeepSeek sidebar wordmark is swapped to a compact portrait + name +
  short quote while a character style is active. Both honour the extension
  pause state and the character-visuals toggle.
- **Shell execution via native messaging host.** Approved shell cards are
  forwarded to a locally installed Node.js host (`com.ds_mode.shell`) that
  runs them under an allow-listed set of root folders. Works on
  Linux / macOS with Chrome or Chromium and on Firefox 128+. See *Shell
  execution* and *Firefox / Zen Browser* below.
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

### Chrome / Chromium / Brave / Edge

1. Clone or download this repository.
2. Open `chrome://extensions` in your Chromium browser.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the project root.
5. Open `https://chat.deepseek.com/`.

### Firefox / Zen Browser

See the [Firefox / Zen Browser](#firefox--zen-browser) section below for the
full walkthrough. In short:

1. Back up the Chrome manifest: `cp manifest.json manifest.chrome.json.bak`.
2. Swap in the Firefox manifest: `cp manifest.firefox.json manifest.json`.
3. Install the Firefox native host (only needed for the shell feature):
   `python3 native-host/install-firefox.py`.
4. In Firefox or Zen open `about:debugging#/runtime/this-firefox` and click
   **Load Temporary Add-on…**, then pick `manifest.json`.
5. Open `https://chat.deepseek.com/`.

To go back to Chrome, restore `manifest.chrome.json.bak` over
`manifest.json` and reload the extension in `chrome://extensions`.

### Shell native host (Chrome on Linux / macOS)

The shell feature needs a one-time install so Chrome can launch the native
messaging host:

```bash
python3 native-host/install.py
# When prompted, paste the extension ID from chrome://extensions (32 chars)
