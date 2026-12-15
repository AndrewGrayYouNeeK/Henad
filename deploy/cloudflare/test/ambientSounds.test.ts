import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// The same files the page loads as /assets/ambient-sounds.js and /assets/talk-queue.js.
const ambientModule = require("../../../frontend/ambient-sounds.js") as {
  AMBIENT_CONFIG: Record<string, any>;
  effectiveConfig: (base: unknown, storage: unknown) => Record<string, any>;
  dbToGain: (db: number) => number;
  createAmbient: (options: Record<string, any>) => {
    beforeTurn(ctx?: Record<string, any>): Promise<{ played: string | null; reason: string }>;
    noteTurnEnd(): void;
    stop(): void;
    reset(): void;
  };
};
const { createAudioQueue } = require("../../../frontend/talk-queue.js") as {
  createAudioQueue: (hooks?: Record<string, unknown>) => {
    run<T>(task: () => Promise<T>): Promise<T>;
    play<T>(playback: () => Promise<T>): Promise<T>;
  };
};
const { AMBIENT_CONFIG, effectiveConfig, createAmbient, dbToGain } = ambientModule;

type Ev = { t: number; what: string };

/** A virtual clock: sleeping just moves time forward, so the tests are exact and instant. */
function world(overrides: Record<string, unknown> = {}, rolls: number[] | null = null, storage: unknown = null) {
  let t = 0;
  const events: Ev[] = [];
  let voiceOn = true;
  let rollIndex = 0;
  const random = () => {
    if (rolls) return rolls[rollIndex++ % rolls.length];
    return 0; // always rolls "play", always picks the first allowed sound, shortest delay
  };
  const sleep = async (ms: number) => {
    t += ms;
  };
  const sounds = AMBIENT_CONFIG.sounds as { id: string; ms: number }[];
  const ambient = createAmbient({
    config: { ...AMBIENT_CONFIG, ...overrides },
    storage,
    random,
    now: () => t,
    sleep,
    playSound: (sound: { id: string; ms: number }) => {
      events.push({ t, what: "sound:" + sound.id + ":start" });
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          events.push({ t, what: "sound:" + sound.id + ":end" });
        }
      };
      t += sound.ms; // the clip plays for its whole length
      finish();
      return { done: Promise.resolve(), stop: () => undefined };
    },
  });
  /** One host's voice clip, then the gap logic before the next one. */
  async function turn(name: string, ms = 2000, opts: Record<string, unknown> = {}) {
    const result = await ambient.beforeTurn({ voiceActive: () => voiceOn, ...opts });
    events.push({ t, what: name + ":start" });
    t += ms;
    events.push({ t, what: name + ":end" });
    ambient.noteTurnEnd();
    t += 350; // the existing beat between hosts
    return result;
  }
  return { ambient, events, turn, setVoice: (on: boolean) => (voiceOn = on), clock: () => t, sounds };
}

describe("ambient room sounds: timing", () => {
  it("never overlaps a host's speech: every sound sits wholly between one clip's end and the next one's start", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 0 });
    for (let i = 0; i < 12; i += 1) await w.turn("host" + (i % 2));
    const speech: { start: number; end: number }[] = [];
    const sounds: { start: number; end: number }[] = [];
    const open: Record<string, number> = {};
    for (const e of w.events) {
      const [kind, name, edge] = e.what.includes("sound:") ? ["sound", ...e.what.split(":").slice(1)] : ["speech", ...e.what.split(":")];
      const key = kind + name;
      if (edge === "start") open[key] = e.t;
      else (kind === "sound" ? sounds : speech).push({ start: open[key], end: e.t });
    }
    expect(sounds.length).toBeGreaterThan(5);
    for (const s of sounds) {
      for (const v of speech) {
        const overlap = s.start < v.end && v.start < s.end;
        expect(overlap).toBe(false);
      }
    }
  });

  it("holds the next turn back until the sound has finished (at most 1.5 s of waiting for the sound itself)", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 0, delayMinMs: 0, delayMaxMs: 0, tailMs: 0 });
    await w.turn("a");
    const before = w.clock();
    const result = await w.ambient.beforeTurn({ voiceActive: () => true });
    expect(result.reason).toBe("played");
    const sound = w.sounds.find((s) => s.id === result.played)!;
    expect(w.clock() - before).toBe(sound.ms);
    expect(sound.ms).toBeLessThanOrEqual(1500);
    expect(Math.max(...w.sounds.map((s) => s.ms))).toBeLessThanOrEqual(1500);
  });

  it("adds a small random delay inside the gap before the sound starts", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 0, delayMinMs: 100, delayMaxMs: 300 }, [0, 0.5, 0.5, 0.5]);
    await w.turn("a");
    const gapStart = w.clock();
    await w.ambient.beforeTurn({ voiceActive: () => true });
    const start = w.events.find((e) => e.what.endsWith(":start") && e.what.startsWith("sound:"))!;
    expect(start.t - gapStart).toBeGreaterThanOrEqual(100);
    expect(start.t - gapStart).toBeLessThanOrEqual(300);
  });

  it("cuts a clip that never ends, with a hard stop", async () => {
    let stopped = 0;
    let t = 0;
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, chancePerGap: 1, minGapsBetween: 0, maxSoundMs: 200, delayMinMs: 0, delayMaxMs: 0, tailMs: 0 },
      random: () => 0,
      now: () => t,
      sleep: async () => undefined,
      playSound: () => ({ done: new Promise(() => undefined), stop: () => (stopped += 1) }),
    });
    ambient.noteTurnEnd();
    const started = Date.now();
    const result = await ambient.beforeTurn({ voiceActive: () => true });
    expect(result.played).not.toBeNull();
    expect(stopped).toBeGreaterThanOrEqual(1);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("runs inside the audio queue so the sound and the voices never run together", async () => {
    const queue = createAudioQueue();
    let active = 0;
    let maxActive = 0;
    const log: string[] = [];
    const clip = (name: string, ms: number) =>
      queue.play(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        log.push(name + ":start");
        await new Promise((r) => setTimeout(r, ms));
        log.push(name + ":end");
        active -= 1;
      });
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, chancePerGap: 1, minGapsBetween: 0, delayMinMs: 1, delayMaxMs: 1, tailMs: 1 },
      random: () => 0,
      playSound: (sound: { id: string }) => {
        let resolve!: () => void;
        const done = new Promise<void>((r) => (resolve = r));
        log.push("ambient:" + sound.id + ":start");
        active += 1;
        maxActive = Math.max(maxActive, active);
        setTimeout(() => {
          log.push("ambient:" + sound.id + ":end");
          active -= 1;
          resolve();
        }, 15);
        return { done, stop: () => undefined };
      },
      wrap: (fn: () => Promise<void>) => queue.play(fn),
    });
    await queue.run(async () => {
      await clip("henad", 10);
      ambient.noteTurnEnd();
      await ambient.beforeTurn({ voiceActive: () => true });
      await clip("nous", 10);
    });
    expect(maxActive).toBe(1);
    expect(log.map((l) => l.split(":").slice(-1)[0] + ":" + l.split(":")[0])).toEqual([
      "start:henad",
      "end:henad",
      "start:ambient",
      "end:ambient",
      "start:nous",
      "end:nous",
    ]);
  });
});

describe("ambient room sounds: sparse by default", () => {
  it("defaults to about one gap in four, never two in a row, volume well under the voices", () => {
    expect(AMBIENT_CONFIG.enabled).toBe(true);
    expect(AMBIENT_CONFIG.chancePerGap).toBe(0.25);
    expect(AMBIENT_CONFIG.minGapsBetween).toBeGreaterThanOrEqual(1);
    expect(AMBIENT_CONFIG.volumeDb).toBeLessThanOrEqual(-20);
    expect(AMBIENT_CONFIG.volumeDb).toBeGreaterThanOrEqual(-25);
    expect(dbToGain(AMBIENT_CONFIG.volumeDb)).toBeLessThan(0.1);
    expect(AMBIENT_CONFIG.sounds.length).toBeGreaterThanOrEqual(8);
    expect(AMBIENT_CONFIG.sounds.length).toBeLessThanOrEqual(12);
  });

  it("never plays in two gaps in a row, even when every roll says play", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 1 });
    const results: string[] = [];
    for (let i = 0; i < 20; i += 1) results.push((await w.turn("h" + i)).reason);
    // First turn has no earlier clip (not a gap); after that: played, spacing, played, spacing ...
    expect(results[0]).toBe("not-a-gap");
    for (let i = 1; i < results.length; i += 1) {
      expect(results[i]).toBe(i % 2 === 1 ? "played" : "spacing");
    }
  });

  it("honours a longer minimum spacing", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 3 });
    const played: boolean[] = [];
    for (let i = 0; i < 17; i += 1) played.push((await w.turn("h" + i)).reason === "played");
    const at = played.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
    expect(at.length).toBeGreaterThan(2);
    for (let i = 1; i < at.length; i += 1) expect(at[i] - at[i - 1]).toBe(4);
  });

  it("never repeats the same sound back to back", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 0 }); // random() is always 0: it would pick sound 0 every time
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const r = await w.turn("h" + i);
      if (r.played) ids.push(r.played);
    }
    expect(ids.length).toBeGreaterThan(10);
    for (let i = 1; i < ids.length; i += 1) expect(ids[i]).not.toBe(ids[i - 1]);
  });

  it("plays in roughly one gap in four over many gaps with a real random source", async () => {
    let seed = 12345;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    let t = 0;
    let played = 0;
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, minGapsBetween: 0 },
      random,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      playSound: (s: { ms: number }) => {
        t += s.ms;
        return { done: Promise.resolve(), stop: () => undefined };
      },
    });
    const gaps = 2000;
    for (let i = 0; i < gaps; i += 1) {
      ambient.noteTurnEnd();
      t += 400;
      const r = await ambient.beforeTurn({ voiceActive: () => true });
      if (r.played) played += 1;
    }
    expect(played / gaps).toBeGreaterThan(0.2);
    expect(played / gaps).toBeLessThan(0.3);
  });
});

describe("ambient room sounds: only when voice is really playing", () => {
  it("is off when disabled", async () => {
    const w = world({ enabled: false, chancePerGap: 1, minGapsBetween: 0 });
    for (let i = 0; i < 6; i += 1) expect((await w.turn("h" + i)).reason).toBe("disabled");
    expect(w.events.some((e) => e.what.startsWith("sound:"))).toBe(false);
  });

  it("is off in out-of-voice mode (barks, skit, locked)", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 0 });
    await w.turn("a");
    const result = await w.turn("b", 2000, { outOfVoice: true });
    expect(result.reason).toBe("out-of-voice");
    expect(w.events.some((e) => e.what.startsWith("sound:"))).toBe(false);
  });

  it("is off when voice is not live (text only, guest, voice off, stopped)", async () => {
    const w = world({ chancePerGap: 1, minGapsBetween: 0 });
    await w.turn("a");
    w.setVoice(false);
    expect((await w.turn("b")).reason).toBe("voice-off");
    expect(w.events.some((e) => e.what.startsWith("sound:"))).toBe(false);
  });

  it("is dropped if the voice stops while the delay is running", async () => {
    let live = true;
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, chancePerGap: 1, minGapsBetween: 0 },
      random: () => 0,
      now: () => 0,
      sleep: async () => {
        live = false;
      },
      playSound: () => {
        throw new Error("must not start");
      },
    });
    ambient.noteTurnEnd();
    const result = await ambient.beforeTurn({ voiceActive: () => live });
    expect(result).toEqual({ played: null, reason: "cancelled" });
  });

  it("does nothing before any clip has ended, after a reset, or long after the last clip", async () => {
    let t = 0;
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, chancePerGap: 1, minGapsBetween: 0 },
      random: () => 0,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      playSound: () => ({ done: Promise.resolve(), stop: () => undefined }),
    });
    expect((await ambient.beforeTurn({ voiceActive: () => true })).reason).toBe("not-a-gap");
    ambient.noteTurnEnd();
    ambient.reset();
    expect((await ambient.beforeTurn({ voiceActive: () => true })).reason).toBe("not-a-gap");
    ambient.noteTurnEnd();
    t += 60000;
    expect((await ambient.beforeTurn({ voiceActive: () => true })).reason).toBe("not-a-gap");
  });

  it("a failing sound never blocks the next voice", async () => {
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, chancePerGap: 1, minGapsBetween: 0, delayMinMs: 0, delayMaxMs: 0, tailMs: 0 },
      random: () => 0,
      now: () => 0,
      sleep: async () => undefined,
      playSound: () => {
        throw new Error("decode failed");
      },
    });
    ambient.noteTurnEnd();
    expect(await ambient.beforeTurn({ voiceActive: () => true })).toEqual({ played: null, reason: "error" });
  });
});

describe("ambient room sounds: one config block with a localStorage override", () => {
  const store = (value: string | null) => ({ getItem: () => value });

  it("uses the defaults with no override", () => {
    const cfg = effectiveConfig(null, store(null));
    expect(cfg.enabled).toBe(true);
    expect(cfg.chancePerGap).toBe(0.25);
  });

  it('"off" turns it off, "on" turns it on', () => {
    expect(effectiveConfig(null, store("off")).enabled).toBe(false);
    expect(effectiveConfig({ ...AMBIENT_CONFIG, enabled: false }, store("on")).enabled).toBe(true);
  });

  it("a JSON override changes the chance, spacing and volume, and unsafe values are clamped", () => {
    const cfg = effectiveConfig(null, store('{"chancePerGap":0.5,"minGapsBetween":2,"volumeDb":-22}'));
    expect(cfg.chancePerGap).toBe(0.5);
    expect(cfg.minGapsBetween).toBe(2);
    expect(cfg.volumeDb).toBe(-22);
    const wild = effectiveConfig(null, store('{"chancePerGap":9,"volumeDb":0,"maxSoundMs":99999}'));
    expect(wild.chancePerGap).toBe(1);
    expect(wild.volumeDb).toBe(-12);
    expect(wild.maxSoundMs).toBe(1500);
    expect(effectiveConfig(null, store("not json{")).chancePerGap).toBe(0.25);
  });

  it("the scheduler reads the override each gap", async () => {
    let value: string | null = null;
    let t = 0;
    const ambient = createAmbient({
      config: { ...AMBIENT_CONFIG, chancePerGap: 1, minGapsBetween: 0 },
      storage: { getItem: () => value },
      random: () => 0,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      playSound: () => ({ done: Promise.resolve(), stop: () => undefined }),
    });
    ambient.noteTurnEnd();
    expect((await ambient.beforeTurn({ voiceActive: () => true })).reason).toBe("played");
    value = "off";
    ambient.noteTurnEnd();
    expect((await ambient.beforeTurn({ voiceActive: () => true })).reason).toBe("disabled");
  });
});
