(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  // Renders ```ds-question fenced blocks as interactive answer cards.
  // Block JSON shape:
  // {
  //   "title": "optional header",
  //   "questions": [
  //     { "id": "q1", "text": "...", "type": "single|multi|text",
  //       "options": ["a","b"], "other": true }
  //   ]
  // }
  const LANG = "ds-question";
  const AUTO_ARCH_KEY = "ds_qcard_auto_architecture_v1";

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  function buildCard(spec) {
    const questions = Array.isArray(spec.questions) ? spec.questions : [];
    if (questions.length === 0) return null;

    const card = document.createElement("div");
    card.className = "ds-qcard";

    const header = document.createElement("div");
    header.className = "ds-qcard__header";
    card.appendChild(header);

    const progress = document.createElement("div");
    progress.className = "ds-qcard__progress";
    const progressBar = document.createElement("div");
    progressBar.className = "ds-qcard__progress-fill";
    progress.appendChild(progressBar);
    card.appendChild(progress);

    const body = document.createElement("div");
    body.className = "ds-qcard__body";
    card.appendChild(body);

    const actions = document.createElement("div");
    actions.className = "ds-qcard__actions";
    card.appendChild(actions);

    // Wizard state. step === questions.length means the review page.
    let savedAutoArchitecture = true;
    try { savedAutoArchitecture = localStorage.getItem(AUTO_ARCH_KEY) !== "false"; } catch (_) {}
    const state = { answers: {}, step: 0, autoArchitecture: savedAutoArchitecture };
    const totalSteps = questions.length + 1;

    function answerText(q) {
      const a = state.answers[q.id];
      if (Array.isArray(a)) return a.join(", ");
      if (a == null) return "";
      return String(a);
    }

    function renderStep() {
      const title = spec.title || "Questions";
      const onReview = state.step === questions.length;
      header.textContent = onReview
        ? title + " — review"
        : title + " (" + (state.step + 1) + "/" + questions.length + ")";
      progressBar.style.width =
        Math.round(((state.step + (onReview ? 1 : 0)) / totalSteps) * 100) + "%";

      body.innerHTML = "";
      actions.innerHTML = "";

      if (onReview) {
        renderReview();
      } else {
        renderQuestion(questions[state.step]);
      }
      renderActions();
    }

    function renderQuestion(q) {
      const row = document.createElement("div");
      row.className = "ds-qcard__q";
      row.dataset.qid = q.id;

      const label = document.createElement("div");
      label.className = "ds-qcard__label";
      label.textContent = q.text || q.id;
      row.appendChild(label);

      const opts = document.createElement("div");
      opts.className = "ds-qcard__opts";
      row.appendChild(opts);

      const type =
        q.type === "multi" ? "multi" : q.type === "text" ? "text" : "single";
      const current = state.answers[q.id];

      if (type === "text") {
        const ta = document.createElement("textarea");
        ta.className = "ds-qcard__text";
        ta.rows = 3;
        ta.placeholder = "Your answer…";
        ta.value = typeof current === "string" ? current : "";
        ta.addEventListener("input", () => {
          state.answers[q.id] = ta.value;
        });
        opts.appendChild(ta);
      } else {
        const list = Array.isArray(q.options) ? q.options : [];
        const picked = Array.isArray(current)
          ? current
          : current == null
            ? []
            : [current];
        for (const opt of list) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ds-qcard__opt";
          if (picked.includes(opt)) btn.classList.add("is-active");
          btn.textContent = opt;
          btn.addEventListener("click", () => {
            if (type === "single") {
              for (const el of opts.querySelectorAll(".ds-qcard__opt")) {
                el.classList.toggle("is-active", el === btn);
              }
              state.answers[q.id] = opt;
              const other = opts.querySelector(".ds-qcard__other");
              if (other) other.value = "";
            } else {
              btn.classList.toggle("is-active");
              const next = Array.from(
                opts.querySelectorAll(".ds-qcard__opt.is-active"),
              ).map((el) => el.textContent);
              const other = opts.querySelector(".ds-qcard__other");
              if (other && other.value.trim()) next.push(other.value.trim());
              state.answers[q.id] = next;
            }
          });
          opts.appendChild(btn);
        }
        if (q.other !== false) {
          const other = document.createElement("textarea");
          other.className = "ds-qcard__other";
          other.rows = 2;
          other.placeholder = "Other…";
          // Pre-fill with a custom answer that is not one of the options.
          const custom = picked.find((p) => !list.includes(p));
          if (custom) other.value = custom;
          other.addEventListener("input", () => {
            const v = other.value.trim();
            if (type === "single") {
              for (const el of opts.querySelectorAll(".ds-qcard__opt")) {
                el.classList.remove("is-active");
              }
              state.answers[q.id] = v;
            } else {
              const next = Array.from(
                opts.querySelectorAll(".ds-qcard__opt.is-active"),
              ).map((el) => el.textContent);
              if (v) next.push(v);
              state.answers[q.id] = next;
            }
          });
          opts.appendChild(other);
        }
      }

      body.appendChild(row);
    }

    function renderReview() {
      const list = document.createElement("div");
      list.className = "ds-qcard__review";
      for (const q of questions) {
        const row = document.createElement("div");
        row.className = "ds-qcard__review-row";

        const l = document.createElement("div");
        l.className = "ds-qcard__review-q";
        l.textContent = q.text || q.id;

        const a = document.createElement("div");
        a.className = "ds-qcard__review-a";
        const text = answerText(q);
        a.textContent = text || "(no answer)";
        if (!text) a.classList.add("is-empty");

        row.appendChild(l);
        row.appendChild(a);
        list.appendChild(row);
      }
      body.appendChild(list);

      // Extension-owned preference: the model cannot remove or change this
      // option by editing the ds-question payload. Enabled by default.
      const architecture = document.createElement("label");
      architecture.className = "ds-qcard__architecture-choice";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.autoArchitecture;
      checkbox.addEventListener("change", () => {
        state.autoArchitecture = checkbox.checked;
        try { localStorage.setItem(AUTO_ARCH_KEY, checkbox.checked ? "true" : "false"); } catch (_) {}
      });
      const copy = document.createElement("span");
      const choiceTitle = document.createElement("strong");
      choiceTitle.textContent = "Let AI choose the best-fit architecture";
      const choiceHint = document.createElement("small");
      choiceHint.textContent = "Default extension preference — evaluate the requirements, existing project, constraints, and maintainability.";
      copy.append(choiceTitle, choiceHint);
      architecture.append(checkbox, copy);
      body.appendChild(architecture);
    }

    function mkBtn(label, cls) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ds-qcard__btn " + cls;
      b.textContent = label;
      return b;
    }

    function renderActions() {
      const isFirst = state.step === 0;
      const onReview = state.step === questions.length;

      if (!isFirst) {
        const back = mkBtn("Back", "ds-qcard__btn--back");
        back.addEventListener("click", () => {
          state.step = Math.max(0, state.step - 1);
          renderStep();
        });
        actions.appendChild(back);
      } else {
        actions.appendChild(document.createElement("span"));
      }

      if (!onReview) {
        const next = mkBtn("Next", "ds-qcard__btn--next");
        next.addEventListener("click", () => {
          state.step = Math.min(questions.length, state.step + 1);
          renderStep();
        });
        actions.appendChild(next);
      } else {
        const submit = mkBtn("Send answers", "ds-qcard__submit");
        submit.addEventListener("click", async () => {
          submit.disabled = true;
          submit.textContent = "Sending…";
          try {
            await sendAnswers(spec, state.answers, { autoArchitecture: state.autoArchitecture });
            card.classList.add("ds-qcard--answered");
            submit.textContent = "Sent";
            header.textContent = (spec.title || "Questions") + " — answered";
            progressBar.style.width = "100%";
          } catch (err) {
            submit.disabled = false;
            submit.textContent = "Send answers";
            if (DS.ApplyPanel && DS.ApplyPanel.toast) {
              DS.ApplyPanel.toast(
                "Send failed: " + (err && err.message ? err.message : err),
                true,
              );
            }
          }
        });
        actions.appendChild(submit);
      }
    }

    renderStep();
    return card;
  }

  async function sendAnswers(spec, answers, preferences) {
    const lines = ["[ANSWERS]"];
    for (const q of spec.questions || []) {
      const a = answers[q.id];
      const rendered = Array.isArray(a) ? a.join(", ") : a == null ? "" : String(a);
      lines.push("- " + (q.text || q.id) + ": " + rendered);
    }
    lines.push("[/ANSWERS]");
    lines.push("");
    lines.push("[EXTENSION PREFERENCES]");
    if (!preferences || preferences.autoArchitecture !== false) {
      lines.push("- Architecture: Automatically select the best-fit architecture based on the stated requirements, existing project structure, constraints, security, and long-term maintainability. Briefly explain the choice and do not ask for approval unless a genuine blocker remains.");
    } else {
      lines.push("- Architecture: Do not silently choose an architecture. Present the strongest viable options and ask me to choose before committing to one.");
    }
    lines.push("[/EXTENSION PREFERENCES]");
    const text = lines.join("\n");

    if (DS.Composer && typeof DS.Composer.pasteAndSend === "function") {
      await DS.Composer.pasteAndSend(text);
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
    }
  }

  // The language tag can live on the wrapper, the <pre>, a data attribute,
  // or a banner sibling. Check all of them; fall back to content sniffing.
  function looksLikeQuestionBlock(block, code) {
    const parts = [
      block.className || "",
      code.className || "",
      block.getAttribute("data-language") || "",
      code.getAttribute("data-language") || "",
      block.getAttribute("data-lang") || "",
      code.getAttribute("data-lang") || "",
    ].join(" ");
    if (/ds-question/.test(parts)) return true;

    // Banner sibling sometimes carries the language label.
    const banner = block.querySelector(
      ".md-code-block-banner, [class*='banner' i], [class*='header' i]",
    );
    if (banner && /ds-question/.test(banner.textContent || "")) return true;

    // Last resort: does the pre body parse to a question spec?
    const spec = parseJson(code.textContent || "");
    return !!(spec && Array.isArray(spec.questions));
  }

  function processBlock(block) {
    const code = block.querySelector("pre");
    if (!code) return;
    if (block.dataset.dsQDone === "1") return;

    if (!looksLikeQuestionBlock(block, code)) return;

    const spec = parseJson(code.textContent || "");
    if (!spec || !Array.isArray(spec.questions)) return;

    block.dataset.dsQDone = "1";
    const card = buildCard(spec);
    code.style.display = "none";
    code.after(card);
  }

  const QuestionCard = {
    processAll() {
      // Process any code-block wrapper we can find, regardless of class name.
      const blocks = new Set();
      for (const sel of [
        "div.md-code-block",
        "[data-testid*='code' i]",
        "pre",
      ]) {
        for (const el of document.querySelectorAll(sel)) {
          const wrap = el.closest("div.md-code-block") || el.parentElement;
          if (wrap) blocks.add(wrap);
        }
      }
      for (const b of blocks) processBlock(b);
    },
  };

  DS.QuestionCard = QuestionCard;
})();