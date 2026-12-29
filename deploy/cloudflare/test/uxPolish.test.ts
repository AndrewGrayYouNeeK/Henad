import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// The same files the page loads from /assets/.
const diff = require("../../../frontend/compare-diff.js") as {
  splitSentences: (text: string) => string[];
  markSentences: (henad: string, nous: string) => {
    henad: Array<{ text: string; differs: boolean }>;
    nous: Array<{ text: string; differs: boolean }>;
  };
};
const sampleError = require("../../../frontend/sample-error.js") as {
  describe: (error: unknown, what: string) => { kind: string; text: string };
};
const frontend = (name: string) => readFileSync(new URL("../../../frontend/" + name, import.meta.url), "utf8");

describe("Compare both answers: side by side highlighting (client-side)", () => {
  const henad = "Learn piano first. It lays out music theory visually, so chords make sense faster. Lessons help too.";
  const nous = "Start with guitar. Guitar is cheaper to start and portable. Piano does lay out music theory visually.";

  it("splits sentences in order", () => {
    expect(diff.splitSentences("One. Two? Three!\nFour")).toEqual(["One.", "Two?", "Three!", "Four"]);
  });

  it("keeps a decimal point inside the same sentence", () => {
    expect(diff.splitSentences("Paying off the loan early gives you a guaranteed 6.9% return. Interest is money kept.")).toEqual([
      "Paying off the loan early gives you a guaranteed 6.9% return.",
      "Interest is money kept.",
    ]);
  });

  it("highlights only sentences with no close match on the other side", () => {
    const marked = diff.markSentences(henad, nous);
    const differing = (rows: Array<{ text: string; differs: boolean }>) => rows.filter((r) => r.differs).map((r) => r.text);
    expect(differing(marked.henad)).toEqual(["Learn piano first.", "Lessons help too."]);
    expect(differing(marked.nous)).toEqual(["Start with guitar.", "Guitar is cheaper to start and portable."]);
  });

  it("identical answers have nothing highlighted", () => {
    const marked = diff.markSentences(henad, henad);
    expect(marked.henad.every((r) => !r.differs)).toBe(true);
  });
});

describe("sample model errors say what went wrong", () => {
  it("sign-in required", () => {
    const out = sampleError.describe({ status: 401, data: { detail: "Sign in to continue." } }, "the AAPL sample");
    expect(out.kind).toBe("signin");
    expect(out.text).toMatch(/^Sign-in required: the AAPL sample needs a free account/);
  });
  it("temporarily unavailable on 5xx or no response", () => {
    expect(sampleError.describe({ status: 503 }, "the weather sample futures").text).toMatch(/^The weather sample futures is temporarily unavailable/);
    expect(sampleError.describe(new TypeError("Failed to fetch"), "the AAPL sample").kind).toBe("unavailable");
  });
  it("daily limit keeps the server's words", () => {
    const out = sampleError.describe({ status: 429, data: { detail: "That is plenty of sample runs for today." } }, "x");
    expect(out).toEqual({ kind: "limit", text: "That is plenty of sample runs for today." });
  });
});

describe("page wiring", () => {
  const html = frontend("index.html");
  it("loads the new scripts before the files that use them", () => {
    expect(html.indexOf("/assets/host-turn.js")).toBeGreaterThan(0);
    expect(html.indexOf("/assets/host-turn.js")).toBeLessThan(html.indexOf("/assets/app.js"));
    expect(html.indexOf("/assets/sample-error.js")).toBeLessThan(html.indexOf("/assets/app.js"));
    expect(html.indexOf("/assets/compare-diff.js")).toBeLessThan(html.indexOf("/assets/compare-export.js"));
    expect(html).toContain("/assets/ux-polish.css");
    expect(html).toContain("/assets/mobile-polish.js");
    expect(html).not.toContain("/assets/host-symbols.css");
  });
  it("keeps the current host images and the trimmed homepage pricing block", () => {
    expect(html).toContain("/assets/brand/henad-o.webp");
    expect(html).toContain("/assets/brand/nous-symbol-256.webp");
    expect(html).toContain('id="home-pricing"');
    expect(frontend("app.js")).toContain("/assets/brand/henad-o.webp");
    expect(frontend("app.js")).not.toContain('glyph.textContent = id === "cohost" ? "N" : "H"');
  });
  it("compare stays account-only: no side-by-side for signed-out visitors", () => {
    expect(frontend("compare-export.js")).toContain("error.status !== 401 && error.status !== 403");
  });
});
