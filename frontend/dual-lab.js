/* Dual Thinking Phase 3: side-by-side comparison, three-mode framing,
 * sources & evidence, confidence + uncertainty meters, Third Opinion (no
 * winner, ever), live research, investigation, disagreement history,
 * memory sharing controls, host profiles, and the first-visit demo.
 *
 * Self-contained: it reads finished two-host answers from the chat log and
 * talks to the /agent/dual/* endpoints. All server text goes in with
 * textContent only. No engine, model or provider is ever named. */
(function () {
  "use strict";

  const INTRO_KEY = "henadDualIntroSeen";
  const LIVE_KEY = "henadLiveResearch";
  const FALLBACK_PROFILES = [
    {
      id: "henad",
      name: "Henad™",
      color: "amber",
      tagline: "The questioner",
      role: "Questions assumptions, finds the weak spot, and explores other paths.",
      strengths: ["Names the assumption an obvious answer depends on", "Asks what would make it wrong", "Follows second-order effects and offers at least one alternative"],
      watch_for: "Can spend time on edge cases you may not care about.",
      voice: "Laid-back and smooth, like a calm friend who has seen a few things.",
    },
    {
      id: "cohost",
      name: "Nous",
      color: "rose",
      tagline: "The analyst",
      role: "Analyzes the evidence, tests the logic, and builds the practical solution.",
      strengths: ["Sorts what is known from what is likely from what is a guess", "Checks that conclusions actually follow", "Ends on the practical next move"],
      watch_for: "Can make a messy question sound tidier than it is.",
      voice: "Warm, quick and deadpan, the friend who tells you the truth a beat early.",
    },
  ];
  const MODE_FRAME = {
    independent: { label: "Independent", answers: "Two independent answers", note: "Written separately. Neither host saw the other's answer." },
    challenge: { label: "Challenge", answers: "Two independent answers, cross-examined", note: "Locked first takes, then each host challenged the other's reasoning." },
    synthesis: { label: "Synthesis", answers: "One answer, built from two", note: "Both independent takes were combined into one result. Disagreements are kept." },
  };
  const LAB_LABEL = { live_research: "Live research", investigation: "Investigation" };
  const LEVEL_TEXT = { low: "Low", medium: "Medium", high: "High" };
  const SIDES = [
    ["henad", "I side with Henad™"],
    ["nous", "I side with Nous"],
    ["both", "Both, in part"],
    ["neither", "Neither"],
    ["own", "My own answer"],
  ];

  const state = {
    profiles: null,
    liveResearch: false,
    pendingLab: null,
    awaitingLabRoot: null,
    signedIn: null,
  };

  /* ---------------------------------------------------------- helpers */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(label, className, onClick) {
    const node = el("button", className || "dl-btn", label);
    node.type = "button";
    if (onClick) node.addEventListener("click", onClick);
    return node;
  }

  function headers() {
    const base = { "Content-Type": "application/json" };
    return typeof authHeaders === "function" ? authHeaders(base) : base;
  }

  async function api(path, options) {
    const response = await fetch(path, { credentials: "same-origin", headers: headers(), ...(options || {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Something went wrong. Try again.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function features() {
    return window.henadFeatures || null;
  }

  function dialog(id, title) {
    const f = features();
    if (f && f.makeDialog) {
      const made = f.makeDialog(id, title);
      made.dialog.classList.add("dl-dialog");
      return made;
    }
    const overlay = el("div", "dl-overlay");
    overlay.id = id;
    const box = el("div", "dl-dialog-box");
    const head = el("div", "dl-dialog-head");
    head.append(el("h2", "", title), button("✕", "dl-close", () => overlay.remove()));
    const body = el("div", "dl-dialog-body");
    box.append(head, body);
    overlay.append(box);
    document.body.append(overlay);
    return { dialog: overlay, body };
  }

  async function signedIn() {
    if (state.signedIn !== null) return state.signedIn;
    const f = features();
    if (f && f.ensureSignedIn) {
      state.signedIn = Boolean(await f.ensureSignedIn());
      return state.signedIn;
    }
    try {
      const data = await api("/agent/guest/status");
      state.signedIn = Boolean(data.signed_in);
    } catch {
      state.signedIn = false;
    }
    return state.signedIn;
  }

  function accountNote(text) {
    const note = el("p", "dl-note dl-account-note", text || "This needs a free account. Text chat is free (account required).");
    return note;
  }

  async function profiles() {
    if (state.profiles) return state.profiles;
    try {
      const data = await api("/agent/dual/profiles", { method: "GET" });
      state.profiles = Array.isArray(data.hosts) && data.hosts.length === 2 ? data.hosts : FALLBACK_PROFILES;
    } catch {
      state.profiles = FALLBACK_PROFILES;
    }
    return state.profiles;
  }

  function profileFor(list, hostId) {
    return list.find((p) => p.id === hostId) || FALLBACK_PROFILES.find((p) => p.id === hostId);
  }

  function hostLabel(hostId) {
    return hostId === "cohost" || hostId === "nous" ? "Nous" : "Henad™";
  }

  function thinkingMode(raw) {
    const value = String(raw || "").toLowerCase();
    if (value === "debate" || value === "collaborative") return "challenge";
    if (value === "synthesis") return "synthesis";
    return "independent";
  }

  /* ---------------------------------------------------------- reading answers */

  function sourcesIn(card) {
    if (!card) return [];
    const seen = new Set();
    const out = [];
    for (const a of card.querySelectorAll("a[href^='http']")) {
      const url = a.href;
      if (seen.has(url)) continue;
      seen.add(url);
      out.push({ url, title: (a.title || a.textContent || url).replace(/^\d+\s*[·.]\s*/, "").trim().slice(0, 160) });
      if (out.length >= 8) break;
    }
    return out;
  }

  function cardFor(root, hostId) {
    const isDual = root.classList.contains("dual-thinking");
    if (isDual) return root.querySelector(".dt-take.host-" + hostId) || root.querySelector(".host-card.host-" + hostId);
    const cards = root.querySelectorAll(".host-card.host-" + hostId);
    return cards.length ? cards[cards.length - 1] : null;
  }

  function cardText(card) {
    if (!card) return "";
    const bubble = card.querySelector(".bubble") || card;
    const clone = bubble.cloneNode(true);
    for (const junk of clone.querySelectorAll(".source-chips, .sources-line, .backup-note, .dl-frame, .message-actions")) junk.remove();
    return clone.textContent.replace(/\s+/g, " ").trim();
  }

  function collect(root) {
    const shared = window.henadCompareExport && window.henadCompareExport.collect ? window.henadCompareExport.collect(root) : null;
    const henadCard = cardFor(root, "henad");
    const nousCard = cardFor(root, "cohost");
    const synthesisNode = root.querySelector(".dt-answer");
    const engineMode = shared ? shared.mode : root.classList.contains("dual-thinking") ? "debate" : "independent";
    return {
      question: shared ? shared.question : "Your question",
      henad: cardText(henadCard) || (shared ? shared.henad : ""),
      nous: cardText(nousCard) || (shared ? shared.nous : ""),
      synthesis: synthesisNode ? synthesisNode.textContent.replace(/\s+/g, " ").trim() : "",
      engineMode,
      mode: thinkingMode(engineMode),
      lab: root.dataset.lab || "",
      henadSources: sourcesIn(henadCard),
      nousSources: sourcesIn(nousCard),
      henadConfidence: henadCard && henadCard.dataset.confidence ? henadCard.dataset.confidence : null,
      nousConfidence: nousCard && nousCard.dataset.confidence ? nousCard.dataset.confidence : null,
      compare: window.henadCompareExport && window.henadCompareExport.synthesisCompare ? window.henadCompareExport.synthesisCompare(root) : null,
    };
  }

  function payloadFor(data) {
    return {
      question: data.question,
      henad: data.henad,
      nous: data.nous,
      mode: data.lab || data.engineMode,
      henad_sources: data.henadSources,
      nous_sources: data.nousSources,
      henad_confidence: data.henadConfidence,
      nous_confidence: data.nousConfidence,
    };
  }

  /** Sentences that make checkable claims: numbers, dates, attributions, links. */
  function claimsIn(text) {
    const sentences = String(text || "").split(/(?<=[.!?])\s+/);
    return sentences
      .map((s) => s.trim())
      .filter((s) => s.length > 20 && /(\d|according to|reported|study|survey|data from|https?:\/\/)/i.test(s))
      .slice(0, 3);
  }

  /* ---------------------------------------------------------- meters */

  function meter(kind, data) {
    const level = data && LEVEL_TEXT[data.level] ? data.level : "medium";
    const wrap = el("div", "dl-meter dl-meter-" + kind + " dl-level-" + level);
    const head = el("div", "dl-meter-head");
    head.append(el("span", "dl-meter-name", kind === "confidence" ? "Confidence" : "Uncertainty"), el("span", "dl-meter-level", LEVEL_TEXT[level]));
    const bar = el("div", "dl-meter-bar");
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", (kind === "confidence" ? "Confidence: " : "Uncertainty: ") + LEVEL_TEXT[level]);
    const filled = level === "high" ? 3 : level === "medium" ? 2 : 1;
    for (let i = 0; i < 3; i += 1) bar.append(el("span", i < filled ? "on" : ""));
    wrap.append(head, bar);
    if (data && data.basis) wrap.append(el("p", "dl-meter-basis", data.basis));
    return wrap;
  }

  function renderMeters(box, meters, opinionSide) {
    box.replaceChildren();
    const confidence = opinionSide ? { level: opinionSide.confidence, basis: meters ? meters.confidence.basis : "" } : meters && meters.confidence;
    const uncertainty = opinionSide
      ? { level: opinionSide.uncertainty, basis: opinionSide.uncertainty_why || (meters ? meters.uncertainty.basis : "") }
      : meters && meters.uncertainty;
    box.append(meter("confidence", confidence), meter("uncertainty", uncertainty));
    if (meters && meters.caution) box.append(el("p", "dl-caution", meters.caution));
    box.append(el("p", "dl-meter-foot", opinionSide ? "Levels after Third Opinion's read. A reading aid, not a score." : "From the answer's own wording, stated confidence and sources. A reading aid, not a score."));
  }

  /* ---------------------------------------------------------- side by side */

  function column(hostId, profile, text, sources) {
    const col = el("section", "dl-col dl-col-" + (hostId === "cohost" ? "nous" : "henad"));
    const head = el("header", "dl-col-head");
    const symbolId = hostId === "cohost" ? "cohost" : "henad";
    const avatar = el("span", "host-avatar host-avatar-" + symbolId + " host-symbol host-symbol-" + symbolId);
    avatar.setAttribute("aria-hidden", "true");
    avatar.append(el("span", "host-glyph", symbolId === "cohost" ? "N" : "H"));
    const names = el("div", "dl-col-names");
    names.append(el("h3", "", profile.name), el("span", "dl-col-tag", profile.tagline + " · " + profile.role));
    head.append(avatar, names);
    const answer = el("div", "dl-col-answer");
    for (const para of String(text || "—").split(/\n{2,}/)) answer.append(el("p", "", para));
    const meters = el("div", "dl-meters");
    meters.append(el("p", "dl-meter-foot", "Reading confidence and uncertainty…"));
    const evidence = el("details", "dl-evidence");
    evidence.open = true;
    evidence.append(el("summary", "", "Sources & evidence"));
    const list = el("div", "dl-evidence-body");
    if (sources.length) {
      const ol = el("ol", "dl-sources");
      for (const source of sources) {
        const li = el("li");
        const a = el("a", "", source.title || source.url);
        a.href = source.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        let site = "";
        try {
          site = new URL(source.url).hostname.replace(/^www\./, "");
        } catch {
          site = "";
        }
        li.append(a);
        if (site) li.append(el("span", "dl-site", " · " + site));
        ol.append(li);
      }
      list.append(el("h4", "", "Sources cited"), ol);
    } else {
      list.append(el("p", "dl-note", "No sources cited in this answer."));
    }
    const claims = claimsIn(text);
    if (claims.length) {
      const ul = el("ul", "dl-claims");
      for (const claim of claims) ul.append(el("li", "", claim));
      list.append(el("h4", "", "Claims worth checking"), ul);
    }
    const opinionBox = el("div", "dl-opinion-side");
    list.append(opinionBox);
    evidence.append(list);
    col.append(head, answer, meters, evidence);
    return { col, meters, opinionBox };
  }

  function renderOpinionSide(box, side) {
    box.replaceChildren();
    if (!side) return;
    box.append(el("h4", "", "Third Opinion on this answer"));
    if (side.reasoning) box.append(el("p", "dl-op-reasoning", side.reasoning));
    const group = (title, items) => {
      if (!items || !items.length) return;
      box.append(el("h5", "", title));
      const ul = el("ul");
      for (const item of items) ul.append(el("li", "", item));
      box.append(ul);
    };
    group("Assumptions", side.assumptions);
    group("Evidence it gives", side.evidence);
    group("Gaps", side.gaps);
  }

  async function openSideBySide(root) {
    const data = collect(root);
    if (!data.henad || !data.nous) return;
    const list = await profiles();
    const { dialog: dlg, body } = dialog("dual-side-by-side", data.lab === "live_research" ? "Compare findings side by side" : "Side by side");
    dlg.classList.add("dl-sbs");
    const frame = MODE_FRAME[data.mode] || MODE_FRAME.independent;

    const top = el("div", "dl-sbs-top");
    const chips = el("div", "dl-chips");
    chips.append(el("span", "dl-chip dl-chip-mode", frame.label));
    if (data.lab && LAB_LABEL[data.lab]) chips.append(el("span", "dl-chip dl-chip-lab", LAB_LABEL[data.lab]));
    top.append(el("p", "dl-question", "“" + data.question + "”"), chips);
    body.append(top);

    const switcher = el("div", "dl-switch");
    switcher.setAttribute("role", "tablist");
    const twoTab = button("Two independent answers", "dl-tab is-on");
    twoTab.setAttribute("role", "tab");
    twoTab.setAttribute("aria-selected", "true");
    const oneTab = button("One answer (synthesis)", "dl-tab");
    oneTab.setAttribute("role", "tab");
    oneTab.setAttribute("aria-selected", "false");
    if (!data.synthesis) {
      oneTab.disabled = true;
      oneTab.title = "Pick Synthesis (or Challenge) in Both mode to also get one combined answer.";
    }
    switcher.append(twoTab, oneTab);
    const banner = el("p", "dl-banner");
    const setBanner = (one) => {
      banner.replaceChildren(el("strong", "", one ? "One answer." : "Two answers."), document.createTextNode(" " + (one ? MODE_FRAME.synthesis.note : frame.note)));
    };
    setBanner(false);
    body.append(switcher, banner);

    const grid = el("div", "dl-grid");
    const henadCol = column("henad", profileFor(list, "henad"), data.henad, data.henadSources);
    const nousCol = column("cohost", profileFor(list, "cohost"), data.nous, data.nousSources);
    grid.append(henadCol.col, nousCol.col);
    const single = el("section", "dl-single");
    single.hidden = true;
    if (data.synthesis) {
      single.append(el("h3", "", "One combined answer"));
      single.append(el("p", "", data.synthesis));
      single.append(el("p", "dl-note", "Built from both independent answers. Where they still disagree is kept, and no winner is declared."));
    }
    body.append(grid, single);

    const show = (one) => {
      grid.hidden = one;
      single.hidden = !one;
      twoTab.classList.toggle("is-on", !one);
      oneTab.classList.toggle("is-on", one);
      twoTab.setAttribute("aria-selected", String(!one));
      oneTab.setAttribute("aria-selected", String(one));
      setBanner(one);
    };
    twoTab.addEventListener("click", () => show(false));
    oneTab.addEventListener("click", () => data.synthesis && show(true));

    let meters = null;
    api("/agent/dual/meters", { method: "POST", body: JSON.stringify(payloadFor(data)) })
      .then((result) => {
        meters = result;
        renderMeters(henadCol.meters, result.henad, null);
        renderMeters(nousCol.meters, result.nous, null);
      })
      .catch(() => {
        henadCol.meters.replaceChildren(el("p", "dl-note", "Meters are unavailable right now."));
        nousCol.meters.replaceChildren(el("p", "dl-note", "Meters are unavailable right now."));
      });

    const opinionPanel = el("section", "dl-third");
    opinionPanel.hidden = true;
    const actions = el("div", "dl-actions");
    let opinion = null;
    const thirdBtn = button("Get a Third Opinion", "dl-btn dl-btn-primary", async () => {
      opinionPanel.hidden = false;
      opinionPanel.replaceChildren(el("p", "dl-note", "Third Opinion is reading both answers…"));
      thirdBtn.disabled = true;
      try {
        const result = await api("/agent/dual/evaluate", { method: "POST", body: JSON.stringify(payloadFor(data)) });
        opinion = result.opinion;
        renderThird(opinionPanel, result);
        renderOpinionSide(henadCol.opinionBox, opinion.henad);
        renderOpinionSide(nousCol.opinionBox, opinion.nous);
        renderMeters(henadCol.meters, result.meters ? result.meters.henad : meters && meters.henad, opinion.source === "model" ? opinion.henad : null);
        renderMeters(nousCol.meters, result.meters ? result.meters.nous : meters && meters.nous, opinion.source === "model" ? opinion.nous : null);
      } catch (error) {
        opinionPanel.replaceChildren(error.status === 401 ? accountNote("Third Opinion needs a free account. Text chat is free (account required).") : el("p", "dl-note", error.message));
      } finally {
        thirdBtn.disabled = false;
      }
    });
    const saveBtn = button("Save to disagreements", "dl-btn", () => openResolveForm(saveBox, data, () => opinion));
    const copyBtn = button("Copy both", "dl-btn", async () => {
      const text = "Question: " + data.question + "\n\nHenad™:\n" + data.henad + "\n\nNous:\n" + data.nous + (data.synthesis ? "\n\nOne answer (synthesis):\n" + data.synthesis : "");
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = "Copied";
      } catch {
        copyBtn.textContent = "Copy failed";
      }
      setTimeout(() => (copyBtn.textContent = "Copy both"), 1600);
    });
    actions.append(thirdBtn, saveBtn, copyBtn);
    const saveBox = el("div", "dl-save");
    body.append(actions, opinionPanel, saveBox);
    body.append(el("p", "dl-foot", "No winner is declared here. You see both answers, their evidence and their doubts, and you decide."));
  }

  function renderThird(panel, result) {
    const opinion = result.opinion || {};
    panel.replaceChildren();
    const head = el("div", "dl-third-head");
    head.append(el("h3", "", "Third Opinion"), el("span", "dl-chip", opinion.source === "model" ? "Separate reviewer" : "Signals only"));
    panel.append(head);
    panel.append(el("p", "dl-note", "A separate reviewer that is neither host. It looks at reasoning, assumptions and evidence. It never picks a winner."));
    if (result.partial) panel.append(el("p", "dl-note", "The full review isn't available right now, so this shows only what can be counted from the answers. Try again later for the full read."));
    if (opinion.crux) {
      panel.append(el("h4", "", "Where they really differ"));
      panel.append(el("p", "", opinion.crux));
    }
    const group = (title, items) => {
      if (!items || !items.length) return;
      panel.append(el("h4", "", title));
      const ul = el("ul");
      for (const item of items) ul.append(el("li", "", item));
      panel.append(ul);
    };
    group("Shared ground", opinion.shared_ground);
    group("What would settle it", opinion.would_settle);
    panel.append(el("p", "dl-foot", "Each host's review is under its answer above. You decide."));
  }

  function openResolveForm(box, data, opinionNow) {
    box.replaceChildren();
    signedIn().then((ok) => {
      if (!ok) {
        box.append(accountNote("Saving disagreements needs a free account. Text chat is free (account required)."));
        return;
      }
      const form = el("form", "dl-resolve");
      form.append(el("h4", "", "Where do you land?"));
      const choices = el("div", "dl-choices");
      const name = "dl-side-" + Math.random().toString(36).slice(2, 8);
      const options = SIDES.concat([["open", "Still open"]]);
      for (const [value, label] of options) {
        const wrap = el("label", "dl-choice");
        const input = el("input");
        input.type = "radio";
        input.name = name;
        input.value = value;
        if (value === "open") input.checked = true;
        wrap.append(input, document.createTextNode(" " + label));
        choices.append(wrap);
      }
      const note = el("textarea", "dl-textarea");
      note.rows = 3;
      note.maxLength = 1000;
      note.placeholder = "How you resolved it, in your own words (optional)";
      const save = el("button", "dl-btn dl-btn-primary", "Save");
      save.type = "submit";
      const status = el("p", "dl-note");
      form.append(choices, note, save, status);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const picked = form.querySelector("input[name='" + name + "']:checked");
        const side = picked ? picked.value : "open";
        const opinion = opinionNow();
        save.disabled = true;
        try {
          await api("/agent/dual/history", {
            method: "POST",
            body: JSON.stringify({
              question: data.question,
              henad: data.henad,
              nous: data.nous,
              mode: data.lab || data.engineMode,
              crux: opinion && opinion.crux ? opinion.crux : "",
              points: data.compare && data.compare.diverge ? data.compare.diverge : [],
              status: side === "open" ? "open" : "resolved",
              resolved_with: side === "open" ? null : side,
              resolution: note.value,
            }),
          });
          status.textContent = "Saved to your disagreements.";
          form.querySelectorAll("input, textarea, button").forEach((n) => (n.disabled = true));
        } catch (error) {
          status.textContent = error.message;
          save.disabled = false;
        }
      });
      box.append(form);
    });
  }

  /* ---------------------------------------------------------- history */

  async function openHistory() {
    const { body } = dialog("dual-history", "Disagreements & resolved questions");
    if (!(await signedIn())) {
      body.append(accountNote("Your disagreement history needs a free account. Text chat is free (account required)."));
      return;
    }
    const filters = el("div", "dl-switch");
    const summary = el("p", "dl-note");
    const listBox = el("div", "dl-history");
    body.append(summary, filters, listBox);
    let current = "";
    const load = async () => {
      listBox.replaceChildren(el("p", "dl-note", "Loading…"));
      try {
        const data = await api("/agent/dual/history" + (current ? "?status=" + current : ""), { method: "GET" });
        const s = data.summary || { open: 0, resolved: 0, sided: {} };
        const sided = s.sided || {};
        summary.textContent =
          s.open + " open · " + s.resolved + " resolved. You sided with Henad™ " + (sided.henad || 0) + ", Nous " + (sided.nous || 0) +
          ", both " + (sided.both || 0) + ", neither " + (sided.neither || 0) + ", your own answer " + (sided.own || 0) + ".";
        listBox.replaceChildren();
        if (!data.items || !data.items.length) {
          listBox.append(el("p", "dl-note", "Nothing here yet. Open “Side by side” on a two-host answer and save a disagreement."));
          return;
        }
        for (const item of data.items) listBox.append(historyItem(item, load));
      } catch (error) {
        listBox.replaceChildren(el("p", "dl-note", error.message));
      }
    };
    for (const [value, label] of [["", "All"], ["open", "Open"], ["resolved", "Resolved"]]) {
      const tab = button(label, "dl-tab" + (value === current ? " is-on" : ""), () => {
        current = value;
        filters.querySelectorAll(".dl-tab").forEach((n) => n.classList.toggle("is-on", n === tab));
        void load();
      });
      filters.append(tab);
    }
    void load();
  }

  function historyItem(item, reload) {
    const card = el("article", "dl-hist-item dl-hist-" + item.status);
    const head = el("div", "dl-hist-head");
    head.append(el("strong", "", item.question), el("span", "dl-chip", item.status === "resolved" ? "Resolved" : "Open"));
    card.append(head);
    card.append(el("p", "dl-note", (item.created_at || "").slice(0, 10) + " · " + (LAB_LABEL[item.mode] || (MODE_FRAME[thinkingMode(item.mode)] || MODE_FRAME.independent).label)));
    if (item.crux) card.append(el("p", "", "Crux: " + item.crux));
    const details = el("details", "dl-hist-positions");
    details.append(el("summary", "", "Both positions"));
    const pair = el("div", "dl-grid dl-grid-tight");
    const h = el("div", "dl-col dl-col-henad");
    h.append(el("h4", "", "Henad™"), el("p", "", item.henad_position));
    const n = el("div", "dl-col dl-col-nous");
    n.append(el("h4", "", "Nous"), el("p", "", item.nous_position));
    pair.append(h, n);
    details.append(pair);
    card.append(details);
    if (item.status === "resolved") {
      const sided = SIDES.find((s) => s[0] === item.resolved_with);
      card.append(el("p", "dl-resolution", (sided ? sided[1] + ". " : "") + (item.resolution || "")));
    }
    const actions = el("div", "dl-actions");
    if (item.status === "open") {
      const box = el("div", "dl-save");
      actions.append(
        button("Resolve", "dl-btn dl-btn-primary", () => {
          box.replaceChildren();
          const sel = el("select", "dl-select");
          for (const [value, label] of SIDES) {
            const opt = el("option", "", label);
            opt.value = value;
            sel.append(opt);
          }
          const note = el("textarea", "dl-textarea");
          note.rows = 2;
          note.placeholder = "How you resolved it (optional)";
          const save = button("Save", "dl-btn dl-btn-primary", async () => {
            try {
              await api("/agent/dual/history/" + encodeURIComponent(item.id), { method: "PUT", body: JSON.stringify({ resolved_with: sel.value, resolution: note.value }) });
              reload();
            } catch (error) {
              box.append(el("p", "dl-note", error.message));
            }
          });
          box.append(sel, note, save);
        }),
      );
      card.append(actions, box);
    } else {
      actions.append(
        button("Reopen", "dl-btn", async () => {
          await api("/agent/dual/history/" + encodeURIComponent(item.id), { method: "PUT", body: JSON.stringify({ status: "open" }) }).catch(() => undefined);
          reload();
        }),
      );
      card.append(actions);
    }
    actions.append(
      button("Delete", "dl-btn dl-btn-quiet", async () => {
        await api("/agent/dual/history/" + encodeURIComponent(item.id), { method: "DELETE" }).catch(() => undefined);
        reload();
      }),
    );
    return card;
  }

  /* ---------------------------------------------------------- memory sharing */

  const VIS_LABEL = { both: "Both share it", henad: "Only Henad™", nous: "Only Nous", none: "Neither (kept, unused)" };

  function visSelect(value) {
    const sel = el("select", "dl-select");
    for (const key of ["both", "henad", "nous", "none"]) {
      const opt = el("option", "", VIS_LABEL[key]);
      opt.value = key;
      if (key === value) opt.selected = true;
      sel.append(opt);
    }
    return sel;
  }

  async function openMemorySharing() {
    const { body } = dialog("dual-memory-sharing", "Memory sharing");
    if (!(await signedIn())) {
      body.append(accountNote("Memory controls need a free account. Text chat is free (account required)."));
      return;
    }
    body.append(el("p", "dl-note", "Decide what Henad™ remembers, what Nous remembers, and what both share. Hosts only see the saved facts you share with them."));
    const box = el("div", "dl-memory");
    body.append(box);
    let data;
    try {
      data = await api("/agent/memory-sharing", { method: "GET" });
    } catch (error) {
      box.append(el("p", "dl-note", error.message));
      return;
    }
    if (!data.enabled) box.append(el("p", "dl-caution", "Memory is off in Personalize, so neither host uses saved facts right now."));
    const defRow = el("label", "dl-mem-row dl-mem-default");
    const defSel = visSelect(data.default);
    defRow.append(el("span", "", "New facts by default"), defSel);
    box.append(defRow);
    const selects = {};
    if (!data.facts.length) box.append(el("p", "dl-note", "No saved facts yet. Tell the hosts a lasting preference and it shows up here."));
    for (const fact of data.facts) {
      const row = el("label", "dl-mem-row");
      const text = el("span", "dl-mem-fact");
      text.append(el("b", "", fact.key.replace(/_/g, " ") + ": "), document.createTextNode(fact.value));
      const sel = visSelect(fact.visibility);
      selects[fact.key] = sel;
      row.append(text, sel);
      box.append(row);
    }
    const status = el("p", "dl-note");
    const save = button("Save sharing", "dl-btn dl-btn-primary", async () => {
      const facts = {};
      for (const [key, sel] of Object.entries(selects)) facts[key] = sel.value;
      try {
        await api("/agent/memory-sharing", { method: "PUT", body: JSON.stringify({ default: defSel.value, facts }) });
        status.textContent = "Saved. The next answers use these settings.";
      } catch (error) {
        status.textContent = error.message;
      }
    });
    body.append(save, status);
  }

  /* ---------------------------------------------------------- profiles */

  function profileCard(profile) {
    const card = el("article", "dl-profile dl-profile-" + (profile.id === "cohost" ? "nous" : "henad"));
    card.append(el("h3", "", profile.name), el("p", "dl-profile-tag", profile.tagline), el("p", "", profile.role));
    const ul = el("ul");
    for (const s of profile.strengths || []) ul.append(el("li", "", s));
    card.append(ul);
    card.append(el("p", "dl-note", "Voice: " + profile.voice));
    card.append(el("p", "dl-note", "Watch for: " + profile.watch_for));
    return card;
  }

  async function openProfiles() {
    const { body } = dialog("dual-profiles", "Meet the hosts");
    const list = await profiles();
    body.append(el("p", "dl-note", "Two separate hosts built by YouNeeK, each with their own way of thinking. They answer on their own, and you compare."));
    const grid = el("div", "dl-grid");
    for (const profile of list) grid.append(profileCard(profile));
    body.append(grid);
  }

  /* ---------------------------------------------------------- labs */

  function takeLabExtras() {
    if (state.pendingLab) {
      const lab = state.pendingLab;
      state.pendingLab = null;
      state.awaitingLabRoot = lab.lab;
      const out = { host: "both", dual_lab: lab.lab };
      if (lab.investigation) out.investigation = lab.investigation;
      return out;
    }
    if (state.liveResearch) {
      state.awaitingLabRoot = "live_research";
      return { host: "both", dual_lab: "live_research" };
    }
    return {};
  }

  function setLiveResearch(on, buttonNode) {
    state.liveResearch = Boolean(on);
    try {
      if (state.liveResearch) sessionStorage.setItem(LIVE_KEY, "1");
      else sessionStorage.removeItem(LIVE_KEY);
    } catch {
      // Storage blocked: applies to this page.
    }
    if (buttonNode) buttonNode.setAttribute("aria-pressed", String(state.liveResearch));
    const chip = document.getElementById("dl-live-chip");
    if (chip) chip.hidden = !state.liveResearch;
  }

  function downscale(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Couldn't read that image."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Couldn't read that image."));
        img.onload = () => {
          const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  function openInvestigation() {
    const { dialog: dlg, body } = dialog("dual-investigation", "Investigation");
    body.append(el("p", "dl-note", "Describe the problem and paste what you have. Both hosts investigate on their own: Henad™ challenges the obvious cause, Nous works the evidence. Tokens, keys, cookies and passwords are stripped before anything is sent."));
    const form = el("form", "dl-investigate");
    const field = (label, tag, attrs) => {
      const wrap = el("label", "dl-field");
      wrap.append(el("span", "", label));
      const input = el(tag, tag === "textarea" ? "dl-textarea" : "dl-input");
      Object.assign(input, attrs || {});
      wrap.append(input);
      form.append(wrap);
      return input;
    };
    const problem = field("What's going wrong?", "textarea", { rows: 2, required: true, maxLength: 600, placeholder: "e.g. The site returns 502 right after every deploy." });
    const logs = field("Logs or error output", "textarea", { rows: 6, maxLength: 6000, placeholder: "Paste the relevant log lines" });
    const network = field("Network details", "textarea", { rows: 3, maxLength: 6000, placeholder: "Requests, status codes, timings, DNS, headers (secrets are removed)" });
    const environment = field("Environment", "input", { maxLength: 400, placeholder: "OS, browser, versions, hosting" });
    const shot = field("Screenshot (optional)", "input", { type: "file", accept: "image/*" });
    const status = el("p", "dl-note");
    const submit = el("button", "dl-btn dl-btn-primary", "Investigate with both hosts");
    submit.type = "submit";
    form.append(submit, status);
    body.append(form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const question = problem.value.replace(/\s+/g, " ").trim();
      if (!question) return;
      submit.disabled = true;
      let screenshot = "";
      const file = shot.files && shot.files[0];
      if (file) {
        status.textContent = "Reading the screenshot…";
        try {
          const image = await downscale(file);
          const read = await api("/agent/vision", {
            method: "POST",
            body: JSON.stringify({ image, question: "List every error message, status code, URL, version and technical detail visible in this screenshot, exactly as shown. No advice." }),
          });
          screenshot = String(read.text || "").slice(0, 6000);
        } catch (error) {
          status.textContent = "Couldn't read the screenshot (" + error.message + "). Continuing without it.";
        }
      }
      state.pendingLab = {
        lab: "investigation",
        investigation: { logs: logs.value, network: network.value, environment: environment.value, screenshot },
      };
      if (dlg.close) dlg.close();
      else dlg.remove();
      const chat = window.henadChat;
      if (chat && chat.showChat) chat.showChat();
      if (chat && chat.handleQuestion) {
        const input = document.getElementById("chat-input");
        if (input) input.value = "";
        chat.handleQuestion("Investigate: " + question);
      }
    });
  }

  /* ---------------------------------------------------------- chat log decoration */

  function frameFor(root) {
    if (root.dataset.lab && LAB_LABEL[root.dataset.lab]) {
      return { label: LAB_LABEL[root.dataset.lab], text: root.dataset.lab === "live_research" ? "Two independent searches. Compare what each found." : "Two independent investigations of your evidence." };
    }
    if (root.classList.contains("dual-thinking")) {
      const synth = root.querySelector(".dt-answer");
      const engine = window.henadDual && window.henadDual.mode ? window.henadDual.mode() : "debate";
      const mode = synth && engine === "synthesis" ? "synthesis" : "challenge";
      return { label: MODE_FRAME[mode].label, text: MODE_FRAME[mode].answers + (synth ? " · plus one combined answer" : "") };
    }
    return { label: "Independent", text: MODE_FRAME.independent.answers };
  }

  function decorate(root) {
    if (!root.querySelector(".host-henad") || !root.querySelector(".host-cohost")) return;
    if (!root.dataset.dlSeen) {
      root.dataset.dlSeen = "1";
      if (state.awaitingLabRoot) {
        root.dataset.lab = state.awaitingLabRoot;
        state.awaitingLabRoot = null;
      }
    }
    let frame = root.querySelector(":scope > .dl-frame");
    const info = frameFor(root);
    if (!frame) {
      frame = el("div", "dl-frame");
      root.prepend(frame);
    }
    frame.replaceChildren(el("span", "dl-chip dl-chip-mode", info.label), el("span", "dl-frame-text", info.text));
    const bar = root.querySelector(".cmp-bar");
    if (bar && !bar.querySelector(".dl-sbs-btn")) {
      const sbs = button(root.dataset.lab === "live_research" ? "Compare findings side by side" : "Side by side", "cmp-btn dl-sbs-btn", () => openSideBySide(root));
      bar.insertBefore(sbs, bar.firstChild);
    }
  }

  function scan() {
    const log = document.getElementById("chat-log");
    if (!log) return;
    for (const root of log.querySelectorAll(".message.dual-thinking, .message.duo")) decorate(root);
  }

  /* ---------------------------------------------------------- first visit */

  const DEMO = {
    question: "Should I pay off a 6.9% car loan early, or put $400 a month into an index fund?",
    henad: "The loan — because “invest it instead” assumes the $400 actually gets invested every month, including the month the car needs tires. A paid loan is a guaranteed 6.9%; a fund is a likely return with ugly months in it.",
    nous: "Known: 6.9% is a guaranteed cost. A guess: that a fund beats it over exactly three years. Cushion first, then the loan — unless the investing is automatic and untouchable. Then the maths favours investing, narrowly.",
  };

  function introSeen() {
    try {
      return localStorage.getItem(INTRO_KEY) === "1";
    } catch {
      return true;
    }
  }

  function markIntroSeen() {
    try {
      localStorage.setItem(INTRO_KEY, "1");
    } catch {
      // Storage blocked: shows again next visit.
    }
    const box = document.getElementById("dl-first-visit");
    if (box) box.remove();
    const chip = document.getElementById("dl-first-chip");
    if (chip) chip.remove();
  }

  function typeOut(node, text, delay) {
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      node.textContent = text;
      return;
    }
    node.textContent = "";
    let i = 0;
    const step = () => {
      i = Math.min(text.length, i + 3);
      node.textContent = text.slice(0, i);
      if (i < text.length) setTimeout(step, 18);
    };
    setTimeout(step, delay || 0);
  }

  async function firstVisit() {
    if (introSeen()) return;
    // The demo card lives in the Tools drawer (Labs) so the empty chat
    // screen fits one viewport; a small chip near the composer opens it.
    const labs = document.getElementById("panel-right-labs") || document.getElementById("empty-greeting");
    if (!labs || document.getElementById("dl-first-visit")) return;
    const list = await profiles();
    const box = el("section", "dl-first");
    box.id = "dl-first-visit";
    box.setAttribute("aria-label", "See Dual Thinking");
    box.append(el("p", "dl-first-kicker", "Dual Thinking, in ten seconds"));
    box.append(el("p", "dl-question", "“" + DEMO.question + "”"));
    const grid = el("div", "dl-grid");
    for (const [hostId, text, delay] of [["henad", DEMO.henad, 150], ["cohost", DEMO.nous, 900]]) {
      const profile = profileFor(list, hostId);
      const col = el("article", "dl-col dl-col-" + (hostId === "cohost" ? "nous" : "henad"));
      col.append(el("h3", "", profile.name), el("span", "dl-col-tag", profile.tagline + " · " + profile.role));
      const p = el("p", "dl-first-answer");
      col.append(p);
      grid.append(col);
      typeOut(p, text, delay);
    }
    box.append(grid);
    box.append(el("p", "dl-note", "Two independent answers, written without seeing each other. This is an example written in advance — no live call was made. No winner: you decide."));
    const actions = el("div", "dl-actions");
    actions.append(
      button("Ask this with both hosts", "dl-btn dl-btn-primary", () => {
        const input = document.getElementById("chat-input");
        if (input) {
          input.value = DEMO.question;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        }
        markIntroSeen();
      }),
      button("Meet the hosts", "dl-btn", () => void openProfiles()),
      button("Got it", "dl-btn dl-btn-quiet", markIntroSeen),
    );
    box.append(actions);
    labs.append(box);
    const chips = document.getElementById("suggestion-chips");
    if (chips && !document.getElementById("dl-first-chip")) {
      const chip = el("button", "chip dl-first-chip", "✦ Dual Thinking in 10s");
      chip.id = "dl-first-chip";
      chip.type = "button";
      chip.title = "See both hosts answer one question side by side";
      chip.addEventListener("click", () => {
        if (window.henadTools && window.henadTools.open) window.henadTools.open();
        const card = document.getElementById("dl-first-visit");
        if (card && typeof card.scrollIntoView === "function") card.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      chips.prepend(chip);
    }
    const form = document.getElementById("chat-form");
    if (form) form.addEventListener("submit", markIntroSeen, { once: true });
  }

  /* ---------------------------------------------------------- boot */

  function addMenu() {
    const f = features();
    if (!f || !f.addPlusItem) return false;
    const live = f.addPlusItem({
      id: "plus-live-research",
      icon: "⌕",
      label: "Live research",
      hint: "Both hosts search live sources; compare what each finds",
      toggle: true,
      order: 31,
      onClick: (node) => {
        setLiveResearch(!state.liveResearch, node);
        if (f.toast) f.toast(state.liveResearch ? "Live research on: both hosts look it up and cite sources." : "Live research off.");
      },
    });
    if (live) live.setAttribute("aria-pressed", String(state.liveResearch));
    f.addPlusItem({ id: "plus-investigation", icon: "⚙", label: "Investigation", hint: "Logs, screenshots and network info, examined by both hosts", order: 32, onClick: openInvestigation });
    f.addPlusItem({ id: "plus-disagreements", icon: "⚖", label: "Disagreements", hint: "Past disagreements and how you resolved them", order: 33, onClick: () => void openHistory() });
    f.addPlusItem({ id: "plus-memory-sharing", icon: "◐", label: "Memory sharing", hint: "What Henad™ remembers, what Nous remembers, what both share", order: 34, onClick: () => void openMemorySharing() });
    f.addPlusItem({ id: "plus-hosts", icon: "☯", label: "Meet the hosts", hint: "Henad™ and Nous, two distinct ways of thinking", order: 35, onClick: () => void openProfiles() });
    if (f.registerExtras) f.registerExtras(takeLabExtras);
    return true;
  }

  function liveChip() {
    const form = document.getElementById("chat-form");
    if (!form || document.getElementById("dl-live-chip")) return;
    const chip = el("button", "dl-live-chip", "Live research · on");
    chip.id = "dl-live-chip";
    chip.type = "button";
    chip.title = "Turn off live research";
    chip.hidden = !state.liveResearch;
    chip.addEventListener("click", () => setLiveResearch(false, document.getElementById("plus-live-research")));
    form.parentNode.insertBefore(chip, form);
  }

  function init() {
    try {
      state.liveResearch = sessionStorage.getItem(LIVE_KEY) === "1";
    } catch {
      state.liveResearch = false;
    }
    let tries = 0;
    const tryMenu = () => {
      if (addMenu() || tries++ > 20) return;
      setTimeout(tryMenu, 250);
    };
    tryMenu();
    liveChip();
    scan();
    const log = document.getElementById("chat-log");
    if (log && window.MutationObserver) {
      let queued = false;
      new MutationObserver(() => {
        if (queued) return;
        queued = true;
        setTimeout(() => {
          queued = false;
          scan();
        }, 400);
      }).observe(log, { childList: true, subtree: true });
    }
    if (window.location.pathname === "/app") void firstVisit();
    document.addEventListener("henad:new-chat", () => window.location.pathname === "/app" && void firstVisit());
  }

  window.henadDualLab = { openSideBySide, openHistory, openMemorySharing, openProfiles, openInvestigation, collect, claimsIn, scan };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
