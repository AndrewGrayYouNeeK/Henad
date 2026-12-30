/* Hidden command-only bong Easter egg playback.
 * The hit is a procedural WAV, never a cloned voice. After the hit, the
 * commanded host's existing TTS is slowed a little and given a light rasp.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadBong = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SOUND_URL = "/assets/bong-hit.wav";
  const HIGH_RATE = 0.84;
  let state = { highHost: null, rasp: false, playSound: false, playbackRate: 1 };

  function hostFromVoice(voice) {
    return voice === "female" || voice === "cohost" ? "cohost" : "henad";
  }

  function noteState(payload) {
    const bong = payload && payload.bong ? payload.bong : payload;
    if (!bong || typeof bong !== "object") {
      if (payload && payload.stage === "bong_hit") state.playSound = true;
      return state;
    }
    if (bong.hit || bong.play_sound) state.playSound = true;
    state.highHost = bong.high_host === "cohost" ? "cohost" : bong.high_host === "henad" ? "henad" : state.highHost;
    state.rasp = Boolean(bong.rasp);
    state.playbackRate = Number(bong.playback_rate) > 0 ? Number(bong.playback_rate) : state.rasp ? HIGH_RATE : 1;
    if (!bong.high_host && !bong.rasp && !bong.hit) {
      state = { highHost: null, rasp: false, playSound: state.playSound, playbackRate: 1 };
    }
    return state;
  }

  function playbackRateFor(voice) {
    if (!state.rasp || !state.highHost) return 1;
    return hostFromVoice(voice) === state.highHost ? state.playbackRate || HIGH_RATE : 1;
  }

  function shouldRasp(voice) {
    return Boolean(state.rasp && state.highHost && hostFromVoice(voice) === state.highHost);
  }

  function takeSoundCue() {
    const play = state.playSound;
    state.playSound = false;
    return play;
  }

  function writeString(view, offset, text) {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  }

  function encodeWav(buffer) {
    const samples = buffer.getChannelData(0);
    const bytes = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(bytes);
    writeString(view, 0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(view, 8, "WAVE");
    writeString(view, 12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(view, 36, "data");
    view.setUint32(40, samples.length * 2, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i += 1) {
      const clipped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, clipped * 32767, true);
      offset += 2;
    }
    return new Blob([bytes], { type: "audio/wav" });
  }

  /** Light rasp: keep the cloned voice, mix a little filtered noise and soft saturation. */
  async function raspBlob(blob) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !blob) return blob;
    const ctx = new Ctx();
    try {
      const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
      const length = decoded.length;
      const rate = decoded.sampleRate;
      const offline = new OfflineAudioContext(1, length, rate);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      const dry = offline.createGain();
      dry.gain.value = 0.88;
      const shaper = offline.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < curve.length; i += 1) {
        const x = (i / 255) * 2 - 1;
        curve[i] = Math.tanh(x * 1.35);
      }
      shaper.curve = curve;
      const wet = offline.createGain();
      wet.gain.value = 0.16;
      const filter = offline.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 2800;
      source.connect(dry);
      source.connect(shaper);
      shaper.connect(filter);
      filter.connect(wet);
      dry.connect(offline.destination);
      wet.connect(offline.destination);

      const noise = offline.createBuffer(1, length, rate);
      const noiseData = noise.getChannelData(0);
      for (let i = 0; i < length; i += 1) noiseData[i] = (Math.random() * 2 - 1) * 0.045;
      const noiseSrc = offline.createBufferSource();
      noiseSrc.buffer = noise;
      const noiseFilter = offline.createBiquadFilter();
      noiseFilter.type = "bandpass";
      noiseFilter.frequency.value = 1800;
      const noiseGain = offline.createGain();
      noiseGain.gain.value = 0.07;
      noiseSrc.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(offline.destination);

      source.start(0);
      noiseSrc.start(0);
      const rendered = await offline.startRendering();
      return encodeWav(rendered);
    } catch {
      return blob;
    } finally {
      try {
        await ctx.close();
      } catch {
        // Context already closed.
      }
    }
  }

  async function prepareClip(blob, voice) {
    if (!shouldRasp(voice)) return blob;
    return raspBlob(blob);
  }

  async function playHit() {
    if (!takeSoundCue()) return;
    try {
      const audio = new Audio(SOUND_URL);
      audio.volume = 0.7;
      await audio.play();
      await new Promise((resolve) => {
        audio.addEventListener("ended", resolve, { once: true });
        audio.addEventListener("error", resolve, { once: true });
      });
    } catch {
      // Autoplay can fail; the spoken lines still stand.
    }
  }

  return {
    noteState,
    playbackRateFor,
    shouldRasp,
    prepareClip,
    playHit,
    takeSoundCue,
    SOUND_URL,
    HIGH_RATE,
  };
});
