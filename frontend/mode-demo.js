/* Homepage mode demo: tabbed Independent / Debate / Synthesis panels with a
 * short typed-out reveal. All copy is static and already in the page, so
 * this makes no network calls; with JavaScript off the first panel simply
 * reads as text. Auto-advances until the visitor interacts. */
(function () {
  "use strict";
  var demo = document.getElementById("mode-demo");
  if (!demo) return;
  var tabs = Array.prototype.slice.call(demo.querySelectorAll("[data-demo-tab]"));
  var panels = {};
  demo.querySelectorAll("[data-demo-panel]").forEach(function (panel) {
    panels[panel.getAttribute("data-demo-panel")] = panel;
  });
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var typed = {};
  var timer = null;
  var interacted = false;

  function typePanel(key) {
    if (reduced || typed[key]) return;
    typed[key] = true;
    var panel = panels[key];
    if (!panel) return;
    var lines = Array.prototype.slice.call(panel.querySelectorAll("[data-demo-line]"));
    var full = lines.map(function (line) { return line.textContent; });
    lines.forEach(function (line) { line.textContent = ""; line.classList.add("is-typing"); });
    var li = 0;
    var ci = 0;
    function step() {
      if (li >= lines.length) return;
      var line = lines[li];
      ci += 3;
      line.textContent = full[li].slice(0, ci);
      if (ci >= full[li].length) {
        line.classList.remove("is-typing");
        li += 1;
        ci = 0;
        if (li < lines.length) lines[li].classList.add("is-typing");
      }
      if (li < lines.length) window.setTimeout(step, 14);
    }
    step();
  }

  function show(key, focus) {
    tabs.forEach(function (tab) {
      var on = tab.getAttribute("data-demo-tab") === key;
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
      if (on && focus) tab.focus();
    });
    Object.keys(panels).forEach(function (name) { panels[name].hidden = name !== key; });
    typePanel(key);
  }

  tabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () {
      interacted = true;
      if (timer) window.clearInterval(timer);
      show(tab.getAttribute("data-demo-tab"), false);
    });
    tab.addEventListener("keydown", function (event) {
      var next = null;
      if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
      if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
      if (next) {
        interacted = true;
        if (timer) window.clearInterval(timer);
        show(next.getAttribute("data-demo-tab"), true);
      }
    });
  });

  show("independent", false);
  if (!reduced) {
    var order = ["independent", "debate", "synthesis"];
    var at = 0;
    timer = window.setInterval(function () {
      if (interacted || document.hidden) return;
      at = (at + 1) % order.length;
      show(order[at], false);
    }, 7000);
  }
})();
