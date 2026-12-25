/**
 * Theme and visual style bridge for the extension UI.
 *
 * 1. Light/dark polarity tracks DeepSeek's active page theme (not just
 *    prefers-color-scheme) via `data-ds-extension-theme="light|dark"`.
 * 2. User-selectable UI style switches between:
 *      - "editorial"  (02: Editorial Drafting, warm stone/charcoal + teal)
 *      - "instrument" (01: Signal Instrument, anodized graphite + vermilion)
 *    persisted in localStorage and synced across open DeepSeek tabs.
 */
(function () {
  "use strict";
  if (window.__dsAppearanceBridgeInstalled) return;
  window.__dsAppearanceBridgeInstalled = true;

  const DS = window.DS;
  const ROOT = document.documentElement;
  const STYLE_KEY = "ds_mode_ui_style";
  const DEFAULT_STYLE = "editorial";
  const ACCENT_KEY = "ds_mode_accent_color";
  const RADIUS_KEY = "ds_mode_corner_radius";
  const CHARACTER_VISUALS_KEY = "ds_mode_character_visuals";
  const RADIUS_MIN = 0;
  const RADIUS_MAX = 24;
  const TOOLBAR_ORDER_KEY = "ds_mode_toolbar_order";
  const RAIL_STYLE_KEY = "ds_mode_rail_style";
  const DEFAULT_RAIL_STYLE = "ruler";
  const RAIL_STYLES = [
    {
      id: "peek",
      label: "A · Peek rail",
      desc: "34px rail with edge fade mask, pinned dots, and a single-turn hover card.",
    },
    {
      id: "expandable",
      label: "B · Expandable list",
      desc: "34px rail that widens on hover to show a scrollable prompt outline.",
    },
    {
      id: "ruler",
      label: "C · Edge ruler",
      desc: "Minimal 12px overview ruler with colored markers and a single-turn peek tooltip.",
    },
  ];
  const VALID_RAIL_STYLES = new Set(RAIL_STYLES.map((r) => r.id));
  const THEME_SWATCHES = [
    { id: "editorial", label: "02 · Editorial Teal", style: "editorial", top: "#0f6b5f", left: "#72d1c2", right: "#6b7b78" },
    { id: "instrument", label: "01 · Signal Copper", style: "instrument", top: "#b33a09", left: "#fdba74", right: "#7c6d63" },
    { id: "rias", label: "03 · Rias Crimson", style: "rias", top: "#8f0a26", left: "#e11d48", right: "#5a0518" },
    { id: "marin", label: "04 · Marin Cosplay", style: "marin", top: "#c4125f", left: "#f9a8d4", right: "#8a0b46" },
    { id: "cobalt", label: "Cobalt", light: "#1d4ed8", dark: "#60a5fa", top: "#1e40af", left: "#93c5fd", right: "#64748b" },
    { id: "graphite", label: "Graphite", light: "#3f4650", dark: "#9ca6b2", top: "#475569", left: "#cbd5e1", right: "#6b7280" },
    { id: "navy", label: "Slate Navy", light: "#1e3a5f", dark: "#7aa2d4", top: "#1e3a5f", left: "#a5c4e8", right: "#64748b" },
    { id: "storm", label: "Storm", light: "#3b4b63", dark: "#98aac4", top: "#3b4b63", left: "#c2cee0", right: "#6b7280" },
    { id: "forest", label: "Forest", light: "#166534", dark: "#4ade80", top: "#166534", left: "#86efac", right: "#6b7f70" },
    { id: "sage", label: "Sage", light: "#3d5a47", dark: "#86b896", top: "#3f5f4a", left: "#b8d5c1", right: "#727e75" },
    { id: "ochre", label: "Ochre", light: "#854d0e", dark: "#eab308", top: "#785200", left: "#fde047", right: "#877f62" },
    { id: "terracotta", label: "Terracotta", light: "#9a3412", dark: "#fb923c", top: "#7c2d12", left: "#fdba74", right: "#8c7264" },
    { id: "burgundy", label: "Burgundy", light: "#881337", dark: "#fb7185", top: "#881337", left: "#fda4af", right: "#8c7078" },
  ];
  const TOOLBAR_ITEMS = [
    { id: "deepthink", label: "DeepThink" },
    { id: "search", label: "Search" },
    { id: "extension", label: "Extension On" },
    { id: "errors", label: "Errors" },
    { id: "mode", label: "Mode" },
    { id: "skills", label: "Skills" },
    { id: "workspace", label: "Workspace" },
    { id: "shell", label: "Shell" },
  ];
  const DEFAULT_TOOLBAR_ORDER = TOOLBAR_ITEMS.map((item) => item.id);
  const VALID_TOOLBAR_IDS = new Set(DEFAULT_TOOLBAR_ORDER);
  const STYLES = [
    {
      id: "instrument",
      label: "01 · Signal Instrument",
      desc: "Anodized matte chassis, tight 2-4px edges, connected segmented toolbar, Vermilion Copper accent.",
      swatches: ["#0e1116", "#161b22", "#eceef0", "#fb923c"],
    },
    {
      id: "editorial",
      label: "02 · Editorial Drafting",
      desc: "Warm stone paper and charcoal-slate, stepped 4-12px radii, calm Mineral Teal accent.",
      swatches: ["#f6f5f2", "#141517", "#0f6b5f", "#5ec4b4"],
    },
    {
      id: "rias",
      label: "03 · Crimson Noble (Rias)",
      desc: "Ivory page, deep crimson accent, soft noble radii, and a Gremory aura ring on active chrome.",
      swatches: ["#f7f1ea", "#b01030", "#e11d48", "#8f0a26"],
    },
    {
      id: "marin",
      label: "04 · Golden Cosplay (Marin)",
      desc: "Cream paper, hot pink accent, playful rounded corners, and a shimmer highlight on active chrome.",
      swatches: ["#fdf8f0", "#e11d74", "#f472b6", "#c4125f"],
    },
  ];
  const VALID_STYLES = new Set(STYLES.map((s) => s.id));

  let lastTheme = "";
  let lastStyle = "";
  let lastRailStyle = "";

  function normalizeRailStyle(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "c" || raw === "ruler" || raw === "edge") return "ruler";
    if (raw === "a" || raw === "peek") return "peek";
    if (raw === "b" || raw === "expandable" || raw === "list" || raw === "outline") return "expandable";
    return VALID_RAIL_STYLES.has(raw) ? raw : null;
  }

  function readStoredRailStyle() {
    try {
      return normalizeRailStyle(localStorage.getItem(RAIL_STYLE_KEY)) || DEFAULT_RAIL_STYLE;
    } catch (_) {
      return DEFAULT_RAIL_STYLE;
    }
  }

  function applyRailStyle(style) {
    const next = normalizeRailStyle(style) || DEFAULT_RAIL_STYLE;
    if (next === lastRailStyle && ROOT.dataset.dsRailStyle === next) return next;
    lastRailStyle = next;
    ROOT.dataset.dsRailStyle = next;
    try {
      window.dispatchEvent(new CustomEvent("ds:rail-style-change", { detail: { railStyle: next } }));
    } catch (_) {}
    return next;
  }

  function setRailStyle(style) {
    const next = normalizeRailStyle(style);
    if (!next) return null;
    try {
      localStorage.setItem(RAIL_STYLE_KEY, next);
    } catch (_) {}
    return applyRailStyle(next);
  }

  function getRailStyle() {
    return lastRailStyle || readStoredRailStyle();
  }

  function normalizeStyle(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "01" || raw === "signal" || raw === "instrument") return "instrument";
    if (raw === "02" || raw === "drafting" || raw === "editorial") return "editorial";
    if (raw === "rias" || raw === "gremory" || raw === "crimson") return "rias";
    if (raw === "marin" || raw === "kitagawa" || raw === "cosplay") return "marin";
    if (VALID_STYLES.has(raw)) return raw;
    // Accept any registered custom character as a valid style.
    if (window.DS && window.DS.Characters) {
      const c = window.DS.Characters.get(raw);
      if (c && !c.builtIn) return raw;
    }
    return null;
  }

  function readStoredStyle() {
    try {
      return normalizeStyle(localStorage.getItem(STYLE_KEY)) || DEFAULT_STYLE;
    } catch (_) {
      return DEFAULT_STYLE;
    }
  }

  function applyStyle(style) {
    const next = normalizeStyle(style) || DEFAULT_STYLE;
    if (next === lastStyle && ROOT.dataset.dsExtensionStyle === next) return next;
    lastStyle = next;
    ROOT.dataset.dsExtensionStyle = next;

    // Character-aware accent handling:
    //   - Custom character: apply its accent inline (custom style IDs have
    //     no matching theme.css block, so the inline accent drives the look).
    //   - Built-in character (rias/marin): clear inline accent; theme.css
    //     provides the accent directly.
    //   - Editorial/instrument: restore any user-stored custom accent.
    const custom = window.DS && window.DS.Characters
      ? window.DS.Characters.get(next)
      : null;
    if (custom && !custom.builtIn && custom.accent) {
      applyAccent(custom.accent);
    } else if (custom && custom.builtIn) {
      applyAccent(null);
    } else {
      applyAccent(readStoredAccent() || null);
    }

    try {
      window.dispatchEvent(new CustomEvent("ds:style-change", { detail: { style: next } }));
    } catch (_) {}
    return next;
  }

  function setStyle(style) {
    const next = normalizeStyle(style);
    if (!next) return null;
    try {
      localStorage.setItem(STYLE_KEY, next);
    } catch (_) {}
    return applyStyle(next);
  }

  function getStyle() {
    return lastStyle || readStoredStyle();
  }

  function toggleStyle() {
    return setStyle(getStyle() === "instrument" ? "editorial" : "instrument");
  }

  function normalizeRadius(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, Math.round(n)));
  }

  function readStoredRadius() {
    try {
      return normalizeRadius(localStorage.getItem(RADIUS_KEY));
    } catch (_) {
      return null;
    }
  }

  function applyRadius(value) {
    const r = normalizeRadius(value);
    if (r === null) {
      ROOT.style.removeProperty("--ds-radius-xs");
      ROOT.style.removeProperty("--ds-radius-sm");
      ROOT.style.removeProperty("--ds-radius-md");
      ROOT.style.removeProperty("--ds-radius-lg");
      delete ROOT.dataset.dsCustomRadius;
      return null;
    }
    const xs = r === 0 ? 0 : Math.max(1, Math.round(r * 0.45));
    const sm = r === 0 ? 0 : Math.max(1, Math.round(r * 0.75));
    const lg = r === 0 ? 0 : Math.min(28, Math.round(r * 1.35));
    ROOT.style.setProperty("--ds-radius-xs", xs + "px");
    ROOT.style.setProperty("--ds-radius-sm", sm + "px");
    ROOT.style.setProperty("--ds-radius-md", r + "px");
    ROOT.style.setProperty("--ds-radius-lg", lg + "px");
    ROOT.dataset.dsCustomRadius = String(r);
    return r;
  }

  function setRadius(value) {
    const next = normalizeRadius(value);
    try {
      if (next === null) localStorage.removeItem(RADIUS_KEY);
      else localStorage.setItem(RADIUS_KEY, String(next));
    } catch (_) {}
    applyRadius(next);
    try {
      window.dispatchEvent(new CustomEvent("ds:radius-change", { detail: { radius: next } }));
    } catch (_) {}
    return next;
  }

  function resetRadius() {
    return setRadius(null);
  }

  function getDefaultRadiusForStyle(style) {
    const s = style || getStyle();
    if (s === "instrument") return 4;
    if (s === "rias") return 10;
    if (s === "marin") return 14;
    return 8;
  }

  // Character visuals toggle: controls both the floating portrait widget and
  // the sidebar logo swap. Default is disabled (opt-in). Exposed on <html>
  // via data-ds-character-visuals so CSS can hide the widget without JS.
  function readStoredCharacterVisuals() {
    try {
      const raw = localStorage.getItem(CHARACTER_VISUALS_KEY);
      if (raw === null) return false;
      return raw === "1" || raw === "true";
    } catch (_) {
      return false;
    }
  }

  function applyCharacterVisuals(enabled) {
    const on = enabled === true;
    ROOT.dataset.dsCharacterVisuals = on ? "on" : "off";
    return on;
  }

  function setCharacterVisuals(enabled) {
    const on = !!enabled;
    try {
      localStorage.setItem(CHARACTER_VISUALS_KEY, on ? "1" : "0");
    } catch (_) {}
    applyCharacterVisuals(on);
    try {
      window.dispatchEvent(new CustomEvent("ds:character-visuals-change", { detail: { enabled: on } }));
    } catch (_) {}
    return on;
  }

  function getCharacterVisuals() {
    return readStoredCharacterVisuals();
  }

  function toggleCharacterVisuals() {
    return setCharacterVisuals(!getCharacterVisuals());
  }

  function hexToRgb(hex) {
    const clean = String(hex || "").trim().replace(/^#/, "");
    if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function rgbToHex(r, g, b) {
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return "#" + [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, "0")).join("");
  }

  function mixRgb(a, b, t) {
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
  }

  function relLum(rgb) {
    const [r, g, b] = rgb.map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function bestInk(bgRgb) {
    const lum = relLum(bgRgb);
    const whiteRatio = 1.05 / (lum + 0.05);
    const darkRatio = (lum + 0.05) / (relLum([17, 21, 26]) + 0.05);
    return whiteRatio >= darkRatio ? "#ffffff" : "#11151a";
  }

  function normalizeAccent(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return null;
    if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
    const hit = THEME_SWATCHES.find((s) => s.id === raw && !s.style);
    return hit ? hit.id : null;
  }

  function readStoredAccent() {
    try {
      return normalizeAccent(localStorage.getItem(ACCENT_KEY));
    } catch (_) {
      return null;
    }
  }

  function applyAccent(value, themeOverride) {
    const idOrHex = normalizeAccent(value);
    if (!idOrHex) {
      ROOT.style.removeProperty("--ds-accent");
      ROOT.style.removeProperty("--ds-accent-hover");
      ROOT.style.removeProperty("--ds-accent-ink");
      ROOT.style.removeProperty("--ds-accent-soft");
      ROOT.style.removeProperty("--ds-accent-line");
      delete ROOT.dataset.dsCustomAccent;
      return null;
    }
    const theme = themeOverride || lastTheme || detectTheme();
    const isDark = theme === "dark";
    const preset = THEME_SWATCHES.find((s) => s.id === idOrHex);
    const baseHex = preset ? (isDark ? preset.dark : preset.light) : idOrHex;
    let rgb = hexToRgb(baseHex);
    if (!rgb) return null;
    // Keep custom hexes readable on dark or light surfaces.
    if (!preset) {
      const lum = relLum(rgb);
      if (isDark && lum < 0.25) rgb = mixRgb(rgb, [255, 255, 255], 0.42);
      else if (!isDark && lum > 0.45) rgb = mixRgb(rgb, [0, 0, 0], 0.35);
    }
    const accent = rgbToHex(rgb[0], rgb[1], rgb[2]);
    const hoverRgb = isDark ? mixRgb(rgb, [255, 255, 255], 0.2) : mixRgb(rgb, [0, 0, 0], 0.16);
    const hover = rgbToHex(hoverRgb[0], hoverRgb[1], hoverRgb[2]);
    const softBase = isDark ? [20, 22, 26] : [255, 255, 255];
    const softRgb = mixRgb(softBase, rgb, isDark ? 0.24 : 0.13);
    const soft = rgbToHex(softRgb[0], softRgb[1], softRgb[2]);
    const ink = bestInk(rgb);
    ROOT.style.setProperty("--ds-accent", accent);
    ROOT.style.setProperty("--ds-accent-hover", hover);
    ROOT.style.setProperty("--ds-accent-ink", ink);
    ROOT.style.setProperty("--ds-accent-soft", soft);
    ROOT.style.setProperty("--ds-accent-line", accent);
    ROOT.dataset.dsCustomAccent = idOrHex;
    return idOrHex;
  }

  function setAccent(value) {
    const next = normalizeAccent(value);
    try {
      if (!next) localStorage.removeItem(ACCENT_KEY);
      else localStorage.setItem(ACCENT_KEY, next);
    } catch (_) {}
    applyAccent(next);
    try {
      window.dispatchEvent(new CustomEvent("ds:accent-change", { detail: { accent: next } }));
    } catch (_) {}
    return next;
  }

  function selectThemeSwatch(idOrHex) {
    const preset = THEME_SWATCHES.find((s) => s.id === idOrHex);
    if (preset && preset.style) {
      // applyStyle handles accent application for all character styles,
      // including custom ones (inline accent) and built-ins (theme.css).
      setStyle(preset.style);
      return { style: preset.style, accent: preset.customAccent || null };
    }
    const accent = setAccent(idOrHex);
    return { style: getStyle(), accent };
  }

  function normalizeToolbarOrder(input) {
    const out = [];
    const seen = new Set();
    if (Array.isArray(input)) {
      for (const raw of input) {
        const id = String(raw || "").trim().toLowerCase();
        if (VALID_TOOLBAR_IDS.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    for (const id of DEFAULT_TOOLBAR_ORDER) {
      if (!seen.has(id)) out.push(id);
    }
    return out;
  }

  function readToolbarOrder() {
    try {
      const raw = localStorage.getItem(TOOLBAR_ORDER_KEY);
      if (!raw) return DEFAULT_TOOLBAR_ORDER.slice();
      return normalizeToolbarOrder(JSON.parse(raw));
    } catch (_) {
      return DEFAULT_TOOLBAR_ORDER.slice();
    }
  }

  function identifyToolbarNode(el) {
    if (!el || !el.classList) return null;
    if (el.classList.contains("ds-extension-toggle-button")) return "extension";
    if (el.classList.contains("ds-console-errors-button")) return "errors";
    if (el.classList.contains("ds-mode-toggle-button")) return "mode";
    if (el.classList.contains("ds-skills-toggle-button")) return "skills";
    if (el.classList.contains("ds-workspace-toggle-button")) return "workspace";
    if (el.classList.contains("ds-shell-toggle-button")) return "shell";
    if (el.classList.contains("ds-toggle-button")) {
      const text = (el.textContent || "").trim().toLowerCase();
      if (text.includes("deepthink")) return "deepthink";
      if (text.includes("search")) return "search";
    }
    return null;
  }

  function applyToolbarOrder(bar, orderOverride) {
    const target = bar || document.querySelector("div._58b31c9");
    if (!target) return false;
    const order = normalizeToolbarOrder(orderOverride || readToolbarOrder());
    const pos = new Map(order.map((id, idx) => [id, String(idx)]));
    let idxFallback = order.length;
    for (const child of target.children) {
      const id = identifyToolbarNode(child);
      const nextOrder = id ? (pos.get(id) || String(idxFallback)) : String(idxFallback++);
      if (child.style.order !== nextOrder) child.style.order = nextOrder;
    }
    return true;
  }

  function setToolbarOrder(order) {
    const next = normalizeToolbarOrder(order);
    try {
      localStorage.setItem(TOOLBAR_ORDER_KEY, JSON.stringify(next));
    } catch (_) {}
    applyToolbarOrder(null, next);
    try {
      window.dispatchEvent(new CustomEvent("ds:toolbar-order-change", { detail: { order: next } }));
    } catch (_) {}
    return next;
  }

  function moveToolbarItem(id, toIndex) {
    const order = readToolbarOrder();
    const from = order.indexOf(String(id || "").trim().toLowerCase());
    if (from === -1) return order;
    const clamped = Math.max(0, Math.min(order.length - 1, Math.round(Number(toIndex))));
    if (from === clamped) return order;
    const [item] = order.splice(from, 1);
    order.splice(clamped, 0, item);
    return setToolbarOrder(order);
  }

  function resetToolbarOrder() {
    return setToolbarOrder(DEFAULT_TOOLBAR_ORDER.slice());
  }

  function themeFromAttributes() {
    const candidates = [ROOT, document.body].filter(Boolean);
    for (const el of candidates) {
      if (el.hasAttribute("data-ds-dark-theme")) return "dark";
      const values = [
        el.getAttribute("data-theme"),
        el.getAttribute("data-color-mode"),
        el.getAttribute("theme"),
        typeof el.className === "string" ? el.className : "",
      ].join(" ").toLowerCase();
      if (/(^|[\s_-])(dark|night)(?=$|[\s_-])/.test(values)) return "dark";
      if (/(^|[\s_-])(light|day)(?=$|[\s_-])/.test(values)) return "light";
    }
    return "";
  }

  function luminance(color) {
    const m = String(color || "").match(/rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return null;
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])].map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function detectTheme() {
    const byAttribute = themeFromAttributes();
    if (byAttribute) return byAttribute;
    // DeepSeek marks dark mode exclusively with body[data-ds-dark-theme] / body.dark
    // and removes both in light mode; trust that once the app shell is mounted so
    // host-theme.css background overrides cannot trap polarity in dark mode.
    if (document.body && document.querySelector("#root .cb86951c, #root .b8812f16")) {
      return "light";
    }
    const bodyColor = document.body ? getComputedStyle(document.body).backgroundColor : "";
    const rootColor = getComputedStyle(ROOT).backgroundColor;
    const score = luminance(bodyColor) ?? luminance(rootColor);
    if (score != null && score < 0.42) return "dark";
    if (score != null && score > 0.62) return "light";
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyTheme() {
    const theme = detectTheme();
    if (theme === lastTheme) return;
    lastTheme = theme;
    ROOT.dataset.dsExtensionTheme = theme;

    // Preserve the custom character accent across theme flips: only fall
    // back to the stored accent when the current style is not a character.
    const style = lastStyle || readStoredStyle();
    const custom = window.DS && window.DS.Characters
      ? window.DS.Characters.get(style)
      : null;
    if (custom && !custom.builtIn && custom.accent) {
      applyAccent(custom.accent, theme);
    } else if (custom && custom.builtIn) {
      applyAccent(null, theme);
    } else {
      applyAccent(readStoredAccent(), theme);
    }
  }

  applyStyle(readStoredStyle());
  applyRailStyle(readStoredRailStyle());
  applyRadius(readStoredRadius());
  applyCharacterVisuals(readStoredCharacterVisuals());
  applyTheme();
  // Note: applyStyle and applyTheme both handle accent application for
  // character styles; no separate applyAccent call is needed here.

  // Sync THEME_SWATCHES whenever the character registry changes so the
  // swatch grid picks up new custom characters on next open.
  function syncCustomCharacterSwatches() {
    const registry = window.DS && window.DS.Characters;
    if (!registry) return;
    const customChars = registry.list().filter((c) => !c.builtIn);
    const customIds = new Set(customChars.map((c) => c.id));

    // Remove swatches for deleted characters.
    for (let i = THEME_SWATCHES.length - 1; i >= 0; i--) {
      if (THEME_SWATCHES[i].custom && !customIds.has(THEME_SWATCHES[i].id)) {
        THEME_SWATCHES.splice(i, 1);
      }
    }

    // Add swatches for new characters.
    for (const c of customChars) {
      if (THEME_SWATCHES.some((s) => s.id === c.id)) continue;
      const rgb = hexToRgb(c.accent);
      const left = rgb ? rgbToHex(...mixRgb(rgb, [255, 255, 255], 0.35)) : c.accent;
      const right = rgb ? rgbToHex(...mixRgb(rgb, [0, 0, 0], 0.45)) : c.accent;
      THEME_SWATCHES.push({
        id: c.id,
        label: c.name,
        style: c.id,
        top: c.accent,
        left,
        right,
        custom: true,
        customAccent: c.accent,
      });
    }
  }
  // Custom character styles cannot be validated until the character registry
  // finishes its async load from chrome.storage.local. At initial script load
  // applyStyle(readStoredStyle()) above saw no custom characters and fell back
  // to DEFAULT_STYLE. Once the registry emits ds:characters-change we re-read
  // the raw stored style ID (bypassing normalizeStyle's validity check) and
  // re-apply it so a persisted custom-character style is restored on refresh.
  function readRawStyleId() {
    try {
      return localStorage.getItem(STYLE_KEY) || "";
    } catch (_) {
      return "";
    }
  }
  function reapplyStoredStyleAfterRegistryLoad() {
    const raw = readRawStyleId();
    if (!raw) return;
    applyStyle(raw);
  }
  window.addEventListener("ds:characters-change", () => {
    syncCustomCharacterSwatches();
    reapplyStoredStyleAfterRegistryLoad();
  });
  syncCustomCharacterSwatches();

  const observer = new MutationObserver(applyTheme);
  observer.observe(ROOT, { attributes: true, attributeFilter: ["class", "data-theme", "data-color-mode", "theme", "data-ds-dark-theme"] });
  if (document.body) {
    observer.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "data-color-mode", "theme", "data-ds-dark-theme"] });
  }
  setInterval(applyTheme, 1800);
  window.addEventListener("resize", applyTheme, { passive: true });
  window.addEventListener("storage", (event) => {
    if (event.key === STYLE_KEY) applyStyle(readStoredStyle());
    if (event.key === RAIL_STYLE_KEY) applyRailStyle(readStoredRailStyle());
    if (event.key === CHARACTER_VISUALS_KEY) {
      const on = readStoredCharacterVisuals();
      applyCharacterVisuals(on);
      try {
        window.dispatchEvent(new CustomEvent("ds:character-visuals-change", { detail: { enabled: on } }));
      } catch (_) {}
    }
    if (event.key === ACCENT_KEY) {
      const nextAccent = readStoredAccent();
      // Only apply if the current style is not a character style. Character
      // styles own their accent and would be overwritten by a foreign accent.
      const style = lastStyle || readStoredStyle();
      const custom = window.DS && window.DS.Characters
        ? window.DS.Characters.get(style)
        : null;
      if (!custom) {
        applyAccent(nextAccent);
      }
      try {
        window.dispatchEvent(new CustomEvent("ds:accent-change", { detail: { accent: nextAccent } }));
      } catch (_) {}
    }
    if (event.key === RADIUS_KEY) {
      const nextRadius = readStoredRadius();
      applyRadius(nextRadius);
      try {
        window.dispatchEvent(new CustomEvent("ds:radius-change", { detail: { radius: nextRadius } }));
      } catch (_) {}
    }
    if (event.key === TOOLBAR_ORDER_KEY) {
      const next = readToolbarOrder();
      applyToolbarOrder(null, next);
      try {
        window.dispatchEvent(new CustomEvent("ds:toolbar-order-change", { detail: { order: next } }));
      } catch (_) {}
    }
  });

  if (DS) {
    DS.Appearance = {
      STYLE_KEY,
      DEFAULT_STYLE,
      STYLES,
      ACCENT_KEY,
      THEME_SWATCHES,
      RADIUS_KEY,
      RADIUS_MIN,
      RADIUS_MAX,
      TOOLBAR_ORDER_KEY,
      TOOLBAR_ITEMS,
      DEFAULT_TOOLBAR_ORDER,
      RAIL_STYLE_KEY,
      DEFAULT_RAIL_STYLE,
      RAIL_STYLES,
      getRailStyle,
      setRailStyle,
      normalizeRailStyle,
      getTheme: () => lastTheme || detectTheme(),
      getStyle,
      setStyle,
      toggleStyle,
      normalizeStyle,
      getAccent: readStoredAccent,
      setAccent,
      applyAccent,
      selectThemeSwatch,
      getRadius: readStoredRadius,
      setRadius,
      resetRadius,
      applyRadius,
      getDefaultRadiusForStyle,
      CHARACTER_VISUALS_KEY,
      getCharacterVisuals,
      setCharacterVisuals,
      toggleCharacterVisuals,
      applyCharacterVisuals,
      getToolbarOrder: readToolbarOrder,
      setToolbarOrder,
      moveToolbarItem,
      resetToolbarOrder,
      applyToolbarOrder,
    };
  }
})();
