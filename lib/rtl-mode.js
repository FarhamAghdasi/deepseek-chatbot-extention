/**
 * Content-scoped RTL mode enhancer.
 *
 * When `html[data-ds-rtl-mode="1"]` is active (and extension is not paused),
 * stamps `dir="auto"` (or first-strong `dir="rtl"|"ltr"` on list/quote/table
 * containers so bullets, numbers, and blockquote borders align properly) ONLY
 * on message text, composer textarea/mirror, and chat title text nodes.
 * Never flips buttons, icons, sidebar layout, header chrome, or code blocks.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS || DS.RtlMode) return;

  const MARK_ATTR = "data-ds-rtl-applied";
  const TITLE_ATTR = "data-ds-rtl-title";
  const RTL_CHAR_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
  const LTR_CHAR_RE = /[A-Za-z]/;
  const ISOLATED_SEL =
    ".md-code-block, pre, code, kbd, samp, .ds-markdown-math, .katex, " +
    ".ds-diff-view, .ds-shell-card, .ds-question-card, .ds-token-meter, " +
    ".ds-shell-settings, .ds-skills-panel, .ds-workspace-picker, .ds-command-palette, .ds-chat-rail";
  const SKIP_TITLE_SEL =
    ".ds-token-meter, .ds-focus-ring, ._254829d, [role='button'], button, svg, a[href] button";

  let enabled = false;

  function detectFirstStrongDir(text) {
    const s = String(text || "");
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (RTL_CHAR_RE.test(ch)) return "rtl";
      if (LTR_CHAR_RE.test(ch)) return "ltr";
    }
    return null;
  }

  function stampDir(el, dirValue) {
    if (!el || el.closest(ISOLATED_SEL)) return;
    if (el.getAttribute("dir") === dirValue && el.getAttribute(MARK_ATTR) === "1") return;
    if (!el.hasAttribute(MARK_ATTR) && el.hasAttribute("dir")) {
      el.dataset.dsRtlPrevDir = el.getAttribute("dir");
    }
    el.setAttribute("dir", dirValue);
    el.setAttribute(MARK_ATTR, "1");
  }

  function stampTitle(el) {
    if (!el || el.closest(ISOLATED_SEL) || el.closest(SKIP_TITLE_SEL)) return;
    el.setAttribute(TITLE_ATTR, "1");
    stampDir(el, "auto");
  }

  function findDirectTitleNode(row) {
    if (!row) return null;
    // Prefer leaf-ish text containers inside ._546d736 (sidebar history row)
    // without touching the outer flex row or "..." action button.
    const candidates = Array.from(row.querySelectorAll("div, span"));
    for (const el of candidates) {
      if (el.closest(SKIP_TITLE_SEL) || el.closest(ISOLATED_SEL)) continue;
      if (el.querySelector("svg, button, [role='button'], ._254829d")) continue;
      const text = (el.textContent || "").trim();
      if (!text) continue;
      if (el.children.length === 0) return el;
    }
    return null;
  }

  function processTitles() {
    // Sidebar history chat names
    document.querySelectorAll("._546d736").forEach((row) => {
      if (row.closest(ISOLATED_SEL)) return;
      const titleEl = findDirectTitleNode(row);
      if (titleEl) stampTitle(titleEl);
    });

    // Top header chat title (skip floating icons, buttons, and token meter)
    const header = document.querySelector(".f8d1e4c0.the-header") || document.querySelector(".the-header");
    if (header) {
      const candidates = Array.from(header.querySelectorAll("div, span, h1, h2"));
      for (const el of candidates) {
        if (el.closest(SKIP_TITLE_SEL) || el.closest(ISOLATED_SEL)) continue;
        if (el.querySelector("svg, button, [role='button'], .ds-token-meter")) continue;
        const text = (el.textContent || "").trim();
        if (!text) continue;
        if (el.children.length === 0) {
          stampTitle(el);
          break;
        }
      }
    }
  }

  function processMessages() {
    // User bubbles
    document.querySelectorAll(".fbb737a4").forEach((el) => {
      stampDir(el, "auto");
    });

    // AI markdown text elements
    document.querySelectorAll(".ds-markdown :is(p, h1, h2, h3, h4, h5, h6, li, td, th)").forEach((el) => {
      stampDir(el, "auto");
    });

    // Block containers whose bullets/numbers/borders depend on explicit dir
    document.querySelectorAll(".ds-markdown :is(ul, ol, blockquote, table)").forEach((el) => {
      if (el.closest(ISOLATED_SEL)) return;
      const dir = detectFirstStrongDir(el.textContent);
      stampDir(el, dir || "auto");
    });
  }

  function processComposer() {
    document.querySelectorAll('textarea._27c9245, textarea[class*="27c9245"], .b13855df').forEach((el) => {
      stampDir(el, "auto");
    });
  }

  function clearAll() {
    document.querySelectorAll("[" + MARK_ATTR + "='1']").forEach((el) => {
      if (el.dataset.dsRtlPrevDir !== undefined) {
        el.setAttribute("dir", el.dataset.dsRtlPrevDir);
        delete el.dataset.dsRtlPrevDir;
      } else {
        el.removeAttribute("dir");
      }
      el.removeAttribute(MARK_ATTR);
    });
    document.querySelectorAll("[" + TITLE_ATTR + "='1']").forEach((el) => {
      el.removeAttribute(TITLE_ATTR);
    });
  }

  function apply() {
    if (!enabled) return;
    processMessages();
    processComposer();
    processTitles();
  }

  function setEnabled(flag) {
    const next = !!flag;
    if (next === enabled) {
      if (enabled) apply();
      return;
    }
    enabled = next;
    if (!enabled) {
      clearAll();
      return;
    }
    apply();
  }

  function syncFromAppearance() {
    const paused = document.documentElement.dataset.dsExtensionPaused === "1";
    const pref = DS.Appearance && typeof DS.Appearance.getRtlMode === "function"
      ? DS.Appearance.getRtlMode()
      : false;
    setEnabled(!paused && pref);
  }

  window.addEventListener("ds:rtl-mode-change", syncFromAppearance);

  DS.RtlMode = {
    apply,
    setEnabled,
    syncFromAppearance,
    clearAll,
  };
})();
