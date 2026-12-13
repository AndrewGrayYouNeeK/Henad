/* Henad ChatGPT-style features, part 3: Canvas. A side panel (full screen on
 * phones) for documents and code that you edit directly while Henad or Nous
 * revise the whole thing or just the part you select. Every change keeps a
 * version, so Undo always works. Saved per account; signed-out visitors can
 * still write, copy and download (kept only in this tab).
 */
(function () {
  "use strict";

  const LOCAL_KEY = "henadCanvasDraft";
  const state = {
    canvas: null, // { id?, title, kind, language, content }
    versions: [],
    host: "henad",
    signedIn: null,
    saveTimer: 0,
    dirty: false,
    busy: false,
    preview: false,
    selection: "",
  };
  let panel = null;
  const refs = {};

  function F() {
    return window.henadFeatures;
  }
  function S() {
    return window.henadStudio || null;
  }

  async function signedIn() {
    if (state.signedIn === null) state.signedIn = await F().ensureSignedIn();
    return state.signedIn;
  }

  function extFor(canvas) {
    if (!canvas || canvas.kind !== "code") return ".md";
    const map = { python: ".py", py: ".py", javascript: ".js", js: ".js", typescript: ".ts", ts: ".ts", html: ".html", css: ".css", json: ".json", bash: ".sh", sh: ".sh", sql: ".sql", swift: ".swift", kotlin: ".kt", java: ".java", c: ".c", "c++": ".cpp", cpp: ".cpp", "c#": ".cs", go: ".go", rust: ".rs", ruby: ".rb", php: ".php", yaml: ".yml" };
    return map[canvas.language] || ".txt";
  }

  /* ------------------------------------------------------- panel */

  function build() {
    if (panel) return panel;
    const el = F().el;
    panel = el("aside", { id: "canvas-panel", class: "canvas-panel", "aria-label": "Canvas", hidden: true });
    refs.title = el("input", { class: "canvas-title", type: "text", maxlength: "80", "aria-label": "Canvas title", placeholder: "Untitled" });
    refs.kind = el("select", { class: "canvas-kind", "aria-label": "Canvas type" }, [el("option", { value: "doc", text: "Doc" }), el("option", { value: "code", text: "Code" })]);
    refs.lang = el("input", { class: "canvas-lang", type: "text", maxlength: "20", placeholder: "language", "aria-label": "Code language" });
    refs.status = el("span", { class: "canvas-status", role: "status" });
    const btn = (label, title, onClick, extra) => {
      const b = el("button", { type: "button", class: "canvas-btn" + (extra ? " " + extra : ""), title, "aria-label": title, text: label });
      b.addEventListener("click", onClick);
      return b;
    };
    refs.previewBtn = btn("Preview", "Preview the formatted document", togglePreview);
    refs.undo = btn("↶ Undo", "Undo the last change", () => void undo());
    const copy = btn("Copy", "Copy everything", () => void copyAll());
    const download = btn("Download", "Download as a file", downloadAll);
    const list = btn("☰", "Your canvases", () => void openList(), "canvas-icon");
    const close = btn("✕", "Close Canvas", closePanel, "canvas-icon");
    const head = el("div", { class: "canvas-head" }, [list, refs.title, refs.kind, refs.lang, close]);
    const tools = el("div", { class: "canvas-tools" }, [refs.undo, refs.previewBtn, copy, download, refs.status]);
    refs.editor = el("textarea", { class: "canvas-editor", spellcheck: "true", "aria-label": "Canvas text", placeholder: "Start writing, paste something in, or ask Henad or Nous below." });
    refs.preview = el("div", { class: "canvas-preview research-report", hidden: true });
    const bodyWrap = el("div", { class: "canvas-body" }, [refs.editor, refs.preview]);

    refs.hostHenad = el("button", { type: "button", class: "canvas-host host-henad", role: "radio", "aria-checked": "true", text: "Henad™" });
    refs.hostNous = el("button", { type: "button", class: "canvas-host host-nous", role: "radio", "aria-checked": "false", text: "Nous" });
    refs.hostHenad.addEventListener("click", () => setHost("henad"));
    refs.hostNous.addEventListener("click", () => setHost("nous"));
    refs.quick = el("div", { class: "canvas-quick" });
    refs.ask = el("input", { class: "canvas-ask-input", type: "text", maxlength: "600", "aria-label": "Ask for a revision", placeholder: "Ask Henad to revise… (select text to change just that part)" });
    refs.send = el("button", { type: "button", class: "canvas-send", "aria-label": "Send revision request", text: "↑" });
    refs.selNote = el("span", { class: "canvas-selnote" });
    refs.ask.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void revise(refs.ask.value);
      }
    });
    refs.send.addEventListener("click", () => void revise(refs.ask.value));
    const askRow = el("div", { class: "canvas-ask" }, [el("div", { class: "canvas-hosts", role: "radiogroup", "aria-label": "Who revises" }, [refs.hostHenad, refs.hostNous]), refs.ask, refs.send]);
    const foot = el("div", { class: "canvas-foot" }, [refs.quick, refs.selNote, askRow]);
    panel.append(head, tools, bodyWrap, foot);

    refs.editor.addEventListener("input", () => {
      if (!state.canvas) return;
      state.canvas.content = refs.editor.value;
      scheduleSave();
    });
    const trackSelection = () => {
      const { selectionStart, selectionEnd, value } = refs.editor;
      state.selection = selectionEnd > selectionStart ? value.slice(selectionStart, selectionEnd) : "";
      refs.selNote.textContent = state.selection.trim() ? "Revising your selection (" + state.selection.length + " characters)" : "";
    };
    refs.editor.addEventListener("select", trackSelection);
    refs.editor.addEventListener("keyup", trackSelection);
    refs.editor.addEventListener("mouseup", trackSelection);
    refs.editor.addEventListener("touchend", () => setTimeout(trackSelection, 50));
    refs.title.addEventListener("input", () => {
      if (!state.canvas) return;
      state.canvas.title = refs.title.value;
      scheduleSave();
    });
    refs.kind.addEventListener("change", () => {
      if (!state.canvas) return;
      state.canvas.kind = refs.kind.value === "code" ? "code" : "doc";
      applyKind();
      scheduleSave();
    });
    refs.lang.addEventListener("input", () => {
      if (!state.canvas) return;
      state.canvas.language = refs.lang.value.toLowerCase();
      scheduleSave();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && panel && !panel.hidden && !document.querySelector("dialog[open]")) closePanel();
    });
    document.body.append(panel);
    return panel;
  }

  function setHost(host) {
    state.host = host === "nous" ? "nous" : "henad";
    refs.hostHenad.setAttribute("aria-checked", state.host === "henad" ? "true" : "false");
    refs.hostNous.setAttribute("aria-checked", state.host === "nous" ? "true" : "false");
    refs.ask.placeholder = "Ask " + (state.host === "nous" ? "Nous" : "Henad") + " to revise… (select text to change just that part)";
    panel.dataset.host = state.host;
  }

  function applyKind() {
    const code = state.canvas && state.canvas.kind === "code";
    panel.classList.toggle("is-code", Boolean(code));
    refs.lang.hidden = !code;
    refs.previewBtn.hidden = Boolean(code);
    if (code && state.preview) togglePreview();
    refs.editor.spellcheck = !code;
    const quick = code
      ? ["Fix bugs", "Add comments", "Explain in comments", "Make it simpler", "Add error handling"]
      : ["Shorter", "Clearer", "More formal", "Friendlier", "Fix grammar", "Add a summary"];
    refs.quick.replaceChildren();
    for (const label of quick) {
      const b = F().el("button", { type: "button", class: "canvas-chip", text: label });
      b.addEventListener("click", () => void revise(label));
      refs.quick.append(b);
    }
  }

  function render() {
    const canvas = state.canvas;
    refs.title.value = canvas.title || "";
    refs.kind.value = canvas.kind === "code" ? "code" : "doc";
    refs.lang.value = canvas.language || "";
    refs.editor.value = canvas.content || "";
    applyKind();
    if (state.preview) renderPreview();
    refs.undo.disabled = !(state.versions.length > 1);
    refs.status.textContent = canvas.id ? "Saved" : state.signedIn ? "" : "Not saved — sign in to keep it";
  }

  function renderPreview() {
    refs.preview.replaceChildren();
    const studio = S();
    if (studio) studio.renderMarkdown(refs.preview, refs.editor.value, []);
    else refs.preview.textContent = refs.editor.value;
  }

  function togglePreview() {
    state.preview = !state.preview;
    refs.preview.hidden = !state.preview;
    refs.editor.hidden = state.preview;
    refs.previewBtn.textContent = state.preview ? "Edit" : "Preview";
    if (state.preview) renderPreview();
  }

  function showPanel() {
    build();
    panel.hidden = false;
    document.body.classList.add("canvas-open");
    if (window.henadChat && window.henadChat.closePlusMenu) window.henadChat.closePlusMenu();
  }

  function closePanel() {
    if (!panel) return;
    void flushSave();
    panel.hidden = true;
    document.body.classList.remove("canvas-open");
  }

  /* ------------------------------------------------------- saving */

  function scheduleSave() {
    state.dirty = true;
    refs.status.textContent = "Editing…";
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => void flushSave(), 1200);
  }

  async function flushSave() {
    clearTimeout(state.saveTimer);
    if (!state.dirty || !state.canvas) return;
    state.dirty = false;
    const canvas = state.canvas;
    if (!(await signedIn())) {
      try {
        sessionStorage.setItem(LOCAL_KEY, JSON.stringify({ title: canvas.title, kind: canvas.kind, language: canvas.language, content: canvas.content }));
      } catch {
        // Private mode: nothing to keep.
      }
      refs.status.textContent = "Kept in this tab — sign in to save";
      return;
    }
    try {
      const payload = { title: canvas.title, kind: canvas.kind, language: canvas.language, content: canvas.content };
      const data = canvas.id
        ? await F().api("/agent/canvases/" + canvas.id, { method: "PUT", body: payload })
        : await F().api("/agent/canvases", { method: "POST", body: payload });
      if (!canvas.id && data.canvas) {
        canvas.id = data.canvas.id;
        canvas.title = data.canvas.title;
        refs.title.value = canvas.title;
      }
      refs.status.textContent = "Saved";
      void refreshVersions();
    } catch (error) {
      state.dirty = true;
      refs.status.textContent = (error && error.message) || "Couldn't save — will retry";
    }
  }

  async function refreshVersions() {
    if (!state.canvas || !state.canvas.id) return;
    try {
      const data = await F().api("/agent/canvases/" + state.canvas.id);
      state.versions = Array.isArray(data.versions) ? data.versions : [];
      refs.undo.disabled = !(state.versions.length > 1);
    } catch {
      // Versions are a nicety.
    }
  }

  /* ------------------------------------------------------- actions */

  async function copyAll() {
    const studio = S();
    if (studio) await studio.copyText(refs.editor.value);
    else {
      try {
        await navigator.clipboard.writeText(refs.editor.value);
      } catch {
        // ignore
      }
    }
  }

  function downloadAll() {
    const canvas = state.canvas || { title: "canvas", kind: "doc" };
    const studio = S();
    const name = (studio ? studio.slug(canvas.title) : "canvas") + extFor(canvas);
    if (studio) studio.downloadText(name, refs.editor.value, canvas.kind === "code" ? "text/plain" : "text/markdown");
  }

  async function undo() {
    if (!state.canvas) return;
    if (!state.canvas.id || state.versions.length < 2) {
      F().toast("Nothing to undo yet.");
      return;
    }
    await flushSave();
    const previous = state.versions[1];
    try {
      const data = await F().api("/agent/canvases/" + state.canvas.id + "/restore", { method: "POST", body: { version_id: previous.id } });
      state.canvas = data.canvas;
      state.versions = data.versions || [];
      render();
      F().toast("Undone.");
    } catch (error) {
      F().toast((error && error.message) || "Couldn't undo.");
    }
  }

  async function revise(instructionRaw) {
    const instruction = String(instructionRaw || "").trim();
    if (!instruction || state.busy || !state.canvas) return;
    if (!(await signedIn())) {
      F().toast("Asking Henad or Nous to revise needs a free account. You can still edit, copy and download.");
      return;
    }
    if (!refs.editor.value.trim()) {
      F().toast("Write or paste something first.");
      return;
    }
    state.dirty = true;
    await flushSave();
    if (!state.canvas.id) return;
    state.busy = true;
    panel.classList.add("is-busy");
    refs.send.disabled = true;
    const who = state.host === "nous" ? "Nous" : "Henad";
    refs.status.textContent = who + " is revising…";
    try {
      const data = await F().api("/agent/canvases/" + state.canvas.id + "/revise", {
        method: "POST",
        body: { instruction, selection: state.selection, host: state.host },
      });
      state.canvas = data.canvas;
      state.versions = data.versions || state.versions;
      state.selection = "";
      refs.selNote.textContent = "";
      refs.ask.value = "";
      render();
      refs.status.textContent = who + " revised " + (data.partial ? "your selection" : "it") + " · Undo to go back";
    } catch (error) {
      refs.status.textContent = "";
      F().toast((error && error.message) || "That revision didn't come through.");
    } finally {
      state.busy = false;
      panel.classList.remove("is-busy");
      refs.send.disabled = false;
    }
  }

  /* ------------------------------------------------------- open */

  async function openWith(seed) {
    showPanel();
    await flushSave();
    state.canvas = {
      title: (seed && seed.title) || "",
      kind: seed && seed.kind === "code" ? "code" : "doc",
      language: (seed && seed.language) || "",
      content: (seed && seed.content) || "",
    };
    state.versions = [];
    state.selection = "";
    if (state.preview) togglePreview();
    render();
    refs.editor.focus();
    if (state.canvas.content && (await signedIn())) {
      state.dirty = true;
      await flushSave();
    } else if (!(await signedIn())) {
      refs.status.textContent = "Not saved — sign in to keep it";
    }
  }

  async function open(id) {
    showPanel();
    await flushSave();
    try {
      const data = await F().api("/agent/canvases/" + encodeURIComponent(id));
      state.canvas = data.canvas;
      state.versions = data.versions || [];
      state.selection = "";
      if (state.preview) togglePreview();
      render();
    } catch (error) {
      F().toast((error && error.message) || "Couldn't open that canvas.");
    }
  }

  async function openList() {
    const features = F();
    const { dialog, body } = features.makeDialog("canvas-dialog", "Canvas");
    const el = features.el;
    const newDoc = el("button", { type: "button", class: "btn feature-primary", text: "New doc" });
    const newCode = el("button", { type: "button", class: "btn secondary", text: "New code" });
    newDoc.addEventListener("click", () => {
      dialog.close();
      void openWith({ kind: "doc" });
    });
    newCode.addEventListener("click", () => {
      dialog.close();
      void openWith({ kind: "code" });
    });
    body.append(
      el("p", { class: "feature-note", text: "Write documents or code side by side with the chat. Select a part and ask Henad or Nous to revise just that, or the whole thing." }),
      el("div", { class: "feature-actions" }, [newDoc, newCode]),
    );
    const list = el("ul", { class: "feature-list" });
    body.append(el("section", { class: "feature-section" }, [el("h3", { text: "Your canvases" }), list]));
    if (!(await signedIn())) {
      let draft = null;
      try {
        draft = JSON.parse(sessionStorage.getItem(LOCAL_KEY) || "null");
      } catch {
        draft = null;
      }
      if (draft && draft.content) {
        const resume = el("button", { type: "button", class: "feature-link", text: (draft.title || "Draft") + " (this tab)" });
        resume.addEventListener("click", () => {
          dialog.close();
          void openWith(draft);
        });
        list.append(el("li", null, [resume]));
      }
      list.append(el("li", { class: "feature-empty", text: "Sign in to save canvases and ask Henad or Nous to revise them." }));
      return;
    }
    try {
      const data = await features.api("/agent/canvases");
      const items = Array.isArray(data.canvases) ? data.canvases : [];
      if (!items.length) list.append(el("li", { class: "feature-empty", text: "No canvases yet." }));
      for (const item of items) {
        const openBtn = el("button", { type: "button", class: "feature-link", text: (item.kind === "code" ? "‹/› " : "📄 ") + item.title });
        openBtn.addEventListener("click", () => {
          dialog.close();
          void open(item.id);
        });
        const del = el("button", { type: "button", class: "feature-icon-btn", "aria-label": "Delete " + item.title, title: "Delete", text: "🗑" });
        del.addEventListener("click", async () => {
          if (!window.confirm("Delete “" + item.title + "”? This can't be undone.")) return;
          try {
            await features.api("/agent/canvases/" + item.id, { method: "DELETE" });
            del.closest("li").remove();
            if (state.canvas && state.canvas.id === item.id) {
              state.canvas = null;
              closePanel();
            }
          } catch (error) {
            features.toast((error && error.message) || "Couldn't delete it.");
          }
        });
        list.append(el("li", null, [openBtn, el("span", { class: "feature-muted", text: (item.updated_at || "").slice(0, 10) }), del]));
      }
    } catch {
      list.append(el("li", { class: "feature-empty", text: "Couldn't load your canvases." }));
    }
  }

  /* ------------------------------------------------------- chat hooks */

  function looksLikeCode(text) {
    const fence = /\x60{3}([a-z0-9+#.-]*)\n([\s\S]*?)\x60{3}/i.exec(text);
    return fence ? { language: fence[1].toLowerCase(), content: fence[2].replace(/\n$/, "") } : null;
  }

  function decorateReplies(root) {
    const scope = root || document;
    for (const actions of scope.querySelectorAll(".message.assistant .message-actions, .host-card .message-actions")) {
      if (actions.querySelector(".canvas-open-chip")) continue;
      const owner = actions.parentElement;
      const bubble = owner ? owner.querySelector(".bubble") : null;
      if (!bubble || owner.classList.contains("has-research")) continue;
      const text = (bubble.innerText || bubble.textContent || "").trim();
      if (text.length < 280 && !looksLikeCode(text)) continue;
      const chip = F().el("button", { type: "button", class: "tool-used-chip canvas-open-chip", title: "Open this reply in Canvas", text: "Open in Canvas" });
      chip.addEventListener("click", () => {
        const code = looksLikeCode(text);
        if (code) void openWith({ kind: "code", language: code.language, content: code.content, title: "" });
        else void openWith({ kind: "doc", content: text, title: "" });
      });
      actions.append(chip);
    }
  }

  function boot() {
    const features = F();
    if (!features) return;
    features.addPlusItem({ id: "plus-canvas", icon: "📝", label: "Canvas", hint: "Write docs or code side by side", order: 60, onClick: () => void openList() });
    const log = document.getElementById("chat-log");
    if (log && "MutationObserver" in window) {
      let queued = false;
      new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          decorateReplies(log);
        });
      }).observe(log, { childList: true, subtree: true });
    }
  }

  window.henadCanvas = { open, openWith, openList, close: closePanel };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
