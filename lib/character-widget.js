/**
 * Floating character switcher widget for the Rias Gremory and Marin Kitagawa
 * character styles. Clicking a portrait applies the matching style; clicking
 * the active portrait falls back to Editorial.
 */
(function () {
  "use strict";
  if (window.__dsCharacterWidgetInstalled) return;
  window.__dsCharacterWidgetInstalled = true;

  const DS = window.DS;
  if (!DS || !DS.Appearance) return;
  const APPEARANCE = DS.Appearance;
  const FALLBACK_STYLE = "editorial";

  function getAssetUrl(path) {
    try {
      return chrome.runtime.getURL(path);
    } catch (_) {
      return "";
    }
  }

  const CHARACTERS = [
    {
      id: "rias",
      label: "Rias Gremory",
      // Primary PNG asset; the SVG below is the fallback when the file
      // is missing or fails to load.
      asset: "assets/rias.png",
      lines: [
        "Kneel, Ise. You belong to me — body and soul.",
        "My Switch-Princess belongs to you... and only you.",
        "Touch me all you want. Every inch of me is yours.",
        "You're an honest kid with perverted thoughts too. Ufufu~♥",
        "Come here. Let me reward my favorite servant properly.",
        "I sleep naked, you know. Care to join me?",
        "My body is the source of your power. Use it well, Ise.",
        "One thousand spankings... and then I'll forgive you.",
        "Stay by my side tonight. That's an order from your Master.",
        "My crimson hair, my heart, my body — all of it is yours to claim.",
      ],
      svg:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
        '<radialGradient id="ds-rias-bg" cx="50%" cy="30%" r="80%">' +
        '<stop offset="0%" stop-color="#3a0a18"/><stop offset="100%" stop-color="#12060a"/>' +
        '</radialGradient>' +
        '<linearGradient id="ds-rias-hair" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#c8113a"/><stop offset="100%" stop-color="#7a0a22"/>' +
        '</linearGradient>' +
        '</defs>' +
        '<rect width="120" height="120" fill="url(#ds-rias-bg)"/>' +
        '<path d="M28 116 Q22 60 40 30 Q60 8 80 30 Q98 60 92 116 Z" fill="url(#ds-rias-hair)"/>' +
        '<ellipse cx="60" cy="70" rx="22" ry="26" fill="#f7d6c5"/>' +
        '<path d="M36 62 Q40 34 60 30 Q80 34 84 62 Q76 48 60 46 Q44 48 36 62 Z" fill="#a00d2e"/>' +
        '<ellipse cx="50" cy="72" rx="3.4" ry="4.4" fill="#2f7d95"/>' +
        '<ellipse cx="70" cy="72" rx="3.4" ry="4.4" fill="#2f7d95"/>' +
        '<circle cx="51" cy="71" r="1" fill="#ffffff"/>' +
        '<circle cx="71" cy="71" r="1" fill="#ffffff"/>' +
        '<path d="M56 86 Q60 90 64 86" stroke="#8b2a3e" stroke-width="1.6" fill="none" stroke-linecap="round"/>' +
        '<path d="M34 56 Q26 60 24 74" stroke="#c8113a" stroke-width="4" fill="none" stroke-linecap="round"/>' +
        '<path d="M86 56 Q94 60 96 74" stroke="#c8113a" stroke-width="4" fill="none" stroke-linecap="round"/>' +
        '</svg>',
    },
    {
      id: "marin",
      label: "Marin Kitagawa",
      asset: "assets/marin.png",
      lines: [
        "Gojo-kun, be honest — which one says 'you'd ruin my life in the best way'?",
        "Wanna play the Pocky Game with me? Come on, one bite~",
        "You're staring, Gojo-kun~ Like what you see?",
        "I'll wear the hell out of this outfit... just for you.",
        "Why don't we? You know... date?",
        "You get so flustered when I'm a little naked around you. It's adorable.",
        "Gojo-kun, help me zip this up... slowly.",
        "I want to be your favorite cosplay... and your favorite everything.",
        "Stay close, Gojo-kun. I might get lonely without you.",
        "You made this costume with your hands. Now let me show you how it looks up close.",
      ],
      svg:
        '<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
        '<radialGradient id="ds-marin-bg" cx="50%" cy="25%" r="85%">' +
        '<stop offset="0%" stop-color="#3d1a2c"/><stop offset="100%" stop-color="#140810"/>' +
        '</radialGradient>' +
        '<linearGradient id="ds-marin-hair" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#ffe2a8"/><stop offset="60%" stop-color="#f9c98f"/>' +
        '<stop offset="100%" stop-color="#f472b6"/>' +
        '</linearGradient>' +
        '</defs>' +
        '<rect width="120" height="120" fill="url(#ds-marin-bg)"/>' +
        '<path d="M26 116 Q20 64 40 34 Q60 12 80 34 Q100 64 94 116 Z" fill="url(#ds-marin-hair)"/>' +
        '<ellipse cx="60" cy="70" rx="22" ry="26" fill="#fbe0cf"/>' +
        '<path d="M36 60 Q40 34 60 30 Q80 34 84 60 Q78 48 60 46 Q42 48 36 60 Z" fill="#ffe2a8"/>' +
        '<ellipse cx="50" cy="71" rx="3.6" ry="4.6" fill="#f2789a"/>' +
        '<ellipse cx="70" cy="71" rx="3.6" ry="4.6" fill="#f2789a"/>' +
        '<circle cx="51" cy="70" r="1.2" fill="#ffffff"/>' +
        '<circle cx="71" cy="70" r="1.2" fill="#ffffff"/>' +
        '<path d="M56 86 Q60 90 64 86" stroke="#c83d6b" stroke-width="1.6" fill="none" stroke-linecap="round"/>' +
        '<circle cx="34" cy="60" r="3.2" fill="#ec4899"/>' +
        '<circle cx="86" cy="60" r="3.2" fill="#ec4899"/>' +
        '</svg>',
    },
  ];

  let widgetEl = null;
  let bubbleTimer = 0;

  function isCharacterStyle(id) {
    return CHARACTERS.some((c) => c.id === id);
  }

  function quoteFor(id) {
    const c = CHARACTERS.find((x) => x.id === id);
    if (!c || !c.lines.length) return "";
    return c.lines[Math.floor(Math.random() * c.lines.length)];
  }

  function applyCharacterStyle(id) {
    if (!APPEARANCE.setStyle) return;
    const active = APPEARANCE.getStyle ? APPEARANCE.getStyle() : "";
    if (active === id) {
      // Clicking the active portrait returns to the default Editorial style.
      if (APPEARANCE.setAccent) APPEARANCE.setAccent(null);
      APPEARANCE.setStyle(FALLBACK_STYLE);
      return;
    }
    if (APPEARANCE.setAccent) APPEARANCE.setAccent(null);
    APPEARANCE.setStyle(id);
  }

  function showQuote(id) {
    if (!widgetEl) return;
    const bubble = widgetEl.querySelector(".ds-character-widget__bubble");
    if (!bubble) return;
    bubble.textContent = quoteFor(id);
    bubble.classList.add("is-visible");
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => bubble.classList.remove("is-visible"), 4200);
  }

  function refreshActive() {
    if (!widgetEl) return;
    const style = APPEARANCE.getStyle ? APPEARANCE.getStyle() : "";
    widgetEl.dataset.active = isCharacterStyle(style) ? style : "";
    const buttons = widgetEl.querySelectorAll(".ds-character-widget__portrait");
    for (const btn of buttons) {
      const on = btn.dataset.character === style;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function buildPortrait(character) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ds-character-widget__portrait";
    btn.dataset.character = character.id;
    btn.setAttribute("aria-label", "Switch to " + character.label + " style");
    btn.setAttribute("title", character.label);
    btn.setAttribute("aria-pressed", "false");

    // Show the built-in SVG immediately so the widget never renders empty.
    btn.innerHTML = character.svg;

    // Try to upgrade to the PNG asset when it loads. If the file is missing
    // the SVG stays in place.
    const assetUrl = character.asset ? getAssetUrl(character.asset) : "";
    if (assetUrl) {
      const img = document.createElement("img");
      img.alt = character.label;
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "cover";
      img.style.display = "block";
      img.style.pointerEvents = "none";
      img.onload = () => {
        // Replace SVG only when the image is ready, so there is no broken-image flicker.
        btn.innerHTML = "";
        btn.appendChild(img);
      };
      img.src = assetUrl;
    }

    btn.addEventListener("click", () => {
      applyCharacterStyle(character.id);
      showQuote(character.id);
      refreshActive();
    });
    return btn;
  }

  function mount() {
    if (widgetEl || !document.body) return;
    widgetEl = document.createElement("div");
    widgetEl.className = "ds-character-widget";
    widgetEl.setAttribute("role", "group");
    widgetEl.setAttribute("aria-label", "Character styles");

    const bubble = document.createElement("div");
    bubble.className = "ds-character-widget__bubble";
    bubble.setAttribute("aria-live", "polite");

    const stage = document.createElement("div");
    stage.className = "ds-character-widget__stage";
    for (const c of CHARACTERS) {
      stage.appendChild(buildPortrait(c));
    }

    widgetEl.appendChild(bubble);
    widgetEl.appendChild(stage);
    document.body.appendChild(widgetEl);

    refreshActive();

    // Keep the active ring in sync when the style changes from anywhere else.
    window.addEventListener("ds:style-change", refreshActive);
    window.addEventListener("storage", (event) => {
      if (event.key === APPEARANCE.STYLE_KEY) refreshActive();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();