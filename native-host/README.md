# DS-Mode Native Host

A small Node.js program that the DS-Mode extension launches through Chrome's
Native Messaging API. It executes `ds-shell` commands locally, applies a
denylist and a workspace-root restriction, and returns stdout/stderr to the
extension.

## Requirements

- Node.js 16+ on `PATH`.
- Chrome (any Chromium-based browser that supports Native Messaging).

## Install

1. Get the unpacked extension ID from `chrome://extensions` (Developer mode).
2. Run the cross-platform installer. It detects the OS, writes the
   Native Messaging manifest for every Chrome-family browser it finds,
   and on Windows registers the manifest under `HKCU`:
python3 install.py <extension-id>

text
The ID can also come from `DS_EXTENSION_ID` or an interactive prompt.
Restrict to a single browser with `--browser chrome`; remove everything
with `--uninstall`. The old `install-{linux,macos,windows}` scripts are
deprecated stubs.
3. Copy `config.example.json` to `~/.ds-shell/config.json` and edit
   `allowedRoots` so it includes the workspace folder you plan to attach.
4. Reload the extension and the DeepSeek tab.

## Config

`~/.ds-shell/config.json`:

- `allowedRoots`: array of absolute paths. Commands whose resolved `cwd`
  falls outside these roots are rejected.
- `denylist`: array of substrings. A command containing any of them is
  blocked before it reaches the shell.
- `defaultTimeoutMs`: per-command timeout (default 60000).
- `maxOutputBytes`: cap on captured stdout/stderr (default 262144).

## Security

- Runs as the current user. No elevation, ever.
- `cwd` is validated against `allowedRoots`. `..` escapes are rejected.
- Every command is compared to `denylist` before spawning.
- Commands are approved individually in the extension UI by default.
- Auto-send is not wired in the MVP; the user clicks **Send results**.

## Troubleshooting

- `Host: unavailable` in the settings panel means Chrome cannot launch the
  host. Check the manifest path, the `allowed_origins` entry, and that
  `host.js` is executable (`chmod +x host.js`).
- On Linux, `chrome://extensions` may need to be reloaded after install.
- Errors surface in the extension's service-worker console
  (`chrome://extensions` → DS-Mode → "Inspect views: service worker").