#!/usr/bin/env python3
"""
Install the Firefox native messaging host manifest for the DS-Mode shell feature.

Firefox looks for host manifests at:
  Linux:  ~/.mozilla/native-messaging-hosts/<name>.json
  macOS:  ~/Library/Application Support/Mozilla/NativeMessagingHosts/<name>.json

Unlike Chrome, Firefox uses `allowed_extensions` (addon IDs) instead of
`allowed_origins` (chrome-extension:// URLs). The addon ID comes from the
`browser_specific_settings.gecko.id` field in manifest.firefox.json and must
match the ID below.

On Windows, Firefox uses the registry key:
  HKEY_CURRENT_USER\\Software\\Mozilla\\NativeMessagingHosts\\com.ds_mode.shell
This installer supports Linux and macOS only.
"""
import json
import os
import sys

HOST_NAME = "com.ds_mode.shell"
# Must match `browser_specific_settings.gecko.id` in manifest.firefox.json.
EXTENSION_ID = "ds-mode-shell@farzamv.local"


def get_firefox_hosts_dir():
    """Return the per-user Firefox NativeMessagingHosts directory, or None
    when the current OS is not supported by this installer."""
    if sys.platform == "darwin":
        return os.path.expanduser(
            "~/Library/Application Support/Mozilla/NativeMessagingHosts"
        )
    if sys.platform.startswith("win"):
        return None
    return os.path.expanduser("~/.mozilla/native-messaging-hosts")


def ensure_executable(path):
    try:
        st = os.stat(path)
        if not (st.st_mode & 0o111):
            os.chmod(path, st.st_mode | 0o755)
            print("Made host.js executable")
    except OSError as e:
        print("WARNING: could not chmod host.js:", e, file=sys.stderr)


def main():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    host_path = os.path.abspath(os.path.join(script_dir, "host.js"))
    if not os.path.isfile(host_path):
        print("ERROR: host.js not found at", host_path, file=sys.stderr)
        sys.exit(1)

    ensure_executable(host_path)

    manifest = {
        "name": HOST_NAME,
        "description": "DS-Mode shell executor (Firefox)",
        "path": host_path,
        "type": "stdio",
        "allowed_extensions": [EXTENSION_ID],
    }

    hosts_dir = get_firefox_hosts_dir()
    if hosts_dir is None:
        print(
            "This installer supports Linux and macOS only. On Windows, register "
            "the host manually under "
            "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\" + HOST_NAME,
            file=sys.stderr,
        )
        sys.exit(1)

    os.makedirs(hosts_dir, exist_ok=True)
    manifest_path = os.path.join(hosts_dir, HOST_NAME + ".json")
    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")

    print("Wrote Firefox native host manifest:")
    print(" ", manifest_path)
    print("  host path:", host_path)
    print("  extension id:", EXTENSION_ID)
    print()
    print("Next steps:")
    print("  1. Back up manifest.json (Chrome version) if you have not already.")
    print("  2. Copy manifest.firefox.json over manifest.json.")
    print("  3. In Firefox, open about:debugging#/runtime/this-firefox.")
    print("  4. Click 'Load Temporary Add-on', pick the repo's manifest.json.")
    print("  5. Open https://chat.deepseek.com and check Settings -> Shell status.")
    print()
    print("Tip: for a permanent install, zip the repo (with the Firefox manifest")
    print("     as manifest.json) and submit to addons.mozilla.org, or use")
    print("     web-ext with --source-dir pointing at the repo.")


if __name__ == "__main__":
    main()