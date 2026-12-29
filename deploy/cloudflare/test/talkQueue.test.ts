import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// The same file the page loads as /assets/talk-queue.js.
const { createAudioQueue } = require("../../../frontend/talk-queue.js") as {
  createAudioQueue: (hooks?: Record<string, unknown>) => {
    run<T>(task: () => Promise<T>): Promise<T>;
    play<T>(playback: () => Promise<T>): Promise<T>;
    isPlaying(): boolean;
    idle(): Promise<void>;
    acceptTranscript(capturedAt?: number): boolean;
    markBargeIn(): void;
  };
};

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Talk mode: hosts never overlap or hear each other", () => {
  it("plays clips strictly one at a time, in order", async () => {
    const queue = createAudioQueue();
    const log: string[] = [];
    let active = 0;
    let maxActive = 0;
    const clip = (name: string, ms: number) =>
      queue.run(() =>
        queue.play(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          log.push(`${name}:start`);
          await tick(ms);
          log.push(`${name}:end`);
          active -= 1;
        }),
      );
    // Nous's opener, then Henad, then Nous's note, all queued at once.
    await Promise.all([clip("nous-opener", 30), clip("henad", 10), clip("nous-note", 5)]);
    expect(maxActive).toBe(1);
    expect(log).toEqual([
      "nous-opener:start",
      "nous-opener:end",
      "henad:start",
      "henad:end",
      "nous-note:start",
      "nous-note:end",
    ]);
  });

  it("keeps going after a clip fails", async () => {
    const queue = createAudioQueue();
    const log: string[] = [];
    const bad = queue.run(() => queue.play(async () => Promise.reject(new Error("boom"))));
    const good = queue.run(() => queue.play(async () => log.push("next")));
    await expect(bad).rejects.toThrow("boom");
    await good;
    expect(log).toEqual(["next"]);
    expect(queue.isPlaying()).toBe(false);
  });

  it("mutes the mic for the whole time any host is playing", async () => {
    const events: string[] = [];
    const queue = createAudioQueue({
      onPlaybackStart: () => events.push("mic-off"),
      onPlaybackEnd: () => events.push("mic-on"),
    });
    const playing = queue.run(() => queue.play(() => tick(20)));
    await tick(5);
    expect(queue.isPlaying()).toBe(true);
    expect(events).toEqual(["mic-off"]);
    await playing;
    await queue.idle();
    expect(events).toEqual(["mic-off", "mic-on"]);
  });

  it("drops any transcript captured during or right after host audio", async () => {
    let clock = 1000;
    const queue = createAudioQueue({ now: () => clock, echoTailMs: 400 });
    expect(queue.acceptTranscript(900)).toBe(true); // nothing has played yet
    let release!: () => void;
    const playing = queue.play(() => new Promise<void>((resolve) => (release = resolve)));
    clock = 1500;
    expect(queue.acceptTranscript(1200)).toBe(false); // mic heard the host
    clock = 3000;
    release();
    await playing;
    expect(queue.acceptTranscript(1200)).toBe(false); // capture overlapped playback
    expect(queue.acceptTranscript(3100)).toBe(false); // inside the echo tail
    expect(queue.acceptTranscript(3500)).toBe(true); // clean capture after the tail
  });

  it("accepts a barge-in transcript captured while a host was talking", async () => {
    let clock = 1000;
    const queue = createAudioQueue({ now: () => clock, echoTailMs: 400 });
    let release!: () => void;
    const playing = queue.play(() => new Promise<void>((resolve) => (release = resolve)));
    clock = 1400;
    expect(queue.acceptTranscript(1200)).toBe(false);
    queue.markBargeIn();
    expect(queue.acceptTranscript(1200)).toBe(true);
    clock = 1800;
    release();
    await playing;
  });
});
