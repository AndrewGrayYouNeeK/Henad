import { describe, expect, it } from "vitest";
import type { AiLike, D1Like } from "../src/live/ai";
import { SYSTEM_PROMPT } from "../src/live/ai";
import { cohostSystemPrompt } from "../src/agent/hosts";
import {
  LAB_MODELS,
  MODEL_LAB_COMPARE_PATH,
  MODEL_LAB_DAILY_GLOBAL,
  MODEL_LAB_PATH,
  authorizeModelLab,
  handleModelLabRoute,
  keysEqual,
  labSystemPrompt,
  type ModelLabEnv,
} from "../src/owner/modelLab";

type Row = { day: string; scope: string; requests: number; neurons: number };

class MemoryD1 implements D1Like {
  rows = new Map<string, Row>();

  private key(day: string, scope: string): string {
    return `${day}|${scope}`;
  }

  prepare(sql: string) {
    const run = (values: unknown[]) => this.exec(sql, values);
    return {
      bind: (...values: unknown[]) => ({
        all: async () => run(values),
        first: async () => (await run(values)).results?.[0] ?? null,
        run: async () => run(values),
      }),
      all: async () => run([]),
      run: async () => run([]),
    };
  }

  private exec(sql: string, values: unknown[]) {
    const text = sql.replace(/\s+/g, " ").trim();
    if (text.startsWith("INSERT INTO ai_usage")) {
      const [day, scope] = values as string[];
      const key = this.key(day, scope);
      if (!this.rows.has(key)) this.rows.set(key, { day, scope, requests: 0, neurons: 0 });
      return { results: [], meta: { changes: 1 } };
    }
    if (text.startsWith("SELECT requests, neurons FROM ai_usage") || text.startsWith("SELECT requests FROM ai_usage")) {
      const [day, scope] = values as string[];
      const row = this.rows.get(this.key(day, scope));
      return {
        results: row ? [{ requests: row.requests, neurons: row.neurons }] : [],
        meta: { changes: 0 },
      };
    }
    if (text.startsWith("UPDATE ai_usage SET requests = requests + 1 WHERE")) {
      const [day, scope, max] = values as [string, string, number];
      const row = this.rows.get(this.key(day, scope));
      if (!row || row.requests + 1 > Number(max)) return { results: [], meta: { changes: 0 } };
      row.requests += 1;
      return { results: [], meta: { changes: 1 } };
    }
    if (text.startsWith("UPDATE ai_usage SET requests = requests + ?, neurons = neurons + ?")) {
      const [addRequests, addNeurons, day, scope, , maxNeurons] = values as number[];
      const row = this.rows.get(this.key(String(day), String(scope)));
      if (!row || row.neurons + Number(addNeurons) > Number(maxNeurons)) {
        return { results: [], meta: { changes: 0 } };
      }
      row.requests += Number(addRequests);
      row.neurons += Number(addNeurons);
      return { results: [], meta: { changes: 1 } };
    }
    if (text.startsWith("UPDATE ai_usage SET neurons = neurons + ?")) {
      const [extra, day, scope] = values as [number, string, string];
      const row = this.rows.get(this.key(day, scope));
      if (row) row.neurons += Number(extra);
      return { results: [], meta: { changes: row ? 1 : 0 } };
    }
    // Session lookups used by resolveSession: no owner session in these tests.
    return { results: [], meta: { changes: 0 } };
  }
}

const KEY = "test-lab-key-not-for-production-aaaaaaaa";

function env(ai?: AiLike, db?: MemoryD1): ModelLabEnv {
  return { AI: ai, WORKSPACES_DB: db, NEURAL_FORGE_MODEL_LAB_KEY: KEY };
}

describe("model lab access", () => {
  it("compares secrets in constant time and rejects empties", () => {
    expect(keysEqual(KEY, KEY)).toBe(true);
    expect(keysEqual(KEY, "nope")).toBe(false);
    expect(keysEqual("", "")).toBe(false);
    expect(keysEqual(KEY, "")).toBe(false);
  });

  it("hides the page without the key", async () => {
    const res = await handleModelLabRoute(new Request(`https://henad.youneek.dev${MODEL_LAB_PATH}`), env());
    expect(res?.status).toBe(404);
  });

  it("shows the page with the key and strips it from the URL", async () => {
    const res = await handleModelLabRoute(
      new Request(`https://henad.youneek.dev${MODEL_LAB_PATH}?k=${KEY}`),
      env(),
    );
    expect(res?.status).toBe(302);
    expect(res?.headers.get("Location")).toBe(MODEL_LAB_PATH);
    expect(res?.headers.get("Set-Cookie") || "").toContain("henad_model_lab=");
  });

  it("serves the page from the cookie after the redirect", async () => {
    const res = await handleModelLabRoute(
      new Request(`https://henad.youneek.dev${MODEL_LAB_PATH}`, {
        headers: { Cookie: `henad_model_lab=${KEY}` },
      }),
      env(),
    );
    expect(res?.status).toBe(200);
    const html = await res!.text();
    expect(html).toContain("Henad model lab");
    expect(html).toContain("Qwen 3.8 27B (Henad and Nous)");
    expect(html).toContain("Flash (previous Henad)");
    expect(html).toContain("GLM 4.7 Flash");
    expect(html).not.toContain(KEY);
    expect(html).toContain('name="robots" content="noindex,nofollow"');
  });
});

describe("model lab compare", () => {
  it("uses the fixed Henad persona with tools off and returns every lab model", async () => {
    const seen: string[] = [];
    const systems: string[] = [];
    const ai: AiLike = {
      async run(model, inputs) {
        seen.push(model);
        const sys =
          (inputs.messages as { role: string; content: string }[] | undefined)?.[0]?.content ||
          (inputs.input as { role: string; content: string }[] | undefined)?.[0]?.content ||
          "";
        systems.push(sys);
        return { response: `Hello from ${model}` };
      },
    };
    const res = await handleModelLabRoute(
      new Request(`https://henad.youneek.dev${MODEL_LAB_COMPARE_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Model-Lab-Key": KEY },
        body: JSON.stringify({ question: "what's up" }),
      }),
      env(ai, new MemoryD1()),
    );
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as { results: Array<{ label: string; model: string; text: string; ms: number }> };
    expect(body.results).toHaveLength(LAB_MODELS.length);
    expect(body.results.map((item) => item.label)).toEqual(LAB_MODELS.map((item) => item.label));
    expect(seen.sort()).toEqual(LAB_MODELS.map((item) => item.id).sort());
    expect(systems[0]).toContain(SYSTEM_PROMPT);
    expect(systems[0]).toContain("Do not call tools");
    expect(systems[0]).toContain("Only look up or mention live weather");
    expect(systems[0]).not.toContain("Valid tools:");
    expect(body.results.every((item) => item.text.startsWith("Hello from "))).toBe(true);
    expect(body.results.every((item) => item.ms >= 0)).toBe(true);
  });

  it("rate-limits after the daily global cap", async () => {
    const db = new MemoryD1();
    const day = new Date().toISOString().slice(0, 10);
    db.rows.set(`${day}|model-lab:global`, {
      day,
      scope: "model-lab:global",
      requests: MODEL_LAB_DAILY_GLOBAL,
      neurons: 0,
    });
    const ai: AiLike = { async run() { return { response: "nope" }; } };
    const res = await handleModelLabRoute(
      new Request(`https://henad.youneek.dev${MODEL_LAB_COMPARE_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Model-Lab-Key": KEY },
        body: JSON.stringify({ question: "what's up" }),
      }),
      env(ai, db),
    );
    expect(res?.status).toBe(429);
  });
});

describe("model lab prompt", () => {
  it("keeps Nous's persona unchanged and leaves her out of the lab", () => {
    const nous = cohostSystemPrompt();
    expect(nous).toContain("Only bring up live numbers (weather, prices, scores) when the person asked for them.");
    expect(labSystemPrompt()).toContain(SYSTEM_PROMPT);
    expect(labSystemPrompt()).not.toContain("You are Nous");
  });
});

describe("authorizeModelLab", () => {
  it("rejects a missing or wrong key", async () => {
    const url = new URL(`https://henad.youneek.dev${MODEL_LAB_PATH}`);
    const denied = await authorizeModelLab(new Request(url), env(), url);
    expect(denied).toBeInstanceOf(Response);
    expect((denied as Response).status).toBe(404);
  });
});
