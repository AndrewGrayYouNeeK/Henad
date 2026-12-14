/* Out-of-allowance "bark voice".
 *
 * When a signed-in account has used up its Henad voice allowance the server
 * answers a voice request with 402. Instead of going silent, each host then
 * "talks" in dog barks: Henad in a deeper, bigger-dog set, Nous in a lighter,
 * higher set. The written answer is unchanged. The barks are short bundled
 * clips (frontend/barks, sources in frontend/barks/SOURCES.md), so playing
 * them calls no voice service and uses no allowance.
 *
 * The barks are spread over roughly the time the reply would have taken to
 * say (text length), a short burst per sentence. They play through the same
 * per-host analyser the speaking shapes read, so the talking animations move
 * with them; without Web Audio they fall back to plain audio elements.
 *
 * The second playful reply is a short skit instead: both hosts speak in one shared
 * voice and argue over which of them is the real Henad (frontend/skits, recorded
 * once, so replaying it costs nothing). It plays through the same per-host
 * analysers, alternating hosts line by line.
 *
 * Plain script for the page (window.HenadBarkVoice) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadBarkVoice = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const VERSION = "bark-1";
  const BASE_URL = "/assets/barks/";
  /** Clip durations in seconds (as encoded), used to space the barks. */
  const CLIPS = {
    henad: [
      ["henad-1.mp3", 0.37],
      ["henad-2.mp3", 0.5],
      ["henad-3.mp3", 0.63],
      ["henad-4.mp3", 0.42],
      ["henad-5.mp3", 0.5],
    ],
    cohost: [
      ["nous-1.mp3", 0.37],
      ["nous-2.mp3", 0.31],
      ["nous-3.mp3", 0.29],
      ["nous-4.mp3", 0.21],
      ["nous-5.mp3", 0.31],
    ],
  };

  /**
   * The bundled skits: file, length, and each line's [start, end] seconds in the
   * file. Lines alternate between the hosts, Henad first.
   */
  const SKIT_URL = "/assets/skits/";
  const SKITS = {
    1: { file: "skit-1.mp3", duration: 10.24, lines: [[0, 0.98], [0.98, 2.38], [2.38, 3.98], [3.98, 5.41], [5.41, 7.01], [7.01, 10.19]] },
    2: { file: "skit-2.mp3", duration: 15.12, lines: [[0, 2.26], [2.26, 4.57], [4.57, 6.25], [6.25, 8.1], [8.1, 10.12], [10.12, 12.46], [12.46, 15.06]] },
    3: { file: "skit-3.mp3", duration: 14.11, lines: [[0, 2.31], [2.31, 3.45], [3.45, 5.5], [5.5, 7.44], [7.44, 9.91], [9.91, 11.39], [11.39, 14.04]] },
    4: { file: "skit-4.mp3", duration: 15.26, lines: [[0, 2.89], [2.89, 6.06], [6.06, 8.63], [8.63, 10.53], [10.53, 12.13], [12.13, 12.72], [12.72, 15.19]] },
  };

  function skitFor(index) {
    const n = Math.floor(Number(index));
    return SKITS[n] || SKITS[1];
  }

  /** Henad's voice reads about 16 characters a second (60,000 characters is about 65 minutes). */
  const CHARS_PER_SECOND = 16;
  const MIN_SECONDS = 0.6;
  /** A very long reply barks for at most this long per spoken block. */
  const MAX_SECONDS = 30;
  const BARK_GAP_SECONDS = 0.07;
  const TAIL_SECONDS = 0.12;

  function hostKey(host) {
    return host === "cohost" || host === "female" || host === "nous" ? "cohost" : "henad";
  }

  function hashSeed(text) {
    let h = 2166136261;
    const s = String(text || "");
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function rng(seed) {
    let a = seed >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Seconds the reply would take to say, bounded so barking never runs on forever. */
  function estimateSeconds(text) {
    const length = String(text || "").replace(/\s+/g, " ").trim().length;
    if (!length) return 0;
    return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, length / CHARS_PER_SECOND));
  }

  function sentencesOf(text) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return [];
    const parts = clean.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [clean];
    return parts.map((part) => part.trim()).filter(Boolean);
  }

  /**
   * Plan the barks for one spoken block. Pure and deterministic for the same
   * text and host. Returns {total, barks:[{at, clip, gain, rate, duration}]}:
   * start offsets in seconds, the clip index within the host's set, and small
   * volume / speed variations so it never sounds like one looped bark.
   */
  function planBarks(text, host, options) {
    const opts = options || {};
    const key = hostKey(host);
    const durations = Array.isArray(opts.durations) && opts.durations.length ? opts.durations : CLIPS[key].map((c) => c[1]);
    const total = estimateSeconds(text);
    if (!total) return { total: 0, barks: [] };
    const random = rng(hashSeed(key + "|" + text));
    const sentences = sentencesOf(text);
    const weights = sentences.map((s) => Math.max(1, s.length));
    const weightSum = weights.reduce((a, b) => a + b, 0);
    const barks = [];
    let cursor = 0;
    let previous = -1;
    let freeAt = 0.04;
    sentences.forEach((sentence, i) => {
      const slice = (total * weights[i]) / weightSum;
      const start = cursor;
      cursor += slice;
      // A burst per sentence: longer sentences get more barks, one to four.
      const count = Math.max(1, Math.min(4, Math.round(slice / 0.7)));
      for (let k = 0; k < count; k += 1) {
        let clip = Math.floor(random() * durations.length);
        if (durations.length > 1 && clip === previous) clip = (clip + 1 + Math.floor(random() * (durations.length - 1))) % durations.length;
        previous = clip;
        const slot = slice / count;
        const wanted = start + k * slot + random() * Math.min(0.25, slot * 0.35);
        const at = Math.max(wanted, freeAt);
        const rate = 0.95 + random() * 0.11;
        const length = durations[clip] / rate;
        // Skip a bark that would run past the end of the reply's time.
        if (at + length > total + 0.35 && barks.length) continue;
        barks.push({ at: Number(at.toFixed(3)), clip, gain: Number((0.75 + random() * 0.25).toFixed(3)), rate: Number(rate.toFixed(3)), duration: Number(length.toFixed(3)) });
        freeAt = at + length + BARK_GAP_SECONDS;
      }
    });
    const lastEnd = barks.reduce((max, b) => Math.max(max, b.at + b.duration), 0);
    return { total: Number(Math.max(total, lastEnd + TAIL_SECONDS).toFixed(3)), barks };
  }

  function createBarkVoice(options) {
    const opts = options || {};
    const win = opts.window || (typeof window !== "undefined" ? window : null);
    const player = opts.player || null;
    const fetchImpl = opts.fetch || (win && win.fetch ? win.fetch.bind(win) : null);
    const AudioCtor = opts.Audio || (win && win.Audio) || null;
    const baseUrl = opts.baseUrl || BASE_URL;
    const version = opts.version || VERSION;
    const buffers = {};
    let live = null; // {timers, sources, resolve}
    let generation = 0;

    function context() {
      try {
        const ctx = player && typeof player._context === "function" ? player._context() : null;
        return ctx && ctx.state === "running" ? ctx : null;
      } catch {
        return null;
      }
    }

    function urlFor(key, index) {
      return baseUrl + CLIPS[key][index][0] + "?v=" + version;
    }

    async function loadBuffers(key, ctx) {
      if (buffers[key]) return buffers[key];
      if (!fetchImpl) throw new Error("no fetch");
      const loaded = await Promise.all(
        CLIPS[key].map(async (clip, index) => {
          const response = await fetchImpl(urlFor(key, index), { credentials: "same-origin" });
          if (!response.ok) throw new Error("bark clip " + response.status);
          const bytes = await response.arrayBuffer();
          return new Promise((resolve, reject) => {
            if (ctx.decodeAudioData.length >= 2) ctx.decodeAudioData(bytes, resolve, reject);
            else ctx.decodeAudioData(bytes).then(resolve, reject);
          });
        }),
      );
      buffers[key] = loaded;
      return loaded;
    }

    function stop() {
      generation += 1;
      if (!live) return;
      const current = live;
      live = null;
      for (const timer of current.timers) clearTimeout(timer);
      for (const source of current.sources) {
        try {
          if (typeof source.stop === "function") source.stop();
          else if (typeof source.pause === "function") source.pause();
        } catch {
          // Already stopped.
        }
        try {
          if (typeof source.disconnect === "function") source.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      current.resolve("stopped");
    }

    /**
     * Bark one spoken block in the host's own set. Resolves "ended" when the
     * block's time is up, "stopped" when stop() or a newer block cut it off,
     * or "error" when the clips could not be loaded (the caller then just
     * carries on in text).
     */
    async function play(args) {
      const input = args || {};
      const key = hostKey(input.host);
      const onBark = typeof input.onBark === "function" ? input.onBark : () => undefined;
      stop();
      const mine = generation;
      const ctx = context();
      let decoded = null;
      if (ctx) {
        try {
          decoded = await loadBuffers(key, ctx);
        } catch {
          decoded = null;
        }
      }
      if (mine !== generation) return "stopped";
      const durations = decoded ? decoded.map((b) => b.duration) : undefined;
      const plan = planBarks(input.text, key, { durations });
      if (!plan.barks.length) return "ended";
      return new Promise((resolve) => {
        const timers = [];
        const sources = [];
        const session = { timers, sources, resolve };
        // Starting a block first cleared any earlier one; a newer call replaces this one.
        live = session;
        const finish = () => {
          if (live !== session) return;
          live = null;
          resolve("ended");
        };
        if (decoded) {
          const analyser = player && typeof player.analyserFor === "function" ? player.analyserFor(key) : null;
          const base = ctx.currentTime + 0.05;
          for (const bark of plan.barks) {
            const source = ctx.createBufferSource();
            source.buffer = decoded[bark.clip];
            source.playbackRate.value = bark.rate;
            const gain = ctx.createGain();
            gain.gain.value = bark.gain;
            source.connect(gain);
            gain.connect(analyser || ctx.destination);
            source.start(base + bark.at);
            sources.push(source);
            timers.push(setTimeout(() => onBark({ host: key, at: bark.at }), bark.at * 1000 + 50));
          }
        } else if (AudioCtor) {
          // No Web Audio (or not unlocked yet): plain audio elements, no meter data.
          for (const bark of plan.barks) {
            timers.push(
              setTimeout(() => {
                if (live !== session) return;
                try {
                  const el = new AudioCtor(urlFor(key, bark.clip));
                  el.volume = bark.gain;
                  el.playbackRate = bark.rate;
                  sources.push(el);
                  const started = el.play();
                  if (started && typeof started.catch === "function") started.catch(() => undefined);
                } catch {
                  // A blocked bark is simply skipped.
                }
                onBark({ host: key, at: bark.at });
              }, bark.at * 1000),
            );
          }
        } else {
          resolve("error");
          live = null;
          return;
        }
        timers.push(setTimeout(finish, plan.total * 1000 + 100));
      });
    }

    /**
     * Play one bundled skit (index 1-4). Resolves "ended" / "stopped" / "error"
     * like play(). onLine({host, index}) fires as each line starts.
     */
    async function playSkit(args) {
      const input = args || {};
      const skit = skitFor(input.index);
      const onLine = typeof input.onLine === "function" ? input.onLine : () => undefined;
      stop();
      const mine = generation;
      const ctx = context();
      const url = SKIT_URL + skit.file + "?v=" + version;
      let decoded = null;
      if (ctx && fetchImpl) {
        try {
          const response = await fetchImpl(url, { credentials: "same-origin" });
          if (!response.ok) throw new Error("skit " + response.status);
          const bytes = await response.arrayBuffer();
          decoded = await new Promise((resolve, reject) => {
            if (ctx.decodeAudioData.length >= 2) ctx.decodeAudioData(bytes, resolve, reject);
            else ctx.decodeAudioData(bytes).then(resolve, reject);
          });
        } catch {
          decoded = null;
        }
      }
      if (mine !== generation) return "stopped";
      if (!decoded && !AudioCtor) return "error";
      return new Promise((resolve) => {
        const timers = [];
        const sources = [];
        const session = { timers, sources, resolve };
        live = session;
        const hostAt = (i) => (i % 2 === 0 ? "henad" : "cohost");
        if (decoded) {
          const base = ctx.currentTime + 0.05;
          skit.lines.forEach(([from, to], i) => {
            const host = hostAt(i);
            const analyser = player && typeof player.analyserFor === "function" ? player.analyserFor(host) : null;
            const source = ctx.createBufferSource();
            source.buffer = decoded;
            source.connect(analyser || ctx.destination);
            source.start(base + from, from, Math.max(0.05, to - from));
            sources.push(source);
            timers.push(setTimeout(() => onLine({ host, index: i }), from * 1000 + 50));
          });
        } else {
          try {
            const el = new AudioCtor(url);
            sources.push(el);
            const started = el.play();
            if (started && typeof started.catch === "function") started.catch(() => undefined);
          } catch {
            // A blocked skit is simply skipped.
          }
          skit.lines.forEach(([from], i) => {
            timers.push(setTimeout(() => onLine({ host: hostAt(i), index: i }), from * 1000));
          });
        }
        timers.push(
          setTimeout(() => {
            if (live !== session) return;
            live = null;
            resolve("ended");
          }, skit.duration * 1000 + 150),
        );
      });
    }

    return { play, playSkit, stop, isPlaying: () => Boolean(live), _loadFor: (host) => loadBuffers(hostKey(host), context()) };
  }

  return { createBarkVoice, planBarks, skitFor, SKITS, estimateSeconds, hostKey, CLIPS, VERSION, BASE_URL, CHARS_PER_SECOND, MAX_SECONDS, MIN_SECONDS };
});
