"use strict";
(() => {
  const input = document.getElementById("password");
  const toggle = document.getElementById("togglePassword");
  if (!input || !toggle) return;
  toggle.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(show));
    toggle.setAttribute("aria-label", show ? "隱藏密碼" : "顯示密碼");
    toggle.textContent = show ? "隱藏" : "顯示";
  });
})();
