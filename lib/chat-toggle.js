/** Per-chat master switch for the extension's prompt injection and UI. */
(function () {
  "use strict";
  const DS = window.DS;
  if (!DS) return;

  const BUTTON_CLASS = "ds-extension-toggle-button";

  function renderButton(button) {
    const target = button || document.querySelector("." + BUTTON_CLASS);
    if (!target) return;
    const enabled = !(DS.utils.isChatDisabled && DS.utils.isChatDisabled());
    target.dataset.state = enabled ? "on" : "off";
    target.setAttribute("aria-pressed", String(enabled));
    target.innerHTML = `<span class="ds-toolbar-icon" aria-hidden="true">⏻</span><span class="ds-toolbar-label">Extension ${enabled ? "On" : "Off"}</span>`;
    target.title = enabled
      ? "Pause this extension in the current chat; messages will be sent normally."
      : "Resume this extension in the current chat.";
  }

  function createButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON_CLASS;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const currentlyEnabled = !(DS.utils.isChatDisabled && DS.utils.isChatDisabled());
      DS.utils.setChatEnabled(!currentlyEnabled);
      renderButton(button);
    });
    renderButton(button);
    return button;
  }

  DS.ChatToggle = { BUTTON_CLASS, createButton, renderButton };
})();
