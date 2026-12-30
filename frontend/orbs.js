/* Speech-energy orbs for Henad and Nous.
 *
 * Resting state: a fire ball with a flaming H on the left, a lightning
 * ball with an N on the right, and the black hole between them. Speech
 * RMS (~30 Hz) throws the balls farther apart and lights the talking
 * host. A pause lets them ease back. Reduced motion keeps two still balls.
 *
 * Layers are keyed from the fire-H, lightning-N, and black-hole art.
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
  const STAGE_W = 1280;
  const STAGE_H = 720;
  const ASSET_V = "orbs-18";
  const LAYER_URLS = {
    arms: "/assets/brand/orbs/stage-arms.webp?v=" + ASSET_V,
    hole: "/assets/brand/orbs/blackhole.webp?v=" + ASSET_V,
    rest: "/assets/brand/orbs/rest.webp?v=" + ASSET_V,
    h: "/assets/brand/orbs/henad-ball.webp?v=" + ASSET_V,
    hRing: "/assets/brand/orbs/henad-ring.webp?v=" + ASSET_V,
    hLetter: "/assets/brand/orbs/henad-letter.webp?v=" + ASSET_V,
    n: "/assets/brand/orbs/nous-ball.webp?v=" + ASSET_V,
    nRing: "/assets/brand/orbs/nous-ring.webp?v=" + ASSET_V,
    nLetter: "/assets/brand/orbs/nous-letter.webp?v=" + ASSET_V,
  };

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

  function makeGlow(img) {
    if (!img || typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    try {
      ctx.filter = "blur(16px)";
    } catch {
      ctx.filter = "none";
    }
    ctx.drawImage(img, 0, 0);
    return canvas;
  }

  function makeSprite(inner, outer) {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(0.35, outer);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 32, 32);
    return canvas;
  }

  function makeParticles(count) {
    const parts = [];
    for (let i = 0; i < count; i += 1) {
      parts.push({
        kind: i % 3 === 0 ? "spark" : "ember",
        x: Math.random(),
        y: Math.random(),
        drift: (Math.random() - 0.5) * 0.35,
        life: Math.random(),
        size: 6 + Math.random() * 10,
        spin: Math.random() * Math.PI * 2,
      });
    }
    return parts;
  }

  function smoothstep(edge0, edge1, value) {
    const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function createRenderer(canvas, options) {
    const opts = options || {};
    const reduced = Boolean(opts.reducedMotion);
    const images = {
      arms: null,
      hole: null,
      rest: null,
      h: null,
      hRing: null,
      hLetter: null,
      n: null,
      nRing: null,
      nLetter: null,
    };
    const glows = { h: null, n: null, hole: null };
    const particles = makeParticles(reduced ? 0 : 32);
    const sprites = {
      ember: makeSprite("rgba(255,236,180,0.95)", "rgba(255,120,24,0.55)"),
      spark: makeSprite("rgba(236,244,255,0.95)", "rgba(150,120,255,0.6)"),
    };
    let ready = false;

    const loading = Promise.all(
      Object.keys(LAYER_URLS).map((key) =>
        loadImage(LAYER_URLS[key]).then((img) => {
          images[key] = img;
        }),
      ),
    ).then(() => {
      glows.h = makeGlow(images.h);
      glows.n = makeGlow(images.n);
      glows.hole = makeGlow(images.hole);
      ready = Boolean(images.h && images.n && (images.arms || images.hole || images.rest));
    });

    function layout(w, h) {
      // Fit the black-hole stage, and leave a margin so a flung ball stays
      // inside the canvas on desktop and a 390px phone.
      const margin = Math.max(8, Math.min(w, h) * 0.03);
      const fit = Math.min((w - margin * 2) / STAGE_W, (h - margin * 2) / STAGE_H);
      const dw = STAGE_W * fit;
      const dh = STAGE_H * fit;
      return {
        fit,
        dw,
        dh,
        margin,
        x: (w - dw) / 2,
        y: (h - dh) / 2,
        cx: w / 2,
        cy: h / 2,
      };
    }

    function drawSprite(ctx, img, cx, cy, size, alpha, spin) {
      if (!img || alpha <= 0.01) return;
      ctx.save();
      ctx.translate(cx, cy);
      if (spin) ctx.rotate(spin);
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.drawImage(img, -size / 2, -size / 2, size, size);
      ctx.restore();
    }

    function drawStage(ctx, box, spin, glow, still) {
      const arms = images.arms || images.rest;
      if (arms) {
        ctx.save();
        ctx.globalAlpha = still ? 0.96 : 0.88 + glow * 0.12;
        ctx.drawImage(arms, box.x, box.y, box.dw, box.dh);
        ctx.restore();
      }
      const hole = images.hole;
      if (!hole) return;
      // Hole crop is 420px on the 1280-wide merge art, centered near (649, 359).
      const size = box.dw * (420 / STAGE_W);
      const hx = box.x + box.dw * (649 / STAGE_W);
      const hy = box.y + box.dh * (359 / STAGE_H);
      const breathe = still ? 1 : 1 + Math.sin(spin * 0.85) * 0.018;
      if (glows.hole) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        drawSprite(ctx, glows.hole, hx, hy, size * breathe, 0.16 + glow * 0.22, still ? 0 : spin);
        ctx.restore();
      }
      drawSprite(ctx, hole, hx, hy, size * breathe, 0.92, still ? 0 : spin);
      if (!still) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        drawSprite(ctx, hole, hx, hy, size * breathe, 0.12 + glow * 0.1, -spin * 0.42);
        ctx.restore();
      }
    }

    function drawBall(ctx, ring, letter, glowImg, cx, cy, size, spin, alpha, glow, flash) {
      if (glowImg) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        drawSprite(ctx, glowImg, cx, cy, size * 1.04, alpha * (0.18 + glow * 0.42), 0);
        ctx.restore();
      }
      drawSprite(ctx, ring, cx, cy, size, alpha, spin);
      drawSprite(ctx, letter, cx, cy, size, Math.min(1, alpha + 0.04), 0);
      if (flash > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        drawSprite(ctx, letter, cx, cy, size, alpha * flash, 0);
        ctx.restore();
      }
    }

    function drawParticles(ctx, time, glow, henad, nous) {
      if (!particles.length) return;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        const host = p.kind === "ember" ? henad : nous;
        p.life += 0.008 + glow * 0.014;
        if (p.life > 1) {
          p.life = 0;
          p.x = (Math.random() - 0.5) * 0.7;
          p.y = (Math.random() - 0.5) * 0.7;
          p.drift = (Math.random() - 0.5) * 0.4;
        }
        const orbit = time * (0.5 + glow * 0.5) + p.spin;
        const px = host.x + p.x * host.size * 0.42 + Math.cos(orbit) * host.size * 0.08;
        const py = host.y + p.y * host.size * 0.42 - p.life * host.size * 0.18 + Math.sin(orbit) * 6;
        const size = p.size * (0.55 + glow * 0.5) * (1 - p.life * 0.35) * (host.size / 220);
        const sprite = p.kind === "ember" ? sprites.ember : sprites.spark;
        const alpha = (1 - p.life) * (0.28 + glow * 0.55);
        if (sprite) {
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, px - size / 2, py - size / 2, size, size);
        }
      }
      ctx.restore();
    }

    function draw(snap, time) {
      const w = canvas.width;
      const h = canvas.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "none";
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, w, h);
      if (!ready) return "loading";

      const glow = snap.glow;
      const energy = Math.max(snap.henadAmp || 0, snap.nousAmp || 0, 0);
      const split = reduced ? 0 : Math.min(1, Math.max(0, (snap.radius - 0.015) / 0.34));
      const box = layout(w, h);
      const spin = time * (0.22 + energy * 0.7) + snap.angle * 0.04;

      drawStage(ctx, box, reduced ? 0 : spin, reduced ? 0.4 : glow, reduced);

      // Rest positions match the merge art: fire H left, hole center, lightning N right.
      // Speech grows the talking ball and pushes it outward; silence eases it back.
      const henadTalk = Math.max(0, Math.min(1, snap.henadAmp || 0));
      const nousTalk = Math.max(0, Math.min(1, snap.nousAmp || 0));
      const open = smoothstep(0.04, 0.9, split);
      const hBase = box.dw * (490 / STAGE_W);
      const nBase = box.dw * (500 / STAGE_W);
      const hSize = hBase * (1 + henadTalk * 0.08 + energy * 0.02);
      const nSize = nBase * (1 + nousTalk * 0.08 + energy * 0.02);
      const restHX = box.x + box.dw * (326 / STAGE_W);
      const restNX = box.x + box.dw * (972 / STAGE_W);
      const restHY = box.y + box.dh * (365 / STAGE_H);
      const restNY = box.y + box.dh * (366 / STAGE_H);
      const hy = restHY + (snap.henad.y || 0) * box.dh * 0.04;
      const ny = restNY + (snap.nous.y || 0) * box.dh * 0.04;
      // Bolts and glow sit inside the drawn square, so keep that square on canvas.
      const hHalf = hSize * 0.5;
      const nHalf = nSize * 0.5;
      const henadPush = (open * 54 + henadTalk * 32) * box.fit;
      const nousPush = (open * 54 + nousTalk * 32) * box.fit;
      const hx = Math.max(box.margin + hHalf, restHX - henadPush);
      const nx = Math.min(w - box.margin - nHalf, restNX + nousPush);

      const fireFlicker = reduced ? 1 : 0.9 + 0.1 * Math.sin(time * 8.4) * Math.sin(time * 3.1 + 0.6);
      const boltPhase = Math.sin(time * 17.5 + Math.sin(time * 5.2));
      const boltFlash = reduced ? 0 : Math.max(0, Math.abs(boltPhase) - 0.72) * 1.4 + nousTalk * 0.22;
      const ringSpin = reduced ? 0 : spin * 0.85;

      drawBall(
        ctx,
        images.hRing || images.h,
        images.hLetter || images.h,
        glows.h,
        hx,
        hy,
        hSize,
        ringSpin,
        Math.min(1, fireFlicker + henadTalk * 0.16),
        glow + henadTalk * 0.45,
        henadTalk * 0.18,
      );
      drawBall(
        ctx,
        images.nRing || images.n,
        images.nLetter || images.n,
        glows.n,
        nx,
        ny,
        nSize,
        -ringSpin * 1.05,
        Math.min(1, 0.86 + Math.abs(boltPhase) * 0.14 + nousTalk * 0.12),
        glow + nousTalk * 0.45,
        boltFlash,
      );

      if (!reduced) {
        drawParticles(
          ctx,
          time,
          glow,
          { x: hx, y: hy, size: hSize },
          { x: nx, y: ny, size: nSize },
        );
      }
      return "layers";
    }

    return { draw, loading, webgl: false, images };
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
      const dpr = Math.min(2, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1);
      const nextW = Math.max(2, Math.floor((box.width || 0) * dpr));
      const nextH = Math.max(2, Math.floor((box.height || 0) * dpr));
      if (canvas.width !== nextW) canvas.width = nextW;
      if (canvas.height !== nextH) canvas.height = nextH;
    }

    function tick(now) {
      const amps = hooks && typeof hooks.readAmps === "function" ? hooks.readAmps(readAnalyser) : { henad: 0, nous: 0, mic: 0 };
      sim.sample(now, amps);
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
    sentimentThrow,
    logEase,
    polarPosition,
    createOrbSim,
    createRenderer,
    mount,
  };
});
