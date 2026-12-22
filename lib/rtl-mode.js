/**
 * Content-scoped RTL mode enhancer.
 *
 * When `html[data-ds-rtl-mode="1"]` is active (and extension is not paused),
 * detects RTL vs LTR using non-code script character counts (not just the
 * very first letter) so Persian/Arabic lines that begin with English terms
 * (e.g. "Better DeepSeek قابلیت‌های غنی‌تری را دارد...") still render RTL
 * with punctuation, list numbers, and blockquote borders on the right.
 *
 * Never flips buttons, icons, sidebar layout, header chrome, or code blocks.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS || DS.RtlMode) return;

  const MARK_ATTR = "data-ds-rtl-applied";
  const TITLE_ATTR = "data-ds-rtl-title";
  const RTL_CHAR_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g;
  const LTR_CHAR_RE = /[A-Za-z]/g;
  const STRIP_FOR_DETECT_SEL =
    ".md-code-block, pre, code, kbd, samp, .ds-markdown-math, .katex, .ds-diff-view, .ds-shell-card, .ds-question-card";
  const ISOLATED_SEL =
    ".md-code-block, pre, code, kbd, samp, .ds-markdown-math, .katex, " +
    ".ds-diff-view, .ds-shell-card, .ds-question-card, .ds-token-meter, " +
    ".ds-shell-settings, .ds-skills-panel, .ds-workspace-picker, .ds-command-palette, .ds-chat-rail";
  const SKIP_TITLE_SEL =
    ".ds-token-meter, .ds-focus-ring, ._254829d, [role='button'], button, svg, a[href] button";

  let enabled = false;

  function detectTextDir(text) {
    const s = String(text || "");
    const rtlMatches = s.match(RTL_CHAR_RE);
    const ltrMatches = s.match(LTR_CHAR_RE);
    const rtlCount = rtlMatches ? rtlMatches.length : 0;
    const ltrCount = ltrMatches ? ltrMatches.length : 0;
    if (rtlCount === 0 && ltrCount === 0) return null;
    if (rtlCount === 0) return "ltr";
    if (ltrCount === 0) return "rtl";
    // Mixed text: treat as RTL when RTL has a real presence even if English leads.
    if (rtlCount >= 3 && rtlCount >= ltrCount * 0.4) return "rtl";
    return "ltr";
  }

  function extractDetectableText(el) {
    if (!el) return "";
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") return el.value || "";
    if (!el.querySelector || !el.querySelector(STRIP_FOR_DETECT_SEL)) {
      return el.textContent || "";
    }
    const clone = el.cloneNode(true);
    clone.querySelectorAll(STRIP_FOR_DETECT_SEL).forEach((n) => n.remove());
    return clone.textContent || "";
  }

  function stampDir(el, dirValue) {
    if (!el || el.closest(ISOLATED_SEL)) return;
    const next = dirValue || "auto";
    if (el.getAttribute("dir") === next && el.getAttribute(MARK_ATTR) === "1") return;
    if (!el.hasAttribute(MARK_ATTR) && el.hasAttribute("dir")) {
      el.dataset.dsRtlPrevDir = el.getAttribute("dir");
    }
    el.setAttribute("dir", next);
    el.setAttribute(MARK_ATTR, "1");
  }

  function stampAutoDetected(el) {
    if (!el || el.closest(ISOLATED_SEL)) return;
    stampDir(el, detectTextDir(extractDetectableText(el)) || "auto");
  }

  function stampTitle(el) {
    if (!el || el.closest(ISOLATED_SEL) || el.closest(SKIP_TITLE_SEL)) return;
    el.setAttribute(TITLE_ATTR, "1");
    stampAutoDetected(el);
  }

  function findDirectTitleNode(row) {
    if (!row) return null;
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
    document.querySelectorAll("._546d736").forEach((row) => {
      if (row.closest(ISOLATED_SEL)) return;
      const titleEl = findDirectTitleNode(row);
      if (titleEl) stampTitle(titleEl);
    });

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
    document.querySelectorAll(".fbb737a4").forEach((el) => {
      stampAutoDetected(el);
    });

    document.querySelectorAll(".ds-markdown :is(p, h1, h2, h3, h4, h5, h6, li, td, th, .ds-markdown-paragraph)").forEach((el) => {
      stampAutoDetected(el);
    });

    document.querySelectorAll(".ds-markdown :is(ul, ol, blockquote, table)").forEach((el) => {
      if (el.closest(ISOLATED_SEL)) return;
      stampAutoDetected(el);
    });
  }

  function syncComposerEl(el) {
    if (!el || !enabled) return;
    const text = el.tagName === "TEXTAREA" || el.tagName === "INPUT"
      ? (el.value || "")
      : (el.textContent || "");
    stampDir(el, detectTextDir(text) || "auto");
  }

  function processComposer() {
    document.querySelectorAll('textarea._27c9245, textarea[class*="27c9245"], .b13855df').forEach((el) => {
      syncComposerEl(el);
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

  document.addEventListener("input", (event) => {
    if (!enabled) return;
    const el = event.target;
    if (!el || !el.matches) return;
    if (el.matches('textarea._27c9245, textarea[class*="27c9245"]')) {
      syncComposerEl(el);
      const mirror = el.parentElement && el.parentElement.querySelector(".b13855df");
      if (mirror) stampDir(mirror, detectTextDir(el.value || "") || "auto");
    }
  }, true);

  window.addEventListener("ds:rtl-mode-change", syncFromAppearance);

  DS.RtlMode = {
    apply,
    setEnabled,
    syncFromAppearance,
    clearAll,
    detectTextDir,
  };
})();
