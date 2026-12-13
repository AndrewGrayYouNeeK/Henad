/* Henad ChatGPT-style features, part 1: Projects, chat search, custom
 * instructions and a memory manager. Everything is per signed-in account
 * (the Worker filters every row by the caller's scope). Entry points live in
 * the composer's + menu and the sidebar; app.js exposes window.henadChat.
 */
(function () {
  "use strict";

  const ACTIVE_KEY = "henad.activeProject";
  const state = {
    signedIn: null,
    projects: [],
    activeProjectId: null,
    extras: [],
    searchTimer: 0,
    searchSeq: 0,
  };

  function chat() {
    return window.henadChat || null;
  }

  /* ------------------------------------------------------------ helpers */

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === "class") node.className = value;
        else if (key === "text") node.textContent = value;
        else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? "" : String(value));
      }
    }
    for (const child of [].concat(children || [])) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  async function api(url, options) {
    const opts = Object.assign({}, options || {});
    if (opts.body && typeof opts.body !== "string") opts.body = JSON.stringify(opts.body);
    opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    const bridge = chat();
    if (bridge && bridge.fetchJson) return bridge.fetchJson(url, opts);
    const response = await fetch(url, Object.assign({ credentials: "same-origin" }, opts));
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error((data && (data.error || data.text)) || "Request failed");
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function errorText(error, fallback) {
    return (error && error.message) || fallback || "Something went wrong. Try again.";
  }

  function toast(text) {
    let host = document.getElementById("feature-toast");
    if (!host) {
      host = el("div", { id: "feature-toast", class: "feature-toast", role: "status", "aria-live": "polite" });
      document.body.append(host);
    }
    host.textContent = text;
    host.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
      host.hidden = true;
    }, 3200);
  }

  /** A native <dialog> with a header and a close button; returns { dialog, body }. */
  function makeDialog(id, title) {
    let dialog = document.getElementById(id);
    if (dialog) dialog.remove();
    dialog = el("dialog", { id, class: "feature-dialog", "aria-labelledby": id + "-title" });
    const close = el("button", { type: "button", class: "feature-dialog-close", "aria-label": "Close", text: "✕" });
    close.addEventListener("click", () => dialog.close());
    const head = el("div", { class: "feature-dialog-head" }, [el("h2", { id: id + "-title", text: title }), close]);
    const body = el("div", { class: "feature-dialog-body" });
    dialog.append(head, body);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    return { dialog, body };
  }

  function signupNote(text) {
    return el("p", { class: "feature-note", text: text || "Create a free account to use this. Text chat stays free." });
  }

  async function ensureSignedIn() {
    if (state.signedIn !== null) return state.signedIn;
    try {
      const data = await api("/agent/instructions");
      state.signedIn = Boolean(data && data.signed_in);
    } catch {
      state.signedIn = false;
    }
    return state.signedIn;
  }

  /* ---------------------------------------------------------- + menu */

  function plusSection() {
    let section = document.getElementById("plus-features");
    if (section) return section;
    const menu = document.getElementById("plus-menu");
    if (!menu) return null;
    section = el("div", { id: "plus-features", class: "plus-features", role: "group", "aria-label": "Create and organize" });
    const label = document.getElementById("tools-menu-label");
    if (label) menu.insertBefore(section, label);
    else menu.append(section);
    return section;
  }

  /** Add one + menu entry. Other feature modules (images, research, Canvas) use this too. */
  function addPlusItem(item) {
    const section = plusSection();
    if (!section || document.getElementById(item.id)) return null;
    const button = el(
      "button",
      { id: item.id, type: "button", class: "plus-feature-item", role: "menuitem", "aria-pressed": item.toggle ? "false" : null },
      [
        el("span", { class: "plus-feature-icon", "aria-hidden": "true", text: item.icon || "•" }),
        el("span", { class: "plus-feature-text" }, [el("strong", { text: item.label }), el("span", { text: item.hint || "" })]),
      ]
    );
    button.addEventListener("click", (event) => {
      event.preventDefault();
      if (!item.keepOpen && chat() && chat().closePlusMenu) chat().closePlusMenu();
      item.onClick(button);
    });
    const order = Number(item.order || 50);
    button.dataset.order = String(order);
    const after = [...section.children].find((node) => Number(node.dataset.order || 50) > order);
    section.insertBefore(button, after || null);
    return button;
  }

  function registerExtras(fn) {
    if (typeof fn === "function") state.extras.push(fn);
  }

  function chatExtras() {
    const out = {};
    const bridge = chat();
    const threadId = bridge && bridge.currentThreadId ? bridge.currentThreadId() : null;
    if (state.activeProjectId && !threadId) out.project_id = state.activeProjectId;
    for (const fn of state.extras) {
      try {
        Object.assign(out, fn() || {});
      } catch {
        // One feature's extras never block a message.
      }
    }
    return out;
  }

  /* ---------------------------------------------------------- projects */

  function projectById(id) {
    return state.projects.find((project) => project.id === id) || null;
  }

  function setActiveProject(id) {
    state.activeProjectId = id || null;
    try {
      if (state.activeProjectId) sessionStorage.setItem(ACTIVE_KEY, state.activeProjectId);
      else sessionStorage.removeItem(ACTIVE_KEY);
    } catch {
      // Storage blocked: the chip still works for this page.
    }
    renderProjectChip();
    renderProjectList();
  }

  async function loadProjects() {
    if (!(await ensureSignedIn())) {
      state.projects = [];
      renderProjectList();
      return [];
    }
    try {
      const data = await api("/agent/projects");
      state.projects = Array.isArray(data.projects) ? data.projects : [];
    } catch {
      state.projects = [];
    }
    renderProjectList();
    renderProjectChip();
    return state.projects;
  }

  function projectBlock() {
    let block = document.getElementById("projects-block");
    if (block) return block;
    const history = document.querySelector(".history-block");
    if (!history || !history.parentNode) return null;
    const add = el("button", { type: "button", class: "projects-add", "aria-label": "New project", title: "New project", text: "＋" });
    add.addEventListener("click", () => void createProjectFlow());
    block = el("div", { id: "projects-block", class: "projects-block", "aria-label": "Projects" }, [
      el("div", { class: "projects-head" }, [el("p", { class: "sidebar-section-label", text: "Projects" }), add]),
      el("div", { id: "projects-list", class: "projects-list" }),
    ]);
    history.parentNode.insertBefore(block, history);
    return block;
  }

  function renderProjectList() {
    const block = projectBlock();
    if (!block) return;
    const list = block.querySelector("#projects-list");
    list.replaceChildren();
    if (state.signedIn === false) {
      list.append(el("p", { class: "hint history-empty", text: "Sign in to group chats into projects." }));
      return;
    }
    if (!state.projects.length) {
      list.append(el("p", { class: "hint history-empty", text: "No projects yet. Use ＋ to make one." }));
      return;
    }
    for (const project of state.projects) {
      const item = el(
        "button",
        {
          type: "button",
          class: "project-item",
          "aria-current": project.id === state.activeProjectId ? "true" : null,
          title: project.name,
        },
        [
          el("span", { class: "project-item-icon", "aria-hidden": "true", text: "📁" }),
          el("span", { class: "project-item-name", text: project.name }),
          el("span", { class: "project-item-count", text: String(project.chat_count || 0) }),
        ]
      );
      item.addEventListener("click", () => void openProjectDialog(project.id));
      list.append(item);
    }
  }

  function renderProjectChip() {
    const input = document.getElementById("chat-input");
    const form = input ? input.closest("form") : null;
    if (!form) return;
    let chip = document.getElementById("project-chip");
    const project = projectById(state.activeProjectId);
    if (!project) {
      if (chip) chip.hidden = true;
      return;
    }
    if (!chip) {
      chip = el("div", { id: "project-chip", class: "project-chip" });
      form.insertBefore(chip, form.firstChild);
    }
    chip.hidden = false;
    const leave = el("button", { type: "button", class: "project-chip-x", "aria-label": "Leave project", title: "New chats won't go in this project", text: "✕" });
    leave.addEventListener("click", () => setActiveProject(null));
    const open = el("button", { type: "button", class: "project-chip-name", text: "📁 " + project.name });
    open.addEventListener("click", () => void openProjectDialog(project.id));
    chip.replaceChildren(open, leave);
  }

  async function createProjectFlow() {
    if (!(await ensureSignedIn())) {
      const { body } = makeDialog("project-dialog", "Projects");
      body.append(signupNote("Create a free account to group chats into projects with their own instructions and files."));
      return;
    }
    const { dialog, body } = makeDialog("project-dialog", "New project");
    const name = el("input", { type: "text", maxlength: "60", placeholder: "Project name", "aria-label": "Project name", class: "feature-input" });
    const instructions = el("textarea", {
      rows: "4",
      maxlength: "1500",
      placeholder: "Instructions for every chat in this project (optional). Example: I'm writing a fantasy novel; keep feedback specific.",
      "aria-label": "Project instructions",
      class: "feature-textarea",
    });
    const status = el("p", { class: "feature-status", role: "status" });
    const save = el("button", { type: "submit", class: "btn feature-primary", text: "Create project" });
    const form = el("form", { class: "feature-form" }, [name, instructions, status, el("div", { class: "feature-actions" }, [save])]);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const data = await api("/agent/projects", { method: "POST", body: { name: name.value, instructions: instructions.value } });
        await loadProjects();
        dialog.close();
        if (data && data.project) void openProjectDialog(data.project.id);
      } catch (error) {
        status.textContent = errorText(error, "Could not create that project.");
        save.disabled = false;
      }
    });
    body.append(form);
    name.focus();
  }

  function readTextFile(file) {
    return new Promise((resolve, reject) => {
      if (file.size > 48 * 1024) {
        reject(new Error("That file is too big for a project. Keep it under about 12,000 characters."));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Couldn't read that file."));
      reader.readAsText(file);
    });
  }

  async function openProjectDialog(projectId) {
    const { dialog, body } = makeDialog("project-dialog", "Project");
    body.append(el("p", { class: "feature-status", text: "Loading…" }));
    let data;
    try {
      data = await api("/agent/projects/" + encodeURIComponent(projectId));
    } catch (error) {
      body.replaceChildren(el("p", { class: "feature-status", text: errorText(error, "Could not open that project.") }));
      return;
    }
    const project = data.project;
    const title = dialog.querySelector("h2");
    if (title) title.textContent = project.name;
    body.replaceChildren();

    const start = el("button", { type: "button", class: "btn feature-primary", text: "＋ New chat in this project" });
    start.addEventListener("click", () => {
      dialog.close();
      const bridge = chat();
      if (bridge && bridge.startNewChat) bridge.startNewChat();
      setActiveProject(project.id);
    });
    body.append(el("div", { class: "feature-actions feature-actions-top" }, [start]));

    // Settings
    const name = el("input", { type: "text", maxlength: "60", value: project.name, "aria-label": "Project name", class: "feature-input" });
    const instructions = el("textarea", { rows: "4", maxlength: "1500", "aria-label": "Project instructions", class: "feature-textarea", placeholder: "Instructions for every chat in this project" });
    instructions.value = project.instructions || "";
    const status = el("p", { class: "feature-status", role: "status" });
    const save = el("button", { type: "button", class: "btn secondary btn-small", text: "Save" });
    save.addEventListener("click", async () => {
      try {
        await api("/agent/projects/" + encodeURIComponent(project.id), { method: "PUT", body: { name: name.value, instructions: instructions.value } });
        status.textContent = "Saved.";
        if (title) title.textContent = name.value.trim() || project.name;
        void loadProjects();
      } catch (error) {
        status.textContent = errorText(error, "Could not save.");
      }
    });
    body.append(
      el("section", { class: "feature-section" }, [
        el("h3", { text: "Name and instructions" }),
        el("p", { class: "feature-note", text: "Henad and Nous follow these in every chat in this project. They never override safety rules." }),
        name,
        instructions,
        el("div", { class: "feature-actions" }, [save]),
        status,
      ])
    );

    // Files
    const fileList = el("ul", { class: "feature-list" });
    const fileStatus = el("p", { class: "feature-status", role: "status" });
    const renderFiles = (files) => {
      fileList.replaceChildren();
      if (!files.length) fileList.append(el("li", { class: "feature-empty", text: "No files yet. Add notes, code, CSV or Markdown (text only, up to 5)." }));
      for (const file of files) {
        const remove = el("button", { type: "button", class: "btn secondary btn-small", text: "Remove" });
        remove.addEventListener("click", async () => {
          try {
            await api("/agent/projects/" + encodeURIComponent(project.id) + "/files/" + encodeURIComponent(file.id), { method: "DELETE" });
            renderFiles(files.filter((row) => row.id !== file.id));
            void loadProjects();
          } catch (error) {
            fileStatus.textContent = errorText(error, "Could not remove that file.");
          }
        });
        fileList.append(el("li", null, [el("span", { class: "feature-li-main", text: file.name + " · " + Number(file.chars || 0).toLocaleString() + " chars" }), remove]));
      }
    };
    let files = Array.isArray(data.files) ? data.files : [];
    renderFiles(files);
    const picker = el("input", { type: "file", accept: ".txt,.md,.markdown,.csv,.json,.js,.ts,.py,.html,.css,.yaml,.yml,.xml,.sql,.sh,text/*", hidden: true });
    const addFile = async (fileName, content) => {
      try {
        const res = await api("/agent/projects/" + encodeURIComponent(project.id) + "/files", { method: "POST", body: { name: fileName, content } });
        files = files.concat(res.file);
        renderFiles(files);
        fileStatus.textContent = "Added " + res.file.name + ".";
        void loadProjects();
      } catch (error) {
        fileStatus.textContent = errorText(error, "Could not add that file.");
      }
    };
    picker.addEventListener("change", async () => {
      const file = picker.files && picker.files[0];
      picker.value = "";
      if (!file) return;
      try {
        await addFile(file.name, await readTextFile(file));
      } catch (error) {
        fileStatus.textContent = errorText(error);
      }
    });
    const upload = el("button", { type: "button", class: "btn secondary btn-small", text: "Upload text file" });
    upload.addEventListener("click", () => picker.click());
    const paste = el("button", { type: "button", class: "btn secondary btn-small", text: "Paste text" });
    paste.addEventListener("click", () => {
      const pasteName = el("input", { type: "text", maxlength: "80", placeholder: "File name (e.g. notes.md)", class: "feature-input", "aria-label": "File name" });
      const pasteBody = el("textarea", { rows: "6", maxlength: "12000", placeholder: "Paste text here", class: "feature-textarea", "aria-label": "File text" });
      const addBtn = el("button", { type: "button", class: "btn secondary btn-small", text: "Add" });
      const box = el("div", { class: "feature-paste" }, [pasteName, pasteBody, addBtn]);
      addBtn.addEventListener("click", async () => {
        await addFile(pasteName.value || "Notes", pasteBody.value);
        box.remove();
      });
      paste.after(box);
    });
    body.append(
      el("section", { class: "feature-section" }, [
        el("h3", { text: "Project files" }),
        el("p", { class: "feature-note", text: "Both hosts can read these in this project's chats." }),
        fileList,
        el("div", { class: "feature-actions" }, [upload, paste, picker]),
        fileStatus,
      ])
    );

    // Chats
    const chatList = el("ul", { class: "feature-list" });
    const threads = Array.isArray(data.threads) ? data.threads : [];
    if (!threads.length) chatList.append(el("li", { class: "feature-empty", text: "No chats here yet. Start one above, or use ⋯ on a chat in the sidebar to move it here." }));
    for (const thread of threads) {
      const open = el("button", { type: "button", class: "feature-link", text: thread.title || "Chat" });
      open.addEventListener("click", () => {
        dialog.close();
        const bridge = chat();
        if (bridge && bridge.openSavedChat) void bridge.openSavedChat({ id: thread.id, title: thread.title });
      });
      chatList.append(el("li", null, [open]));
    }
    body.append(el("section", { class: "feature-section" }, [el("h3", { text: "Chats" }), chatList]));

    const del = el("button", { type: "button", class: "btn secondary btn-small feature-danger", text: "Delete project" });
    del.addEventListener("click", async () => {
      if (!window.confirm("Delete this project and its files? Its chats stay in your history.")) return;
      try {
        await api("/agent/projects/" + encodeURIComponent(project.id), { method: "DELETE" });
        if (state.activeProjectId === project.id) setActiveProject(null);
        dialog.close();
        await loadProjects();
        toast("Project deleted. Its chats are still in your history.");
      } catch (error) {
        status.textContent = errorText(error, "Could not delete.");
      }
    });
    body.append(el("div", { class: "feature-actions feature-actions-end" }, [del]));
  }

  async function openProjectsHub() {
    await loadProjects();
    if (!state.signedIn) {
      const { body } = makeDialog("project-dialog", "Projects");
      body.append(signupNote("Create a free account to group chats into projects with their own instructions and files."));
      return;
    }
    const { dialog, body } = makeDialog("project-dialog", "Projects");
    const make = el("button", { type: "button", class: "btn feature-primary", text: "＋ New project" });
    make.addEventListener("click", () => {
      dialog.close();
      void createProjectFlow();
    });
    body.append(el("p", { class: "feature-note", text: "Group chats by topic. Each project has its own instructions and files that Henad and Nous use in its chats." }));
    body.append(el("div", { class: "feature-actions feature-actions-top" }, [make]));
    const list = el("ul", { class: "feature-list" });
    if (!state.projects.length) list.append(el("li", { class: "feature-empty", text: "No projects yet." }));
    for (const project of state.projects) {
      const open = el("button", { type: "button", class: "feature-link", text: "📁 " + project.name });
      open.addEventListener("click", () => {
        dialog.close();
        void openProjectDialog(project.id);
      });
      list.append(el("li", null, [open, el("span", { class: "feature-muted", text: (project.chat_count || 0) + " chats · " + (project.file_count || 0) + " files" })]));
    }
    body.append(list);
  }

  /* ------------------------------------------------- sidebar chat rows */

  let historyMenu = null;
  function closeHistoryMenu() {
    if (historyMenu) historyMenu.remove();
    historyMenu = null;
  }

  async function moveThread(threadId, projectId) {
    try {
      await api("/agent/chats/" + encodeURIComponent(threadId), { method: "PUT", body: { project_id: projectId } });
      toast(projectId ? "Moved to " + ((projectById(projectId) || {}).name || "project") + "." : "Removed from project.");
      await loadProjects();
      const bridge = chat();
      if (bridge && bridge.currentThreadId && bridge.currentThreadId() === threadId) setActiveProject(projectId);
    } catch (error) {
      toast(errorText(error, "Could not move that chat."));
    }
  }

  async function openHistoryMenu(anchor, threadId, title) {
    closeHistoryMenu();
    const menu = el("div", { class: "history-menu", role: "menu" });
    historyMenu = menu;
    const signedIn = await ensureSignedIn();
    if (signedIn) {
      await loadProjects();
      menu.append(el("p", { class: "history-menu-label", text: "Move to project" }));
      for (const project of state.projects) {
        const item = el("button", { type: "button", role: "menuitem", class: "history-menu-item", text: "📁 " + project.name });
        item.addEventListener("click", () => {
          closeHistoryMenu();
          void moveThread(threadId, project.id);
        });
        menu.append(item);
      }
      const none = el("button", { type: "button", role: "menuitem", class: "history-menu-item", text: "No project" });
      none.addEventListener("click", () => {
        closeHistoryMenu();
        void moveThread(threadId, null);
      });
      const fresh = el("button", { type: "button", role: "menuitem", class: "history-menu-item", text: "＋ New project…" });
      fresh.addEventListener("click", () => {
        closeHistoryMenu();
        void createProjectFlow();
      });
      menu.append(none, fresh, el("hr"));
      const rename = el("button", { type: "button", role: "menuitem", class: "history-menu-item", text: "Rename" });
      rename.addEventListener("click", async () => {
        closeHistoryMenu();
        const next = window.prompt("Rename chat", title || "");
        if (!next || !next.trim()) return;
        try {
          await api("/agent/chats/" + encodeURIComponent(threadId), { method: "PUT", body: { title: next } });
          const bridge = chat();
          if (bridge && bridge.refreshHistory) await bridge.refreshHistory();
        } catch (error) {
          toast(errorText(error, "Could not rename."));
        }
      });
      menu.append(rename);
    }
    const del = el("button", { type: "button", role: "menuitem", class: "history-menu-item feature-danger", text: "Delete chat" });
    del.addEventListener("click", async () => {
      closeHistoryMenu();
      if (!window.confirm("Delete this chat?")) return;
      try {
        await api("/agent/chats/" + encodeURIComponent(threadId), { method: "DELETE" });
        const bridge = chat();
        if (bridge && bridge.currentThreadId && bridge.currentThreadId() === threadId && bridge.startNewChat) bridge.startNewChat();
        if (bridge && bridge.refreshHistory) await bridge.refreshHistory();
        void loadProjects();
      } catch (error) {
        toast(errorText(error, "Could not delete."));
      }
    });
    menu.append(del);
    document.body.append(menu);
    const rect = anchor.getBoundingClientRect();
    const top = Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8);
    menu.style.top = Math.max(8, top) + "px";
    menu.style.left = Math.max(8, Math.min(rect.left - 160, window.innerWidth - menu.offsetWidth - 8)) + "px";
  }

  document.addEventListener("click", (event) => {
    if (historyMenu && !historyMenu.contains(event.target) && !(event.target.closest && event.target.closest(".history-more"))) {
      closeHistoryMenu();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeHistoryMenu();
  });

  function decorateHistory() {
    const host = document.getElementById("history-groups");
    if (!host) return;
    for (const item of host.querySelectorAll(".history-item[data-thread-id]")) {
      if (item.parentElement && item.parentElement.classList.contains("history-row")) continue;
      const row = el("div", { class: "history-row" });
      item.replaceWith(row);
      const more = el("button", { type: "button", class: "history-more", "aria-label": "Chat options", title: "Move, rename or delete", text: "⋯" });
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        void openHistoryMenu(more, item.dataset.threadId, item.textContent);
      });
      row.append(item, more);
    }
  }

  /* ------------------------------------------------------- server search */

  function renderSearchResults(query, threads) {
    const host = document.getElementById("history-groups");
    if (!host) return;
    host.replaceChildren();
    if (!threads.length) {
      host.append(el("p", { class: "hint history-empty", text: "No chats mention “" + query + "”." }));
      return;
    }
    host.append(el("p", { class: "history-group-label", text: "Search results" }));
    for (const thread of threads) {
      const project = thread.project_id ? projectById(thread.project_id) : null;
      const button = el("button", { type: "button", class: "history-item history-hit", "data-thread-id": thread.id }, [
        el("span", { class: "history-hit-title", text: thread.title || "Chat" }),
        project ? el("span", { class: "history-hit-project", text: "📁 " + project.name }) : null,
        thread.snippet ? el("span", { class: "history-hit-snippet", text: thread.snippet }) : null,
      ]);
      button.addEventListener("click", () => {
        const bridge = chat();
        if (bridge && bridge.openSavedChat) void bridge.openSavedChat({ id: thread.id, title: thread.title });
      });
      host.append(button);
    }
  }

  function wireSearch() {
    const input = document.getElementById("history-search");
    if (!input) return;
    input.placeholder = "Search chats and messages";
    input.addEventListener("input", () => {
      clearTimeout(state.searchTimer);
      const query = input.value.trim();
      if (query.length < 2) return; // app.js already shows the plain list
      state.searchTimer = setTimeout(async () => {
        if (!(await ensureSignedIn())) return; // visitors keep the local title filter
        const seq = ++state.searchSeq;
        try {
          const data = await api("/agent/chats?q=" + encodeURIComponent(query));
          if (seq !== state.searchSeq || input.value.trim() !== query) return;
          renderSearchResults(query, Array.isArray(data.threads) ? data.threads : []);
        } catch {
          // Keep the local title filter on errors.
        }
      }, 250);
    });
  }

  /* ---------------------------------------------- personalize (instructions + memory) */

  async function openPersonalize(tab) {
    const { body } = makeDialog("personalize-dialog", "Personalize");
    if (!(await ensureSignedIn())) {
      body.append(signupNote("Create a free account to set custom instructions and manage what Henad and Nous remember about you."));
      return;
    }
    const tabs = el("div", { class: "feature-tabs", role: "tablist" });
    const panel = el("div", { class: "feature-tabpanel", role: "tabpanel" });
    const tabButtons = {};
    const show = (name) => {
      for (const [key, button] of Object.entries(tabButtons)) button.setAttribute("aria-selected", key === name ? "true" : "false");
      panel.replaceChildren();
      if (name === "memory") void renderMemory(panel);
      else void renderInstructions(panel);
    };
    for (const [key, label] of [["instructions", "Custom instructions"], ["memory", "Memory"]]) {
      const button = el("button", { type: "button", role: "tab", class: "feature-tab", text: label });
      button.addEventListener("click", () => show(key));
      tabButtons[key] = button;
      tabs.append(button);
    }
    body.append(tabs, panel);
    show(tab === "memory" ? "memory" : "instructions");
  }

  function counted(textarea, max) {
    const counter = el("span", { class: "feature-counter" });
    const update = () => {
      counter.textContent = textarea.value.length + " / " + max;
    };
    textarea.addEventListener("input", update);
    update();
    return counter;
  }

  async function renderInstructions(panel) {
    panel.append(el("p", { class: "feature-status", text: "Loading…" }));
    let current = { about: "", style: "", enabled: true };
    try {
      const data = await api("/agent/instructions");
      if (data && data.instructions) current = data.instructions;
    } catch (error) {
      panel.replaceChildren(el("p", { class: "feature-status", text: errorText(error, "Could not load instructions.") }));
      return;
    }
    panel.replaceChildren();
    const about = el("textarea", { rows: "4", maxlength: "1500", class: "feature-textarea", "aria-label": "What should Henad and Nous know about you?", placeholder: "e.g. I'm a nurse in Kentucky, learning Python, and I have a beagle named Baby." });
    about.value = current.about || "";
    const style = el("textarea", { rows: "4", maxlength: "1500", class: "feature-textarea", "aria-label": "How should they reply?", placeholder: "e.g. Short answers first, then details. Use plain words. Show code in Python." });
    style.value = current.style || "";
    const enabled = el("input", { type: "checkbox", id: "instructions-enabled" });
    enabled.checked = current.enabled !== false;
    const status = el("p", { class: "feature-status", role: "status" });
    const save = el("button", { type: "button", class: "btn feature-primary", text: "Save" });
    save.addEventListener("click", async () => {
      try {
        await api("/agent/instructions", { method: "PUT", body: { about: about.value, style: style.value, enabled: enabled.checked } });
        status.textContent = "Saved. New messages use these.";
      } catch (error) {
        status.textContent = errorText(error, "Could not save.");
      }
    });
    const clear = el("button", { type: "button", class: "btn secondary btn-small", text: "Clear" });
    clear.addEventListener("click", async () => {
      try {
        await api("/agent/instructions", { method: "DELETE" });
        about.value = "";
        style.value = "";
        status.textContent = "Cleared.";
      } catch (error) {
        status.textContent = errorText(error, "Could not clear.");
      }
    });
    panel.append(
      el("p", { class: "feature-note", text: "Used in every new chat, only for your account. They shape tone and focus but never change safety rules." }),
      el("label", { class: "feature-label" }, ["What should Henad and Nous know about you?", about]),
      counted(about, 1500),
      el("label", { class: "feature-label" }, ["How should they reply?", style]),
      counted(style, 1500),
      el("label", { class: "feature-check", for: "instructions-enabled" }, [enabled, " Use custom instructions"]),
      el("div", { class: "feature-actions" }, [save, clear]),
      status
    );
  }

  async function renderMemory(panel) {
    panel.append(el("p", { class: "feature-status", text: "Loading…" }));
    let data;
    try {
      data = await api("/agent/memory");
    } catch (error) {
      panel.replaceChildren(el("p", { class: "feature-status", text: errorText(error, "Could not load memory.") }));
      return;
    }
    panel.replaceChildren();
    const status = el("p", { class: "feature-status", role: "status" });
    const toggle = el("input", { type: "checkbox", id: "memory-enabled-toggle" });
    toggle.checked = data.enabled !== false;
    toggle.addEventListener("change", async () => {
      try {
        await api("/agent/memory/settings", { method: "PUT", body: { enabled: toggle.checked } });
        status.textContent = toggle.checked ? "Memory is on." : "Memory is off. Saved facts stay until you delete them.";
      } catch (error) {
        toggle.checked = !toggle.checked;
        status.textContent = errorText(error, "Could not change that.");
      }
    });
    const list = el("ul", { class: "feature-list memory-list-edit" });
    const facts = Array.isArray(data.facts) ? data.facts : [];
    const saveFact = async (key, value) => {
      const res = await api("/agent/memory", { method: "PUT", body: { key, value } });
      return res.fact;
    };
    const renderRow = (fact) => {
      const value = el("input", { type: "text", maxlength: "200", class: "feature-input", value: fact.value, "aria-label": "Memory: " + fact.key });
      const save = el("button", { type: "button", class: "btn secondary btn-small", text: "Save" });
      save.addEventListener("click", async () => {
        try {
          await saveFact(fact.key, value.value);
          status.textContent = "Updated " + fact.key + ".";
        } catch (error) {
          status.textContent = errorText(error, "Could not save.");
        }
      });
      const remove = el("button", { type: "button", class: "btn secondary btn-small feature-danger", text: "Delete" });
      const row = el("li", { class: "memory-row" }, [el("span", { class: "memory-key", text: fact.key.replace(/_/g, " ") }), value, save, remove]);
      remove.addEventListener("click", async () => {
        try {
          await api("/agent/memory/" + encodeURIComponent(fact.key), { method: "DELETE" });
          row.remove();
          status.textContent = "Forgot " + fact.key + ".";
        } catch (error) {
          status.textContent = errorText(error, "Could not delete.");
        }
      });
      return row;
    };
    if (!facts.length) list.append(el("li", { class: "feature-empty", text: "Nothing saved yet. Say “remember that…” in chat, or add one below." }));
    for (const fact of facts) list.append(renderRow(fact));

    const newKey = el("input", { type: "text", maxlength: "40", class: "feature-input", placeholder: "Label (e.g. favorite_team)", "aria-label": "New memory label" });
    const newValue = el("input", { type: "text", maxlength: "200", class: "feature-input", placeholder: "What to remember", "aria-label": "New memory value" });
    const add = el("button", { type: "button", class: "btn secondary btn-small", text: "Add" });
    add.addEventListener("click", async () => {
      try {
        const fact = await saveFact(newKey.value, newValue.value);
        const empty = list.querySelector(".feature-empty");
        if (empty) empty.remove();
        list.append(renderRow(fact));
        newKey.value = "";
        newValue.value = "";
        status.textContent = "Saved.";
      } catch (error) {
        status.textContent = errorText(error, "Use a short label (letters, numbers, underscores) and a value under 200 characters.");
      }
    });
    const clearAll = el("button", { type: "button", class: "btn secondary btn-small feature-danger", text: "Delete all memories" });
    clearAll.addEventListener("click", async () => {
      if (!window.confirm("Delete everything Henad and Nous remember about you?")) return;
      try {
        await api("/agent/memory", { method: "DELETE" });
        list.replaceChildren(el("li", { class: "feature-empty", text: "Memory cleared." }));
      } catch (error) {
        status.textContent = errorText(error, "Could not clear.");
      }
    });
    panel.append(
      el("p", { class: "feature-note", text: "Facts saved for your account only (up to 32). View, edit or delete any of them." }),
      el("label", { class: "feature-check", for: "memory-enabled-toggle" }, [toggle, " Let Henad and Nous remember things about me"]),
      list,
      el("div", { class: "memory-add" }, [newKey, newValue, add]),
      el("div", { class: "feature-actions feature-actions-end" }, [clearAll]),
      status
    );
  }

  /* ---------------------------------------------------------------- boot */

  function boot() {
    try {
      state.activeProjectId = sessionStorage.getItem(ACTIVE_KEY) || null;
    } catch {
      state.activeProjectId = null;
    }
    addPlusItem({ id: "plus-projects", icon: "📁", label: "Projects", hint: "Group chats with their own instructions and files", order: 10, onClick: () => void openProjectsHub() });
    addPlusItem({ id: "plus-personalize", icon: "🧠", label: "Personalize", hint: "Custom instructions and memory", order: 20, onClick: () => void openPersonalize() });
    projectBlock();
    renderProjectList();
    wireSearch();
    const host = document.getElementById("history-groups");
    if (host && "MutationObserver" in window) {
      new MutationObserver(() => decorateHistory()).observe(host, { childList: true });
      decorateHistory();
    }
    document.addEventListener("henad:new-chat", () => setActiveProject(null));
    document.addEventListener("henad:chat-opened", (event) => {
      const detail = (event && event.detail) || {};
      state.activeProjectId = detail.project_id || null;
      renderProjectChip();
      renderProjectList();
    });
    void loadProjects();
  }

  window.henadFeatures = {
    addPlusItem,
    registerExtras,
    chatExtras,
    makeDialog,
    el,
    api,
    toast,
    ensureSignedIn,
    openPersonalize,
    openProjectsHub,
    activeProjectId: () => state.activeProjectId,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
