/* Talk mode audio rules for two hosts (Henad and his co-host).
 *
 * 1. One audio queue: conversation turns run in order. Inside a turn the
 *    overlap player may cut a host off when the other jumps in.
 * 2. While any host audio is playing, speech recognition stays off, but the
 *    mic stays live so the user can barge in (onPlaybackStart / onPlaybackEnd).
 * 3. A transcript is accepted only if its capture began after the last clip
 *    ended (plus a short echo tail), unless the user barged in, so a host's
 *    own voice is never sent back as a question.
 *
 * Plain script for the page (window.HenadTalkQueue) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadTalkQueue = api;
})(typeof self !== "undefined" ? self : this, function () {
  const ECHO_TAIL_MS = 400;

  function createAudioQueue(hooks) {
    const options = hooks || {};
    const now = options.now || (() => Date.now());
    let tail = Promise.resolve();
    let playing = 0;
    let lastStart = -Infinity;
    let lastEnd = -Infinity;
    let bargeIn = false;
    let waiters = [];

    /** Run tasks strictly in order; a task starts only when the previous one settled. */
    function run(task) {
      const next = tail.then(task, task);
      tail = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    }

    /** Mark the span where audio is actually coming out of the speaker. */
    async function play(playback) {
      playing += 1;
      lastStart = now();
      if (playing === 1 && options.onPlaybackStart) options.onPlaybackStart();
      try {
        return await playback();
      } finally {
        playing -= 1;
        if (playing === 0) {
          lastEnd = now();
          if (options.onPlaybackEnd) options.onPlaybackEnd();
          const ready = waiters;
          waiters = [];
          ready.forEach((resolve) => resolve());
        }
      }
    }

    function isPlaying() {
      return playing > 0;
    }

    /** Resolves once no clip is playing. */
    function idle() {
      if (!playing) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    }

    /** User speech started while a host was talking. */
    function markBargeIn() {
      bargeIn = true;
    }

    /** Was this capture clean (no host audio during it or just before it)? */
    function acceptTranscript(capturedAt) {
      if (bargeIn) {
        bargeIn = false;
        return true;
      }
      if (playing) return false;
      const start = typeof capturedAt === "number" ? capturedAt : now();
      if (lastStart >= start) return false;
      return start - lastEnd >= (options.echoTailMs != null ? options.echoTailMs : ECHO_TAIL_MS);
    }

    return { run, play, isPlaying, idle, acceptTranscript, markBargeIn };
  }

  return { createAudioQueue, ECHO_TAIL_MS };
});
