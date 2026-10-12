/**
 * Patch engine: applies find/replace blocks to source text.
 * Strategy ladder: exact -> EOL-normalized -> per-line trailing-ws -> per-line indent.
 * Exposed as window.DSPatchEngine for the rest of the extension.
 */
(function () {
  "use strict";

  function normalizeEol(s) {
    return s.replace(/\r\n?/g, "\n");
  }

  // Per-line normalizer. mode: "trailing" | "indent"
  function lineNorm(line, mode) {
    let s = line.replace(/\r$/, "");
    if (mode === "trailing" || mode === "indent") s = s.replace(/[ \t]+$/, "");
    if (mode === "indent") s = s.trim();
    return s;
  }

  // Return index of first line in hayLines whose block matches needLines, or -1.
  function matchLines(hayLines, needLines, mode) {
    const nLen = needLines.length;
    if (nLen === 0) return -1;
    const hNorm = hayLines.map((l) => lineNorm(l, mode));
    const nNorm = needLines.map((l) => lineNorm(l, mode));
    for (let i = 0; i + nLen <= hNorm.length; i++) {
      let ok = true;
      for (let j = 0; j < nLen; j++) {
        if (hNorm[i + j] !== nNorm[j]) { ok = false; break; }
      }
      if (ok) return i;
    }
    return -1;
  }

  // Char offset of the start of line `idx` in a string split by "\n".
  function offsetOfLine(lines, idx) {
    let off = 0;
    for (let k = 0; k < idx; k++) {
      off += lines[k].length;
      if (k < lines.length - 1) off += 1; // \n between lines
    }
    return off;
  }

  function applyLineStrategy(content, find, replace, mode) {
    const cLines = content.split("\n");
    const fLines = find.split("\n");
    const li = matchLines(cLines, fLines, mode);
    if (li === -1) return null;
    const start = offsetOfLine(cLines, li);
    const end = offsetOfLine(cLines, li + fLines.length);
    const out = content.slice(0, start) + replace + content.slice(end);
    return { result: out, strategy: mode };
  }

  /**
   * Apply one find/replace. Returns { result, strategy } or null when no
   * strategy matches.
   */
  function applyPatch(content, find, replace) {
    if (typeof content !== "string" || typeof find !== "string") return null;

    // 1) Exact byte match (fast path).
    const idx = content.indexOf(find);
    if (idx !== -1) {
      const result = content.slice(0, idx) + replace + content.slice(idx + find.length);
      return { result, strategy: "exact" };
    }

    // 2) Normalize line endings, retry exact.
    const cEol = normalizeEol(content);
    const fEol = normalizeEol(find);
    if (cEol !== content || fEol !== find) {
      const i2 = cEol.indexOf(fEol);
      if (i2 !== -1) {
        const result = cEol.slice(0, i2) + normalizeEol(replace) + cEol.slice(i2 + fEol.length);
        return { result, strategy: "eol" };
      }
    }

    // 3) Line-based: ignore trailing whitespace per line.
    const r3 = applyLineStrategy(cEol, fEol, normalizeEol(replace), "trailing");
    if (r3) return r3;

    // 4) Line-based: ignore leading + trailing whitespace per line.
    const r4 = applyLineStrategy(cEol, fEol, normalizeEol(replace), "indent");
    if (r4) return r4;

    return null;
  }

  window.DSPatchEngine = { applyPatch };

  // Self-check (only runs when window.__dsDebug is set).
  if (window.__dsDebug) {
    const t1 = applyPatch("a\nb\nc\n", "b", "X");
    console.assert(t1 && t1.result === "a\nX\nc\n" && t1.strategy === "exact", "exact");
    const t2 = applyPatch("foo\nbar baz  \nqux\n", "bar baz \nqux", "BAR\nQUX");
    console.assert(t2 && t2.strategy === "trailing", "trailing");
    const t3 = applyPatch("if (x) {\n    foo();\n}\n", "if (x) {\nfoo();\n}", "REPL");
    console.assert(t3 && t3.strategy === "indent", "indent");
    const t4 = applyPatch("no match here", "zzz", "y");
    console.assert(t4 === null, "no match returns null");
  }
})();