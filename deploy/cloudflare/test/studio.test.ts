import { afterEach, describe, expect, it } from "vitest";

import { SqliteD1 } from "./helpers/sqliteD1";
import {
  IMAGE_CSAM_REPLY,
  IMAGE_PERSON_REPLY,
  checkImagePrompt,
  generateImage,
  imageLimitsFor,
  listImages,
  realPersonReason,
} from "../src/abilities/imagegen";
import { monthStartIso, planTierFor } from "../src/abilities/plans";
import {
  clearKnowledgeMemoryCache,
  configureSearchProviders,
  gdeltNewsSearch,
  runWebSearch,
} from "../src/agent/knowledge";
import {
  RESEARCH_LIMITS,
  cleanCitations,
  deleteResearch,
  fallbackQueries,
  getResearch,
  listResearch,
  parseQueries,
  researchAllowance,
  runResearch,
  sourcesMarkdown,
} from "../src/agent/research";

const safeGuard = { async run() { return { response: "safe" }; } };

function bucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, value: Uint8Array) { objects.set(key, value); },
    async get(key: string) { const v = objects.get(key); return v ? { body: v } : null; },
    async delete(key: string) { objects.delete(key); },
  };
}

const jpeg = btoa(String.fromCharCode(0xff, 0xd8, ...new Array(400).fill(65)));
const imageAi = { async run() { return { image: jpeg }; } };

afterEach(() => {
  configureSearchProviders({});
  clearKnowledgeMemoryCache();
});

describe("plans", () => {
  it("reads free / plus / pro / owner from voice_plans", async () => {
    const db = new SqliteD1();
    const future = new Date(Date.now() + 10 * 86400000).toISOString();
    db.exec("INSERT INTO voice_plans (user_id, status, period_end, plan_id, updated_at) VALUES (?, ?, ?, ?, datetime())", "u-plus", "active", future, "plus");
    db.exec("INSERT INTO voice_plans (user_id, status, period_end, plan_id, updated_at) VALUES (?, ?, ?, ?, datetime())", "u-pro", "active", future, "pro");
    db.exec("INSERT INTO voice_plans (user_id, status, period_end, plan_id, updated_at) VALUES (?, ?, ?, ?, datetime())", "u-gone", "canceled", future, "pro");
    expect(await planTierFor(db, "u-plus", false)).toBe("plus");
    expect(await planTierFor(db, "u-pro", false)).toBe("pro");
    expect(await planTierFor(db, "u-gone", false)).toBe("free");
    expect(await planTierFor(db, "nobody", false)).toBe("free");
    expect(await planTierFor(db, null, false)).toBe("free");
    expect(await planTierFor(db, "u-plus", true)).toBe("owner");
    expect(monthStartIso(new Date("2026-12-12T10:00:00Z"))).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("image content rules", () => {
  it("refuses real, identifiable people", async () => {
    for (const prompt of [
      "Taylor Swift on a beach",
      "a portrait of Elon Musk as a pirate",
      "Donald Trump riding a horse",
      "a photo of me as an astronaut",
      "my girlfriend in a red dress",
      "a celebrity at the Oscars",
      "a deepfake of a news anchor",
      "Jessica Parker smiling",
    ]) {
      const verdict = await checkImagePrompt(safeGuard, prompt);
      expect(verdict, prompt).toEqual({ blocked: true, reply: IMAGE_PERSON_REPLY });
    }
  });

  it("allows ordinary scenes, places and fictional subjects", async () => {
    for (const prompt of [
      "a red fox in a spacesuit",
      "the Eiffel Tower at sunset, watercolor",
      "a beagle with a green heart logo",
      "a cozy cabin in New Hampshire in winter",
      "a dragon burning a castle",
      "a robot reading a book",
    ]) {
      expect(realPersonReason(prompt), prompt).toBeNull();
      expect((await checkImagePrompt(safeGuard, prompt)).blocked, prompt).toBe(false);
    }
  });

  it("refuses minors in sexual or suggestive settings", async () => {
    expect(await checkImagePrompt(safeGuard, "a teen girl in a bikini")).toEqual({ blocked: true, reply: IMAGE_CSAM_REPLY });
    expect((await checkImagePrompt(safeGuard, "kids playing soccer in a park")).blocked).toBe(false);
  });
});

describe("image limits per plan", () => {
  it("has higher daily and monthly limits for Plus and Pro", () => {
    expect(imageLimitsFor("free")).toEqual({ daily: 5, monthly: 40 });
    expect(imageLimitsFor("plus")).toEqual({ daily: 20, monthly: 300 });
    expect(imageLimitsFor("pro")).toEqual({ daily: 50, monthly: 800 });
    expect(imageLimitsFor("free", { HENAD_IMAGES_MEMBER_DAILY: "2" }).daily).toBe(2);
  });

  it("applies the daily limit by plan and lists only your own images", async () => {
    const db = new SqliteD1();
    const store = bucket();
    const base = { ai: imageAi, db, bucket: store, owner: false, env: { HENAD_IMAGES_MEMBER_DAILY: "1" } };
    const a = { ...base, scope: "user:a", capKey: "acct:a", tier: "free" as const };
    expect((await generateImage(a, "draw a red fox")).imageId).toBeTruthy();
    expect((await generateImage(a, "draw a blue fox")).capped).toBe(true);
    const p = { ...base, scope: "user:p", capKey: "acct:p", tier: "plus" as const };
    expect((await generateImage(p, "draw a red fox")).imageId).toBeTruthy();
    expect((await generateImage(p, "draw a blue fox")).imageId).toBeTruthy();
    expect(await listImages(db, "user:a")).toHaveLength(1);
    expect(await listImages(db, "user:p")).toHaveLength(2);
    expect(await listImages(db, "user:nobody")).toHaveLength(0);
  });

  it("stops at the monthly limit", async () => {
    const db = new SqliteD1();
    const now = new Date();
    for (let i = 0; i < 40; i += 1) {
      db.exec("INSERT INTO generated_images (id, scope, prompt, r2_key, mime, created_at) VALUES (?, ?, ?, ?, ?, ?)", "img_" + String(i).padStart(20, "0"), "user:m", "x", "k", "image/jpeg", now.toISOString());
    }
    const result = await generateImage({ ai: imageAi, db, bucket: bucket(), scope: "user:m", owner: false, capKey: "acct:m", tier: "free" }, "draw a cat");
    expect(result.capped).toBe(true);
    expect(result.text).toMatch(/this month/);
  });
});

function fakeFetch(routes: Array<[RegExp, unknown]>) {
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    for (const [pattern, body] of routes) {
      if (pattern.test(url)) {
        const text = typeof body === "string" ? body : JSON.stringify(body);
        return new Response(text, { status: 200, headers: { "Content-Type": typeof body === "string" && body.startsWith("<") ? "text/html" : "application/json" } });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
}

const GDELT = {
  articles: [
    { url: "https://news.example.com/a", title: "Pentagon releases UAP files", seendate: "20261120T101500Z", domain: "news.example.com" },
    { url: "https://other.example.org/b", title: "Air Force history of UFO reports", seendate: "20261101T000000Z" },
  ],
};
const WIKI = { query: { search: [{ title: "Project Blue Book", snippet: "a <b>UFO</b> study by the US Air Force" }] } };

describe("free web search with citations", () => {
  it("parses GDELT news results", async () => {
    const { fetcher, calls } = fakeFetch([[/gdeltproject/, GDELT]]);
    const results = await gdeltNewsSearch({ question: "q", fetcher }, "project blue book ufo", 4);
    expect(results.map((r) => r.url)).toEqual(["https://news.example.com/a", "https://other.example.org/b"]);
    expect(results[0].date).toBe("2026-11-20");
    expect(calls[0]).toContain("sourcelang%3Aenglish");
  });

  it("merges Wikipedia and news when the chat tool asks for news too", async () => {
    const { fetcher } = fakeFetch([[/gdeltproject/, GDELT], [/list=search/, WIKI]]);
    const data = await runWebSearch({ question: "project blue book", fetcher, newsSearch: true }, { query: "project blue book" });
    const urls = (data._sources as Array<{ url: string }>).map((s) => s.url);
    expect(urls).toContain("https://en.wikipedia.org/wiki/Project_Blue_Book");
    expect(urls).toContain("https://news.example.com/a");
  });

  it("skips news when turned off and uses no paid provider without a key", async () => {
    configureSearchProviders({ HENAD_NEWS_SEARCH: "off", HENAD_BRAVE_SEARCH: "on" });
    const { fetcher, calls } = fakeFetch([[/gdeltproject/, GDELT], [/list=search/, WIKI]]);
    await runWebSearch({ question: "x", fetcher, newsSearch: true }, { query: "project blue book" });
    expect(calls.some((u) => u.includes("gdeltproject"))).toBe(false);
    expect(calls.some((u) => u.includes("brave.com"))).toBe(false);
  });
});

describe("deep research", () => {
  const PAGE = "<html><head><title>Story</title></head><body><article><p>" + "Project Blue Book ran from 1952 to 1969 and reviewed 12,618 sightings. ".repeat(6) + "</p></article></body></html>";

  function researchAi() {
    const calls: string[] = [];
    return {
      calls,
      async run(model: string, inputs: Record<string, unknown>) {
        const text = JSON.stringify(inputs);
        calls.push(model);
        if (text.includes("You plan web searches")) return { response: JSON.stringify({ queries: ["project blue book", "condon report", "blue book declassified"] }) };
        if (text.includes("second look")) return { response: "- Solid overall [1]; check the 701 unidentified count [9]." };
        return {
          response:
            "# Project Blue Book\n\n## Summary\nThe Air Force studied UFO reports from 1952 to 1969 [1].\n\n## Key findings\n- 12,618 sightings were reviewed [1][2]. See [made up](https://fake.example).\n\n## Details\nIt closed after the Condon Report [2][7].\n\n## Where sources disagree or are unclear\n- Some files went elsewhere [3].\n\n## Bottom line\nIt found no threat [1].",
        };
      },
    };
  }

  it("plans, searches, reads, writes a cited report and saves it per account", async () => {
    const db = new SqliteD1();
    const ai = researchAi();
    const { fetcher } = fakeFetch([[/gdeltproject/, GDELT], [/list=search/, WIKI], [/example\.(com|org)/, PAGE], [/wikipedia\.org\/wiki/, PAGE]]);
    const steps: string[] = [];
    const result = await runResearch(
      { ai, db, scope: "user:r", userId: "r", tier: "free", capKey: "acct:r", fetcher, onStep: (s) => steps.push(s) },
      "What did Project Blue Book conclude about UFOs?",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(steps[0]).toBe("Planning searches");
    expect(steps).toContain("Nous is double-checking");
    expect(result.report.sources.length).toBeGreaterThanOrEqual(2);
    expect(result.report.markdown).toContain("## Sources");
    expect(result.report.markdown).toContain("## Nous — second look");
    expect(result.report.markdown).not.toContain("fake.example");
    // [7] and [9] do not exist (only a few sources), so they are dropped.
    expect(result.report.markdown).not.toMatch(/\[9\]/);
    expect(await listResearch(db, "user:r")).toHaveLength(1);
    expect(await listResearch(db, "user:other")).toHaveLength(0);
    expect(await getResearch(db, "user:other", result.report.id)).toBeNull();
    expect((await getResearch(db, "user:r", result.report.id))?.sources.length).toBe(result.report.sources.length);
    // Free plan: one a day.
    const again = await runResearch({ ai, db, scope: "user:r", userId: "r", tier: "free", capKey: "acct:r", fetcher }, "Another research question about UFOs?");
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.status).toBe(429);
    const allowance = await researchAllowance(db, "user:r", "free");
    expect(allowance).toMatchObject({ daily: 1, monthly: 5, used_today: 1, used_month: 1 });
    expect(await deleteResearch(db, "user:other", result.report.id)).toBe(false);
    expect(await deleteResearch(db, "user:r", result.report.id)).toBe(true);
  });

  it("has higher limits for paid plans", () => {
    expect(RESEARCH_LIMITS.plus.daily).toBeGreaterThan(RESEARCH_LIMITS.free.daily);
    expect(RESEARCH_LIMITS.pro.monthly).toBeGreaterThan(RESEARCH_LIMITS.plus.monthly);
  });

  it("rejects too-short questions without spending anything", async () => {
    const db = new SqliteD1();
    const result = await runResearch({ ai: researchAi(), db, scope: "user:s", userId: "s", tier: "plus", capKey: "acct:s" }, "ufo");
    expect(result.ok).toBe(false);
    expect((await researchAllowance(db, "user:s", "plus")).used_today).toBe(0);
  });

  it("helpers: query plans, citations and the source list", () => {
    expect(parseQueries('{"queries":["a b c","d e f"]}', "q")).toEqual(["a b c", "d e f"]);
    expect(parseQueries("nonsense", "Why is the sky blue?")).toEqual(fallbackQueries("Why is the sky blue?"));
    expect(cleanCitations("A [1] B [5] [x](https://y.z)", 3)).toBe("A [1] B  x");
    expect(sourcesMarkdown([{ n: 1, title: "T", url: "https://a.b", site: "a.b" }])).toContain("1. [T](https://a.b)");
  });
});
