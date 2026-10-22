#!/usr/bin/env python3
"""Cross-platform installer for the DS-Mode Native Messaging host.

Detects the OS, verifies Node.js is on PATH, writes the Native Messaging
manifest for every Chrome-family browser it can find, and on Windows
registers the manifest under HKCU for each browser. On Unix the host.js
shebang (#! /usr/bin/env node) is honored, so the installer only needs to
chmod +x the file.

Usage:
    python3 install.py <extension-id>
    DS_EXTENSION_ID=<id> python3 install.py
    python3 install.py --browser chrome <extension-id>
    python3 install.py --uninstall

The extension ID is shown on chrome://extensions once Developer mode is on.
"""
import argparse
import json
import os
import shutil
import stat
import sys

HOST_NAME = "com.ds_mode.shell"
HOST_JS = "host.js"
MANIFEST_NAME = HOST_NAME + ".json"

# Per-OS base directories that hold "<base>/NativeMessagingHosts/".
# A directory is only used if "<base>" already exists, so we never create
# entries for browsers the user does not have installed.
LINUX_BROWSERS = {
    "chrome": "~/.config/google-chrome",
    "chromium": "~/.config/chromium",
    "brave": "~/.config/BraveSoftware/Brave-Browser",
    "edge": "~/.config/microsoft-edge",
}

MACOS_BROWSERS = {
    "chrome": "~/Library/Application Support/Google/Chrome",
    "chromium": "~/Library/Application Support/Chromium",
    "brave": "~/Library/Application Support/BraveSoftware/Brave-Browser",
    "edge": "~/Library/Application Support/Microsoft Edge",
}

# HKCU subkeys whose default value points at the manifest JSON.
WINDOWS_REGISTRY_KEYS = {
    "chrome": r"Software\Google\Chrome\NativeMessagingHosts",
    "chromium": r"Software\Chromium\NativeMessagingHosts",
    "brave": r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
    "edge": r"Software\Microsoft\Edge\NativeMessagingHosts",
}


def detect_os():
    if sys.platform.startswith("win"):
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    if sys.platform.startswith("linux"):
        return "linux"
    return None


def resolve_host_dir():
    return os.path.dirname(os.path.abspath(__file__))


def find_node():
    for name in ("node", "node.exe"):
        path = shutil.which(name)
        if path:
            return path
    return None


def prompt_extension_id(cli_value):
    value = (cli_value or os.environ.get("DS_EXTENSION_ID") or "").strip()
    if value:
        return value
    print("Extension ID is required.", file=sys.stderr)
    print(
        "Find it on chrome://extensions with Developer mode enabled.",
        file=sys.stderr,
    )
    try:
        return input("Extension ID: ").strip()
    except (EOFError, KeyboardInterrupt):
        return ""


def build_manifest(host_executable, extension_id):
    return {
        "name": HOST_NAME,
        "description": "DS-Mode shell executor",
        "path": host_executable,
        "type": "stdio",
        "allowed_origins": ["chrome-extension://" + extension_id + "/"],
    }


def write_json(path, data):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")


def install_unix(os_name, host_dir, extension_id, browser_filter):
    host_js = os.path.join(host_dir, HOST_JS)
    if not os.path.exists(host_js):
        print("host.js not found at " + host_js, file=sys.stderr)
        return 1
    # Ensure the shebang is honored.
    mode = os.stat(host_js).st_mode
    os.chmod(host_js, mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    manifest = build_manifest(host_js, extension_id)
    browsers = LINUX_BROWSERS if os_name == "linux" else MACOS_BROWSERS
    installed = []

    for browser, template in browsers.items():
        if browser_filter != ["all"] and browser not in browser_filter:
            continue
        base = os.path.expanduser(template)
        if not os.path.isdir(base):
            continue
        nm_dir = os.path.join(base, "NativeMessagingHosts")
        manifest_path = os.path.join(nm_dir, MANIFEST_NAME)
        write_json(manifest_path, manifest)
        installed.append((browser, manifest_path))

    return installed


def install_windows(host_dir, extension_id, browser_filter, node_path):
    host_js = os.path.join(host_dir, HOST_JS)
    if not os.path.exists(host_js):
        print("host.js not found at " + host_js, file=sys.stderr)
        return 1

    # Chrome on Windows cannot execute a .js file directly, so write a
    # tiny .cmd wrapper that invokes the located node.exe on host.js.
    wrapper_path = os.path.abspath(os.path.join(host_dir, HOST_NAME + ".cmd"))
    with open(wrapper_path, "w", newline="\r\n", encoding="utf-8") as f:
        f.write("@echo off\n")
        f.write('"' + node_path + '" "%~dp0' + HOST_JS + '" %*\n')

    manifest = build_manifest(wrapper_path, extension_id)
    local_app_data = os.environ.get("LOCALAPPDATA") or host_dir
    manifest_dir = os.path.join(local_app_data, "DS-Mode")
    manifest_path = os.path.join(manifest_dir, MANIFEST_NAME)
    write_json(manifest_path, manifest)

    try:
        import winreg
    except ImportError:
        print(
            "winreg unavailable; cannot register the manifest.", file=sys.stderr
        )
        return 1

    installed = []
    for browser, subkey in WINDOWS_REGISTRY_KEYS.items():
        if browser_filter != ["all"] and browser not in browser_filter:
            continue
        key_path = subkey + "\\" + HOST_NAME
        try:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path) as key:
                winreg.SetValueEx(key, "", 0, winreg.REG_SZ, manifest_path)
            installed.append((browser, "HKCU\\" + key_path))
        except OSError as err:
            print("  " + browser + ": skipped (" + str(err) + ")", file=sys.stderr)
    return installed


def uninstall_unix(os_name, browser_filter):
    browsers = LINUX_BROWSERS if os_name == "linux" else MACOS_BROWSERS
    removed = []
    for browser, template in browsers.items():
        if browser_filter != ["all"] and browser not in browser_filter:
            continue
        manifest_path = os.path.join(
            os.path.expanduser(template), "NativeMessagingHosts", MANIFEST_NAME
        )
        if os.path.exists(manifest_path):
            os.remove(manifest_path)
            removed.append((browser, manifest_path))
    return removed


def uninstall_windows(browser_filter):
    try:
        import winreg
    except ImportError:
        return []
    removed = []
    for browser, subkey in WINDOWS_REGISTRY_KEYS.items():
        if browser_filter != ["all"] and browser not in browser_filter:
            continue
        key_path = subkey + "\\" + HOST_NAME
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key_path)
            removed.append((browser, "HKCU\\" + key_path))
        except FileNotFoundError:
            pass
        except OSError as err:
            print("  " + browser + ": skipped (" + str(err) + ")", file=sys.stderr)
    return removed


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Install the DS-Mode native messaging host."
    )
    parser.add_argument("extension_id", nargs="?", help="Chrome extension ID")
    parser.add_argument(
        "--browser",
        default="all",
        choices=["all", "chrome", "chromium", "brave", "edge"],
        help="Target browser (default: all detected)",
    )
    parser.add_argument(
        "--uninstall", action="store_true", help="Remove manifests and registry keys"
    )
    parser.add_argument(
        "--host-dir",
        default=None,
        help="Override the directory containing host.js",
    )
    args = parser.parse_args(argv)

    os_name = detect_os()
    if os_name is None:
        print("Unsupported OS: " + sys.platform, file=sys.stderr)
        return 1

    browser_filter = ["all"] if args.browser == "all" else [args.browser]
    host_dir = args.host_dir or resolve_host_dir()

    if args.uninstall:
        if os_name == "windows":
            removed = uninstall_windows(browser_filter)
        else:
            removed = uninstall_unix(os_name, browser_filter)
        if not removed:
            print("Nothing to remove.", file=sys.stderr)
            return 0
        for browser, path in removed:
            print("  " + browser + ": removed " + path)
        return 0

    extension_id = prompt_extension_id(args.extension_id)
    if not extension_id:
        print("Extension ID is required.", file=sys.stderr)
        return 1

    node_path = find_node()
    if not node_path:
        print("Node.js not found on PATH. Install it and re-run.", file=sys.stderr)
        return 1

    if os_name == "windows":
        installed = install_windows(host_dir, extension_id, browser_filter, node_path)
    else:
        installed = install_unix(os_name, host_dir, extension_id, browser_filter)

    if not installed:
        print(
            "No Chrome-family browsers detected for: "
            + ", ".join(browser_filter)
            + ".",
            file=sys.stderr,
        )
        return 1

    for browser, path in installed:
        print("  " + browser + ": " + path)
    print("")
    print("Reload the extension from chrome://extensions, then reload DeepSeek.")
    return 0


if __name__ == "__main__":
    sys.exit(main())