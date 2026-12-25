(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  function send(payload) {
    return new Promise((resolve, reject) => {
      let settled = false;
      try {
        chrome.runtime.sendMessage({ type: "ds-native", payload }, (res) => {
          if (settled) return;
          settled = true;
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!res) {
            reject(new Error("No response from background worker."));
            return;
          }
          if (!res.ok) {
            reject(new Error(res.error || "Native call failed."));
            return;
          }
          resolve(res.reply);
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  }

  const EXEC_KEY = "ds_shell_executed";

  function loadExecuted() {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(EXEC_KEY) || "[]"));
    } catch (_) {
      return new Set();
    }
  }

  function saveExecuted(set) {
    try {
      sessionStorage.setItem(EXEC_KEY, JSON.stringify(Array.from(set)));
    } catch (_) {}
  }

  function runKey(cmd, cwd) {
    return String(cwd || "") + "\u0000" + String(cmd || "");
  }

  const ShellExecutor = {
    async ping() {
      return send({ type: "ping" });
    },

    async run(commands, opts) {
      const cfg = DS.ShellConfig ? DS.ShellConfig.load() : {};
      // Sanitize cwd: the workspace picker can occasionally store a relative
      // path such as ".home/farzamv/..." when the leading slash was missed
      // during manual entry. Node resolves relative paths against the native
      // host's own cwd, producing a nonexistent directory and the misleading
      // "spawn /bin/sh ENOENT" error. Accept only absolute paths; strip
      // stray leading dots to repair common typos; otherwise let the host
      // fall back to its default safe root.
      let safeCwd;
      if (opts && typeof opts.cwd === "string" && opts.cwd.trim()) {
        const raw = opts.cwd.trim();
        const absRe = /^([A-Za-z]:[\\/]|\/)/;
        if (absRe.test(raw)) {
          safeCwd = raw;
        } else {
          const stripped = raw.replace(/^\.+/, "");
          if (absRe.test(stripped)) {
            safeCwd = stripped;
          } else if (stripped.includes("/") && !stripped.startsWith("/")) {
            // Handle the ".home/..." typo (leading dot, no slash before the
            // first path segment): strip dots -> "home/..." -> prepend "/"
            // -> "/home/...". Mirrors the repair logic in workspace-picker.js.
            safeCwd = "/" + stripped;
          }
        }
      }
      const payload = {
        type: "run",
        id: Date.now().toString(36) + ":" + Math.random().toString(36).slice(2, 8),
        // Accept both `{cmd, timeoutMs}` objects (legacy callers) and bare
        // strings (current shell-card passes `row.cmd`, which is already a
        // string). Mapping a string as `c.cmd` yields `undefined` and the
        // native host fails in `spawn()` before any command runs.
        commands: (commands || []).map((c) => {
          if (typeof c === "string") {
            return { cmd: c, timeoutMs: cfg.timeoutMs || 60000 };
          }
          return {
            cmd: String((c && c.cmd) || ""),
            timeoutMs: (c && c.timeoutMs) || cfg.timeoutMs || 60000,
          };
        }),
        cwd: safeCwd,
      };
      const reply = await send(payload);
      if (reply && reply.type === "error") {
        throw new Error(reply.error || "Host returned an error.");
      }
      if (reply && Array.isArray(reply.results)) {
        const done = loadExecuted();
        reply.results.forEach((r, i) => {
          const c = payload.commands[i];
          if (c && r && r.code === 0 && !r.blocked && !r.timedOut) {
            done.add(runKey(c.cmd, payload.cwd));
          }
        });
        saveExecuted(done);
      }
      return reply;
    },

    async resolveWorkspace(name) {
      return send({ type: "resolveWorkspace", name });
    },

    async addAllowedRoot(roots) {
      return send({
        type: "addAllowedRoot",
        roots: Array.isArray(roots) ? roots : [roots],
      });
    },

    hasRun(cmd, cwd) {
      return loadExecuted().has(runKey(cmd, cwd));
    },

    markRun(cmd, cwd) {
      const set = loadExecuted();
      set.add(runKey(cmd, cwd));
      saveExecuted(set);
    },

    formatResults(results) {
      const lines = ["[SHELL RESULT]"];
      for (const r of results || []) {
        lines.push("---");
        lines.push("cmd: " + r.cmd);
        lines.push("cwd: " + (r.cwd || ""));
        lines.push(
          "exit: " + r.code + (r.signal ? " signal " + r.signal : "")
        );
        lines.push("durationMs: " + r.durationMs);
        if (r.blocked) lines.push("status: blocked");
        if (r.timedOut) lines.push("status: timedOut");
        if (r.truncated) lines.push("status: outputTruncated");
        lines.push("--- stdout ---");
        lines.push(r.stdout || "");
        lines.push("--- stderr ---");
        lines.push(r.stderr || "");
      }
      lines.push("[/SHELL RESULT]");
      return lines.join("\n");
    },
  };

  DS.ShellExecutor = ShellExecutor;
})();