/* Speech-energy orbs for Henad and Nous.
 *
 * Resting state (silence): one merged fire-and-lightning black hole, like
 * the center of the HN monogram, with a slow ambient swirl.
 * When anyone speaks, RMS amplitude (~30 Hz) rips the H (Henad, fire) to
 * the left and the N (Nous, lightning) to the right. Louder audio throws
 * them farther. A pause lets them fall back in with a logarithmic ease.
 * Glow rides the same amplitude. Reduced motion keeps a still merged mark.
 *
 * Plain script (window.HenadOrbs) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadOrbs = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SAMPLE_HZ = 30;
  const SAMPLE_MS = 1000 / SAMPLE_HZ;

  function rmsFromTimeDomain(bytes) {
    if (!bytes || !bytes.length) return 0;
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      const v = (bytes[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / bytes.length) * 3.2);
  }

  /** Cheap sentiment throw: hype/exclaim wider, flat delivery barely moves. */
  function sentimentThrow(text) {
    const value = String(text || "");
    let score = 0.55;
    if (/!/.test(value)) score += 0.25;
    if (/\b(wow|amazing|incredible|love|yes|hell|fuck|insane|huge|never|always)\b/i.test(value)) score += 0.2;
    if (/\b(maybe|okay|sure|fine|whatever|hmm)\b/i.test(value)) score -= 0.2;
    if (!/[!?]/.test(value) && value.length < 40) score -= 0.08;
    return Math.min(1.25, Math.max(0.25, score));
  }

  /**
   * Logarithmic ease toward a target: fast at first, then a long lazy pull.
   * `dt` in seconds. `pull` is higher when falling back in.
   */
  function logEase(current, target, dt, pull) {
    const delta = target - current;
    if (Math.abs(delta) < 0.0005) return target;
    const rate = Math.max(0.4, pull || 2.4);
    const step = 1 - Math.exp(-rate * Math.max(0.001, dt) * (0.35 + Math.abs(delta)));
    return current + delta * Math.min(1, step * (delta < 0 ? 1.15 : 1));
  }

  function polarPosition(side, radius, angle) {
    const dir = side === "henad" ? -1 : 1;
    // H stays left, N stays right. Speech grows the radius; silence pulls it in.
    // A vertical bob keeps the path orbital without letting the letters swap sides.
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
      henadAmp: 0,
      nousAmp: 0,
      micAmp: 0,
      sentiment: 0.7,
      lastSample: 0,
      speaking: false,
    };

    function sample(now, amps) {
      if (now - state.lastSample < SAMPLE_MS && state.lastSample) return;
      const dt = state.lastSample ? Math.min(0.12, (now - state.lastSample) / 1000) : SAMPLE_MS / 1000;
      state.lastSample = now;
      state.henadAmp = Math.max(0, Math.min(1, Number(amps && amps.henad) || 0));
      state.nousAmp = Math.max(0, Math.min(1, Number(amps && amps.nous) || 0));
      state.micAmp = Math.max(0, Math.min(1, Number(amps && amps.mic) || 0));
      const energy = Math.max(state.henadAmp, state.nousAmp, state.micAmp);
      state.speaking = energy > 0.04;
      const throwGain = state.sentiment;
      const target = reduced ? 0 : Math.min(1, energy * throwGain * 1.15);
      const pull = target > state.radius ? 5.5 : 1.6;
      state.radius = reduced ? 0 : logEase(state.radius, target, dt, pull);
      const spin = reduced ? 0.15 : 0.35 + energy * 7.5;
      state.angle += spin * dt * (state.speaking ? 1 : 0.35);
      state.glow = reduced ? 0.4 : logEase(state.glow, 0.28 + energy * 0.72, dt, 4);
    }

    function setSentiment(text) {
      state.sentiment = sentimentThrow(text);
    }

    function snapshot() {
      return {
        radius: state.radius,
        angle: state.angle,
        glow: state.glow,
        henad: polarPosition("henad", state.radius, state.angle),
        nous: polarPosition("nous", state.radius, state.angle + 0.4),
        merged: state.radius < 0.12,
        speaking: state.speaking,
        henadAmp: state.henadAmp,
        nousAmp: state.nousAmp,
      };
    }

    return { sample, setSentiment, snapshot, state };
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

  const VERT = "attribute vec2 p;void main(){gl_Position=vec4(p,0.0,1.0);}";
  const FRAG =
    "precision mediump float;uniform vec2 uRes;uniform float uTime;uniform float uR;uniform float uGlow;" +
    "uniform vec2 uH;uniform vec2 uN;uniform float uHA;uniform float uNA;" +
    "float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}" +
    "float box(vec2 p,vec2 b){vec2 d=abs(p)-b;return length(max(d,0.0))+min(max(d.x,d.y),0.0);}" +
    "float letterH(vec2 p){float l=box(p-vec2(-0.07,0.0),vec2(0.018,0.12));" +
    "float r=box(p-vec2(0.07,0.0),vec2(0.018,0.12));float m=box(p,vec2(0.07,0.018));return min(l,min(r,m));}" +
    "float letterN(vec2 p){float l=box(p-vec2(-0.06,0.0),vec2(0.016,0.12));" +
    "float r=box(p-vec2(0.06,0.0),vec2(0.016,0.12));" +
    "vec2 q=vec2(p.x*0.72+p.y*0.69,-p.x*0.69+p.y*0.72);float d=box(q,vec2(0.016,0.125));return min(l,min(r,d));}" +
    "void main(){vec2 uv=(gl_FragCoord.xy/uRes)*2.0-1.0;uv.x*=uRes.x/uRes.y;" +
    "float r=length(uv);float ang=atan(uv.y,uv.x)+uTime*(0.35+uR*1.8);" +
    "float swirl=0.5+0.5*sin(ang*6.0+r*14.0-uTime*2.0);" +
    "vec3 fire=mix(vec3(1.0,0.35,0.05),vec3(1.0,0.82,0.25),swirl);" +
    "vec3 bolt=mix(vec3(0.45,0.15,0.95),vec3(0.25,0.95,1.0),swirl);" +
    "float hole=smoothstep(0.62,0.05,r);" +
    "vec3 col=mix(fire,bolt,smoothstep(-0.2,0.2,uv.x))*hole*(0.4+uGlow)*0.8;" +
    "float hGlow=smoothstep(0.28,0.02,length(uv-uH));" +
    "float nGlow=smoothstep(0.28,0.02,length(uv-uN));" +
    "col+=fire*hGlow*(0.35+uHA*0.5+uGlow*0.25);" +
    "col+=bolt*nGlow*(0.35+uNA*0.5+uGlow*0.25);" +
    "float hL=1.0-smoothstep(0.0,0.028,letterH(uv-uH));" +
    "float nL=1.0-smoothstep(0.0,0.028,letterN(uv-uN));" +
    "col+=fire*hL*(1.05+uHA+uGlow*0.4);" +
    "col+=bolt*nL*(1.05+uNA+uGlow*0.4);" +
    "float core=smoothstep(0.1,0.0,r);" +
    "col*=1.0-core*0.9;" +
    "float ember=step(0.985,hash(floor(uv*40.0+uTime)));" +
    "col+=fire*ember*hGlow*0.8;" +
    "float spark=step(0.988,hash(floor(uv*36.0-uTime*1.4)));" +
    "col+=bolt*spark*nGlow*0.7;" +
    "gl_FragColor=vec4(col,1.0);}";

  function createRenderer(canvas, options) {
    const opts = options || {};
    const reduced = Boolean(opts.reducedMotion);
    let gl = null;
    let prog = null;
    let loc = {};
    let quad = null;
    try {
      gl = canvas.getContext("webgl", { alpha: false, antialias: false, preserveDrawingBuffer: false });
    } catch {
      gl = null;
    }
    if (gl) {
      const vs = compile(gl, gl.VERTEX_SHADER, VERT);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
      if (vs && fs) {
        prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          quad = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, quad);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
          loc = {
            p: gl.getAttribLocation(prog, "p"),
            uRes: gl.getUniformLocation(prog, "uRes"),
            uTime: gl.getUniformLocation(prog, "uTime"),
            uR: gl.getUniformLocation(prog, "uR"),
            uGlow: gl.getUniformLocation(prog, "uGlow"),
            uH: gl.getUniformLocation(prog, "uH"),
            uN: gl.getUniformLocation(prog, "uN"),
            uHA: gl.getUniformLocation(prog, "uHA"),
            uNA: gl.getUniformLocation(prog, "uNA"),
          };
        } else {
          prog = null;
        }
      }
    }

    function drawFallback(ctx, snap, w, h) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, w, h);
      const cx = w / 2;
      const cy = h / 2;
      const scale = Math.min(w, h) * 0.38;
      const glow = snap.glow;
      const hx = cx + snap.henad.x * scale;
      const hy = cy + snap.henad.y * scale;
      const nx = cx + snap.nous.x * scale;
      const ny = cy + snap.nous.y * scale;
      const core = ctx.createRadialGradient(cx, cy, 2, cx, cy, scale * 0.55);
      core.addColorStop(0, "rgba(0,0,0,0.95)");
      core.addColorStop(0.35, `rgba(255,140,40,${0.25 + glow * 0.25})`);
      core.addColorStop(0.7, `rgba(140,70,255,${0.22 + glow * 0.22})`);
      core.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, scale * 0.55, 0, Math.PI * 2);
      ctx.fill();
      const hg = ctx.createRadialGradient(hx, hy, 2, hx, hy, scale * 0.32);
      hg.addColorStop(0, `rgba(255,210,80,${0.7 + glow * 0.3})`);
      hg.addColorStop(1, "rgba(255,80,0,0)");
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(hx, hy, scale * 0.32, 0, Math.PI * 2);
      ctx.fill();
      const ng = ctx.createRadialGradient(nx, ny, 2, nx, ny, scale * 0.32);
      ng.addColorStop(0, `rgba(180,120,255,${0.7 + glow * 0.3})`);
      ng.addColorStop(1, "rgba(40,220,255,0)");
      ctx.fillStyle = ng;
      ctx.beginPath();
      ctx.arc(nx, ny, scale * 0.32, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `700 ${Math.max(18, Math.floor(scale * 0.28))}px sans-serif`;
      ctx.fillStyle = `rgba(255,210,90,${0.85 + glow * 0.15})`;
      ctx.fillText("H", hx, hy);
      ctx.fillStyle = `rgba(190,140,255,${0.85 + glow * 0.15})`;
      ctx.fillText("N", nx, ny);
    }

    function draw(snap, time) {
      const w = canvas.width;
      const h = canvas.height;
      if (prog && gl && !reduced) {
        gl.viewport(0, 0, w, h);
        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.enableVertexAttribArray(loc.p);
        gl.vertexAttribPointer(loc.p, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(loc.uRes, w, h);
        gl.uniform1f(loc.uTime, time);
        gl.uniform1f(loc.uR, snap.radius);
        gl.uniform1f(loc.uGlow, snap.glow);
        gl.uniform2f(loc.uH, snap.henad.x, snap.henad.y);
        gl.uniform2f(loc.uN, snap.nous.x, snap.nous.y);
        gl.uniform1f(loc.uHA, snap.henadAmp);
        gl.uniform1f(loc.uNA, snap.nousAmp);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return "webgl";
      }
      const ctx = canvas.getContext("2d");
      if (ctx) drawFallback(ctx, snap, w, h);
      return "canvas";
    }

    return { draw, webgl: Boolean(prog) };
  }

  function mount(canvas, hooks) {
    if (!canvas) return null;
    const reduced =
      Boolean(hooks && hooks.reducedMotion) ||
      (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    const sim = createOrbSim({ reducedMotion: reduced });
    const renderer = createRenderer(canvas, { reducedMotion: reduced });
    let raf = 0;
    const timeData = { henad: null, nous: null, mic: null };

    function readAnalyser(analyser, key) {
      if (!analyser) return 0;
      if (!timeData[key] || timeData[key].length !== analyser.fftSize) {
        timeData[key] = new Uint8Array(analyser.fftSize);
      }
      analyser.getByteTimeDomainData(timeData[key]);
      return rmsFromTimeDomain(timeData[key]);
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1);
      canvas.width = Math.max(2, Math.floor(rect.width * dpr));
      canvas.height = Math.max(2, Math.floor(rect.height * dpr));
    }

    function tick(now) {
      const amps = hooks && typeof hooks.readAmps === "function" ? hooks.readAmps(readAnalyser) : { henad: 0, nous: 0, mic: 0 };
      sim.sample(now, amps);
      renderer.draw(sim.snapshot(), now / 1000);
      raf = requestAnimationFrame(tick);
    }

    resize();
    if (typeof addEventListener === "function") addEventListener("resize", resize);
    raf = requestAnimationFrame(tick);
    return {
      sim,
      renderer,
      setSentiment: (text) => sim.setSentiment(text),
      stop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      },
    };
  }

  return {
    SAMPLE_HZ,
    SAMPLE_MS,
    rmsFromTimeDomain,
    sentimentThrow,
    logEase,
    polarPosition,
    createOrbSim,
    createRenderer,
    mount,
  };
});
