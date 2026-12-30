/* Overlapping two-host playback on one shared Web Audio context.
 *
 * A single context is created and resumed only inside a real user tap
 * (unlock), which is what mobile Safari and the iOS app wrapper require.
 * At most three sources are ever in the air at once (a line, a quiet
 * listener sound, and the next line starting a beat early) — the schedule
 * builder in conversation.js enforces that cap. An interrupted line is
 * faded out over a few tens of milliseconds at its cut point so it stops
 * mid-word without a click, exactly where the highlight freezes.
 *
 * When Web Audio or decoding is unavailable the caller falls back to the
 * plain one-clip-at-a-time path. No model or provider names appear here.
 *
 * Plain script for the page (window.HenadOverlapPlayer) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadOverlapPlayer = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const FADE_SECONDS = 0.04;

  /** A karaoke-friendly clock over a scheduled Web Audio source. */
  function createClock(now, startAt, endAt) {
    const listeners = { ended: new Set(), pause: new Set(), play: new Set() };
    let stopped = false;
    const clock = {
      get currentTime() {
        return Math.max(0, Math.min(now() - startAt, Math.max(0, endAt - startAt)));
      },
      get duration() {
        return Math.max(0, endAt - startAt);
      },
      paused: false,
      ended: false,
      addEventListener(type, fn) {
        if (listeners[type]) listeners[type].add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners[type]) listeners[type].delete(fn);
      },
      _fire(type) {
        if (type === "ended") clock.ended = true;
        listeners[type].forEach((fn) => {
          try {
            fn();
          } catch {
            // A listener must never break playback.
          }
        });
      },
      _stop() {
        if (stopped) return;
        stopped = true;
        clock.paused = true;
        clock._fire("pause");
      },
    };
    return clock;
  }

  function createPlayer(options) {
    const opts = options || {};
    const win = opts.window || (typeof window !== "undefined" ? window : null);
    const conversation = opts.conversation || (win && win.HenadConversation) || null;
    const karaokeApi = opts.karaoke || (win && win.HenadKaraoke) || null;
    let ctx = null;
    let generation = 0;
    let live = null; // {sources, clocks, timers, resolve}

    function supported() {
      return Boolean(win && (win.AudioContext || win.webkitAudioContext));
    }

    let analysers = null;

    /** Per-host analysers (Henad / Nous), created with the one context. */
    function analyserFor(host) {
      if (!ctx) return null;
      if (!analysers) {
        analysers = {};
        for (const key of ["henad", "cohost"]) {
          const node = ctx.createAnalyser();
          node.fftSize = 2048;
          node.smoothingTimeConstant = 0.75;
          node.connect(ctx.destination);
          analysers[key] = node;
        }
      }
      return analysers[host] || analysers.henad;
    }

    /** Create/resume the one context. Call only from a user-gesture handler. */
    function unlock() {
      if (!supported()) return false;
      try {
        if (!ctx) {
          const Ctor = win.AudioContext || win.webkitAudioContext;
          ctx = new Ctor();
          analyserFor("henad");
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

    function decode(blob) {
      return new Promise((resolve, reject) => {
        if (!ctx || !blob) {
          reject(new Error("no audio"));
          return;
        }
        blob
          .arrayBuffer()
          .then((buffer) => {
            // Safari historically wants the callback form; support both.
            if (ctx.decodeAudioData.length >= 2) {
              ctx.decodeAudioData(buffer, resolve, reject);
            } else {
              ctx.decodeAudioData(buffer).then(resolve, reject);
            }
          })
          .catch(reject);
      });
    }

    function stop() {
      generation += 1;
      if (!live) return;
      const current = live;
      live = null;
      for (const timer of current.timers) clearTimeout(timer);
      if (current.poll) clearInterval(current.poll);
      for (const source of current.sources) {
        try {
          source.stop();
        } catch {
          // Already stopped.
        }
        try {
          source.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      for (const clock of current.clocks) clock._stop();
      current.resolve("stopped");
    }

    /**
     * Play one planned exchange. `clips`: [{host, text, element, blob,
     * alignment}] in speaking order. `soundClipFor(event)` returns a Blob
     * (or a promise of one, or null) for a lead-in / listener / laugh sound.
     * Resolves "ended" | "stopped" | "error"; "error" means the caller
     * should use the sequential fallback.
     */
    async function playConversation(args) {
      const input = args || {};
      const clips = Array.isArray(input.clips) ? input.clips : [];
      if (!ctx || ctx.state !== "running" || !clips.length || !conversation) return "error";
      const mine = generation + 1;
      generation = mine;
      const rate = Number(input.playbackRate) > 0 ? Number(input.playbackRate) : 1;
      const clipRate = (clip) => {
        const own = clip && Number(clip.playbackRate);
        return own > 0 ? own : rate;
      };
      const onEvent = typeof input.onEvent === "function" ? input.onEvent : () => undefined;

      let buffers;
      try {
        buffers = await Promise.all(clips.map((clip) => decode(clip.blob)));
      } catch {
        return "error";
      }
      if (mine !== generation) return "stopped";

      const entries = clips.map((clip, i) => ({
        host: clip.host,
        text: clip.text,
        alignment: clip.alignment || null,
        duration: buffers[i].duration / clipRate(clip),
      }));
      const schedule = conversation.buildSchedule(entries, input.plans || [], karaokeApi);

      // Fetch and decode the little sounds; any that fail are simply skipped.
      const soundBuffers = new Map();
      if (typeof input.soundClipFor === "function") {
        await Promise.all(
          schedule.sounds.map(async (event, i) => {
            try {
              const blob = await input.soundClipFor(event);
              if (blob) soundBuffers.set(i, await decode(blob));
            } catch {
              // A missing listener sound must never break the line.
            }
          }),
        );
        if (mine !== generation) return "stopped";
      }

      return new Promise((resolve) => {
        const base = ctx.currentTime + 0.08;
        const sources = [];
        const clocks = [];
        const timers = [];
        live = { sources, clocks, timers, poll: 0, resolve };
        const finishAt = Math.max(...schedule.lines.map((l) => (l.cutEnd != null ? l.cutEnd : l.end)), 0);

        const lineGains = [];
        const startSource = (buffer, atSec, volume, cutAtSec, host, playRate) => {
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.playbackRate.value = playRate > 0 ? playRate : rate;
          const gain = ctx.createGain();
          const startAt = base + Math.max(0, atSec);
          gain.gain.setValueAtTime(volume, startAt);
          if (cutAtSec != null) {
            const cutAt = base + cutAtSec;
            gain.gain.setValueAtTime(volume, Math.max(startAt, cutAt - FADE_SECONDS));
            gain.gain.linearRampToValueAtTime(0.0001, cutAt);
            try {
              source.stop(cutAt + 0.02);
            } catch {
              // Stop is best-effort; the gain fade already silences it.
            }
          }
          source.connect(gain);
          const analyser = host ? analyserFor(host) : null;
          if (analyser) gain.connect(analyser);
          else gain.connect(ctx.destination);
          source.start(startAt);
          sources.push(source);
          return gain;
        };

        schedule.lines.forEach((line, i) => {
          const clip = clips[i];
          const endSec = line.cutEnd != null ? line.cutEnd : line.end;
          lineGains[i] = startSource(buffers[i], line.start, 1, line.cutEnd, clip.host, clipRate(clip));
          if (i > 0 && schedule.lines[i - 1] && schedule.lines[i - 1].cutEnd == null && line.start < schedule.lines[i - 1].end) {
            const prevGain = lineGains[i - 1];
            const duckAt = base + line.start;
            try {
              prevGain.gain.setValueAtTime(1, Math.max(base, duckAt - FADE_SECONDS));
              prevGain.gain.linearRampToValueAtTime(0.22, duckAt);
            } catch {
              // Ducking is best-effort; the next line still starts.
            }
          }
          timers.push(
            setTimeout(() => {
              if (mine === generation) onEvent({ type: "line-start", index: i, host: clip.host });
            }, Math.max(0, line.start * 1000)),
          );
          const clock = createClock(() => ctx.currentTime - base, line.start, endSec);
          clocks.push(clock);
          if (karaokeApi && typeof karaokeApi.startTrack === "function" && clip.text) {
            try {
              karaokeApi.startTrack(`line-${i}`, {
                audio: clock,
                text: clip.text,
                host: clip.host,
                alignment: clip.alignment || null,
                element: clip.element || null,
                trackId: `line-${i}`,
                cutAtSec: line.cutEnd != null ? line.cutEnd - line.start : null,
              });
            } catch {
              // Highlighting must never break playback.
            }
          }
          onEvent({ type: "line-scheduled", index: i, host: clip.host, start: line.start, interrupted: line.cutEnd != null });
          if (line.cutEnd != null) {
            timers.push(
              setTimeout(() => {
                if (mine !== generation) return;
                clock._stop();
                if (karaokeApi && typeof karaokeApi.markInterrupted === "function") {
                  try {
                    karaokeApi.markInterrupted(`line-${i}`);
                  } catch {
                    // Highlighting only.
                  }
                }
                onEvent({ type: "interrupted", index: i, host: clip.host, by: line.interruptedBy });
              }, Math.max(0, (line.cutEnd - 0) * 1000)),
            );
          }
        });

        schedule.sounds.forEach((event, i) => {
          const buffer = soundBuffers.get(i);
          if (!buffer) return;
          const roleVolume =
            event.role === "backchannel" ? 0.45 : event.role === "laugh" ? 0.7 : 0.8;
          startSource(buffer, event.start, (event.volume || 0.6) * roleVolume, null, event.by);
          timers.push(
            setTimeout(() => {
              if (mine === generation) onEvent({ type: "sound", ...event });
            }, Math.max(0, event.start * 1000)),
          );
        });

        const poll = setInterval(() => {
          if (mine !== generation) return;
          if (ctx.currentTime - base >= finishAt + 0.15) {
            clearInterval(poll);
            for (const clock of clocks) {
              if (!clock.ended) clock._fire("ended");
            }
            if (live && live.resolve === resolve) live = null;
            resolve("ended");
          }
        }, 120);
        if (live) live.poll = poll;
      });
    }

    return {
      supported,
      unlock,
      stop,
      playConversation,
      analyserFor,
      isUnlocked: () => Boolean(ctx && ctx.state === "running"),
      _context: () => ctx,
    };
  }

  return { createPlayer, createClock, FADE_SECONDS };
});
