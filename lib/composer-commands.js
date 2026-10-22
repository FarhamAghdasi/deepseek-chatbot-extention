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
    ].join(", ");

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
      for (let i = 0; i < 6 && p; i++) {
        if (
          p.querySelector &&
          p.querySelector('button[type="submit"], button[aria-label*="Send" i]')
        ) {
          return p;
        }
        p = p.parentElement;
      }
      return el && el.parentElement ? el.parentElement.parentElement : null;
    }

    // --- Public composer helper (used by /commit and other commands) -----

    function findComposer() {
      const candidates = document.querySelectorAll(
        'textarea, div[contenteditable="true"]',
      );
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
        const sendBtn =
          bar &&
          bar.querySelector(
            'button[type="submit"], button[aria-label*="Send" i], button[data-testid*="send" i]',
          );
        if (sendBtn) return el;
        if (!fallback) fallback = el;
      }
      return fallback;
    }

    function submitComposer(el) {
      if (!el) return false;
      const bar = findComposerBar(el) || el.parentElement;
      const btn =
        bar &&
        bar.querySelector(
          'button[type="submit"], button[aria-label*="Send" i], button[data-testid*="send" i]',
        );
      if (btn && !btn.disabled) {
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

    function refreshAutoComplete(el) {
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

    async function injectPrefixAndSend(composer, built) {
      const original = getComposerValue(composer);
      const text = built.text + original;

      dlog(
        "injectPrefixAndSend: setting value, prefixLen =",
        built.text.length,
      );

      bypassPrefix = true;
      try {
        setComposerValue(composer, text);
        if (DS.Prompt && typeof DS.Prompt.markSent === "function") {
          DS.Prompt.markSent(built.chatId, built.skillsIncluded || [], built);
        }
        await new Promise((r) => setTimeout(r, 60));
        submitComposer(composer);
      } finally {
        // Reset after the synthetic send has had time to fire.
        setTimeout(() => {
          bypassPrefix = false;
          dlog("injectPrefixAndSend: bypassPrefix reset");
        }, 250);
      }
    }

    document.addEventListener(
      "keydown",
      (e) => {
        const el = e.target;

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
          dlog("Enter: slash command detected, dispatching.");
          swallow(e);
          runCommandFromComposer(el, value.trim());
          return;
        }

        // Regular message: inject mode rules + skills prefix before send.
        if (bypassPrefix) {
          dlog("Enter: bypassPrefix active; letting through.");
          return;
        }
        if (!DS.Prompt) {
          dlog("Enter: DS.Prompt missing; letting through.");
          return;
        }
        const built = DS.Prompt.build();
        dlog("Enter: Prompt.build() ->", {
          mode: DS.state.mode,
          activeSkills: Array.from(DS.state.activeSkills),
          prefixLen: built.text.length,
        });
        if (!built.text) {
          dlog("Enter: prefix empty (mode likely Off, no active skills).");
          return;
        }
        dlog("Enter: intercepting to inject prompt prefix.");
        swallow(e);
        injectPrefixAndSend(el, built);
      },
      true,
    );

    document.addEventListener(
      "click",
      (e) => {
        const btn =
          e.target &&
          e.target.closest &&
          e.target.closest(
            'button[type="submit"], button[aria-label*="Send" i], button[data-testid*="send" i]',
          );
        if (!btn) return;

        const bar = findComposerBar(btn) || btn.parentElement;
        const composer = bar
          ? bar.querySelector('textarea, div[contenteditable="true"]')
          : null;
        if (!composer) return;

        const value = getComposerValue(composer);
        dlog("Send click: composer valueLen =", value.length);

        if (looksLikeCommand(value)) {
          dlog("Send click: slash command detected, dispatching.");
          swallow(e);
          runCommandFromComposer(composer, value.trim());
          return;
        }

        if (bypassPrefix) {
          dlog("Send click: bypassPrefix active; letting through.");
          return;
        }
        if (!DS.Prompt) {
          dlog("Send click: DS.Prompt missing; letting through.");
          return;
        }
        const built = DS.Prompt.build();
        dlog("Send click: Prompt.build() ->", {
          mode: DS.state.mode,
          activeSkills: Array.from(DS.state.activeSkills),
          prefixLen: built.text.length,
        });
        if (!built.text) {
          dlog("Send click: prefix empty; letting through.");
          return;
        }
        dlog("Send click: intercepting to inject prompt prefix.");
        swallow(e);
        injectPrefixAndSend(composer, built);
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
