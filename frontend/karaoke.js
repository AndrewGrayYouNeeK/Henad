/* Karaoke-style voice highlighting: the word being spoken lights up in the
 * speaking host's colour, words already spoken settle into a subtle read
 * state, and the chat follows the voice. Timing comes from the character
 * alignment returned with the synthesis call itself; when a clip has no
 * alignment (older cache), word timing is estimated from the clip length.
 *
 * Plain script for the page (window.HenadKaraoke) and CommonJS for tests.
 * No model or provider names appear anywhere in this UI.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadKaraoke = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------------------------------------------------------- pure timing */

  function tokenizeWords(text) {
    const words = [];
    const pattern = /\S+/g;
    const value = String(text || "");
    let match;
    while ((match = pattern.exec(value)) !== null) {
      words.push({ text: match[0], start: match.index, end: match.index + match[0].length });
    }
    return words;
  }

  /** Group per-character alignment into per-word timings (seconds). */
  function wordsFromAlignment(alignment) {
    if (!alignment || typeof alignment !== "object") return [];
    const chars = alignment.characters;
    const starts = alignment.character_start_times_seconds;
    const ends = alignment.character_end_times_seconds;
    if (!Array.isArray(chars) || !Array.isArray(starts) || !Array.isArray(ends)) return [];
    if (!chars.length || chars.length !== starts.length || chars.length !== ends.length) return [];
    const words = [];
    let word = null;
    for (let i = 0; i < chars.length; i += 1) {
      const ch = String(chars[i]);
      const start = Number(starts[i]);
      const end = Number(ends[i]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
      if (/^\s$/.test(ch)) {
        if (word) words.push(word);
        word = null;
        continue;
      }
      if (!word) word = { text: ch, start, end, charStart: i, charEnd: i + 1 };
      else {
        word.text += ch;
        word.end = end;
        word.charEnd = i + 1;
      }
    }
    if (word) words.push(word);
    return words;
  }

  function wordWeight(text) {
    const letters = String(text || "").replace(/[^A-Za-z0-9]/g, "").length;
    let weight = Math.max(1, letters);
    if (/[.!?…]$/.test(text)) weight += 3;
    else if (/[,;:]$/.test(text)) weight += 1.5;
    return weight;
  }

  /** No alignment: spread the clip length across words by length and pauses. */
  function estimatedWordTimings(words, duration) {
    const list = (Array.isArray(words) ? words : []).map((w) =>
      typeof w === "string" ? { text: w } : w,
    );
    const totalSeconds = Number(duration);
    if (!list.length || !Number.isFinite(totalSeconds) || totalSeconds <= 0) return [];
    const weights = list.map((w) => wordWeight(w.text));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
    let cursor = 0;
    return list.map((w, index) => {
      const span = (weights[index] / totalWeight) * totalSeconds;
      const timing = { text: w.text, start: cursor, end: cursor + span };
      cursor += span;
      return timing;
    });
  }

  /**
   * Timings for the words on screen. Real alignment wins; spoken and shown
   * word counts usually match, and when normalization expands a word or two
   * the shown words are mapped onto the spoken timeline by character
   * position so the highlight stays monotonic. Without alignment, estimate.
   */
  function buildWordTimings(displayWords, alignment, duration) {
    const display = (Array.isArray(displayWords) ? displayWords : []).map((w) =>
      typeof w === "string" ? { text: w } : w,
    );
    if (!display.length) return [];
    const spoken = wordsFromAlignment(alignment);
    if (spoken.length) {
      if (spoken.length === display.length) {
        return display.map((w, index) => ({
          text: w.text,
          start: spoken[index].start,
          end: spoken[index].end,
        }));
      }
      const spokenTotal = spoken.reduce((sum, w) => sum + Math.max(1, w.text.length), 0) || 1;
      const displayTotal = display.reduce((sum, w) => sum + Math.max(1, w.text.length), 0) || 1;
      const spokenMidpoints = [];
      let spokenCursor = 0;
      for (const w of spoken) {
        const len = Math.max(1, w.text.length);
        spokenMidpoints.push((spokenCursor + len / 2) / spokenTotal);
        spokenCursor += len;
      }
      let displayCursor = 0;
      let spokenIndex = 0;
      return display.map((w) => {
        const len = Math.max(1, w.text.length);
        const midpoint = (displayCursor + len / 2) / displayTotal;
        displayCursor += len;
        while (spokenIndex < spoken.length - 1 && spokenMidpoints[spokenIndex] < midpoint) {
          spokenIndex += 1;
        }
        return { text: w.text, start: spoken[spokenIndex].start, end: spoken[spokenIndex].end };
      });
    }
    return estimatedWordTimings(display, duration);
  }

  function indexAtTime(timings, seconds) {
    if (!Array.isArray(timings) || !timings.length) return -1;
    const t = Number(seconds);
    if (!Number.isFinite(t) || t < timings[0].start) return t >= 0 ? 0 : -1;
    let index = 0;
    for (let i = 0; i < timings.length; i += 1) {
      if (timings[i].start <= t) index = i;
      else break;
    }
    return index;
  }

  /* ------------------------------------------------------- browser follow */

  function normalizeText(value) {
    return String(value || "")
      .replace(/\[([^\]]+)\]\((?:https?:\/\/[^\s)]+)\)/g, "$1")
      .replace(/^\[Synthesis\]\s*/i, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function createController(doc, win) {
    let active = null;
    // Overlapping lines each get their own track so two hosts can be lit at
    // once; `active` stays the newest line track, which the follow-scroll
    // and the Follow voice button keep referring to.
    const tracks = new Map();
    let followButton = null;

    function reducedMotion() {
      try {
        return Boolean(win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
      } catch {
        return false;
      }
    }

    function scrollContainer() {
      return doc.getElementById("chat-log");
    }

    function ensureFollowButton() {
      if (followButton && followButton.isConnected) return followButton;
      followButton = doc.getElementById("karaoke-follow-voice");
      if (!followButton) {
        followButton = doc.createElement("button");
        followButton.id = "karaoke-follow-voice";
        followButton.type = "button";
        followButton.className = "karaoke-follow-btn";
        followButton.textContent = "Follow voice";
        followButton.setAttribute("aria-label", "Follow the voice being read aloud");
        const stage = doc.querySelector(".chat-stage") || doc.body;
        stage.append(followButton);
      }
      followButton.addEventListener("click", () => {
        if (!active) return;
        active.following = true;
        followButton.hidden = true;
        if (active.spans && active.spans[active.index]) {
          scrollWordIntoView(active.spans[active.index], true);
        }
        runLoop();
      });
      followButton.hidden = true;
      return followButton;
    }

    function pauseFollow() {
      if (!active || !active.following) return;
      active.following = false;
      ensureFollowButton().hidden = false;
    }

    function onUserScrollGesture() {
      pauseFollow();
    }

    function bindContainer(container) {
      if (!container || container.dataset.karaokeBound === "1") return;
      container.dataset.karaokeBound = "1";
      container.addEventListener("wheel", onUserScrollGesture, { passive: true });
      container.addEventListener("touchmove", onUserScrollGesture, { passive: true });
      container.addEventListener("pointerdown", (event) => {
        // A press on the scrollbar track is a manual scroll, not a tap in chat.
        try {
          const rect = container.getBoundingClientRect();
          if (event.clientX - rect.left > container.clientWidth) pauseFollow();
        } catch {
          // Geometry unavailable: the wheel/touch signals still apply.
        }
      });
    }

    function hostOfElement(element) {
      if (!element || typeof element.closest !== "function") return null;
      if (element.closest(".host-cohost, .dt-msg-cohost, .dt-side-cohost")) return "cohost";
      if (element.closest(".host-henad, .dt-msg-henad, .dt-side-henad")) return "henad";
      const card = element.closest("[data-host]");
      if (card && card.dataset && card.dataset.host) return card.dataset.host;
      return null;
    }

    function findTarget(text, host, explicit) {
      if (explicit && explicit.nodeType === 1) return explicit;
      const log = scrollContainer();
      if (!log) return null;
      const wanted = normalizeText(text);
      if (!wanted) return null;
      const candidates = log.querySelectorAll(
        "[data-speech], .dt-msg-text, .dt-answer, .bubble",
      );
      let best = null;
      let bestScore = -1;
      candidates.forEach((node) => {
        const holder =
          node.closest && node.closest("[data-speech]") ? node.closest("[data-speech]") : node;
        // A round message or the synthesis answer carries its own text; the
        // wider saved-speech label on an ancestor is for another turn.
        const ownText =
          node.classList.contains("dt-msg-text") || node.classList.contains("dt-answer");
        const raw =
          !ownText && holder && holder.dataset && holder.dataset.speech
            ? holder.dataset.speech
            : node.textContent;
        const candidateText = normalizeText(raw);
        if (!candidateText) return;
        let score = -1;
        if (candidateText === wanted) score = 100;
        else if (candidateText.includes(wanted) || wanted.includes(candidateText)) score = 60;
        else if (
          candidateText.startsWith(wanted.slice(0, 80)) ||
          wanted.startsWith(candidateText.slice(0, 80))
        ) {
          score = 30;
        }
        if (score < 0) return;
        const candidateHost = hostOfElement(node);
        if (host && candidateHost && candidateHost !== host) score -= 50;
        else if (host && candidateHost === host) score += 10;
        // Later matches win ties: playback almost always targets the newest reply.
        if (score >= bestScore) {
          bestScore = score;
          best = node;
        }
      });
      return bestScore >= 30 ? best : null;
    }

    function textRoot(candidate) {
      if (!candidate) return null;
      if (
        candidate.classList.contains("dt-msg-text") ||
        candidate.classList.contains("dt-answer") ||
        candidate.classList.contains("bubble")
      ) {
        return candidate;
      }
      return (
        candidate.querySelector(".dt-answer, .dt-msg-text, .bubble") || candidate
      );
    }

    function wrapWords(rootEl) {
      const walker = doc.createTreeWalker(rootEl, win.NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return win.NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (
            !parent ||
            parent.closest(
              "button, .message-actions, .chart-host, script, style, [data-karaoke-skip]",
            )
          ) {
            return win.NodeFilter.FILTER_REJECT;
          }
          return win.NodeFilter.FILTER_ACCEPT;
        },
      });
      const textNodes = [];
      let current;
      while ((current = walker.nextNode())) textNodes.push(current);
      const spans = [];
      for (const node of textNodes) {
        const fragment = doc.createDocumentFragment();
        for (const part of String(node.nodeValue).split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) {
            fragment.append(doc.createTextNode(part));
          } else {
            const span = doc.createElement("span");
            span.className = "karaoke-word";
            span.textContent = part;
            fragment.append(span);
            spans.push(span);
          }
        }
        node.parentNode.replaceChild(fragment, node);
      }
      return spans;
    }

    function unwrap(state) {
      if (!state.spans) return;
      for (const span of state.spans) {
        if (span.parentNode) span.replaceWith(doc.createTextNode(span.textContent));
      }
      if (state.root) {
        state.root.classList.remove(
          "karaoke-active",
          "karaoke-host-henad",
          "karaoke-host-cohost",
          "karaoke-interrupted",
        );
        try {
          state.root.normalize();
        } catch {
          // Root already detached.
        }
      }
      state.spans = null;
    }

    function scrollWordIntoView(span, force) {
      if (!span || !span.isConnected) return;
      try {
        // Only move when the word is leaving the comfortable middle of the
        // viewport. scrollIntoView scrolls whichever surface actually
        // scrolls on this layout — the chat log on wide screens, the page
        // itself on a phone — and follows across messages and host turns.
        const rect = span.getBoundingClientRect();
        const viewHeight = win.innerHeight || 0;
        if (!force && viewHeight) {
          const bandTop = viewHeight * 0.16;
          const bandBottom = viewHeight * 0.68;
          if (rect.top >= bandTop && rect.bottom <= bandBottom) return;
        }
        if (active) active.programmaticUntil = Date.now() + 700;
        if (typeof span.scrollIntoView === "function") {
          try {
            span.scrollIntoView({
              block: "center",
              inline: "nearest",
              behavior: reducedMotion() ? "auto" : "smooth",
            });
          } catch {
            span.scrollIntoView();
          }
          return;
        }
        const container = scrollContainer();
        if (container) container.scrollTop += rect.top - viewHeight * 0.38;
      } catch {
        // Layout unavailable (hidden view): highlighting still continues.
      }
    }

    function applyIndex(state, index) {
      if (!state.spans || index === state.index) return;
      state.index = index;
      state.spans.forEach((span, i) => {
        span.classList.toggle("is-current", i === index);
        span.classList.toggle("is-read", i < index);
      });
      if (state.following && index >= 0 && state.spans[index]) {
        scrollWordIntoView(state.spans[index], false);
      }
    }

    function trySetup(state) {
      const target = findTarget(state.text, state.host, state.element);
      if (!target) return false;
      const rootEl = textRoot(target);
      if (!rootEl) return false;
      state.root = rootEl;
      state.spans = wrapWords(rootEl);
      if (!state.spans.length) return false;
      const hostClass =
        state.host === "cohost" ? "karaoke-host-cohost" : "karaoke-host-henad";
      rootEl.classList.add("karaoke-active", hostClass);
      state.timings = buildWordTimings(
        state.spans.map((span) => span.textContent),
        state.alignment,
        state.audio && state.audio.duration,
      );
      return true;
    }

    function cancelLoop(state) {
      if (state.raf) win.cancelAnimationFrame(state.raf);
      state.raf = 0;
    }

    function runLoop(state) {
      const current = state || active;
      if (!current || current.paused || current.raf) return;
      state = current;
      const tick = () => {
        if (tracks.get(state.id) !== state) return;
        state.raf = 0;
        const audio = state.audio;
        if (!audio) return;
        if (audio.paused && !audio.ended) {
          // Pausing keeps the current word lit; play resumes the loop.
          state.paused = true;
          return;
        }
        if (state.spans && state.spans.length && !state.spans[0].isConnected) {
          // The reply was re-rendered under us (typing-in finished): rewrap.
          state.spans = null;
          state.timings = null;
          state.index = -1;
        }
        if (!state.spans && !trySetup(state)) {
          state.raf = win.requestAnimationFrame(tick);
          return;
        }
        if ((!state.timings || !state.timings.length) && state.spans) {
          state.timings = buildWordTimings(
            state.spans.map((span) => span.textContent),
            state.alignment,
            audio.duration,
          );
        }
        if (state.timings && state.timings.length) {
          applyIndex(state, indexAtTime(state.timings, audio.currentTime));
        }
        if (state.cutAtSec != null && audio.currentTime >= state.cutAtSec) {
          // Cut off mid-sentence: freeze here, with the words that never
          // got spoken visibly marked as unspoken (markInterrupted).
          markInterrupted(state.id);
          return;
        }
        if (!audio.ended) state.raf = win.requestAnimationFrame(tick);
      };
      state.raf = win.requestAnimationFrame(tick);
    }

    function detachAudio(state) {
      if (!state.audio || !state.onPause) return;
      state.audio.removeEventListener("pause", state.onPause);
      state.audio.removeEventListener("play", state.onPlay);
      state.audio.removeEventListener("ended", state.onEnded);
    }

    function clear(trackId) {
      if (trackId != null) {
        const state = tracks.get(trackId);
        if (!state) return;
        tracks.delete(trackId);
        cancelLoop(state);
        detachAudio(state);
        unwrap(state);
        if (active === state) {
          active = [...tracks.values()].pop() || null;
          if (!active && followButton) followButton.hidden = true;
        }
        return;
      }
      if (!tracks.size) {
        active = null;
        if (followButton) followButton.hidden = true;
        return;
      }
      for (const state of [...tracks.values()]) {
        cancelLoop(state);
        detachAudio(state);
        unwrap(state);
      }
      tracks.clear();
      active = null;
      if (followButton) followButton.hidden = true;
    }

    /** Freeze a track where it was cut off: unspoken words stay visible but
     * clearly marked, and the highlight never advances past the cut. */
    function markInterrupted(trackId) {
      const state = tracks.get(trackId || "main");
      if (!state || state.cutApplied) return;
      state.cutApplied = true;
      cancelLoop(state);
      if (state.spans) {
        state.spans.forEach((span, i) => {
          span.classList.toggle("is-current", i === state.index);
          if (i > state.index) span.classList.add("is-unspoken");
        });
      }
      if (state.root) state.root.classList.add("karaoke-interrupted");
    }

    function start(options) {
      startTrack("main", options);
    }

    function startTrack(trackId, options) {
      const id = trackId || "main";
      // The legacy single-line entry point replaces everything, as before;
      // a named track only replaces itself, so overlapping lines coexist.
      if (id === "main") clear();
      else clear(id);
      const opts = options || {};
      if (!opts.audio || !String(opts.text || "").trim()) return;
      const state = {
        id,
        audio: opts.audio,
        text: String(opts.text || ""),
        host: opts.host === "cohost" ? "cohost" : "henad",
        alignment: opts.alignment || null,
        element: opts.element || null,
        cutAtSec: typeof opts.cutAtSec === "number" ? opts.cutAtSec : null,
        cutApplied: false,
        root: null,
        spans: null,
        timings: null,
        index: -1,
        following: true,
        paused: Boolean(opts.audio.paused),
        raf: 0,
        programmaticUntil: 0,
        onPause: null,
        onPlay: null,
        onEnded: null,
      };
      state.onPause = () => {
        if (tracks.get(state.id) !== state) return;
        // A stop resolves and clears right after pausing; a plain pause
        // freezes here with the current word still highlighted.
        state.paused = true;
        cancelLoop(state);
      };
      state.onPlay = () => {
        if (tracks.get(state.id) !== state) return;
        state.paused = false;
        runLoop(state);
      };
      state.onEnded = () => {
        if (state.cutApplied) return;
        if (active === state) clear();
        else clear(state.id);
      };
      tracks.set(id, state);
      active = state;
      const container = scrollContainer();
      bindContainer(container);
      ensureFollowButton().hidden = true;
      state.audio.addEventListener("pause", state.onPause);
      state.audio.addEventListener("play", state.onPlay);
      state.audio.addEventListener("ended", state.onEnded);
      if (!state.paused) runLoop(state);
    }

    function pause() {
      if (!active) return;
      active.paused = true;
      cancelLoop(active);
    }

    function resume() {
      if (!active) return;
      active.paused = false;
      runLoop();
    }

    return {
      start,
      startTrack,
      clear,
      clearTrack: (trackId) => clear(trackId),
      markInterrupted,
      pause,
      resume,
      isActive: () => tracks.size > 0,
      isFollowing: () => Boolean(active && active.following),
      _findTarget: findTarget,
    };
  }

  const api = {
    tokenizeWords,
    wordsFromAlignment,
    estimatedWordTimings,
    buildWordTimings,
    indexAtTime,
    createController,
  };

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const controller = createController(document, window);
    api.start = controller.start;
    api.startTrack = controller.startTrack;
    api.clearTrack = controller.clearTrack;
    api.markInterrupted = controller.markInterrupted;
    api.clear = controller.clear;
    api.clearActive = controller.clear;
    api.pause = controller.pause;
    api.resume = controller.resume;
    api.isActive = controller.isActive;
    api.isFollowing = controller.isFollowing;
    api._controller = controller;
  }

  return api;
});
