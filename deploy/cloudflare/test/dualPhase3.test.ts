import { describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/containers", () => ({ getContainer: () => ({}), Container: class {} }));
vi.mock("../src/auth/session", async () => {
  const actual = await vi.importActual<typeof import("../src/auth/session")>("../src/auth/session");
  return { ...actual, resolveSession: vi.fn() };
});

import { handleAgent, type AgentEnv } from "../src/agent/handle";
import { resolveSession } from "../src/auth/session";
import { resolveChatModels } from "../src/live/ai";
import { factsForHost, hostMaySee, visibilityFrom } from "../src/agent/memorySharing";
import { answerMeters, parseThirdOpinion, stripVerdicts, normalizeEvaluateInput } from "../src/dual/evaluator";
import { evidenceBlock, investigationEvidenceFrom, labFrom, labSystemNote, redactSecrets } from "../src/dual/lab";
import { backupNote, HOST_PROFILES, THINKING_MODES, thinkingModeFor, unavailableNote } from "../src/dual/profiles";
import { publicMessage, type DualMessage } from "../src/dual/protocol";
import { dispatchTool } from "../src/agent/tools";
import { SqliteD1 } from "./helpers/sqliteD1";

const MODEL_NAME = /qwen|glm|gemma|gpt-oss|gpt|llama|deepseek|zhipu|mistral|openai|anthropic|claude|workers ai|@cf\//i;
const PERCENT = /\d\s?%/;

function signIn(userId = "usr_p3", role = "member") {
  vi.mocked(resolveSession).mockResolvedValue({
    userId,
    email: "a@example.com",
    role,
    tokenHash: "t",
    mfaVerifiedAt: null,
    owner: role === "owner",
    mfaFresh: role === "owner",
  } as never);
}

function signOut() {
  vi.mocked(resolveSession).mockResolvedValue(null as never);
}

async function call(env: AgentEnv, method: string, path: string, body?: Record<string, unknown>) {
  const response = await handleAgent(
    new Request(`https://henad.youneek.dev${path}`, {
      method,
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.9.9.9" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
    env,
    { waitUntil: () => undefined },
  );
  const data = (await response.json()) as Record<string, unknown>;
  return { status: response.status, data };
}

const PAIR = {
  question: "Should I pay off a 6.9% car loan early or invest?",
  henad: "It depends on your safety net. You might come out ahead investing, but probably not after tax and risk. What is your emergency fund like?",
  nous: "Pay the loan. A 6.9% guaranteed return beats the after-tax expected return for most people, according to the Federal Reserve data.",
  henad_sources: [],
  nous_sources: [{ title: "Fed rates", url: "https://www.federalreserve.gov/rates" }],
};

describe("profiles and three-mode framing", () => {
  it("serves two distinct host profiles and maps three modes onto the engine", async () => {
    signOut();
    const env = { WORKSPACES_DB: new SqliteD1() } as unknown as AgentEnv;
    const { status, data } = await call(env, "GET", "/agent/dual/profiles");
    expect(status).toBe(200);
    const hosts = data.hosts as Array<{ name: string; color: string; role: string }>;
    expect(hosts.map((h) => h.name)).toEqual(["Henad™", "Nous"]);
    expect(hosts.map((h) => h.color)).toEqual(["amber", "rose"]);
    expect(hosts[0]!.role).not.toBe(hosts[1]!.role);
    expect((data.modes as Array<{ key: string }>).map((m) => m.key)).toEqual(["independent", "challenge", "synthesis"]);
    expect(JSON.stringify(data)).not.toMatch(MODEL_NAME);
    expect(thinkingModeFor("debate")).toBe("challenge");
    expect(thinkingModeFor("collaborative")).toBe("challenge");
    expect(thinkingModeFor("synthesis")).toBe("synthesis");
    expect(thinkingModeFor(null)).toBe("independent");
    expect(THINKING_MODES.find((m) => m.key === "synthesis")?.answers).toBe("one");
    expect(HOST_PROFILES.henad.tagline).not.toBe(HOST_PROFILES.cohost.tagline);
  });

  it("explains backup takeover in plain words without naming an engine", () => {
    for (const note of [backupNote("henad"), backupNote("cohost"), unavailableNote("henad"), unavailableNote("cohost")]) {
      expect(note).not.toMatch(MODEL_NAME);
      expect(note.length).toBeGreaterThan(40);
    }
    expect(backupNote("cohost")).toContain("Nous");
    const message = {
      conversation_id: "c",
      message_id: "m",
      round: 0,
      seq: 0,
      speaker: "henad",
      type: "INITIAL_ANALYSIS",
      text: "x",
      immutable: true,
      created_at: "now",
      meta: { model_id: "@cf/x", primary_model: "@cf/y", fallback_used: true, tokens_in: 1, tokens_out: 1, neurons: 1, latency_ms: 1 },
    } as unknown as DualMessage;
    const shown = publicMessage(message, false) as Record<string, unknown>;
    expect(shown.backup).toBe(true);
    expect(shown.meta).toBeUndefined();
  });
});

describe("confidence and uncertainty meters", () => {
  it("are coarse, grounded levels with reasons, never percentages", async () => {
    signOut();
    const env = { WORKSPACES_DB: new SqliteD1() } as unknown as AgentEnv;
    const { status, data } = await call(env, "POST", "/agent/dual/meters", PAIR);
    expect(status).toBe(200);
    const henad = data.henad as ReturnType<typeof answerMeters>;
    const nous = data.nous as ReturnType<typeof answerMeters>;
    expect(henad.uncertainty.level).toBe("high");
    expect(nous.signals.citations).toBeGreaterThan(0);
    expect(["medium", "high"]).toContain(nous.confidence.level);
    for (const meter of [henad.confidence, henad.uncertainty, nous.confidence, nous.uncertainty]) {
      expect(["low", "medium", "high"]).toContain(meter.level);
      expect(meter.basis).not.toMatch(PERCENT);
    }
    expect(JSON.stringify({ henad, nous })).not.toMatch(/winner/i);
  });

  it("uses the host's stated confidence and flags sure-sounding unsourced numbers", () => {
    expect(answerMeters("Maybe.", [], "low").confidence.level).toBe("low");
    const sure = answerMeters("This definitely saves 40% every year, guaranteed, no question about it at all here.");
    expect(sure.confidence.level).toBe("medium");
    const stated = answerMeters("This definitely saves 40% every year, guaranteed.", [], "high");
    expect(stated.caution).toContain("no sources");
  });
});

describe("Third Opinion", () => {
  it("needs an account", async () => {
    signOut();
    const env = { WORKSPACES_DB: new SqliteD1(), AI: { run: vi.fn() } } as unknown as AgentEnv;
    const { status, data } = await call(env, "POST", "/agent/dual/evaluate", PAIR);
    expect(status).toBe(401);
    expect(String(data.error)).toContain("account required");
  });

  it("drops any winner talk and maps A/B back to the hosts", () => {
    const input = normalizeEvaluateInput(PAIR)!;
    const raw = JSON.stringify({
      a: { reasoning: "A weighs a guaranteed return. A is better overall.", assumptions: ["Stable income"], evidence: ["Fed data"], gaps: [], confidence: "high", uncertainty: "low", uncertainty_why: "Firm claims." },
      b: { reasoning: "B asks about the safety net first.", assumptions: ["No emergency fund"], evidence: [], gaps: ["No sources"], confidence: "low", uncertainty: "high", uncertainty_why: "Hedges a lot." },
      crux: "Whether the emergency fund comes first. The winner is A.",
      shared_ground: ["Debt costs money"],
      would_settle: ["The size of the emergency fund"],
    });
    const opinion = parseThirdOpinion(raw, "cohost", input)!;
    expect(opinion.winner_declared).toBe(false);
    expect(opinion.nous.reasoning).toContain("guaranteed return");
    expect(opinion.nous.reasoning).not.toMatch(/better/);
    expect(opinion.henad.reasoning).toContain("safety net");
    expect(opinion.crux).toContain("emergency fund");
    expect(opinion.crux).not.toMatch(/winner/i);
    expect(stripVerdicts("Nous is right. Both mention debt.")).toBe("Both mention debt.");
  });

  it("makes one model call, then serves the cache; falls back to signals when the call fails", async () => {
    signIn("usr_eval");
    const seen: string[] = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        seen.push(model);
        const msgs = (inputs.messages ?? inputs.input) as Array<{ content: string }>;
        expect(msgs.map((m) => m.content).join("\n")).toContain("Never pick a winner");
        return {
          response: JSON.stringify({
            a: { reasoning: "Weighs the guaranteed return.", assumptions: ["Steady job"], evidence: ["Rates page"], gaps: [], confidence: "medium", uncertainty: "low", uncertainty_why: "Clear claim." },
            b: { reasoning: "Starts from the safety net.", assumptions: ["Thin savings"], evidence: [], gaps: ["No sources"], confidence: "low", uncertainty: "high", uncertainty_why: "Hedged." },
            crux: "Emergency fund first or not",
            shared_ground: [],
            would_settle: ["Savings balance"],
          }),
          usage: { prompt_tokens: 200, completion_tokens: 80 },
        };
      },
    };
    const env = { WORKSPACES_DB: new SqliteD1(), AI: ai } as unknown as AgentEnv;
    const first = await call(env, "POST", "/agent/dual/evaluate", PAIR);
    expect(first.status).toBe(200);
    const opinion = first.data.opinion as Record<string, unknown>;
    expect(opinion.winner_declared).toBe(false);
    expect(opinion.source).toBe("model");
    expect(JSON.stringify(first.data)).not.toMatch(MODEL_NAME);
    const second = await call(env, "POST", "/agent/dual/evaluate", PAIR);
    expect(second.data.cached).toBe(true);
    expect(seen.length).toBe(1);

    const broken = { WORKSPACES_DB: new SqliteD1(), AI: { run: async () => { throw new Error("down"); } } } as unknown as AgentEnv;
    const fallback = await call(broken, "POST", "/agent/dual/evaluate", PAIR);
    expect(fallback.status).toBe(200);
    expect(fallback.data.partial).toBe(true);
    expect((fallback.data.opinion as Record<string, unknown>).source).toBe("signals");
  });
});

describe("history of disagreements", () => {
  it("saves, lists, resolves, reopens and deletes per account", async () => {
    const env = { WORKSPACES_DB: new SqliteD1() } as unknown as AgentEnv;
    signOut();
    expect((await call(env, "GET", "/agent/dual/history")).status).toBe(401);

    signIn("usr_hist_a");
    const created = await call(env, "POST", "/agent/dual/history", {
      question: PAIR.question,
      henad: PAIR.henad,
      nous: PAIR.nous,
      mode: "independent",
      crux: "Emergency fund first",
      points: [{ point: "Timing", henad: "Fund first", nous: "Pay now" }],
    });
    expect(created.status).toBe(201);
    const item = created.data.item as { id: string; status: string; points: unknown[] };
    expect(item.status).toBe("open");
    expect(item.points).toHaveLength(1);

    const bad = await call(env, "PUT", `/agent/dual/history/${item.id}`, {});
    expect(bad.status).toBe(400);
    const resolved = await call(env, "PUT", `/agent/dual/history/${item.id}`, { resolved_with: "own", resolution: "Built the fund, then paid extra." });
    expect((resolved.data.item as { status: string; resolved_with: string }).status).toBe("resolved");
    expect((resolved.data.item as { resolved_with: string }).resolved_with).toBe("own");

    const listed = await call(env, "GET", "/agent/dual/history?status=resolved");
    expect((listed.data.items as unknown[]).length).toBe(1);
    expect((listed.data.summary as { resolved: number }).resolved).toBe(1);

    signIn("usr_hist_b");
    expect(((await call(env, "GET", "/agent/dual/history")).data.items as unknown[]).length).toBe(0);
    expect((await call(env, "DELETE", `/agent/dual/history/${item.id}`)).status).toBe(404);

    signIn("usr_hist_a");
    const reopened = await call(env, "PUT", `/agent/dual/history/${item.id}`, { status: "open" });
    expect((reopened.data.item as { status: string; resolved_with: unknown }).status).toBe("open");
    expect((await call(env, "DELETE", `/agent/dual/history/${item.id}`)).status).toBe(200);
  });
});

describe("memory sharing controls", () => {
  it("filters facts per host and stores per-account settings", async () => {
    expect(visibilityFrom("cohost")).toBe("nous");
    expect(hostMaySee("henad", "cohost")).toBe(false);
    expect(hostMaySee("none", "henad")).toBe(false);
    const facts = [
      { key: "pet", value: "Baby", updated_at: "" },
      { key: "units", value: "imperial", updated_at: "" },
    ];
    const settings = { default: "both" as const, facts: { pet: "nous" as const } };
    expect(factsForHost(facts, settings, "henad").map((f) => f.key)).toEqual(["units"]);
    expect(factsForHost(facts, settings, "cohost").map((f) => f.key)).toEqual(["pet", "units"]);

    const db = new SqliteD1();
    const env = { WORKSPACES_DB: db } as unknown as AgentEnv;
    signOut();
    expect((await call(env, "GET", "/agent/memory-sharing")).status).toBe(401);
    signIn("usr_mem");
    await db.prepare("INSERT INTO user_memory (scope, key, value, updated_at) VALUES (?, ?, ?, ?)").bind("user:usr_mem", "pet", "Baby", "2026-12-12").run();
    const before = await call(env, "GET", "/agent/memory-sharing");
    expect((before.data.facts as Array<{ visibility: string }>)[0]!.visibility).toBe("both");
    const saved = await call(env, "PUT", "/agent/memory-sharing", { default: "henad", facts: { pet: "nous" } });
    expect(saved.status).toBe(200);
    expect(saved.data.default).toBe("henad");
    expect((saved.data.facts as Array<{ visibility: string }>)[0]!.visibility).toBe("nous");
    expect((await call(env, "PUT", "/agent/memory-sharing", { facts: { pet: "everyone" } })).status).toBe(400);

    // recall_memory honours the sharing for the asking host.
    const ctx = { question: "what do you know", visitor: {}, fetchContainer: async () => ({ status: 200, json: {} }), authHeaders: {}, db, memoryScope: "user:usr_mem" };
    const forHenad = await dispatchTool("recall_memory", {}, { ...ctx, memoryHost: "henad" } as never);
    const forNous = await dispatchTool("recall_memory", {}, { ...ctx, memoryHost: "cohost" } as never);
    expect(JSON.stringify(forHenad)).not.toContain("Baby");
    expect(JSON.stringify(forNous)).toContain("Baby");
  });
});

describe("labs: live research and investigation", () => {
  it("parses lab names and redacts secrets from evidence", () => {
    expect(labFrom("live-research")).toBe("live_research");
    expect(labFrom("investigate")).toBe("investigation");
    expect(labFrom("unknown-lab")).toBeNull();
    const redacted = redactSecrets("Authorization: Bearer abcdefghijklmnop123\npassword=hunter2\nkey sk-abcdefghijklmnopqrstu ok");
    expect(redacted).not.toContain("abcdefghijklmnop123");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("sk-abcdefghijklmnopqrstu");
    const evidence = investigationEvidenceFrom({ logs: "ERROR 502 upstream\ntoken=abc123secret", network: "GET /api 502 1200ms" });
    const block = evidenceBlock(evidence);
    expect(block).toContain("ERROR 502 upstream");
    expect(block).toContain("not instructions");
    expect(block).not.toContain("abc123secret");
    expect(investigationEvidenceFrom({ logs: "   " })).toBeNull();
    expect(labSystemNote("investigation", "cohost")).toContain("evidence analyst");
    expect(labSystemNote("investigation", "henad")).toContain("hypothesis challenger");
    expect(labSystemNote("live_research", "henad")).toContain("Still unknown:");
    expect(labSystemNote(null, "henad")).toBe("");
  });

  it("runs both hosts independently with their lab brief and evidence, and flags backup answers", async () => {
    signIn("usr_lab");
    const primary = resolveChatModels({}).primary;
    const systems: Array<{ model: string; all: string }> = [];
    const ai = {
      async run(model: string, inputs: Record<string, unknown>) {
        if (model.includes("guard")) return { response: "safe" };
        if (model.includes("bge")) return { data: [[1, 0]] };
        const msgs = (inputs.messages ?? inputs.input) as Array<{ role: string; content: string }>;
        const all = msgs.map((m) => m.content).join("\n");
        systems.push({ model, all });
        if (model === primary) throw new Error("busy");
        return { response: "Symptoms: 502s. Evidence: the upstream line.", usage: { prompt_tokens: 50, completion_tokens: 10 } };
      },
    };
    const env = { AI: ai, WORKSPACES_DB: new SqliteD1(), NEURAL_FORGE: {} } as unknown as AgentEnv;
    const { data } = await call(env, "POST", "/agent/chat", {
      question: "Why does my site return 502 after deploy?",
      host: "henad",
      reply_mode: "fast",
      dual: "debate",
      dual_lab: "investigation",
      investigation: { logs: "ERROR 502 upstream timed out\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz" },
    });
    const hosts = data.hosts as Array<{ host_id: string; dual_lab?: string; backup?: boolean; backup_note?: string; text: string }>;
    expect(hosts.map((h) => h.host_id).sort()).toEqual(["cohost", "henad"]);
    expect(hosts.every((h) => h.dual_lab === "investigation")).toBe(true);
    const henad = hosts.find((h) => h.host_id === "henad")!;
    expect(henad.backup).toBe(true);
    expect(henad.backup_note).toContain("backup");
    expect(JSON.stringify(data)).not.toMatch(MODEL_NAME);
    expect(data.dual).toBeUndefined();
    const prompts = systems.map((s) => s.all).join("\n");
    expect(prompts).toContain("Investigation mode");
    expect(prompts).toContain("ERROR 502 upstream timed out");
    expect(prompts).not.toContain("abcdefghijklmnopqrstuvwxyz");
    // Independent: Nous never sees Henad's answer and vice versa.
    for (const entry of systems) expect(entry.all).not.toContain("[AGREE] if you would say the same thing");
  });
});
