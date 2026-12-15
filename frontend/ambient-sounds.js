/* Ambient room sounds between the hosts' spoken turns.
 *
 * A very quiet door, page turn, chair creak, pen tap, paper shuffle or cup
 * clink now and then fills the pause between one host finishing and the next
 * one starting, so back-to-back answers feel like one live conversation.
 *
 * Rules (all enforced in createAmbient().beforeTurn, tested in
 * deploy/cloudflare/test/ambientSounds.test.ts):
 *  - A sound plays only in a real gap: after a host's voice clip has fully
 *    ended and before the next host's voice clip starts. Never during speech.
 *  - The next turn waits for the sound to finish (every clip is 1.1 s or less);
 *    a hard stop with a 60 ms fade covers a clip that fails to end.
 *  - About one gap in four gets a sound, never two gaps in a row, and never
 *    the same sound twice in a row. A short random delay sits inside the gap.
 *  - Only while real voice is playing: nothing in text-only, guest, out-of-voice
 *    (barks, skit, locked) or after the voice is stopped.
 *
 * ONE PLACE TO CHANGE THE SETTINGS: the AMBIENT_CONFIG block just below. For
 * testing, a browser can override any of these keys without a deploy:
 *   localStorage.setItem("henadAmbient", "off")                // turn off
 *   localStorage.setItem("henadAmbient", '{"chancePerGap":0.5}') // more often
 * and localStorage.removeItem("henadAmbient") goes back to the defaults.
 *
 * Sounds are bundled files (frontend/ambient, sources in
 * frontend/ambient/SOURCES.md), so playing them calls no voice service and
 * uses no voice allowance.
 *
 * Plain script for the page (window.HenadAmbient) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadAmbient = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STORAGE_KEY = "henadAmbient";

  const AMBIENT_CONFIG = {
    /** Master switch. */
    enabled: true,
    /** Chance that a gap between two turns gets a sound (0 to 1). 0.25 is about one gap in four. */
    chancePerGap: 0.25,
    /** Silent gaps required after a sound before another can play. 1 means never two gaps in a row. */
    minGapsBetween: 1,
    /** Loudness of the sound in dB below full scale of the bundled clips. The clips are levelled to speech
     *  loudness, so -23 sits about 23 dB under the voices (the target range is -20 to -25). */
    volumeDb: -23,
    /** Random wait inside the gap before the sound starts, in milliseconds. */
    delayMinMs: 80,
    delayMaxMs: 350,
    /** Short pause after the sound, before the next voice starts. */
    tailMs: 120,
    /** A sound is only used when the previous voice clip ended this recently, so it is a gap in one exchange. */
    maxGapAgeMs: 8000,
    /** Hard stop (with a quick fade) if a clip has not ended after this long. */
    maxSoundMs: 1500,
    baseUrl: "/assets/ambient/",
    /** The sound list: id, file, length in milliseconds (as encoded). */
    sounds: [
      { id: "door-soft", file: "door-soft.mp3", ms: 540 },
      { id: "door-latch", file: "door-latch.mp3", ms: 540 },
      { id: "page-turn", file: "page-turn.mp3", ms: 468 },
      { id: "page-flick", file: "page-flick.mp3", ms: 432 },
      { id: "chair-creak", file: "chair-creak.mp3", ms: 576 },
      { id: "chair-shift", file: "chair-shift.mp3", ms: 324 },
      { id: "paper-shuffle", file: "paper-shuffle.mp3", ms: 1044 },
      { id: "cup-clink", file: "cup-clink.mp3", ms: 648 },
      { id: "book-set-down", file: "book-set-down.mp3", ms: 252 },
      { id: "pen-taps", file: "pen-taps.mp3", ms: 432 },
      { id: "key-tap", file: "key-tap.mp3", ms: 252 },
    ],
  };

  const FADE_SECONDS = 0.06;

  function clamp(value, low, high, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(high, Math.max(low, n));
  }

  /** The defaults with the localStorage override (if any) laid over them. Always safe values. */
  function effectiveConfig(base, storage) {
    const cfg = { ...(base || AMBIENT_CONFIG) };
    let raw = null;
    try {
      raw = storage && typeof storage.getItem === "function" ? storage.getItem(STORAGE_KEY) : null;
    } catch {
      raw = null;
    }
    if (raw) {
      const text = String(raw).trim();
      if (text === "off" || text === "0" || text === "false") {
        cfg.enabled = false;
      } else if (text === "on" || text === "1" || text === "true") {
        cfg.enabled = true;
      } else {
        try {
          const over = JSON.parse(text);
          if (over && typeof over === "object") {
            for (const key of ["enabled", "chancePerGap", "minGapsBetween", "volumeDb", "delayMinMs", "delayMaxMs", "tailMs", "maxGapAgeMs", "maxSoundMs"]) {
              if (over[key] !== undefined) cfg[key] = over[key];
            }
          }
        } catch {
          // Not valid JSON: keep the defaults.
        }
      }
    }
    cfg.enabled = cfg.enabled === true;
    cfg.chancePerGap = clamp(cfg.chancePerGap, 0, 1, 0.25);
    cfg.minGapsBetween = Math.round(clamp(cfg.minGapsBetween, 0, 20, 1));
    cfg.volumeDb = clamp(cfg.volumeDb, -40, -12, -23);
    cfg.delayMinMs = clamp(cfg.delayMinMs, 0, 3000, 80);
    cfg.delayMaxMs = Math.max(cfg.delayMinMs, clamp(cfg.delayMaxMs, 0, 3000, 350));
    cfg.tailMs = clamp(cfg.tailMs, 0, 2000, 120);
    cfg.maxGapAgeMs = clamp(cfg.maxGapAgeMs, 500, 60000, 8000);
    cfg.maxSoundMs = clamp(cfg.maxSoundMs, 200, 1500, 1500);
    cfg.sounds = Array.isArray(cfg.sounds) ? cfg.sounds.filter((s) => s && s.id && s.file) : [];
    return cfg;
  }

  function dbToGain(db) {
    return Math.pow(10, Number(db) / 20);
  }

  /**
   * The scheduler. Pure logic: the page (or a test) supplies the sound player,
   * the random source and the clock.
   *
   * options: { config, storage, random, now, sleep, playSound, wrap }
   *   playSound(sound, gain) -> { done: Promise, stop(): void }   starts one clip
   *   wrap(fn) -> Promise   optional: runs the sound inside the page's audio queue (mutes the mic)
   */
  function createAmbient(options) {
    const opts = options || {};
    const random = opts.random || Math.random;
    const now = opts.now || (() => Date.now());
    const sleep = opts.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const wrap = opts.wrap || ((fn) => fn());
    let gapsSinceSound = Infinity;
    let lastSoundId = null;
    let lastTurnEndAt = null;
    let generation = 0;
    let current = null;

    function config() {
      return effectiveConfig(opts.config, opts.storage);
    }

    /** A host's voice clip has fully ended. */
    function noteTurnEnd() {
      lastTurnEndAt = now();
    }

    /** Cut any sound that is playing now (with a quick fade) and drop pending ones. */
    function stop() {
      generation += 1;
      if (current) {
        const live = current;
        current = null;
        try {
          live.stop();
        } catch {
          // Already over.
        }
      }
    }

    /** A new question or a new exchange: nothing counts as "between turns" until a clip ends again. */
    function reset() {
      stop();
      lastTurnEndAt = null;
    }

    function pick(cfg) {
      const pool = cfg.sounds.filter((s) => s.id !== lastSoundId);
      if (!pool.length) return null;
      return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
    }

    /**
     * Called when the next host's voice clip is ready to start. Resolves when
     * the gap is over (immediately when no sound is chosen): the caller then
     * starts the voice. Returns {played: id|null, reason}.
     */
    async function beforeTurn(context) {
      const ctx = context || {};
      const voiceActive = typeof ctx.voiceActive === "function" ? ctx.voiceActive : () => ctx.voiceActive !== false;
      const cfg = config();
      if (!cfg.enabled) return { played: null, reason: "disabled" };
      if (ctx.outOfVoice) return { played: null, reason: "out-of-voice" };
      if (!voiceActive()) return { played: null, reason: "voice-off" };
      if (lastTurnEndAt == null || now() - lastTurnEndAt > cfg.maxGapAgeMs) return { played: null, reason: "not-a-gap" };
      if (!cfg.sounds.length) return { played: null, reason: "no-sounds" };
      // This is a real gap between two turns.
      if (gapsSinceSound < cfg.minGapsBetween) {
        gapsSinceSound += 1;
        return { played: null, reason: "spacing" };
      }
      if (random() >= cfg.chancePerGap) {
        gapsSinceSound += 1;
        return { played: null, reason: "chance" };
      }
      const sound = pick(cfg);
      if (!sound) return { played: null, reason: "no-sounds" };
      const mine = generation;
      const delay = cfg.delayMinMs + random() * (cfg.delayMaxMs - cfg.delayMinMs);
      await sleep(delay);
      if (mine !== generation || !voiceActive()) return { played: null, reason: "cancelled" };
      let handle = null;
      try {
        await wrap(async () => {
          if (mine !== generation || !voiceActive()) return;
          handle = opts.playSound(sound, dbToGain(cfg.volumeDb));
          if (!handle) return;
          current = handle;
          let timer = null;
          const cap = new Promise((resolve) => {
            timer = setTimeout(resolve, cfg.maxSoundMs + 150);
          });
          try {
            await Promise.race([handle.done, cap]);
          } finally {
            clearTimeout(timer);
          }
          // A clip that did not end by itself is faded out; this is a no-op for one that did.
          try {
            handle.stop();
          } catch {
            // Already over.
          }
          if (current === handle) current = null;
        });
      } catch {
        if (current === handle) current = null;
        return { played: null, reason: "error" };
      }
      if (!handle) return { played: null, reason: "cancelled" };
      gapsSinceSound = 0;
      lastSoundId = sound.id;
      if (mine === generation && cfg.tailMs > 0) await sleep(cfg.tailMs);
      return { played: sound.id, reason: "played" };
    }

    return { beforeTurn, noteTurnEnd, stop, reset, config };
  }

  /**
   * The page's sound player: bundled clips decoded once and played through a Web Audio gain
   * (phone browsers ignore the volume of a plain audio element). Without Web Audio it plays nothing.
   */
  function createWebPlayer(options) {
    const opts = options || {};
    const win = opts.window || (typeof window !== "undefined" ? window : null);
    const baseUrl = opts.baseUrl || AMBIENT_CONFIG.baseUrl;
    const buffers = new Map();
    const loading = new Map();
    let ctx = null;

    function supported() {
      return Boolean(win && (win.AudioContext || win.webkitAudioContext));
    }

    /** Create/resume the context. Call from a real tap. */
    function unlock() {
      if (!supported()) return false;
      try {
        if (!ctx) {
          const Ctor = win.AudioContext || win.webkitAudioContext;
          ctx = new Ctor();
        }
        if (ctx.state === "suspended") {
          const pending = ctx.resume();
          if (pending && typeof pending.catch === "function") pending.catch(() => undefined);
        }
        return ctx.state !== "closed";
      } catch {
        return false;
      }
    }

    function load(sound) {
      if (buffers.has(sound.id)) return Promise.resolve(buffers.get(sound.id));
      if (loading.has(sound.id)) return loading.get(sound.id);
      if (!ctx || typeof win.fetch !== "function") return Promise.resolve(null);
      const pending = win
        .fetch(baseUrl + sound.file)
        .then((response) => (response.ok ? response.arrayBuffer() : null))
        .then(
          (bytes) =>
            bytes
              ? new Promise((resolve) => {
                  try {
                    const maybe = ctx.decodeAudioData(bytes, resolve, () => resolve(null));
                    if (maybe && typeof maybe.then === "function") maybe.then(resolve, () => resolve(null));
                  } catch {
                    resolve(null);
                  }
                })
              : null,
        )
        .catch(() => null)
        .then((buffer) => {
          loading.delete(sound.id);
          if (buffer) buffers.set(sound.id, buffer);
          return buffer;
        });
      loading.set(sound.id, pending);
      return pending;
    }

    /** Fetch and decode the whole list in the background (tiny files), after the first tap. */
    function preload(sounds) {
      if (!ctx) return;
      for (const sound of sounds || []) load(sound);
    }

    /** Start one clip now. Returns {done, stop} or null when it is not ready (never waits for a download). */
    function play(sound, gain) {
      if (!ctx || ctx.state !== "running") return null;
      const buffer = buffers.get(sound.id);
      if (!buffer) {
        load(sound);
        return null;
      }
      const source = ctx.createBufferSource();
      const node = ctx.createGain();
      node.gain.value = gain;
      source.buffer = buffer;
      source.connect(node);
      node.connect(ctx.destination);
      let finished = false;
      let resolveDone = () => undefined;
      const done = new Promise((resolve) => {
        resolveDone = resolve;
      });
      source.onended = () => {
        finished = true;
        resolveDone();
      };
      source.start();
      return {
        done,
        stop() {
          if (finished) return;
          finished = true;
          try {
            const t = ctx.currentTime;
            node.gain.cancelScheduledValues(t);
            node.gain.setValueAtTime(node.gain.value, t);
            node.gain.linearRampToValueAtTime(0, t + FADE_SECONDS);
            source.stop(t + FADE_SECONDS + 0.01);
          } catch {
            // Already stopped.
          }
          resolveDone();
        },
      };
    }

    return { unlock, preload, play, supported };
  }

  return { AMBIENT_CONFIG, STORAGE_KEY, effectiveConfig, dbToGain, createAmbient, createWebPlayer };
});
