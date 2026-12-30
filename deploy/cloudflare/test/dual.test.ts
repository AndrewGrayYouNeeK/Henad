import { describe, expect, it } from "vitest";

import {
  conflictSummary,
  cosineSimilarity,
  measureDivergence,
  parseEmbeddings,
  wordDivergence,
} from "../src/clash/divergence";
import { callDualModel, clampRounds, runDual, trimDangling, type DualDeps, type DualEvent, type ModelCall } from "../src/dual/orchestrator";
import { dualModeFrom, parseTail, publicMessage, scrubModelNames } from "../src/dual/protocol";
import { consensusScore, fallbackSynthesis, parseSynthesis, parseLooseJson } from "../src/dual/synthesis";
import {
  DUAL_MEMBER_DAILY_RUNS,
  DUAL_POOL_DAILY_NEURONS,
  DUAL_POOL_SCOPE,
  recordDualNeurons,
  reserveDualRun,
} from "../src/dual/limits";
import { saveDualFeedback, saveDualRun } from "../src/dual/store";
import { dualSystemPrompt, initialBrief } from "../src/dual/prompts";
import { resolveAiCaps, utcDay } from "../src/live/ai";
import type { AgentTurnResult } from "../src/agent/loop";
import type { HostId } from "../src/agent/hosts";
import { SqliteD1 } from "./helpers/sqliteD1";

const MODEL_NAME = /qwen|glm|gemma|gpt-oss|llama|deepseek|zhipu/i;

function turn(text: string, modelId: string, extra: Partial<AgentTurnResult> = {}): AgentTurnResult {
  return { text, modelId, neurons: 40, toolsUsed: [], voiceResting: false, voiceMessage: null, ...extra };
}

function call(text: string, modelId = "@cf/qwen/qwen3.8-27b", extra: Partial<ModelCall> = {}): ModelCall {
  return {
    text,
    modelId,
    primaryModel: modelId,
    fallbackUsed: false,
    neurons: 30,
    tokensIn: 800,
    tokensOut: 120,
    latencyMs: 5,
    ...extra,
  };
}

const HENAD_FIRST = "Kill the loan first. 6.9% guaranteed beats a maybe, and you get the $400 back sooner.";
const NOUS_FIRST = "Grab the 401(k) match first, then split it: $250 to the loan and $150 to the fund.";

type Script = {
  divergences?: number[];
  rounds?: Record<number, Partial<Record<HostId, string>>>;
  synthesis?: string;
};

function harness(mode: "debate" | "collaborative" | "synthesis", script: Script, overrides: Partial<DualDeps> = {}) {
  const events: DualEvent[] = [];
  const prompts: Array<{ who: string; content: string; system: string }> = [];
  const initialBriefs: HostId[] = [];
  let roundCalls: Record<HostId, number> = { henad: 0, cohost: 0 };
  const ds = [...(script.divergences ?? [0.3, 0.2, 0.15])];
  let n = 0;
  const deps: DualDeps = {
    mode,
    chatMode: "normal",
    question: "Pay off my 6.9% car loan or invest $400 a month?",
    maxRounds: clampRounds(mode, null, false),
    primaryModels: { henad: "@cf/qwen/qwen3.8-27b", cohost: "@cf/zai-org/glm-4.7-flash" },
    initial: async (host) => {
      initialBriefs.push(host);
      return host === "henad" ? turn(HENAD_FIRST, "@cf/qwen/qwen3.8-27b") : turn(NOUS_FIRST, "@cf/zai-org/glm-4.7-flash");
    },
    call: async (who, system, content) => {
      prompts.push({ who, content, system });
      if (who === "synthesis") return call(script.synthesis ?? "not json", "@cf/zai-org/glm-4.7-flash");
      roundCalls[who] += 1;
      const round = roundCalls[who];
      const text = script.rounds?.[round]?.[who] ?? `Round ${round} from ${who}. @@{"stance":"holding"}`;
      return call(text, who === "henad" ? "@cf/qwen/qwen3.8-27b" : "@cf/zai-org/glm-4.7-flash");
    },
    divergence: async () => ({ score: ds.shift() ?? 0.1, similarity: 0.9, crossed: false, method: "embedding", neurons: 1 }),
    emit: async (event) => {
      events.push(event);
    },
    uuid: () => `id-${n++}`,
    random: () => 0.1,
    ...overrides,
  };
  return { deps, events, prompts, initialBriefs, roundCalls: () => roundCalls };
}

const CHALLENGE_H =
  'A split just pays 6.9% longer for a maybe. Why split? @@{"severity":"major","targets":[{"quote":"split it","why":"pays interest longer"}],"confidence":"medium"}';
const CHALLENGE_N =
  'You skipped the employer match. Did you check it? @@{"severity":"major","targets":[{"quote":"Kill the loan first","why":"ignores the match"}],"confidence":"high"}';
const REBUT_H =
  'Fair, match first. After that I hold: loan wins. @@{"stance":"revised","confidence":"high","final":"Emergency fund, then match, then kill the loan.","change_mind":"loan rate under 5%"}';
const REBUT_N =
  'The split is about habit. If the match is covered, mostly loan. @@{"stance":"revised","confidence":"medium","final":"Match, then mostly loan with a small habit-builder.","change_mind":"no match available"}';

const GOOD_SYNTH = JSON.stringify({
  outcome: "agreement",
  answer: "Get the match, keep an emergency fund, then put most of it on the loan. Qwen says hi.",
  agree: ["Match first"],
  disagree: [{ point: "Small habit contribution?", a: "All-in on loan", b: "$350/$50", assumption_a: "math wins", assumption_b: "habit wins" }],
  evidence: [{ claim: "Debt payoff returns its rate risk-free", side: "both", support: "strong" }],
  confidence: "medium",
  confidence_why: "Depends on the match",
  open_questions: ["Is there a match?"],
});

describe("divergence", () => {
  it("computes cosine and divergence from embeddings, with a word fallback", async () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(parseEmbeddings({ data: [[1, 2], [3, 4]] }, 2)).toEqual([[1, 2], [3, 4]]);
    expect(parseEmbeddings({ data: [[1]] }, 2)).toBeNull();
    const ai = { run: async (model: string) => (expect(model).toBe("@cf/baai/bge-base-en-v1.5"), { data: [[1, 0], [0.6, 0.8]] }) };
    const result = await measureDivergence(ai, "a", "b");
    expect(result.method).toBe("embedding");
    expect(result.score).toBeCloseTo(0.4, 3);
    expect(result.crossed).toBe(true);
    const failing = { run: async () => { throw new Error("down"); } };
    const fallback = await measureDivergence(failing, "pay the loan off now", "pay the loan off now");
    expect(fallback.method).toBe("words");
    expect(fallback.score).toBe(0);
    expect(wordDivergence("cats sleep all day", "markets crashed today")).toBe(1);
  });

  it("covers the three reference pairs (same, related, opposed)", async () => {
    const vec: Record<string, number[]> = {
      same: [1, 0.1, 0],
      same2: [0.98, 0.12, 0.01],
      rel: [0.8, 0.6, 0],
      opp: [-0.2, 0.1, 1],
    };
    const ai = { run: async (_m: string, input: Record<string, unknown>) => ({ data: (input.text as string[]).map((t) => vec[t]!) }) };
    expect((await measureDivergence(ai, "same", "same2")).crossed).toBe(false);
    expect((await measureDivergence(ai, "same", "rel")).score).toBeLessThan(0.35);
    expect((await measureDivergence(ai, "same", "opp")).crossed).toBe(true);
    expect(conflictSummary("The loan should go first. It is guaranteed.", "The fund should go first. Markets win long run.")).toContain("Henad™");
  });
});

describe("protocol", () => {
  it("parses modes, tails and hides metadata from regular users", () => {
    expect(dualModeFrom("Debate")).toBe("debate");
    expect(dualModeFrom("collaborative")).toBe("collaborative");
    expect(dualModeFrom("synthesis")).toBe("synthesis");
    expect(dualModeFrom("independent")).toBeNull();
    expect(dualModeFrom(undefined)).toBeNull();
    const { prose, tail } = parseTail(CHALLENGE_H);
    expect(prose).toBe("A split just pays 6.9% longer for a maybe. Why split?");
    expect(tail.severity).toBe("major");
    expect(tail.targets).toEqual([{ quote: "split it", why: "pays interest longer" }]);
    expect(parseTail("Just prose, no tail.").tail).toEqual({});
    expect(parseTail('Henad: hi there @@{broken').prose).toBe("hi there");
    expect(scrubModelNames("I run on Qwen 3.8 and GLM-4.7 Flash")).not.toMatch(MODEL_NAME);
    expect(scrubModelNames("Is Llama better?", "is llama any good")).toContain("Llama");
  });

  it("keeps persona prompts free of jokes-on-demand and model names in the visible role", () => {
    const henad = dualSystemPrompt("henad");
    const nous = dualSystemPrompt("cohost");
    expect(henad).toContain("question assumptions");
    expect(nous).toContain("analyze the evidence");
    expect(henad).toContain("never tell a random or unprompted joke");
    expect(initialBrief("henad")).toContain("cannot see the other host");
  });
});

describe("runDual", () => {
  it("runs a blind, parallel first pass, then challenge and rebuttal with final positions", async () => {
    const h = harness("debate", {
      divergences: [0.3, 0.2, 0.1],
      rounds: { 1: { henad: CHALLENGE_H, cohost: CHALLENGE_N }, 2: { henad: REBUT_H, cohost: REBUT_N } },
      synthesis: GOOD_SYNTH,
    });
    const run = await runDual(h.deps);
    expect(h.initialBriefs.sort()).toEqual(["cohost", "henad"]);
    const types = run.messages.map((m) => `${m.speaker}:${m.type}:${m.round}`);
    expect(types.filter((t) => t.endsWith(":INITIAL_ANALYSIS:0"))).toHaveLength(2);
    expect(types).toContain("henad:CHALLENGE:1");
    expect(types).toContain("cohost:CHALLENGE:1");
    expect(types).toContain("henad:REVISION:2");
    expect(types).toContain("henad:FINAL_POSITION:2");
    expect(types).toContain("cohost:FINAL_POSITION:2");
    expect(run.messages.every((m) => m.conversation_id === run.conversationId)).toBe(true);
    expect(run.messages.filter((m) => m.type === "INITIAL_ANALYSIS").every((m) => m.immutable)).toBe(true);
    expect(run.rounds).toBe(2);
    expect(run.stoppedBecause).toBe("max_rounds");
    // Blind: round prompts carry both first takes only after round 0.
    expect(h.prompts.filter((p) => p.who !== "synthesis").every((p) => p.content.includes(HENAD_FIRST) && p.content.includes(NOUS_FIRST))).toBe(true);
    // Never forced: an "agreement" with an open disagreement is downgraded.
    expect(run.synthesis?.outcome).toBe("partial");
    expect(run.synthesis?.source).toBe("model");
    expect(run.synthesis?.answer).not.toMatch(MODEL_NAME);
    // Anonymized A/B: random 0.1 -> Henad is A.
    const synthPrompt = h.prompts.find((p) => p.who === "synthesis")!;
    expect(synthPrompt.content).not.toContain("Henad");
    expect(synthPrompt.content).not.toContain("Nous");
    expect(run.synthesis?.disagree[0]?.henad).toBe("All-in on loan");
    expect(run.synthesis?.disagree[0]?.nous).toBe("$350/$50");
    // Metadata records the real model, only in meta.
    expect(run.messages.find((m) => m.type === "INITIAL_ANALYSIS")!.meta.model_id).toMatch(/qwen|glm/);
    const pub = publicMessage(run.messages[0]!, false);
    expect(JSON.stringify(pub)).not.toMatch(MODEL_NAME);
    expect(publicMessage(run.messages[0]!, true).meta).toBeDefined();
  });

  it("emits first takes and later rounds in the order each host finishes", async () => {
    const h = harness(
      "debate",
      {
        divergences: [0.3, 0.2, 0.1],
        rounds: { 1: { henad: CHALLENGE_H, cohost: CHALLENGE_N }, 2: { henad: REBUT_H, cohost: REBUT_N } },
        synthesis: GOOD_SYNTH,
      },
      {
        initial: async (host) => {
          if (host === "henad") await new Promise((resolve) => setTimeout(resolve, 30));
          return host === "henad" ? turn(HENAD_FIRST, "@cf/qwen/qwen3.8-27b") : turn(NOUS_FIRST, "@cf/zai-org/glm-4.7-flash");
        },
        call: async (who, system, content) => {
          h.prompts.push({ who, content, system });
          if (who === "synthesis") return call(GOOD_SYNTH, "@cf/zai-org/glm-4.7-flash");
          if (who === "henad") await new Promise((resolve) => setTimeout(resolve, 30));
          const round = content.includes("Cross-examine") || content.includes("stress-test") ? 1 : 2;
          const text = (round === 1 ? { henad: CHALLENGE_H, cohost: CHALLENGE_N } : { henad: REBUT_H, cohost: REBUT_N })[who]!;
          return call(text, who === "henad" ? "@cf/qwen/qwen3.8-27b" : "@cf/zai-org/glm-4.7-flash");
        },
      },
    );
    const run = await runDual(h.deps);
    const spoken = h.events
      .filter((event): event is Extract<typeof event, { stage: "message" }> => event.stage === "message")
      .map((event) => `${event.message.round}:${event.message.speaker}:${event.message.type}`);
    expect(spoken.filter((line) => line.startsWith("0:"))).toEqual(["0:cohost:INITIAL_ANALYSIS", "0:henad:INITIAL_ANALYSIS"]);
    expect(spoken.filter((line) => line.startsWith("1:") && line.endsWith(":CHALLENGE"))).toEqual(["1:cohost:CHALLENGE", "1:henad:CHALLENGE"]);
    expect(run.messages.filter((m) => m.type === "INITIAL_ANALYSIS").map((m) => m.speaker)).toEqual(["cohost", "henad"]);
    // Later-round prompt transcript stays in host order so the next brief is unchanged.
    const rebuttal = h.prompts.find((p) => p.who === "henad" && p.content.includes("Now answer"));
    const discussion = rebuttal?.content.split("The discussion so far:\n")[1] ?? "";
    expect(discussion.indexOf("Henad™ (challenge)")).toBeGreaterThanOrEqual(0);
    expect(discussion.indexOf("Henad™ (challenge)")).toBeLessThan(discussion.indexOf("Nous (challenge)"));
  });

  it("stops a debate after round 1 when nobody has a major challenge", async () => {
    const h = harness("debate", {
      rounds: { 1: { henad: 'Nothing to fight about. @@{"severity":"minor","targets":[]}', cohost: 'Agreed, nothing major. @@{"severity":"minor","targets":[]}' } },
    });
    const run = await runDual(h.deps);
    expect(run.rounds).toBe(1);
    expect(run.stoppedBecause).toBe("nothing_to_challenge");
    expect(run.synthesis?.source).toBe("fallback");
  });

  it("keeps going when a challenge came back without its tail", async () => {
    const h = harness("debate", {
      divergences: [0.2, 0.2, 0.1],
      rounds: { 1: { henad: "You skipped the match.", cohost: "Taxes eat that edge." }, 2: { henad: REBUT_H, cohost: REBUT_N } },
    });
    const run = await runDual(h.deps);
    expect(run.rounds).toBe(2);
  });

  it("parses synthesis JSON with bad escapes, fences or a cut-off tail", () => {
    expect(parseLooseJson('{"answer":"if \\$400 hurts, pay it"}')?.answer).toBe("if $400 hurts, pay it");
    expect(parseLooseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    const cut = parseLooseJson('{"outcome":"partial","answer":"Depends.","agree":["one","tw');
    expect(cut?.answer).toBe("Depends.");
    expect(cut?.agree).toEqual(["one"]);
  });

  it("trims a sentence cut off by the token cap", () => {
    expect(trimDangling("The loan wins. The fund is a g")).toBe("The loan wins.");
    expect(trimDangling("All good.")).toBe("All good.");
    expect(trimDangling("short cut")).toBe("short cut…");
  });

  it("synthesis combines the first takes, skips the exchange, and keeps disagreements", async () => {
    const h = harness("synthesis", {
      divergences: [0.4],
      synthesis: JSON.stringify({
        outcome: "agreement",
        answer: "It depends on the emergency fund.",
        disagree: [{ point: "Where leftover cash goes", a: "invest", b: "pay the loan" }],
      }),
    });
    const run = await runDual(h.deps);
    expect(run.rounds).toBe(0);
    expect(run.stoppedBecause).toBe("max_rounds");
    expect(Object.values(h.roundCalls()).reduce((a, b) => a + b, 0)).toBe(0);
    expect(run.synthesis?.answer).toContain("emergency fund");
    // Never force a winner: an "agreement" label with open disagreements is at most partial.
    expect(run.synthesis?.outcome).toBe("partial");
    expect(run.synthesis?.disagree.length).toBeGreaterThan(0);
  });

  it("collaborative skips the round when the first takes already match", async () => {
    const h = harness("collaborative", { divergences: [0.05] });
    const run = await runDual(h.deps);
    expect(run.rounds).toBe(0);
    expect(run.stoppedBecause).toBe("already_agree");
    expect(h.roundCalls()).toEqual({ henad: 0, cohost: 0 });
    expect(run.synthesis?.outcome).toBe("agreement");
  });

  it("collaborative stops after one revision once positions are close", async () => {
    const h = harness("collaborative", { divergences: [0.3, 0.2], rounds: { 1: { henad: REBUT_H, cohost: REBUT_N } } });
    const run = await runDual(h.deps);
    expect(run.rounds).toBe(1);
    expect(run.messages.some((m) => m.type === "REVISION")).toBe(true);
    expect(run.stoppedBecause).toBe("converged");
  });

  it("stops when positions are stable and caps the owner at 5 rounds", async () => {
    expect(clampRounds("debate", 9, true)).toBe(5);
    expect(clampRounds("debate", 9, false)).toBe(2);
    const holding = 'Still holding. @@{"severity":"major","stance":"holding","targets":[{"quote":"x","why":"y"}]}';
    const h = harness("debate", {
      divergences: [0.4, 0.4, 0.41, 0.41, 0.41, 0.41],
      rounds: { 1: { henad: holding, cohost: holding }, 2: { henad: holding, cohost: holding }, 3: { henad: holding, cohost: holding } },
    }, { maxRounds: clampRounds("debate", 5, true) });
    const run = await runDual(h.deps);
    expect(run.stoppedBecause).toBe("stable");
    expect(run.rounds).toBe(2);
    expect(run.synthesis?.outcome).toBe("unresolved");
  });

  it("stops on budget and on time", async () => {
    const h = harness("debate", {}, { roomFor: async () => false });
    const run = await runDual(h.deps);
    expect(run.stoppedBecause).toBe("budget");
    expect(run.rounds).toBe(0);
    let t = 0;
    const slow = harness("debate", {}, { now: () => (t += 30_000) });
    const late = await runDual(slow.deps);
    expect(late.stoppedBecause).toBe("time");
  });

  it("falls back cleanly when a host fails or a cap fires", async () => {
    const h = harness("debate", {}, {
      initial: async (host) => {
        if (host === "cohost") throw new Error("both models down");
        return turn(HENAD_FIRST, "@cf/qwen/qwen3.8-27b");
      },
    });
    const run = await runDual(h.deps);
    expect(run.stoppedBecause).toBe("host_unavailable");
    expect(run.synthesis).toBeNull();
    expect(h.events.some((e) => e.stage === "notice" && /Nous couldn't answer/.test(e.text))).toBe(true);
    const capped = harness("debate", {}, { initial: async () => turn("That's all the chat for today.", "", { capped: true }) });
    const cappedRun = await runDual(capped.deps);
    expect(cappedRun.stoppedBecause).toBe("cap");
    expect(cappedRun.messages).toHaveLength(0);
  });

  it("records backups in metadata only", async () => {
    const h = harness("debate", { rounds: { 1: { henad: CHALLENGE_H, cohost: CHALLENGE_N }, 2: { henad: REBUT_H, cohost: REBUT_N } } }, {
      initial: async (host) =>
        host === "henad" ? turn(HENAD_FIRST, "@cf/openai/gpt-oss-120b") : turn(NOUS_FIRST, "@cf/zai-org/glm-4.7-flash"),
    });
    const run = await runDual(h.deps);
    const henad = run.messages.find((m) => m.speaker === "henad" && m.type === "INITIAL_ANALYSIS")!;
    expect(henad.meta.fallback_used).toBe(true);
    expect(henad.meta.primary_model).toBe("@cf/qwen/qwen3.8-27b");
    expect(JSON.stringify(publicMessage(henad, false))).not.toMatch(/gpt-oss|fallback/i);
  });
});

describe("callDualModel", () => {
  it("uses the backup when the primary fails and says so in metadata", async () => {
    const seen: string[] = [];
    const ai = {
      run: async (model: string, inputs: Record<string, unknown>) => {
        seen.push(model);
        if (model.includes("qwen")) throw new Error("capacity");
        expect(inputs.max_output_tokens ?? inputs.max_tokens).toBeGreaterThan(0);
        return { response: "Backup answer", usage: { prompt_tokens: 100, completion_tokens: 10 } };
      },
    };
    const out = await callDualModel(ai, { primary: "@cf/qwen/qwen3.8-27b", fallback: "@cf/openai/gpt-oss-120b" }, "s", "c", 200);
    expect(seen).toEqual(["@cf/qwen/qwen3.8-27b", "@cf/openai/gpt-oss-120b"]);
    expect(out.fallbackUsed).toBe(true);
    expect(out.text).toBe("Backup answer");
    expect(out.tokensIn).toBe(100);
  });
});

describe("synthesis", () => {
  it("scores consensus and builds a fallback without forcing agreement", () => {
    expect(consensusScore(0, 3, 0)).toBe(100);
    expect(consensusScore(0.5, 0, 2)).toBe(0);
    expect(fallbackSynthesis("Loan first.", "Fund first.", 0.4).outcome).toBe("unresolved");
    expect(fallbackSynthesis("Loan first.", "Loan first.", 0.02).outcome).toBe("agreement");
    expect(parseSynthesis("nope", "henad", 0.2, "q", false)).toBeNull();
    const unconceded = parseSynthesis(
      JSON.stringify({ outcome: "agreement", answer: "Fine.", agree: ["x"], disagree: [] }),
      "cohost",
      0.1,
      "q",
      true,
    );
    expect(unconceded?.outcome).toBe("partial");
  });
});

describe("limits and storage", () => {
  const caps = resolveAiCaps({});

  it("gives members 5 runs a day, owner unlimited, signed-out none", async () => {
    const db = new SqliteD1();
    expect((await reserveDualRun({ db, owner: false, signedIn: false, capKey: "ip:1", caps })).ok).toBe(false);
    for (let i = 0; i < DUAL_MEMBER_DAILY_RUNS; i += 1) {
      expect((await reserveDualRun({ db, owner: false, signedIn: true, capKey: "acct:1", caps })).ok).toBe(true);
    }
    const sixth = await reserveDualRun({ db, owner: false, signedIn: true, capKey: "acct:1", caps });
    expect(sixth.ok).toBe(false);
    if (!sixth.ok) {
      expect(sixth.reason).toBe("member_daily");
      expect(sixth.notice).not.toMatch(MODEL_NAME);
    }
    for (let i = 0; i < 10; i += 1) {
      expect((await reserveDualRun({ db, owner: true, signedIn: true, capKey: "owner", caps })).ok).toBe(true);
    }
  });

  it("shares a 4,000-neuron pool across non-owners", async () => {
    const db = new SqliteD1();
    await recordDualNeurons({ db, owner: false, capKey: "acct:2", neurons: DUAL_POOL_DAILY_NEURONS, direct: true });
    const rows = db.rows("SELECT neurons FROM ai_usage WHERE day = ? AND scope = ?", utcDay(), DUAL_POOL_SCOPE);
    expect(Number(rows[0]?.neurons)).toBe(DUAL_POOL_DAILY_NEURONS);
    const blocked = await reserveDualRun({ db, owner: false, signedIn: true, capKey: "acct:3", caps });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe("pool");
    expect((await reserveDualRun({ db, owner: true, signedIn: true, capKey: "owner", caps })).ok).toBe(true);
  });

  it("stores runs, locks first takes, and takes one vote per person", async () => {
    const db = new SqliteD1();
    const h = harness("debate", { rounds: { 1: { henad: CHALLENGE_H, cohost: CHALLENGE_N }, 2: { henad: REBUT_H, cohost: REBUT_N } }, synthesis: GOOD_SYNTH });
    const run = await runDual(h.deps);
    await saveDualRun(db, run, "acct:9", "thread-1");
    expect(db.rows("SELECT COUNT(*) AS n FROM dual_messages")[0]?.n).toBe(run.messages.length);
    expect(() => db.sqlite.exec("UPDATE dual_messages SET text = 'edited' WHERE type = 'INITIAL_ANALYSIS'")).toThrow(/locked/);
    expect(await saveDualFeedback(db, run.conversationId, "acct:other", "henad")).toBe(false);
    expect(await saveDualFeedback(db, run.conversationId, "acct:9", "henad")).toBe(true);
    expect(await saveDualFeedback(db, run.conversationId, "acct:9", "synthesis")).toBe(true);
    const votes = db.rows("SELECT pick FROM dual_feedback WHERE conversation_id = ?", run.conversationId);
    expect(votes).toEqual([{ pick: "synthesis" }]);
  });
});
