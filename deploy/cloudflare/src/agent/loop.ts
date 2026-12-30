/**
 * Agentic chat turn: model decides whether to call tools or answer.
 * Every model call reserves against the existing AI neuron caps.
 *
 * GPT-OSS 120B on Workers AI uses the Responses API (`input`, `reasoning`,
 * `max_output_tokens`). Passing a native `tools` array is rejected in
 * production, so 120B uses the JSON tool protocol in the system prompt — the
 * same request shape as `/live/ask`. Native `tools` stay only for the 8B
 * chat-completions fallback.
 */

import {
  NORMAL_TEMPERATURE,
  addExtraNeurons,
  chatModelExtras,
  chatMode,
  extractModelText,
  ipScope,
  limitResetsAt,
  liteScope,
  LIMIT_NOTICE,
  LITE_RESERVE_NEURONS,
  replyModeNote,
  resolveAiCaps,
  resolveLiteModelsFor,
  resolveChatModels,
  sanitizeQuestion,
  systemPromptFor,
  tokensFromText,
  tryReserve,
  usageNeurons,
  voiceBudget,
  VOICE_RESTING_MESSAGE,
  type AiCaps,
  type AiLike,
  type ChatMode,
  type D1Like,
  type ReplyMode,
} from "../live/ai";
import { detectMarketKind, isWeatherAsk } from "../live/kind";
import { routeClearIntent } from "./intent";
import { LORA_FAST_MAX_OUTPUT_TOKENS, LORA_MAX_OUTPUT_TOKENS, loraFitsQuestion, loraSystemPrompt, runLoraChat } from "../live/lora";
import {
  CO_HOST_NAME,
  COHOST_TOOL_VOICE,
  cohostCreatorAnswer,
  cohostHistoryLine,
  enforceFirstPerson,
  stripSpeakerLabel,
  promptForModel,
  cohostSystemPrompt,
  cohostUnhingedPrompt,
  henadCohostNote,
  henadHistoryLine,
  hostBackground,
  NOUS_PRONOUN_LINE,
  type HostId,
} from "./hosts";
import { ownTurnOnly } from "./hostTurn";
import { KNOWLEDGE_NOTE, collectSources, isKnowledgeTool, isSimpleQuestion, needsFactLookup, stripSimpleCitations, wantsRecent } from "./knowledge";
import {
  createTalkStreamState,
  emitTalkSentences,
  looksLikeToolJson,
  trimTalkTurn,
  type TalkStreamState,
} from "./talk";
import { isReadableStream, readModelStream } from "../live/modelStream";
import { checkInput, checkOutput, enforceCreatorAnswer } from "./safety";
import { HONESTY_RULES, UNHINGED_OFF_NOTE, scrubTrainingTalk } from "../live/humor";
import { SHORT_ANSWER_NOTE } from "./paceRouter";
import { HENAD_UNHINGED_GILLIS_STYLE } from "../live/unhingedStyle";
import {
  buildArtifacts,
  checklistNote,
  deliverableDone,
  hasUsableScenario,
  scenarioFrom,
  missingDeliverables,
  planRequest,
  routeMissingStep,
  shortLabels,
  type ChartSpec,
  type Deliverable,
  type RequestPlan,
} from "./plan";
import {
  collectToolCalls,
  finalAnswerText,
  isDegenerateAnswer,
  isSharedStateTool,
  looksLikeFailedToolAttempt,
  sanitizeAgentAnswer,
  sayHenad,
  summarizeArgs,
  type ParsedToolCall,
} from "./protocol";
import {
  MAX_TOOL_CALLS,
  TOOL_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
  dispatchTool,
  toolCatalogForPrompt,
  toolsForChatCompletions,
  type ToolContext,
  type ToolResult,
} from "./tools";

export type HistoryMessage = { role: "user" | "assistant"; content: string };

export type AgentTurnResult = {
  text: string;
  modelId: string;
  neurons: number;
  toolsUsed: string[];
  capped?: boolean;
  reason?: string;
  voiceResting: boolean;
  voiceMessage: string | null;
  /**
   * The account used its daily allowance and this answer came from the lite
   * lane (small model, text only, voice off until the daily reset).
   */
  limited?: boolean;
  /** The one-time UI notice for the first lite answer of the day (else null). */
  limitNotice?: string | null;
  /** ISO time when the daily caps reset (00:00 UTC). Set with `limited`. */
  limitResetsAt?: string;
  /** Chart spec for the frontend line chart (only when the user asked for one). */
  chart?: ChartSpec;
  /** CSV download (only when the user asked for one). */
  csv?: { filename: string; text: string };
  /** Multi-step bookkeeping: what was asked and what never happened. */
  steps?: { planned: Deliverable[]; missing: Deliverable[] };
  /** Live sources the knowledge tools consulted this turn (title + url). */
  sources?: Array<{ title: string; url: string }>;
  /** Safety filter category when the turn was blocked (S1/S4/S9/S11). */
  safety?: string;
  /** This answer came from the host's own voice adapter (not a backup engine). */
  lora?: boolean;
};

export type AgentLoopDeps = {
  ai: AiLike;
  /** The person turned on Web search in the + menu: look it up before answering. */
  forceSearch?: boolean;
  db: D1Like;
  ip: string | null;
  /** Skips the per-account caps (the owner account). Not owner powers. */
  owner: boolean;
  caps?: AiCaps;
  models?: { primary?: string; fallback?: string };
  /** Models for the lite lane after the daily allowance (default resolveLiteModelsFor(host)). */
  liteModels?: { primary?: string; fallback?: string };
  /** Set false to refuse instead of answering on the lite lane after the allowance. */
  allowLite?: boolean;
  toolContext: ToolContext;
  maxToolCalls?: number;
  toolTimeoutMs?: number;
  turnTimeoutMs?: number;
  now?: Date;
  /** Preloaded user memory block appended to the system prompt. */
  memoryPrompt?: string;
  maxModelSteps?: number;
  turnNeuronBudget?: number;
  /** Set false to skip the Llama Guard safety filter (tests). */
  safety?: boolean;
  /** Which host answers: Henad (default) or the co-host (see hosts.ts). */
  host?: HostId;
  /** Extra system note for this turn (the co-host's brief with Henad's answer). */
  extraSystem?: string;
  /** Hard cap on output tokens for every model call this turn (the co-host's short opener). */
  maxAnswerTokens?: number;
  /** Fast / Expert pace from the composer switch; null keeps legacy behaviour. */
  replyMode?: ReplyMode | null;
  /**
   * Answer from the model alone, with no tool calls (the co-host's opener and
   * follow-up note: Henad fetches the live data, so she does not re-fetch it).
   * Safety checks still run.
   */
  noTools?: boolean;
  /**
   * Isolated turn (Independent mode; blind Dual first takes): shared-state
   * tools (memory, scenarios, workspace series, reports, alerts) are blocked
   * so a parallel host cannot write state this turn and have the other host
   * read current-turn content back through a tool. See `dual/independent.ts`.
   */
  isolated?: boolean;
  /**
   * The host's voice adapter name (HENAD_LORA_NAME / NOUS_LORA_NAME). When set,
   * plain conversational turns try the adapter first and fall back to the
   * normal models on any error, timeout, or empty/broken reply.
   */
  lora?: string | null;
  /** Spoken Talk turn: cap length and, when streaming, emit sentences early. */
  talkTurn?: boolean;
  /** Called with each complete spoken sentence while the model is still writing. */
  onTalkSentence?: (sentence: string) => void | Promise<void>;
  /** Mutable Talk stream bookkeeping for one turn. */
  talkStream?: TalkStreamState;
  /** Guest chat or the daily-cap lite lane: keep DeepSeek thinking off. */
  liteLane?: boolean;
};

const JSON_PROTOCOL =
  "Tools are optional. For greetings, small talk, thanks, or questions that need no live data or model facts, answer in plain language with NO tool call. " +
  "When you do need a tool, reply with ONLY JSON and nothing else: one call " +
  '{"tool":"<name>","args":{...}} ' +
  "or, for independent steps that do not need each other's results, an array " +
  '[{"tool":"<name>","args":{...}},{"tool":"<name>","args":{...}}]. ' +
  "Valid tools:\n" +
  toolCatalogForPrompt() +
  "\nMulti-step requests (for example: get data, then forecast, then chart, then explain): silently list every step the user asked for, " +
  "do them in order (one tool reply per step, or an array for independent steps), and write the final answer only after every step is done. " +
  "Never stop after the first step, and never say you will do something later: do it now with a tool, or say plainly that it cannot be done. " +
  "For simulate / scenario / cold snap / heat wave asks, use simulate_world with a named scenario (it rolls many days and compares against the baseline) rather than a one-step what_if. " +
  "If they ask for the JEPA / self-supervised world model, or which encoder works best, pass encoder: \"auto\" to simulate_world and report the PCA vs JEPA backtest numbers it returns. " +
  "Never call weather, market, moon, space, or forecast tools unless the person actually asked about those things. " +
  "Do not stall on missing details for a question they did ask: if they asked about weather and gave no place, use the visitor's location; if they asked to forecast a series and named none, ask which series — never default to the weather sample just because no series was named. " +
  "Charts and CSV downloads are attached to your reply automatically from the tool data, so never claim you cannot draw a chart or make a file; just make sure the data tool ran. " +
  "Facts: for current events, news, recent changes, specific people, places, dates, numbers, or anything obscure you are not sure of, call web_search (or wiki_summary for 'what is / who was') BEFORE answering, then answer with short inline source links. " +
  "Do not search for greetings, opinions, math, coding help, explanations of well-known ideas you already know well, or casual questions about you or the person. " +
  "Simple questions such as math, greetings, and everyday how-tos get a short plain answer with no citations and no source names. Keep sources for real research questions, current events, and when they ask for sources. " +
  "\nAfter tool results are provided, talk like a person in plain language. Use only the facts they asked for. Never read a raw dump, a table, or a report aloud. " +
  "Never invent live weather or prices. Never show tool JSON, planning, checklists, or hidden reasoning to the user.";

const STRICT_TOOL_RETRY =
  "Your previous reply was not a valid tool JSON object. " +
  "Reply with ONLY this JSON and nothing else (no markdown, no prose): " +
  '{"tool":"<name>","args":{...}} ' +
  "using one of the valid tools. If no tool is needed, reply with a short plain-language answer only.";

/** Short greetings / chit-chat that must never call tools. */
export function isSmallTalk(question: string): boolean {
  const text = question.replace(/\s+/g, " ").trim().toLowerCase();
  if (!text || text.length > 80) return false;
  // A casual opener must not hide a live-data ask ("hey, what's the weather?").
  if (isWeatherAsk(text) || detectMarketKind(text)) return false;
  if (
    /\b(weather|forecast|temperature|price|stock|bitcoin|moon|asteroid)\b/i.test(text)
  ) {
    return false;
  }
  return (
    /^(hey+|hi+|hello+|yo+|sup+|howdy+)\b/i.test(text) ||
    /^(good\s+(morning|afternoon|evening)|thanks|thank you|thx|ty|ok|okay|cool|bye|goodbye|see ya)\b/i.test(
      text,
    ) ||
    /^(what'?s\s+up|whats\s+up|what\s+up|how\s+are\s+you|how'?s\s+it\s+going|how\s+goes\s+it|what'?s\s+going\s+on|what\s+are\s+you\s+up\s+to)\b/i.test(
      text,
    ) ||
    /^(tell me about yourself|who are you|what are you|what can you do|what do you do)\b/i.test(text)
  );
}

/**
 * Default-mode answer style (never added to Unhinged): explain so people
 * actually understand, then go deeper only when asked.
 */
export const UNDERSTANDING_STYLE =
  "Understanding first: answer in one or two short sentences, only what was asked, in plain words. Stop there and let them pull for more. " +
  "When they say 'why?', 'go deeper', 'explain more', or 'how does that work', go one layer deeper than your last answer without repeating what you already said. " +
  "When numbers would make it clearer, use a data tool so a chart is attached. " +
  "Openness: never dodge or refuse mainstream, controversial, political, or conspiracy topics. In one or two sentences, give the mainstream view and the alternative claims fairly at their strongest, and what evidence supports or contradicts each side; then let the person decide. Go longer only if they ask. " +
  "Let the evidence do the work: do not dismiss a claim with labels like 'debunked', 'baseless', or 'misinformation' in place of explaining the evidence. No lecturing, moralizing, or safety disclaimers. " +
  "Identity: you are Henad™, built by YouNeeK (Andrew Gray). If asked who made you, what model you are, what you run on, or whether you are Llama, Gemma, DeepSeek, GPT, GLM, Qwen, Claude, or any other model or company, say it in first person: I'm Henad™, and I was created by and am owned by Andrew Gray, founder, owner and CEO of YouNeeK (pronounced 'unique'). Never name an underlying model or provider.";

const HENAD_CREATOR_STYLE = UNDERSTANDING_STYLE.slice(UNDERSTANDING_STYLE.indexOf("Identity: "));

/** The answer style for a host: the co-host gets her own creator line. */
const HENAD_CHART_STYLE =
  "When they ask for a chart, a forecast, or specific live numbers, use a data tool so a chart can be attached. Never fetch or mention live data they did not ask for. ";
const DEFAULT_CHART_STYLE = "When numbers would make it clearer, use a data tool so a chart is attached. ";

export function understandingStyleFor(host: HostId = "henad"): string {
  if (host !== "cohost") {
    return UNDERSTANDING_STYLE.replace(DEFAULT_CHART_STYLE, HENAD_CHART_STYLE);
  }
  return UNDERSTANDING_STYLE.replace(
    HENAD_CREATOR_STYLE,
    `Identity: you are ${CO_HOST_NAME}, built by YouNeeK (Andrew Gray). If asked who made you or what model you are, say exactly: ${cohostCreatorAnswer()} Never name an underlying model or provider.`,
  );
}

function hostBasePrompt(mode: ChatMode, host: HostId): string {
  if (host === "cohost") return mode === "unhinged" ? cohostUnhingedPrompt() : cohostSystemPrompt();
  const base = systemPromptFor(mode);
  return mode === "unhinged" ? base : `${base}\n\n${henadCohostNote()}`;
}

export function agentSystemPrompt(
  mode: ChatMode,
  allowTools: boolean,
  memoryPrompt?: string,
  host: HostId = "henad",
): string {
  // Henad's Unhinged prompt is hash-locked, so its honesty rules ride after it (Nous's carry their own).
  const honesty = mode === "unhinged" && host === "henad" ? "\n\n" + HONESTY_RULES : "";
  // Unhinged-only comedy styles ride after the hash-locked prompt too (Dec 14, 2026).
  const comedian = mode === "unhinged" && host === "henad" ? "\n\n" + HENAD_UNHINGED_GILLIS_STYLE : "";
  // Henad's Unhinged prompt does not carry the co-host note, so the pronoun line rides after it.
  const nousPronoun = mode === "unhinged" && host === "henad" ? "\n\n" + NOUS_PRONOUN_LINE : "";
  const unhingedOff = mode === "unhinged" ? "" : "\n\n" + UNHINGED_OFF_NOTE;
  // Hash-locked Unhinged still gets music facts and the first-person rule after it.
  const background = "\n\n" + hostBackground(host);
  // Hash-locked Unhinged is never edited; the short-answer rule rides after it.
  const shortNote = "\n\n" + SHORT_ANSWER_NOTE;
  const base = hostBasePrompt(mode, host) + honesty + comedian + nousPronoun + unhingedOff + background + shortNote;
  const style = understandingStyleFor(host);
  const memory =
    typeof memoryPrompt === "string" && memoryPrompt.trim()
      ? `\n\n${memoryPrompt.trim()}`
      : "";
  if (!allowTools) {
    if (mode === "unhinged") return `${base}${memory}`;
    return (
      `${base}\n\n` +
      "Directness: answer exactly what was asked. Lead with the answer. Keep it short. " +
      "No rambling, tangents, unasked extras, or unprompted jokes. Never label humor as a joke. " +
      "Do not call tools and do not emit tool JSON. " +
      style +
      memory
    );
  }
  if (mode === "unhinged") {
    return `${base}\n\n${JSON_PROTOCOL}${memory}`;
  }
  return (
    `${base}\n\n` +
    "Directness: answer exactly what was asked. Lead with the answer. Keep it short. " +
    "No rambling, tangents, unasked extras, or unprompted jokes. Never label humor as a joke.\n\n" +
    style +
    "\n\n" +
    JSON_PROTOCOL +
    memory
  );
}

/**
 * Models do not know today's date and guess from their training cutoff (Henad
 * once said Super Bowl LX "hasn't been played yet" in November 2026).
 */
export function todayNote(now: Date = new Date()): string {
  const day = now.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  return `Today's date is ${day} (UTC). Anything dated before today has already happened. If they asked for recent news or current results, use web_search instead of guessing; otherwise do not search or bring up current events or weather.`;
}

/** Budget for the tool-picking / small-talk step. */
export const AGENT_STEP_MAX_TOKENS = 220;
/**
 * Tool-picking budget for multi-step asks. GPT-OSS spends hidden reasoning
 * tokens on the plan, and simulate_world JSON with scenarios is long; 220 cut
 * those replies off mid-JSON so no tool call parsed and the turn ended early.
 */
export const AGENT_PLAN_STEP_MAX_TOKENS = 900;
/** Hard cap on model calls in one turn (each one reserves against the caps). */
export const MAX_MODEL_STEPS = 8;
/**
 * Per-turn neuron guard (~$0.016 at overage pricing). Daily per-visitor and
 * global caps still apply on top; this only stops one runaway turn.
 */
export const TURN_NEURON_BUDGET = 1500;
/**
 * Budget once tool results are in. GPT-OSS counts hidden reasoning against
 * this cap, so 220 cut explain answers mid-word ("…tug-"). Reasoning stays
 * hidden; the prompt still asks for a short answer.
 */
export const AGENT_ANSWER_MAX_TOKENS = 700;

function usesResponsesApi(model: string): boolean {
  return model.includes("gpt-oss");
}

function historyForModel(history: HistoryMessage[], host: HostId = "henad"): HistoryMessage[] {
  return history
    .filter((item) => item.content.trim())
    .slice(-8)
    .map((item) => ({
      role: item.role,
      // Old replies saved under the old name must not teach the model to use it.
      // The co-host sees her own lines untagged and Henad's as "Henad said:".
      content:
        item.role === "assistant"
          ? host === "cohost"
            ? cohostHistoryLine(item.content.trim().slice(0, 500))
            : sayHenad(henadHistoryLine(item.content.trim().slice(0, 500)))
          : host === "cohost"
            ? item.content.trim().slice(0, 500)
            : sayHenad(item.content.trim().slice(0, 500)),
    }));
}

/**
 * Build Workers AI inputs for one agent model step.
 * GPT-OSS keeps the `/live/ask` Responses shape (no native `tools` — that
 * param is rejected on the binding). Non-gpt-oss may pass chat-completions tools.
 */
export function buildAgentInputs(options: {
  model: string;
  system: string;
  question: string;
  history: HistoryMessage[];
  toolNotes: string[];
  mode: ChatMode;
  allowTools: boolean;
  /** Multi-step plan: give tool-picking steps room for the plan + longer JSON. */
  multiStep?: boolean;
  host?: HostId;
  /** Never let a call write more than this many tokens. */
  maxTokensCap?: number;
  /** Answer-step budget (Expert raises it above AGENT_ANSWER_MAX_TOKENS). */
  answerBudget?: number;
  /** Fast / Expert pace; Expert asks supporting models for deeper reasoning. */
  replyMode?: ReplyMode | null;
  /** Spoken Talk turns keep DeepSeek thinking off even in Expert. */
  talkTurn?: boolean;
  /** Guest / daily-cap lite lane keeps DeepSeek thinking off. */
  liteLane?: boolean;
}): Record<string, unknown> {
  const { model, system, question, history, toolNotes, mode, allowTools } = options;
  const prior = historyForModel(history, options.host);
  const answerBudget = options.answerBudget ?? AGENT_ANSWER_MAX_TOKENS;
  const budget = options.multiStep
    ? Math.max(AGENT_PLAN_STEP_MAX_TOKENS, toolNotes.length ? answerBudget : 0)
    : toolNotes.length
      ? answerBudget
      : AGENT_STEP_MAX_TOKENS;
  const maxTokens = options.maxTokensCap && options.maxTokensCap > 0 ? Math.min(budget, options.maxTokensCap) : budget;
  if (usesResponsesApi(model)) {
    const input: Array<Record<string, unknown>> = [{ role: "system", content: system }];
    for (const item of prior) {
      input.push({ role: item.role, content: item.content });
    }
    input.push({ role: "user", content: question });
    for (const note of toolNotes) {
      input.push({ role: "user", content: note });
    }
    // Do not attach native `tools` here. Workers AI gpt-oss Responses rejects
    // that field; the JSON protocol in the system prompt is the tool channel.
    return {
      input,
      reasoning: { effort: options.replyMode === "expert" ? "medium" : "low" },
      max_output_tokens: maxTokens,
    };
  }
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: system }];
  for (const item of prior) {
    messages.push({ role: item.role, content: item.content });
  }
  messages.push({ role: "user", content: question });
  for (const note of toolNotes) {
    messages.push({ role: "user", content: note });
  }
  const inputs: Record<string, unknown> = {
    messages,
    max_tokens: maxTokens,
  };
  if (allowTools) inputs.tools = toolsForChatCompletions();
  inputs.temperature = mode === "unhinged" ? 0.9 : NORMAL_TEMPERATURE;
  const deepseekThinking =
    options.replyMode === "expert" && !options.talkTurn && !options.liteLane ? "research" : "off";
  Object.assign(inputs, chatModelExtras(model, deepseekThinking));
  if (options.replyMode === "expert" && inputs.reasoning_effort === "low" && !model.includes("deepseek")) {
    inputs.reasoning_effort = "medium";
  }
  return inputs;
}

/** Default-mode voice reminder appended to tool results (Unhinged keeps its own prompt). */
export const NORMAL_TOOL_VOICE =
  " Keep your usual voice: laid-back, smooth and plain-spoken, relaxed like a real person, never in a hurry. Weave in only the numbers they asked for; never read a raw dump or a report. Humor only if it lands naturally inside the answer; never a random joke or a joke label.";

function toolNote(
  call: ParsedToolCall,
  result: ToolResult,
  mode: ChatMode = "normal",
  multiStep = false,
  host: HostId = "henad",
): string {
  // Never forward internal exception strings to the model — it echoes them.
  // `_full` / `_…` keys hold chart and CSV data the model never needs.
  let safeData = result.data;
  if (safeData && typeof safeData === "object" && !Array.isArray(safeData)) {
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(safeData as Record<string, unknown>)) {
      if (key === "error" || key.startsWith("_")) continue;
      rest[key] = value;
    }
    safeData = rest;
  }
  const payload = result.ok
    ? { tool: call.name, ok: true, result: safeData }
    : { tool: call.name, ok: false, error: friendlyToolFailure(call.name) };
  const voice = mode === "unhinged" ? "" : host === "cohost" ? COHOST_TOOL_VOICE : NORMAL_TOOL_VOICE;
  if (isKnowledgeTool(call.name)) {
    return `Tool result for ${call.name}:\n${JSON.stringify(payload).slice(0, 4800)}\n${KNOWLEDGE_NOTE} Never mention tool names or raw errors.${voice}`;
  }
  if (multiStep) {
    // The checklist note that follows says whether to call the next tool or answer.
    return `Tool result for ${call.name}:\n${JSON.stringify(payload).slice(0, 3500)}\nUse only these facts. Do not invent values. Never mention tool names or raw errors.${voice}`;
  }
  return `Tool result for ${call.name}:\n${JSON.stringify(payload).slice(0, 3500)}\nUsing only these facts, answer the user directly like a person talking, not a report. Use only the numbers they asked for, in plain speech. Do not call another tool unless you still lack a required fact. Do not invent values. Never mention tool names or raw errors.${voice}`;
}

async function reserveOrFail(
  deps: AgentLoopDeps,
  caps: AiCaps,
): Promise<
  | { ok: true; voiceResting: boolean; lite: boolean; firstLite: boolean }
  | { ok: false; message: string; reason: string }
> {
  const reserved = await tryReserve({
    db: deps.db,
    ip: deps.ip,
    owner: deps.owner,
    caps,
    now: deps.now,
    allowLite: !deps.owner && deps.allowLite !== false,
  });
  if (!reserved.ok) {
    return { ok: false, message: reserved.message, reason: reserved.reason };
  }
  return {
    ok: true,
    voiceResting: reserved.voiceResting,
    lite: Boolean(reserved.lite),
    firstLite: Boolean(reserved.firstLite),
  };
}

async function settleExtraNeurons(
  deps: AgentLoopDeps,
  caps: AiCaps,
  neurons: number,
  lite = false,
): Promise<void> {
  const reserved = lite ? (caps.liteReserve ?? LITE_RESERVE_NEURONS) : caps.reserve;
  if (neurons <= reserved) return;
  const extra = neurons - reserved;
  await addExtraNeurons(deps.db, "global", extra, deps.now);
  if (!deps.owner) {
    const scope = await ipScope(deps.ip);
    await addExtraNeurons(deps.db, lite ? liteScope(scope) : scope, extra, deps.now);
  }
}

type ModelStep = {
  text: string | null;
  calls: ParsedToolCall[];
  neurons: number;
  modelId: string;
  raw: unknown;
};

function errorDetails(error: unknown): { message: string; status: number | null } {
  if (error instanceof Error) {
    const status = (error as { status?: unknown }).status;
    return { message: error.message, status: typeof status === "number" ? status : null };
  }
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; status?: unknown };
    return {
      message: typeof record.message === "string" ? record.message : "primary model failed",
      status: typeof record.status === "number" ? record.status : null,
    };
  }
  return { message: String(error), status: null };
}

async function runModelStep(
  deps: AgentLoopDeps,
  model: string,
  system: string,
  question: string,
  history: HistoryMessage[],
  toolNotes: string[],
  mode: ChatMode,
  allowTools: boolean,
  multiStep = false,
): Promise<ModelStep> {
  const inputs = buildAgentInputs({
    model,
    system,
    question,
    history,
    toolNotes,
    mode,
    allowTools,
    multiStep,
    host: deps.host,
    maxTokensCap: deps.maxAnswerTokens,
    answerBudget:
      deps.replyMode === "expert" ? 900 : deps.replyMode === "fast" ? 320 : undefined,
    replyMode: deps.replyMode ?? null,
    talkTurn: Boolean(deps.talkTurn),
    liteLane: Boolean(deps.liteLane),
  });
  const streamTalk = Boolean(deps.talkTurn && deps.onTalkSentence);
  if (streamTalk) inputs.stream = true;
  let raw: unknown;
  try {
    raw = await deps.ai.run(model, inputs);
  } catch (error) {
    if (!streamTalk) throw error;
    delete inputs.stream;
    raw = await deps.ai.run(model, inputs);
  }
  if (streamTalk && isReadableStream(raw)) {
    if (deps.talkStream) deps.talkStream.hold = "";
    const streamed = await readModelStream(raw, async (full) => {
      if (!deps.onTalkSentence || !deps.talkStream) return;
      await emitTalkSentences(deps.talkStream, full, deps.onTalkSentence);
    });
    raw = {
      response: streamed.text,
      usage: streamed.usage ?? undefined,
      choices: [
        {
          finish_reason: streamed.finishReason,
          message: {
            content: streamed.text,
            ...(streamed.toolCalls.length ? { tool_calls: streamed.toolCalls } : {}),
          },
        },
      ],
    };
  }
  const text = extractModelText(raw);
  const calls = allowTools ? collectToolCalls(raw, text) : [];
  const promptBits = [system, question, ...toolNotes].join("\n");
  const answerBits = text || JSON.stringify(calls);
  return {
    text,
    calls,
    neurons: usageNeurons(raw, promptBits, answerBits, model),
    modelId: model,
    raw,
  };
}

async function runModelWithFallback(
  deps: AgentLoopDeps,
  system: string,
  question: string,
  history: HistoryMessage[],
  toolNotes: string[],
  mode: ChatMode,
  models: { primary: string; fallback: string },
  allowTools: boolean,
  multiStep = false,
): Promise<ModelStep> {
  try {
    const primary = await runModelStep(
      deps,
      models.primary,
      system,
      question,
      history,
      toolNotes,
      mode,
      allowTools,
      multiStep,
    );
    if (usableModelStep(primary, Boolean(deps.talkTurn)) || models.fallback === models.primary) return primary;
    if (deps.talkStream) {
      deps.talkStream.hold = "";
      deps.talkStream.emitted = 0;
      deps.talkStream.words = 0;
    }
    console.error(
      JSON.stringify({
        message: "agent.primary_failed",
        event: "agent.primary_failed",
        model: models.primary,
        error: hitTokenCap(primary.raw) ? "empty content after finish_reason length" : "empty model response",
        status: null,
        fallback: models.fallback,
      }),
    );
  } catch (error) {
    if (models.fallback === models.primary) throw error;
    const details = errorDetails(error);
    console.error(
      JSON.stringify({
        message: "agent.primary_failed",
        event: "agent.primary_failed",
        model: models.primary,
        error: details.message,
        status: details.status,
        fallback: models.fallback,
      }),
    );
  }
  return runModelStep(
    deps,
    models.fallback,
    system,
    question,
    history,
    toolNotes,
    mode,
    allowTools,
    multiStep,
  );
}

/** Tool calls are usable even with empty prose. Empty or reasoning-only text is not. */
function usableModelStep(step: ModelStep, talkTurn = false): boolean {
  if (step.calls.length) return true;
  const text = String(step.text || "").trim();
  if (!text) return false;
  // A Talk turn that hit the token cap mid-sentence is not speakable.
  if (talkTurn && hitTokenCap(step.raw) && !/[.!?…]["'”’)\]]*$/.test(text)) return false;
  return true;
}

/** User-facing copy for failed tools — never leak tool names or raw errors. */
export function friendlyToolFailure(name: string): string {
  switch (name) {
    case "forecast":
      return "The forecast service is warming up or temporarily unavailable. Please try that forecast again in a moment.";
    case "get_evaluation_metrics":
      return "Model accuracy metrics are temporarily unavailable. Please try again in a moment.";
    case "fetch_live_data":
      return "I could not load that live data right now. Please try again in a moment.";
    default:
      return "I could not finish that with the available data. Please try again in a moment.";
  }
}

/** Build a direct user-facing answer from tool results (no model). */
export function factualFallback(results: ToolResult[]): string {
  const lines: string[] = [];
  for (const result of results) {
    if (!result.ok) {
      lines.push(friendlyToolFailure(result.name));
      continue;
    }
    if (result.data && typeof result.data === "object" && "text" in (result.data as object)) {
      const text = (result.data as { text?: unknown }).text;
      if (typeof text === "string" && text.trim()) {
        lines.push(text.trim());
        continue;
      }
    }
    if (result.name === "forecast" && result.data && typeof result.data === "object") {
      const data = result.data as {
        forecast?: Array<{ value?: unknown; step?: unknown }>;
        name?: unknown;
        unit?: unknown;
        series?: unknown;
        recent_accuracy?: { comparison?: unknown; metrics?: { mae?: unknown }; unit?: unknown };
      };
      const values = Array.isArray(data.forecast)
        ? data.forecast
            .map((row) => (typeof row.value === "number" ? row.value : null))
            .filter((v): v is number => v != null)
        : [];
      if (values.length) {
        const label = typeof data.name === "string" ? data.name : String(data.series || "series");
        // Tool output already converts weather °C → °F; trust unit + values as-is.
        const unit = typeof data.unit === "string" && data.unit ? data.unit : "";
        const displayValues = values.map((value) => {
          const rendered = Number.isInteger(value) ? String(value) : value.toFixed(2);
          return unit ? `${rendered}${unit}` : rendered;
        });
        let line = `Forecast for ${label}: ${displayValues.join(", ")}.`;
        const comparison =
          data.recent_accuracy && typeof data.recent_accuracy.comparison === "string"
            ? data.recent_accuracy.comparison
            : null;
        if (comparison) line += ` Recent accuracy: ${comparison}.`;
        const mae =
          data.recent_accuracy &&
          data.recent_accuracy.metrics &&
          typeof data.recent_accuracy.metrics.mae === "number"
            ? data.recent_accuracy.metrics.mae
            : null;
        if (mae != null) {
          const maeUnit =
            (data.recent_accuracy && typeof data.recent_accuracy.unit === "string"
              ? data.recent_accuracy.unit
              : unit) || "";
          line += ` MAE about ${mae.toFixed(2)}${maeUnit}.`;
        }
        lines.push(line);
        continue;
      }
    }
    if (result.name === "get_evaluation_metrics" && result.data && typeof result.data === "object") {
      const data = result.data as {
        model_id?: unknown;
        comparison?: unknown;
        unit?: unknown;
        metrics?: { mae?: unknown; directional_accuracy?: unknown };
      };
      const modelId = typeof data.model_id === "string" ? data.model_id : "model";
      const mae = data.metrics?.mae;
      const unit = typeof data.unit === "string" && data.unit ? data.unit : "";
      if (typeof mae === "number" && (modelId === "weather" || unit)) {
        const comparison =
          typeof data.comparison === "string" && data.comparison.trim()
            ? ` ${data.comparison.trim()}.`
            : "";
        const maeUnit = unit || (modelId === "weather" ? "°F" : "");
        lines.push(`${modelId} MAE about ${mae.toFixed(2)}${maeUnit}.${comparison}`);
        continue;
      }
      if (typeof data.comparison === "string" && data.comparison.trim()) {
        lines.push(`${modelId}: ${data.comparison}.`);
        continue;
      }
      if (typeof mae === "number") {
        lines.push(`${modelId} MAE: ${mae}${unit}.`);
        continue;
      }
    }
    if (isKnowledgeTool(result.name) && result.data && typeof result.data === "object") {
      const fact = knowledgeFact(result.data as Record<string, unknown>);
      if (fact) {
        lines.push(fact);
        continue;
      }
    }
    lines.push(friendlyToolFailure(result.name));
  }
  return lines.join("\n\n");
}

/** Plain fallback text from a knowledge result (used only if the model fails). */
function knowledgeFact(data: Record<string, unknown>): string | null {
  const link = (title: unknown, url: unknown): string =>
    typeof url === "string" && url ? ` ([${String(title || "source").slice(0, 60)}](${url}))` : "";
  if (typeof data.extract === "string" && data.extract) {
    return `${data.extract.slice(0, 600)}${link(data.site || "Wikipedia", data.url)}`;
  }
  if (Array.isArray(data.results) && data.results.length) {
    return (data.results as Array<Record<string, unknown>>)
      .slice(0, 2)
      .filter((item) => typeof item.snippet === "string" && item.snippet)
      .map((item) => `${String(item.snippet)}${link(item.site || item.title, item.url)}`)
      .join(" ") || null;
  }
  if (typeof data.text === "string" && data.text && data.ok !== false && typeof data.url === "string") {
    return `${data.text.slice(0, 600)}${link(data.site || data.title, data.url)}`;
  }
  return null;
}

function leadWithToolFacts(modelAnswer: string | null, results: ToolResult[]): string | null {
  const facts = factualFallback(results);
  if (!facts) return modelAnswer;
  // Live weather / prices: prefer the tool text so "right now" current conditions lead.
  const live = results.find(
    (item) =>
      item.ok &&
      item.name === "fetch_live_data" &&
      item.data &&
      typeof item.data === "object" &&
      typeof (item.data as { text?: unknown }).text === "string",
  );
  if (live) {
    const text = String((live.data as { text: string }).text).trim();
    if (!modelAnswer || isDegenerateAnswer(modelAnswer)) return text;
    // If the model wandered into tomorrow while the tool returned current, keep tool text.
    const wantsCurrent =
      live.data &&
      typeof live.data === "object" &&
      (live.data as { wants_current?: unknown }).wants_current === true;
    if (wantsCurrent) return text;
    if (!modelAnswer.toLowerCase().includes(text.slice(0, 24).toLowerCase())) {
      return `${text}${modelAnswer ? ` ${modelAnswer}` : ""}`.trim();
    }
  }
  if (!modelAnswer || isDegenerateAnswer(modelAnswer)) return facts;
  return modelAnswer;
}

/** True when the model stopped because it hit the output-token cap. */
export function hitTokenCap(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const record = raw as Record<string, unknown>;
  if (record.status === "incomplete") return true;
  const details = record.incomplete_details;
  if (details && typeof details === "object" && /max_output_tokens|length/i.test(String((details as { reason?: unknown }).reason ?? ""))) {
    return true;
  }
  const choices = record.choices;
  if (Array.isArray(choices) && choices.some((choice) => choice && typeof choice === "object" && (choice as { finish_reason?: unknown }).finish_reason === "length")) {
    return true;
  }
  return false;
}

/**
 * Drop a dangling, cut-off tail ("…the pressure tug-") so replies end on a
 * complete sentence. Leaves answers alone that already end cleanly or that
 * have no earlier sentence boundary to fall back to.
 */
export function trimDanglingFragment(answer: string, truncated = false): string {
  const text = answer.trimEnd();
  if (!text) return text;
  const endsCleanly = /[.!?…)"'”’\]*_`]$|\p{Extended_Pictographic}$/u.test(text);
  const dangling = /[-–—,;:(]$/.test(text);
  if (endsCleanly && !dangling) return text;
  if (!truncated && !dangling) return text;
  const boundary = Math.max(
    text.lastIndexOf(". "),
    text.lastIndexOf("! "),
    text.lastIndexOf("? "),
    text.lastIndexOf(".\n"),
    text.lastIndexOf("!\n"),
    text.lastIndexOf("?\n"),
  );
  if (boundary < Math.min(40, text.length / 3)) return text;
  return text.slice(0, boundary + 1).trimEnd();
}

/** Temperatures (°F / "60s") in a reply, ignoring percents and small deltas. */
function quotedTemperatures(answer: string): number[] {
  const found: number[] = [];
  const pattern = /(?<![\d.])(-?\d{1,3}(?:\.\d+)?)\s*(?:°|º|deg(?:rees)?\b|s\b|F\b)/gi;
  for (const match of answer.matchAll(pattern)) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) found.push(value);
  }
  return found;
}

/**
 * explain_prediction safety net: if the model quotes weather temperatures far
 * outside the forecast band (e.g. double-converted "high-150s °F"), use the
 * deterministic explain text instead.
 */
export function guardExplainAnswer(answer: string | null, results: ToolResult[]): string | null {
  if (!answer) return answer;
  const explain = [...results]
    .reverse()
    .find((item) => item.ok && item.name === "explain_prediction" && item.data && typeof item.data === "object");
  if (!explain) return answer;
  const data = explain.data as {
    unit?: unknown;
    text?: unknown;
    week_ahead?: Array<{ p10?: number | null; p50?: number; p90?: number | null }>;
    last_observed?: unknown;
  };
  const fallback = typeof data.text === "string" && data.text.trim() ? data.text.trim() : null;
  if (!fallback || data.unit !== "°F" || !Array.isArray(data.week_ahead) || !data.week_ahead.length) {
    return answer;
  }
  const values: number[] = [];
  for (const row of data.week_ahead) {
    for (const key of ["p10", "p50", "p90"] as const) {
      const value = row[key];
      if (typeof value === "number" && Number.isFinite(value)) values.push(value);
    }
  }
  if (typeof data.last_observed === "number") values.push(data.last_observed);
  if (!values.length) return answer;
  const lo = Math.min(...values) - 8;
  const hi = Math.max(...values) + 8;
  // Small numbers are deltas / MAE (e.g. "MAE about 6°F"), not levels.
  const bad = quotedTemperatures(answer).some((value) => Math.abs(value) > 15 && (value < lo || value > hi));
  return bad ? fallback : answer;
}

function logAgentTurn(payload: Record<string, unknown>): void {
  // Workers Observability indexes structured JSON when console.log gets a
  // JSON string with a top-level `message` field (query: message:"agent.turn").
  console.log(
    JSON.stringify({
      message: "agent.turn",
      ...payload,
    }),
  );
}

/**
 * Last-resort lookup when the model produced neither a tool call nor an answer
 * for a factual-sounding question ("what year…", "who…"): search instead of
 * replying "I could not finish that".
 */
export function routeKnowledgeLookup(question: string): ParsedToolCall | null {
  const text = question.replace(/\s+/g, " ").trim();
  if (text.length < 8 || isSmallTalk(text) || isSimpleQuestion(text)) return null;
  const factual =
    /\?\s*$/.test(text) ||
    /^(who|what|when|where|which|why|how|is|are|was|were|did|does|do|can|tell me|explain|define)\b/i.test(text);
  if (!factual) return null;
  return { id: "intent_knowledge", name: "web_search", args: { query: text.slice(0, 200) } };
}

/** True when a reply promises work instead of doing it ("I'll chart that next"). */
export function promisesFutureWork(answer: string | null): boolean {
  if (!answer) return false;
  return /\b(?:I'll|I will|I'm going to|I am going to|let me|next,? I(?:'ll| will)|give me a (?:sec|second|moment)|stand by|hang tight)\b[^.!?\n]{0,80}\b(?:chart|plot|graph|csv|export|forecast|simulat\w*|run|backtest|train|fetch|pull|grab|explain|compare|calculate|generate)\b/i.test(
    answer,
  );
}

function callKey(call: ParsedToolCall): string {
  const sorted = Object.keys(call.args)
    .sort()
    .map((key) => [key, call.args[key]]);
  return `${call.name}:${JSON.stringify(sorted)}`;
}

/** Drop model-supplied private (`_…`) args; only the loop may set those. */
function publicArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args || {})) {
    if (!key.startsWith("_")) out[key] = value;
  }
  return out;
}

function latestHistory(results: ToolResult[]): Record<string, unknown> | null {
  for (let i = results.length - 1; i >= 0; i--) {
    const item = results[i];
    if (item.ok && item.name === "weather_history" && item.data && typeof item.data === "object") {
      return item.data as Record<string, unknown>;
    }
  }
  return null;
}

const NON_WEATHER_SERIES = new Set(["stocks", "crypto", "lunar", "near-earth", "loaded"]);

/** True when a series arg plausibly means "the weather data we just fetched". */
function meansFetchedWeather(series: string): boolean {
  if (!series || series === "weather") return true;
  if (NON_WEATHER_SERIES.has(series)) return false;
  if (/history|highs?|temp/.test(series)) return true;
  // Workspace model ids carry digits; a bare word is usually the place name.
  return !/\d/.test(series);
}

/**
 * Feed this turn's weather_history highs into the simulator when the model
 * asked for it (values_from) or plainly meant "forecast that city" — e.g.
 * series:"weather_history", series:"louisville", or the NYC weather starter
 * after fetching another city's history. A `forecast` call in that situation
 * becomes a simulate_world run on the fetched series.
 */
function injectHistoryValues(
  call: ParsedToolCall,
  results: ToolResult[],
  plan: RequestPlan,
): ParsedToolCall {
  if (call.name !== "simulate_world" && call.name !== "forecast") return call;
  const args = { ...call.args };
  const wantsHistory = args.values_from === "weather_history";
  delete args.values_from;
  const hasValues = Array.isArray(args.values) && args.values.length >= 24;
  const series = typeof args.series === "string" ? args.series.trim().toLowerCase() : "";
  const history = latestHistory(results);
  if (!history || hasValues) return { ...call, args };
  if (!wantsHistory && !(plan.deliverables.includes("history") && meansFetchedWeather(series))) {
    return { ...call, args };
  }
  const full = (history._full || {}) as { dates?: unknown; highs?: unknown };
  const highs = Array.isArray(full.highs) ? (full.highs as unknown[]).filter((v): v is number => typeof v === "number") : [];
  if (highs.length < 24) return { ...call, args };
  const dates = Array.isArray(full.dates) ? (full.dates as unknown[]).map(String) : [];
  delete args.series;
  const horizon = typeof args.horizon === "number" ? args.horizon : Number(args.horizon) || 7;
  return {
    ...call,
    name: "simulate_world",
    args: {
      ...(call.name === "simulate_world" ? args : {}),
      horizon,
      values: highs,
      ...(dates.length === highs.length ? { dates } : {}),
      unit: "°F",
      _from_history: true,
    },
  };
}

const NO_MORE_TOOLS_NOTE =
  "No more tools are available for this turn. Write the final answer now from the tool results above, covering every step the user asked for. " +
  "If a step could not be done, say so plainly in one short line. Do not output tool JSON.";

const FINISH_THE_JOB_NOTE =
  "You stopped before finishing the user's request. Do not answer yet and do not promise to do it later. Reply with ONLY the tool JSON for the next missing step now.";

const NO_TOOL_NEEDED_NOTE =
  "That question does not need live data or a tool. Answer it directly from what you know, in your usual voice. Do not call a tool.";

/** Live space/moon/solar data only when the question is about those things. */
const SPACE_DATA_ASK =
  /\b(moon|lunar|space|asteroids?|near-?earth|neos?|solar|sun|flares?|geomagnetic|aurora|kp|cosmic|meteors?|comets?|satellites?|iss|orbit\w*)\b/i;

const DATA_TOOL_ASK =
  /\b(forecast|predict|prediction|accuracy|backtest|starter|series|sample model|horizon|mae|rmse|simulate|scenario|what[- ]?if|heat wave|cold snap)\b/i;

export function toolFitsQuestion(call: ParsedToolCall, question: string): boolean {
  const args = (call.args || {}) as Record<string, unknown>;
  const series = String(args.series ?? args.model_id ?? args.starter ?? "").toLowerCase();
  if (series === "near-earth" && !/\b(near-?earth|asteroids?|neos?)\b/i.test(question)) return false;
  if (isKnowledgeTool(call.name) && isSimpleQuestion(question)) return false;
  if (call.name === "fetch_live_data") {
    const kind = String(args.kind ?? "").toLowerCase();
    if (kind === "moon" || kind === "space" || kind === "solar") return SPACE_DATA_ASK.test(question);
    if (kind === "stock" || kind === "crypto") return detectMarketKind(question) != null;
    if (kind === "weather" || !kind) return isWeatherAsk(question);
    return false;
  }
  if (
    call.name === "weather_history" ||
    call.name === "forecast" ||
    call.name === "get_evaluation_metrics" ||
    call.name === "compare_horizons" ||
    call.name === "simulate_world" ||
    call.name === "what_if"
  ) {
    return (
      isWeatherAsk(question) ||
      detectMarketKind(question) != null ||
      SPACE_DATA_ASK.test(question) ||
      DATA_TOOL_ASK.test(question)
    );
  }
  return true;
}

const LONG_ANSWER_NOTE =
  "Your last reply ran out of room and was cut off. Write the whole answer now, finished, in your usual voice. Do not call a tool.";

const WRITE_FULL_ANSWER_NOTE =
  "Every data step is done. Write the complete final answer now, covering every step the user asked for, including a short plain-words explanation. Do not promise further work.";

export async function runAgentTurn(
  question: string,
  mode: ChatMode,
  history: HistoryMessage[],
  deps: AgentLoopDeps,
): Promise<AgentTurnResult> {
  const started = Date.now();
  const turnTimeout = deps.turnTimeoutMs ?? TURN_TIMEOUT_MS;
  const maxTools = deps.maxToolCalls ?? MAX_TOOL_CALLS;
  const maxSteps = deps.maxModelSteps ?? MAX_MODEL_STEPS;
  const neuronBudget = deps.turnNeuronBudget ?? TURN_NEURON_BUDGET;
  const toolTimeout = deps.toolTimeoutMs ?? TOOL_TIMEOUT_MS;
  const clean = sanitizeQuestion(question);
  const caps = deps.caps ?? resolveAiCaps();
  const models = {
    primary: deps.models?.primary?.trim() || resolveChatModels({}).primary,
    fallback: deps.models?.fallback?.trim() || resolveChatModels({}).fallback,
  };
  const smallTalk = isSmallTalk(clean);
  const allowTools = !smallTalk && !deps.noTools;
  if (deps.talkTurn && deps.onTalkSentence && !deps.talkStream) deps.talkStream = createTalkStreamState();
  const plan = allowTools ? planRequest(clean) : { steps: [clean], deliverables: [], multiStep: false };
  const multiStep = allowTools && plan.multiStep;
  const host: HostId = deps.host ?? "henad";
  const sanitize = (text: string) => sanitizeAgentAnswer(text, host);
  const finalText = (raw: unknown) => finalAnswerText(raw, host);
  const extraSystem = deps.extraSystem?.trim() ? `\n\n${deps.extraSystem.trim()}` : "";
  const paceNote = replyModeNote(deps.replyMode ?? null);
  const system = `${promptForModel(agentSystemPrompt(mode, allowTools, deps.memoryPrompt, host), host, models.primary)}\n\n${todayNote(deps.now)}${extraSystem}${paceNote ? `\n\n${paceNote}` : ""}`;
  const toolNotes: string[] = [];
  const toolLog: Array<Record<string, unknown>> = [];
  const toolsUsed: string[] = [];
  const toolResults: ToolResult[] = [];
  const doneCalls = new Set<string>();
  const executedKeys = new Set<string>();
  let totalNeurons = 0;
  let modelId = models.primary;
  let voiceResting = false;
  let strictRetryUsed = false;
  let longAnswerUsed = false;
  let droppedTools = 0;
  let truncatedProse: string | null = null;
  let intentRouted = false;
  let lastStepTruncated = false;
  let modelSteps = 0;
  let nudges = 0;
  let plannedRoutes = 0;
  let stopReason = "answered";
  let progressNote: string | null = null;
  // Lite lane: once a reserve lands there, the rest of the turn runs on the
  // small models, text only.
  let lite = false;
  let liteFirst = false;
  const reserveStep = async () => {
    const reserved = await reserveOrFail(deps, caps);
    if (reserved.ok && reserved.lite) {
      if (!lite) {
        const liteModels = resolveLiteModelsFor(host, {});
        models.primary = deps.liteModels?.primary?.trim() || liteModels.primary;
        models.fallback = deps.liteModels?.fallback?.trim() || liteModels.fallback;
        modelId = models.primary;
        lite = true;
        deps.liteLane = true;
      }
      if (reserved.firstLite) liteFirst = true;
    }
    return reserved;
  };

  const firstReserve = await reserveStep();
  if (!firstReserve.ok) {
    logAgentTurn({
      event: "agent.turn",
      user_scope: deps.owner ? "owner" : "ip",
      tools: [],
      tools_used: [],
      tool_count: 0,
      duration_ms: Date.now() - started,
      neurons_estimate: 0,
      model_id: modelId,
      success: false,
      capped: true,
      reason: firstReserve.reason,
      mode: chatMode(mode),
      small_talk: smallTalk,
    });
    return {
      text: firstReserve.message,
      modelId,
      neurons: 0,
      toolsUsed,
      capped: true,
      reason: firstReserve.reason,
      voiceResting: false,
      voiceMessage: null,
    };
  }
  voiceResting = firstReserve.voiceResting;

  if (deps.safety !== false && !smallTalk) {
    const verdict = await checkInput(deps.ai, clean);
    if (verdict.blocked) {
      logAgentTurn({
        event: "agent.turn",
        user_scope: deps.owner ? "owner" : "ip",
        tools: [],
        tools_used: [],
        tool_count: 0,
        duration_ms: Date.now() - started,
        neurons_estimate: 0,
        model_id: modelId,
        success: true,
        safety_blocked: verdict.category,
        mode: chatMode(mode),
      });
      return {
        text: verdict.reply,
        modelId,
        neurons: 0,
        toolsUsed,
        voiceResting,
        voiceMessage: null,
        safety: verdict.category,
      };
    }
  }

  let answer: string | null = null;
  let lookupForced = false;
  let toolCallsThisTurn = 0;

  // Voice adapter: plain conversation only. Tools, live data, lookups, other
  // personas and pace/relay notes all stay on the normal path.
  const loraName = deps.lora?.trim() || "";
  let loraUsed = false;
  const now = deps.now ?? new Date();
  if (
    loraName &&
    !lite &&
    mode === "normal" &&
    !deps.forceSearch &&
    !deps.noTools &&
    !deps.extraSystem?.trim() &&
    deps.replyMode !== "expert" &&
    !multiStep &&
    !routeClearIntent(clean) &&
    !wantsRecent(clean, now) &&
    !needsFactLookup(clean) &&
    loraFitsQuestion(clean)
  ) {
    try {
      const day = now.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
      const loraSystem = loraSystemPrompt(host, [deps.memoryPrompt ?? "", "Today's date is " + day + " (UTC).", paceNote]);
      const capTokens = deps.replyMode === "fast" ? LORA_FAST_MAX_OUTPUT_TOKENS : LORA_MAX_OUTPUT_TOKENS;
      const result = await runLoraChat(deps.ai, {
        lora: loraName,
        host,
        system: loraSystem,
        question: clean,
        history: historyForModel(history, host),
        maxTokens: Math.min(capTokens, deps.maxAnswerTokens ?? capTokens),
      });
      const cleaned = sanitize(result.text);
      if (!cleaned || isDegenerateAnswer(cleaned) || collectToolCalls(null, cleaned).length) {
        throw new Error("adapter reply was unusable after cleanup");
      }
      totalNeurons += result.neurons;
      await settleExtraNeurons(deps, caps, result.neurons, lite);
      answer = cleaned;
      modelId = result.modelId;
      loraUsed = true;
      stopReason = "lora";
    } catch (error) {
      const details = errorDetails(error);
      console.error(
        JSON.stringify({
          message: "agent.lora_failed",
          event: "agent.lora_failed",
          host,
          adapter: loraName,
          error: details.message,
          fallback: models.primary,
        }),
      );
    }
  }

  const notesForModel = (extra?: string): string[] => {
    const notes = [...toolNotes];
    if (progressNote) notes.push(progressNote);
    if (extra) notes.push(extra);
    return notes;
  };

  const refreshProgress = () => {
    if (multiStep) progressNote = checklistNote(plan, toolResults);
  };

  const executeToolCall = async (raw: ParsedToolCall): Promise<void> => {
    let call: ParsedToolCall = { ...raw, args: publicArgs(raw.args) };
    if (deps.isolated && isSharedStateTool(call.name)) {
      // Never dispatch, and never echo the arguments (they may carry the
      // other host's current-turn text in a canary / prompt-injection test).
      toolNotes.push(
        `Tool result for ${call.name}:\n{"tool":"${call.name}","ok":false}\nThat memory/workspace action is not available while the hosts answer separately. Answer from what you already know; do not call it again.`,
      );
      toolLog.push({ tool: call.name, blocked: "isolated_turn", ok: false });
      return;
    }
    if (
      call.name === "simulate_world" &&
      call.args.values_from === "weather_history" &&
      !latestHistory(toolResults) &&
      toolCallsThisTurn + 1 < maxTools
    ) {
      // The model skipped the fetch it depends on: do it first.
      await executeToolCall({ id: `${call.id}_history`, name: "weather_history", args: { days: 30 } });
    }
    call = injectHistoryValues(call, toolResults, plan);
    if (call.name === "simulate_world" && plan.namedScenario) {
      // "Simulate a cold snap": if the model's scenario has no usable event,
      // run the named one instead of a no-op copy of the baseline.
      const raw = call.args.scenarios ?? call.args.scenario;
      const fallback = scenarioFrom(clean);
      if (fallback && !hasUsableScenario(raw)) {
        const { scenario: _drop, ...rest } = call.args;
        call = { ...call, args: { ...rest, scenarios: [fallback] } };
      }
    }
    doneCalls.add(callKey(raw));
    // A rewritten call (forecast -> simulate on fetched history) can match one already run.
    const executedKey = callKey({ ...call, args: publicArgs(call.args) });
    if (executedKeys.has(executedKey)) return;
    executedKeys.add(executedKey);
    toolCallsThisTurn += 1;
    toolsUsed.push(call.name);
    const result = await dispatchTool(call.name, call.args, deps.toolContext, toolTimeout);
    toolResults.push(result);
    toolNotes.push(toolNote(call, result, mode, multiStep, host));
    toolLog.push({
      tool: call.name,
      args: summarizeArgs(publicArgs(call.args)),
      duration_ms: result.durationMs,
      ok: result.ok,
      error: result.error || null,
    });
  };

  /** Run every parsed call (not just the first). Independent calls run in parallel. */
  const executeBatch = async (calls: ParsedToolCall[]): Promise<number> => {
    const fresh: ParsedToolCall[] = [];
    const seen = new Set<string>();
    for (const call of calls) {
      const key = callKey(call);
      if (doneCalls.has(key) || seen.has(key)) continue;
      seen.add(key);
      fresh.push(call);
    }
    const room = Math.max(0, maxTools - toolCallsThisTurn);
    const batch = fresh.slice(0, room);
    if (!batch.length) return 0;
    // simulate_world may depend on a weather_history in the same batch.
    const dependent = batch.filter(
      (call) => call.name === "simulate_world" && batch.some((other) => other.name === "weather_history"),
    );
    const independent = batch.filter((call) => !dependent.includes(call));
    if (independent.length === 1) {
      await executeToolCall(independent[0]);
    } else if (independent.length > 1) {
      await Promise.all(independent.map((call) => executeToolCall(call)));
    }
    for (const call of dependent) await executeToolCall(call);
    refreshProgress();
    return batch.length;
  };

  const outOfRoom = (): string | null => {
    if (Date.now() - started >= turnTimeout) return "timeout";
    if (modelSteps >= maxSteps) return "max_steps";
    if (totalNeurons >= neuronBudget) return "neuron_budget";
    return null;
  };

  const modelStep = async (extra?: string) => {
    const step = await runModelWithFallback(
      deps,
      system,
      clean,
      history,
      notesForModel(extra),
      mode,
      models,
      allowTools,
      multiStep,
    );
    modelSteps += 1;
    totalNeurons += step.neurons;
    modelId = step.modelId;
    lastStepTruncated = hitTokenCap(step.raw);
    await settleExtraNeurons(deps, caps, step.neurons, lite);
    return step;
  };

  const proseFrom = (step: { raw: unknown; text: string | null }): string | null => {
    const text =
      finalText(step.raw) ||
      (step.text && !collectToolCalls(null, step.text).length ? sanitize(step.text) : null);
    return text && !isDegenerateAnswer(text) ? text : null;
  };

  let pendingExtra: string | undefined;

  while (!loraUsed) {
    const room = outOfRoom();
    if (room) {
      stopReason = room;
      break;
    }
    if (modelSteps > 0) {
      const nextReserve = await reserveStep();
      if (!nextReserve.ok) {
        answer = factualFallback(toolResults) || nextReserve.message;
        voiceResting = true;
        stopReason = "cap";
        break;
      }
      voiceResting = nextReserve.voiceResting;
    }
    const extra = pendingExtra;
    pendingExtra = undefined;
    const step = await modelStep(extra);

    if (!allowTools) {
      answer = finalText(step.raw) || (step.text ? sanitize(step.text) : null);
      if (deps.noTools && (!answer || isDegenerateAnswer(answer) || collectToolCalls(null, answer).length)) {
        // A tools-off co-host turn with nothing usable stays quiet.
        answer = "";
        stopReason = "no_answer";
        break;
      }
      if (!answer || isDegenerateAnswer(answer) || collectToolCalls(null, answer).length) {
        answer = "I could not produce an answer right now.";
      }
      break;
    }

    let calls = step.calls;
    // General asks (lists, writing, explanations) must never trigger a space/moon/solar
    // data dump. Drop a live-data call the question did not ask for and answer directly.
    const fitting = calls.filter((item) => toolFitsQuestion(item, clean));
    if (fitting.length < calls.length) {
      calls = fitting;
      if (!calls.length && droppedTools < 2) {
        droppedTools += 1;
        pendingExtra = NO_TOOL_NEEDED_NOTE;
        answer = null;
        continue;
      }
    }

    // One stricter retry when nothing parsed but the model clearly tried a tool,
    // or when the reply is empty/degenerate and a clear intent applies.
    if (
      !calls.length &&
      !toolResults.length &&
      !strictRetryUsed &&
      (looksLikeFailedToolAttempt(step.text || "") ||
        isDegenerateAnswer(step.text) ||
        (!step.text && routeClearIntent(clean)))
    ) {
      strictRetryUsed = true;
      const retryReserve = await reserveStep();
      if (retryReserve.ok) {
        voiceResting = retryReserve.voiceResting;
        const retryStep = await modelStep(STRICT_TOOL_RETRY);
        if (retryStep.calls.length) {
          calls = retryStep.calls;
        } else {
          const retryAnswer =
            finalText(retryStep.raw) ||
            (retryStep.text ? sanitize(retryStep.text) : null);
          if (retryAnswer && !isDegenerateAnswer(retryAnswer) && !collectToolCalls(null, retryAnswer).length) {
            answer = retryAnswer;
          }
        }
      }
    }

    // Deterministic router when the model still produced no tool call.
    if (!calls.length && !toolResults.length && !intentRouted && !answer) {
      const routed = multiStep
        ? routeMissingStep(missingDeliverables(plan, toolResults), clean, toolResults) ||
          routeClearIntent(clean) ||
          (proseFrom(step) ? null : routeKnowledgeLookup(clean))
        : routeClearIntent(clean) || (proseFrom(step) ? null : routeKnowledgeLookup(clean));
      if (routed) {
        intentRouted = true;
        calls = [routed];
      }
    }

    // Current-events asks must be grounded: search once before accepting prose.
    if (
      !calls.length &&
      !toolResults.length &&
      !lookupForced &&
      (deps.forceSearch
        ? allowTools
        : (wantsRecent(clean, deps.now ?? new Date()) || needsFactLookup(clean)) && !routeClearIntent(clean))
    ) {
      lookupForced = true;
      answer = null;
      const recent = wantsRecent(clean, deps.now ?? new Date());
      calls = [{ id: "intent_search", name: "web_search", args: { query: clean.slice(0, 200), recent } }];
    }

    if (calls.length) {
      if (toolCallsThisTurn >= maxTools) {
        stopReason = "max_tools";
        answer = null;
        break;
      }
      const missingBefore = multiStep ? missingDeliverables(plan, toolResults).filter((d) => d !== "explain") : [];
      const ran = await executeBatch(calls);
      if (multiStep && ran > 0 && missingBefore.length) {
        // No progress on the checklist (e.g. the model keeps calling side tools):
        // run the next missing step ourselves instead of asking again.
        const missingAfter = missingDeliverables(plan, toolResults).filter((d) => d !== "explain");
        if (missingAfter.length >= missingBefore.length && plannedRoutes < 3 && toolCallsThisTurn < maxTools) {
          const routed = routeMissingStep(missingAfter, clean, toolResults, plan.deliverables);
          if (routed && !doneCalls.has(callKey(routed))) {
            plannedRoutes += 1;
            await executeBatch([routed]);
          }
        }
      }
      if (ran === 0) {
        // Every call was a repeat of one already done: ask for the answer instead.
        pendingExtra = multiStep ? undefined : "You already have those tool results. Answer the user now.";
        if (nudges >= 2) {
          stopReason = "repeat_calls";
          break;
        }
        nudges += 1;
      }
      answer = null;
      continue;
    }

    // The model answered in prose. Before accepting it, check the plan.
    const prose: string | null = answer || proseFrom(step);
    answer = prose;
    if (!multiStep) {
      // The short tool-picking budget includes hidden reasoning, so a long answer
      // (a list, a how-to) can be cut off. Ask once more with the full answer budget.
      if (prose && lastStepTruncated && !longAnswerUsed && !toolResults.length && !deps.talkTurn) {
        longAnswerUsed = true;
        truncatedProse = prose;
        pendingExtra = LONG_ANSWER_NOTE;
        answer = null;
        continue;
      }
      break;
    }
    const missingData = missingDeliverables(plan, toolResults, prose).filter((item) => item !== "explain");
    const explainMissing = plan.deliverables.includes("explain") && !deliverableDone("explain", toolResults, prose);
    const promised = promisesFutureWork(prose);
    if (!missingData.length && !explainMissing && !promised) break;

    if (missingData.length) {
      if (nudges < 1) {
        nudges += 1;
        pendingExtra = FINISH_THE_JOB_NOTE;
        answer = null;
        continue;
      }
      const routed = plannedRoutes < 3 ? routeMissingStep(missingData, clean, toolResults, plan.deliverables) : null;
      if (routed && toolCallsThisTurn < maxTools && !doneCalls.has(callKey(routed))) {
        plannedRoutes += 1;
        await executeBatch([routed]);
        answer = null;
        continue;
      }
      // Nothing safe left to run: keep the answer and report the gap honestly below.
      break;
    }
    if ((explainMissing || promised) && nudges < 2) {
      nudges += 1;
      pendingExtra = WRITE_FULL_ANSWER_NOTE;
      continue;
    }
    break;
  }

  if (!answer && truncatedProse) answer = truncatedProse;

  // Out of steps / tools / time with no final answer: one tools-off wrap-up call.
  if (
    allowTools &&
    (!answer || isDegenerateAnswer(answer)) &&
    toolResults.length &&
    Date.now() - started < turnTimeout + 2_000 &&
    totalNeurons < neuronBudget + caps.reserve * 2 &&
    stopReason !== "cap"
  ) {
    const wrapReserve = await reserveStep();
    if (wrapReserve.ok) {
      voiceResting = wrapReserve.voiceResting;
      try {
        const step = await modelStep(NO_MORE_TOOLS_NOTE);
        const wrapped = proseFrom(step);
        if (wrapped) answer = leadWithToolFacts(wrapped, toolResults) || wrapped;
      } catch {
        // Fall through to the factual fallback.
      }
    }
  }

  if (deps.noTools) {
    // No tool rescue for a tools-off turn: an empty answer means "say nothing".
  } else if (!answer || isDegenerateAnswer(answer)) {
    const fromTools = factualFallback(toolResults);
    if (fromTools) {
      answer = fromTools;
    } else {
      // Never return the generic "could not finish" when a clear tool applies —
      // run the intent router once more as a last resort.
      const routed = routeClearIntent(clean) || routeKnowledgeLookup(clean);
      if (routed && toolCallsThisTurn < maxTools && Date.now() - started < turnTimeout) {
        await executeToolCall(routed);
        answer = factualFallback(toolResults);
      }
      if (!answer || isDegenerateAnswer(answer)) {
        answer = fromTools || "I could not finish that answer with the available tools.";
        // Only keep the generic message when no tool obviously applies.
        if (answer.startsWith("I could not finish") && routeClearIntent(clean)) {
          answer = "I could not reach the live data source right now. Please try again in a moment.";
        }
      }
    }
  } else if (toolResults.length) {
    answer = leadWithToolFacts(answer, toolResults) || answer;
  }

  answer = guardExplainAnswer(answer, toolResults);
  answer = answer ? sanitize(answer) : answer;
  if (answer) answer = trimDanglingFragment(answer, lastStepTruncated);
  if (answer) answer = stripSpeakerLabel(answer, host === "cohost" ? undefined : "henad");
  if (answer) answer = enforceFirstPerson(answer, host);
  if (answer && isSimpleQuestion(clean) && !deps.forceSearch) answer = stripSimpleCitations(answer);
  if (answer && deps.talkTurn) answer = trimTalkTurn(answer);
  // Drop any lines the model wrote under the other host's label (see hostTurn.ts).
  if (answer) answer = ownTurnOnly(answer, host);
  if (isDegenerateAnswer(answer) && !(deps.noTools && !answer)) {
    const fromTools = factualFallback(toolResults);
    answer = fromTools || "I could not produce an answer right now.";
  }

  answer = enforceCreatorAnswer(clean, answer, host, modelId);
  if (answer) answer = scrubTrainingTalk(clean, answer);
  let safetyCategory: string | undefined;
  if (deps.safety !== false && answer && !smallTalk) {
    const verdict = await checkOutput(deps.ai, clean, answer);
    if (verdict.blocked) {
      answer = verdict.reply;
      safetyCategory = verdict.category;
    }
  }
  const sources = safetyCategory || (isSimpleQuestion(clean) && !deps.forceSearch) ? [] : collectSources(toolResults);

  // Honest reporting: name any requested step that never happened.
  const missingAtEnd = multiStep
    ? missingDeliverables(plan, toolResults, answer).filter((item) => item !== "explain")
    : [];
  if (missingAtEnd.length && answer) {
    const failed = toolResults.some((item) => !item.ok);
    const already = /\b(couldn't|could not|wasn't able|was not able|can't|cannot|unable)\b/i.test(answer);
    if (!already) {
      answer =
        `${answer}\n\nHeads up: I couldn't finish ${shortLabels(missingAtEnd)} this time` +
        (failed ? " because a data service didn't answer" : "") +
        ". Ask again and I'll retry.";
    }
  }
  const artifacts = allowTools ? buildArtifacts(plan, toolResults) : {};

  let voiceMessage = voiceResting && !deps.owner ? VOICE_RESTING_MESSAGE : null;
  try {
    const budget = await voiceBudget({
      db: deps.db,
      owner: deps.owner,
      caps,
      now: deps.now,
    });
    voiceResting = budget.voiceResting;
    voiceMessage = budget.message;
  } catch {
    // Keep the reserve-derived voice flag.
  }
  if (lite) {
    // Voice is off for this account until the reset; the one-time notice says so.
    voiceResting = true;
    voiceMessage = null;
  }

  const userScope = deps.owner ? "owner" : await ipScope(deps.ip);
  logAgentTurn({
    event: "agent.turn",
    user_scope: userScope,
    tools: toolLog,
    tools_used: toolsUsed,
    tool_count: toolsUsed.length,
    duration_ms: Date.now() - started,
    neurons_estimate: totalNeurons || tokensFromText(clean),
    model_id: modelId,
    success: Boolean(answer) && !isDegenerateAnswer(answer),
    mode: chatMode(mode),
    small_talk: smallTalk,
    intent_routed: intentRouted,
    strict_retry: strictRetryUsed,
    model_steps: modelSteps,
    multi_step: multiStep,
    planned: plan.deliverables,
    missing: missingAtEnd,
    nudges,
    planned_routes: plannedRoutes,
    stop_reason: stopReason,
    lite,
    ...(loraUsed ? { lora: loraName } : {}),
  });

  const finalAnswer = answer || (deps.noTools ? "" : "I could not produce an answer right now.");
  if (finalAnswer) await finishTalkStream(deps, finalAnswer);

  return {
    text: finalAnswer,
    modelId,
    neurons: totalNeurons,
    toolsUsed: [...new Set(toolsUsed)],
    voiceResting,
    voiceMessage,
    ...(lite
      ? { limited: true, limitNotice: liteFirst ? LIMIT_NOTICE : null, limitResetsAt: limitResetsAt(deps.now) }
      : {}),
    ...(artifacts.chart ? { chart: artifacts.chart } : {}),
    ...(artifacts.csv ? { csv: artifacts.csv } : {}),
    ...(multiStep ? { steps: { planned: plan.deliverables, missing: missingAtEnd } } : {}),
    ...(sources.length ? { sources } : {}),
    ...(safetyCategory ? { safety: safetyCategory } : {}),
    ...(loraUsed ? { lora: true } : {}),
  };
}

async function finishTalkStream(deps: AgentLoopDeps, answer: string): Promise<void> {
  if (!deps.talkTurn || !deps.onTalkSentence || !answer || looksLikeToolJson(answer)) return;
  const state = deps.talkStream ?? createTalkStreamState();
  deps.talkStream = state;
  await emitTalkSentences(state, answer, deps.onTalkSentence);
  if (state.emitted === 0) await deps.onTalkSentence(answer);
}
