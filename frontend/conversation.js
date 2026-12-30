/* Human conversation cues for the two hosts: occasional interruptions,
 * slight overlaps, listener sounds, shared laughs, breaths, sighs, fillers
 * and thinking sounds. Planning is pure and seeded, so the same exchange
 * always plans the same way and tests can measure how occasional it is.
 *
 * Sounds are tiny spoken clips fetched once through the normal voice path
 * and then replayed from the server cache forever; the words for each sound
 * live in SOUND_LIBRARY below (mirrored by src/voice/sounds.py for the
 * one-time warm-up). No model or provider names appear anywhere in this UI.
 *
 * Plain script for the page (window.HenadConversation) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadConversation = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ------------------------------------------------------- sound library */

  /* Each kind has several spoken variants so the same sound never repeats
   * back to back. `volume` is relative to the speaking host (listener sounds
   * stay quiet underneath). `clip` sounds are fetched as short clips;
   * breath is a clip too (a soft in-breath reads as text the voice can say). */
  const SOUND_LIBRARY = {
    breath: { display: "", volume: 0.5, texts: ["Hhh.", "Hh.", "Hhh..."] },
    sigh: { display: "sigh", volume: 0.55, texts: ["Ahh...", "Hhh, yeah.", "Ohh..."] },
    uh: { display: "uh", volume: 0.7, texts: ["Uh...", "Uh, well...", "Er..."] },
    um: { display: "um", volume: 0.7, texts: ["Um...", "Umm...", "Um, so..."] },
    hmm: { display: "hmm", volume: 0.6, texts: ["Hmm.", "Hmmm.", "Hmm hmm."] },
    mmhm: { display: "mm-hm", volume: 0.6, texts: ["Mm-hm.", "Mm hmm.", "Mhm."] },
    right: { display: "right", volume: 0.6, texts: ["Right.", "Right, right.", "Yeah, right."] },
    yeah: { display: "yeah", volume: 0.65, texts: ["Yeah yeah yeah.", "Yeah, yeah.", "Yeah!"] },
    oh: { display: "oh", volume: 0.65, texts: ["Oh.", "Oh!", "Ohh."] },
    huh: { display: "huh?", volume: 0.65, texts: ["Huh?", "Hmm?", "Wait, huh?"] },
    ahh: { display: "ahh", volume: 0.6, texts: ["Ahh.", "Ah, okay.", "Ahh, I see."] },
    whoa: { display: "whoa", volume: 0.7, texts: ["Whoa.", "Whoa, okay.", "Oh, whoa."] },
    chuckle: { display: "chuckle", volume: 0.7, texts: ["Ha.", "Heh.", "Haha, sorry."] },
    laugh: { display: "laugh", volume: 0.8, texts: ["Ha ha ha.", "Haha!", "Ha, ha ha."] },
    scoff: { display: "scoff", volume: 0.6, texts: ["Pfft.", "Hmph.", "Tch."] },
    tsk: { display: "tsk", volume: 0.55, texts: ["Tsk.", "Tsk tsk.", "Ah, tsk."] },
    thinking: { display: "hmm, let me think", volume: 0.7, texts: ["Hmm, let me think...", "Hmm...", "Let me think..."] },
    gasp: { display: "gasp", volume: 0.7, texts: ["Ah!", "Oh!", "Hah!"] },
    well: { display: "well", volume: 0.7, texts: ["Well...", "Well, so...", "Okay, well..."] },
    mm: { display: "mm-mm", volume: 0.6, texts: ["Mm-mm.", "Mm mm.", "Mm-mm, no."] },
    nah: { display: "nah", volume: 0.65, texts: ["Nah.", "Nah, nah.", "Eh, nah."] },
    ugh: { display: "ugh", volume: 0.6, texts: ["Ugh.", "Ugh, okay.", "Oh, ugh."] },
    exhale: { display: "sigh", volume: 0.6, texts: ["Hhh...", "Ohh, come on...", "Haaa..."] },
    comeon: { display: "come on", volume: 0.7, texts: ["Come on.", "Oh, come on.", "Come on, really?"] },
    eh: { display: "eh...", volume: 0.6, texts: ["Eh...", "Eh?", "Ehh..."] },
    waitwhat: { display: "wait, what?", volume: 0.7, texts: ["Wait, what?", "What?", "Hold on, what?"] },
    nonono: { display: "no no no", volume: 0.7, texts: ["No no no.", "No, no.", "Nope, no."] },
    okaay: { display: "okaaay", volume: 0.65, texts: ["Okaaay...", "Okayy...", "Okaaay."] },
  };
  /* Playful-skeptical listener sounds: only ever planned when the next
   * speaker actually disagrees with what is being said (see planConversation),
   * never at random and never as an insult. */
  const SKEPTICAL_KINDS = ["mm", "nah", "ugh", "exhale", "comeon", "eh", "waitwhat", "nonono", "okaay", "scoff"];
  const SOUND_KINDS = Object.keys(SOUND_LIBRARY);

  function soundText(kind, variant) {
    const entry = SOUND_LIBRARY[kind];
    if (!entry) return "";
    const index = Math.abs(Math.floor(Number(variant) || 0)) % entry.texts.length;
    return entry.texts[index];
  }

  /* ------------------------------------------------------------ seeded rng */

  function hashSeed(value) {
    const text = String(value || "");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function seededRandom(seed) {
    let state = hashSeed(seed) || 1;
    return function next() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  /* ------------------------------------------------------- emotion reading */

  const SURPRISE = /\b(wow|whoa|really\?|no way|actually\?|seriously\?|incredible|amazing|unexpected)\b/i;
  const DISAGREE = /^\s*(but|hold on|wait|no[,.\s]|actually|hang on|well, actually)\b/i;
  const SOMBRE = /\b(unfortunately|sadly|sorry|tough|hard|loss|grief|worried|risk|danger)\b/i;
  const AMUSING = /\b(haha|ha ha|funny|hilarious|laugh|joke that|ridiculous in a good way)\b/i;
  const QUESTION = /\?\s*$/;

  function emotionOf(text) {
    const value = String(text || "");
    if (AMUSING.test(value)) return "amused";
    if (SURPRISE.test(value)) return "surprised";
    if (DISAGREE.test(value)) return "disagreement";
    if (SOMBRE.test(value)) return "sombre";
    if (QUESTION.test(value.trim())) return "curious";
    return "neutral";
  }

  function wordCount(text) {
    return String(text || "").trim().split(/\s+/).filter(Boolean).length;
  }

  /* ------------------------------------------------------------- planning */

  const BACKCHANNEL_BY_EMOTION = {
    neutral: ["mmhm", "hmm", "right"],
    curious: ["hmm", "mmhm", "ahh"],
    surprised: ["gasp", "oh", "whoa", "huh"],
    disagreement: ["hmm", "eh", "okaay", "mm"],
    sombre: ["mmhm", "sigh", "ahh"],
    amused: ["chuckle", "mmhm", "yeah"],
  };

  /**
   * Plan one multi-host exchange. `lines`: [{host, text, element?, disagree?,
   * laughOk?, thinking?}]. Returns one plan per line:
   *   leadIn       a breath/filler/thinking sound the speaker makes first
   *   backchannels listener sounds from the *other* host while this line plays
   *   overlapSec   start this line this early over the previous line's tail
   *   interruptsPrev  cut the previous line off as this line starts
   *   laughWith    both hosts laugh together as this line lands
   * Handoffs overlap. When the next host jumps in on a disagreement or a
   * later conversational turn, the speaking host is cut off mid-sentence.
   * The listening host still reacts with overlapping sounds.
   */
  function planConversation(lines, options) {
    const list = Array.isArray(lines) ? lines : [];
    const opts = options || {};
    const random = seededRandom(opts.seed != null ? opts.seed : list.map((l) => l && l.text).join("|"));
    const used = new Map(); // kind -> Set of variants already used
    const lastKindAt = new Map();
    let interruptUsed = false;
    let laughUsed = false;
    let backchannelStreak = 0;

    const pickVariant = (kind, lineIndex) => {
      const entry = SOUND_LIBRARY[kind];
      if (!entry) return 0;
      if (!used.has(kind)) used.set(kind, new Set());
      const seen = used.get(kind);
      const fresh = entry.texts.map((_, i) => i).filter((i) => !seen.has(i));
      const pool = fresh.length ? fresh : entry.texts.map((_, i) => i);
      const variant = pool[Math.floor(random() * pool.length)];
      seen.add(variant);
      lastKindAt.set(kind, lineIndex);
      return variant;
    };
    const cooledDown = (kind, lineIndex) => (lastKindAt.get(kind) || -10) < lineIndex - 1;
    const sound = (kind, lineIndex) => {
      const entry = SOUND_LIBRARY[kind];
      const variant = pickVariant(kind, lineIndex);
      return { kind, variant, text: entry.texts[variant], display: entry.display, volume: entry.volume };
    };

    return list.map((line, index) => {
      const host = line && line.host === "cohost" ? "cohost" : "henad";
      const text = String((line && line.text) || "");
      const emotion = (line && line.emotion) || emotionOf(text);
      const words = wordCount(text);
      const prev = index > 0 ? list[index - 1] : null;
      const hostChanged = Boolean(prev) && (prev.host === "cohost" ? "cohost" : "henad") !== host;
      const plan = { host, leadIn: null, backchannels: [], overlapSec: 0, interruptsPrev: null, laughWith: null };

      // Handoffs overlap. A disagreement, or a later jump-in, cuts the
      // speaking host off mid-sentence so the other host actually interrupts.
      const prevWords = prev ? wordCount(prev.text) : 0;
      // The next host jumps in and cuts the speaking host off mid-sentence.
      if (hostChanged && prevWords >= 8 && !interruptUsed) {
        plan.interruptsPrev = { by: host, atWordRatio: 0.48 + random() * 0.22 };
        interruptUsed = true;
      } else if (hostChanged) {
        plan.overlapSec = 0.28 + random() * 0.18;
      }

      // Lead-in: a breath before speaking, sometimes a filler or a thinking
      // sound. Never two exchanges in a row with the same lead kind.
      if (words >= 4) {
        const roll = random();
        if (line && line.thinking && roll < 0.5 && cooledDown("thinking", index)) {
          plan.leadIn = sound("thinking", index);
        } else if (emotion === "sombre" && roll < 0.3 && cooledDown("sigh", index)) {
          plan.leadIn = sound("sigh", index);
        } else if (roll < 0.2 && cooledDown("breath", index)) {
          plan.leadIn = sound("breath", index);
        } else if (roll < 0.3) {
          const kind = random() < 0.5 ? "uh" : "um";
          if (cooledDown(kind, index)) plan.leadIn = sound(kind, index);
        }
      }

      // Skeptical listener sounds: the *next* speaker is the listener here,
      // and only makes one when their own coming line actually disagrees
      // with this line (its disagree flag or a hold-on/but/actually opening).
      // It lands late in the line, so it can lead straight into their reply
      // — or into cutting this line off. Playful-skeptical, never rude:
      // the pool is doubtful sounds, not insults, and either host uses it
      // only about a claim, never about the person.
      const next = list[index + 1];
      const nextHost = next && next.host === "cohost" ? "cohost" : "henad";
      const nextDisagrees = Boolean(
        next && nextHost !== host && (next.disagree || emotionOf(next.text) === "disagreement"),
      );
      let skeptical = null;
      if (nextDisagrees && words >= 8 && random() < 0.45) {
        const pool = SKEPTICAL_KINDS.filter((k) => cooledDown(k, index));
        if (pool.length) {
          const kind = pool[Math.floor(random() * pool.length)];
          skeptical = {
            by: nextHost,
            atRatio: 0.6 + random() * 0.25,
            skeptical: true,
            ...sound(kind, index),
          };
          plan.backchannels.push(skeptical);
          backchannelStreak += 1;
        }
      }

      // Listener sounds from the other host while this one talks: only on a
      // line long enough to react during, never three lines running.
      if (!skeptical && words >= 4) {
        const pool = (BACKCHANNEL_BY_EMOTION[emotion] || BACKCHANNEL_BY_EMOTION.neutral).filter((k) =>
          cooledDown(k, index),
        );
        const fallback = BACKCHANNEL_BY_EMOTION[emotion] || BACKCHANNEL_BY_EMOTION.neutral;
        const choices = pool.length ? pool : fallback;
        const kind = choices[Math.floor(random() * choices.length)];
        plan.backchannels.push({
          by: host === "cohost" ? "henad" : "cohost",
          atRatio: 0.35 + random() * 0.4,
          ...sound(kind, index),
        });
        backchannelStreak += 1;
      } else if (words >= 4) {
        backchannelStreak = 0;
      }

      // Shared laugh: only when the moment is actually amusing, at most once.
      const laughOk = Boolean(line && line.laughOk) || emotion === "amused";
      if (laughOk && !laughUsed && random() < 0.5) {
        plan.laughWith = {
          hosts: ["henad", "cohost"],
          atRatio: 0.85,
          ...sound(random() < 0.5 ? "laugh" : "chuckle", index),
        };
        laughUsed = true;
      }
      return plan;
    });
  }

  /* -------------------------------------------------- interrupt truncation */

  /** The spoken text cut at a word boundary, ending the way people get cut off. */
  function interruptedText(text, keepWords) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    const keep = Math.max(1, Math.min(words.length - 1, Math.floor(keepWords) || 1));
    return `${words.slice(0, keep).join(" ")}—`;
  }

  /**
   * Where a clip is cut, in seconds and words, using the same timing the
   * karaoke highlight uses: real alignment when present, an estimate from
   * the clip length otherwise. `karaoke` is the HenadKaraoke module (or any
   * object with buildWordTimings); it is injected so this file stays pure.
   */
  function cutPoint(entry, cutSec, karaoke) {
    const duration = Number(entry && entry.duration) || 0;
    const at = Math.max(0.05, Math.min(cutSec || 0, Math.max(0.05, duration - 0.05)));
    const displayWords = String((entry && entry.text) || "").trim().split(/\s+/).filter(Boolean);
    let timings = [];
    if (karaoke && typeof karaoke.buildWordTimings === "function") {
      timings = karaoke.buildWordTimings(displayWords, entry && entry.alignment, duration) || [];
    }
    let wordIndex = -1;
    for (let i = 0; i < timings.length; i += 1) {
      if (timings[i].start < at) wordIndex = i;
      else break;
    }
    if (wordIndex < 0 && displayWords.length) {
      wordIndex = Math.max(0, Math.floor((at / Math.max(duration, 0.01)) * displayWords.length) - 1);
    }
    return {
      cutSec: at,
      wordIndex,
      spokenText: interruptedText(entry && entry.text, wordIndex + 1),
      totalWords: displayWords.length,
    };
  }

  /* -------------------------------------------------------------- schedule */

  const MAX_CONCURRENT = 3; // iOS-friendly: line + listener sound + early next line

  /**
   * Lay planned lines on one timeline. `entries`: [{host, text, duration,
   * alignment}] in speaking order. Returns per-line {start, end, cutEnd,
   * interruptedBy, cut} plus flat `sounds` events (lead-ins, backchannels,
   * shared laughs) with absolute start times. Concurrency never exceeds
   * MAX_CONCURRENT: a listener sound that would break the cap is dropped.
   */
  function buildSchedule(entries, plans, karaoke) {
    const list = Array.isArray(entries) ? entries : [];
    const planList = Array.isArray(plans) ? plans : [];
    const lines = [];
    const sounds = [];
    let cursor = 0;

    list.forEach((entry, index) => {
      const plan = planList[index] || {};
      const duration = Math.max(0.1, Number(entry && entry.duration) || 0.1);
      let start = cursor;
      if (index > 0 && plan.interruptsPrev && lines[index - 1]) {
        const prev = lines[index - 1];
        const prevEntry = list[index - 1];
        const ratio = Math.min(0.8, Math.max(0.4, Number(plan.interruptsPrev.atWordRatio) || 0.65));
        const prevDuration = Math.max(0.1, Number(prevEntry && prevEntry.duration) || 0.1);
        start = prev.start + prevDuration * ratio;
        prev.cut = cutPoint(prevEntry, start - prev.start, karaoke);
        prev.cutEnd = start;
        prev.interruptedBy = plan.interruptsPrev.by || entry.host;
      } else if (index > 0 && plan.overlapSec > 0 && lines[index - 1]) {
        start = Math.max(lines[index - 1].start + 0.2, cursor - Math.min(plan.overlapSec, 1));
      }
      const line = { index, host: entry.host, start, end: start + duration, cutEnd: null, cut: null, interruptedBy: null };
      lines.push(line);
      cursor = line.end;

      if (plan.leadIn) {
        sounds.push({ ...plan.leadIn, by: entry.host, start: Math.max(0, start - 0.35), lineIndex: index, role: "lead-in" });
        line.start = start; // the lead-in sits in the beat just before the line
      }
      for (const back of plan.backchannels || []) {
        sounds.push({ ...back, start: start + duration * (back.atRatio || 0.5), lineIndex: index, role: "backchannel" });
      }
      if (plan.laughWith) {
        for (const host of plan.laughWith.hosts || [entry.host]) {
          sounds.push({
            kind: plan.laughWith.kind,
            variant: plan.laughWith.variant,
            text: plan.laughWith.text,
            display: plan.laughWith.display,
            volume: plan.laughWith.volume,
            by: host,
            start: start + duration * (plan.laughWith.atRatio || 0.85),
            lineIndex: index,
            role: "laugh",
          });
        }
      }
    });

    // Enforce the concurrency cap: sweep sounds in time order and drop any
    // that would put more than MAX_CONCURRENT voices in the air at once.
    const spans = lines.map((l) => ({ start: l.start, end: l.cutEnd != null ? l.cutEnd : l.end }));
    const accepted = [];
    for (const event of sounds.slice().sort((a, b) => a.start - b.start)) {
      const overlapping =
        spans.filter((s) => s.start <= event.start && event.start < s.end).length +
        accepted.filter((s) => s.start <= event.start && event.start < s.start + 0.8).length;
      if (overlapping < MAX_CONCURRENT) accepted.push(event);
    }
    return { lines, sounds: accepted.sort((a, b) => a.start - b.start) };
  }

  /* ------------------------------------------------------- server cue intake */

  const CUE_KINDS = new Set(SOUND_KINDS);

  /** Sanitize a cue object that arrived with a generated message. */
  function normalizeCue(raw) {
    if (!raw || typeof raw !== "object") return null;
    const kind = typeof raw.kind === "string" ? raw.kind.toLowerCase() : "";
    if (!CUE_KINDS.has(kind)) return null;
    const entry = SOUND_LIBRARY[kind];
    const variant = Math.abs(Math.floor(Number(raw.variant) || 0)) % entry.texts.length;
    return {
      kind,
      variant,
      text: entry.texts[variant],
      display: entry.display,
      volume: entry.volume,
      atRatio: Math.min(0.95, Math.max(0.05, Number(raw.atRatio) || 0.5)),
      role: ["lead-in", "backchannel", "laugh"].includes(raw.role) ? raw.role : "backchannel",
      skeptical: raw.skeptical === true,
    };
  }

  /** Keep streaming debate turns only while this reply is still the live one. */
  function debateStreamLive(speechLive) {
    return speechLive === true;
  }

  return {
    SOUND_LIBRARY,
    SOUND_KINDS,
    SKEPTICAL_KINDS,
    soundText,
    hashSeed,
    seededRandom,
    emotionOf,
    planConversation,
    interruptedText,
    cutPoint,
    buildSchedule,
    normalizeCue,
    MAX_CONCURRENT,
    debateStreamLive,
  };
});
