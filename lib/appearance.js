/**
 * Theme bridge for the extension UI. DeepSeek's own light/dark switch does not
 * always follow prefers-color-scheme, so infer the active page theme and expose
 * one stable data attribute for every extension component.
 */
(function () {
  "use strict";
  if (window.__dsAppearanceBridgeInstalled) return;
  window.__dsAppearanceBridgeInstalled = true;

  const DS = window.DS;
  const ROOT = document.documentElement;
  let lastTheme = "";

  function themeFromAttributes() {
    const candidates = [ROOT, document.body].filter(Boolean);
    for (const el of candidates) {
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

  function detect() {
    const byAttribute = themeFromAttributes();
    if (byAttribute) return byAttribute;
    const bodyColor = document.body ? getComputedStyle(document.body).backgroundColor : "";
    const rootColor = getComputedStyle(ROOT).backgroundColor;
    const score = luminance(bodyColor) ?? luminance(rootColor);
    if (score != null && score < 0.42) return "dark";
    if (score != null && score > 0.62) return "light";
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function apply() {
    const theme = detect();
    if (theme === lastTheme) return;
    lastTheme = theme;
    ROOT.dataset.dsExtensionTheme = theme;
  }

  apply();
  const observer = new MutationObserver(apply);
  observer.observe(ROOT, { attributes: true, attributeFilter: ["class", "data-theme", "data-color-mode", "theme"] });
  if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "data-color-mode", "theme"] });
  setInterval(apply, 1800);
  window.addEventListener("resize", apply, { passive: true });
})();
