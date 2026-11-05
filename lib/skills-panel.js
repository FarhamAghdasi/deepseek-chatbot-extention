/**
 * Toolbar "Skills" button + popup panel to toggle and pin skills.
 */
(function () {
  "use strict";
  const DS = window.DS;
  const { Storage, state, utils, Skills } = DS;

  const BUTTON_CLASS = "ds-skills-toggle-button";
  const PANEL_CLASS = "ds-skills-panel";

  let panelEl = null;
  let outsideHandler = null;

  function close() {
    if (panelEl) panelEl.remove();
    panelEl = null;
    if (outsideHandler) {
      document.removeEventListener("mousedown", outsideHandler, true);
      outsideHandler = null;
    }
  }

  function renderButton(btn) {
    const target = btn || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;
    const count = state.activeSkills.size;
    target.innerHTML = `<span class="ds-toolbar-icon" aria-hidden="true">⚙</span><span class="ds-toolbar-label">Skills${count > 0 ? ` (${count})` : ""}</span>`;
    target.dataset.active = count > 0 ? "true" : "false";
  }

  function createButton() {
    const btn = document.createElement("div");
    btn.className = BUTTON_CLASS;
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    btn.setAttribute("title", "Manage skills (use /skill in the palette)");
    renderButton(btn);

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggle(btn);
    });

    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        btn.click();
      }
    });

    return btn;
  }

  function toggle(anchor) {
    if (panelEl) {
      close();
      return;
    }
    panelEl = buildPanel();
    document.body.appendChild(panelEl);

    panelEl.style.position = "fixed";
    panelEl.style.visibility = "hidden";
    panelEl.style.left = "0px";
    panelEl.style.top = "0px";

    const rect = anchor.getBoundingClientRect();
    const panelRect = panelEl.getBoundingClientRect();
    const gap = 6;

    let left = rect.left;
    const maxLeft = window.innerWidth - panelRect.width - 8;
    if (left > maxLeft) left = Math.max(8, maxLeft);

    let top = rect.top - panelRect.height - gap;
    if (top < 8) top = rect.bottom + gap;

    panelEl.style.left = `${left}px`;
    panelEl.style.top = `${top}px`;
    panelEl.style.visibility = "visible";

    setTimeout(() => {
      if (!panelEl) return;
      outsideHandler = (ev) => {
        if (panelEl && !panelEl.contains(ev.target) && ev.target !== anchor) close();
      };
      document.addEventListener("mousedown", outsideHandler, true);
    }, 0);
  }

  function buildPanel() {
    const panel = document.createElement("div");
    panel.className = PANEL_CLASS;
    panel.setAttribute("data-ds-anim", "in");

    const header = document.createElement("div");
    header.className = "ds-skills-panel__header";
    header.textContent = "Skills";
    panel.appendChild(header);

    const list = document.createElement("div");
    list.className = "ds-skills-panel__list";

    if (state.availableSkills.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ds-skills-panel__empty";
      empty.textContent = Skills && Skills._loaded
        ? "No skills found. Add entries to skills/index.json and their SKILL.md files."
        : "Skill library could not load. Check that skills/index.json and the listed SKILL.md files are included, then reload.";
      list.appendChild(empty);
    } else {
      for (const skill of state.availableSkills) {
        list.appendChild(buildRow(skill));
      }
    }
    panel.appendChild(list);

    const footer = document.createElement("div");
    footer.className = "ds-skills-panel__footer";
    const reloadBtn = document.createElement("button");
    reloadBtn.textContent = "Reload from disk";
    reloadBtn.className = "ds-skills-panel__reload";
    reloadBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      reloadBtn.disabled = true;
      reloadBtn.textContent = "Loading...";
      await Skills.reload();
      state.sentChats = {};
      Storage.saveSentChats(state.sentChats);
      reloadBtn.disabled = false;
      reloadBtn.textContent = "Reload from disk";
      close();
      const anchor = document.querySelector("." + BUTTON_CLASS);
      if (anchor) toggle(anchor);
      renderButton();
    });
    footer.appendChild(reloadBtn);
    panel.appendChild(footer);

    return panel;
  }

  function buildRow(skill) {
    const row = document.createElement("div");
    row.className = "ds-skills-panel__row";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = state.activeSkills.has(skill.name);
    cb.disabled = !skill.loaded;
    cb.addEventListener("change", () => {
      if (cb.checked) state.activeSkills.add(skill.name);
      else state.activeSkills.delete(skill.name);
      renderButton();
    });

    const label = document.createElement("label");
    label.className = "ds-skills-panel__label";
    label.appendChild(cb);
    label.appendChild(document.createTextNode(" " + skill.name));
    if (!skill.loaded) {
      const warn = document.createElement("span");
      warn.className = "ds-skills-panel__warn";
      warn.textContent = " (missing)";
      label.appendChild(warn);
    }

    const pin = document.createElement("span");
    pin.className = "ds-skills-panel__pin";
    pin.textContent = state.pinnedSkills.has(skill.name) ? "★" : "☆";
    pin.title = "Pin as always-on";
    pin.addEventListener("click", () => {
      if (state.pinnedSkills.has(skill.name)) {
        state.pinnedSkills.delete(skill.name);
        state.activeSkills.delete(skill.name);
      } else {
        state.pinnedSkills.add(skill.name);
        state.activeSkills.add(skill.name);
      }
      utils.persistState();
      pin.textContent = state.pinnedSkills.has(skill.name) ? "★" : "☆";
      cb.checked = state.activeSkills.has(skill.name);
      renderButton();
    });

    row.appendChild(label);
    row.appendChild(pin);
    return row;
  }

  DS.SkillsPanel = {
    BUTTON_CLASS,
    createButton,
    renderButton,
    toggle,
    close,
  };
})();