/**
 * Dual Thinking round engine.
 *
 * Round 0: both hosts write a blind first take in parallel (the normal agent
 * turn, tools allowed). Those are locked. Then, depending on the mode:
 * - Collaborative: one REVISION round (skipped when the takes already match),
 *   a second only when they still clearly disagree.
 * - Debate: CHALLENGE (cross-examination), then REBUTTAL/REVISION with final
 *   positions. Max 2 rounds by default; the owner can ask for up to 5.
 * Stops early when positions are stable, converged, there's nothing to
 * challenge, or a budget runs out. A neutral synthesis closes it out.
 */

import type { AgentTurnResult } from "../agent/loop";
import type { HostId } from "../agent/hosts";
import { ownTurnOnly } from "../agent/hostTurn";
import { sanitizeAgentAnswer } from "../agent/protocol";
import { scrubTrainingTalk } from "../live/humor";
import {
  chatInputs,
  extractModelText,
  tokensFromText,
  usageNeurons,
  type AiLike,
  type ChatMode,
} from "../live/ai";
import { DIVERGENCE_THRESHOLD, SAME_THRESHOLD, STABLE_DELTA, type DivergenceResult } from "../clash/divergence";
import {
  scrubModelNames,
  parseTail,
  type DualMessage,
  type DualMeta,
  type DualMode,
  type DualType,
  type Tail,
} from "./protocol";
import {
  challengeBrief,
  dualSystemPrompt,
  hostLabel,
  rebuttalBrief,
  revisionBrief,
  synthesisBrief,
  SYNTHESIS_SYSTEM,
  type RoundContext,
} from "./prompts";
import { planDualCues, type MessageCue } from "./cues";
import { fallbackSynthesis, parseSynthesis, type Synthesis } from "./synthesis";
import { DUAL_HARD_CAP_ROUNDS } from "./limits";
import type { DualPreset, DualPresetId } from "./presets";

export const ROUND_MAX_TOKENS = { CHALLENGE: 320, REBUTTAL: 380, REVISION: 360 } as const;
export const SYNTHESIS_MAX_TOKENS = 750;
/** Output-token budget per host across the discussion rounds. */
export const HOST_ROUND_TOKEN_BUDGET = 1200;
// Real runs: first takes 9-25 s, each round 4-6 s, synthesis 10-15 s (streamed).
export const SOFT_WALL_MS = 40_000;
export const HARD_WALL_MS = 70_000;

export type ModelCall = {
  text: string;
  modelId: string;
  primaryModel: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  neurons: number;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
};

export type DualEvent =
  | { stage: "message"; message: DualMessage }
  | { stage: "cues"; cues: Record<string, MessageCue> }
  | { stage: "divergence"; round: number; score: number; method: string; will_discuss: boolean }
  | { stage: "round"; round: number; label: string }
  | { stage: "notice"; text: string };

export type StopReason =
  | "max_rounds"
  | "stable"
  | "converged"
  | "nothing_to_challenge"
  | "already_agree"
  | "budget"
  | "time"
  | "cap"
  | "host_unavailable"
  | "limited";

export type DualRunResult = {
  conversationId: string;
  mode: DualMode;
  preset: DualPresetId | null;
  messages: DualMessage[];
  initials: Partial<Record<HostId, AgentTurnResult>>;
  synthesis: Synthesis | null;
  synthesisMeta: DualMeta | null;
  rounds: number;
  stoppedBecause: StopReason | null;
  dInitial: number | null;
  dFinal: number | null;
  neurons: number;
};

export type DualDeps = {
  mode: DualMode;
  /** One of the ten mode presets, or none for plain Collaborative / Debate. */
  preset?: DualPreset | null;
  chatMode: ChatMode;
  /** Compact durable memory block appended to each host's discussion prompt. */
  durableMemory?: string;
  question: string;
  /** Discussion rounds allowed (mode default, owner may raise to 5). */
  maxRounds: number;
  primaryModels: Record<HostId, string>;
  initial(host: HostId): Promise<AgentTurnResult>;
  call(who: HostId | "synthesis", system: string, content: string, maxTokens: number): Promise<ModelCall>;
  divergence(left: string, right: string): Promise<DivergenceResult>;
  emit(event: DualEvent): Promise<void>;
  /** Is there budget for another round of about `neurons`? */
  roomFor?(neurons: number): Promise<boolean>;
  /** Called with neurons spent; `direct` = outside the agent loop. */
  spend?(neurons: number, direct: boolean): Promise<void>;
  now?: () => number;
  random?: () => number;
  uuid?: () => string;
  softWallMs?: number;
  hardWallMs?: number;
};

export function defaultRounds(mode: DualMode): number {
  if (mode === "debate") return 2;
  if (mode === "synthesis") return 0;
  return 1;
}

export function clampRounds(mode: DualMode, requested: unknown, owner: boolean): number {
  const base = defaultRounds(mode);
  if (mode === "synthesis") return 0;
  if (!owner) return mode === "collaborative" ? 2 : base;
  const n = Math.floor(Number(requested));
  if (!Number.isFinite(n) || n < 1) return mode === "collaborative" ? 2 : base;
  return Math.min(DUAL_HARD_CAP_ROUNDS, n);
}

/** One direct model call with the host's primary model and its backup. */
export async function callDualModel(
  ai: AiLike,
  models: { primary: string; fallback: string },
  system: string,
  content: string,
  maxTokens: number,
  mode: ChatMode = "normal",
): Promise<ModelCall> {
  const started = Date.now();
  const attempt = async (model: string) => {
    const inputs = chatInputs(model, system, content, mode);
    if ("max_output_tokens" in inputs) inputs.max_output_tokens = maxTokens + 200; // reasoning tokens count here
    else inputs.max_tokens = maxTokens;
    const raw = await ai.run(model, inputs);
    const text = extractModelText(raw);
    if (!text) throw new Error("empty model response");
    const usage = raw && typeof raw === "object" ? (raw as { usage?: Record<string, unknown> }).usage : undefined;
    const tokensIn = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? tokensFromText(`${system}\n${content}`));
    const tokensOut = Number(usage?.completion_tokens ?? usage?.output_tokens ?? tokensFromText(text));
    return { text, neurons: usageNeurons(raw, `${system}\n${content}`, text, model), tokensIn, tokensOut };
  };
  try {
    const out = await attempt(models.primary);
    return { ...out, modelId: models.primary, primaryModel: models.primary, fallbackUsed: false, latencyMs: Date.now() - started };
  } catch (error) {
    if (!models.fallback || models.fallback === models.primary) throw error;
    const reason = error instanceof Error ? error.message.slice(0, 120) : "primary failed";
    const out = await attempt(models.fallback);
    return {
      ...out,
      modelId: models.fallback,
      primaryModel: models.primary,
      fallbackUsed: true,
      fallbackReason: reason,
      latencyMs: Date.now() - started,
    };
  }
}

const HOSTS: HostId[] = ["henad", "cohost"];

function other(host: HostId): HostId {
  return host === "henad" ? "cohost" : "henad";
}

/** Drop a sentence the model was cut off in the middle of (hit its token cap). */
export function trimDangling(text: string): string {
  const value = String(text || "").trim();
  if (!value || /[.!?…"”')\]]$/.test(value)) return value;
  const cut = Math.max(value.lastIndexOf(". "), value.lastIndexOf("! "), value.lastIndexOf("? "), value.lastIndexOf(".\n"));
  if (cut >= value.length * 0.4) return value.slice(0, cut + 1).trim();
  return `${value}…`;
}

function cleanProse(text: string, host: HostId, question: string): string {
  return trimDangling(scrubTrainingTalk(question, scrubModelNames(sanitizeAgentAnswer(ownTurnOnly(text, host), host), question)));
}

type Turn = { host: HostId; message: DualMessage; tail: Tail };

export async function runDual(deps: DualDeps): Promise<DualRunResult> {
  const now = deps.now ?? (() => Date.now());
  const uuid = deps.uuid ?? (() => crypto.randomUUID());
  const started = now();
  const soft = deps.softWallMs ?? SOFT_WALL_MS;
  const hard = deps.hardWallMs ?? HARD_WALL_MS;
  const conversationId = uuid();
  const messages: DualMessage[] = [];
  let seq = 0;
  let neurons = 0;
  const result: DualRunResult = {
    conversationId,
    mode: deps.mode,
    preset: deps.preset?.id ?? null,
    messages,
    initials: {},
    synthesis: null,
    synthesisMeta: null,
    rounds: 0,
    stoppedBecause: null,
    dInitial: null,
    dFinal: null,
    neurons: 0,
  };

  const spend = async (amount: number, direct: boolean) => {
    neurons += amount;
    if (deps.spend) await deps.spend(amount, direct).catch(() => undefined);
  };

  const makeMessage = (
    host: HostId,
    type: DualType,
    round: number,
    text: string,
    meta: DualMeta,
    extra: Partial<DualMessage> = {},
  ): DualMessage => ({
    conversation_id: conversationId,
    message_id: uuid(),
    round,
    seq: seq++,
    speaker: host,
    type,
    text,
    immutable: type === "INITIAL_ANALYSIS",
    created_at: new Date(now()).toISOString(),
    meta,
    ...extra,
  });

  const push = async (message: DualMessage) => {
    messages.push(message);
    await deps.emit({ stage: "message", message });
  };

  // ---------------------------------------------------------------- round 0
  const initialText: Partial<Record<HostId, string>> = {};
  const initialMsg: Partial<Record<HostId, DualMessage>> = {};
  const early: { stop: StopReason | null } = { stop: null };
  await Promise.all(
    HOSTS.map(async (host) => {
      const t0 = now();
      let answer: AgentTurnResult;
      try {
        answer = await deps.initial(host);
      } catch {
        return;
      }
      result.initials[host] = answer;
      await spend(answer.neurons || 0, false);
      if (answer.capped) {
        early.stop = "cap";
        return;
      }
      if (answer.limited) early.stop = early.stop ?? "limited";
      if (answer.safety) early.stop = early.stop ?? "cap";
      const text = scrubModelNames(String(answer.text || "").trim(), deps.question);
      if (!text) return;
      initialText[host] = text;
      const meta: DualMeta = {
        model_id: answer.modelId,
        primary_model: deps.primaryModels[host],
        fallback_used: Boolean(answer.modelId && !answer.lora && answer.modelId !== deps.primaryModels[host]),
        ...(answer.limited ? { fallback_reason: "lite lane after daily allowance" } : {}),
        tokens_in: 0,
        tokens_out: tokensFromText(text),
        neurons: answer.neurons || 0,
        latency_ms: now() - t0,
      };
      const message = makeMessage(host, "INITIAL_ANALYSIS", 0, text, meta, { immutable: true });
      initialMsg[host] = message;
      await push(message);
    }),
  );

  const capped = HOSTS.map((h) => result.initials[h]).find((a) => a?.capped);
  if (capped) {
    result.stoppedBecause = "cap";
    await deps.emit({ stage: "notice", text: String(capped.text || "") });
    result.neurons = neurons;
    return result;
  }
  const missing = HOSTS.filter((h) => !initialText[h]);
  if (missing.length === 2) throw new Error("no host answered");
  if (missing.length === 1) {
    result.stoppedBecause = "host_unavailable";
    await deps.emit({ stage: "notice", text: `${hostLabel(missing[0]!)} couldn't answer this one, so there's no discussion this time.` });
    result.neurons = neurons;
    return result;
  }
  if (early.stop) {
    result.stoppedBecause = early.stop;
    if (early.stop === "limited") {
      await deps.emit({ stage: "notice", text: "You're past today's chat allowance, so they answered separately this time." });
    }
    result.neurons = neurons;
    return result;
  }

  const henadFirst = initialText.henad!;
  const nousFirst = initialText.cohost!;
  const d0 = await deps.divergence(henadFirst, nousFirst);
  await spend(d0.neurons, true);
  result.dInitial = d0.score;
  result.dFinal = d0.score;

    const willDiscuss =
    deps.mode !== "synthesis" &&
    (deps.mode === "debate" || Boolean(deps.preset?.alwaysDiscuss) || d0.score >= SAME_THRESHOLD);
  await deps.emit({ stage: "divergence", round: 0, score: d0.score, method: d0.method, will_discuss: willDiscuss });

  // ------------------------------------------------------------- the rounds
  const exchange: string[] = [];
  const latest: Partial<Record<HostId, Turn>> = {};
  const finals: Partial<Record<HostId, string>> = {};
  const outTokens: Record<HostId, number> = { henad: 0, cohost: 0 };
  let prevD = d0.score;
  let stop: StopReason | null = deps.mode === "synthesis" ? "max_rounds" : willDiscuss ? null : "already_agree";
  let unconcededMajor = false;

  const roundType = (round: number): DualType => {
    if (deps.mode === "collaborative") return round === 1 ? "REVISION" : "REBUTTAL";
    return round === 1 ? "CHALLENGE" : "REBUTTAL";
  };

  for (let round = 1; !stop && round <= deps.maxRounds; round += 1) {
    if (now() - started > hard) {
      stop = "time";
      break;
    }
    if (deps.roomFor && !(await deps.roomFor(260))) {
      stop = "budget";
      break;
    }
    if (outTokens.henad >= HOST_ROUND_TOKEN_BUDGET || outTokens.cohost >= HOST_ROUND_TOKEN_BUDGET) {
      stop = "budget";
      break;
    }
    const type = roundType(round);
    const label =
      type === "CHALLENGE" ? "Cross-examination" : type === "REVISION" ? "Working it out" : round >= deps.maxRounds ? "Rebuttal and final positions" : "Rebuttal";
    await deps.emit({ stage: "round", round, label });

    const arrived: Turn[] = [];
    const turns = await Promise.all(
      HOSTS.map(async (host): Promise<Turn | null> => {
        const opp = other(host);
        const ctx: RoundContext = {
          question: deps.question,
          mine: initialText[host]!,
          theirs: initialText[opp]!,
          exchange,
          ...(latest[opp] ? { against: { text: latest[opp]!.message.text, targets: latest[opp]!.tail.targets } } : {}),
        };
        const words = deps.preset?.words?.round;
        const brief =
          type === "CHALLENGE"
            ? challengeBrief(host, ctx, d0.score < DIVERGENCE_THRESHOLD, words)
            : type === "REVISION"
              ? revisionBrief(host, ctx, words)
              : rebuttalBrief(host, ctx, words);
        const maxTokens = ROUND_MAX_TOKENS[type as keyof typeof ROUND_MAX_TOKENS] ?? 240;
        let call: ModelCall;
        try {
          call = await deps.call(host, dualSystemPrompt(host, deps.chatMode, deps.preset, deps.durableMemory), brief, maxTokens);
        } catch {
          return null;
        }
        await spend(call.neurons, true);
        outTokens[host] += call.tokensOut;
        const { prose, tail } = parseTail(call.text);
        const text = cleanProse(prose, host, deps.question);
        if (!text) return null;
        let finalType: DualType = type;
        if (type === "REBUTTAL" && (tail.stance === "revised" || tail.stance === "conceded")) finalType = "REVISION";
        const meta: DualMeta = {
          model_id: call.modelId,
          primary_model: call.primaryModel,
          fallback_used: call.fallbackUsed,
          ...(call.fallbackReason ? { fallback_reason: call.fallbackReason } : {}),
          tokens_in: call.tokensIn,
          tokens_out: call.tokensOut,
          neurons: call.neurons,
          latency_ms: call.latencyMs,
        };
        const replyTo = latest[opp]?.message.message_id ?? initialMsg[opp]?.message_id;
        const message = makeMessage(host, finalType, round, text, meta, {
          ...(replyTo ? { reply_to: replyTo } : {}),
          ...(tail.stance ? { stance: tail.stance } : {}),
          ...(finalType === "CHALLENGE" ? { severity: tail.severity ?? (tail.targets?.length ? "major" : "minor") } : {}),
          ...(tail.targets?.length ? { targets: tail.targets } : {}),
          ...(tail.confidence ? { confidence: tail.confidence } : {}),
        });
        const turn = { host, message, tail };
        arrived.push(turn);
        return turn;
      }),
    );

    const ok = turns.filter((t): t is Turn => Boolean(t));
    if (ok.length < 2) {
      for (const turn of arrived) await push(turn.message);
      stop = "host_unavailable";
      result.rounds = round;
      break;
    }
    // Show later-round replies in the order they finished. Keep the next
    // round's prompt transcript in host order so how they talk stays the same.
    for (const turn of arrived) {
      await push(turn.message);
      if (turn.tail.final) {
        finals[turn.host] = turn.tail.final;
        const finalMessage = makeMessage(turn.host, "FINAL_POSITION", round, cleanProse(turn.tail.final, turn.host, deps.question), turn.message.meta, {
          reply_to: turn.message.message_id,
          ...(turn.tail.stance ? { stance: turn.tail.stance } : {}),
          ...(turn.tail.confidence ? { confidence: turn.tail.confidence } : {}),
          ...(turn.tail.change_mind ? { would_change_mind: cleanProse(turn.tail.change_mind, turn.host, deps.question) } : {}),
        });
        await push(finalMessage);
      }
    }
    for (const host of HOSTS) {
      const turn = arrived.find((item) => item.host === host);
      if (!turn) continue;
      latest[turn.host] = turn;
      exchange.push(`${hostLabel(turn.host)} (${turn.message.type.toLowerCase()}): ${turn.message.text}`);
    }
    result.rounds = round;

    // Where do they stand now?
    const posH = finals.henad ?? `${henadFirst} ${latest.henad!.message.text}`;
    const posN = finals.cohost ?? `${nousFirst} ${latest.cohost!.message.text}`;
    const d = await deps.divergence(posH, posN);
    await spend(d.neurons, true);
    result.dFinal = d.score;
    await deps.emit({ stage: "divergence", round, score: d.score, method: d.method, will_discuss: round < deps.maxRounds });

    const stances = ok.map((t) => t.tail.stance);
    const majors = ok.filter((t) => t.message.type === "CHALLENGE" && t.message.severity === "major" && (t.tail.targets?.length ?? 0) > 0);
    if (type === "CHALLENGE") unconcededMajor = majors.length > 0 || ok.some((t) => t.tail.severity === undefined && t.tail.targets === undefined);
    else if (stances.some((s) => s === "revised" || s === "conceded")) unconcededMajor = stances.some((s) => s === "holding");

    if (round >= deps.maxRounds) stop = "max_rounds";
    // Only stop for "nothing to challenge" when both explicitly listed no targets;
    // a missing tail or a minor point still earns a rebuttal.
    else if (type === "CHALLENGE" && majors.length === 0 && ok.every((t) => Array.isArray(t.tail.targets) && t.tail.targets.length === 0)) {
      stop = "nothing_to_challenge";
    }
    else if (type !== "CHALLENGE" && stances.every((s) => s === "revised" || s === "conceded") && d.score < DIVERGENCE_THRESHOLD) stop = "converged";
    else if (type !== "CHALLENGE" && Math.abs(d.score - prevD) < STABLE_DELTA && stances.every((s) => s !== "revised" && s !== "conceded")) stop = "stable";
    else if (deps.mode === "collaborative" && d.score < DIVERGENCE_THRESHOLD) stop = "converged";
    else if (now() - started > soft) stop = "time";
    prevD = d.score;
  }
  if (!stop) stop = "max_rounds";
  result.stoppedBecause = stop;

  // Human-conversation cues for playback, planned once the exchange exists
  // (they relate neighbouring turns, so they cannot be known mid-stream).
  const cueMap = planDualCues(messages, conversationId);
  for (const message of messages) {
    const cue = cueMap.get(message.message_id);
    if (cue) message.cue = cue;
  }
  if (cueMap.size) {
    await deps.emit({ stage: "cues", cues: Object.fromEntries(cueMap) });
  }

  // -------------------------------------------------------------- synthesis
  const henadFinal = finals.henad ?? (latest.henad ? `${latest.henad.message.text}` : henadFirst);
  const nousFinal = finals.cohost ?? (latest.cohost ? `${latest.cohost.message.text}` : nousFirst);
  const aIs: HostId = (deps.random ?? Math.random)() < 0.5 ? "henad" : "cohost";
  const pos = (host: HostId) => ({
    first: initialText[host]!,
    final: host === "henad" ? henadFinal : nousFinal,
  });
  const anon = (line: string) =>
    line
      .replace(/^Henad™/, aIs === "henad" ? "A" : "B")
      .replace(new RegExp(`^${hostLabel("cohost")}`), aIs === "cohost" ? "A" : "B");
  const dFinal = result.dFinal ?? d0.score;
  try {
    if (now() - started > hard + 10_000) throw new Error("out of time");
    const call = await deps.call(
      "synthesis",
      SYNTHESIS_SYSTEM,
      synthesisBrief({
        question: deps.question,
        a: pos(aIs),
        b: pos(other(aIs)),
        exchange: exchange.map(anon),
        mode: deps.mode,
        preset: deps.preset ?? null,
        ...(deps.preset ? { roles: { a: deps.preset.roleNames[aIs], b: deps.preset.roleNames[other(aIs)] } } : {}),
      }),
      SYNTHESIS_MAX_TOKENS,
    );
    await spend(call.neurons, true);
    result.synthesisMeta = {
      model_id: call.modelId,
      primary_model: call.primaryModel,
      fallback_used: call.fallbackUsed,
      ...(call.fallbackReason ? { fallback_reason: call.fallbackReason } : {}),
      tokens_in: call.tokensIn,
      tokens_out: call.tokensOut,
      neurons: call.neurons,
      latency_ms: call.latencyMs,
    };
    result.synthesis = parseSynthesis(call.text, aIs, dFinal, deps.question, unconcededMajor);
  } catch {
    result.synthesis = null;
  }
  if (!result.synthesis) result.synthesis = fallbackSynthesis(henadFinal, nousFinal, dFinal);
  result.neurons = neurons;
  return result;
}
