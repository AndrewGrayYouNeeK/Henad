import { describe, expect, it } from "vitest";

import { SqliteD1 } from "./helpers/sqliteD1";
import {
  CANVAS_REVISE_LIMITS,
  MAX_VERSIONS,
  canvasAllowance,
  cleanTitle,
  createCanvas,
  deleteCanvas,
  getCanvas,
  getVersion,
  listCanvases,
  listVersions,
  restoreVersion,
  reviseCanvas,
  reviseSystem,
  unwrapFence,
  updateCanvas,
} from "../src/agent/canvas";

const FENCE = "\x60\x60\x60";

function reviseAi(reply: string | ((text: string) => string)) {
  const seen: string[] = [];
  return {
    seen,
    async run(_model: string, inputs: Record<string, unknown>) {
      const text = JSON.stringify(inputs);
      seen.push(text);
      return { response: typeof reply === "function" ? reply(text) : reply };
    },
  };
}

describe("canvas storage", () => {
  it("creates, lists, updates and deletes per account only", async () => {
    const db = new SqliteD1();
    const made = await createCanvas(db, "user:a", { content: "# Trip plan\n\nDay one: Paris.", kind: "doc" });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.value.id).toMatch(/^cnv_[a-f0-9]{20}$/);
    expect(made.value.title).toBe("Trip plan");
    expect(await listCanvases(db, "user:a")).toHaveLength(1);
    expect(await listCanvases(db, "user:b")).toHaveLength(0);
    expect(await getCanvas(db, "user:b", made.value.id)).toBeNull();
    const other = await updateCanvas(db, "user:b", made.value.id, { content: "hijack" });
    expect(other.ok).toBe(false);
    const saved = await updateCanvas(db, "user:a", made.value.id, { title: "Paris trip", content: "# Trip plan\n\nDay one: Paris. Day two: Lyon." });
    expect(saved.ok && saved.value.title).toBe("Paris trip");
    expect(await deleteCanvas(db, "user:b", made.value.id)).toBe(false);
    expect(await deleteCanvas(db, "user:a", made.value.id)).toBe(true);
    expect(await listCanvases(db, "user:a")).toHaveLength(0);
    expect(await listVersions(db, "user:a", made.value.id)).toHaveLength(0);
  });

  it("folds quick typing into one version and restores earlier versions", async () => {
    const db = new SqliteD1();
    const t0 = new Date("2026-12-12T10:00:00Z");
    const made = await createCanvas(db, "user:a", { content: "v1", kind: "code", language: "Python!" }, t0);
    if (!made.ok) throw new Error("create failed");
    expect(made.value.language).toBe("python");
    const id = made.value.id;
    // "Created" is its own version; the first edit makes a new one, edits within a minute fold into it.
    await updateCanvas(db, "user:a", id, { content: "v2" }, "you", "Edited", new Date("2026-12-12T10:05:00Z"));
    await updateCanvas(db, "user:a", id, { content: "v2b" }, "you", "Edited", new Date("2026-12-12T10:05:20Z"));
    let versions = await listVersions(db, "user:a", id);
    expect(versions).toHaveLength(2);
    await updateCanvas(db, "user:a", id, { content: "v3" }, "you", "Edited", new Date("2026-12-12T10:09:00Z"));
    versions = await listVersions(db, "user:a", id);
    expect(versions).toHaveLength(3);
    const first = versions[versions.length - 1];
    expect(await getVersion(db, "user:a", id, first.id)).toBe("v1");
    expect(await getVersion(db, "user:b", id, first.id)).toBeNull();
    const restored = await restoreVersion(db, "user:a", id, first.id, new Date("2026-12-12T10:20:00Z"));
    expect(restored.ok && restored.value.content).toBe("v1");
  });

  it("keeps at most MAX_VERSIONS versions and enforces size", async () => {
    const db = new SqliteD1();
    const made = await createCanvas(db, "user:a", { content: "0" });
    if (!made.ok) throw new Error("create failed");
    for (let i = 1; i <= MAX_VERSIONS + 5; i += 1) {
      await updateCanvas(db, "user:a", made.value.id, { content: String(i) }, "henad", "Henad: edit");
    }
    expect((await listVersions(db, "user:a", made.value.id)).length).toBe(MAX_VERSIONS);
    const big = await updateCanvas(db, "user:a", made.value.id, { content: "x".repeat(60_001) });
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.status).toBe(413);
  });

  it("cleans titles and unwraps a wrapping fence", () => {
    expect(cleanTitle("  hello\n world ")).toBe("hello world");
    expect(cleanTitle("")).toBe("Untitled");
    expect(unwrapFence(FENCE + "python\nprint(1)\n" + FENCE)).toBe("print(1)");
    expect(unwrapFence("plain text")).toBe("plain text");
  });
});

describe("canvas revisions by the hosts", () => {
  it("revises only the selected passage and records the host as the author", async () => {
    const db = new SqliteD1();
    const made = await createCanvas(db, "user:a", { content: "Intro line.\n\nThe middle part is long and wordy and rambles.\n\nEnding." });
    if (!made.ok) throw new Error("create failed");
    const ai = reviseAi("The middle is short.");
    const result = await reviseCanvas(
      { ai, db, scope: "user:a", tier: "free", capKey: "acct:a" },
      made.value.id,
      { instruction: "make this shorter", selection: "The middle part is long and wordy and rambles.", host: "nous" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.partial).toBe(true);
    expect(result.value.host).toBe("nous");
    expect(result.value.canvas.content).toBe("Intro line.\n\nThe middle is short.\n\nEnding.");
    expect(ai.seen[0]).toContain("You are Nous");
    expect(ai.seen[0]).toContain("Rewrite ONLY the selected passage");
    const versions = await listVersions(db, "user:a", made.value.id);
    expect(versions[0].author).toBe("nous");
    expect(versions[0].note).toContain("make this shorter");
  });

  it("revises the whole canvas, scrubs model names and strips fences", async () => {
    const db = new SqliteD1();
    const made = await createCanvas(db, "user:a", { content: "def add(a, b):\n    return a - b\n", kind: "code", language: "python" });
    if (!made.ok) throw new Error("create failed");
    const ai = reviseAi(FENCE + "python\ndef add(a, b):\n    return a + b\n" + FENCE);
    const result = await reviseCanvas({ ai, db, scope: "user:a", tier: "plus", capKey: "acct:a" }, made.value.id, { instruction: "fix the bug" });
    expect(result.ok && result.value.canvas.content).toBe("def add(a, b):\n    return a + b");
    expect(ai.seen[0]).toContain("You are Henad");
    expect(reviseSystem("henad", "code", false)).toContain("Never mention which model");
  });

  it("passes refusals through without changing the canvas", async () => {
    const db = new SqliteD1();
    const made = await createCanvas(db, "user:a", { content: "A short story." });
    if (!made.ok) throw new Error("create failed");
    const ai = reviseAi("REFUSE: I can't help with that.");
    const result = await reviseCanvas({ ai, db, scope: "user:a", tier: "free", capKey: "acct:a" }, made.value.id, { instruction: "something harmful" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(422);
      expect(result.error).toContain("Henad won't make that change");
    }
    expect((await getCanvas(db, "user:a", made.value.id))?.content).toBe("A short story.");
  });

  it("enforces the per-plan daily revision limit and isolates accounts", async () => {
    const db = new SqliteD1();
    const made = await createCanvas(db, "user:a", { content: "Text to polish." });
    if (!made.ok) throw new Error("create failed");
    const ai = reviseAi("Polished text.");
    for (let i = 0; i < CANVAS_REVISE_LIMITS.free; i += 1) {
      const ok = await reviseCanvas({ ai, db, scope: "user:a", tier: "free", capKey: "acct:a" }, made.value.id, { instruction: "polish" });
      expect(ok.ok).toBe(true);
    }
    const capped = await reviseCanvas({ ai, db, scope: "user:a", tier: "free", capKey: "acct:a" }, made.value.id, { instruction: "polish" });
    expect(capped.ok).toBe(false);
    if (!capped.ok) expect(capped.status).toBe(429);
    expect(await canvasAllowance(db, "user:a", "free")).toMatchObject({ daily: 20, used_today: 20 });
    const stranger = await reviseCanvas({ ai, db, scope: "user:b", tier: "free", capKey: "acct:b" }, made.value.id, { instruction: "polish" });
    expect(stranger.ok).toBe(false);
    if (!stranger.ok) expect(stranger.status).toBe(404);
    expect(CANVAS_REVISE_LIMITS).toMatchObject({ free: 20, plus: 100, pro: 300 });
  });
});
