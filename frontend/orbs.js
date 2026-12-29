/* Speech-energy orbs for Henad and Nous.
 *
 * Resting state: two voice orbs, flaming H (Henad) on the left and
 * lightning N (Nous) on the right, with the logo swirl behind them.
 * Speech RMS (~30 Hz) throws them farther apart and lights the talking
 * host. A pause lets them ease back. Reduced motion keeps two still orbs.
 *
 * Layers are cut from frontend/brand/hn-monogram.png.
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
  const LOGO_W = 822;
  const LOGO_H = 651;
  const CORE_X = 410;
  const CORE_Y = 327;
  const ASSET_V = "orbs-16";
  const LAYER_URLS = {
    logo: "/assets/brand/orbs/logo-keyed.webp?v=" + ASSET_V,
    rest: "/assets/brand/orbs/rest.webp?v=" + ASSET_V,
    h: "/assets/brand/orbs/henad-h.webp?v=" + ASSET_V,
    n: "/assets/brand/orbs/nous-n.webp?v=" + ASSET_V,
    swirl: "/assets/brand/orbs/swirl.webp?v=" + ASSET_V,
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
    const images = { logo: null, rest: null, h: null, n: null, swirl: null };
    const glows = { h: null, n: null, swirl: null };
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
      glows.swirl = makeGlow(images.swirl || images.rest);
      ready = Boolean(images.swirl || images.rest || images.logo);
    });

    function layout(w, h, split) {
      // Always leave side room so the left H and right N stay on canvas,
      // including at rest and on a phone.
      const restFit = Math.min((w * 0.72) / LOGO_W, (h * 0.86) / LOGO_H);
      const speechFit = Math.min((w * 0.68) / LOGO_W, (h * 0.82) / LOGO_H);
      const fit = restFit + (speechFit - restFit) * Math.max(0, Math.min(1, split || 0));
      const dw = LOGO_W * fit;
      const dh = LOGO_H * fit;
      return {
        fit,
        dw,
        dh,
        x: (w - dw) / 2,
        y: (h - dh) / 2,
      };
    }

    function layerBox(box, dx, dy, scale) {
      const dw = box.dw * scale;
      const dh = box.dh * scale;
      return {
        dw,
        dh,
        x: box.x + (box.dw - dw) / 2 + dx,
        y: box.y + (box.dh - dh) / 2 + dy,
      };
    }

    function drawLayer(ctx, img, box, dx, dy, scale, alpha) {
      if (!img || alpha <= 0.01) return;
      const placed = layerBox(box, dx, dy, scale);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.drawImage(img, placed.x, placed.y, placed.dw, placed.dh);
      ctx.restore();
    }

    /** Heat shimmer: slide horizontal strips of the flame so the H breathes. */
    function drawDisplaced(ctx, img, box, dx, dy, scale, alpha, time, amp) {
      if (!img || alpha <= 0.01) return;
      const placed = layerBox(box, dx, dy, scale);
      const slices = 16;
      const srcH = img.height / slices;
      const dstH = placed.dh / slices;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      for (let i = 0; i < slices; i += 1) {
        const wave =
          Math.sin(time * 3.4 + i * 0.62) * amp + Math.sin(time * 7.6 + i * 0.37) * amp * 0.45;
        ctx.drawImage(
          img,
          0,
          i * srcH,
          img.width,
          srcH + 1,
          placed.x + wave,
          placed.y + i * dstH,
          placed.dw,
          dstH + 0.7,
        );
      }
      ctx.restore();
    }

    function drawSwirl(ctx, box, spin, glow, still) {
      const img = still ? images.rest || images.swirl : images.swirl || images.rest;
      if (!img) return;
      const cx = box.x + CORE_X * box.fit;
      const cy = box.y + CORE_Y * box.fit;
      const breathe = still ? 1 : 1 + Math.sin(spin * 0.85) * 0.016;
      ctx.save();
      ctx.translate(cx, cy);
      if (!still) ctx.rotate(spin);
      ctx.scale(breathe, breathe);
      // Keep the swirl as a quiet backdrop so the two host orbs stay the focus.
      ctx.globalAlpha = 0.16;
      if (glows.swirl) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = 0.04 + glow * 0.08;
        ctx.drawImage(glows.swirl, -CORE_X * box.fit, -CORE_Y * box.fit, box.dw, box.dh);
        ctx.restore();
      }
      ctx.drawImage(img, -CORE_X * box.fit, -CORE_Y * box.fit, box.dw, box.dh);
      if (!still) {
        // A slower counter-turn keeps the fire and lightning from looking rigid.
        ctx.save();
        ctx.rotate(-spin * 0.35);
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = 0.03 + glow * 0.04;
        ctx.drawImage(img, -CORE_X * box.fit, -CORE_Y * box.fit, box.dw, box.dh);
        ctx.restore();
      }
      ctx.restore();
    }

    function drawParticles(ctx, w, h, time, glow, split, henadShift, nousShift) {
      if (!particles.length) return;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        p.life += 0.007 + glow * 0.012;
        if (p.life > 1) {
          p.life = 0;
          p.x = 0.36 + Math.random() * 0.28;
          p.y = 0.38 + Math.random() * 0.3;
          p.drift = (Math.random() - 0.5) * 0.4;
        }
        const hostShift = p.kind === "ember" ? henadShift : nousShift;
        const orbit = time * (0.4 + glow * 0.45) + p.spin;
        const px =
          w * p.x +
          hostShift * split * 0.62 +
          Math.cos(orbit) * (12 + split * 18) +
          p.drift * p.life * 28;
        const py = h * p.y - p.life * (32 + glow * 30) + Math.sin(orbit * 1.35) * 9;
        const size = p.size * (0.7 + glow * 0.6) * (1 - p.life * 0.35);
        const sprite = p.kind === "ember" ? sprites.ember : sprites.spark;
        const alpha = (1 - p.life) * (0.26 + glow * 0.58);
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
      const box = layout(w, h, split);
      const spin = time * (0.22 + energy * 0.7) + snap.angle * 0.04;

      drawSwirl(ctx, box, reduced ? 0 : spin, reduced ? 0.4 : glow, reduced);

      // Two orbs stay visible at rest: H left, N right. Speech throws them farther.
      const emerge = 0.78 + 0.22 * smoothstep(0.04, 0.38, split);
      const travel = 0.62 + 0.38 * smoothstep(0.05, 0.92, split);
      const hy = (snap.henad.y || 0) * h * 0.1 * travel;
      const ny = (snap.nous.y || 0) * h * 0.1 * travel;
      const letterScale = 0.92 + emerge * 0.08 + energy * 0.035;
      const shimmer = (1.1 + glow * 1.8) * box.fit * 2.2;
      // Clamp the throw to the scaled letter edges so a phone never crops the H or N.
      // Talking scales a letter up to 1.08 around the lockup center, and the flame
      // shimmer plus glow blur extend past the stroke.
      const margin = Math.max(10, w * 0.02);
      const talkScale = letterScale * 1.08;
      const restBox = layerBox(box, 0, 0, talkScale);
      const glowPad = 18 * box.fit * talkScale;
      const hLeftEdge = restBox.x + 22 * box.fit * talkScale;
      const nRightEdge = restBox.x + 774 * box.fit * talkScale;
      const room = Math.max(
        0,
        Math.min(
          hLeftEdge - margin - shimmer - glowPad,
          w - margin - nRightEdge - glowPad,
        ),
      );
      const flung = travel * Math.min(room, box.dw * 0.38);
      const hx = -flung;
      const nx = flung;

      const fireFlicker = 0.88 + 0.12 * Math.sin(time * 8.4) * Math.sin(time * 3.1 + 0.6);
      const boltPhase = Math.sin(time * 17.5 + Math.sin(time * 5.2));
      const boltFlicker = 0.7 + 0.3 * Math.abs(boltPhase) + (snap.nousAmp || 0) * 0.1;
      const boltJitter = boltFlicker > 0.9 ? Math.sin(time * 41) * 1.4 : 0;
      const henadTalk = Math.max(0, Math.min(1, snap.henadAmp || 0));
      const nousTalk = Math.max(0, Math.min(1, snap.nousAmp || 0));
      const hTalkScale = letterScale * (1 + henadTalk * 0.08);
      const nTalkScale = letterScale * (1 + nousTalk * 0.08);

      if (emerge > 0.01 && images.h) {
        if (glows.h) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          drawLayer(ctx, glows.h, box, hx, hy, hTalkScale, emerge * (0.2 + glow * 0.46 + henadTalk * 0.35));
          ctx.restore();
        }
        drawDisplaced(
          ctx,
          images.h,
          box,
          hx,
          hy + Math.sin(time * 2.4) * 1.2,
          hTalkScale,
          emerge * Math.min(1, fireFlicker + henadTalk * 0.18),
          time,
          shimmer,
        );
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        drawLayer(
          ctx,
          images.h,
          box,
          hx + Math.sin(time * 3.3) * 1.6,
          hy - 1.6,
          hTalkScale,
          emerge * (0.1 + glow * 0.18 + henadTalk * 0.22),
        );
        ctx.restore();
      }

      if (emerge > 0.01 && images.n) {
        if (glows.n) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          drawLayer(ctx, glows.n, box, nx + boltJitter, ny, nTalkScale, emerge * (0.22 + glow * 0.5 + nousTalk * 0.35));
          ctx.restore();
        }
        drawLayer(ctx, images.n, box, nx + boltJitter, ny, nTalkScale, emerge * Math.min(1, boltFlicker + nousTalk * 0.15));
        if (boltFlicker > 0.9 || nousTalk > 0.12) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          drawLayer(ctx, images.n, box, nx, ny, nTalkScale, emerge * (0.28 + nousTalk * 0.2));
          ctx.restore();
        }
      }

      drawParticles(ctx, w, h, time, glow, Math.max(split, 0.62), hx, nx);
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
