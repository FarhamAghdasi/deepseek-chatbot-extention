/**
 * Full-screen character manager: create, edit, and delete custom character
 * themes. Each custom character has a name, optional full name, image,
 * accent color, short quotes, long quotes, and a persona prompt.
 *
 * Open via Settings -> Appearance -> "Manage characters", or via the "+"
 * button on the floating character widget.
 */
(function () {
  "use strict";
  if (window.__dsCharacterEditorInstalled) return;
  window.__dsCharacterEditorInstalled = true;

  const DS = window.DS;
  if (!DS || !DS.Characters) return;

  let overlayEl = null;
  let editingId = null;   // null = creating new, else custom char id
  let pendingImage = null; // null = no change; string = data URL chosen; "" = removed

  const ACCENT_PRESETS = [
    "#b01030", "#e11d48", "#c4125f", "#e11d74",
    "#1d4ed8", "#0f6b5f", "#854d0e", "#881337",
    "#166534", "#3b4b63", "#7c3aed", "#0891b2",
  ];

  function $(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // Compress and resize the image to keep storage usage small.
  function readImageAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const maxDim = 256;
      const img = new Image();
      const blobUrl = URL.createObjectURL(file);
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(blobUrl);
        try {
          resolve(canvas.toDataURL("image/png"));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(blobUrl);
        reject(new Error("Could not decode image."));
      };
      img.src = blobUrl;
    });
  }

  function makeField(labelText, hintText) {
    const wrap = $("div", "ds-char-editor__field");
    const label = $("label", "ds-char-editor__label", labelText);
    wrap.appendChild(label);
    if (hintText) {
      wrap.appendChild($("p", "ds-char-editor__hint", hintText));
    }
    return wrap;
  }

  function buildList() {
    const wrap = $("div", "ds-char-editor__list");
    wrap.appendChild($("h3", null, "Characters"));

    const addBtn = $("button", "ds-char-editor__btn ds-char-editor__btn--primary ds-char-editor__add", "+ Add new");
    addBtn.type = "button";
    addBtn.addEventListener("click", () => {
      editingId = null;
      pendingImage = null;
      render();
    });
    wrap.appendChild(addBtn);

    const items = DS.Characters.list();
    if (!items.length) {
      wrap.appendChild($("p", "ds-char-editor__muted", "No characters yet."));
      return wrap;
    }

    for (const c of items) {
      const row = $("div", "ds-char-editor__row");
      if (editingId === c.id) row.classList.add("is-active");

      const thumb = $("div", "ds-char-editor__thumb");
      const url = DS.Characters.getImageUrl(c);
      if (url) {
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        thumb.appendChild(img);
      } else {
        thumb.textContent = (c.name || "?").charAt(0).toUpperCase();
        thumb.classList.add("is-empty");
      }

      const info = $("div", "ds-char-editor__info");
      info.appendChild($("div", "ds-char-editor__name", c.fullName || c.name));
      info.appendChild($("div", "ds-char-editor__meta", c.builtIn ? "Built-in" : "Custom"));

      row.appendChild(thumb);
      row.appendChild(info);

      if (!c.builtIn) {
        const del = $("button", "ds-char-editor__btn ds-char-editor__btn--danger", "Delete");
        del.type = "button";
        del.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (!confirm('Delete "' + c.name + '"? This cannot be undone.')) return;
          await DS.Characters.remove(c.id);
          if (DS.Appearance && DS.Appearance.getStyle && DS.Appearance.getStyle() === c.id) {
            DS.Appearance.setStyle("editorial");
            if (DS.Appearance.setAccent) DS.Appearance.setAccent(null);
          }
          if (editingId === c.id) editingId = null;
          render();
        });
        row.appendChild(del);
      }

      row.addEventListener("click", () => {
        if (c.builtIn) {
          editingId = null;
          render();
          return;
        }
        editingId = c.id;
        pendingImage = null;
        render();
      });

      wrap.appendChild(row);
    }
    return wrap;
  }

  function buildForm() {
    const form = $("div", "ds-char-editor__form");
    form.appendChild($("h3", null, editingId ? "Edit character" : "New character"));

    const character = editingId
      ? DS.Characters.get(editingId)
      : {
          name: "",
          fullName: "",
          imageDataUrl: null,
          accent: ACCENT_PRESETS[0],
          quotes: [],
          longQuotes: [],
          persona: "",
        };
    if (!character) {
      form.appendChild($("p", "ds-char-editor__muted", "Character not found."));
      return form;
    }

    const nameRow = makeField("Name", "Short display name (e.g. 'Rias').");
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = character.name || "";
    nameInput.placeholder = "Character name";
    nameRow.appendChild(nameInput);

    const fullRow = makeField("Full name", "Optional. Shown as the persona header and logo swap title.");
    const fullInput = document.createElement("input");
    fullInput.type = "text";
    fullInput.value = character.fullName || "";
    fullInput.placeholder = "e.g. Rias Gremory";
    fullRow.appendChild(fullInput);

    const imgRow = makeField("Image", "Square PNG / JPG. Resized to 256px automatically.");
    const imgPreview = $("div", "ds-char-editor__img-preview");
    const imgPreviewInner = document.createElement("img");
    imgPreviewInner.alt = "";
    const initialUrl = pendingImage !== null
      ? pendingImage
      : DS.Characters.getImageUrl(character);
    if (initialUrl) imgPreviewInner.src = initialUrl;
    imgPreview.appendChild(imgPreviewInner);
    imgRow.appendChild(imgPreview);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp,image/gif";
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const dataUrl = await readImageAsDataUrl(file);
        pendingImage = dataUrl;
        imgPreviewInner.src = dataUrl;
      } catch (err) {
        alert("Could not read image: " + (err && err.message || err));
      }
    });
    imgRow.appendChild(fileInput);

    const clearImgBtn = $("button", "ds-char-editor__btn", "Remove image");
    clearImgBtn.type = "button";
    clearImgBtn.addEventListener("click", () => {
      pendingImage = "";
      imgPreviewInner.removeAttribute("src");
    });
    imgRow.appendChild(clearImgBtn);

    const accentRow = makeField("Accent color", "Primary color for the theme and UI chrome.");
    const accentWrap = $("div", "ds-char-editor__accent-wrap");
    const accentInput = document.createElement("input");
    accentInput.type = "color";
    accentInput.value = character.accent || "#b01030";
    accentWrap.appendChild(accentInput);
    for (const preset of ACCENT_PRESETS) {
      const sw = $("button", "ds-char-editor__accent-swatch");
      sw.type = "button";
      sw.style.background = preset;
      sw.title = preset;
      sw.addEventListener("click", () => {
        accentInput.value = preset;
      });
      accentWrap.appendChild(sw);
    }
    accentRow.appendChild(accentWrap);

    const quotesRow = makeField("Short quotes (one per line)", "Shown under the name in the sidebar wordmark.");
    const quotesInput = document.createElement("textarea");
    quotesInput.rows = 3;
    quotesInput.placeholder = "Kneel, servant.\nMy adorable Ise~";
    quotesInput.value = (character.quotes || []).join("\n");
    quotesRow.appendChild(quotesInput);

    const longRow = makeField("Long quotes (one per line)", "Shown as a tooltip on hover.");
    const longInput = document.createElement("textarea");
    longInput.rows = 3;
    longInput.placeholder = "Kneel. You've earned my favor.";
    longInput.value = (character.longQuotes || []).join("\n");
    longRow.appendChild(longInput);

    const personaRow = makeField(
      "Persona prompt",
      "Instructions for how the model behaves as this character. A [PERSONA: NAME] header is added automatically."
    );
    const personaInput = document.createElement("textarea");
    personaInput.rows = 8;
    personaInput.placeholder =
      "You are roleplaying as...\n- Speak in a calm, teasing tone.\n- Never sacrifice technical accuracy for personality.";
    personaInput.value = character.persona || "";
    personaRow.appendChild(personaInput);

    const actions = $("div", "ds-char-editor__actions");
    const saveBtn = $("button", "ds-char-editor__btn ds-char-editor__btn--primary", "Save");
    saveBtn.type = "button";
    const cancelBtn = $("button", "ds-char-editor__btn", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      editingId = null;
      pendingImage = null;
      render();
    });
    saveBtn.addEventListener("click", async () => {
      const name = nameInput.value.trim();
      const persona = personaInput.value.trim();
      if (!name) {
        alert("Please provide a name.");
        nameInput.focus();
        return;
      }
      if (!persona) {
        alert("Please provide a persona prompt.");
        personaInput.focus();
        return;
      }
      const payload = {
        name,
        fullName: fullInput.value.trim() || name,
        imageDataUrl: pendingImage !== null
          ? (pendingImage || null)
          : (character.imageDataUrl || null),
        accent: accentInput.value,
        quotes: quotesInput.value.split("\n").map((s) => s.trim()).filter(Boolean),
        longQuotes: longInput.value.split("\n").map((s) => s.trim()).filter(Boolean),
        persona,
      };
      if (editingId) {
        await DS.Characters.update(editingId, payload);
      } else {
        const created = await DS.Characters.add(payload);
        // Auto-switch to the newly created character so the user sees it
        // immediately, even if the swatch grid isn't refreshed yet.
        if (DS.Appearance && DS.Appearance.setStyle) {
          DS.Appearance.setStyle(created.id);
        }
      }
      editingId = null;
      pendingImage = null;
      render();
    });
    actions.appendChild(saveBtn);
    actions.appendChild(cancelBtn);

    form.appendChild(nameRow);
    form.appendChild(fullRow);
    form.appendChild(imgRow);
    form.appendChild(accentRow);
    form.appendChild(quotesRow);
    form.appendChild(longRow);
    form.appendChild(personaRow);
    form.appendChild(actions);

    return form;
  }

  function render() {
    if (!overlayEl) return;
    const body = overlayEl.querySelector(".ds-char-editor__body");
    if (!body) return;
    body.innerHTML = "";
    body.appendChild(buildList());
    body.appendChild(buildForm());
  }

  function open() {
    if (overlayEl) return;
    overlayEl = document.createElement("div");
    overlayEl.className = "ds-char-editor__overlay";
    overlayEl.addEventListener("click", (ev) => {
      if (ev.target === overlayEl) close();
    });

    const modal = $("div", "ds-char-editor");
    const header = $("div", "ds-char-editor__header");
    header.appendChild($("h2", "ds-char-editor__title", "Character Manager"));
    const closeBtn = $("button", "ds-char-editor__close", "\u00D7");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", close);
    header.appendChild(closeBtn);

    const body = $("div", "ds-char-editor__body");

    modal.appendChild(header);
    modal.appendChild(body);
    overlayEl.appendChild(modal);
    document.body.appendChild(overlayEl);

    render();
  }

  function close() {
    if (!overlayEl) return;
    overlayEl.remove();
    overlayEl = null;
    editingId = null;
    pendingImage = null;
  }

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && overlayEl) close();
  });

  DS.CharacterEditor = { open, close };
})();