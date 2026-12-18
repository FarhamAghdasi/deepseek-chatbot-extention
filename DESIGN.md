# Design System: Dual Switchable Modes (DS-Mode)

Single source of truth for the Chrome MV3 extension CSS under `styles/` (tokens in [styles/theme.css](styles/theme.css), host page bridge in [styles/host-theme.css](styles/host-theme.css)).

## Switchable UI Modes

Users can switch live between two full-workspace themes via Shell Settings -> Appearance or `/style 01|02|toggle` (persisted in `localStorage` key `ds_mode_ui_style`, synced across tabs via `storage` event, controlled by `html[data-ds-extension-style]`):

- **01 · Signal Instrument (`instrument`):** anodized matte graphite / aluminum chassis (`#0e1116` / `#eceef0`), Vermilion Copper accent (`#fb923c` / `#b33a09`), tight `2px`-`4px` radii, strong `1px` rules, monospace chrome controls and date labels.
- **02 · Editorial Drafting (`editorial`, default):** warm stone-paper / charcoal-slate (`#f6f5f2` / `#141517`), Mineral Teal accent (`#0f6b5f` / `#5ec4b4`), stepped `4px`-`12px` radii, hairline dividers, calm sans chrome.

Both modes respect DeepSeek's light/dark polarity via `html[data-ds-extension-theme="light|dark"]` (`lib/appearance.js` reads `body[data-ds-dark-theme]` and `body.dark`, trusting the mounted DeepSeek shell so host background overrides never trap polarity in dark mode).

## Identity & Dials

- **Mode:** Operate (coding workspace tools inside `chat.deepseek.com`)
- **Dial:** `ENERGY 1 / RHYTHM 2 / MOTION 1`
- **Design Read:** Full-workspace DeepSeek redesign combining extension widgets and host page chrome (`sidebar`, `header`, `composer`, `DeepThink`/`Search`, `send`, `user bubbles`, `code blocks`), restoring native DeepSeek immediately when `html[data-ds-extension-paused="1"]`.

## Decision Log (R-31)

- **Host-page theming:** `styles/host-theme.css` remaps DeepSeek's semantic `--dsw-alias-*`, `--dsw-specific-*`, and 4 directly referenced `--dsw-static-deepseek-*` variables on `html:not([data-ds-extension-paused="1"]) body` (higher specificity than `body[data-ds-dark-theme]` without `!important`), plus targeted structural rules isolated at the bottom.
- **Typography:** Native `system-ui` + `ui-monospace` stacks avoid third-party font injection and layout shift inside a Chrome extension; monospace with `tabular-nums` is used for paths, counts, sizes, shell commands, and `01` chrome labels.
- **Radii:** Mode `02` uses stepped `4px`/`6px`/`8px`/`12px` radii; mode `01` tightens to `2px`/`3px`/`4px`/`4px` so the two modes read unmistakably differently even on an empty new chat.
- **Elevation & glass:** Docked controls, inline diffs, composer, and full-screen sheets sit flat with `1px` borders; soft shadows lift floating overlays only, and `backdrop-filter: blur(6px)` is capped to 2 modal scrims (`.ds-diff-preview-overlay`, `.ds-command-palette`).
- **Motion:** Restrained `140ms`-`180ms` transitions using `cubic-bezier(0.22, 1, 0.36, 1)`, disabled once under `prefers-reduced-motion: reduce`.
- **Disabled controls:** Primary disabled `Apply All` renders as a neutral recessed control (`opacity: 1`, muted slate text on `--ds-surface-sunk`) rather than dimmed accent color.

## Palette & Contrast

| Role | 02 Light | 02 Dark | 01 Light | 01 Dark | Token |
| --- | --- | --- | --- | --- | --- |
| Ground | `#f6f5f2` | `#141517` | `#eceef0` | `#0e1116` | `--ds-bg` |
| Surface | `#ffffff` | `#1c1e21` | `#ffffff` | `#161b22` | `--ds-surface` |
| Sunk well | `#ebeae4` | `#24272b` | `#dfe3e7` | `#1e242d` | `--ds-surface-sunk` |
| Primary text | `#1e2022` | `#eceef0` | `#11151a` | `#f0f3f6` | `--ds-text` |
| Muted text | `#53595f` | `#9aa3ad` | `#4a545e` | `#9ba6b2` | `--ds-text-muted` |
| Hairline divider | `#dcdad2` | `#30343a` | `#c5cbd2` | `#2d3540` | `--ds-border` |
| Control border (3:1+) | `#73777a` | `#6b727a` | `#6d7680` | `#667382` | `--ds-border-strong` |
| Accent | `#0f6b5f` | `#5ec4b4` | `#b33a09` | `#fb923c` | `--ds-accent` |
| Accent hover / soft-ink | `#0d5c52` | `#72d1c2` | `#9a3412` | `#fdba74` | `--ds-accent-hover` |
| Accent ink | `#ffffff` | `#0d1917` | `#ffffff` | `#1a0a02` | `--ds-accent-ink` |
| Accent soft fill | `#e5f0ee` | `#1b2d2b` | `#fdeee6` | `#2c1810` | `--ds-accent-soft` |

Verified via `contrast-check.py`: all checked text pairings pass WCAG AA (>= 5.12:1; disabled `Apply All` >= 5.87:1).

## Stylesheet Ownership (14 files)

1. `styles/theme.css`: tokens for both `01` and `02`, base font/selection/scrollbar/cursor/focus-visible, paused-chat hiding, keyframes, reduced motion.
2. `styles/toolbar.css`: `div._58b31c9` single-row layout, mode/skills/extension/token/usage controls and popovers.
3. `styles/skills-panel.css`: skills popover.
4. `styles/diff-viewer.css`: inline diff viewer, file badges, full-screen diff preview overlay.
5. `styles/apply-panel.css`: floating Diffs panel and path-recovery dialog.
6. `styles/command-palette.css`: command palette overlay and composer autocomplete.
7. `styles/composer-banner.css`: slash-command feedback banner.
8. `styles/turn-exporter.css`: per-response export control and token badge.
9. `styles/question-card.css`: interactive question card and architecture preference row.
10. `styles/shell.css`: shell command card, toggle button, full-screen settings shell, Appearance style picker, permission popup.
11. `styles/workspace-picker.css`: workspace toggle and full-screen workspace center.
12. `styles/sidebar-workspaces.css`: sidebar workspace tree section.
13. `styles/console-errors.css`: diagnostics button and full-screen log viewer.
14. `styles/host-theme.css`: DeepSeek host-page `--dsw-*` remap and chrome restyling, gated by `html:not([data-ds-extension-paused="1"])`.

Retired override files: `styles/glass-ui.css` and `styles/appearance-system.css` (removed from disk and `manifest.json`).

## Stacking Scale

`--ds-z-inline: 5`, `--ds-z-panel: 999997`, `--ds-z-popover: 2147483600`, `--ds-z-autocomplete: 2147483601`, `--ds-z-modal: 2147483640`, `--ds-z-fullscreen: 2147483642`, `--ds-z-overlay-top: 2147483645`.
