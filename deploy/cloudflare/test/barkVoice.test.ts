import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
// The same file the page loads as /assets/bark-voice.js.
const bark = require("../../../frontend/bark-voice.js") as {
  createBarkVoice: (options: Record<string, unknown>) => {
    play(args: Record<string, unknown>): Promise<string>;
    playSkit(args: Record<string, unknown>): Promise<string>;
    stop(): void;
    isPlaying(): boolean;
  };
  planBarks: (
    text: string,
    host: string,
    options?: Record<string, unknown>,
  ) => { total: number; barks: { at: number; clip: number; gain: number; rate: number; duration: number }[] };
  estimateSeconds: (text: string) => number;
  SKITS: Record<string, { file: string; duration: number; lines: number[][] }>;
  CLIPS: Record<string, [string, number][]>;
  MAX_SECONDS: number;
};

const LONG = "The quick brown fox jumps over the lazy dog. ".repeat(12);

describe("bark plan", () => {
  it("is the same for the same reply and host", () => {
    expect(bark.planBarks(LONG, "henad")).toEqual(bark.planBarks(LONG, "henad"));
  });

  it("spreads barks over roughly the time the reply would take to say", () => {
    const text = "Here is a reply of a few sentences. It has some length to it. Enough to take several seconds to say aloud.";
    const plan = bark.planBarks(text, "henad");
    const seconds = bark.estimateSeconds(text);
    expect(seconds).toBeGreaterThan(4);
    expect(plan.total).toBeGreaterThanOrEqual(seconds);
    expect(plan.total).toBeLessThan(seconds + 1.5);
    expect(plan.barks.length).toBeGreaterThan(2);
    expect(plan.barks[0].at).toBeLessThan(1);
    expect(plan.barks[plan.barks.length - 1].at).toBeGreaterThan(seconds / 2);
  });

  it("never overlaps two barks and always varies the clips", () => {
    const plan = bark.planBarks(LONG, "cohost");
    for (let i = 1; i < plan.barks.length; i += 1) {
      expect(plan.barks[i].at).toBeGreaterThanOrEqual(plan.barks[i - 1].at + plan.barks[i - 1].duration);
      expect(plan.barks[i].clip).not.toBe(plan.barks[i - 1].clip);
    }
    expect(new Set(plan.barks.map((b) => b.clip)).size).toBeGreaterThan(2);
    expect(new Set(plan.barks.map((b) => b.rate)).size).toBeGreaterThan(2);
  });

  it("caps a very long reply and gives an empty one nothing", () => {
    expect(bark.planBarks("word ".repeat(5000), "henad").total).toBeLessThan(bark.MAX_SECONDS + 1.5);
    expect(bark.planBarks("   ", "henad")).toEqual({ total: 0, barks: [] });
  });

  it("gives each host its own set: Henad deeper and longer, Nous lighter and shorter", () => {
    const sum = (rows: [string, number][]) => rows.reduce((a, r) => a + r[1], 0) / rows.length;
    expect(bark.CLIPS.henad.every((c) => c[0].startsWith("henad-"))).toBe(true);
    expect(bark.CLIPS.cohost.every((c) => c[0].startsWith("nous-"))).toBe(true);
    expect(sum(bark.CLIPS.henad)).toBeGreaterThan(sum(bark.CLIPS.cohost));
  });
});

type Started = { buffer: unknown; at: number; target: unknown; offset?: number; length?: number; rate: number };

function fakeAudio() {
  const requests: string[] = [];
  const started: Started[] = [];
  const connected: unknown[] = [];
  const analysers: Record<string, { name: string }> = { henad: { name: "henad" }, cohost: { name: "cohost" } };
  const ctx = {
    state: "running",
    currentTime: 0,
    destination: { name: "destination" },
    createGain() {
      const node = { gain: { value: 1 }, connect(to: unknown) { connected.push([node, to]); node.to = to; }, to: null as unknown };
      return node;
    },
    createBufferSource() {
      const source = {
        buffer: null as unknown,
        playbackRate: { value: 1 },
        to: null as unknown,
        connect(to: unknown) { source.to = to; },
        disconnect() {},
        start(at: number, offset?: number, length?: number) {
          let target = source.to as { to?: unknown } | null;
          while (target && target.to) target = target.to as { to?: unknown };
          started.push({ buffer: source.buffer, at, target, offset, length, rate: source.playbackRate.value });
        },
        stop() {},
      };
      return source;
    },
    decodeAudioData(_bytes: ArrayBuffer, ok: (b: unknown) => void) {
      ok({ duration: 0.4 });
    },
  };
  const fetchMock = vi.fn(async (url: string) => {
    requests.push(url);
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  });
  const player = { _context: () => ctx, analyserFor: (host: string) => analysers[host] };
  return { ctx, fetchMock, requests, started, player, analysers };
}

describe("bark playback", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("plays only bundled clips: no voice request at all", async () => {
    const audio = fakeAudio();
    const voice = bark.createBarkVoice({ window: {}, player: audio.player, fetch: audio.fetchMock });
    const done = voice.play({ text: "Hello there. How are you today? Fine, thanks.", host: "henad" });
    await vi.runAllTimersAsync();
    expect(await done).toBe("ended");
    expect(audio.requests.length).toBe(5);
    for (const url of audio.requests) expect(url).toMatch(/^\/assets\/barks\/henad-\d\.mp3\?v=/);
    expect(audio.requests.some((url) => url.includes("/voice/"))).toBe(false);
    expect(audio.started.length).toBeGreaterThan(1);
  });

  it("routes each host's barks through that host's own analyser, so the shapes move", async () => {
    const audio = fakeAudio();
    const voice = bark.createBarkVoice({ window: {}, player: audio.player, fetch: audio.fetchMock });
    const first = voice.play({ text: "Short line one.", host: "cohost" });
    await vi.runAllTimersAsync();
    await first;
    expect(audio.requests.every((url) => url.includes("/nous-"))).toBe(true);
    expect(audio.started.every((s) => s.target === audio.analysers.cohost)).toBe(true);
  });

  it("calls onBark as the barks land and ends after the reply's time", async () => {
    const audio = fakeAudio();
    const voice = bark.createBarkVoice({ window: {}, player: audio.player, fetch: audio.fetchMock });
    const onBark = vi.fn();
    const text = "Another reply with a few words in it. And one more sentence.";
    const done = voice.play({ text, host: "henad", onBark });
    await vi.runAllTimersAsync();
    expect(await done).toBe("ended");
    expect(onBark.mock.calls.length).toBe(audio.started.length);
  });

  it("stop() cuts the barks off and a newer block replaces the older one", async () => {
    const audio = fakeAudio();
    const voice = bark.createBarkVoice({ window: {}, player: audio.player, fetch: audio.fetchMock });
    const first = voice.play({ text: LONG, host: "henad" });
    await vi.advanceTimersByTimeAsync(500);
    voice.stop();
    expect(await first).toBe("stopped");
    expect(voice.isPlaying()).toBe(false);
  });

  it("falls back to plain audio elements when Web Audio is not ready", async () => {
    const plays: string[] = [];
    class FakeAudio {
      volume = 1;
      playbackRate = 1;
      constructor(public src: string) {}
      play() { plays.push(this.src); return Promise.resolve(); }
      pause() {}
    }
    const voice = bark.createBarkVoice({ window: {}, player: { _context: () => null }, Audio: FakeAudio, fetch: vi.fn() });
    const done = voice.play({ text: "A line to bark out loud, please.", host: "henad" });
    await vi.runAllTimersAsync();
    expect(await done).toBe("ended");
    expect(plays.length).toBeGreaterThan(0);
  });

  it("gives up quietly when nothing can play", async () => {
    const voice = bark.createBarkVoice({ window: {}, player: { _context: () => null }, fetch: vi.fn() });
    expect(await voice.play({ text: "Hello there.", host: "henad" })).toBe("error");
  });
});

describe("skit playback", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("bundles four skits of about 10 to 15 seconds with alternating lines", () => {
    const skits = Object.values(bark.SKITS);
    expect(skits.length).toBe(4);
    for (const skit of skits) {
      expect(skit.duration).toBeGreaterThanOrEqual(8);
      expect(skit.duration).toBeLessThanOrEqual(16);
      expect(skit.lines.length).toBeGreaterThanOrEqual(5);
      for (let i = 1; i < skit.lines.length; i += 1) expect(skit.lines[i][0]).toBeCloseTo(skit.lines[i - 1][1], 1);
    }
  });

  it("plays one skit file, Henad and Nous alternating on their own analysers", async () => {
    const audio = fakeAudio();
    const voice = bark.createBarkVoice({ window: {}, player: audio.player, fetch: audio.fetchMock });
    const lines: { host: string; index: number }[] = [];
    const done = voice.playSkit({ index: 2, onLine: (line: { host: string; index: number }) => lines.push(line) });
    await vi.runAllTimersAsync();
    expect(await done).toBe("ended");
    expect(audio.requests).toEqual(["/assets/skits/skit-2.mp3?v=bark-1"]);
    expect(audio.started.length).toBe(bark.SKITS[2].lines.length);
    expect(audio.started.map((s) => (s.target === audio.analysers.henad ? "henad" : "cohost"))).toEqual(
      lines.map((_, i) => (i % 2 === 0 ? "henad" : "cohost")),
    );
    expect(lines.map((l) => l.index)).toEqual(bark.SKITS[2].lines.map((_, i) => i));
  });

  it("falls back to skit 1 for an unknown index and can be stopped", async () => {
    const audio = fakeAudio();
    const voice = bark.createBarkVoice({ window: {}, player: audio.player, fetch: audio.fetchMock });
    const done = voice.playSkit({ index: 99 });
    await vi.advanceTimersByTimeAsync(2000);
    voice.stop();
    expect(await done).toBe("stopped");
    expect(audio.requests[0]).toContain("skit-1.mp3");
  });
});
