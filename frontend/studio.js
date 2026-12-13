/* Henad ChatGPT-style features, part 2: Web search toggle, image creation
 * (with your gallery) and Deep research reports with numbered citations.
 * Uses window.henadFeatures (features.js) for the + menu and dialogs and
 * window.henadChat (app.js) to post into the chat.
 */
(function () {
  "use strict";

  const state = { webSearch: false, researching: false };
  const RESEARCH_MARKER = /\[\[research:(rsr_[a-f0-9]{20})\]\]/;

  function F() {
    return window.henadFeatures;
  }
  function chat() {
    return window.henadChat || null;
  }

  /* ------------------------------------------------------- markdown */

  const LINK = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+)\)/;
  const CITE = /\[(\d{1,2})\]/;
  const BOLD = /\*\*([^*\n]{1,200})\*\*/;

  /** Inline: **bold**, [label](https://…) links and [n] citations; no innerHTML. */
  function inline(host, text, sources) {
    let rest = String(text || "");
    while (rest) {
      const hits = [
        ["link", rest.match(LINK)],
        ["cite", rest.match(CITE)],
        ["bold", rest.match(BOLD)],
      ].filter((pair) => pair[1]);
      if (!hits.length) {
        host.append(rest);
        break;
      }
      hits.sort((a, b) => a[1].index - b[1].index);
      const [kind, match] = hits[0];
      if (match.index > 0) host.append(rest.slice(0, match.index));
      if (kind === "link") {
        const a = document.createElement("a");
        a.href = match[2];
        a.textContent = match[1];
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        a.className = "source-link";
        host.append(a);
      } else if (kind === "cite") {
        const n = Number(match[1]);
        const source = (sources || []).find((item) => item.n === n);
        if (source && /^https?:\/\//.test(source.url)) {
          const a = document.createElement("a");
          a.href = source.url;
          a.textContent = String(n);
          a.title = source.title + " — " + source.site;
          a.target = "_blank";
          a.rel = "noopener noreferrer nofollow";
          a.className = "cite-link";
          host.append(a);
        } else {
          host.append(match[0]);
        }
      } else {
        const strong = document.createElement("strong");
        strong.textContent = match[1];
        host.append(strong);
      }
      rest = rest.slice(match.index + match[0].length);
    }
  }

  /** Minimal safe Markdown: headings, bullets, numbered lists, code fences, paragraphs. */
  function renderMarkdown(container, markdown, sources) {
    const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
    let list = null;
    let para = [];
    let code = null;
    const flushPara = () => {
      if (!para.length) return;
      const p = document.createElement("p");
      inline(p, para.join(" "), sources);
      container.append(p);
      para = [];
    };
    const closeList = () => {
      list = null;
    };
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, "");
      if (code) {
        if (/^\s*\x60{3}/.test(line)) {
          container.append(code);
          code = null;
        } else {
          code.firstChild.textContent += (code.firstChild.textContent ? "\n" : "") + raw;
        }
        continue;
      }
      if (/^\s*\x60{3}/.test(line)) {
        flushPara();
        closeList();
        code = document.createElement("pre");
        code.append(document.createElement("code"));
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        flushPara();
        closeList();
        const h = document.createElement("h" + Math.min(6, heading[1].length + 2));
        inline(h, heading[2], sources);
        container.append(h);
        continue;
      }
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const numbered = line.match(/^\s*(\d{1,2})[.)]\s+(.*)$/);
      if (bullet || numbered) {
        flushPara();
        const tag = bullet ? "UL" : "OL";
        if (!list || list.tagName !== tag) {
          list = document.createElement(tag.toLowerCase());
          container.append(list);
        }
        const li = document.createElement("li");
        inline(li, bullet ? bullet[1] : numbered[2], sources);
        list.append(li);
        continue;
      }
      if (!line.trim()) {
        flushPara();
        closeList();
        continue;
      }
      closeList();
      para.push(line.trim());
    }
    if (code) container.append(code);
    flushPara();
    return container;
  }

  function downloadText(name, text, type) {
    const blob = new Blob([text], { type: type || "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function slug(text) {
    return String(text || "henad").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "henad";
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      F().toast("Copied.");
    } catch {
      F().toast("Couldn't copy here. Select the text instead.");
    }
  }

  /* ------------------------------------------------------- web search */

  function chipRow() {
    let row = document.getElementById("feature-chips");
    if (row) return row;
    const input = document.getElementById("chat-input");
    const form = input ? input.closest("form") : null;
    if (!form) return null;
    row = document.createElement("div");
    row.id = "feature-chips";
    row.className = "feature-chip-row";
    row.hidden = true;
    form.insertBefore(row, form.firstChild);
    return row;
  }

  function renderChips() {
    const row = chipRow();
    if (!row) return;
    row.replaceChildren();
    if (state.webSearch) {
      const chip = F().el("button", { type: "button", class: "feature-chip", title: "Web search is on: Henad and Nous look it up and cite sources. Tap to turn off.", text: "🌐 Web search ✕" });
      chip.addEventListener("click", () => setWebSearch(false));
      row.append(chip);
    }
    row.hidden = !row.childElementCount;
  }

  function setWebSearch(on) {
    state.webSearch = Boolean(on);
    const button = document.getElementById("plus-websearch");
    if (button) button.setAttribute("aria-pressed", state.webSearch ? "true" : "false");
    renderChips();
  }

  /* ------------------------------------------------------- images */

  async function openImageDialog() {
    const features = F();
    const { dialog, body } = features.makeDialog("image-dialog", "Create image");
    if (!(await features.ensureSignedIn())) {
      body.append(features.el("p", { class: "feature-note", text: "Making images needs a free account. Create one to try it — text chat stays free." }));
      return;
    }
    const el = features.el;
    const prompt = el("textarea", { rows: "3", maxlength: "500", class: "feature-textarea", placeholder: "Describe the image: a red fox in a spacesuit, floating above Earth", "aria-label": "Image description" });
    const styles = ["None", "Photo", "Illustration", "Watercolor", "3D render", "Pixel art", "Logo", "Anime"];
    let style = "";
    const styleRow = el("div", { class: "style-chips", role: "radiogroup", "aria-label": "Style" });
    for (const name of styles) {
      const chip = el("button", { type: "button", class: "style-chip", role: "radio", "aria-checked": name === "None" ? "true" : "false", text: name });
      chip.addEventListener("click", () => {
        style = name === "None" ? "" : name.toLowerCase();
        for (const other of styleRow.children) other.setAttribute("aria-checked", other === chip ? "true" : "false");
      });
      styleRow.append(chip);
    }
    const limits = el("p", { class: "feature-note" });
    const status = el("p", { class: "feature-status", role: "status" });
    const preview = el("div", { class: "image-preview" });
    const go = el("button", { type: "button", class: "btn feature-primary", text: "Create" });
    const refreshLimits = async () => {
      try {
        const data = await features.api("/agent/images/limits");
        const a = data.allowance || {};
        const m = data.monthly || {};
        limits.textContent = (data.plan_name || "Free") + ": " + Math.max(0, (a.limit || 0) - (a.used || 0)) + " of " + (a.limit || 0) + " left today · " + Math.max(0, (m.limit || 0) - (m.used || 0)) + " left this month. No real people, nothing explicit.";
      } catch {
        limits.textContent = "No real people, nothing explicit.";
      }
    };
    go.addEventListener("click", async () => {
      const text = prompt.value.trim();
      if (text.length < 3) {
        status.textContent = "Describe the image you want.";
        return;
      }
      go.disabled = true;
      status.textContent = "Henad is painting… (a few seconds)";
      preview.replaceChildren();
      try {
        const data = await features.api("/agent/images/generate", { method: "POST", body: { prompt: text, style } });
        if (data.image_id) {
          const img = el("img", { src: "/agent/images/" + data.image_id, alt: text, class: "image-preview-img" });
          const save = el("a", { href: "/agent/images/" + data.image_id, download: "henad-" + data.image_id + ".jpg", class: "btn secondary btn-small", text: "Save" });
          const toChat = el("button", { type: "button", class: "btn secondary btn-small", text: "Put in chat" });
          toChat.addEventListener("click", () => {
            const bridge = chat();
            if (bridge) {
              bridge.showChat();
              bridge.addMessage("user", "🎨 " + text);
              bridge.addReply(data.text || "[[image:" + data.image_id + "]]");
            }
            dialog.close();
          });
          preview.append(img, el("div", { class: "feature-actions" }, [save, toChat]));
          status.textContent = "";
          void loadGallery();
        } else {
          status.textContent = data.text || "That one didn't work.";
        }
      } catch (error) {
        status.textContent = (error && error.message) || "The image didn't come out this time.";
      } finally {
        go.disabled = false;
        void refreshLimits();
      }
    });
    const gallery = el("div", { class: "image-gallery" });
    const loadGallery = async () => {
      try {
        const data = await features.api("/agent/images");
        gallery.replaceChildren();
        const images = Array.isArray(data.images) ? data.images : [];
        if (!images.length) gallery.append(el("p", { class: "feature-note", text: "Your images will show up here (only you can see them)." }));
        for (const image of images.slice(0, 24)) {
          const link = el("a", { href: "/agent/images/" + image.id, target: "_blank", rel: "noopener", title: image.prompt, class: "image-thumb" }, [
            el("img", { src: "/agent/images/" + image.id, alt: image.prompt, loading: "lazy" }),
          ]);
          gallery.append(link);
        }
      } catch {
        gallery.replaceChildren();
      }
    };
    body.append(prompt, styleRow, limits, el("div", { class: "feature-actions" }, [go]), status, preview, el("section", { class: "feature-section" }, [el("h3", { text: "Your images" }), gallery]));
    prompt.focus();
    void refreshLimits();
    void loadGallery();
  }

  /* ------------------------------------------------------- research */

  function reportElement(report) {
    const el = F().el;
    const wrap = el("div", { class: "research-report" });
    renderMarkdown(wrap, report.markdown, report.sources || []);
    const copy = el("button", { type: "button", class: "btn secondary btn-small", text: "Copy" });
    copy.addEventListener("click", () => void copyText(report.markdown));
    const dl = el("button", { type: "button", class: "btn secondary btn-small", text: "Download .md" });
    dl.addEventListener("click", () => downloadText(slug(report.question) + ".md", report.markdown));
    const actions = el("div", { class: "feature-actions research-actions" }, [copy, dl]);
    if (window.henadCanvas && typeof window.henadCanvas.openWith === "function") {
      const toCanvas = el("button", { type: "button", class: "btn secondary btn-small", text: "Open in Canvas" });
      toCanvas.addEventListener("click", () => window.henadCanvas.openWith({ title: report.question, kind: "doc", content: report.markdown }));
      actions.append(toCanvas);
    }
    wrap.append(actions);
    return wrap;
  }

  function showReportInMessage(message, report) {
    const bubble = message && message.querySelector(".bubble");
    if (!bubble) return;
    bubble.replaceChildren(reportElement(report));
    message.dataset.speech = "Here's the research report on " + report.question + ".";
    message.classList.add("has-research");
  }

  async function runResearchFlow(question) {
    const features = F();
    const bridge = chat();
    if (!bridge || state.researching) return;
    state.researching = true;
    bridge.showChat();
    bridge.addMessage("user", "🔎 Deep research: " + question);
    const pending = bridge.addMessage("assistant", "Researching…");
    const bubble = pending.querySelector(".bubble");
    const labels = ["Planning searches", "Searching several angles", "Reading the best sources", "Henad is writing the report", "Nous is double-checking"];
    let i = 0;
    const tick = () => {
      if (bubble) bubble.textContent = "🔎 " + labels[Math.min(i, labels.length - 1)] + "…";
      i += 1;
    };
    tick();
    const timer = setInterval(tick, 4500);
    try {
      const payload = { question };
      const threadId = bridge.currentThreadId();
      if (threadId) payload.thread_id = threadId;
      const projectId = features.activeProjectId ? features.activeProjectId() : null;
      if (projectId && !threadId) payload.project_id = projectId;
      const data = await features.api("/agent/research", { method: "POST", body: payload });
      clearInterval(timer);
      showReportInMessage(pending, data.report);
      if (data.thread_id) bridge.setThreadId(data.thread_id);
      if (bridge.refreshHistory) void bridge.refreshHistory();
    } catch (error) {
      clearInterval(timer);
      if (bubble) bubble.textContent = (error && error.message) || "The research didn't finish. Try again in a moment.";
    } finally {
      state.researching = false;
    }
  }

  async function openResearchDialog() {
    const features = F();
    const { dialog, body } = features.makeDialog("research-dialog", "Deep research");
    if (!(await features.ensureSignedIn())) {
      body.append(features.el("p", { class: "feature-note", text: "Deep research needs a free account. Create one to try it — text chat stays free." }));
      return;
    }
    const el = features.el;
    const input = el("textarea", { rows: "3", maxlength: "300", class: "feature-textarea", placeholder: "What should Henad and Nous research? e.g. What did Project Blue Book conclude, and what was declassified later?", "aria-label": "Research question" });
    const composer = document.getElementById("chat-input");
    if (composer && composer.value.trim()) input.value = composer.value.trim().slice(0, 300);
    const limits = el("p", { class: "feature-note", text: "Searches several angles, reads the best sources, and writes a cited report. Takes about 20–40 seconds." });
    const status = el("p", { class: "feature-status", role: "status" });
    const go = el("button", { type: "button", class: "btn feature-primary", text: "Start research" });
    go.addEventListener("click", () => {
      const question = input.value.replace(/\s+/g, " ").trim();
      if (question.length < 8) {
        status.textContent = "Ask a fuller question (a sentence is best).";
        return;
      }
      dialog.close();
      if (composer && composer.value.trim() === question) composer.value = "";
      void runResearchFlow(question);
    });
    const history = el("ul", { class: "feature-list" });
    body.append(input, limits, el("div", { class: "feature-actions" }, [go]), status, el("section", { class: "feature-section" }, [el("h3", { text: "Your reports" }), history]));
    input.focus();
    try {
      const data = await features.api("/agent/research/limits");
      const a = data.allowance || {};
      limits.textContent += " " + (data.plan_name || "Free") + ": " + Math.max(0, a.daily - a.used_today) + " of " + a.daily + " left today, " + Math.max(0, a.monthly - a.used_month) + " this month.";
    } catch {
      // Limits are informational.
    }
    try {
      const data = await features.api("/agent/research");
      const reports = Array.isArray(data.reports) ? data.reports : [];
      if (!reports.length) history.append(el("li", { class: "feature-empty", text: "No reports yet." }));
      for (const item of reports.slice(0, 15)) {
        const open = el("button", { type: "button", class: "feature-link", text: item.question });
        open.addEventListener("click", async () => {
          dialog.close();
          try {
            const res = await features.api("/agent/research/" + encodeURIComponent(item.id));
            const bridge = chat();
            bridge.showChat();
            const message = bridge.addMessage("assistant", "");
            showReportInMessage(message, res.report);
          } catch (error) {
            features.toast((error && error.message) || "Couldn't open that report.");
          }
        });
        history.append(el("li", null, [open, el("span", { class: "feature-muted", text: (item.created_at || "").slice(0, 10) })]));
      }
    } catch {
      history.append(el("li", { class: "feature-empty", text: "Couldn't load your reports." }));
    }
  }

  /** Saved chats show "[[research:id]]": swap in the full report. */
  function upgradeSavedReports(root) {
    for (const bubble of (root || document).querySelectorAll(".message.assistant .bubble")) {
      const match = (bubble.textContent || "").match(RESEARCH_MARKER);
      if (!match || bubble.dataset.researchLoading) continue;
      bubble.dataset.researchLoading = "1";
      F()
        .api("/agent/research/" + match[1])
        .then((data) => showReportInMessage(bubble.closest(".message"), data.report))
        .catch(() => {
          bubble.textContent = (bubble.textContent || "").replace(RESEARCH_MARKER, "").trim();
        });
    }
  }

  /* ------------------------------------------------------- boot */

  function boot() {
    const features = F();
    if (!features) return;
    features.addPlusItem({ id: "plus-websearch", icon: "🌐", label: "Web search", hint: "Look things up and cite sources", order: 30, toggle: true, onClick: () => setWebSearch(!state.webSearch) });
    features.addPlusItem({ id: "plus-image", icon: "🎨", label: "Create image", hint: "Make a picture from a description", order: 40, onClick: () => void openImageDialog() });
    features.addPlusItem({ id: "plus-research", icon: "🔎", label: "Deep research", hint: "Multi-source report with citations", order: 50, onClick: () => void openResearchDialog() });
    features.registerExtras(() => (state.webSearch ? { web_search: true } : {}));
    const log = document.getElementById("chat-log");
    if (log && "MutationObserver" in window) {
      new MutationObserver(() => upgradeSavedReports(log)).observe(log, { childList: true });
    }
  }

  window.henadStudio = { renderMarkdown, downloadText, copyText, slug, runResearch: runResearchFlow, setWebSearch };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
