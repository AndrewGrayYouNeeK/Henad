/* Henad host letters: real-time WebGL flame edges on the H (Henad) and
 * plasma / electricity edges on the N (Nous). TEST COPY (draft PR, not live).
 *
 * The letter itself stays crisp DOM text on top (Instrument Serif italic,
 * #ffb054 / #c9a6ff); only the edges are drawn here, on a small canvas behind
 * each .host-symbol.
 *
 * Shader code is original to this file: a hash-based value noise + fbm, the
 * common textbook technique (no Shadertoy code, no lygia). Nothing third-party
 * is copied, so no outside licence applies.
 *
 * Audio: app.js's speaking meter (startVoiceMeter -> meterLevel, the Web Audio
 * AnalyserNode on the playing TTS) calls HenadShaderLetters.setLevel(host, amp,
 * freq, synth) every frame while a host talks, and clear() when talking stops.
 * Letters of the speaking host flare with that level; every other letter
 * settles to a low idle baseline. synth = no analyser yet, so a gentle made-up
 * level keeps the flames moving (same idea as the meter's is-synth fallback).
 *
 * Performance: one shared WebGL context and one rAF loop for all letters; each
 * letter gets a small 2D canvas that the shared frame is copied into. DPR is
 * capped at 2, only on-screen letters render, idle letters run at ~30 fps,
 * and the loop stops while the tab is hidden.
 *
 * Fallback: no WebGL, a lost context, or prefers-reduced-motion -> nothing is
 * added and the CSS edges in host-symbols.css stay as they are.
 */
(function () {
  "use strict";
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const MAX_DPR = 2;
  const MAX_SIDE = 640;
  const IDLE_FRAME_MS = 33;
  const LEVEL_STALE_MS = 300;

  const hosts = {
    henad: { amp: 0, freq: 0, talk: 0, targetAmp: 0, targetFreq: 0, synth: false, seen: 0, seenFrame: -10 },
    cohost: { amp: 0, freq: 0, talk: 0, targetAmp: 0, targetFreq: 0, synth: false, seen: 0, seenFrame: -10 },
  };

  const api = {
    enabled: false,
    /** Called from app.js's voice meter each frame while a host speaks. */
    setLevel(host, amp, freq, synth) {
      const h = hosts[host === "cohost" ? "cohost" : "henad"];
      h.targetAmp = clamp01(Number(amp) || 0);
      h.targetFreq = clamp01(Number(freq) || 0);
      h.synth = Boolean(synth);
      h.seen = performance.now();
      h.seenFrame = frameCount;
      wake();
    },
    /** Called when no host is talking. */
    clear() {
      for (const key of Object.keys(hosts)) {
        hosts[key].seen = 0;
        hosts[key].seenFrame = -10;
        hosts[key].targetAmp = 0;
        hosts[key].targetFreq = 0;
      }
    },
    /** For previews: the mask texture (R sharp, G halo) of the n-th letter. */
    debugMask(n) {
      const record = Array.from(letters.values())[n || 0];
      if (!record || !gl || !buildMask(record)) return "";
      return scratch.toDataURL();
    },
    /** For tests / previews: current smoothed state per host. */
    state() {
      return JSON.parse(JSON.stringify(hosts));
    },
  };
  window.HenadShaderLetters = api;

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /* ------------------------------------------------------------ shaders */

  const VERT = [
    "attribute vec2 aPos;",
    "varying vec2 vUv;",
    "void main() {",
    "  vUv = aPos * 0.5 + 0.5;",
    "  gl_Position = vec4(aPos, 0.0, 1.0);",
    "}",
  ].join("\n");

  // R = sharp letter, G = blurred letter (halo), both from the same font.
  const FRAG = [
    "precision mediump float;",
    "varying vec2 vUv;",
    "uniform sampler2D uMask;",
    "uniform float uTime;",
    "uniform float uAmp;",
    "uniform float uFreq;",
    "uniform float uTalk;",
    "uniform float uKind;",
    "uniform float uAspect;",
    "uniform float uSeed;",
    "float hash(vec2 p) {",
    "  p = fract(p * vec2(123.34, 456.21));",
    "  p += dot(p, p + 45.32);",
    "  return fract(p.x * p.y);",
    "}",
    "float noise(vec2 p) {",
    "  vec2 i = floor(p);",
    "  vec2 f = fract(p);",
    "  vec2 u = f * f * (3.0 - 2.0 * f);",
    "  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),",
    "             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);",
    "}",
    "float fbm(vec2 p) {",
    "  float v = 0.0;",
    "  float a = 0.5;",
    "  for (int i = 0; i < 5; i++) {",
    "    v += a * noise(p);",
    "    p = p * 2.03 + vec2(1.7, 9.2);",
    "    a *= 0.5;",
    "  }",
    "  return v;",
    "}",
    "vec3 fireRamp(float t) {",
    "  vec3 c = mix(vec3(0.45, 0.02, 0.0), vec3(1.0, 0.33, 0.03), smoothstep(0.0, 0.4, t));",
    "  c = mix(c, vec3(1.0, 0.69, 0.33), smoothstep(0.35, 0.7, t));",
    "  return mix(c, vec3(1.0, 0.95, 0.78), smoothstep(0.75, 1.0, t));",
    "}",
    "void main() {",
    "  float energy = 0.22 + uTalk * (0.25 + 0.75 * uAmp);",
    "  vec2 p = vec2(vUv.x * uAspect, vUv.y) + uSeed;",
    "  float m = texture2D(uMask, vUv).r;",
    "  vec3 col;",
    "  float a;",
    "  if (uKind < 0.5) {",
    "    // Flame: sample the halo below each pixel, offset by rising noise,",
    "    // so tongues climb off the letter's edges.",
    "    float t = uTime * (0.9 + 1.6 * energy);",
    "    float n = fbm(vec2(p.x * 16.0, p.y * 9.0 - t * 2.6));",
    "    float n2 = fbm(vec2(p.x * 28.0 + 3.1, p.y * 16.0 - t * 3.8));",
    "    float lift = (0.03 + 0.22 * energy) * n * (0.7 + 0.6 * uFreq);",
    "    vec2 suv = vUv - vec2((n2 - 0.5) * (0.015 + 0.03 * energy), lift);",
    "    float h = texture2D(uMask, suv).g;",
    "    float heat = h * (0.5 + 1.3 * n) * (0.8 + 1.5 * energy);",
    "    heat *= 1.0 - smoothstep(0.55, 1.0, vUv.y) * (1.0 - energy) * 0.6;",
    "    heat = clamp(heat, 0.0, 1.0);",
    "    a = smoothstep(0.06, 0.6, heat) * (1.0 - 0.9 * m);",
    "    col = fireRamp(heat);",
    "  } else {",
    "    // Plasma: a warped halo hugging the edges, with thin electric arcs",
    "    // (ridged noise) that brighten and speed up with the voice.",
    "    float t = uTime * (0.6 + 1.4 * energy + 1.2 * uFreq * uTalk);",
    "    vec2 w = vec2(fbm(p * 14.0 + t), fbm(p * 14.0 - t + 4.7)) - 0.5;",
    "    float h = texture2D(uMask, vUv + w * (0.02 + 0.045 * energy)).g;",
    "    float edge = clamp(h * (1.0 - m) * 1.8, 0.0, 1.0);",
    "    float r = 1.0 - abs(2.0 * fbm(p * 20.0 + vec2(t * 0.9, -t * 0.7)) - 1.0);",
    "    float arcs = pow(r, 9.0 - 5.0 * energy);",
    "    float glow = edge * (0.4 + 0.9 * energy);",
    "    float bolt = arcs * smoothstep(0.03, 0.5, h) * (0.6 + 2.2 * energy);",
    "    a = clamp(glow * 0.8 + bolt, 0.0, 1.0) * (1.0 - 0.85 * m);",
    "    col = mix(vec3(0.79, 0.65, 1.0), vec3(0.44, 0.89, 0.84), clamp(arcs * 1.4, 0.0, 1.0));",
    "    col = mix(col, vec3(1.0), smoothstep(0.7, 1.0, bolt));",
    "  }",
    "  gl_FragColor = vec4(col * a, a);",
    "}",
  ].join("\n");

  /* ------------------------------------------------------------ state */

  let gl = null;
  let glCanvas = null;
  let program = null;
  let loc = null;
  let raf = 0;
  let frameCount = 0;
  let lastNow = 0;
  let started = 0;
  let io = null;
  let ro = null;
  let mo = null;
  const letters = new Map(); // symbol element -> letter record
  const scratch = document.createElement("canvas");

  function reducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function initGl() {
    try {
      glCanvas = document.createElement("canvas");
      glCanvas.width = 256;
      glCanvas.height = 256;
      const opts = { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: "low-power" };
      gl = glCanvas.getContext("webgl", opts) || glCanvas.getContext("experimental-webgl", opts);
      if (!gl) return false;
      const vs = compile(gl.VERTEX_SHADER, VERT);
      const fs = compile(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
      gl.useProgram(program);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(program, "aPos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      loc = {};
      for (const name of ["uMask", "uTime", "uAmp", "uFreq", "uTalk", "uKind", "uAspect", "uSeed"]) {
        loc[name] = gl.getUniformLocation(program, name);
      }
      gl.uniform1i(loc.uMask, 0);
      gl.clearColor(0, 0, 0, 0);
      glCanvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        teardown();
      });
      return true;
    } catch {
      return false;
    }
  }

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
  }

  /* ------------------------------------------------------------ letters */

  function hostOf(symbol) {
    return symbol.classList.contains("host-symbol-cohost") || symbol.classList.contains("host-avatar-cohost") ? "cohost" : "henad";
  }

  function attach(symbol) {
    if (letters.has(symbol)) return;
    const glyph = symbol.querySelector(".host-glyph");
    if (!glyph) return;
    const canvas = document.createElement("canvas");
    canvas.className = "host-shader-canvas";
    canvas.setAttribute("aria-hidden", "true");
    symbol.insertBefore(canvas, symbol.firstChild);
    symbol.classList.add("has-shader-edges");
    const record = {
      symbol,
      glyph,
      canvas,
      ctx: canvas.getContext("2d"),
      host: hostOf(symbol),
      texture: null,
      dirty: true,
      visible: false,
      last: 0,
      seed: Math.random() * 10,
    };
    letters.set(symbol, record);
    if (io) io.observe(symbol);
    else record.visible = true;
    if (ro) ro.observe(symbol);
  }

  function detach(record) {
    if (io) io.unobserve(record.symbol);
    if (ro) ro.unobserve(record.symbol);
    if (record.texture && gl) gl.deleteTexture(record.texture);
    record.canvas.remove();
    record.symbol.classList.remove("has-shader-edges");
    letters.delete(record.symbol);
  }

  function scan(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope.classList && scope.classList.contains("host-symbol")) attach(scope);
    scope.querySelectorAll(".host-symbol").forEach(attach);
  }

  function prune() {
    for (const record of Array.from(letters.values())) {
      if (!record.symbol.isConnected) detach(record);
    }
  }

  /** Draw the DOM letter into a texture: R = sharp, G = blurred halo. */
  function buildMask(record) {
    const cr = record.canvas.getBoundingClientRect();
    const gr = record.glyph.getBoundingClientRect();
    if (cr.width < 2 || cr.height < 2 || gr.width < 1) return false;
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    let scale = dpr;
    if (cr.width * scale > MAX_SIDE || cr.height * scale > MAX_SIDE) scale = MAX_SIDE / Math.max(cr.width, cr.height);
    const w = Math.max(2, Math.round(cr.width * scale));
    const h = Math.max(2, Math.round(cr.height * scale));
    if (record.canvas.width !== w) record.canvas.width = w;
    if (record.canvas.height !== h) record.canvas.height = h;
    scale = w / cr.width;

    const cs = getComputedStyle(record.glyph);
    const size = parseFloat(cs.fontSize) || 16;
    const lineHeight = parseFloat(cs.lineHeight) || size;
    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padTop = parseFloat(cs.paddingTop) || 0;
    scratch.width = w;
    scratch.height = h;
    const c = scratch.getContext("2d");
    c.fillStyle = "#000";
    c.fillRect(0, 0, w, h);
    c.font = cs.fontStyle + " " + cs.fontWeight + " " + size * scale + "px " + cs.fontFamily;
    c.textBaseline = "alphabetic";
    c.textAlign = "left";
    const text = (record.glyph.textContent || "").trim() || (record.host === "cohost" ? "N" : "H");
    const metrics = c.measureText(text);
    const asc = metrics.fontBoundingBoxAscent || size * scale * 0.8;
    const desc = metrics.fontBoundingBoxDescent || size * scale * 0.2;
    const x = (gr.left - cr.left + padLeft) * scale;
    const y = (gr.top - cr.top + padTop) * scale + (lineHeight * scale - (asc + desc)) / 2 + asc;
    // Sharp letter into red.
    c.fillStyle = "rgb(255,0,0)";
    c.fillText(text, x, y);
    // Blurred letter into green, added on top (channels don't mix).
    c.globalCompositeOperation = "lighter";
    const blur = size * scale * (record.host === "cohost" ? 0.22 : 0.3);
    const off = w + 50;
    c.shadowColor = "rgb(0,255,0)";
    c.shadowBlur = blur;
    c.shadowOffsetX = off;
    c.fillStyle = "rgb(0,255,0)";
    c.fillText(text, x - off, y);
    c.shadowColor = "transparent";
    c.globalCompositeOperation = "source-over";

    if (!record.texture) record.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, record.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    record.dirty = false;
    return true;
  }

  /* ------------------------------------------------------------ loop */

  function talkingFromDom(host) {
    const body = document.body;
    if (body && body.classList.contains(host === "cohost" ? "talk-cohost" : "talk-henad")) return true;
    return false;
  }

  function updateHosts(now, dt) {
    for (const key of Object.keys(hosts)) {
      const h = hosts[key];
      // Fresh = the meter reported in the last couple of frames (or 300 ms),
      // so a slow frame rate never reads as "stopped talking".
      const fresh = Boolean(h.seen) && (now - h.seen < LEVEL_STALE_MS || frameCount - h.seenFrame <= 2);
      const talking = fresh || talkingFromDom(key);
      let targetAmp = fresh ? h.targetAmp : 0;
      let targetFreq = fresh ? h.targetFreq : 0;
      if (talking && (!fresh || h.synth)) {
        // No analyser: a made-up, speech-like level so the flames still move.
        const s = now / 1000;
        targetAmp = 0.45 + 0.25 * Math.sin(s * 9.1 + (key === "cohost" ? 1.3 : 0)) * Math.sin(s * 3.7);
        targetFreq = 0.4 + 0.2 * Math.sin(s * 2.3);
      }
      const k = targetAmp > h.amp ? 1 - Math.exp(-dt / 0.05) : 1 - Math.exp(-dt / 0.22);
      h.amp += (targetAmp - h.amp) * k;
      h.freq += (targetFreq - h.freq) * (1 - Math.exp(-dt / 0.15));
      h.talk += ((talking ? 1 : 0) - h.talk) * (1 - Math.exp(-dt / (talking ? 0.12 : 0.6)));
    }
  }

  function symbolSpeaking(record) {
    // A card that app.js marks as talking / replying counts as speaking too.
    return Boolean(record.symbol.closest(".is-talking, .is-speaking"));
  }

  function render(record, now) {
    if (record.dirty && !buildMask(record)) return;
    const w = record.canvas.width;
    const h = record.canvas.height;
    if (glCanvas.width < w || glCanvas.height < h) {
      glCanvas.width = Math.max(glCanvas.width, w);
      glCanvas.height = Math.max(glCanvas.height, h);
    }
    const state = hosts[record.host];
    const talk = Math.max(state.talk, symbolSpeaking(record) ? 0.6 : 0);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, record.texture);
    gl.uniform1f(loc.uTime, (now - started) / 1000);
    gl.uniform1f(loc.uAmp, state.talk > 0.05 ? state.amp : 0.35);
    gl.uniform1f(loc.uFreq, state.freq);
    gl.uniform1f(loc.uTalk, talk);
    gl.uniform1f(loc.uKind, record.host === "cohost" ? 1 : 0);
    gl.uniform1f(loc.uAspect, w / h);
    gl.uniform1f(loc.uSeed, record.seed);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    record.ctx.clearRect(0, 0, w, h);
    record.ctx.drawImage(glCanvas, 0, glCanvas.height - h, w, h, 0, 0, w, h);
    record.last = now;
  }

  function frame(now) {
    raf = 0;
    if (!api.enabled || document.hidden) return;
    const dt = Math.min(0.25, lastNow ? (now - lastNow) / 1000 : 0.016);
    lastNow = now;
    frameCount += 1;
    updateHosts(now, dt);
    let any = false;
    for (const record of letters.values()) {
      if (!record.visible) continue;
      any = true;
      const active = hosts[record.host].talk > 0.02 || symbolSpeaking(record);
      if (!active && now - record.last < IDLE_FRAME_MS) continue;
      render(record, now);
    }
    if (any) raf = requestAnimationFrame(frame);
  }

  function wake() {
    if (!api.enabled || raf || document.hidden) return;
    lastNow = 0;
    raf = requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------ setup */

  function setup() {
    if (api.enabled || reducedMotion()) return;
    if (!gl && !initGl()) return;
    api.enabled = true;
    started = performance.now();
    document.documentElement.classList.add("hn-shader-letters");
    if ("IntersectionObserver" in window) {
      io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const record = letters.get(entry.target);
          if (record) record.visible = entry.isIntersecting;
        }
        wake();
      }, { rootMargin: "64px" });
    }
    if ("ResizeObserver" in window) {
      ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const record = letters.get(entry.target);
          if (record) record.dirty = true;
        }
      });
    }
    scan(document);
    let pending = false;
    mo = new MutationObserver((records) => {
      if (pending) return;
      if (!records.some((r) => r.addedNodes.length || r.removedNodes.length)) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        prune();
        scan(document);
        wake();
      });
    });
    mo.observe(document.body, { childList: true, subtree: true });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        for (const record of letters.values()) record.dirty = true;
        wake();
      });
    }
    wake();
  }

  function teardown() {
    api.enabled = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (mo) mo.disconnect();
    if (io) io.disconnect();
    if (ro) ro.disconnect();
    mo = io = ro = null;
    for (const record of Array.from(letters.values())) detach(record);
    document.documentElement.classList.remove("hn-shader-letters");
    gl = null; // a lost / dropped context is not reused
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wake();
  });
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => (mq.matches ? teardown() : setup());
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setup);
  else setup();
})();
