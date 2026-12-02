"use strict";
(() => {
  const input = document.getElementById("password");
  const toggle = document.getElementById("togglePassword");
  const i18n = globalThis.I18N;
  const tr = (key) => (i18n ? i18n.t(key) : key);
  if (!input || !toggle) return;

  function syncToggle() {
    const shown = input.type === "text";
    toggle.setAttribute("aria-pressed", String(shown));
    toggle.setAttribute("aria-label", tr(shown ? "login.hideAria" : "login.showAria"));
    toggle.textContent = tr(shown ? "login.hide" : "login.show");
  }

  toggle.addEventListener("click", () => {
    input.type = input.type === "password" ? "text" : "password";
    syncToggle();
  });
  i18n?.onChange(syncToggle);
  syncToggle();
})();
