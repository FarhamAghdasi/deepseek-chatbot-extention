#!/usr/bin/env node
"use strict";

// Native Messaging host for the DS-Mode shell feature.
// Protocol: 4-byte little-endian length + UTF-8 JSON on stdin / stdout.
// One message in, one message out, then exit. Chrome relaunches per call.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const CONFIG_PATH = path.join(os.homedir(), ".ds-shell", "config.json");

const DEFAULT_CONFIG = {
  allowedRoots: [os.homedir()],
  denylist: [
    "rm -rf /",
    "sudo ",
    "shutdown ",
    "reboot ",
    "mkfs.",
    "dd if=",
    "chmod -R 777 /",
    ":(){:|:&};:",
  ],
  defaultTimeoutMs: 60000,
  maxOutputBytes: 262144,
};

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch (_) {
    return DEFAULT_CONFIG;
  }
}

function readMessage() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let expectedLen = -1;
    function onData(chunk) {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (expectedLen === -1 && buf.length >= 4) {
        expectedLen = buf.readUInt32LE(0);
      }
      if (expectedLen >= 0 && buf.length >= 4 + expectedLen) {
        process.stdin.removeListener("data", onData);
        process.stdin.pause();
        const body = buf.slice(4, 4 + expectedLen).toString("utf8");
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      }
    }
    process.stdin.on("data", onData);
    process.stdin.on("error", reject);
    process.stdin.resume();
  });
}

function writeMessage(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(body.length, 0);
  process.stdout.write(len);
  process.stdout.write(body);
}

function isAllowedCwd(cwd, cfg) {
  const resolved = path.resolve(cwd);
  for (const root of cfg.allowedRoots || []) {
    const r = path.resolve(root);
    if (resolved === r) return true;
    if (resolved.startsWith(r + path.sep)) return true;
  }
  return false;
}

function checkDenylist(cmd, cfg) {
  const lower = String(cmd).toLowerCase();
  for (const pat of cfg.denylist || []) {
    if (lower.includes(String(pat).toLowerCase())) return pat;
  }
  return null;
}

function runCommand(cmd, opts, cfg) {
  return new Promise((resolve) => {
    const start = Date.now();
    const timeout = Math.min(
      opts.timeoutMs || cfg.defaultTimeoutMs,
      10 * 60 * 1000
    );
    const shell =
      opts.shell || (process.platform === "win32" ? "cmd.exe" : "/bin/sh");

    let child;
    try {
      child = spawn(cmd, {
        shell,
        cwd: opts.cwd,
        env: process.env,
        windowsHide: true,
      });
    } catch (err) {
      resolve({
        cmd,
        code: -1,
        signal: null,
        stdout: "",
        stderr: "[spawn error] " + String(err && err.message ? err.message : err),
        truncated: false,
        durationMs: Date.now() - start,
        cwd: opts.cwd,
        timedOut: false,
        blocked: false,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let truncated = false;
    const cap = cfg.maxOutputBytes;

    function collect(chunk, which) {
      const s = chunk.toString("utf8");
      const current = which === "out" ? stdout : stderr;
      const next = current + s;
      if (next.length > cap) {
        truncated = true;
        const slice = next.slice(0, cap);
        if (which === "out") stdout = slice;
        else stderr = slice;
      } else {
        if (which === "out") stdout = next;
        else stderr = next;
      }
    }

    child.stdout.on("data", (b) => collect(b, "out"));
    child.stderr.on("data", (b) => collect(b, "err"));

    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try {
        child.kill("SIGKILL");
      } catch (_) {}
    }, timeout);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        cmd,
        code: -1,
        signal: null,
        stdout,
        stderr: stderr + "\n[child error] " + err.message,
        truncated,
        durationMs: Date.now() - start,
        cwd: opts.cwd,
        timedOut: false,
        blocked: false,
      });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        cmd,
        code: killed ? -1 : code,
        signal,
        stdout,
        stderr: killed ? stderr + "\n[killed after timeout]" : stderr,
        truncated,
        durationMs: Date.now() - start,
        cwd: opts.cwd,
        timedOut: killed,
        blocked: false,
      });
    });
  });
}

async function handle(msg) {
  const cfg = loadConfig();

  if (msg.type === "ping") {
    return {
      type: "pong",
      version: "1.0.0",
      platform: process.platform,
      configPath: CONFIG_PATH,
      allowedRoots: cfg.allowedRoots,
    };
  }

  if (msg.type === "run") {
    const commands = Array.isArray(msg.commands) ? msg.commands : [];
    if (commands.length === 0) {
      return { type: "error", error: "No commands supplied.", id: msg.id };
    }
    const cwd = msg.cwd || cfg.allowedRoots[0] || os.homedir();
    if (!isAllowedCwd(cwd, cfg)) {
      return {
        type: "error",
        error: "cwd not allowed: " + cwd,
        id: msg.id,
      };
    }
    const results = [];
    for (const c of commands) {
      const blockedPat = checkDenylist(c.cmd, cfg);
      if (blockedPat) {
        results.push({
          cmd: c.cmd,
          code: -1,
          signal: null,
          stdout: "",
          stderr: "[blocked by denylist: " + blockedPat + "]",
          truncated: false,
          durationMs: 0,
          cwd,
          blocked: true,
          timedOut: false,
        });
        continue;
      }
      const r = await runCommand(c.cmd, { cwd, timeoutMs: c.timeoutMs }, cfg);
      results.push(r);
    }
    return { type: "result", id: msg.id, results };
  }

  if (msg.type === "resolveWorkspace") {
    const name = String(msg.name || "");
    if (!name) return { type: "resolved", path: null };
    for (const root of cfg.allowedRoots || []) {
      if (path.basename(root) === name) {
        return { type: "resolved", path: root };
      }
    }
    return { type: "resolved", path: null };
  }

  if (msg.type === "addAllowedRoot") {
    const rootsToAdd = Array.isArray(msg.roots) ? msg.roots : [];
    if (rootsToAdd.length === 0) {
      return { type: "error", error: "No roots supplied." };
    }
    try {
      const newRoots = new Set((cfg.allowedRoots || []).map(r => path.resolve(r)));
      for (const r of rootsToAdd) {
        if (typeof r === "string" && r.trim()) {
          newRoots.add(path.resolve(r.trim()));
        }
      }
      const updatedCfg = { ...cfg, allowedRoots: Array.from(newRoots) };
      
      const dir = path.dirname(CONFIG_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(updatedCfg, null, 2), "utf8");
      
      return { type: "ok", allowedRoots: updatedCfg.allowedRoots };
    } catch (err) {
      return { type: "error", error: String(err && err.message ? err.message : err) };
    }
  }

  return { type: "error", error: "Unknown message type: " + msg.type, id: msg.id };
}

async function main() {
  try {
    const msg = await readMessage();
    const reply = await handle(msg);
    writeMessage(reply);
  } catch (err) {
    try {
      writeMessage({
        type: "error",
        error: String(err && err.message ? err.message : err),
      });
    } catch (_) {}
    process.exit(1);
  }
}

main();