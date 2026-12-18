# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers using `chat.deepseek.com` in Chrome who want structured coding workflows directly inside DeepSeek chat without leaving the browser. They spend long sessions reading code, reviewing find/replace diffs, running approved local shell commands, managing workspace folders, and toggling per-chat skills and modes in both light and dark themes.

## Product Purpose

DeepSeek Plan/Build Mode (Chrome MV3 extension v1.9.0) turns DeepSeek chat into a structured coding workspace with Plan/Build/Off modes, per-chat skills, slash commands, inline and floating diff viewers, local workspace folder binding with snapshots, shell command cards and settings, per-chat attachment accounting, and extension-only diagnostics. Success means every injected control and full-screen surface stays readable, fast, keyboard-operable, and visually coherent across both DeepSeek themes without interfering with DeepSeek's native UI.

## Positioning

A zero-build, client-side Chrome extension that coordinates local folder patching (File System Access API), cross-tab diff queues, optional native-host shell execution, and per-chat prompt/skill injection directly inside `chat.deepseek.com`.

## Operating Context

- Desktop and narrow-viewport browser windows hosting `https://chat.deepseek.com/*`
- Light and dark themes switched by DeepSeek's UI (tracked by `lib/appearance.js` via `data-ds-extension-theme="light|dark"` on `<html>`)
- Per-chat pause state toggled by `html[data-ds-extension-paused="1"]`
- Long reading and code-review sessions where inline diff blocks, composer toolbar buttons, popovers, and full-screen workspace/settings/diff-preview/diagnostics views all coexist with the host page

## Capabilities and Constraints

- Keep Chrome MV3 zero-build vanilla CSS loaded via `manifest.json` `content_scripts[0].css` (no bundler, preprocessor, or external CDN/font dependencies).
- Preserve all existing DOM class names, state attributes, `data-*` hooks, and JavaScript behavior across `lib/*.js` and `content.js` without editing JS.
- Preserve existing extension icon/assets untouched.
- Retain support for DeepSeek's single-row composer toolbar container (`div._58b31c9` is a known fragile host-page selector).
- Full CSS cleanup scope confirmed: consolidate `styles/glass-ui.css` and `styles/appearance-system.css` into one unified token layer (`styles/theme.css`) and their owning component stylesheets, updating `manifest.json`.
- Pinned visual direction: **Editorial Drafting Table** (warm stone/graphite neutrals, mineral teal accent, calm flat precision, zero glassmorphism on docked cards, stepped radii, native system UI + monospace stacks).

## Brand Commitments

- Name: **DeepSeek Plan/Build Mode** (`DS-Mode`)
- Voice: practical, concise developer-tool language
- Existing asset preserved: `icon/icon128.png`

## Evidence on Hand

- Extension source in `manifest.json`, `content.js`, `background.js`, `lib/*.js`, `styles/*.css`, and documentation in `README.md`
- No fabricated metrics, testimonials, or external user claims

## Product Principles

1. Clarity during long code-review sessions over visual ornament.
2. Consistent light/dark polarity driven by DeepSeek's active theme, never mixed OS/page states.
3. Non-intrusive coexistence with `chat.deepseek.com` controls, layout, and paused chats.
4. Accessible interaction: WCAG AA text contrast, visible focus rings, proper disabled states, keyboard operation, and reduced-motion respect.
5. Smallest clean CSS architecture with zero cascade wars.

## Accessibility & Inclusion

- Meet WCAG AA contrast (4.5:1 normal text, 3:1 large text and non-text UI boundaries) in both light and dark themes.
- Keep visible `:focus-visible` outlines, logical native button/link affordances, `cursor: pointer` / `cursor: not-allowed`, and `prefers-reduced-motion: reduce` support across every injected surface.
