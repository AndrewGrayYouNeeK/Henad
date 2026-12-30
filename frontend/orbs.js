/* HN logo stage for Henad and Nous.
 *
 * Resting state: the regular fire-and-lightning HN lockup, keyed onto the
 * app background. The vortex keeps turning and feeding the black hole even
 * when nobody is talking. Henad's voice drives the fire; Nous's voice drives
 * the lightning. Both can react at once. Reduced motion shows a still logo.
 *
 * Plain script (window.HenadOrbs) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadOrbs = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SAMPLE_HZ = 60;
  const SAMPLE_MS = 1000 / SAMPLE_HZ;
  const LOGO_W = 822;
  const LOGO_H = 651;
  const HOLE_U = 410 / LOGO_W;
  const HOLE_V = 327 / LOGO_H;
  const ASSET_V = "hn-logo-1";
  const LAYER_URLS = {
    logo: "/assets/brand/orbs/hn-logo.webp?v=" + ASSET_V,
    mask: "/assets/brand/orbs/hn-mask.webp?v=" + ASSET_V,
  };

  const VERT = [
    "attribute vec2 aPos;",
    "varying vec2 vUv;",
    "void main() {",
    "  vUv = aPos * 0.5 + 0.5;",
    "  gl_Position = vec4(aPos, 0.0, 1.0);",
    "}",
  ].join("\n");

  const FRAG = [
    "precision mediump float;",
    "varying vec2 vUv;",
    "uniform sampler2D uLogo;",
    "uniform sampler2D uMask;",
    "uniform vec2 uRes;",
    "uniform vec4 uLogoBox;",
    "uniform float uTime;",
    "uniform float uHenadAmp;",
    "uniform float uHenadPitch;",
    "uniform float uHenadOnset;",
    "uniform float uHenadBass;",
    "uniform float uHenadTreble;",
    "uniform float uNousAmp;",
    "uniform float uNousPitch;",
    "uniform float uNousOnset;",
    "uniform float uNousBass;",
    "uniform float uNousTreble;",
    "uniform float uSwirl;",
    "uniform float uReduced;",
    "float hash(vec2 p) {",
    "  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);",
    "}",
    "float noise(vec2 p) {",
    "  vec2 i = floor(p);",
    "  vec2 f = fract(p);",
    "  f = f * f * (3.0 - 2.0 * f);",
    "  float a = hash(i);",
    "  float b = hash(i + vec2(1.0, 0.0));",
    "  float c = hash(i + vec2(0.0, 1.0));",
    "  float d = hash(i + vec2(1.0, 1.0));",
    "  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);",
    "}",
    "vec2 logoUv(vec2 uv) {",
    "  return (uv - uLogoBox.xy) / uLogoBox.zw;",
    "}",
    "void main() {",
    "  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);",
    "  vec2 luv = logoUv(uv);",
    "  if (luv.x < -0.04 || luv.x > 1.04 || luv.y < -0.04 || luv.y > 1.04) {",
    "    gl_FragColor = vec4(0.0);",
    "    return;",
    "  }",
    "  vec4 mask = texture2D(uMask, clamp(luv, 0.0, 1.0));",
    "  float fire = mask.r;",
    "  float swirl = mask.g;",
    "  float bolt = mask.b;",
    "  vec2 sampleUv = luv;",
    "  vec2 swirlUv = luv;",
    "  if (uReduced < 0.5) {",
    "    vec2 hole = vec2(" + HOLE_U.toFixed(5) + ", " + HOLE_V.toFixed(5) + ");",
    "    vec2 p = luv - hole;",
    "    p.x *= " + (LOGO_W / LOGO_H).toFixed(5) + ";",
    "    float r = length(p);",
    "    float ang = atan(p.y, p.x);",
    "    float side = smoothstep(-0.08, 0.08, p.x);",
    "    float voiceSpin = mix(uHenadAmp * 0.16, uNousAmp * 0.16, side);",
    "    ang += uTime * (0.32 + voiceSpin);",
    "    float inward = swirl * (0.003 + 0.006 * (uHenadAmp + uNousAmp));",
    "    r = max(0.02, r - inward);",
    "    vec2 spun = vec2(cos(ang), sin(ang)) * r;",
    "    spun.x /= " + (LOGO_W / LOGO_H).toFixed(5) + ";",
    "    swirlUv = hole + spun;",
    "    float flick = 6.5 + uHenadPitch * 14.0 + uHenadTreble * 12.0 + uHenadAmp * 8.0;",
    "    float n = noise(luv * vec2(9.0, 14.0) + vec2(uTime * 0.35, -uTime * flick * 0.12));",
    "    float n2 = noise(luv * 18.0 + vec2(-uTime * flick * 0.2, uTime * 0.5));",
    "    float flame = uHenadAmp * 0.55 + uHenadBass * 0.45;",
    "    float fireBody = fire * (1.0 - swirl);",
    "    sampleUv.y -= fireBody * (n - 0.45) * (0.003 + flame * 0.028 + uHenadOnset * 0.016);",
    "    sampleUv.x += fireBody * (n2 - 0.5) * (0.002 + flame * 0.016 + uHenadTreble * 0.008);",
    "    sampleUv.y -= fireBody * flame * 0.026 * smoothstep(0.62, 0.18, luv.y);",
    "    float crack = 9.0 + uNousPitch * 16.0 + uNousTreble * 14.0 + uNousAmp * 10.0;",
    "    float jx = noise(vec2(uTime * crack, luv.y * 12.0)) - 0.5;",
    "    float jy = noise(vec2(luv.x * 12.0, uTime * crack * 1.3)) - 0.5;",
    "    float boltDrive = uNousAmp * 0.55 + uNousTreble * 0.3 + uNousBass * 0.15;",
    "    float boltBody = bolt * (1.0 - swirl);",
    "    sampleUv += boltBody * vec2(jx, jy) * (0.0012 + boltDrive * 0.012 + uNousOnset * 0.008);",
    "  }",
    "  vec4 base = texture2D(uLogo, clamp(sampleUv, 0.0, 1.0));",
    "  vec4 spunTex = texture2D(uLogo, clamp(swirlUv, 0.0, 1.0));",
    "  vec4 tex = mix(base, spunTex, clamp(swirl, 0.0, 1.0));",
    "  vec3 col = tex.rgb;",
    "  float alpha = tex.a;",
    "  if (uReduced < 0.5) {",
    "    float heat = 0.10 + uHenadAmp * 0.52 + uHenadBass * 0.28 + uHenadOnset * 0.4;",
    "    col += fire * heat * vec3(1.0, 0.46, 0.08) * min(alpha, 0.92);",
    "    col.r += fire * (uHenadAmp * 0.12 + uHenadBass * 0.08) * alpha;",
    "    float flashRate = 7.0 + uNousAmp * 16.0 + uNousPitch * 8.0 + uNousTreble * 10.0;",
    "    float flash = step(0.74, fract(sin(floor(uTime * flashRate) * 12.9898) * 43758.5453));",
    "    float crackle = 0.55 + 0.45 * sin(uTime * (14.0 + uNousPitch * 16.0 + uNousTreble * 12.0));",
    "    float boltGlow = 0.05 + uNousAmp * 0.22 + uNousTreble * 0.12 + flash * (0.08 + uNousAmp * 0.18) + uNousOnset * 0.12;",
    "    col += bolt * boltGlow * vec3(0.55, 0.42, 1.0) * min(alpha, 0.9);",
    "    col.g += bolt * (uNousAmp * 0.08 + uNousPitch * 0.10 + uNousTreble * 0.10) * alpha;",
    "    col.b += bolt * (0.05 + uNousAmp * 0.14 + uNousTreble * 0.10 + crackle * 0.05) * alpha;",
    "    col = min(col, vec3(1.15));",
    "    float spark = fire * uHenadOnset * noise(luv * 40.0 + uTime);",
    "    col += spark * vec3(1.0, 0.85, 0.4) * 0.65;",
    "    vec2 hole = vec2(" + HOLE_U.toFixed(5) + ", " + HOLE_V.toFixed(5) + ");",
    "    vec2 hp = luv - hole;",
    "    hp.x *= " + (LOGO_W / LOGO_H).toFixed(5) + ";",
    "    for (int i = 0; i < 14; i++) {",
    "      float fi = float(i);",
    "      float seed = hash(vec2(fi, 2.7));",
    "      float inward = fract(seed + uTime * (0.10 + seed * 0.16 + uHenadAmp * 0.12 + uNousAmp * 0.12));",
    "      float rad = mix(0.34, 0.04, inward);",
    "      float ang = seed * 6.2832 + uTime * (0.65 + seed * 0.8) + uSwirl * 0.35;",
    "      vec2 sp = vec2(cos(ang), sin(ang)) * rad;",
    "      float d = length(hp - sp);",
    "      float ember = step(0.5, fract(fi * 0.5));",
    "      vec3 sparkCol = mix(vec3(0.62, 0.78, 1.0), vec3(1.0, 0.62, 0.22), ember);",
    "      float voice = mix(uNousAmp, uHenadAmp, ember);",
    "      col += sparkCol * smoothstep(0.018, 0.0, d) * (0.18 + voice * 0.7 + (1.0 - inward) * 0.12);",
    "    }",
    "  }",
    "  gl_FragColor = vec4(col * alpha, alpha);",
    "}",
  ].join("\n");

  function clamp01(value) {
    return Math.max(0, Math.min(1, Number(value) || 0));
  }

  function rmsFromTimeDomain(bytes) {
    if (!bytes || !bytes.length) return 0;
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      const v = (bytes[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / bytes.length) * 3.2);
  }

  function bandsFromFrequency(freq, sampleRate, fftSize) {
    const empty = { bass: 0, mid: 0, treble: 0, pitch: 0 };
    if (!freq || !freq.length) return empty;
    const hzPerBin = (sampleRate || 48000) / (fftSize || freq.length * 2);
    let bass = 0;
    let mid = 0;
    let treble = 0;
    let bassN = 0;
    let midN = 0;
    let trebleN = 0;
    let weighted = 0;
    let total = 0;
    let peak = 0;
    let peakHz = 0;
    for (let i = 1; i < freq.length; i += 1) {
      const mag = freq[i] / 255;
      const hz = i * hzPerBin;
      if (hz >= 70 && hz < 250) {
        bass += mag;
        bassN += 1;
      } else if (hz >= 250 && hz < 1000) {
        mid += mag;
        midN += 1;
      } else if (hz >= 1000 && hz < 4200) {
        treble += mag;
        trebleN += 1;
      }
      if (hz >= 80 && hz <= 1200) {
        weighted += hz * mag;
        total += mag;
        if (mag > peak) {
          peak = mag;
          peakHz = hz;
        }
      }
    }
    const centroid = total > 0 ? weighted / total : 0;
    const pitchHz = peak > 0.08 ? peakHz * 0.65 + centroid * 0.35 : centroid;
    return {
      bass: bassN ? Math.min(1, (bass / bassN) * 1.8) : 0,
      mid: midN ? Math.min(1, (mid / midN) * 1.8) : 0,
      treble: trebleN ? Math.min(1, (treble / trebleN) * 2.1) : 0,
      pitch: Math.min(1, Math.max(0, (pitchHz - 80) / 420)),
    };
  }

  function pitchFromTimeDomain(bytes, sampleRate) {
    if (!bytes || bytes.length < 32) return 0;
    const rate = sampleRate || 48000;
    const n = bytes.length;
    const minLag = Math.max(2, Math.floor(rate / 500));
    const maxLag = Math.min(n - 2, Math.floor(rate / 80));
    if (maxLag <= minLag) return 0;
    let bestLag = 0;
    let best = 0;
    let energy = 0;
    for (let i = 0; i < n; i += 1) {
      const v = (bytes[i] - 128) / 128;
      energy += v * v;
    }
    if (energy < 0.4) return 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let corr = 0;
      for (let i = 0; i < n - lag; i += 1) {
        corr += ((bytes[i] - 128) / 128) * ((bytes[i + lag] - 128) / 128);
      }
      if (corr > best) {
        best = corr;
        bestLag = lag;
      }
    }
    if (!bestLag || best < energy * 0.2) return 0;
    const hz = rate / bestLag;
    return Math.min(1, Math.max(0, (hz - 80) / 420));
  }

  function emptyVoice() {
    return { amp: 0, pitch: 0, bass: 0, mid: 0, treble: 0, onset: 0 };
  }

  function normalizeVoice(value) {
    if (value && typeof value === "object") {
      return {
        amp: clamp01(value.amp),
        pitch: clamp01(value.pitch),
        bass: clamp01(value.bass),
        mid: clamp01(value.mid),
        treble: clamp01(value.treble),
        onset: clamp01(value.onset),
      };
    }
    const amp = clamp01(value);
    return { amp, pitch: amp * 0.45, bass: amp, mid: amp * 0.7, treble: amp * 0.4, onset: 0 };
  }

  /** Cheap sentiment throw kept for callers that still set a line's energy. */
  function sentimentThrow(text) {
    const value = String(text || "");
    let score = 0.55;
    if (/!/.test(value)) score += 0.25;
    if (/\b(wow|amazing|incredible|love|yes|hell|fuck|insane|huge|never|always)\b/i.test(value)) score += 0.2;
    if (/\b(maybe|okay|sure|fine|whatever|hmm)\b/i.test(value)) score -= 0.2;
    if (!/[!?]/.test(value) && value.length < 40) score -= 0.08;
    return Math.min(1.25, Math.max(0.25, score));
  }

  function logEase(current, target, dt, pull) {
    const delta = target - current;
    if (Math.abs(delta) < 0.0005) return target;
    const rate = Math.max(0.4, pull || 2.4);
    const step = 1 - Math.exp(-rate * Math.max(0.001, dt) * (0.35 + Math.abs(delta)));
    return current + delta * Math.min(1, step * (delta < 0 ? 1.15 : 1));
  }

  function polarPosition(side, radius, angle) {
    const dir = side === "henad" ? -1 : 1;
    const r = 0.26 + Math.max(0, Math.min(1, radius)) * 0.46;
    const phase = side === "henad" ? angle : angle + Math.PI;
    return {
      x: dir * r,
      y: 0.16 * Math.sin(phase) * (0.4 + r),
    };
  }

  function createOrbSim(options) {
    const opts = options || {};
    const reduced = Boolean(opts.reducedMotion);
    const state = {
      radius: 0,
      angle: 0,
      glow: 0.35,
      swirl: 0,
      henadAmp: 0,
      nousAmp: 0,
      micAmp: 0,
      henad: emptyVoice(),
      nous: emptyVoice(),
      mic: emptyVoice(),
      sentiment: 0.7,
      lastSample: 0,
      speaking: false,
    };

    function sample(now, voices) {
      const dt = state.lastSample ? Math.min(0.08, (now - state.lastSample) / 1000) : SAMPLE_MS / 1000;
      state.lastSample = now;
      const henad = normalizeVoice(voices && voices.henad);
      const nous = normalizeVoice(voices && voices.nous);
      const mic = normalizeVoice(voices && voices.mic);
      henad.onset = Math.max(henad.onset, Math.max(0, henad.amp - state.henadAmp) * 3.4);
      nous.onset = Math.max(nous.onset, Math.max(0, nous.amp - state.nousAmp) * 3.4);
      state.henad = henad;
      state.nous = nous;
      state.mic = mic;
      state.henadAmp = henad.amp;
      state.nousAmp = nous.amp;
      state.micAmp = mic.amp;
      const energy = Math.max(henad.amp, nous.amp, mic.amp);
      state.speaking = energy > 0.04;
      state.radius = 0;
      const spin = reduced ? 0 : 0.55 + energy * 1.8 + henad.pitch * 0.4 + nous.pitch * 0.4;
      state.angle += spin * dt;
      state.swirl = state.angle;
      state.glow = reduced ? 0.4 : logEase(state.glow, 0.28 + energy * 0.72, dt, 6);
    }

    function setSentiment(text) {
      state.sentiment = sentimentThrow(text);
    }

    function snapshot() {
      return {
        radius: 0,
        angle: state.angle,
        swirl: state.swirl,
        glow: state.glow,
        henad: polarPosition("henad", 0, state.angle),
        nous: polarPosition("nous", 0, state.angle + 0.4),
        merged: true,
        speaking: state.speaking,
        henadAmp: state.henadAmp,
        nousAmp: state.nousAmp,
        henadVoice: state.henad,
        nousVoice: state.nous,
        micVoice: state.mic,
      };
    }

    return { sample, setSentiment, snapshot, state };
  }

  function loadImage(src) {
    return new Promise((resolve) => {
      if (typeof Image !== "function") {
        resolve(null);
        return;
      }
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function compile(gl, type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function makeTexture(gl, img) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    return tex;
  }

  function layoutLogo(w, h) {
    const padX = Math.max(8, w * 0.035);
    const padY = Math.max(8, h * 0.05);
    const aspect = LOGO_W / LOGO_H;
    let dw = w - padX * 2;
    let dh = dw / aspect;
    if (dh > h - padY * 2) {
      dh = h - padY * 2;
      dw = dh * aspect;
    }
    return {
      x: (w - dw) / 2,
      y: (h - dh) / 2,
      dw,
      dh,
      u: ((w - dw) / 2) / w,
      v: ((h - dh) / 2) / h,
      uw: dw / w,
      vh: dh / h,
    };
  }

  function makeParticles(count) {
    const parts = [];
    for (let i = 0; i < count; i += 1) {
      parts.push({
        kind: i % 2 === 0 ? "ember" : "spark",
        ang: Math.random() * Math.PI * 2,
        rad: 0.18 + Math.random() * 0.28,
        speed: 0.18 + Math.random() * 0.35,
        size: 2.2 + Math.random() * 3.4,
        life: Math.random(),
      });
    }
    return parts;
  }

  function createRenderer(canvas, options) {
    const opts = options || {};
    const reduced = Boolean(opts.reducedMotion);
    const images = { logo: null, mask: null };
    const particles = makeParticles(reduced ? 0 : 42);
    let ready = false;
    let gl = null;
    let program = null;
    let logoTex = null;
    let maskTex = null;
    let buf = null;
    let locs = null;
    let mode = "none";

    try {
      if (canvas && typeof canvas.getContext === "function") {
        gl = canvas.getContext("webgl", {
          alpha: true,
          premultipliedAlpha: true,
          antialias: false,
          depth: false,
          stencil: false,
          preserveDrawingBuffer: true,
        }) || canvas.getContext("experimental-webgl");
      }
    } catch {
      gl = null;
    }
    if (gl && typeof gl.createShader !== "function") gl = null;

    if (gl) {
      const vs = compile(gl, gl.VERTEX_SHADER, VERT);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
      if (vs && fs) {
        program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
          program = null;
        }
      }
      if (program) {
        buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        locs = {
          aPos: gl.getAttribLocation(program, "aPos"),
          uLogo: gl.getUniformLocation(program, "uLogo"),
          uMask: gl.getUniformLocation(program, "uMask"),
          uRes: gl.getUniformLocation(program, "uRes"),
          uLogoBox: gl.getUniformLocation(program, "uLogoBox"),
          uTime: gl.getUniformLocation(program, "uTime"),
          uHenadAmp: gl.getUniformLocation(program, "uHenadAmp"),
          uHenadPitch: gl.getUniformLocation(program, "uHenadPitch"),
          uHenadOnset: gl.getUniformLocation(program, "uHenadOnset"),
          uHenadBass: gl.getUniformLocation(program, "uHenadBass"),
          uHenadTreble: gl.getUniformLocation(program, "uHenadTreble"),
          uNousAmp: gl.getUniformLocation(program, "uNousAmp"),
          uNousPitch: gl.getUniformLocation(program, "uNousPitch"),
          uNousOnset: gl.getUniformLocation(program, "uNousOnset"),
          uNousBass: gl.getUniformLocation(program, "uNousBass"),
          uNousTreble: gl.getUniformLocation(program, "uNousTreble"),
          uSwirl: gl.getUniformLocation(program, "uSwirl"),
          uReduced: gl.getUniformLocation(program, "uReduced"),
        };
        mode = "webgl";
      } else {
        gl = null;
      }
    }

    const loading = Promise.all([loadImage(LAYER_URLS.logo), loadImage(LAYER_URLS.mask)]).then((pair) => {
      images.logo = pair[0];
      images.mask = pair[1];
      if (gl && images.logo && images.mask) {
        logoTex = makeTexture(gl, images.logo);
        maskTex = makeTexture(gl, images.mask);
      }
      ready = Boolean(images.logo);
    });

    function drawParticles(ctx, box, time, henad, nous) {
      if (!particles.length) return;
      const cx = box.x + box.dw * HOLE_U;
      const cy = box.y + box.dh * HOLE_V;
      const scale = box.dw;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        const voice = p.kind === "ember" ? henad : nous;
        p.life += 0.01 + voice.amp * 0.03 + voice.onset * 0.04;
        p.ang += (0.8 + voice.pitch * 1.4) * 0.016;
        p.rad -= (0.0016 + p.speed * 0.002 + voice.amp * 0.004);
        if (p.life > 1 || p.rad < 0.035) {
          p.life = 0;
          p.ang = Math.random() * Math.PI * 2;
          p.rad = 0.22 + Math.random() * 0.26;
        }
        const px = cx + Math.cos(p.ang + time * 0.4) * p.rad * scale;
        const py = cy + Math.sin(p.ang + time * 0.4) * p.rad * scale * 0.92;
        const size = p.size * (0.7 + voice.amp * 1.1) * (box.dw / 520);
        ctx.globalAlpha = (1 - p.life) * (0.22 + voice.amp * 0.55 + 0.12);
        ctx.fillStyle = p.kind === "ember" ? "rgba(255,168,64,0.95)" : "rgba(168,196,255,0.95)";
        ctx.beginPath();
        ctx.arc(px, py, Math.max(0.8, size), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function draw2d(snap, time) {
      const w = canvas.width;
      const h = canvas.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "none";
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!ready) return "loading";
      const box = layoutLogo(w, h);
      const henad = snap.henadVoice || emptyVoice();
      const nous = snap.nousVoice || emptyVoice();
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      if (!reduced) {
        const flicker = 0.92 + 0.08 * Math.sin(time * (7 + henad.pitch * 8 + henad.treble * 8));
        ctx.globalAlpha = flicker;
      }
      ctx.drawImage(images.logo, box.x, box.y, box.dw, box.dh);
      ctx.restore();
      if (!reduced && images.logo) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(
          box.x + box.dw * HOLE_U,
          box.y + box.dh * HOLE_V,
          box.dw * 0.28,
          box.dh * 0.34,
          0,
          0,
          Math.PI * 2,
        );
        ctx.clip();
        ctx.translate(box.x + box.dw * HOLE_U, box.y + box.dh * HOLE_V);
        ctx.rotate(snap.swirl || time * 0.45);
        ctx.globalAlpha = 0.55;
        ctx.drawImage(images.logo, -box.dw * HOLE_U, -box.dh * HOLE_V, box.dw, box.dh);
        ctx.restore();
        if (henad.amp > 0.03) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.12 + henad.amp * 0.35;
          ctx.drawImage(images.logo, box.x, box.y - (henad.amp * 0.55 + henad.bass * 0.45) * box.dh * 0.02, box.dw, box.dh);
          ctx.restore();
        }
        if (nous.amp > 0.03) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.1 + nous.amp * 0.4;
          ctx.drawImage(images.logo, box.x + Math.sin(time * (16 + nous.pitch * 12 + nous.treble * 12)) * 1.5, box.y, box.dw, box.dh);
          ctx.restore();
        }
        drawParticles(ctx, box, time, henad, nous);
      }
      return "2d";
    }

    function drawWebgl(snap, time) {
      const w = canvas.width;
      const h = canvas.height;
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!ready || !logoTex) return "loading";
      const box = layoutLogo(w, h);
      const henad = snap.henadVoice || emptyVoice();
      const nous = snap.nousVoice || emptyVoice();
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(locs.aPos);
      gl.vertexAttribPointer(locs.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, logoTex);
      gl.uniform1i(locs.uLogo, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, maskTex || logoTex);
      gl.uniform1i(locs.uMask, 1);
      gl.uniform2f(locs.uRes, w, h);
      gl.uniform4f(locs.uLogoBox, box.u, box.v, box.uw, box.vh);
      gl.uniform1f(locs.uTime, time);
      gl.uniform1f(locs.uHenadAmp, henad.amp);
      gl.uniform1f(locs.uHenadPitch, henad.pitch);
      gl.uniform1f(locs.uHenadOnset, henad.onset);
      gl.uniform1f(locs.uHenadBass, henad.bass);
      gl.uniform1f(locs.uHenadTreble, henad.treble);
      gl.uniform1f(locs.uNousAmp, nous.amp);
      gl.uniform1f(locs.uNousPitch, nous.pitch);
      gl.uniform1f(locs.uNousOnset, nous.onset);
      gl.uniform1f(locs.uNousBass, nous.bass);
      gl.uniform1f(locs.uNousTreble, nous.treble);
      gl.uniform1f(locs.uSwirl, snap.swirl || 0);
      gl.uniform1f(locs.uReduced, reduced ? 1 : 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return "webgl";
    }

    function draw(snap, time) {
      if (mode === "webgl" && gl) return drawWebgl(snap, time);
      return draw2d(snap, time);
    }

    return { draw, loading, webgl: mode === "webgl", images };
  }

  function readAnalyserVoice(analyser, store, key) {
    if (!analyser) return emptyVoice();
    if (!store.time[key] || store.time[key].length !== analyser.fftSize) {
      store.time[key] = new Uint8Array(analyser.fftSize);
      store.freq[key] = new Uint8Array(analyser.frequencyBinCount);
    }
    analyser.getByteTimeDomainData(store.time[key]);
    if (typeof analyser.getByteFrequencyData === "function") {
      analyser.getByteFrequencyData(store.freq[key]);
    }
    const sampleRate = (analyser.context && analyser.context.sampleRate) || 48000;
    const amp = rmsFromTimeDomain(store.time[key]);
    const bands = bandsFromFrequency(store.freq[key], sampleRate, analyser.fftSize);
    const autoPitch = pitchFromTimeDomain(store.time[key], sampleRate);
    const pitch = autoPitch > 0.02 ? autoPitch * 0.7 + bands.pitch * 0.3 : bands.pitch;
    return {
      amp,
      pitch,
      bass: bands.bass,
      mid: bands.mid,
      treble: bands.treble,
      onset: 0,
    };
  }

  function mount(canvas, hooks) {
    if (!canvas) return null;
    const reduced =
      Boolean(hooks && hooks.reducedMotion) ||
      (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    const sim = createOrbSim({ reducedMotion: reduced });
    const renderer = createRenderer(canvas, { reducedMotion: reduced });
    let raf = 0;
    const store = { time: { henad: null, nous: null, mic: null }, freq: { henad: null, nous: null, mic: null } };

    function readAnalyser(analyser, key) {
      return readAnalyserVoice(analyser, store, key || "henad");
    }

    function stageBox() {
      const canvasRect =
        typeof canvas.getBoundingClientRect === "function"
          ? canvas.getBoundingClientRect()
          : { width: canvas.clientWidth || 0, height: canvas.clientHeight || 0 };
      let width = canvasRect.width;
      let height = canvasRect.height;
      if (width < 2 || height < 2) {
        const stage =
          (typeof canvas.closest === "function" && canvas.closest("#orb-stage")) ||
          canvas.parentElement;
        if (stage && typeof stage.getBoundingClientRect === "function") {
          const stageRect = stage.getBoundingClientRect();
          if (width < 2) width = stageRect.width;
          if (height < 2) height = stageRect.height;
        }
      }
      return { width, height };
    }

    function resize() {
      const box = stageBox();
      const mobile = (box.width || 0) < 500;
      const dpr = Math.min(mobile ? 1.5 : 2, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1);
      const nextW = Math.max(2, Math.floor((box.width || 0) * dpr));
      const nextH = Math.max(2, Math.floor((box.height || 0) * dpr));
      if (canvas.width !== nextW) canvas.width = nextW;
      if (canvas.height !== nextH) canvas.height = nextH;
    }

    function tick(now) {
      const voices =
        hooks && typeof hooks.readAmps === "function"
          ? hooks.readAmps(readAnalyser)
          : { henad: emptyVoice(), nous: emptyVoice(), mic: emptyVoice() };
      sim.sample(now, voices);
      renderer.draw(sim.snapshot(), now / 1000);
      raf = requestAnimationFrame(tick);
    }

    resize();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(resize);
    if (typeof addEventListener === "function") addEventListener("resize", resize);
    let observer = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(resize);
      observer.observe(canvas);
      const stage =
        (typeof canvas.closest === "function" && canvas.closest("#orb-stage")) ||
        canvas.parentElement;
      if (stage && stage !== canvas) observer.observe(stage);
    }
    raf = requestAnimationFrame(tick);
    return {
      sim,
      renderer,
      resize,
      setSentiment: (text) => sim.setSentiment(text),
      stop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        if (typeof removeEventListener === "function") removeEventListener("resize", resize);
        if (observer) observer.disconnect();
        observer = null;
      },
    };
  }

  return {
    SAMPLE_HZ,
    SAMPLE_MS,
    LAYER_URLS,
    rmsFromTimeDomain,
    bandsFromFrequency,
    pitchFromTimeDomain,
    sentimentThrow,
    logEase,
    polarPosition,
    createOrbSim,
    createRenderer,
    mount,
  };
});
