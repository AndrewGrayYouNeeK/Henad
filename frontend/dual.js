/* Dual Thinking: "Two Minds. One Conversation."
 * Collaborative / Debate view for Both mode: two blind first takes, the
 * exchange rounds, and one synthesis card. All API text goes in with
 * textContent only. No model or provider names are ever shown. */
(function () {
  "use strict";

  const MODE_KEY = "henadDualMode";
  const MODES = [
    // Three ways to think: Independent (two answers), Challenge (two answers,
    // cross-examined; the engine's Debate) and Synthesis (one answer).
    // Collaborative is the Challenge variant that ends by building together.
    { key: "independent", label: "Independent", hint: "Two answers. Each host answers on their own; neither sees the other's answer." },
    { key: "debate", label: "Challenge", hint: "Two answers, cross-examined. Locked first takes, then each challenges the other's reasoning." },
    { key: "synthesis", label: "Synthesis", hint: "One answer. Both independent takes combined into one result; disagreements are kept." },
    { key: "collaborative", label: "Challenge + build", hint: "Two blind takes, then they challenge each other and build one answer together." },
  ];
  // Andrew's ten modes: presets over the same engine (mirrors src/dual/presets.ts).
  const PRESETS = [
    { key: "debate_room", label: "Debate Room", hint: "Each takes a side and argues it hard.", roles: { henad: "Arguing for", cohost: "Arguing against" } },
    { key: "investigator", label: "Investigator vs Analyst", hint: "One digs for facts and gaps, one makes sense of them.", roles: { henad: "Investigator", cohost: "Analyst" } },
    { key: "prediction", label: "Prediction Challenge", hint: "Both commit to odds, then pick each other's apart.", roles: { henad: "Forecaster", cohost: "Forecaster" } },
    { key: "security", label: "Security Investigator", hint: "One thinks like an attacker, one like a defender.", roles: { henad: "Attacker's view", cohost: "Defender's view" } },
    { key: "code_review", label: "Developer vs Code Reviewer", hint: "One builds it, one tears it apart, then they fix it.", roles: { henad: "Code reviewer", cohost: "Developer" } },
    { key: "research", label: "Research Team", hint: "A scout goes wide, an editor checks what holds up.", roles: { henad: "Scout", cohost: "Editor" } },
    { key: "what_if", label: "What-If Engine", hint: "Play the scenario forward: best, likely, worst.", roles: { henad: "Explorer", cohost: "Realist" } },
    { key: "early_warning", label: "Early Warning System", hint: "One hunts for warning signs, one separates signal from noise.", roles: { henad: "Lookout", cohost: "Signal check" } },
    { key: "voice", label: "Two-Person Conversation", hint: "A quick back-and-forth you can play out loud.", roles: { henad: "", cohost: "" }, voice: true },
    { key: "verdict", label: "The Final Verdict", hint: "They argue it out, then you get a clear ruling.", roles: { henad: "Prosecution", cohost: "Defense" } },
  ];
  const presetFor = (key) => PRESETS.find((p) => p.key === key) || null;
  const HN_MARK = "/assets/brand/hn-monogram.webp";
  const OUTCOME_LABEL = { agreement: "Agreement", partial: "Partial agreement", unresolved: "Unresolved" };
  const TYPE_LABEL = {
    CHALLENGE: "Challenge",
    REBUTTAL: "Rebuttal",
    REVISION: "Revision",
    FINAL_POSITION: "Final position",
  };

  const coName = () => (typeof CO_HOST_NAME === "string" ? CO_HOST_NAME : "Nous");
  const hostName = (id) => (id === "cohost" ? coName() : "Henad™");

  function mode() {
    try {
      const raw = localStorage.getItem(MODE_KEY);
      if (MODES.some((m) => m.key === raw) || presetFor(raw)) return raw;
    } catch {
      // Storage blocked: Independent.
    }
    return "independent";
  }

  /** Request fields for the current choice, or null for Independent. */
  function payload() {
    const current = mode();
    if (current === "collaborative" || current === "debate" || current === "synthesis") return { dual: current };
    if (presetFor(current)) return { dual: current, dual_preset: current };
    return null;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function avatar(hostId) {
    if (typeof hostAvatar === "function") return hostAvatar(hostId);
    const span = el("span", `host-avatar host-avatar-${hostId}`);
    return span;
  }

  function setMode(nextKey) {
    if (!MODES.some((m) => m.key === nextKey) && !presetFor(nextKey)) return;
    try {
      localStorage.setItem(MODE_KEY, nextKey);
    } catch {
      // Applies until reload.
    }
    renderPicker();
  }

  function syncPrimaryBar(both, current) {
    const bar = document.getElementById("primary-mode-bar");
    if (bar) {
      bar.hidden = !both;
      bar.querySelectorAll("[data-dual-mode]").forEach((btn) => {
        const key = btn.getAttribute("data-dual-mode");
        const on = key === current || (key === "debate" && current === "collaborative");
        btn.setAttribute("aria-checked", on ? "true" : "false");
        btn.classList.toggle("is-active", on);
        if (!btn.dataset.dualBound) {
          btn.dataset.dualBound = "1";
          btn.addEventListener("click", (event) => {
            event.preventDefault();
            setMode(key);
          });
        }
      });
    }
    const presetWrap = document.getElementById("presets-menu-wrap");
    const presetBtn = document.getElementById("presets-menu-btn");
    const presetLabel = document.getElementById("presets-menu-label");
    const popover = document.getElementById("presets-popover");
    if (presetWrap) presetWrap.hidden = !both;
    const activePreset = presetFor(current);
    if (presetBtn) presetBtn.classList.toggle("has-preset", Boolean(activePreset));
    if (presetLabel) presetLabel.textContent = activePreset ? activePreset.label : "Presets";
    if (popover) {
      popover.replaceChildren();
      for (const preset of PRESETS) {
        const item = el("button", "presets-popover-item", "");
        item.type = "button";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", preset.key === current ? "true" : "false");
        item.classList.toggle("is-active", preset.key === current);
        item.append(el("span", "presets-item-name", preset.label), el("span", "presets-item-hint", preset.hint));
        item.addEventListener("click", (event) => {
          event.preventDefault();
          setMode(preset.key);
          popover.hidden = true;
          if (presetBtn) presetBtn.setAttribute("aria-expanded", "false");
        });
        popover.append(item);
      }
    }
  }

  function renderPicker() {
    const box = document.getElementById("dual-picker");
    const wrap = document.getElementById("dual-picker-wrap");
    if (!box || !wrap) return;
    const both = typeof selectedHost === "function" ? selectedHost() === "both" : true;
    wrap.hidden = !both;
    const current = mode();
    box.replaceChildren();
    for (const choice of MODES) {
      const button = el("button", `host-pick dual-pick dual-pick-${choice.key}`, choice.label);
      button.type = "button";
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", choice.key === current ? "true" : "false");
      button.title = choice.hint;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        setMode(choice.key);
      });
      box.append(button);
    }
    let presetsBox = document.getElementById("dual-presets");
    if (!presetsBox) {
      const title = el("p", "chat-mode-title dual-picker-title dual-presets-title", "Modes");
      presetsBox = el("div", "dual-presets");
      presetsBox.id = "dual-presets";
      presetsBox.setAttribute("role", "radiogroup");
      presetsBox.setAttribute("aria-label", "Modes");
      const hintNode = document.getElementById("dual-picker-hint");
      if (hintNode) wrap.insertBefore(title, hintNode);
      else wrap.append(title);
      wrap.insertBefore(presetsBox, title.nextSibling);
    }
    presetsBox.replaceChildren();
    for (const preset of PRESETS) {
      const button = el("button", `host-pick dual-preset dual-preset-${preset.key}`, preset.label);
      button.type = "button";
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", preset.key === current ? "true" : "false");
      button.title = preset.hint;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        setMode(preset.key);
      });
      presetsBox.append(button);
    }
    const hint = document.getElementById("dual-picker-hint");
    if (hint) hint.textContent = (MODES.find((m) => m.key === current) || presetFor(current) || MODES[0]).hint;
    syncPrimaryBar(both, current);
    // Update the "Both · Challenge" trigger label and elevated mode banner right now.
    if (typeof updateComposerModeChip === "function") updateComposerModeChip();
    if (typeof window.henadUpdateModeBanner === "function") window.henadUpdateModeBanner();
  }

  function linked(node, text) {
    if (typeof appendLinkedText === "function") appendLinkedText(node, String(text || ""));
    else node.textContent = String(text || "");
  }

  function scroll() {
    if (typeof scrollToBottom === "function") scrollToBottom();
  }

  function rowLabel(text, chipText) {
    const row = el("div", "dt-label", text);
    if (chipText) {
      const chip = el("span", "dt-chip", chipText);
      row.append(chip);
      return { row, chip };
    }
    return { row, chip: null };
  }

  /** Per-message play: Henad™ in Henad's voice, Nous in her voice, same path as Talk. */
  function playControl(hostId, text, label) {
    const button = el("button", "dt-play-msg", "▶");
    button.type = "button";
    button.title = label || "Play";
    button.setAttribute("aria-label", label || `Play ${hostName(hostId)}`);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const element = button.closest(".host-card, .dt-msg, .message, .dt-synth");
      if (typeof window.henadSpeakHosts === "function") {
        window.henadSpeakHosts([{ host: hostId, text, element }]);
      }
    });
    return button;
  }

  function sendFeedback(conversationId, pick, buttons, chosen) {
    for (const b of buttons) b.classList.toggle("is-on", b === chosen);
    const headers = typeof authHeaders === "function" ? authHeaders({ "Content-Type": "application/json" }) : { "Content-Type": "application/json" };
    fetch("/agent/dual/feedback", {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({ conversation_id: conversationId, pick }),
    }).catch(() => undefined);
  }

  function synthesisCard(payload) {
    const s = payload.synthesis || {};
    const card = el("section", "dt-synth");
    const head = el("div", "dt-synth-head");
    const mark = el("img", "dt-synth-mark");
    mark.src = HN_MARK;
    mark.alt = "";
    head.append(mark, el("h3", "dt-synth-title", "One answer"));
    const outcome = OUTCOME_LABEL[s.outcome] ? s.outcome : "partial";
    head.append(el("span", `dt-badge dt-badge-${outcome}`, OUTCOME_LABEL[outcome]));
    if (typeof s.consensus === "number") {
      const meter = el("div", "dt-meter");
      meter.append(el("span", "dt-meter-label", "Consensus"));
      const bar = el("span", "dt-bar");
      const fill = el("span", "dt-bar-fill");
      fill.style.width = `${Math.max(0, Math.min(100, s.consensus))}%`;
      bar.append(fill);
      meter.append(bar, el("b", "dt-meter-num", s.consensus));
      head.append(meter);
    }
    card.append(head);
    const answer = el("p", "dt-answer");
    linked(answer, s.answer || "");
    card.append(answer);

    if (s.highlight && Array.isArray(s.highlight.rows) && s.highlight.rows.length) {
      const box = el("div", "dt-box dt-highlight");
      box.append(el("h4", "", s.highlight.title || ""));
      for (const row of s.highlight.rows) {
        const line = el("div", "dt-hl-row");
        line.append(el("span", "dt-hl-label", row.label || ""), el("span", "dt-hl-value", row.value || ""));
        box.append(line);
      }
      card.append(box);
    }
    if (payload.play) card.append(payload.play);

    const grid = el("div", "dt-grid");
    if (Array.isArray(s.agree) && s.agree.length) {
      const box = el("div", "dt-box");
      box.append(el("h4", "", "They agree"));
      const ul = el("ul");
      for (const item of s.agree) ul.append(el("li", "", item));
      box.append(ul);
      grid.append(box);
    }
    if (Array.isArray(s.disagree) && s.disagree.length) {
      const box = el("div", "dt-box");
      box.append(el("h4", "", "Still split on"));
      for (const d of s.disagree) {
        box.append(el("div", "dt-point", d.point));
        const pair = el("div", "dt-split");
        const side = (hostId, view, assume) => {
          const cell = el("div", `dt-side dt-side-${hostId}`);
          cell.append(el("b", "", `${hostName(hostId)}: `), document.createTextNode(view || "—"));
          if (assume) cell.append(el("small", "", `Assumes ${assume.replace(/^assumes\s+/i, "")}`));
          return cell;
        };
        pair.append(side("henad", d.henad, d.assumption_henad), side("cohost", d.nous, d.assumption_nous));
        box.append(pair);
      }
      grid.append(box);
    }
    if (grid.childElementCount) card.append(grid);

    if (Array.isArray(s.changed_minds) && s.changed_minds.length) {
      const box = el("div", "dt-box dt-changed");
      box.append(el("h4", "", "Changed their minds"));
      for (const c of s.changed_minds) {
        const row = el("div", "dt-changed-row");
        row.append(el("b", "", `${hostName(c.host)}: `), document.createTextNode(c.changed || ""));
        if (c.because) row.append(el("small", "", ` Moved by: ${c.because}`));
        box.append(row);
      }
      card.append(box);
    }

    if (Array.isArray(s.evidence) && s.evidence.length) {
      const box = el("div", "dt-box dt-evidence");
      box.append(el("h4", "", "Evidence"));
      for (const e of s.evidence) {
        const row = el("div", "dt-ev");
        const support = ["strong", "some", "weak"].includes(e.support) ? e.support : "some";
        row.append(el("span", `dt-str dt-str-${support}`, support));
        row.append(document.createTextNode(e.claim || ""));
        if (e.side === "henad" || e.side === "cohost") row.append(el("span", "dt-ev-side", hostName(e.side)));
        box.append(row);
      }
      card.append(box);
    }

    const conf = el("div", "dt-conf");
    const level = ["low", "medium", "high"].includes(s.confidence) ? s.confidence : "medium";
    const confLine = el("span", "", "Confidence: ");
    confLine.append(el("b", "", level[0].toUpperCase() + level.slice(1)));
    if (s.confidence_why) confLine.append(document.createTextNode(`. ${s.confidence_why}`));
    conf.append(confLine);
    if (Array.isArray(s.open_questions) && s.open_questions.length) {
      conf.append(el("span", "", `Would settle it: ${s.open_questions.join(" · ")}`));
    }
    card.append(conf);

    if (payload.conversation_id) {
      const landed = el("div", "dt-landed");
      landed.append(el("span", "dt-landed-label", "Which landed?"));
      const buttons = [];
      const choices = [
        ["henad", "Henad™", "/assets/brand/henad-o.webp"],
        ["cohost", coName(), "/assets/brand/nous-symbol-256.webp"],
        ["synthesis", "Synthesis", HN_MARK],
        ["neither", "Neither", ""],
      ];
      for (const [key, label, icon] of choices) {
        const b = el("button", "dt-vote");
        b.type = "button";
        if (icon) {
          const img = el("img");
          img.src = icon;
          img.alt = "";
          b.append(img);
        }
        b.append(document.createTextNode(label));
        b.addEventListener("click", () => sendFeedback(payload.conversation_id, key, buttons, b));
        buttons.push(b);
        landed.append(b);
      }
      card.append(landed);
    }
    return card;
  }

  /** One Dual Thinking answer, built up as stream events arrive. */
  function createView(presetKey, runMode) {
    const kind = runMode || mode();
    const preset = presetFor(presetKey === undefined ? mode() : presetKey);
    const roleOf = (hostId) => (preset && preset.roles[hostId]) || "";
    let root = null;
    let takes = null;
    let exchange = null;
    let exchangeChip = null;
    let stepNodes = null;
    const rounds = new Map();
    const messageNodes = new Map();
    const spoken = [];
    const spokenById = new Map();
    const baseLabel = preset ? preset.label : (kind === "synthesis" ? "Synthesis" : "Challenge");
    const speakNow = (hostId, text, element) => {
      if (typeof window.henadDualSpeak === "function") window.henadDualSpeak(hostId, text, element);
    };
    const notifyBanner = (phase) => {
      if (typeof window.henadUpdateModeBanner === "function") {
        window.henadUpdateModeBanner({ label: phase ? `${baseLabel} · ${phase}` : baseLabel, mode: preset ? "preset" : kind });
      }
    };
    const setProgression = (stageIndex) => {
      if (!stepNodes) return;
      stepNodes.forEach((node, idx) => {
        node.classList.toggle("is-done", idx < stageIndex);
        node.classList.toggle("is-active", idx === stageIndex);
      });
    };

    const ensure = () => {
      if (root) return root;
      root = el("div", "message assistant dual-thinking");
      if (kind !== "synthesis") {
        const prog = el("div", "dt-progression");
        prog.setAttribute("aria-label", "Challenge progression");
        const s1 = el("span", "dt-step is-active", "First takes");
        const s2 = el("span", "dt-step", "Challenge rounds");
        const s3 = el("span", "dt-step", "Final positions");
        prog.append(s1, el("span", "dt-step-sep", "→"), s2, el("span", "dt-step-sep", "→"), s3);
        stepNodes = [s1, s2, s3];
        root.append(prog);
      }
      const log = typeof chatLog === "function" ? chatLog() : null;
      if (log) log.append(root);
      return root;
    };
    const ensureTakes = () => {
      if (takes) return takes;
      ensure();
      setProgression(0);
      notifyBanner("First takes");
      const label = rowLabel(preset ? `${preset.label} · First takes` : "First takes", "written separately · locked");
      takes = el("div", "dt-takes");
      root.append(label.row, takes);
      return takes;
    };
    const ensureExchange = () => {
      if (exchange) return exchange;
      ensure();
      setProgression(1);
      const label = rowLabel("Challenge rounds", "Comparing their takes");
      exchangeChip = label.chip;
      exchange = el("div", "dt-exchange");
      root.append(label.row, exchange);
      return exchange;
    };
    const roundBox = (n, labelText) => {
      if (rounds.has(n)) return rounds.get(n);
      ensureExchange();
      notifyBanner(`Round ${n}`);
      const details = el("details", "dt-round");
      details.open = true;
      const summary = el("summary");
      summary.append(el("span", "dt-round-n", `Round ${n}`), el("span", "dt-round-sub", labelText || ""), el("span", "dt-car", "›"));
      const body = el("div", "dt-round-body");
      details.append(summary, body);
      exchange.append(details);
      const entry = { details, body, summary };
      rounds.set(n, entry);
      return entry;
    };

    const ownText = (hostId, text) =>
      window.HenadHostTurn ? window.HenadHostTurn.ownTurnOnly(String(text || ""), hostId) : String(text || "");

    const addInitial = (m) => {
      m = { ...m, text: ownText(m.speaker === "cohost" ? "cohost" : "henad", m.text) };
      const box = ensureTakes();
      const hostId = m.speaker === "cohost" ? "cohost" : "henad";
      const card = typeof buildHostCard === "function" ? buildHostCard(hostId, "") : el("article", `host-card host-${hostId}`);
      card.classList.add("dt-take");
      if (roleOf(hostId)) card.prepend(el("div", "dt-role", roleOf(hostId)));
      const bubble = card.querySelector(".bubble") || card.appendChild(el("div", "bubble"));
      linked(bubble, m.text);
      card.dataset.speech = m.text;
      if (m.confidence) card.dataset.confidence = m.confidence;
      if (m.backup && typeof window.henadShowBackupNote === "function") {
        const who = hostName(hostId);
        window.henadShowBackupNote(
          card,
          who + "'s main engine was busy, so " + who + "'s backup engine wrote this take. Same host, same rules; only the machinery behind the scenes changed.",
        );
      }
      const entry = { host: hostId, text: m.text, cue: m.cue || null };
      spoken.push(entry);
      if (m.message_id) spokenById.set(m.message_id, entry);
      const lock = el("div", "dt-lock-row");
      lock.append(el("div", "dt-lock", "Locked once written"), playControl(hostId, m.text, `Play ${hostName(hostId)}'s first take`));
      card.append(lock);
      speakNow(hostId, m.text, card);
      // Append in arrival order so mobile preserves whichever host answered first;
      // desktop CSS Grid pins Henad™ left and Nous right regardless of DOM order.
      box.append(card);
      messageNodes.set(m.message_id, card);
    };

    const addRoundMessage = (m) => {
      m = { ...m, text: ownText(m.speaker === "cohost" ? "cohost" : "henad", m.text) };
      const hostId = m.speaker === "cohost" ? "cohost" : "henad";
      if (m.type === "FINAL_POSITION") {
        setProgression(2);
        notifyBanner("Final positions");
        const parent = messageNodes.get(m.reply_to);
        if (parent && m.confidence) parent.dataset.confidence = m.confidence;
        const line = el("div", "dt-final");
        line.append(el("span", "dt-final-k", "Final position: "), el("i", "", m.text));
        if (m.would_change_mind) line.append(el("span", "dt-final-k", ` · would change my mind: ${m.would_change_mind}`));
        line.append(playControl(hostId, m.text + (m.would_change_mind ? ` I would change my mind if ${m.would_change_mind}` : ""), `Play ${hostName(hostId)}'s final position`));
        (parent ? parent.querySelector(".dt-msg-bubble") || parent : roundBox(m.round).body).append(line);
        scroll();
        return;
      }
      const r = roundBox(m.round);
      const spokenEntry = { host: hostId, text: m.text, cue: m.cue || null };
      spoken.push(spokenEntry);
      if (m.message_id) spokenById.set(m.message_id, spokenEntry);
      const row = el("div", `dt-msg dt-msg-${hostId}`);
      row.append(avatar(hostId));
      const bubble = el("div", "dt-msg-bubble");
      const meta = el("div", "dt-msg-meta");
      meta.append(el("b", "", hostName(hostId)));
      if (roleOf(hostId)) meta.append(el("span", "dt-role-chip", roleOf(hostId)));
      meta.append(el("span", "dt-type", TYPE_LABEL[m.type] || m.type));
      meta.append(playControl(hostId, m.text, `Play ${hostName(hostId)}`));
      if (m.type === "CHALLENGE" && m.severity) meta.append(el("span", "dt-sev", m.severity));
      bubble.append(meta);
      for (const t of m.targets || []) bubble.append(el("div", "dt-quote", `“${t.quote}”`));
      const text = el("div", "dt-msg-text");
      linked(text, m.text);
      bubble.append(text);
      row.append(bubble);
      r.body.append(row);
      messageNodes.set(m.message_id, row);
      speakNow(hostId, m.text, row);
      scroll();
    };

    const notice = (text) => {
      ensure();
      root.append(el("div", "dt-notice", text));
      scroll();
    };

    return {
      async handle(entry) {
        if (!entry || typeof entry.stage !== "string") return;
        if (entry.stage === "dual_notice") {
          if (entry.notice) notice(entry.notice);
          return;
        }
        if (entry.stage === "dual_cues" && entry.cues) {
          // Playback cues for the exchange (interruptions, overlaps,
          // listener sounds): attach them to the lines they belong to so
          // "Play the conversation" can use them.
          for (const [messageId, cue] of Object.entries(entry.cues)) {
            const target = spokenById.get(messageId);
            if (target) target.cue = cue;
          }
          return;
        }
        if (entry.stage === "dual_message" && entry.message) {
          if (entry.message.type === "INITIAL_ANALYSIS") addInitial(entry.message);
          else addRoundMessage(entry.message);
          scroll();
          return;
        }
        if (entry.stage === "dual_round") {
          roundBox(entry.round, entry.label);
          scroll();
          return;
        }
        if (entry.stage === "dual_divergence" && entry.round === 0) {
          if (kind === "synthesis") {
            const chip = exchangeChip;
            if (chip) {
              chip.textContent = entry.score >= 0.35
                ? "Independent takes · disagreements will be kept"
                : "Independent takes · combining them";
            }
            return;
          }
          const chip = exchangeChip || (entry.will_discuss ? (ensureExchange(), exchangeChip) : null);
          if (chip) chip.textContent = entry.will_discuss ? (entry.score >= 0.35 ? "Real disagreement · worth a round" : "Close takes · stress-testing them") : "Already on the same page";
          if (!entry.will_discuss && !exchange) {
            ensure();
            root.append(el("div", "dt-notice dt-notice-soft", "Their takes already line up, so they skipped the back-and-forth."));
          }
          return;
        }
        if (entry.stage === "dual_synthesis" && entry.synthesis) {
          ensure();
          const answer = String(entry.synthesis.answer || "");
          const play = el("div", "dt-play-row");
          if (typeof window.henadSpeakHosts === "function" && spoken.length) {
            const all = el("button", "dt-play", "▶ Play the conversation");
            all.type = "button";
            all.addEventListener("click", () => {
              window.henadSpeakHosts(spoken.concat(answer ? [{ host: "henad", text: answer }] : []));
            });
            play.append(all);
          }
          if (answer) {
            play.append(playControl("henad", answer, "Play the synthesis"));
            const synthBtn = play.lastElementChild;
            if (synthBtn) synthBtn.classList.add("dt-play-synth");
            synthBtn.textContent = "▶ Play the answer";
            // Auto-read the synthesis only when it's short, or this is the spoken mode.
            const short = answer.length <= 400;
            if ((preset && preset.voice) || short) speakNow("henad", answer, root);
          }
          setProgression(3);
          notifyBanner(kind === "synthesis" ? "" : "Final positions");
          root.append(rowLabel("Synthesis").row, synthesisCard({ ...entry, play }));
          root.dataset.speech = `[Synthesis] ${entry.synthesis.answer || ""}`;
          if (window.matchMedia && window.matchMedia("(max-width: 720px)").matches) {
            for (const r of rounds.values()) r.details.open = false;
          }
          scroll();
        }
      },
      get element() {
        return root;
      },
    };
  }

  /** Non-streamed reply (`dual` object in the JSON body). */
  async function renderAll(dual) {
    const view = createView(dual.preset || undefined, dual.mode || undefined);
    if (dual.notice) await view.handle({ stage: "dual_notice", notice: dual.notice });
    let lastRound = 0;
    for (const m of dual.messages || []) {
      if (m.round > lastRound && m.type !== "FINAL_POSITION") {
        lastRound = m.round;
        await view.handle({ stage: "dual_round", round: m.round, label: m.type === "CHALLENGE" ? "Cross-examination" : m.type === "REVISION" && m.round === 1 ? "Working it out" : "Rebuttal" });
      }
      await view.handle({ stage: "dual_message", message: m });
    }
    if (dual.synthesis) {
      await view.handle({ stage: "dual_synthesis", synthesis: dual.synthesis, conversation_id: dual.conversation_id });
    }
    // Non-streamed reply: speak the turns in order (same voices and caps). Skip if the
    // live stream already hooked henadDualSpeak so we don't play everything twice.
    if (typeof window.henadSpeakHosts === "function" && typeof window.henadDualSpeak !== "function") {
      const lines = [];
      for (const m of dual.messages || []) {
        if (m.type === "FINAL_POSITION" || !m.text) continue;
        lines.push({ host: m.speaker === "cohost" ? "cohost" : "henad", text: m.text, cue: m.cue || null });
      }
      const answer = dual.synthesis && dual.synthesis.answer;
      const chosen = presetFor(dual.preset);
      if (answer && ((chosen && chosen.voice) || String(answer).length <= 400)) {
        lines.push({ host: "henad", text: answer });
      }
      if (lines.length) view.spoken = window.henadSpeakHosts(lines);
    }
    return view;
  }

  /** Reopened chat: a saved synthesis line. */
  function savedSynthesis(text) {
    const root = el("div", "message assistant dual-thinking");
    root.dataset.speech = `[Synthesis] ${text}`;
    const card = el("section", "dt-synth dt-synth-saved");
    const head = el("div", "dt-synth-head");
    const mark = el("img", "dt-synth-mark");
    mark.src = HN_MARK;
    mark.alt = "";
    head.append(mark, el("h3", "dt-synth-title", "One answer"));
    const answer = el("p", "dt-answer");
    linked(answer, text);
    card.append(head, answer);
    root.append(card);
    const log = typeof chatLog === "function" ? chatLog() : null;
    if (log) log.append(root);
    return root;
  }

  window.henadDual = { mode, setMode, payload, presets: PRESETS, renderPicker, createView, renderAll, savedSynthesis };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderPicker);
  else renderPicker();
})();
