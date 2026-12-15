/* Compare both answers + Plus report export.
 * Self-contained: watches the chat log for a finished two-host answer and
 * adds a toolbar. Compare makes at most one cheap text call (the server
 * caches it per account); export is a Henad Plus perk enforced by the
 * server. No voice is used, and no winner is ever declared. */
(function () {
  "use strict";

  const HN_MARK = "/assets/brand/hn-monogram.webp";
  const stateByRoot = new WeakMap();

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function headers() {
    const base = { "Content-Type": "application/json" };
    return typeof authHeaders === "function" ? authHeaders(base) : base;
  }

  async function fetchJson(url, options) {
    const response = await fetch(url, { credentials: "same-origin", ...(options || {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Request failed (${response.status})`);
      error.status = response.status;
      error.upsell = Boolean(data.upsell);
      throw error;
    }
    return data;
  }

  function questionFor(root) {
    let node = root.previousElementSibling;
    while (node) {
      if (node.classList && node.classList.contains("user")) return node.textContent.replace(/\s+/g, " ").trim();
      node = node.previousElementSibling;
    }
    const users = document.querySelectorAll("#chat-log .message.user");
    return users.length ? users[users.length - 1].textContent.replace(/\s+/g, " ").trim() : "Your question";
  }

  function cardText(card) {
    if (!card) return "";
    const bubble = card.querySelector(".bubble") || card;
    let text = bubble.textContent.replace(/\s+/g, " ").trim();
    const final = card.querySelector(".dt-final i");
    if (final && final.textContent.trim()) text += `\n\nFinal position: ${final.textContent.replace(/\s+/g, " ").trim()}`;
    return text;
  }

  function collect(root) {
    const isDual = root.classList.contains("dual-thinking");
    let henad = "";
    let nous = "";
    if (isDual) {
      henad = cardText(root.querySelector(".dt-take.host-henad") || root.querySelector(".host-card.host-henad"));
      nous = cardText(root.querySelector(".dt-take.host-cohost") || root.querySelector(".host-card.host-cohost"));
    } else {
      henad = cardText(root.querySelector(".host-card.host-henad"));
      const nousCards = root.querySelectorAll(".host-card.host-cohost");
      nous = nousCards.length ? cardText(nousCards[nousCards.length - 1]) : "";
    }
    const synthesisNode = root.querySelector(".dt-answer");
    const mode = isDual
      ? (window.henadDual && ["debate", "synthesis", "collaborative"].includes(window.henadDual.mode()) ? window.henadDual.mode() : "debate")
      : "independent";
    return {
      question: questionFor(root),
      henad,
      nous,
      synthesis: synthesisNode ? synthesisNode.textContent.replace(/\s+/g, " ").trim() : "",
      mode,
      isDual,
    };
  }

  /* Reuse the synthesis card's agree/disagree when it is already on screen: no extra call. */
  function synthesisCompare(root) {
    const agree = [];
    const diverge = [];
    for (const box of root.querySelectorAll(".dt-box")) {
      const heading = box.querySelector("h4");
      if (!heading) continue;
      if (heading.textContent.trim() === "They agree") {
        for (const item of box.querySelectorAll("li")) agree.push(item.textContent.replace(/\s+/g, " ").trim());
      }
      if (heading.textContent.trim() === "Still split on") {
        let point = "";
        for (const child of box.children) {
          if (child.classList.contains("dt-point")) point = child.textContent.replace(/\s+/g, " ").trim();
          if (child.classList.contains("dt-split") && point) {
            const sides = child.querySelectorAll(".dt-side");
            diverge.push({
              point,
              henad: sides[0] ? sides[0].textContent.replace(/\s+/g, " ").trim().replace(/^Henad™:\s*/, "") : "",
              nous: sides[1] ? sides[1].textContent.replace(/\s+/g, " ").trim().replace(/^Nous:\s*/, "") : "",
            });
            point = "";
          }
        }
      }
    }
    return agree.length || diverge.length ? { agree, diverge } : null;
  }

  /* Both answers side by side; sentences with no close match in the other answer are highlighted. */
  function sideBySide(answers) {
    if (!answers || !answers.henad || !answers.nous || !window.HenadCompareDiff) return null;
    const marked = window.HenadCompareDiff.markSentences(answers.henad, answers.nous);
    const box = el("div", "cmp-box cmp-sbs");
    box.append(el("h4", "", "Side by side"));
    box.append(el("p", "cmp-legend", "Highlighted sentences have no close match in the other answer. Matching is done on this device by shared key words, so treat it as a reading aid."));
    const grid = el("div", "cmp-sbs-grid");
    for (const [hostId, label, rows] of [["henad", "Henad™", marked.henad], ["cohost", "Nous", marked.nous]]) {
      const col = el("section", "cmp-sbs-col cmp-sbs-" + hostId);
      const head = el("div", "cmp-sbs-head");
      if (typeof hostAvatar === "function") head.append(hostAvatar(hostId));
      head.append(el("b", "", label));
      const differing = rows.filter((row) => row.differs).length;
      head.append(el("span", "cmp-sbs-count", differing ? differing + " differ" : "no differing sentences"));
      col.append(head);
      const body = el("p", "cmp-sbs-text");
      rows.forEach((row, index) => {
        if (index) body.append(document.createTextNode(" "));
        body.append(el("span", row.differs ? "cmp-hl cmp-hl-" + hostId : "cmp-same", row.text));
      });
      col.append(body);
      grid.append(col);
    }
    box.append(grid);
    return box;
  }

  function renderCompare(panel, compare, note, answers) {
    panel.replaceChildren();
    panel.append(el("p", "cmp-note", note || "No winner here — just where they line up, and where they genuinely differ."));
    if (compare.agree && compare.agree.length) {
      const box = el("div", "cmp-box cmp-agree");
      box.append(el("h4", "", "✓ They agree"));
      const list = el("ul");
      for (const item of compare.agree) list.append(el("li", "", item));
      box.append(list);
      panel.append(box);
    }
    if (compare.diverge && compare.diverge.length) {
      const box = el("div", "cmp-box cmp-diverge");
      box.append(el("h4", "", "They diverge"));
      for (const item of compare.diverge) {
        box.append(el("div", "cmp-point", item.point));
        const pair = el("div", "cmp-split");
        const henadSide = el("div", "cmp-side cmp-side-henad");
        henadSide.append(el("b", "", "Henad™: "), document.createTextNode(item.henad || "—"));
        const nousSide = el("div", "cmp-side cmp-side-cohost");
        nousSide.append(el("b", "", "Nous: "), document.createTextNode(item.nous || "—"));
        pair.append(henadSide, nousSide);
        box.append(pair);
      }
      panel.append(box);
    }
    if (!compare.agree?.length && !compare.diverge?.length) {
      panel.append(el("p", "cmp-note", "They do not appear to disagree on anything material here."));
    }
    const sbs = sideBySide(answers);
    if (sbs) panel.append(sbs);
  }

  function download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const link = el("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      if (button) button.textContent = "Copied ✓";
    } catch {
      const area = el("textarea");
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
      if (button) button.textContent = "Copied ✓";
    }
  }

  /* Small dependency-free PDF writer (text only, Helvetica, multi-page). */
  function pdfBlob(title, lines) {
    const wrapped = [];
    for (const raw of lines) {
      const words = String(raw || "").split(/\s+/).filter(Boolean);
      if (!words.length) { wrapped.push(""); continue; }
      let line = "";
      for (const word of words) {
        if ((line + " " + word).trim().length > 88) { wrapped.push(line.trim()); line = word; }
        else line += " " + word;
      }
      if (line.trim()) wrapped.push(line.trim());
    }
    const perPage = 46;
    const pages = [];
    for (let i = 0; i < wrapped.length; i += perPage) pages.push(wrapped.slice(i, i + perPage));
    if (!pages.length) pages.push([""]);
    const escapePdf = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7E]/g, "");
    const objects = [];
    const add = (body) => { objects.push(body); return objects.length; };
    const fontId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const pageIds = [];
    for (const pageLines of pages) {
      const content = ["BT /F1 18 Tf 56 780 Td (" + escapePdf(title) + ") Tj /F1 10.5 Tf 0 -22 Td"]
        .concat(pageLines.map((line) => `(${escapePdf(line)}) Tj 0 -15 Td`))
        .join(" ") + " ET";
      const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      pageIds.push(add(`<< /Type /Page /Parent __PARENT__ /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`));
    }
    const pagesId = add(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
    const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((body, index) => {
      offsets.push(pdf.length);
      pdf += `${index + 1} 0 obj\n${body.replace("__PARENT__", `${pagesId} 0 R`)}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i += 1) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new Blob([pdf], { type: "application/pdf" });
  }

  function reportLines(data) {
    const snapshot = data.snapshot || data;
    const lines = [
      snapshot.question || data.title || "Two hosts, one question",
      `Mode: ${snapshot.mode || ""} · Date: ${(snapshot.created_at || data.created_at || "").slice(0, 10)} · YouNeeK / Henad`,
      "",
      "Henad (amber)",
      snapshot.henad || "",
      "",
      "Nous (rose)",
      snapshot.nous || "",
    ];
    if (snapshot.synthesis) lines.push("", "One answer (synthesis)", snapshot.synthesis);
    const compare = snapshot.compare || {};
    lines.push("", "Where they agree, and where they diverge");
    for (const item of compare.agree || []) lines.push(`Agree: ${item}`);
    for (const item of compare.diverge || []) {
      lines.push("", item.point || "", `Henad: ${item.henad || ""}`, `Nous: ${item.nous || ""}`);
    }
    lines.push("", "No winner is declared. Made with Henad & Nous · YouNeeK · henad.youneek.dev");
    return lines;
  }

  function showReport(data) {
    document.querySelector(".rpt-overlay")?.remove();
    const snapshot = data.snapshot || data;
    const overlay = el("div", "rpt-overlay");
    const card = el("section", "rpt-card");
    const mark = el("img", "rpt-mark");
    mark.src = HN_MARK;
    mark.alt = "Henad HN";
    card.append(mark, el("p", "rpt-brand", "YouNeeK · Henad™ & Nous"));
    card.append(el("h2", "rpt-title", snapshot.question || data.title || "Report"));
    card.append(el("p", "rpt-meta", `${snapshot.mode || ""} · ${(snapshot.created_at || data.created_at || "").slice(0, 10)} · No winner is declared — decide for yourself.`));
    const addSection = (title, text) => {
      if (!text) return;
      card.append(el("h3", "rpt-h rpt-h-plain", title), el("p", "rpt-text", text));
    };
    addSection("Henad™ (amber)", snapshot.henad);
    addSection("Nous (rose)", snapshot.nous);
    addSection("One answer (synthesis)", snapshot.synthesis);
    const compare = snapshot.compare || {};
    if ((compare.agree || []).length) {
      card.append(el("h3", "rpt-h", "✓ They agree"));
      const list = el("ul", "rpt-list");
      for (const item of compare.agree) list.append(el("li", "", item));
      card.append(list);
    }
    for (const item of compare.diverge || []) {
      card.append(el("h3", "rpt-h", item.point || "They diverge"));
      card.append(el("p", "rpt-text rpt-henad", `Henad™: ${item.henad || "—"}`));
      card.append(el("p", "rpt-text rpt-nous", `Nous: ${item.nous || "—"}`));
    }
    const actions = el("div", "cmp-actions");
    const md = snapshot.markdown || reportLines(data).join("\n\n");
    const copyMd = el("button", "cmp-btn", "Copy Markdown");
    copyMd.type = "button";
    copyMd.addEventListener("click", () => copyText(md, copyMd));
    const dlMd = el("button", "cmp-btn", "Download .md");
    dlMd.type = "button";
    dlMd.addEventListener("click", () => download("henad-report.md", new Blob([md], { type: "text/markdown" })));
    const dlPdf = el("button", "cmp-btn", "Download PDF");
    dlPdf.type = "button";
    dlPdf.addEventListener("click", () => download("henad-report.pdf", pdfBlob("Henad & Nous — report", reportLines(data))));
    const close = el("button", "cmp-btn", "Close");
    close.type = "button";
    close.addEventListener("click", () => overlay.remove());
    actions.append(copyMd, dlMd, dlPdf, close);
    card.append(actions);
    overlay.append(card);
    document.body.append(overlay);
  }

  let plusPromise = null;
  function plusState() {
    if (!plusPromise) {
      plusPromise = fetchJson("/voice/status")
        .then((status) => Boolean(status.subscribed || status.owner_unlimited || status.role === "owner"))
        .catch(() => false);
    }
    return plusPromise;
  }

  function attach(root) {
    if (stateByRoot.has(root)) return;
    const data = collect(root);
    if (!data.henad || !data.nous) return;
    const state = { compare: null, busy: false };
    stateByRoot.set(root, state);

    const bar = el("div", "cmp-bar");
    const compareBtn = el("button", "cmp-btn cmp-compare-btn", "Compare both answers");
    compareBtn.type = "button";
    compareBtn.setAttribute("aria-expanded", "false");
    bar.append(compareBtn);

    let exportBtn = null;
    if (data.isDual) {
      exportBtn = el("button", "cmp-btn cmp-export-btn", "Export report · Plus");
      exportBtn.type = "button";
      bar.append(exportBtn);
      plusState().then((isPlus) => {
        if (exportBtn) exportBtn.textContent = isPlus ? "Export report" : "Export report · Plus";
      });
    }
    const panel = el("div", "cmp-panel");
    panel.hidden = true;
    bar.append(panel);
    root.append(bar);

    compareBtn.addEventListener("click", async () => {
      const open = panel.hidden;
      panel.hidden = !open;
      compareBtn.setAttribute("aria-expanded", String(open));
      compareBtn.textContent = open ? "Hide comparison" : "Compare both answers";
      if (!open || state.compare) return;
      const fromSynthesis = synthesisCompare(root);
      if (fromSynthesis) {
        state.compare = fromSynthesis;
        renderCompare(panel, fromSynthesis, "From the synthesis above — no extra call was needed. No winner: just where they line up, and where they differ.", collect(root));
        return;
      }
      panel.replaceChildren(el("p", "cmp-note", "Comparing both answers…"));
      try {
        const fresh = collect(root);
        const result = await fetchJson("/agent/dual/compare", {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ question: fresh.question, henad: fresh.henad, nous: fresh.nous, mode: fresh.mode }),
        });
        state.compare = result.compare;
        renderCompare(panel, result.compare, result.cached ? "Saved comparison — no new call was needed. No winner: just where they line up, and where they differ." : undefined, fresh);
      } catch (error) {
        panel.replaceChildren(el("p", "cmp-note", error.message || "Compare is unavailable right now. Both answers above still stand on their own."));
        // The side-by-side view needs no server call, so it still shows when the
        // summary call fails. Compare stays account-only: never for signed-out visitors.
        if (error.status !== 401 && error.status !== 403) {
          const sbs = sideBySide(collect(root));
          if (sbs) panel.append(sbs);
        }
      }
    });

    if (exportBtn) {
      exportBtn.addEventListener("click", async () => {
        if (state.busy) return;
        state.busy = true;
        panel.hidden = false;
        panel.replaceChildren(el("p", "cmp-note", "Building your report…"));
        try {
          const fresh = collect(root);
          if (!state.compare) {
            state.compare = synthesisCompare(root);
            if (!state.compare) {
              try {
                const result = await fetchJson("/agent/dual/compare", {
                  method: "POST",
                  headers: headers(),
                  body: JSON.stringify({ question: fresh.question, henad: fresh.henad, nous: fresh.nous, mode: fresh.mode }),
                });
                state.compare = result.compare;
              } catch { /* The report still carries both positions in full. */ }
            }
          }
          const result = await fetchJson("/agent/dual/export", {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ ...fresh, compare: state.compare }),
          });
          panel.replaceChildren();
          panel.append(el("p", "cmp-note", "Your report is ready. It keeps both positions, the agreement and divergence summary, and the date — with no winner declared."));
          const actions = el("div", "cmp-actions");
          const dlMd = el("button", "cmp-btn", "Download .md");
          dlMd.type = "button";
          dlMd.addEventListener("click", () => download("henad-report.md", new Blob([result.markdown], { type: "text/markdown" })));
          const dlPdf = el("button", "cmp-btn", "Download PDF");
          dlPdf.type = "button";
          dlPdf.addEventListener("click", () => download("henad-report.pdf", pdfBlob("Henad & Nous — report", result.markdown.split("\n"))));
          const copyLink = el("button", "cmp-btn", "Copy share link");
          copyLink.type = "button";
          const shareUrl = new URL(result.report.share_url, window.location.origin).href;
          copyLink.addEventListener("click", () => copyText(shareUrl, copyLink));
          const openReport = el("button", "cmp-btn", "Open report");
          openReport.type = "button";
          openReport.addEventListener("click", () => showReport({ title: fresh.question, created_at: new Date().toISOString(), snapshot: { kind: "dual_report", question: fresh.question, mode: fresh.mode, henad: fresh.henad, nous: fresh.nous, synthesis: fresh.synthesis, compare: state.compare, markdown: result.markdown, created_at: new Date().toISOString() } }));
          actions.append(dlMd, dlPdf, copyLink, openReport);
          panel.append(actions);
        } catch (error) {
          panel.replaceChildren();
          if (error.upsell || error.status === 402 || error.status === 401) {
            panel.append(el("p", "cmp-note", "Exporting a polished, shareable report is a Henad Plus perk ($9/month). Your text chat stays free — Plus adds voice plus report exports like this one, so you can keep and share what they worked out."));
            const see = el("a", "cmp-btn cmp-upsell-link", "See Henad Plus");
            see.href = "#pricing";
            panel.append(see);
          } else {
            panel.append(el("p", "cmp-note", error.message || "Export is unavailable right now."));
          }
        } finally {
          state.busy = false;
        }
      });
    }
  }

  function scan() {
    const log = document.getElementById("chat-log");
    if (!log) return;
    for (const root of log.querySelectorAll(".message.dual-thinking, .message.duo")) {
      if (root.querySelector(".host-henad") && root.querySelector(".host-cohost")) attach(root);
    }
  }

  function init() {
    scan();
    const log = document.getElementById("chat-log");
    if (log && window.MutationObserver) {
      let queued = false;
      new MutationObserver(() => {
        if (queued) return;
        queued = true;
        window.setTimeout(() => { queued = false; scan(); }, 350);
      }).observe(log, { childList: true, subtree: true });
    }
    const reportId = new URLSearchParams(window.location.search).get("report");
    if (reportId && /^rpt_[a-z0-9]+$/i.test(reportId)) {
      fetchJson(`/agent/reports/${encodeURIComponent(reportId)}`).then((data) => {
        if (data.snapshot && data.snapshot.kind === "dual_report") showReport(data);
      }).catch(() => undefined);
    }
  }

  window.henadCompareExport = { scan, showReport, pdfBlob, collect, synthesisCompare };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
