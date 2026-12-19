/**
 * Right-side conversation message rail replacing DeepSeek's native minimap.
 *
 * Variants are switched via CSS (`html[data-ds-rail-style]`):
 *   - "ruler"      (C · Edge ruler, default)
 *   - "peek"       (A · Peek rail)
 *   - "expandable" (B · Expandable list)
 *
 * Turn & focus source priority:
 *   1. PRIMARY — DeepSeek's native edge ruler (`._189b4a0` / `._8dbd25b`).
 *      Because DeepSeek windows the rows inside `._8dbd25b`, we silently sweep
 *      the hidden `._8dbd25b` scroller from top to bottom on load, merge every
 *      overlapping slice in exact order (keeping zero visual flash on the chat),
 *      and map the live active row back to its true offset in the full list.
 *      Clicking an off-window turn silently scrolls `._8dbd25b` to mount it
 *      and triggers DeepSeek's native `.click()` jump handler.
 *   2. FALLBACK — Passive `history_messages` hook (`lib/rail-history-hook.js`)
 *      when the native ruler is absent (e.g. narrow viewports < 768px).
 *   3. LAST RESORT — Mounted `.fbb737a4` / `DS.ContextSaver.dom` bubbles.
 */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;
  if (DS.ChatRail) return;

  const PINS_PREFIX = "ds_mode_rail_pins_";
  const HISTORY_CACHE_PREFIX = "ds_mode_rail_hist_v1_";
  const NATIVE_ROOT_SEL = "._189b4a0";
  const NATIVE_SCROLLER_SEL = "._8dbd25b";
  const NATIVE_ROW_SELS = ["._81e7b5e", "._8dbd25b > *"];
  const NATIVE_TEXT_SEL = "._72b6158";
  const NATIVE_TICK_SEL = ".fae5876e";
  const NATIVE_BRANCH_SEL = "._942b85d";
  const NATIVE_ACTIVE_CLASS = "_19d617c";
  const OWN_UI =
    ".ds-chat-rail, .ds-apply-panel, .ds-diff-view, .ds-command-palette, " +
    ".ds-cmd-autocomplete, .ds-skills-panel, .ds-composer-banner, " +
    ".ds-shell-card, .ds-shell-settings, .ds-workspace-picker";

  let enabled = true;
  let nav = null;
  let railA = null;
  let railAScroll = null;
  let railB = null;
  let railBScroll = null;
  let railC = null;
  let railCScroll = null;
  let peekA = null;
  let peekC = null;

  let turns = [];
  let activeId = null;
  let lastSig = "";
  let lastChatId = "";
  let activeSource = "none";
  let nativeActiveMethod = "none";
  let lastWindowOffset = 0;
  let knownKinds = new Map();
  let historyByChat = new Map();
  let harvestedByChat = new Map();
  let harvestAttemptedForChat = new Set();
  let isHarvesting = false;
  let jumpLockUntil = 0;

  let scrollEl = null;
  let nativeEl = null;
  let nativeObserver = null;
  let nativeSyncRaf = 0;
  let scrollRaf = 0;

  function getChatId() {
    try {
      return String((DS.utils && DS.utils.getChatId && DS.utils.getChatId()) || "default");
    } catch (_) {
      return "default";
    }
  }

  function cleanText(raw) {
    return String(raw || "").replace(/\s+/g, " ").trim();
  }

  function normPrompt(raw) {
    return cleanText(raw).slice(0, 64);
  }

  function waitFrames(count) {
    return new Promise((resolve) => {
      let n = Math.max(1, count || 1);
      function step() {
        if (--n <= 0) resolve();
        else requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });
  }

  function loadPins(chatId) {
    try {
      const raw = localStorage.getItem(PINS_PREFIX + chatId);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    } catch (_) {
      return new Set();
    }
  }

  function savePins(chatId, set) {
    try {
      if (!set.size) localStorage.removeItem(PINS_PREFIX + chatId);
      else localStorage.setItem(PINS_PREFIX + chatId, JSON.stringify(Array.from(set)));
    } catch (_) {}
  }

  function loadHistory(chatId) {
    if (historyByChat.has(chatId)) return historyByChat.get(chatId);
    try {
      const raw = sessionStorage.getItem(HISTORY_CACHE_PREFIX + chatId);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed) && parsed.length) {
        historyByChat.set(chatId, parsed);
        return parsed;
      }
    } catch (_) {}
    return [];
  }

  function saveHistory(chatId, list) {
    historyByChat.set(chatId, list);
    try {
      if (list.length) {
        sessionStorage.setItem(HISTORY_CACHE_PREFIX + chatId, JSON.stringify(list.slice(-300)));
      }
    } catch (_) {}
  }

  function mergeHistoryTurns(chatId, incoming) {
    if (!chatId || !Array.isArray(incoming) || !incoming.length) return;
    const existing = loadHistory(chatId);
    const byId = new Map();
    const out = [];

    const add = (item) => {
      const prompt = cleanText(item && item.prompt);
      if (!prompt) return;
      const id = item && item.id ? String(item.id) : "";
      if (id && byId.has(id)) {
        if (prompt.length > byId.get(id).prompt.length) byId.get(id).prompt = prompt;
        return;
      }
      const entry = { id, prompt };
      if (id) byId.set(id, entry);
      out.push(entry);
    };

    existing.forEach(add);
    incoming.forEach(add);

    if (out.every((t) => /^\d+$/.test(t.id))) {
      out.sort((a, b) => Number(a.id) - Number(b.id));
    }

    saveHistory(chatId, out);
    if (chatId === getChatId() && enabled && activeSource !== "native") {
      lastSig = "";
      refresh();
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__dsRailHistory !== true) return;
    if (!data.chatId || !Array.isArray(data.turns)) return;
    mergeHistoryTurns(String(data.chatId), data.turns);
  });
  try {
    window.postMessage({ __dsRailHistoryReady: true }, "*");
  } catch (_) {}

  function findNativeRoot() {
    return document.querySelector(NATIVE_ROOT_SEL);
  }

  function findNativeScroller(root) {
    if (!root) return null;
    const direct = root.querySelector(NATIVE_SCROLLER_SEL);
    if (direct) return direct;
    const els = Array.from(root.querySelectorAll("*"));
    return els.find((el) => {
      const cs = getComputedStyle(el);
      return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 2;
    }) || null;
  }

  function findNativeRows(root) {
    if (!root) return [];
    for (const sel of NATIVE_ROW_SELS) {
      try {
        const rows = Array.from(root.querySelectorAll(sel));
        if (rows.length > 0) return rows;
      } catch (_) {}
    }
    return [];
  }

  function findUniqueOutlier(values) {
    if (values.length < 2) return -1;
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
    if (counts.size < 2) return -1;
    let uniqueVal = null;
    let uniqueCount = 0;
    counts.forEach((c, v) => {
      if (c === 1) {
        uniqueVal = v;
        uniqueCount++;
      }
    });
    if (uniqueCount !== 1) return -1;
    return values.indexOf(uniqueVal);
  }

  function findActiveNativeIndex(rows) {
    if (!rows.length) {
      nativeActiveMethod = "none";
      return -1;
    }

    const byClass = rows.findIndex((r) => r.classList && r.classList.contains(NATIVE_ACTIVE_CLASS));
    if (byClass >= 0) {
      nativeActiveMethod = "class";
      return byClass;
    }

    const byAria = rows.findIndex((r) => {
      if (!r.getAttribute) return false;
      const ac = r.getAttribute("aria-current");
      return ac === "true" || ac === "location" || r.getAttribute("data-active") === "true";
    });
    if (byAria >= 0) {
      nativeActiveMethod = "aria";
      return byAria;
    }

    const ticks = rows.map((r) => (r.querySelector ? r.querySelector(NATIVE_TICK_SEL) : null));
    if (ticks.every(Boolean)) {
      const transforms = ticks.map((t) => getComputedStyle(t).transform || "none");
      const byTransform = findUniqueOutlier(transforms);
      if (byTransform >= 0) {
        nativeActiveMethod = "style-transform";
        return byTransform;
      }

      const bgs = ticks.map((t) => getComputedStyle(t).backgroundColor || "");
      const byBg = findUniqueOutlier(bgs);
      if (byBg >= 0) {
        nativeActiveMethod = "style-color";
        return byBg;
      }
    }

    const texts = rows.map((r) => (r.querySelector ? r.querySelector(NATIVE_TEXT_SEL) : null));
    if (texts.every(Boolean)) {
      const weights = texts.map((t) => getComputedStyle(t).fontWeight || "");
      const byWeight = findUniqueOutlier(weights);
      if (byWeight >= 0) {
        nativeActiveMethod = "style-weight";
        return byWeight;
      }

      const colors = texts.map((t) => getComputedStyle(t).color || "");
      const byColor = findUniqueOutlier(colors);
      if (byColor >= 0) {
        nativeActiveMethod = "style-text-color";
        return byColor;
      }
    }

    nativeActiveMethod = "none";
    return -1;
  }

  function getNativeRowPrompt(row, idx) {
    if (!row) return "Turn " + (idx + 1);
    const textNode = row.querySelector ? row.querySelector(NATIVE_TEXT_SEL) : null;
    if (textNode) {
      const txt = cleanText(textNode.textContent);
      if (txt) return txt;
    }
    if (row.querySelector && row.querySelector(NATIVE_BRANCH_SEL)) {
      const clone = row.cloneNode(true);
      clone.querySelectorAll(NATIVE_BRANCH_SEL).forEach((n) => n.remove());
      const txt = cleanText(clone.textContent);
      if (txt) return txt;
    }
    return cleanText(row.textContent) || ("Turn " + (idx + 1));
  }

  function snapshotNativeRows(rows) {
    return rows.map((row, idx) => ({
      prompt: getNativeRowPrompt(row, idx),
      nativeRow: row,
    }));
  }

  function findSliceOffset(fullList, slice) {
    if (!fullList.length || !slice.length || slice.length > fullList.length) return -1;
    const fNorm = fullList.map((t) => normPrompt(t.prompt));
    const sNorm = slice.map((t) => normPrompt(t.prompt));
    for (let i = 0; i <= fNorm.length - sNorm.length; i++) {
      let ok = true;
      for (let j = 0; j < sNorm.length; j++) {
        if (fNorm[i + j] !== sNorm[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
    return -1;
  }

  function mergeOrderedSlice(existing, slice) {
    if (!existing.length) return slice.map((t) => ({ prompt: t.prompt, nativeRow: t.nativeRow || null }));
    if (!slice.length) return existing.slice();

    const eNorm = existing.map((t) => normPrompt(t.prompt));
    const sNorm = slice.map((t) => normPrompt(t.prompt));

    // 1. Slice already contained inside existing: refresh live nativeRow refs.
    const innerOff = findSliceOffset(existing, slice);
    if (innerOff >= 0) {
      const next = existing.map((t) => ({ prompt: t.prompt, nativeRow: null }));
      for (let j = 0; j < slice.length; j++) {
        next[innerOff + j].nativeRow = slice[j].nativeRow || null;
        if (slice[j].prompt && slice[j].prompt.length > next[innerOff + j].prompt.length) {
          next[innerOff + j].prompt = slice[j].prompt;
        }
      }
      return next;
    }

    // 2. Existing contained inside a larger slice.
    const outerOff = findSliceOffset(slice, existing);
    if (outerOff >= 0) {
      return slice.map((t) => ({ prompt: t.prompt, nativeRow: t.nativeRow || null }));
    }

    // 3. Slice extends downward (prefix of slice overlaps suffix of existing).
    const maxOverlap = Math.min(eNorm.length, sNorm.length);
    for (let k = maxOverlap; k >= 1; k--) {
      let ok = true;
      for (let j = 0; j < k; j++) {
        if (eNorm[eNorm.length - k + j] !== sNorm[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const head = existing.slice(0, existing.length - k).map((t) => ({ prompt: t.prompt, nativeRow: null }));
        const tail = slice.map((t) => ({ prompt: t.prompt, nativeRow: t.nativeRow || null }));
        return head.concat(tail);
      }
    }

    // 4. Slice extends upward (suffix of slice overlaps prefix of existing).
    for (let k = maxOverlap; k >= 1; k--) {
      let ok = true;
      for (let j = 0; j < k; j++) {
        if (sNorm[sNorm.length - k + j] !== eNorm[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const head = slice.map((t) => ({ prompt: t.prompt, nativeRow: t.nativeRow || null }));
        const tail = existing.slice(k).map((t) => ({ prompt: t.prompt, nativeRow: null }));
        return head.concat(tail);
      }
    }

    return slice.length >= existing.length
      ? slice.map((t) => ({ prompt: t.prompt, nativeRow: t.nativeRow || null }))
      : existing.slice();
  }

  /**
   * Silently sweep DeepSeek's hidden native minimap scroller (`._8dbd25b`)
   * from top to bottom so windowed/lazy rows (like the first message "hello")
   * are harvested in exact order without flashing or moving the main chat.
   */
  async function harvestNativeScroller(chatId, root, force) {
    if (!root || isHarvesting) return;
    if (!force && harvestAttemptedForChat.has(chatId)) return;
    isHarvesting = true;
    harvestAttemptedForChat.add(chatId);

    let scroller = null;
    let origTop = 0;
    let sentHover = false;

    try {
      scroller = findNativeScroller(root);
      if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 2) {
        try {
          root.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }));
          root.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
          sentHover = true;
        } catch (_) {}
        await waitFrames(3);
        scroller = findNativeScroller(root);
      }

      if (!scroller) {
        const snap = snapshotNativeRows(findNativeRows(root));
        if (snap.length) {
          harvestedByChat.set(chatId, mergeOrderedSlice(harvestedByChat.get(chatId) || [], snap));
        }
        return;
      }

      origTop = scroller.scrollTop;
      let merged = mergeOrderedSlice(
        harvestedByChat.get(chatId) || [],
        snapshotNativeRows(findNativeRows(root))
      );

      // Walk upward to top first (triggers any lazy prepend in ._8dbd25b).
      for (let pass = 0; pass < 3; pass++) {
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll"));
        await waitFrames(2);
        const snapTop = snapshotNativeRows(findNativeRows(root));
        const prevLen = merged.length;
        merged = mergeOrderedSlice(merged, snapTop);
        if (merged.length === prevLen && scroller.scrollTop === 0 && pass >= 1) break;
      }

      // Sweep downward in overlapping steps from top to bottom.
      const stepSize = Math.max(80, Math.floor((scroller.clientHeight || 200) * 0.65));
      let pos = 0;
      let safety = 0;
      while (safety < 60) {
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = Math.min(pos, maxTop);
        scroller.dispatchEvent(new Event("scroll"));
        await waitFrames(2);
        merged = mergeOrderedSlice(merged, snapshotNativeRows(findNativeRows(root)));
        if (pos >= maxTop) break;
        pos += stepSize;
        safety++;
      }

      // Restore original scroll position and refresh live row references.
      scroller.scrollTop = origTop;
      scroller.dispatchEvent(new Event("scroll"));
      await waitFrames(2);
      merged = mergeOrderedSlice(merged, snapshotNativeRows(findNativeRows(root)));

      harvestedByChat.set(chatId, merged);
    } catch (_) {
      /* ignore transient DOM disconnects */
    } finally {
      if (scroller && scroller.isConnected) {
        try { scroller.scrollTop = origTop; } catch (_) {}
      }
      if (sentHover && root && root.isConnected) {
        try {
          root.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
          root.dispatchEvent(new MouseEvent("pointerleave", { bubbles: true }));
        } catch (_) {}
      }
      isHarvesting = false;
      if (enabled && chatId === getChatId()) {
        lastSig = "";
        refresh();
      }
    }
  }

  function findExactLiveNativeRow(root, turn) {
    if (!root || !turn) return null;
    const rows = findNativeRows(root);
    if (!rows.length) return null;
    const targetNorm = normPrompt(turn.prompt);

    // 1. Exact sequence match: map live window back to full turns list and pick exact index.
    const snap = snapshotNativeRows(rows);
    const offset = findSliceOffset(turns, snap);
    if (offset >= 0) {
      const idx = (turn.id - 1) - offset;
      if (idx >= 0 && idx < rows.length) {
        if (normPrompt(getNativeRowPrompt(rows[idx], idx)) === targetNorm) {
          return rows[idx];
        }
      }
    }

    // 2. Fallback: only accept a stored nativeRow ref if its CURRENT live text still matches
    //    (guards against React virtual-list DOM node recycling).
    if (
      turn.nativeRow &&
      turn.nativeRow.isConnected &&
      root.contains(turn.nativeRow) &&
      normPrompt(getNativeRowPrompt(turn.nativeRow, turn.id - 1)) === targetNorm
    ) {
      return turn.nativeRow;
    }

    return null;
  }

  async function revealAndClickNativeTurn(turn) {
    const root = findNativeRoot();
    if (!root) return false;
    const scroller = findNativeScroller(root);
    if (!scroller) return false;

    const targetIdxGlobal = turn.id - 1;
    const total = Math.max(1, turns.length - 1);
    const ratio = targetIdxGlobal / total;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const estTop = ratio * maxTop;
    const stepSize = Math.max(80, Math.floor((scroller.clientHeight || 200) * 0.6));

    // Probe near the estimated position first, then fall back to a full sweep.
    const candidates = [
      estTop,
      Math.max(0, estTop - stepSize),
      Math.min(maxTop, estTop + stepSize),
    ];
    for (let p = 0; p < maxTop; p += stepSize) candidates.push(p);
    candidates.push(maxTop);

    const seenPos = new Set();
    const targetNorm = normPrompt(turn.prompt);

    isHarvesting = true;
    try {
      let bestLooseHit = null;
      for (const rawPos of candidates) {
        const pos = Math.round(Math.max(0, Math.min(maxTop, rawPos)));
        if (seenPos.has(pos)) continue;
        seenPos.add(pos);

        scroller.scrollTop = pos;
        scroller.dispatchEvent(new Event("scroll"));
        await waitFrames(2);

        const rows = findNativeRows(root);
        if (!rows.length) continue;

        const snap = snapshotNativeRows(rows);
        const offset = findSliceOffset(turns, snap);
        if (offset >= 0) {
          const localIdx = targetIdxGlobal - offset;
          if (localIdx >= 0 && localIdx < rows.length) {
            rows[localIdx].click();
            return true;
          }
        }

        if (!bestLooseHit) {
          const hit = rows.find((r, i) => normPrompt(getNativeRowPrompt(r, i)) === targetNorm);
          if (hit) bestLooseHit = hit;
        }
      }

      if (bestLooseHit) {
        bestLooseHit.click();
        return true;
      }
    } finally {
      isHarvesting = false;
    }
    return false;
  }

  function findUserBubbles() {
    const primary = Array.from(document.querySelectorAll(".fbb737a4")).filter(
      (el) => !el.closest(OWN_UI)
    );
    if (primary.length > 0) return primary;

    if (DS.ContextSaver && DS.ContextSaver.dom && typeof DS.ContextSaver.dom.findMessageNodes === "function") {
      const all = DS.ContextSaver.dom.findMessageNodes();
      return all.filter((el, i) => DS.ContextSaver.dom.detectRole(el, i) === "user");
    }
    return [];
  }

  function findTurnWrapper(el) {
    return (
      el.closest("._9663006") ||
      el.closest("[data-message-id]") ||
      el.closest("[data-virtual-list-item-key]") ||
      el.parentElement ||
      el
    );
  }

  function detectTurnKind(wrapper, nextWrapper) {
    let cursor = wrapper;
    let steps = 0;
    let hasDiff = false;
    while (cursor && cursor !== nextWrapper && steps < 6) {
      if (cursor.querySelector && cursor.querySelector(".ds-shell-card__output--error")) {
        return "err";
      }
      if (
        !hasDiff &&
        cursor.querySelector &&
        cursor.querySelector(".ds-diff-view, div.md-code-block[data-ds-file-path]")
      ) {
        hasDiff = true;
      }
      cursor = cursor.nextElementSibling;
      steps++;
    }
    return hasDiff ? "diff" : "";
  }

  function indexByNorm(items, getPrompt) {
    const map = new Map();
    const seen = new Map();
    items.forEach((item, idx) => {
      const norm = normPrompt(getPrompt(item, idx));
      const occ = seen.get(norm) || 0;
      seen.set(norm, occ + 1);
      if (!map.has(norm)) map.set(norm, []);
      map.get(norm).push({ item, occ, idx });
    });
    return map;
  }

  function findMountedMatch(norm, occ, mountedIndex) {
    const bucket = mountedIndex.get(norm);
    if (!bucket || !bucket.length) return null;
    if (bucket.length === 1) return bucket[0].item;
    return (bucket[occ] && bucket[occ].item) || bucket[0].item;
  }

  function buildMountedList() {
    const bubbles = findUserBubbles();
    const wrappers = bubbles.map(findTurnWrapper);
    return bubbles.map((el, idx) => {
      const prompt = cleanText(el.textContent || "") || ("Turn " + (idx + 1));
      const kind = detectTurnKind(wrappers[idx], wrappers[idx + 1] || null);
      return { el, wrapper: wrappers[idx], prompt, kind };
    });
  }

  function findScrollContainer(sampleEl) {
    const direct = document.querySelector(".ds-virtual-list");
    if (direct) return direct;
    let cur = sampleEl ? sampleEl.parentElement : null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      if (/(auto|scroll)/.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 20) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function collectTurns() {
    const chatId = getChatId();
    const pins = loadPins(chatId);
    const nativeRoot = findNativeRoot();
    const nativeRows = findNativeRows(nativeRoot);
    const mountedList = buildMountedList();
    const mountedByNorm = indexByNorm(mountedList, (m) => m.prompt);

    let chosen = [];
    let detectedNativeActiveId = null;

    if (nativeRows.length > 0) {
      activeSource = "native";
      const currentSnap = snapshotNativeRows(nativeRows);
      const merged = mergeOrderedSlice(harvestedByChat.get(chatId) || [], currentSnap);
      harvestedByChat.set(chatId, merged);

      const offset = findSliceOffset(merged, currentSnap);
      lastWindowOffset = offset >= 0 ? offset : 0;

      const activeIdx = findActiveNativeIndex(nativeRows);
      if (activeIdx >= 0) {
        detectedNativeActiveId = lastWindowOffset + activeIdx + 1;
      }

      const seen = new Map();
      chosen = merged.map((entry, idx) => {
        const prompt = cleanText(entry.prompt) || ("Turn " + (idx + 1));
        const norm = normPrompt(prompt);
        const occ = seen.get(norm) || 0;
        seen.set(norm, occ + 1);
        const key = "p:" + norm + "#" + occ;

        const mHit = findMountedMatch(norm, occ, mountedByNorm);
        let kind = knownKinds.get(key) || "";
        if (mHit && mHit.kind) {
          kind = mHit.kind;
          knownKinds.set(key, kind);
        }
        return {
          id: idx + 1,
          key,
          nativeRow: entry.nativeRow || null,
          el: mHit ? mHit.el : null,
          prompt,
          kind,
          starred: pins.has(key),
        };
      });

      // Trigger one silent background sweep of ._8dbd25b on chat load.
      if (!harvestAttemptedForChat.has(chatId) && !isHarvesting) {
        harvestNativeScroller(chatId, nativeRoot, false);
      }
    } else {
      nativeActiveMethod = "none";
      const historyList = loadHistory(chatId);
      if (historyList.length > 0 && historyList.length >= mountedList.length) {
        activeSource = "history";
        const seen = new Map();
        chosen = historyList.map((h, idx) => {
          const prompt = cleanText(h.prompt) || ("Turn " + (idx + 1));
          const norm = normPrompt(prompt);
          const occ = seen.get(norm) || 0;
          seen.set(norm, occ + 1);
          const key = h.id ? "h:" + h.id : "p:" + norm + "#" + occ;
          const mHit = findMountedMatch(norm, occ, mountedByNorm);
          let kind = knownKinds.get(key) || "";
          if (mHit && mHit.kind) {
            kind = mHit.kind;
            knownKinds.set(key, kind);
          }
          return {
            id: idx + 1,
            key,
            nativeRow: null,
            el: mHit ? mHit.el : null,
            prompt,
            kind,
            starred: pins.has(key),
          };
        });
      } else if (mountedList.length > 0) {
        activeSource = "dom";
        const seen = new Map();
        chosen = mountedList.map((m, idx) => {
          const norm = normPrompt(m.prompt);
          const occ = seen.get(norm) || 0;
          seen.set(norm, occ + 1);
          const key = "p:" + norm + "#" + occ;
          let kind = knownKinds.get(key) || "";
          if (m.kind) {
            kind = m.kind;
            knownKinds.set(key, kind);
          }
          return {
            id: idx + 1,
            key,
            nativeRow: null,
            el: m.el,
            prompt: m.prompt,
            kind,
            starred: pins.has(key),
          };
        });
      } else {
        activeSource = "none";
      }
    }

    return { turns: chosen, nativeRoot, detectedNativeActiveId, mountedList };
  }

  function syncFromNativeNow() {
    if (!enabled || isHarvesting || !nativeEl || !nativeEl.isConnected) return false;
    const rows = findNativeRows(nativeEl);
    if (!rows.length) return false;
    const chatId = getChatId();
    const snap = snapshotNativeRows(rows);
    const merged = mergeOrderedSlice(harvestedByChat.get(chatId) || [], snap);
    if (merged.length !== turns.length) {
      harvestedByChat.set(chatId, merged);
      refresh();
      return true;
    }
    harvestedByChat.set(chatId, merged);
    const offset = findSliceOffset(merged, snap);
    if (offset >= 0) {
      lastWindowOffset = offset;
      for (let j = 0; j < snap.length; j++) {
        if (turns[offset + j]) turns[offset + j].nativeRow = snap[j].nativeRow;
      }
    }
    if (Date.now() < jumpLockUntil) return true;
    const activeIdx = findActiveNativeIndex(rows);
    if (activeIdx >= 0) {
      const nextActive = (offset >= 0 ? offset : lastWindowOffset) + activeIdx + 1;
      if (nextActive !== activeId && nextActive <= turns.length) {
        activeId = nextActive;
        syncActive(true);
      }
      return true;
    }
    return false;
  }

  function ensureNativeObserver(root) {
    if (nativeEl === root && nativeObserver) return;
    if (nativeObserver) {
      nativeObserver.disconnect();
      nativeObserver = null;
    }
    nativeEl = root;
    if (!root || typeof MutationObserver !== "function") return;
    nativeObserver = new MutationObserver(() => {
      if (isHarvesting || nativeSyncRaf) return;
      nativeSyncRaf = requestAnimationFrame(() => {
        nativeSyncRaf = 0;
        syncFromNativeNow();
      });
    });
    nativeObserver.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-current", "data-active"],
    });
  }

  function computeActiveFromScroll() {
    if (!turns.length || isHarvesting || Date.now() < jumpLockUntil) return;
    if (activeSource === "native" && syncFromNativeNow()) return;

    const container = scrollEl && scrollEl.isConnected ? scrollEl : findScrollContainer(findUserBubbles()[0]);
    if (!container) return;
    if (scrollEl !== container) bindScrollListener(container);

    const mountedList = buildMountedList();
    if (!mountedList.length) return;
    const mountedByNorm = indexByNorm(mountedList, (m) => m.prompt);
    const seen = new Map();
    const visibleMapped = [];

    turns.forEach((t) => {
      const norm = normPrompt(t.prompt);
      const occ = seen.get(norm) || 0;
      seen.set(norm, occ + 1);
      const mHit = findMountedMatch(norm, occ, mountedByNorm);
      if (mHit && mHit.el && mHit.el.isConnected) {
        t.el = mHit.el;
        visibleMapped.push({ turn: t, top: mHit.el.getBoundingClientRect().top });
      } else {
        t.el = null;
      }
    });

    if (!visibleMapped.length) return;

    const cRect = container.getBoundingClientRect();
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    let nextId = null;

    if (maxScroll > 20 && container.scrollTop <= 16) {
      nextId = visibleMapped[0].turn.id;
    } else if (maxScroll > 20 && container.scrollTop >= maxScroll - 24) {
      nextId = visibleMapped[visibleMapped.length - 1].turn.id;
    } else {
      const anchor = cRect.top + cRect.height * 0.35;
      visibleMapped.sort((a, b) => a.top - b.top);
      let picked = visibleMapped[0];
      for (const item of visibleMapped) {
        if (item.top <= anchor) picked = item;
        else break;
      }
      nextId = picked.turn.id;
    }

    if (nextId != null && nextId !== activeId) {
      activeId = nextId;
      syncActive(true);
    }
  }

  function onScroll() {
    if (scrollRaf || !enabled || !turns.length || isHarvesting) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      computeActiveFromScroll();
    });
  }

  function bindScrollListener(container) {
    if (scrollEl === container) return;
    if (scrollEl) scrollEl.removeEventListener("scroll", onScroll);
    scrollEl = container;
    if (scrollEl) scrollEl.addEventListener("scroll", onScroll, { passive: true });
  }

  function ensureNav() {
    if (nav && nav.isConnected) return nav;
    nav = document.createElement("nav");
    nav.className = "ds-chat-rail";
    nav.setAttribute("aria-label", "Conversation turns");
    nav.hidden = true;

    railA = document.createElement("div");
    railA.className = "ds-rail-a";
    railAScroll = document.createElement("div");
    railAScroll.className = "ds-rail-a__scroll";
    peekA = document.createElement("div");
    peekA.className = "ds-rail-peek";
    peekA.setAttribute("role", "tooltip");
    railA.append(railAScroll, peekA);

    railB = document.createElement("div");
    railB.className = "ds-rail-b";
    railBScroll = document.createElement("div");
    railBScroll.className = "ds-rail-b__scroll";
    railB.appendChild(railBScroll);

    railC = document.createElement("div");
    railC.className = "ds-rail-c";
    railCScroll = document.createElement("div");
    railCScroll.className = "ds-rail-c__scroll";
    peekC = document.createElement("div");
    peekC.className = "ds-rail-peek";
    peekC.setAttribute("role", "tooltip");
    railC.append(railCScroll, peekC);

    railA.addEventListener("pointerleave", hidePeeks);
    railC.addEventListener("pointerleave", hidePeeks);

    nav.append(railA, railB, railC);
    document.body.appendChild(nav);
    return nav;
  }

  function hidePeeks() {
    if (peekA) peekA.classList.remove("is-open");
    if (peekC) peekC.classList.remove("is-open");
  }

  function createBadge(cls, text) {
    const span = document.createElement("span");
    span.className = "ds-rail-peek__tag " + cls;
    span.textContent = text;
    return span;
  }

  function showPeek(peekEl, triggerEl, turn) {
    if (!peekEl || !triggerEl || !turn) return;
    const host = peekEl.parentElement;
    if (!host) return;
    const hostRect = host.getBoundingClientRect();
    const trigRect = triggerEl.getBoundingClientRect();
    const maxTop = Math.max(0, hostRect.height - 86);
    const top = Math.max(0, Math.min(maxTop, trigRect.top - hostRect.top - 22));
    peekEl.style.top = top + "px";

    peekEl.replaceChildren();
    const topRow = document.createElement("div");
    topRow.className = "ds-rail-peek__top";

    const counter = document.createElement("span");
    counter.textContent = "Turn " + turn.id + " / " + turns.length;

    const badges = document.createElement("span");
    badges.className = "ds-rail-peek__badges";
    if (turn.kind === "diff") badges.appendChild(createBadge("ds-rail-peek__tag--diff", "diff"));
    if (turn.kind === "err") badges.appendChild(createBadge("ds-rail-peek__tag--err", "error"));

    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = "ds-rail-peek__star" + (turn.starred ? " is-starred" : "");
    starBtn.textContent = turn.starred ? "\u2605 Pinned" : "\u2606 Pin";
    starBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePin(turn, peekEl);
    });
    badges.appendChild(starBtn);
    topRow.append(counter, badges);

    const textEl = document.createElement("p");
    textEl.className = "ds-rail-peek__text";
    textEl.setAttribute("dir", "auto");
    textEl.textContent = turn.prompt;

    peekEl.append(topRow, textEl);
    peekEl.classList.add("is-open");
  }

  function togglePin(turn, peekEl) {
    const chatId = getChatId();
    const pins = loadPins(chatId);
    turn.starred = !turn.starred;
    if (turn.starred) pins.add(turn.key);
    else pins.delete(turn.key);
    savePins(chatId, pins);
    lastSig = "";
    renderRail(turns);
    if (peekEl && peekEl.parentElement) {
      const freshTrigger = peekEl.parentElement.querySelector(
        `button[data-ds-turn-id="${turn.id}"]`
      );
      if (freshTrigger) showPeek(peekEl, freshTrigger, turn);
    }
  }

  function prefersReducedMotion() {
    try {
      return matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (_) {
      return false;
    }
  }

  function flashElement(el) {
    if (!el || !el.isConnected) return;
    el.classList.add("ds-rail-turn-flash");
    setTimeout(() => {
      if (el) el.classList.remove("ds-rail-turn-flash");
    }, 900);
  }

  function jumpTo(turn) {
    if (!turn) return;
    activeId = turn.id;
    jumpLockUntil = Date.now() + 600;
    syncActive(true);

    if (activeSource === "native") {
      const root = findNativeRoot();
      const exactRow = findExactLiveNativeRow(root, turn);
      if (exactRow) {
        try {
          exactRow.click();
        } catch (_) {}
        setTimeout(() => {
          const targetNorm = normPrompt(turn.prompt);
          const match = (turn.el && turn.el.isConnected && normPrompt(turn.el.textContent || "") === targetNorm)
            ? turn.el
            : findUserBubbles().find((b) => normPrompt(b.textContent || "") === targetNorm);
          if (match) flashElement(match);
        }, 280);
        return;
      }

      revealAndClickNativeTurn(turn).then((clicked) => {
        if (clicked) {
          setTimeout(() => {
            const targetNorm = normPrompt(turn.prompt);
            const match = findUserBubbles().find((b) => normPrompt(b.textContent || "") === targetNorm);
            if (match) flashElement(match);
          }, 280);
        }
      });
      return;
    }

    if (turn.el && turn.el.isConnected) {
      try {
        turn.el.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
      } catch (_) {
        turn.el.scrollIntoView();
      }
      flashElement(turn.el);
      return;
    }

    const container = scrollEl && scrollEl.isConnected ? scrollEl : findScrollContainer(findUserBubbles()[0]);
    if (container && turns.length > 1) {
      const ratio = (turn.id - 1) / (turns.length - 1);
      const targetTop = ratio * Math.max(0, container.scrollHeight - container.clientHeight);
      try {
        container.scrollTo({ top: targetTop, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } catch (_) {
        container.scrollTop = targetTop;
      }
    }
  }

  function wireKeyboard(btn, idx, buttons) {
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        buttons[Math.min(buttons.length - 1, idx + 1)].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        buttons[Math.max(0, idx - 1)].focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        buttons[0].focus();
      } else if (e.key === "End") {
        e.preventDefault();
        buttons[buttons.length - 1].focus();
      } else if (e.key === "Escape") {
        hidePeeks();
        btn.blur();
      }
    });
  }

  function isUserBrowsingRail() {
    if (!nav || !nav.isConnected) return false;
    try {
      return nav.matches(":hover") || nav.contains(document.activeElement);
    } catch (_) {
      return false;
    }
  }

  function keepTickVisible(container, btn) {
    if (!container || !btn || isUserBrowsingRail()) return;
    const cRect = container.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    if (cRect.height <= 0 || bRect.height <= 0) return;
    if (bRect.top < cRect.top + 8) {
      container.scrollTop += bRect.top - cRect.top - 12;
    } else if (bRect.bottom > cRect.bottom - 8) {
      container.scrollTop += bRect.bottom - cRect.bottom + 12;
    }
  }

  function syncActive(scrollRail) {
    if (!nav) return;
    nav.querySelectorAll("button[data-ds-turn-id]").forEach((btn) => {
      const isActive = Number(btn.dataset.dsTurnId) === activeId;
      if (isActive) {
        btn.setAttribute("aria-current", "location");
        if (scrollRail) keepTickVisible(btn.parentElement, btn);
      } else {
        btn.removeAttribute("aria-current");
      }
    });
  }

  function renderRail(nextTurns) {
    ensureNav();
    railAScroll.replaceChildren();
    railBScroll.replaceChildren();
    railCScroll.replaceChildren();

    const aBtns = [];
    const bBtns = [];
    const cBtns = [];

    nextTurns.forEach((turn) => {
      const cls =
        (turn.kind === "diff" ? " has-diff" : turn.kind === "err" ? " has-err" : "") +
        (turn.starred ? " is-starred" : "");
      const label = "Turn " + turn.id + ": " + turn.prompt.slice(0, 80);

      const ba = document.createElement("button");
      ba.type = "button";
      ba.className = "ds-rail-tick" + cls;
      ba.dataset.dsTurnId = String(turn.id);
      ba.setAttribute("aria-label", label);
      const line = document.createElement("span");
      line.className = "ds-rail-tick__line";
      ba.appendChild(line);
      ba.addEventListener("click", () => jumpTo(turn));
      ba.addEventListener("pointerenter", () => showPeek(peekA, ba, turn));
      ba.addEventListener("focus", () => showPeek(peekA, ba, turn));
      railAScroll.appendChild(ba);
      aBtns.push(ba);

      const bb = document.createElement("button");
      bb.type = "button";
      bb.className = "ds-rail-row" + cls;
      bb.dataset.dsTurnId = String(turn.id);
      const star = document.createElement("span");
      star.className = "ds-rail-row__star";
      star.setAttribute("aria-hidden", "true");
      star.textContent = "\u2605";
      const txt = document.createElement("span");
      txt.className = "ds-rail-row__text";
      txt.setAttribute("dir", "auto");
      txt.textContent = turn.prompt;
      const tick = document.createElement("span");
      tick.className = "ds-rail-row__tick";
      bb.append(star, txt, tick);
      bb.addEventListener("click", () => jumpTo(turn));
      railBScroll.appendChild(bb);
      bBtns.push(bb);

      const bc = document.createElement("button");
      bc.type = "button";
      bc.className = "ds-rail-dot" + cls;
      bc.dataset.dsTurnId = String(turn.id);
      bc.setAttribute("aria-label", label);
      bc.addEventListener("click", () => jumpTo(turn));
      bc.addEventListener("pointerenter", () => showPeek(peekC, bc, turn));
      bc.addEventListener("focus", () => showPeek(peekC, bc, turn));
      railCScroll.appendChild(bc);
      cBtns.push(bc);
    });

    aBtns.forEach((b, i) => wireKeyboard(b, i, aBtns));
    bBtns.forEach((b, i) => wireKeyboard(b, i, bBtns));
    cBtns.forEach((b, i) => wireKeyboard(b, i, cBtns));

    if (!activeId || activeId > nextTurns.length) {
      activeId = nextTurns[nextTurns.length - 1].id;
    }
    syncActive(true);
  }

  function refresh() {
    if (!enabled || isHarvesting) {
      if (!enabled && nav) nav.hidden = true;
      return;
    }
    const chatId = getChatId();
    if (chatId !== lastChatId) {
      lastChatId = chatId;
      activeId = null;
      lastSig = "";
      lastWindowOffset = 0;
      jumpLockUntil = 0;
      knownKinds.clear();
      hidePeeks();
    }

    const result = collectTurns();
    const nextTurns = result.turns;
    ensureNativeObserver(result.nativeRoot);

    const container = findScrollContainer(result.mountedList[0] && result.mountedList[0].el);
    if (container) bindScrollListener(container);

    if (!nextTurns.length) {
      turns = [];
      lastSig = "";
      if (nav) nav.hidden = true;
      hidePeeks();
      return;
    }

    const prevActiveId = activeId;
    if (Date.now() >= jumpLockUntil && result.detectedNativeActiveId !== null) {
      activeId = result.detectedNativeActiveId;
    }

    ensureNav();
    nav.hidden = false;

    const sig =
      chatId +
      "|" +
      activeSource +
      "|" +
      nextTurns
        .map((t) => t.key + ":" + t.kind + ":" + (t.starred ? 1 : 0) + ":" + t.prompt.slice(0, 32))
        .join(";");

    if (sig === lastSig) {
      turns = nextTurns;
      if (Date.now() >= jumpLockUntil) {
        if (result.detectedNativeActiveId !== null) {
          syncActive(activeId !== prevActiveId);
        } else {
          computeActiveFromScroll();
        }
      }
      return;
    }

    lastSig = sig;
    turns = nextTurns;
    renderRail(nextTurns);
    if (result.detectedNativeActiveId === null) computeActiveFromScroll();
  }

  function setEnabled(flag) {
    const next = !!flag;
    if (next === enabled) {
      if (enabled) refresh();
      return;
    }
    enabled = next;
    if (!enabled) {
      hidePeeks();
      if (nav) nav.hidden = true;
      if (scrollEl) {
        scrollEl.removeEventListener("scroll", onScroll);
        scrollEl = null;
      }
      if (nativeObserver) {
        nativeObserver.disconnect();
        nativeObserver = null;
      }
      nativeEl = null;
      return;
    }
    lastSig = "";
    refresh();
  }

  function debug() {
    const nativeRoot = findNativeRoot();
    const scroller = findNativeScroller(nativeRoot);
    const nativeRows = findNativeRows(nativeRoot);
    const chatId = getChatId();
    return {
      chatId,
      source: activeSource,
      nativeActiveMethod,
      totalTurns: turns.length,
      activeId,
      windowOffset: lastWindowOffset,
      harvestedCount: (harvestedByChat.get(chatId) || []).length,
      nativeRootFound: !!nativeRoot,
      nativeScrollerFound: !!scroller,
      nativeScrollHeight: scroller ? scroller.scrollHeight : null,
      nativeClientHeight: scroller ? scroller.clientHeight : null,
      nativeRowCount: nativeRows.length,
      nativeActiveIdx: findActiveNativeIndex(nativeRows),
      historyCount: loadHistory(chatId).length,
      mountedBubbleCount: findUserBubbles().length,
    };
  }

  window.addEventListener("ds:rail-style-change", () => {
    hidePeeks();
    syncActive(true);
  });

  DS.ChatRail = {
    refresh,
    setEnabled,
    hidePeeks,
    rescan: () => {
      const root = findNativeRoot();
      if (root) return harvestNativeScroller(getChatId(), root, true);
    },
    debug,
  };
})();
