/* Small-screen polish (no layout rewrite):
 * - the mode menu opens as a bottom sheet with a Done button, and the long
 *   Modes list folds away until asked for (it stays open when one is picked);
 * - long stacked host answers fold to a few lines with "Show all";
 * The styles are in ux-polish.css; nothing here runs above 720px. */
(function () {
  "use strict";

  const narrow = window.matchMedia ? window.matchMedia("(max-width: 720px)") : { matches: false, addEventListener() {} };

  /* ------------------------------------------------------------ mode sheet */
  function setupModeSheet() {
    const menu = document.getElementById("chat-mode-menu");
    const button = document.getElementById("chat-mode-btn");
    if (!menu || !button) return;
    if (!menu.querySelector(".chat-mode-sheet-bar")) {
      const bar = document.createElement("div");
      bar.className = "chat-mode-sheet-bar";
      const label = document.createElement("span");
      label.className = "chat-mode-sheet-label";
      label.textContent = "Who answers, and how";
      const done = document.createElement("button");
      done.type = "button";
      done.className = "chat-mode-sheet-done";
      done.textContent = "Done";
      done.addEventListener("click", () => {
        if (!menu.hidden) button.click();
      });
      bar.append(label, done);
      menu.prepend(bar);
    }
    const sync = () => {
      const bar = menu.querySelector(".chat-mode-sheet-bar");
      if (bar) bar.hidden = !narrow.matches;
      document.body.classList.toggle("chat-mode-sheet-open", narrow.matches && !menu.hidden);
      foldPresets(menu);
    };
    if (window.MutationObserver) {
      new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ["hidden"] });
    }
    narrow.addEventListener("change", sync);
    sync();
  }

  let presetsOpen = false;
  function foldPresets(menu) {
    const title = menu.querySelector(".dual-presets-title");
    const box = menu.querySelector(".dual-presets");
    if (!title || !box) return;
    if (!title.dataset.foldReady) {
      title.dataset.foldReady = "1";
      title.setAttribute("role", "button");
      title.tabIndex = 0;
      const toggle = () => {
        presetsOpen = !presetsOpen;
        foldPresets(menu);
      };
      title.addEventListener("click", toggle);
      title.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          toggle();
        }
      });
    }
    const picked = Boolean(box.querySelector('[aria-checked="true"]'));
    const open = !narrow.matches || presetsOpen || picked;
    title.classList.toggle("is-collapsible", narrow.matches);
    title.classList.toggle("is-open", open);
    title.setAttribute("aria-expanded", String(open));
    box.classList.toggle("is-collapsed", !open);
  }

  /* ----------------------------------------------------------- card folding */
  const FOLD_PX = 190;
  function foldCards() {
    const log = document.getElementById("chat-log");
    if (!log) return;
    for (const card of log.querySelectorAll(".message.duo .host-card, .dt-takes .host-card")) {
      if (card.dataset.foldChecked === "1" || card.classList.contains("is-speaking")) continue;
      const bubble = card.querySelector(".bubble");
      if (!bubble || !bubble.textContent.trim()) continue;
      card.dataset.foldChecked = "1";
      if (!narrow.matches || bubble.scrollHeight <= FOLD_PX + 48) continue;
      card.classList.add("is-folded");
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "card-fold-toggle";
      toggle.textContent = "Show all";
      toggle.setAttribute("aria-expanded", "false");
      toggle.addEventListener("click", () => {
        const folded = card.classList.toggle("is-folded");
        toggle.textContent = folded ? "Show all" : "Show less";
        toggle.setAttribute("aria-expanded", String(!folded));
      });
      bubble.after(toggle);
    }
  }

  function watchLog() {
    const log = document.getElementById("chat-log");
    if (!log || !window.MutationObserver) return;
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      window.setTimeout(() => {
        queued = false;
        foldCards();
      }, 400);
    }).observe(log, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  }

  function init() {
    setupModeSheet();
    watchLog();
    foldCards();
  }

  window.henadMobilePolish = { foldCards };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
