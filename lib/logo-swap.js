/**
 * Replaces the DeepSeek sidebar logo with a character image (Rias Gremory or
 * Marin Kitagawa) whenever the matching character style is active. Reverts
 * to the original logo when the style is Editorial / Instrument, and
 * re-applies the swap if the host page re-renders the sidebar.
 *
 * Primary asset per character is assets/<name>-logo.png. If that file is
 * missing, the base portrait assets/<name>.png is used instead. If both are
 * missing, the swap is skipped and the original logo is kept.
 */
(function () {
  "use strict";
  if (window.__dsLogoSwapInstalled) return;
  window.__dsLogoSwapInstalled = true;

  const DS = window.DS;
  if (!DS || !DS.Appearance) return;

  const CHARACTER_LOGO = {
    rias: "assets/rias-logo.png",
    marin: "assets/marin-logo.png",
  };
  const CHARACTER_FALLBACK = {
    rias: "assets/rias.png",
    marin: "assets/marin.png",
  };
  // Short quotes rendered as a subtitle in the sidebar logo slot. Kept short
  // so they stay legible at ~9px even when the sidebar is narrow.
  const LOGO_QUOTES = {
    rias: [
      "Kneel, servant.",
      "My adorable Ise~",
      "Crimson is my color.",
      "All yours tonight.",
      "Ufufu~♥",
    ],
    marin: [
      "Cosplay time!",
      "Stare all you want~",
      "Gojo-kun~♥",
      "Like what you see?",
      "Let's get closer!",
    ],
  };
  // Longer quotes shown through the native title tooltip on hover.
  const LOGO_LONG_QUOTES = {
    rias: [
      "Kneel. You've earned my favor.",
      "My Switch-Princess belongs to you.",
      "Touch me all you want. Every inch is yours.",
      "Stay by my side tonight. That's an order.",
    ],
    marin: [
      "Let's cosplay together!",
      "Be honest — which one says 'ruin my life in the best way'?",
      "Wanna play the Pocky Game with me?",
      "You're staring, Gojo-kun~ Like what you see?",
    ],
  };
  function pickQuote(list) {
    if (!Array.isArray(list) || list.length === 0) return "";
    return list[Math.floor(Math.random() * list.length)];
  }
  // Styles whose assets we have given up on (both primary and fallback
  // missing). Prevents an endless retry loop on every DOM mutation.
  const gaveUpStyles = new Set();

  let swappedStyle = "";
  let currentImg = null;
  let originalSvg = null;
  let originalParent = null;
  let originalNext = null;

  let observer = null;
  let lastCheckAt = 0;

  function getAssetUrl(path) {
    try {
      return chrome.runtime.getURL(path);
    } catch (_) {
      return "";
    }
  }

  function findSidebar() {
    const candidates = [
      document.querySelector("aside"),
      document.querySelector('[class*="sidebar" i]'),
      document.querySelector('[class*="sider" i]'),
      document.querySelector('[class*="sidebar-container" i]'),
    ];
    for (const el of candidates) {
      if (!el) continue;
      if (el.offsetHeight < 150) continue;
      if (el.offsetWidth > window.innerWidth * 0.6) continue;
      return el;
    }
    return null;
  }

  function findLogo() {
    // The DeepSeek wordmark lives inside div.e066abb8 as a single <svg>
    // with an explicit 143x23 box. That is our primary target.
    const explicit = document.querySelector("div.e066abb8 > svg");
    if (explicit && !explicit.closest(".ds-character-logo-wrap")) {
      const rect = explicit.getBoundingClientRect();
      // Sanity check: keep the swap confined to the header area.
      if (rect.width > 0 && rect.top < 240) return explicit;
    }
    // Fallback scan: look for any svg/img near the top-left of the sidebar.
    const sidebar = findSidebar();
    if (!sidebar) return null;
    const nodes = sidebar.querySelectorAll("svg, img");
    for (const el of nodes) {
      if (el.closest(".ds-character-logo-wrap")) continue;
      if (el.classList && el.classList.contains("ds-character-logo")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.top < 120 && rect.width >= 16 && rect.width <= 200 && rect.height >= 16 && rect.height <= 200) {
        return el;
      }
    }
    return null;
  }

  function restore() {
    if (currentImg) {
      try {
        if (currentImg.parentNode) currentImg.parentNode.removeChild(currentImg);
      } catch (_) {}
    }
    try {
      if (originalParent && originalSvg && !originalSvg.isConnected && originalParent.isConnected) {
        if (originalNext && originalNext.parentNode === originalParent) {
          originalParent.insertBefore(originalSvg, originalNext);
        } else {
          originalParent.appendChild(originalSvg);
        }
      }
    } catch (_) {}
    swappedStyle = "";
    currentImg = null;
    originalSvg = null;
    originalParent = null;
    originalNext = null;
  }

  function buildLogoWrap(style) {
    const wrap = document.createElement("div");
    wrap.className = "ds-character-logo-wrap ds-character-logo-wrap--" + style;
    const title = pickQuote(LOGO_LONG_QUOTES[style]);
    if (title) wrap.title = title;

    const img = document.createElement("img");
    img.className = "ds-character-logo-img";
    img.alt = style === "rias" ? "Rias Gremory" : "Marin Kitagawa";
    img.draggable = false;

    let triedFallback = false;
    img.onerror = () => {
      if (triedFallback) {
        // Both primary and fallback failed. Give up on this style until
        // the next page load so we do not thrash on every re-render.
        gaveUpStyles.add(style);
        restore();
        return;
      }
      triedFallback = true;
      img.src = getAssetUrl(CHARACTER_FALLBACK[style]);
    };
    img.src = getAssetUrl(CHARACTER_LOGO[style]);

    const text = document.createElement("div");
    text.className = "ds-character-logo-text";

    const name = document.createElement("span");
    name.className = "ds-character-logo-name";
    name.textContent = style === "rias" ? "Rias" : "Marin";

    const quote = document.createElement("span");
    quote.className = "ds-character-logo-quote";
    quote.textContent = pickQuote(LOGO_QUOTES[style]);

    text.appendChild(name);
    text.appendChild(quote);

    wrap.appendChild(img);
    wrap.appendChild(text);
    return wrap;
  }

  function swapTo(style) {
    if (!CHARACTER_LOGO[style]) return;
    if (gaveUpStyles.has(style)) return;
    if (swappedStyle === style && currentImg && currentImg.isConnected) return;

    // Clean up any prior swap first (so switching Rias <-> Marin works).
    restore();

    const logoEl = findLogo();
    if (!logoEl) return;

    const wrap = buildLogoWrap(style);
    const parent = logoEl.parentNode;
    if (!parent) return;

    originalSvg = logoEl;
    originalParent = parent;
    originalNext = logoEl.nextSibling;

    try {
      parent.replaceChild(wrap, logoEl);
    } catch (_) {
      return;
    }

    currentImg = wrap;
    swappedStyle = style;
  }

  function visualsEnabled() {
    return DS.Appearance && DS.Appearance.getCharacterVisuals
      ? DS.Appearance.getCharacterVisuals()
      : false;
  }

  function applyCurrentStyle() {
    // Pause state and the user-facing character-visuals toggle both force the
    // native DeepSeek logo back.
    if (document.documentElement.dataset.dsExtensionPaused === "1") {
      restore();
      return;
    }
    if (!visualsEnabled()) {
      restore();
      return;
    }
    const style = DS.Appearance.getStyle ? DS.Appearance.getStyle() : "";
    if (CHARACTER_LOGO[style]) swapTo(style);
    else restore();
  }

  window.addEventListener("ds:style-change", applyCurrentStyle);
  window.addEventListener("ds:character-visuals-change", () => {
    lastCheckAt = 0;
    applyCurrentStyle();
  });
  window.addEventListener("storage", (event) => {
    const key = (DS.Appearance && DS.Appearance.STYLE_KEY) || "ds_mode_ui_style";
    if (event.key === key) applyCurrentStyle();
  });

  // Throttled re-check: the host page re-renders on every streaming token,
  // so we only verify once per 300ms whether our swap is still in place.
  function scheduleCheck() {
    const now = Date.now();
    if (now - lastCheckAt < 300) return;
    lastCheckAt = now;
    if (!visualsEnabled()) return;
    const style = DS.Appearance.getStyle ? DS.Appearance.getStyle() : "";
    if (!CHARACTER_LOGO[style]) return;
    if (currentImg && currentImg.isConnected) return;
    swappedStyle = "";
    currentImg = null;
    applyCurrentStyle();
  }

  function init() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", init, { once: true });
      return;
    }
    observer = new MutationObserver(scheduleCheck);
    observer.observe(document.body, { childList: true, subtree: true });
    // React to pause/resume immediately (not throttled) so the native logo
    // returns the instant the user pauses the extension.
    const pauseObserver = new MutationObserver(() => {
      lastCheckAt = 0;
      applyCurrentStyle();
    });
    pauseObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-ds-extension-paused"],
    });
    applyCurrentStyle();
  }
  init();
})();