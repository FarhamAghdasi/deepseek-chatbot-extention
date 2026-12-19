/**
 * Intercepts "/commands" typed into the DeepSeek composer and shows an
 * autocomplete dropdown. The message is NEVER sent to DeepSeek.
 */
(function () {
  "use strict";

  function init(DS) {
    const { Commands } = DS;
    if (!Commands) {
      console.warn("[DS-Mode] composer-commands.js: Commands not registered.");
      return;
    }

    // --- Debug -----------------------------------------------------------
    // Every log is prefixed with [DS-Inject] so it is easy to filter in
    // DevTools. Silence it later with window.DS.setDebug(false).
    let DEBUG_INJECT = true;
    let bypassPrefix = false;
    let preparingPrefix = false;
    function dlog(...args) {
      if (!DEBUG_INJECT) return;
      console.log("[DS-Inject]", ...args);
    }

    // Superset of selectors that may match DeepSeek's send button. Site
    // markup drifts between releases, so we accept buttons, role=button
    // and any element whose class looks like a send control.
    const SEND_SELECTORS = [
      'button[type="submit"]',
      'button[aria-label*="Send" i]',
      'button[data-testid*="send" i]',
      '[role="button"][aria-label*="Send" i]',
      '[role="button"][data-testid*="send" i]',
      '[class*="send-button" i]',
      '[class*="sendButton" i]',
      '.bf38813a [role="button"].ds-button--primary',
      '[role="button"]._52c986b',
    ].join(", ");

    const COMPOSER_SELECTOR = 'textarea, div[contenteditable="true"]';

    function isSendDisabled(btn) {
      if (!btn) return true;
      return !!(
        btn.disabled ||
        (btn.getAttribute && btn.getAttribute("aria-disabled") === "true") ||
        (btn.classList && (btn.classList.contains("ds-button--disabled") || btn.classList.contains("bd74640a")))
      );
    }

    function findSendButton(root) {
      if (!root || !root.querySelector) return null;
      return root.querySelector(SEND_SELECTORS);
    }

    // --- Composer helpers ------------------------------------------------

    function isComposer(el) {
      if (!el) return false;
      if (el.tagName === "TEXTAREA") return true;
      if (el.isContentEditable) return true;
      return false;
    }

    function getComposerValue(el) {
      if (!el) return "";
      if (el.tagName === "TEXTAREA") return el.value || "";
      return el.innerText || el.textContent || "";
    }

    function setComposerValue(el, text) {
      if (!el) return;
      if (el.tagName === "TEXTAREA") {
        // React tracks the value via a prototype setter, so a plain
        // `el.value = text` is silently ignored by controlled inputs.
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          "value",
        ).set;
        setter.call(el, text);
      } else {
        el.innerText = text;
        try {
          const r = document.createRange();
          const s = window.getSelection();
          r.selectNodeContents(el);
          r.collapse(false);
          s.removeAllRanges();
          s.addRange(r);
        } catch (_) {}
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function clearComposer(el) {
      setComposerValue(el, "");
    }

    function findComposerBar(el) {
      let p = el;
      for (let i = 0; i < 8 && p; i++) {
        if (
          p.querySelector &&
          p.querySelector(COMPOSER_SELECTOR) &&
          findSendButton(p)
        ) {
          return p;
        }
        p = p.parentElement;
      }
      return el && el.parentElement ? el.parentElement.parentElement : null;
    }

    // --- Public composer helper (used by /commit and other commands) -----

    function findComposer() {
      const candidates = document.querySelectorAll(COMPOSER_SELECTOR);
      let fallback = null;
      for (const el of candidates) {
        if (!el.isConnected) continue;
        if (el.offsetParent === null) continue;
        if (
          el.closest(
            ".ds-command-palette, .ds-cmd-autocomplete, .ds-skills-panel, .ds-apply-panel",
          )
        ) {
          continue;
        }
        const bar = findComposerBar(el);
        const sendBtn = findSendButton(bar);
        if (sendBtn) return el;
        if (!fallback) fallback = el;
      }
      return fallback;
    }

    function submitComposer(el) {
      if (!el) return false;
      const bar = findComposerBar(el) || el.parentElement;
      const btn = findSendButton(bar);
      if (btn && !isSendDisabled(btn)) {
        btn.click();
        return true;
      }
      // Fallback: synthesize an Enter keydown.
      const ev = new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(ev);
      return true;
    }

    async function waitAndSubmitComposer(el, timeoutMs = 600) {
      if (!el) return false;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const bar = findComposerBar(el) || el.parentElement;
        const btn = findSendButton(bar);
        if (btn && !isSendDisabled(btn)) {
          btn.click();
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return submitComposer(el);
    }

    const Composer = {
      find: findComposer,
      setValue: setComposerValue,
      submit: submitComposer,
      /**
       * Paste `text` into the DeepSeek composer and submit it. Resolves once
       * the send has been triggered, or throws if no composer is found.
       */
      async pasteAndSend(text) {
        const el = findComposer();
        if (!el) throw new Error("Composer not found.");
        setComposerValue(el, text);
        el.focus();
        // Give the page one tick to enable the send button.
        await new Promise((r) => setTimeout(r, 80));
        submitComposer(el);
      },
    };

    DS.Composer = Composer;

    // --- Inline banner ---------------------------------------------------

    let bannerEl = null;
    let bannerTimer = null;

    function ensureBanner(anchor) {
      if (bannerEl && document.body.contains(bannerEl)) return bannerEl;
      const bar = findComposerBar(anchor) || anchor.parentElement;
      if (!bar) return null;
      const el = document.createElement("div");
      el.className = "ds-composer-banner";
      el.hidden = true;
      bar.insertBefore(el, bar.firstChild);
      bannerEl = el;
      return el;
    }

    function showBanner(anchor, text, isError) {
      const el = ensureBanner(anchor);
      if (!el) return;
      el.hidden = false;
      el.textContent = text;
      el.classList.toggle("ds-composer-banner--error", !!isError);
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        el.hidden = true;
      }, 6000);
    }

    // --- Autocomplete dropdown ------------------------------------------

    const AutoComplete = {
      el: null,
      anchor: null,
      items: [],
      selected: 0,

      isOpen() {
        return !!this.el;
      },

      show(anchor, commands) {
        this.anchor = anchor;
        this.items = commands;
        this.selected = 0;
        if (!this.el) {
          this.el = document.createElement("div");
          this.el.className = "ds-cmd-autocomplete";
          document.body.appendChild(this.el);
        }
        this.render();
        this.position();
      },

      render() {
        const el = this.el;
        el.innerHTML = "";
        this.items.forEach((c, i) => {
          const item = document.createElement("div");
          item.className = "ds-cmd-autocomplete__item";
          if (i === this.selected) item.classList.add("is-selected");

          const name = document.createElement("span");
          name.className = "ds-cmd-autocomplete__name";
          name.textContent = "/" + c.name;

          const desc = document.createElement("span");
          desc.className = "ds-cmd-autocomplete__desc";
          const d = (c.description || "").split("\n")[0];
          desc.textContent = d;

          item.appendChild(name);
          item.appendChild(desc);
          item.addEventListener("mousedown", (e) => {
            e.preventDefault();
            this.selected = i;
            this.apply();
          });
          el.appendChild(item);
        });
      },

      position() {
        if (!this.el || !this.anchor) return;
        const r = this.anchor.getBoundingClientRect();
        const el = this.el;
        el.style.visibility = "hidden";
        el.style.display = "block";
        const h = el.offsetHeight;
        let top = r.top - h - 8;
        if (top < 8) top = r.bottom + 8;
        let left = r.left;
        const maxLeft = window.innerWidth - el.offsetWidth - 8;
        if (left > maxLeft) left = Math.max(8, maxLeft);
        el.style.left = left + "px";
        el.style.top = top + "px";
        el.style.minWidth = Math.min(Math.max(r.width, 260), 480) + "px";
        el.style.visibility = "visible";
      },

      move(delta) {
        if (!this.el || this.items.length === 0) return;
        this.selected =
          (this.selected + delta + this.items.length) % this.items.length;
        const kids = this.el.children;
        for (let i = 0; i < kids.length; i++) {
          kids[i].classList.toggle("is-selected", i === this.selected);
        }
        const sel = kids[this.selected];
        if (sel) sel.scrollIntoView({ block: "nearest" });
      },

      apply() {
        if (!this.el || !this.anchor) return;
        const cmd = this.items[this.selected];
        if (!cmd) return;
        setComposerValue(this.anchor, "/" + cmd.name + " ");
        this.close();
      },

      close() {
        if (this.el) {
          this.el.remove();
          this.el = null;
          this.anchor = null;
          this.items = [];
        }
      },
    };

    DS.closeComposerAutocomplete = () => AutoComplete.close();

    function refreshAutoComplete(el) {
      if (DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled()) {
        AutoComplete.close();
        return;
      }
      const value = getComposerValue(el);
      const t = value.replace(/^\s+/, "");
      if (!t.startsWith("/") || /\s/.test(t)) {
        AutoComplete.close();
        return;
      }
      const q = t.slice(1).toLowerCase();
      const matches = Commands.list()
        .filter((c) => !q || c.name.toLowerCase().startsWith(q))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (matches.length === 0) {
        AutoComplete.close();
        return;
      }
      AutoComplete.show(el, matches);
    }

    document.addEventListener(
      "input",
      (e) => {
        if (!isComposer(e.target)) return;
        refreshAutoComplete(e.target);
      },
      true,
    );

    document.addEventListener(
      "mousedown",
      (e) => {
        if (!AutoComplete.isOpen()) return;
        if (AutoComplete.el && AutoComplete.el.contains(e.target)) return;
        if (isComposer(e.target)) return;
        AutoComplete.close();
      },
      true,
    );

    // --- Interception ----------------------------------------------------

    function looksLikeCommand(text) {
      const t = (text || "").replace(/^\s+/, "");
      return t.startsWith("/") && !t.startsWith("//");
    }

    function isExtensionCommand(text) {
      return /^\/(?:extension|ext)(?:\s|$)/i.test(String(text || "").trim());
    }

    function isChatPaused() {
      return !!(DS.utils && DS.utils.isChatDisabled && DS.utils.isChatDisabled());
    }

    function swallow(e) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }

    async function runCommandFromComposer(composer, raw) {
      const el = ensureBanner(composer);
      if (el) el.hidden = true;
      const res = await Commands.run(raw);
      if (res && res.ok) {
        showBanner(composer, res.message || "OK", false);
      } else {
        showBanner(composer, (res && res.error) || "Command failed", true);
      }
      clearComposer(composer);
      composer.blur();
      setTimeout(() => composer.focus(), 30);
    }

    async function injectPrefixAndSend(composer, built, onSubmitAttempt) {
      const original = getComposerValue(composer);
      const injectedText = built.text + original;
      let submitted = false;
      dlog("injectPrefixAndSend: injecting a single prompt prefix", {
        prefixLen: built.text.length,
        chatId: built.chatId,
      });

      bypassPrefix = true;
      try {
        setComposerValue(composer, injectedText);
        await new Promise((resolve) => setTimeout(resolve, 60));
        if (typeof onSubmitAttempt === "function") onSubmitAttempt();
        submitted = await waitAndSubmitComposer(composer, 600);
        if (!submitted) {
          if (getComposerValue(composer) === injectedText) setComposerValue(composer, original);
          return false;
        }

        // Keep both guards active until DeepSeek has accepted the composed
        // message. The previous fixed 450ms timeout released them too early,
        // allowing a second click/input event to inject the same rules again.
        const deadline = Date.now() + 4500;
        let accepted = false;
        while (Date.now() < deadline) {
          // DeepSeek sometimes replaces the editor node during its submit
          // transition. Observe the active editor as well as the original
          // reference so a successful send is not mistaken for a failure.
          const activeComposer = composer.isConnected ? composer : findComposer();
          if (activeComposer && getComposerValue(activeComposer).trim() === "") {
            accepted = true;
            break;
          }
          if (!composer.isConnected && !activeComposer) break;
          await new Promise((resolve) => setTimeout(resolve, 80));
        }

        if (accepted) {
          if (DS.Prompt && typeof DS.Prompt.markSent === "function") {
            DS.Prompt.markSent(built.chatId, built.skillsIncluded || [], built);
          }
          dlog("Prompt marked sent after DeepSeek cleared the composer.");
          return true;
        }

        // A failed send must not leave the extension prefix in the editor.
        // Restore only if the editor still contains exactly the injected
        // value, so text the user entered later is never overwritten.
        if (composer.isConnected && getComposerValue(composer) === injectedText) {
          setComposerValue(composer, original);
        }
        dlog("DeepSeek did not clear the composer; prompt state was not marked sent.");
        const banner = ensureBanner(composer);
        if (banner) showBanner(composer, "Message was not accepted. Your original text was restored; try sending again.", true);
        return false;
      } finally {
        bypassPrefix = false;
      }
    }

    async function sendThroughNativePath(composer) {
      bypassPrefix = true;
      try {
        await new Promise((r) => setTimeout(r, 30));
        await waitAndSubmitComposer(composer, 400);
      } finally {
        setTimeout(() => { bypassPrefix = false; }, 250);
      }
    }

    async function interceptMessage(composer) {
      if (preparingPrefix || bypassPrefix) return;
      preparingPrefix = true;
      const original = getComposerValue(composer);
      let submissionAttempted = false;
      try {
        // The listeners are attached before the asynchronous boot finishes on
        // some page loads. Await the shared loader so a fast first message
        // cannot race ahead of active skills loading from extension resources.
        if (DS.Skills && typeof DS.Skills.ensureLoaded === "function") {
          await DS.Skills.ensureLoaded();
        }
        if (isChatPaused()) {
          // The user may have paused the extension while the loader was pending.
          setComposerValue(composer, original);
          await sendThroughNativePath(composer);
          return;
        }
        const built = DS.Prompt ? DS.Prompt.build() : { text: "" };
        dlog("Prompt.build() ->", {
          mode: DS.state.mode,
          activeSkills: Array.from(DS.state.activeSkills),
          prefixLen: built.text.length,
        });
        if (!built.text) {
          await sendThroughNativePath(composer);
          return;
        }
        await injectPrefixAndSend(composer, built, () => { submissionAttempted = true; });
      } catch (err) {
        console.error("[DS-Extension:inject] Prompt injection failed.", err);
        // Never submit again after the first submit attempt: doing so could
        // duplicate a turn if DeepSeek accepted it just before a rerender.
        const current = composer.isConnected ? getComposerValue(composer) : "";
        if (!submissionAttempted && (current === original || current.startsWith("[SKILL:") || current.startsWith("[GLOBAL RULES") || current.startsWith("[MODE:"))) {
          setComposerValue(composer, original);
          await sendThroughNativePath(composer);
        }
      } finally {
        preparingPrefix = false;
      }
    }


    document.addEventListener(
      "keydown",
      (e) => {
        const el = e.target;
        const currentValue = isComposer(el) ? getComposerValue(el).trim() : "";
        if (isComposer(el) && isChatPaused() && !(looksLikeCommand(currentValue) && isExtensionCommand(currentValue))) {
          AutoComplete.close();
          return;
        }

        if (AutoComplete.isOpen() && isComposer(el)) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            AutoComplete.move(1);
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            AutoComplete.move(-1);
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            AutoComplete.close();
            return;
          }
          if (e.key === "Tab") {
            e.preventDefault();
            AutoComplete.apply();
            return;
          }
          if (e.key === "Enter" && !e.shiftKey) {
            const value = getComposerValue(el).trim();
            const hasArgs = /\s/.test(value.slice(1));
            const name = value.slice(1).split(/\s+/)[0];
            const exact = Commands.find(name);
            const isExactBare = exact && value === "/" + exact.name;

            if (hasArgs || isExactBare) {
              AutoComplete.close();
            } else {
              swallow(e);
              AutoComplete.apply();
              return;
            }
          }
        }

        if (e.key !== "Enter" || e.shiftKey) return;
        if (!isComposer(el)) return;
        const value = getComposerValue(el);
        dlog("Enter pressed on composer. valueLen =", value.length);

        if (looksLikeCommand(value)) {
          if (isChatPaused() && !isExtensionCommand(value)) return;
          dlog("Enter: slash command detected, dispatching.");
          swallow(e);
          runCommandFromComposer(el, value.trim());
          return;
        }

        // A paused chat keeps the site's normal Enter/send behavior.
        if (isChatPaused()) return;
        if (bypassPrefix || preparingPrefix) {
          dlog("Enter: prefix injection already in progress; suppressing duplicate send.");
          if (preparingPrefix) swallow(e);
          return;
        }
        if (!DS.Prompt) {
          dlog("Enter: DS.Prompt missing; letting through.");
          return;
        }
        swallow(e);
        interceptMessage(el);
      },
      true,
    );

    document.addEventListener(
      "click",
      (e) => {
        const btn =
          e.target &&
          e.target.closest &&
          e.target.closest(SEND_SELECTORS);
        if (!btn || isSendDisabled(btn)) return;

        const bar = findComposerBar(btn) || btn.parentElement;
        const composer = bar ? bar.querySelector(COMPOSER_SELECTOR) : null;
        if (!composer) return;

        const value = getComposerValue(composer);
        dlog("Send click: composer valueLen =", value.length);
        if (!value.trim()) return;

        if (isChatPaused() && !(looksLikeCommand(value) && isExtensionCommand(value))) return;
        if (looksLikeCommand(value)) {
          if (isChatPaused() && !isExtensionCommand(value)) return;
          dlog("Send click: slash command detected, dispatching.");
          swallow(e);
          runCommandFromComposer(composer, value.trim());
          return;
        }

        if (isChatPaused()) return;
        if (bypassPrefix) {
          dlog("Send click: bypassPrefix active; letting through.");
          return;
        }
        if (preparingPrefix) {
          swallow(e);
          return;
        }
        if (!DS.Prompt) {
          dlog("Send click: DS.Prompt missing; letting through.");
          return;
        }
        dlog("Send click: intercepting to inject prompt prefix.");
        swallow(e);
        interceptMessage(composer);
      },
      true,
    );

    // --- Manual debug helpers --------------------------------------------

    DS.setDebug = function (on) {
      DEBUG_INJECT = !!on;
      console.log("[DS-Inject] debug", DEBUG_INJECT ? "ON" : "OFF");
    };

    DS.debugInject = function () {
      const c = findComposer();
      if (!c) {
        console.warn("[DS-Inject] no composer found");
        return;
      }
      if (!DS.Prompt) {
        console.warn("[DS-Inject] DS.Prompt missing");
        return;
      }
      const built = DS.Prompt.build();
      dlog("debugInject: prefixLen =", built.text.length);
      injectPrefixAndSend(c, built);
    };

    DS.testSetValue = function (text) {
      const c = findComposer();
      if (!c) {
        console.warn("[DS-Inject] no composer found");
        return;
      }
      setComposerValue(c, text);
      dlog("testSetValue: valueLen after =", getComposerValue(c).length);
      setTimeout(() => {
        const bar = findComposerBar(c);
        const btn = bar && bar.querySelector(SEND_SELECTORS);
        dlog(
          "testSetValue: send button after 200 ms =",
          !!btn,
          "disabled =",
          btn && btn.disabled,
        );
      }, 200);
    };

    DS.dumpComposerButtons = function () {
      const c = findComposer();
      if (!c) {
        console.warn("[DS-Inject] no composer found");
        return;
      }
      const bar = findComposerBar(c);
      if (!bar) {
        console.warn("[DS-Inject] no composer bar found");
        return;
      }
      const btns = bar.querySelectorAll(
        "button, [role='button'], [class*='send' i]",
      );
      console.log("[DS-Inject] composer bar controls (" + btns.length + "):");
      for (const b of btns) {
        console.log("  ", {
          tag: b.tagName,
          type: b.type,
          role: b.getAttribute("role"),
          aria: b.getAttribute("aria-label"),
          testid: b.getAttribute("data-testid"),
          cls: String(b.className).slice(0, 80),
          disabled: b.disabled,
        });
      }
    };

    console.log(
      "[DS-Inject] ready. Helpers: DS.debugInject(), DS.testSetValue('hi'), " +
        "DS.dumpComposerButtons(), DS.setDebug(false)",
    );
  }

  function whenCommandsReady(cb) {
    if (window.DS && window.DS.Commands) return cb(window.DS);
    let done = false;
    const fire = () => {
      if (done) return;
      if (window.DS && window.DS.Commands) {
        done = true;
        window.removeEventListener("ds:commands-ready", fire);
        cb(window.DS);
      }
    };
    window.addEventListener("ds:commands-ready", fire);
    const t0 = Date.now();
    const poll = setInterval(() => {
      fire();
      if (done || Date.now() - t0 > 5000) clearInterval(poll);
    }, 50);
  }

  whenCommandsReady(init);
})();
