"use strict";
(() => {
  const key = "41-orientation";
  const menu = document.querySelector(".orientation-menu");
  const options = [...menu.querySelectorAll("[data-orientation]")];
  const modes = options.map(button => button.dataset.orientation);
  const native = /\bSorokOdinAndroid\/1\.3\b/.test(navigator.userAgent);
  let mode = "auto";
  try {
    const saved = localStorage.getItem(key);
    if (modes.includes(saved)) mode = saved;
  } catch {}

  function apply() {
    const physical = innerWidth > innerHeight ? "landscape" : "portrait";
    if (!native && mode !== "auto" && mode !== physical) document.documentElement.dataset.turned = mode;
    else delete document.documentElement.dataset.turned;
    for (const option of options) option.setAttribute("aria-pressed", String(option.dataset.orientation === mode));
  }

  for (const option of options) option.addEventListener("click", () => {
    mode = option.dataset.orientation;
    try {localStorage.setItem(key, mode);} catch {}
    menu.open = false;
    apply();
    if (native) location.href = "sorok-orientation://" + mode;
  });
  window.addEventListener("resize", apply);
  document.addEventListener("pointerdown", event => {if (menu.open && !menu.contains(event.target)) menu.open = false;});
  apply();
})();
