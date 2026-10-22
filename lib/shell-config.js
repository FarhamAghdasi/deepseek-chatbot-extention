(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const KEY = "ds_shell_config";

  const DEFAULTS = {
    enabled: true,
    policy: "manual",   // manual | blocked
    autoSend: "never",  // never | confirm | auto  (only "never" wired for now)
    timeoutMs: 60000,
    workspacePaths: {}, // { [workspaceFolderName]: "/abs/path" }
  };

  const ShellConfig = {
    DEFAULTS,

    load() {
      try {
        const raw = localStorage.getItem(KEY);
        if (!raw) return { ...DEFAULTS, workspacePaths: {} };
        const parsed = JSON.parse(raw) || {};
        return {
          ...DEFAULTS,
          ...parsed,
          workspacePaths: parsed.workspacePaths || {},
        };
      } catch (_) {
        return { ...DEFAULTS, workspacePaths: {} };
      }
    },

    isEnabled() {
      const cfg = this.load();
      return cfg.enabled !== false && cfg.policy !== "blocked";
    },

    save(cfg) {
      try {
        localStorage.setItem(KEY, JSON.stringify(cfg));
      } catch (_) {}
    },

    update(patch) {
      const next = { ...this.load(), ...patch };
      this.save(next);
      return next;
    },

    getWorkspacePath(folderName) {
      if (!folderName) return null;
      try {
        const reg = DS.WorkspaceRegistry;
        if (reg && typeof reg.findByName === "function") {
          const matches = reg.findByName(folderName);
          if (matches.length === 1 && matches[0].absPath) {
            return matches[0].absPath;
          }
        }
      } catch (_) {}
      const cfg = this.load();
      return cfg.workspacePaths[folderName] || null;
    },

    setWorkspacePath(folderName, absPath) {
      if (!folderName) return;
      try {
        const reg = DS.WorkspaceRegistry;
        if (reg && typeof reg.findByName === "function") {
          const matches = reg.findByName(folderName);
          if (matches.length === 1) {
            reg.setAbsPath(matches[0].id, absPath || null);
            return;
          }
        }
      } catch (_) {}
      const cfg = this.load();
      if (absPath) cfg.workspacePaths[folderName] = absPath;
      else delete cfg.workspacePaths[folderName];
      this.save(cfg);
    },
  };

  DS.ShellConfig = ShellConfig;
})();