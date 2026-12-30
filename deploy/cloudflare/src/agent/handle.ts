import { getContainer } from "@cloudflare/containers";
import { sayHenad } from "./protocol";

import { containerEnv } from "../containerEnv";
import { loraNameFor } from "../live/lora";
import {
  FAST_MAX_OUTPUT_TOKENS,
  chatMode,
  parseReplyMode,
  resolveAiCaps,
  resolveChatModels,
  resolveLiteModels,
  resolveLiteModelsFor,
  type AiLike,
  type AiQuotaEnv,
  type ChatMode,
  type D1Like,
  type ReplyMode,
} from "../live/ai";
import { UNHINGED_HOST_ROAST_SHORT } from "../live/humor";
import {
  appendMessage,
  createThread,
  deleteThread,
  ensureThreadForTurn,
  getThreadOwned,
  historyFromMessages,
  listMessages,
  listThreads,
} from "./chats";
import { capKey } from "../auth/session";
import { STT_MAX_BYTES, transcribeAudio } from "./transcribe";
import { runAgentTurn, type AgentTurnResult, type HistoryMessage } from "./loop";
import {
  CO_HOST_NAME,
  hostChoiceFrom,
  hostName,
  hostVoice,
  withTalkModel,
  COHOST_TALK_MAX_TOKENS,
  COHOST_TALK_NOTE,
  HENAD_TALK_MAX_TOKENS,
  HENAD_TALK_NOTE,
  resolveCohostModels,
  talkModelFor,
  type CohostMode,
  type HostChoice,
  type HostId,
} from "./hosts";
import { routePace, type Pace } from "./paceRouter";
import {
  beginBongHigh,
  bongTurnNote,
  consumeBongExchange,
  detectBongCommand,
  handoffLine,
  loadBongState,
  otherHost,
  pickAskLine,
  publicBongState,
  type BongState,
} from "./bong";
import {
  CONVERSATION_MAX_TOKENS,
  conversationFollowBrief,
  conversationHosts,
  conversationOpenerBrief,
  debateAborted,
  parseConversationReply,
} from "./conversationMode";
import { elapsed, logTiming, mark } from "./timing";
import {
  MEMORY_OFF_PROMPT,
  autoRemember,
  clearMemory,
  compactMemoryPrompt,
  deleteMemoryKey,
  listMemory,
  memoryEnabled,
  memoryPromptBlock,
  resolveMemoryIdentity,
  setMemoryEnabled,
  upsertMemory,
} from "./memory";
import { composeMemoryPrompt, loadDurableMemory } from "./durableMemory";
import { factsForHost, readSharing, writeSharing, visibilityFor, VISIBILITIES } from "./memorySharing";
import {
  answerMeters,
  EVALUATOR_SYSTEM,
  evaluateCacheKey,
  evaluatorBrief,
  normalizeEvaluateInput,
  parseThirdOpinion,
  readCachedOpinion,
  signalsOpinion,
  writeCachedOpinion,
  type ThirdOpinion,
} from "../dual/evaluator";
import {
  deleteDisagreement,
  getDisagreement,
  historySummary,
  listDisagreements,
  resolveDisagreement,
  saveDisagreement,
  validDisagreementId,
} from "../dual/history";
import { evidenceBlock, investigationEvidenceFrom, labFrom, labSystemNote, type DualLab, type InvestigationEvidence } from "../dual/lab";
import { backupNote, HOST_PROFILES, THINKING_MODES } from "../dual/profiles";
import {
  addProjectFile,
  assignThreadToProject,
  clearInstructions,
  createProject,
  deleteProject,
  deleteProjectFile,
  getInstructions,
  getProject,
  isProjectId,
  listProjectFiles,
  listProjects,
  listThreadsWithProjects,
  personalContextBlock,
  projectIdForThread,
  renameThread,
  saveInstructions,
  searchThreads,
  updateProject,
} from "./projects";
import {
  acknowledgeAlertEvent,
  createAlertRule,
  deleteAlertRule,
  insertAlertEvent,
  listAlertEvents,
  listAlertRules,
  type AlertKind,
} from "./alerts";
import { createReport, getReport, listReports } from "./reports";
import {
  createScenario,
  deleteScenario,
  getScenarioOwned,
  listScenarios,
  scenarioRerunQuestion,
} from "./scenarios";
import {
  answerVision,
  resolveVisionCaps,
  visionAllowance,
  type VisionEnv,
} from "../vision/vision";
import {
  attachFilesToThread,
  fileIdsFrom,
  filePromptBlock,
  filesForTurn,
  loadFileTexts,
  uploadFile,
  type FilesAi,
} from "../abilities/files";
import {
  generateImage,
  imageLimitsFor,
  imagesThisMonth,
  isImageRequest,
  listImages,
  serveImage,
} from "../abilities/imagegen";
import { planLabel, planTierFor, type PlanTier } from "../abilities/plans";
import { configureSearchProviders } from "./knowledge";
import { deleteResearch, getResearch, listResearch, researchAllowance, runResearch } from "./research";
import {
  canvasAllowance,
  createCanvas,
  deleteCanvas,
  getCanvas,
  getVersion,
  listCanvases,
  listVersions,
  restoreVersion,
  reviseCanvas,
  updateCanvas,
  validCanvasId,
} from "./canvas";
import {
  acknowledgeDeliveries,
  cancelReminders,
  createReminder,
  listReminders,
  pendingDeliveries,
  reminderIntent,
  validTimeZone,
} from "../abilities/reminders";
import { abilityAllowance, abilityCaps, type R2Like } from "../abilities/limits";
import { measureDivergence } from "../clash/divergence";
import { runIndependentTurn, snapshotHistory } from "../dual/independent";
import { callDualModel, clampRounds, runDual, type DualEvent } from "../dual/orchestrator";
import { dualRoomFor, recordDualNeurons, reserveDualRun } from "../dual/limits";
import { initialBrief } from "../dual/prompts";
import { dualModeFrom, publicMessage, type DualMode } from "../dual/protocol";
import { presetFrom, type DualPreset } from "../dual/presets";
import { feedbackPickFrom, saveDualFeedback, saveDualRun } from "../dual/store";
import {
  buildReportMarkdown,
  COMPARE_SYSTEM,
  compareBrief,
  compareCacheKey,
  fallbackCompare,
  isPlusUser,
  normalizeCompareInput,
  parseCompare,
  readCachedCompare,
  reportSnapshot,
  writeCachedCompare,
  type CompareResult,
} from "../dual/compare";
import {
  authHeadersFromRequest,
  visitorFromRequest,
  type ContainerFetcher,
} from "./tools";
import {
  guestCookieFrom,
  guestCookieHeader,
  guestLimitMessage,
  guestStatus,
  newGuestToken,
  reserveGuestMessage,
  resolveGuestCaps,
  type GuestDecision,
} from "./guest";

export type AgentEnv = AiQuotaEnv & VisionEnv & {
  AI?: AiLike & FilesAi;
  WORKSPACES?: R2Like;
  WORKSPACES_DB?: D1Like;
  NEURAL_FORGE_API_TOKEN?: string;
  NEURAL_FORGE_AI_MODEL?: string;
  NEURAL_FORGE_AI_FALLBACK_MODEL?: string;
  NEURAL_FORGE_LITE_MODEL?: string;
  NEURAL_FORGE_LITE_FALLBACK_MODEL?: string;
  NEURAL_FORGE_AI_LITE_DAILY_REQUESTS?: string;
  NEURAL_FORGE_AI_LITE_DAILY_NEURONS?: string;
  NEURAL_FORGE_GUEST_DAILY_MESSAGES?: string;
  NEURAL_FORGE_COHOST_MODEL?: string;
  NEURAL_FORGE_COHOST_FALLBACK_MODEL?: string;
  NEURAL_FORGE_TALK_MODEL_HENAD?: string;
  NEURAL_FORGE_TALK_MODEL_COHOST?: string;
  /** Per-host voice adapters (src/live/lora.ts). Empty keeps the normal models. */
  HENAD_LORA_NAME?: string;
  NOUS_LORA_NAME?: string;
  NEURAL_FORGE: Parameters<typeof getContainer>[0];
  FORGE_VOICE_ID?: string;
  NEURAL_FORGE_VOICE_ID?: string;
  [key: string]: unknown;
};

function json(body: unknown, status = 200): Response {
  // Agent replies are per account (chat history, memory, projects), so no
  // browser or edge cache may keep one and hand it to the next visitor.
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private" },
  });
}

function questionFrom(url: URL, body: Record<string, unknown> | null): string {
  if (typeof body?.question === "string") return body.question;
  return url.searchParams.get("q") || url.searchParams.get("question") || "";
}

function modeFrom(url: URL, body: Record<string, unknown> | null): ChatMode {
  const raw = typeof body?.mode === "string" ? body.mode : url.searchParams.get("mode");
  return chatMode(raw);
}

/** Fast / Expert pace (`reply_mode`); missing or unknown stays legacy (null). */
function replyModeFrom(url: URL, body: Record<string, unknown> | null): ReplyMode | null {
  const raw = body?.reply_mode ?? body?.replyMode ?? url.searchParams.get("reply_mode");
  return parseReplyMode(raw);
}

/** Agent answer ceiling for an Expert turn (the loop's answer budget). */
const EXPERT_AGENT_MAX_TOKENS = 900;

function historyFrom(body: Record<string, unknown> | null): HistoryMessage[] {
  const raw = body?.history;
  if (!Array.isArray(raw)) return [];
  const out: HistoryMessage[] = [];
  for (const item of raw.slice(-12)) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue;
    const trimmed = content.replace(/\s+/g, " ").trim().slice(0, 500);
    if (!trimmed) continue;
    out.push({ role, content: trimmed });
  }
  return out;
}

function clientIp(request: Request): string | null {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    null
  );
}

async function identityFor(
  request: Request,
  env: AgentEnv,
): Promise<Awaited<ReturnType<typeof resolveMemoryIdentity>>> {
  return resolveMemoryIdentity(request, {
    db: env.WORKSPACES_DB,
    ip: clientIp(request),
  });
}

function makeContainerFetcher(env: AgentEnv, request: Request): ContainerFetcher {
  // Match the dashboard warmup path: wake the same "primary" container on every
  // call via startAndWaitForPorts so sleepAfter cannot leave agent tools hanging.
  return async (path, init = {}) => {
    const container = getContainer(env.NEURAL_FORGE, "primary");
    await container.startAndWaitForPorts({
      ports: 8000,
      startOptions: { envVars: containerEnv(env) },
    });
    const headers = new Headers(init.headers || {});
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    const auth = authHeadersFromRequest(request);
    for (const [key, value] of Object.entries(auth)) {
      if (!headers.has(key)) headers.set(key, value);
    }
    headers.set("X-Forwarded-Proto", new URL(request.url).protocol.replace(/:$/, ""));
    headers.set("X-Forwarded-Host", new URL(request.url).host);
    headers.delete("X-Neural-Forge-Watch");
    const response = await container.fetch(
      new Request(`http://container${path.startsWith("/") ? path : `/${path}`}`, {
        method: init.method || "GET",
        headers,
        body: init.body,
        signal: init.signal,
      }),
    );
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = { text };
      }
    }
    return { status: response.status, json: parsed };
  };
}

function projectIdFrom(body: Record<string, unknown> | null): string | null {
  const raw = body?.project_id;
  return isProjectId(raw) ? raw : null;
}

function threadIdFrom(body: Record<string, unknown> | null): string | null {
  const raw = body?.thread_id;
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id || null;
}

async function answerAgentChat(
  request: Request,
  env: AgentEnv,
  question: string,
  mode: ChatMode,
  history: HistoryMessage[],
  threadId: string | null,
  waitUntil?: (promise: Promise<unknown>) => void,
  fileIds: string[] = [],
  timeZone: string | null = null,
  hostChoice: HostChoice = "henad",
  talkTurn = false,
  streamReply = false,
  dualMode: DualMode | null = null,
  dualRounds: unknown = null,
  dualPreset: DualPreset | null = null,
  isGuest = false,
  guestBox: { decision?: GuestDecision } = {},
  replyMode: ReplyMode | null = null,
  projectId: string | null = null,
  webSearch = false,
  dualLab: DualLab | null = null,
  investigation: InvestigationEvidence | null = null,
): Promise<Response> {
  const clean = question.replace(/\s+/g, " ").trim();
  if (!clean) {
    return json({ text: "Ask me a question and I will try to answer it." }, 400);
  }
  if (!env.AI || !env.WORKSPACES_DB) {
    return json({
      text: "General AI answers are not configured on this server yet. I can still help with live weather, market prices, the moon, and space.",
      capped: true,
    });
  }
  const identity = await identityFor(request, env);
  if (dualLab) {
    // Labs are Independent turns: both hosts, each on their own, so the
    // side-by-side screen compares two genuinely separate answers.
    hostChoice = "both";
    dualMode = null;
    dualPreset = null;
    talkTurn = false;
    if (dualLab === "live_research") webSearch = true;
  }
  const labEvidence = dualLab === "investigation" ? evidenceBlock(investigation) : "";
  if (isGuest && !identity.signedIn) {
    // Voice, files and image generation stay account-only for guests, and
    // refusing them here means they never spend a free message.
    if (talkTurn) {
      return json(
        { error: "Voice needs a free account. Text is free — create an account to talk and listen.", signup_required: true },
        403,
      );
    }
    if (fileIds.length) {
      return json(
        { error: "Attaching files needs a free account. Create one to use them — text stays free.", signup_required: true },
        403,
      );
    }
    const decision = await reserveGuestMessage({
      db: env.WORKSPACES_DB,
      request,
      ip: clientIp(request),
      caps: resolveGuestCaps(env),
    });
    guestBox.decision = decision;
    if (!decision.ok) {
      const message = guestLimitMessage(decision.reason);
      return json(
        { error: message, text: message, signup_required: true, guest_limit: true, guest: { remaining: 0, limit: resolveGuestCaps(env).perDevice } },
        429,
      );
    }
  }
  // Guests always take the cheapest existing text path (the lite lane);
  // signed-in callers keep their normal models.
  const models = isGuest && !identity.signedIn ? resolveLiteModelsFor("henad", env) : resolveChatModels(env);
  const caps = resolveAiCaps(env);
  // Daily caps are per account once signed in (IP only for anonymous calls).
  const ip = capKey(identity, clientIp(request));
  // Memory is per signed-in account only, and the account can turn it off.
  const memoryOn = identity.signedIn && (await memoryEnabled(env.WORKSPACES_DB, identity.scope));
  // Memory sharing controls: each host only gets the saved facts the person
  // shares with that host (default: both, which is how memory always worked).
  const userMemory: Record<HostId, string> = {
    henad: memoryOn ? memoryPromptBlock([]) : MEMORY_OFF_PROMPT,
    cohost: memoryOn ? memoryPromptBlock([]) : MEMORY_OFF_PROMPT,
  };
  if (memoryOn) {
    try {
      await autoRemember(env.WORKSPACES_DB, identity.scope, clean);
      const facts = await listMemory(env.WORKSPACES_DB, identity.scope);
      const sharing = await readSharing(env.WORKSPACES_DB, identity.scope);
      const topics = (await listThreads(env.WORKSPACES_DB, identity.scope))
        .filter((thread) => thread.id !== threadId)
        .map((thread) => thread.title);
      // Saved facts and old chat titles may still use the old name (Nous).
      for (const host of ["henad", "cohost"] as HostId[]) {
        userMemory[host] = sayHenad(compactMemoryPrompt(factsForHost(facts, sharing, host), topics));
      }
    } catch {
      userMemory.henad = memoryPromptBlock([]);
      userMemory.cohost = memoryPromptBlock([]);
    }
  }

  // Durable memory shared by both hosts loads first on every new conversation
  // (guests included); the per-user memory above keeps its own block after it.
  const durable = await loadDurableMemory(env.WORKSPACES_DB);
  // Everything after the per-host memory (custom instructions, project and
  // file context) is the same for both hosts.
  let memoryPrompt = "";
  const memoryPromptFor = (host: HostId) => composeMemoryPrompt(durable.full, userMemory[host]) + memoryPrompt;

  let activeThreadId: string | null = null;
  let modelHistory = history;
  try {
    const thread = await ensureThreadForTurn(env.WORKSPACES_DB, identity.scope, threadId, clean);
    activeThreadId = thread.id;
    // A new chat started inside a project joins it (signed-in accounts only).
    if (projectId && identity.signedIn && thread.id !== threadId) {
      try {
        await assignThreadToProject(env.WORKSPACES_DB, identity.scope, thread.id, projectId);
      } catch {
        // Projects are best-effort; the chat still answers.
      }
    }
    await appendMessage(env.WORKSPACES_DB, thread.id, "user", clean);
    const stored = await listMessages(env.WORKSPACES_DB, thread.id);
    const fromStore = historyFromMessages(stored);
    if (fromStore.length) modelHistory = fromStore;
  } catch {
    // Persistence is best-effort; chat still answers without a saved thread.
    activeThreadId = null;
  }

  // Custom instructions and the chat's project (instructions + project files),
  // per signed-in account only. Never for guests.
  if (identity.signedIn) {
    const personal = await personalContextBlock(env.WORKSPACES_DB, identity.scope, activeThreadId);
    if (personal.block) memoryPrompt = memoryPrompt + "\n\n" + personal.block;
  }

  const reminderAsk = fileIds.length ? null : reminderIntent(clean);
  if (reminderAsk) {
    if (isGuest && !identity.signedIn) {
      return json({ text: "Reminders need a free account, so I can't save that as a guest. Create a free account and ask again — text stays free.", signup_required: true });
    }
    return answerReminderRequest(env, identity, ip, clean, activeThreadId, reminderAsk, timeZone);
  }

  if (env.WORKSPACES && !fileIds.length && isImageRequest(clean)) {
    if (isGuest && !identity.signedIn) {
      return json({ text: "Making images needs a free account. Create one to try it — text stays free.", signup_required: true });
    }
    return answerImageRequest(env, identity, ip, clean, activeThreadId);
  }

  if (env.WORKSPACES) {
    try {
      const files = await filesForTurn(env.WORKSPACES_DB, identity.scope, fileIds, activeThreadId);
      if (files.length) {
        const texts = await loadFileTexts(env.WORKSPACES, files);
        const block = filePromptBlock(texts, clean);
        if (block) memoryPrompt = `${memoryPrompt}\n\n${block}`;
        if (activeThreadId && fileIds.length) {
          await attachFilesToThread(env.WORKSPACES_DB, identity.scope, fileIds, activeThreadId);
        }
      }
    } catch {
      // A missing file never blocks the chat answer.
    }
  }

  const bongCommand = detectBongCommand(clean, hostChoice);
  let bongLive: BongState = {
    highHost: null,
    remaining: 0,
    behavior: null,
    lastHenad: null,
    lastCohost: null,
  };
  if (!bongCommand) {
    bongLive = await loadBongState(env.WORKSPACES_DB, identity.scope);
  }

  const pace: Pace = replyMode === "expert" ? "think" : routePace(clean);
  const turnStarted = mark();
  const timing = { prep_ms: 0, model_ms: 0, tools_ms: 0 };
  let emitTalkSentence: ((host: HostId, sentence: string) => Promise<void>) | null = null;
  const cohostModels = resolveCohostModels(env);
  const modelsFor = (host: HostId, chat?: { primary: string; fallback: string }): { primary: string; fallback: string } => {
    // Guests stay on the lite lane for every host, whatever the caller picked.
    const base = isGuest && !identity.signedIn ? resolveLiteModelsFor(host, env) : (chat ?? (host === "cohost" ? cohostModels : models));
    // Fast Talk-mode model per host (set in wrangler.jsonc vars). The host's
    // own chat model is the fallback, or its backup when it is the same model.
    const talkModel =
      talkTurn || (pace === "quick" && replyMode !== "expert")
        ? talkModelFor(host, env)
        : null;
    return withTalkModel(base, talkModel);
  };
  // Fast / Expert pace shortens or lengthens the reply. The host picker still
  // decides who answers. Labs always run as Independent (no Fast relay where
  // Nous reads Henad).
  const fastMode = !dualLab && replyMode === "fast" && !talkTurn;
  const expertMode = !dualLab && replyMode === "expert" && !talkTurn;
  const conversational = !dualLab && (fastMode || talkTurn);
  const effectiveHostChoice: HostChoice = hostChoice;
  const runFor = (
    host: HostId,
    extraSystem?: string,
    chat?: { primary: string; fallback: string },
    maxAnswerTokens?: number,
    noTools = false,
    opts: { isolated?: boolean; history?: HistoryMessage[]; onTalkSentence?: (sentence: string) => void | Promise<void> } = {},
  ): Promise<AgentTurnResult> => {
    if (dualLab) {
      const note = [labSystemNote(dualLab, host), labEvidence].filter(Boolean).join("\n\n");
      if (note) extraSystem = extraSystem ? `${extraSystem}\n\n${note}` : note;
    }
    // Talk is spoken aloud: the co-host keeps every turn to two short sentences.
    const talkCohost = talkTurn && host === "cohost";
    if (talkCohost) {
      extraSystem = extraSystem ? `${extraSystem}\n\n${COHOST_TALK_NOTE}` : COHOST_TALK_NOTE;
      maxAnswerTokens = Math.min(maxAnswerTokens ?? COHOST_TALK_MAX_TOKENS, COHOST_TALK_MAX_TOKENS);
    }
    if (talkTurn && host === "henad") {
      extraSystem = extraSystem ? `${extraSystem}\n\n${HENAD_TALK_NOTE}` : HENAD_TALK_NOTE;
      maxAnswerTokens = Math.min(maxAnswerTokens ?? HENAD_TALK_MAX_TOKENS, HENAD_TALK_MAX_TOKENS);
    }
    if (talkTurn && mode === "unhinged") {
      extraSystem = extraSystem ? `${extraSystem}\n\n${UNHINGED_HOST_ROAST_SHORT}` : UNHINGED_HOST_ROAST_SHORT;
    }
    const highNote = bongTurnNote(host, bongLive);
    if (highNote) {
      extraSystem = extraSystem ? `${extraSystem}\n\n${highNote}` : highNote;
    }
    if (fastMode) {
      maxAnswerTokens = Math.min(maxAnswerTokens ?? FAST_MAX_OUTPUT_TOKENS, FAST_MAX_OUTPUT_TOKENS);
    } else if (expertMode && maxAnswerTokens === undefined) {
      maxAnswerTokens = EXPERT_AGENT_MAX_TOKENS;
    }
    return runAgentTurn(clean, mode, opts.history ?? modelHistory, {
      ai: env.AI!,
      ...(webSearch ? { forceSearch: true } : {}),
      db: env.WORKSPACES_DB!,
      ip,
      ...(opts.isolated ? { isolated: true } : {}),
      // The owner account skips the daily chat caps even before its second
      // factor is fresh (the global safety cap still applies). Owner powers
      // in toolContext stay strict.
      owner: identity.owner || identity.ownerAccount,
      caps,
      models: modelsFor(host, chat),
      liteModels: resolveLiteModelsFor(host, env),
      memoryPrompt: memoryPromptFor(host),
      host,
      extraSystem,
      maxAnswerTokens,
      replyMode,
      maxModelSteps: fastMode ? 3 : undefined,
      maxToolCalls: fastMode ? 2 : undefined,
      noTools,
      talkTurn,
      liteLane: Boolean(isGuest && !identity.signedIn),
      ...(opts.onTalkSentence
        ? { onTalkSentence: opts.onTalkSentence }
        : emitTalkSentence
          ? { onTalkSentence: (sentence: string) => emitTalkSentence!(host, sentence) }
          : {}),
      // Voice adapter for plain chat (signed-in, standard turns only; never
      // guests, labs, Talk mode or a caller-picked model).
      lora:
        !chat && !dualLab && !talkTurn && !(isGuest && !identity.signedIn)
          ? loraNameFor(host, env)
          : null,
      toolContext: {
        question: clean,
        visitor: visitorFromRequest(request),
        fetchContainer: makeContainerFetcher(env, request),
        authHeaders: authHeadersFromRequest(request),
        db: env.WORKSPACES_DB!,
        waitUntil,
        memoryScope: identity.scope,
        owner: identity.owner,
        memoryOff: !memoryOn,
        memoryHost: host,
      },
    });
  };

  type Stage = "opener" | "main" | "follow" | "single";
  type HostAnswer = { host: HostId; result: AgentTurnResult; stage: Stage; cohostMode?: CohostMode };

  // A host's backup engine answered (never named): say so in plain words.
  const usedBackup = (answer: HostAnswer) =>
    Boolean(
      answer.result.modelId &&
        !answer.result.capped &&
        !answer.result.limited &&
        !answer.result.lora &&
        answer.result.modelId !== modelsFor(answer.host).primary,
    );
  const shape = (answer: HostAnswer) => ({
    host: hostName(answer.host),
    host_id: answer.host,
    voice: hostVoice(answer.host),
    stage: answer.stage,
    ...(answer.cohostMode ? { mode: answer.cohostMode } : {}),
    text: answer.result.text,
    model: true,
    // A limit notice was not written by any model, so it carries no model label.
    // User-facing responses hide the underlying model id; the owner can still see it.
    model_id: identity.owner && !answer.result.capped ? answer.result.modelId : "",
    voice_resting: answer.result.voiceResting,
    voice_message: answer.result.voiceMessage,
    tools_used: answer.result.toolsUsed,
    capped: answer.result.capped || false,
    reason: answer.result.reason,
    // Lite lane after the daily allowance: text only, voice off. The notice is
    // set on the first lite answer of the day only and is shown as a UI notice.
    ...(answer.result.limited
      ? {
          limited: true,
          limit_notice: answer.result.limitNotice ?? null,
          limit_resets_at: answer.result.limitResetsAt,
        }
      : {}),
    ...(answer.result.chart ? { chart: answer.result.chart } : {}),
    ...(answer.result.csv ? { csv: answer.result.csv } : {}),
    ...(answer.result.steps ? { steps: answer.result.steps } : {}),
    ...(answer.result.sources ? { sources: answer.result.sources } : {}),
    ...(usedBackup(answer) ? { backup: true, backup_note: backupNote(answer.host) } : {}),
    ...(dualLab ? { dual_lab: dualLab } : {}),
  });

  const logAnswer = (answer: HostAnswer) =>
    console.log(
      JSON.stringify({
        event: "agent.host_answer",
        host: answer.host,
        stage: answer.stage,
        model_id: answer.result.modelId,
        capped: Boolean(answer.result.capped),
        ...(answer.cohostMode ? { cohost_mode: answer.cohostMode } : {}),
      }),
    );

  const persist = async (answer: HostAnswer) => {
    if (!activeThreadId || !answer.result.text) return;
    try {
      // Co-host replies are tagged so reopened chats show them as hers.
      const stored = answer.host === "cohost" ? `[${CO_HOST_NAME}] ${answer.result.text}` : answer.result.text;
      await appendMessage(env.WORKSPACES_DB!, activeThreadId, "assistant", stored);
    } catch {
      // Ignore persistence failures after a successful answer.
    }
  };

  /**
   * Independent (the only non-Dual "both" mode, Talk included): both hosts
   * answer at the same time, and neither sees anything the other produced
   * this turn. No opener, no opener note for Henad, no follow-up brief
   * with Henad's answer, no combined report/synthesis. See
   * `dual/independent.ts` for the isolation contract: per-host pre-turn
   * history snapshots, isolated (shared-state-blocked) tool turns, and
   * persistence deferred until both answers are final.
   */
  const runIndependent = async (emit: (answer: HostAnswer) => Promise<void>): Promise<HostAnswer[]> => {
    const done = await runIndependentTurn<HostAnswer>({
      history: modelHistory,
      answer: async (host, history) => {
        const result = await runFor(host, undefined, undefined, undefined, false, { isolated: true, history });
        if (host === "cohost") {
          if (result.capped && !result.text) return null;
          return { host, result, stage: "follow", cohostMode: "take" };
        }
        return { host, result, stage: "main" };
      },
      emit: async (_host, answer) => {
        logAnswer(answer);
        await emit(answer);
      },
      persist: async (_host, answer) => {
        await persist(answer);
      },
    });
    return done.map((entry) => entry.value);
  };

  /**
   * Default conversational Both: Henad answers short, then the hosts
   * debate up to MAX_DEBATE_TURNS short turns. Later turns add a new
   * point, push back, or react. [AGREE] / a plain agreement ends the
   * exchange after that spoken turn; [SKIP] ends it with nothing more.
   * Barge-in (client abort) stops the debate immediately. First turn may
   * use tools; later turns do not. Quick pace uses Talk models; think
   * uses the stronger host models.
   */
  const runConversational = async (
    emit: (answer: HostAnswer) => Promise<void>,
    meta?: (value: Record<string, unknown>) => Promise<void>,
  ): Promise<HostAnswer[]> => {
    const out: HostAnswer[] = [];
    const prior: { host: HostId; text: string }[] = [];
    const push = async (answer: HostAnswer) => {
      out.push(answer);
      logAnswer(answer);
      await persist(answer);
      await emit(answer);
    };
    timing.prep_ms = elapsed(turnStarted);
    if (pace === "think" && meta) {
      await meta({ stage: "thinking", host_id: "henad", pace, clip: "henad" });
    }
    const hosts = conversationHosts("henad");
    for (let i = 0; i < hosts.length; i += 1) {
      if (debateAborted(request.signal)) break;
      const host = hosts[i]!;
      const modelAt = mark();
      try {
        const result =
          i === 0
            ? await runFor(host, conversationOpenerBrief(), undefined, CONVERSATION_MAX_TOKENS, false)
            : await runFor(host, conversationFollowBrief(host, prior), undefined, CONVERSATION_MAX_TOKENS, true);
        timing.model_ms += elapsed(modelAt);
        if (result.toolsUsed && result.toolsUsed.length) timing.tools_ms += elapsed(modelAt);
        if (debateAborted(request.signal)) {
          if (result.text && !result.capped && !result.safety && !result.limited) {
            const parsed = i === 0 ? { skip: false, agree: false, text: result.text } : parseConversationReply(result.text);
            if (!parsed.skip) {
              prior.push({ host, text: parsed.text });
              await push({
                host,
                result: { ...result, text: parsed.text },
                stage: i === 0 ? "main" : "follow",
                cohostMode: host === "cohost" ? "add" : undefined,
              });
            }
          } else if (i === 0 && result.text) {
            await push({ host, result, stage: "main" });
          }
          break;
        }
        if (!result.text || result.capped || result.safety || result.limited) {
          if (i === 0) await push({ host, result, stage: "main" });
          break;
        }
        const parsed = i === 0 ? { skip: false, agree: false, text: result.text } : parseConversationReply(result.text);
        if (parsed.skip) {
          logAnswer({ host, result, stage: "follow" });
          break;
        }
        prior.push({ host, text: parsed.text });
        await push({
          host,
          result: { ...result, text: parsed.text },
          stage: i === 0 ? "main" : "follow",
          cohostMode: host === "cohost" ? "add" : undefined,
        });
        if (parsed.agree) break;
      } catch {
        if (debateAborted(request.signal)) break;
        if (i === 0) throw new Error("first host failed");
        break;
      }
    }
    logTiming("agent.timing", timing, { pace, turns: out.length, conversational: true });
    return out;
  };

  const runBoth = (
    emit: (answer: HostAnswer) => Promise<void>,
    meta?: (value: Record<string, unknown>) => Promise<void>,
  ) => (conversational ? runConversational(emit, meta) : runIndependent(emit));

  const memoryScopeLabel = identity.signedIn ? (identity.owner ? "owner" : "user") : "visitor";

  /**
   * Dual Thinking (Collaborative / Debate): blind first takes, discussion
   * rounds, then one synthesis. Model ids stay in metadata: only the owner's
   * view carries them. `send` gets each public event as it happens.
   */
  const runDualTurn = async (kind: DualMode, send: (value: unknown) => Promise<unknown>) => {
    const ownerAccount = identity.owner || identity.ownerAccount;
    const henadModels = modelsFor("henad");
    const nousModels = modelsFor("cohost");
    const db = env.WORKSPACES_DB!;
    const run = await runDual({
      mode: kind,
      preset: dualPreset,
      chatMode: mode,
      durableMemory: durable.short,
      question: clean,
      maxRounds: isGuest && !identity.signedIn ? 1 : clampRounds(kind, dualRounds, ownerAccount),
      primaryModels: { henad: henadModels.primary, cohost: nousModels.primary },
      // Blind first takes get the same isolation as Independent: a per-host
      // pre-turn history snapshot and no shared-state tools, so neither
      // take can reach the other before both are locked. The other host's
      // take is only shown afterwards, in the discussion rounds.
      initial: (host) =>
        runFor(host, initialBrief(host, dualPreset), undefined, host === "henad" ? 350 : 300, false, {
          isolated: true,
          history: snapshotHistory(modelHistory),
        }),
      call: (who, system, content, maxTokens) =>
        callDualModel(env.AI!, who === "henad" ? henadModels : nousModels, system, content, maxTokens, mode),
      divergence: (left, right) => measureDivergence(env.AI, left, right),
      emit: async (event: DualEvent) => {
        if (event.stage === "message") await send({ stage: "dual_message", message: publicMessage(event.message, identity.owner) });
        else if (event.stage === "cues") await send({ stage: "dual_cues", cues: event.cues });
        else if (event.stage === "divergence") {
          await send({ stage: "dual_divergence", round: event.round, score: event.score, will_discuss: event.will_discuss });
        } else if (event.stage === "round") await send({ stage: "dual_round", round: event.round, label: event.label });
        else await send({ stage: "dual_notice", notice: event.text });
      },
      roomFor: (neurons) => dualRoomFor({ db, owner: ownerAccount, caps, neurons }),
      spend: (neurons, direct) => recordDualNeurons({ db, owner: ownerAccount, capKey: ip, neurons, direct }),
    });
    console.log(
      JSON.stringify({
        event: "dual.run",
        mode: kind,
        preset: dualPreset?.id ?? null,
        conversation_id: run.conversationId,
        rounds: run.rounds,
        stopped_because: run.stoppedBecause,
        d_initial: run.dInitial,
        d_final: run.dFinal,
        outcome: run.synthesis?.outcome ?? null,
        synthesis_source: run.synthesis?.source ?? null,
        neurons: run.neurons,
        models: run.messages.map((m) => ({ type: m.type, host: m.speaker, model_id: m.meta.model_id, fallback: m.meta.fallback_used })),
        synthesis_model: run.synthesisMeta?.model_id ?? null,
      }),
    );
    // Reopened chats show the two first takes and the synthesis.
    if (activeThreadId) {
      try {
        const takes = run.messages.filter((m) => m.type === "INITIAL_ANALYSIS");
        for (const take of takes) {
          const text = String(take.text || "").trim();
          if (!text) continue;
          const stored = take.speaker === "cohost" ? `[${CO_HOST_NAME}] ${text}` : text;
          await appendMessage(db, activeThreadId, "assistant", stored);
        }
        if (run.synthesis) await appendMessage(db, activeThreadId, "assistant", `[Synthesis] ${run.synthesis.answer}`);
      } catch {
        // Ignore persistence failures after a successful answer.
      }
    }
    try {
      await saveDualRun(db, run, identity.scope, activeThreadId);
    } catch {
      // The run still happened; feedback just won't find it.
    }
    const synthesisEvent = run.synthesis
      ? {
          stage: "dual_synthesis",
          conversation_id: run.conversationId,
          mode: kind,
          preset: dualPreset?.id ?? null,
          synthesis: run.synthesis,
          rounds: run.rounds,
          stopped_because: run.stoppedBecause,
          d_initial: run.dInitial,
          d_final: run.dFinal,
          ...(identity.owner ? { meta: run.synthesisMeta, neurons: run.neurons } : {}),
        }
      : null;
    if (synthesisEvent) await send(synthesisEvent);
    const voiceResting = Object.values(run.initials).some((answer) => answer?.voiceResting);
    return { run, synthesisEvent, voiceResting };
  };

  let dualNoticeText: string | null = null;
  // A Dual Thinking mode the user picked (Challenge, Synthesis, a preset...) runs
  // whatever the Fast/Expert pace says: Fast only shortens the plain Both answer.
  // The Dual Thinking allowance below (5 member runs a day, the guest trial and the
  // AI usage caps) still decides whether it runs; if not, the plain answer comes
  // back with a notice and is labelled Independent.
  if (!bongCommand && hostChoice === "both" && dualMode) {
    const allowance = await reserveDualRun({
      db: env.WORKSPACES_DB,
      owner: identity.owner || identity.ownerAccount,
      // A guest message was already counted above; the shared Dual pool and
      // the global safety cap still bound how much a guest run can spend.
      signedIn: identity.signedIn || (isGuest && !identity.signedIn),
      capKey: ip,
      caps,
    });
    if (!allowance.ok) {
      dualNoticeText = allowance.notice;
      console.log(JSON.stringify({ event: "dual.fallback", reason: allowance.reason, mode: dualMode }));
    } else if (streamReply) {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      const send = (value: unknown) => writer.write(encoder.encode(`${JSON.stringify(value)}\n`));
      const work = (async () => {
        try {
          await send({ stage: "start", thread_id: activeThreadId, memory_scope: memoryScopeLabel, dual: dualMode, dual_preset: dualPreset?.id ?? null });
          const { voiceResting } = await runDualTurn(dualMode, send);
          await send({ stage: "done", thread_id: activeThreadId, voice_resting: voiceResting });
        } catch {
          await send({
            stage: "error",
            text: "I could not reach the language model right now. Please try again in a moment.",
          }).catch(() => undefined);
        } finally {
          await writer.close().catch(() => undefined);
        }
      })();
      waitUntil?.(work);
      return new Response(readable, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    } else {
      try {
        const events: unknown[] = [];
        const { run, synthesisEvent, voiceResting } = await runDualTurn(dualMode, async (value) => {
          events.push(value);
        });
        const firstTakes = run.messages.filter((m) => m.type === "INITIAL_ANALYSIS");
        const lead = run.synthesis?.answer ?? firstTakes.find((m) => m.speaker === "henad")?.text ?? firstTakes[0]?.text ?? "";
        const notice = events.find((e) => (e as { stage?: string }).stage === "dual_notice") as { notice?: string } | undefined;
        return json({
          text: lead,
          model: true,
          memory_scope: memoryScopeLabel,
          thread_id: activeThreadId,
          voice_resting: voiceResting,
          dual: {
            mode: dualMode,
            preset: dualPreset?.id ?? null,
            conversation_id: run.conversationId,
            messages: run.messages.map((m) => publicMessage(m, identity.owner)),
            synthesis: synthesisEvent ? (synthesisEvent as { synthesis: unknown }).synthesis : null,
            rounds: run.rounds,
            stopped_because: run.stoppedBecause,
            d_initial: run.dInitial,
            d_final: run.dFinal,
            ...(notice?.notice ? { notice: notice.notice } : {}),
            ...(identity.owner ? { meta: run.synthesisMeta, neurons: run.neurons } : {}),
          },
        });
      } catch {
        return json({
          text: "I could not reach the language model right now. Please try again in a moment.",
        });
      }
    }
  }

  const cannedAnswer = (host: HostId, text: string, stage: Stage): HostAnswer => ({
    host,
    stage,
    result: {
      text,
      modelId: "",
      neurons: 0,
      toolsUsed: [],
      voiceResting: false,
      voiceMessage: null,
    },
  });

  const finishBongTurn = async () => {
    const spoken = publicBongState(bongLive);
    if (bongLive.highHost && bongLive.remaining > 0) {
      bongLive = await consumeBongExchange(env.WORKSPACES_DB!, identity.scope, bongLive);
    }
    return spoken;
  };

  if (bongCommand) {
    const ask = pickAskLine(bongCommand.host);
    const passer = otherHost(bongCommand.host);
    const first = cannedAnswer(bongCommand.host, ask, "main");
    const second = cannedAnswer(passer, handoffLine(), "follow");
    logAnswer(first);
    logAnswer(second);
    await persist(first);
    await persist(second);
    const started = await beginBongHigh(env.WORKSPACES_DB!, identity.scope, bongCommand.host);
    const bongPayload = {
      hit: true,
      play_sound: true,
      high_host: started.highHost,
      remaining: started.remaining,
      behavior: started.behavior,
      rasp: false,
      playback_rate: 1,
    };
    const hosts = [shape(first), shape(second)];
    if (streamReply) {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      const send = (value: unknown) => writer.write(encoder.encode(`${JSON.stringify(value)}\n`));
      const work = (async () => {
        try {
          await send({ stage: "start", thread_id: activeThreadId, memory_scope: memoryScopeLabel, bong: bongPayload });
          await send(shape(first));
          await send(shape(second));
          await send({ stage: "bong_hit" });
          await send({ stage: "done", thread_id: activeThreadId, bong: bongPayload });
        } catch {
          await send({ stage: "error", text: "I could not reach the language model right now. Please try again in a moment." }).catch(
            () => undefined,
          );
        } finally {
          await writer.close().catch(() => undefined);
        }
      })();
      waitUntil?.(work);
      return new Response(readable, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
    return json({
      ...shape(first),
      hosts,
      text: ask,
      thread_id: activeThreadId,
      memory_scope: memoryScopeLabel,
      bong: bongPayload,
    });
  }

  if (talkTurn && streamReply) {
    // NDJSON Talk stream: complete sentences go out as soon as the model
    // finishes them, so the client can start TTS before the full reply.
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    const send = (value: unknown) => writer.write(encoder.encode(`${JSON.stringify(value)}\n`));
    const work = (async () => {
      try {
        const bongNow = publicBongState(bongLive);
        await send({
          stage: "start",
          thread_id: activeThreadId,
          memory_scope: memoryScopeLabel,
          pace,
          ...(bongNow ? { bong: bongNow } : {}),
        });
        emitTalkSentence = async (host, sentence) => {
          await send({ stage: "sentence", host_id: host, host: hostName(host), voice: hostVoice(host), text: sentence });
        };
        let answers: HostAnswer[];
        if (effectiveHostChoice === "both") {
          answers = await runBoth(
            (answer) => send(shape(answer)),
            (value) => send(value),
          );
        } else {
          const host: HostId = hostChoice === "cohost" ? "cohost" : "henad";
          const one: HostAnswer = { host, result: await runFor(host), stage: "single" };
          logAnswer(one);
          await persist(one);
          answers = [one];
          await send(shape(one));
        }
        const bongSpoken = await finishBongTurn();
        await send({
          stage: "done",
          thread_id: activeThreadId,
          voice_resting: answers.some((answer) => answer.result.voiceResting),
          timing,
          pace,
          ...(bongSpoken ? { bong: bongSpoken } : {}),
        });
      } catch {
        await send({
          stage: "error",
          text: "I could not reach the language model right now. Please try again in a moment.",
        }).catch(() => undefined);
      } finally {
        emitTalkSentence = null;
        await writer.close().catch(() => undefined);
      }
    })();
    waitUntil?.(work);
    return new Response(readable, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  if (effectiveHostChoice === "both" && streamReply) {
    // NDJSON: one line per answer the moment it is ready, then a "done" line.
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    const send = (value: unknown) => writer.write(encoder.encode(`${JSON.stringify(value)}\n`));
    const work = (async () => {
      try {
        const bongNow = publicBongState(bongLive);
        await send({
          stage: "start",
          thread_id: activeThreadId,
          memory_scope: memoryScopeLabel,
          pace,
          ...(dualLab ? { dual_lab: dualLab } : {}),
          ...(bongNow ? { bong: bongNow } : {}),
        });
        if (dualNoticeText) await send({ stage: "dual_notice", notice: dualNoticeText });
        const answers = await runBoth(
          (answer) => send(shape(answer)),
          (value) => send(value),
        );
        const bongSpoken = await finishBongTurn();
        await send({
          stage: "done",
          thread_id: activeThreadId,
          voice_resting: answers.some((answer) => answer.result.voiceResting),
          timing,
          pace,
          ...(bongSpoken ? { bong: bongSpoken } : {}),
        });
      } catch {
        if (!debateAborted(request.signal)) {
          await send({
            stage: "error",
            text: "I could not reach the language model right now. Please try again in a moment.",
          }).catch(() => undefined);
        }
      } finally {
        await writer.close().catch(() => undefined);
      }
    })();
    waitUntil?.(work);
    return new Response(readable, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  try {
    let answers: HostAnswer[];
    if (effectiveHostChoice === "both") {
      answers = await runBoth(async () => undefined);
    } else {
      const host: HostId = hostChoice === "cohost" ? "cohost" : "henad";
      const one: HostAnswer = { host, result: await runFor(host), stage: "single" };
      logAnswer(one);
      await persist(one);
      answers = [one];
    }
    if (!answers.length) throw new Error("no host answered");
    const lead = answers.find((answer) => answer.stage === "main" || answer.stage === "single") ?? answers[0]!;
    logTiming("agent.timing", { ...timing, prep_ms: timing.prep_ms || elapsed(turnStarted) }, { pace, turns: answers.length });
    const body: Record<string, unknown> = {
      ...shape(lead),
      pace,
      timing,
      memory_scope: memoryScopeLabel,
      thread_id: activeThreadId,
      ...(replyMode ? { reply_mode: replyMode } : {}),
    };
    delete body.stage;
    // Default (no `host`) replies keep the exact old shape for API clients.
    if (effectiveHostChoice === "henad") {
      delete body.host;
      delete body.host_id;
      delete body.voice;
    }
    if (effectiveHostChoice === "both") {
      body.hosts = answers.map((answer) => shape(answer));
      if (dualNoticeText) body.dual_notice = dualNoticeText;
      // Voice rests for the pair if either host's budget says so.
      body.voice_resting = answers.some((answer) => answer.result.voiceResting);
    }
    const bongSpoken = await finishBongTurn();
    if (bongSpoken) body.bong = bongSpoken;
    return json(body);
  } catch {
    return json({
      text: "I could not reach the language model right now. Please try again in a moment, or ask about the weather, a market price, the moon, or space.",
    });
  }
}

async function answerImageRequest(
  env: AgentEnv,
  identity: Awaited<ReturnType<typeof identityFor>>,
  capKeyValue: string | null,
  question: string,
  threadId: string | null,
): Promise<Response> {
  const db = env.WORKSPACES_DB as D1Like;
  let text: string;
  let capped = false;
  try {
    const result = await generateImage(
      {
        ai: env.AI as AiLike,
        db,
        bucket: env.WORKSPACES as R2Like,
        scope: identity.scope,
        owner: identity.owner,
        capKey: capKeyValue,
        env,
        aiCaps: resolveAiCaps(env),
        tier: await planTierFor(db, identity.userId, identity.owner),
      },
      question,
    );
    text = result.text;
    capped = Boolean(result.capped);
  } catch {
    text = "The image didn't come out this time. Give it another try in a moment.";
  }
  if (threadId) {
    try {
      await appendMessage(db, threadId, "assistant", text);
    } catch {
      // Persistence is best-effort.
    }
  }
  return json({ text, model: true, capped, tools_used: [], thread_id: threadId });
}

async function answerReminderRequest(
  env: AgentEnv,
  identity: Awaited<ReturnType<typeof identityFor>>,
  capKeyValue: string | null,
  question: string,
  threadId: string | null,
  intent: "create" | "list" | "cancel",
  timeZone: string | null,
): Promise<Response> {
  const db = env.WORKSPACES_DB as D1Like;
  const deps = {
    db,
    ai: env.AI,
    scope: identity.scope,
    userId: identity.userId,
    owner: identity.owner,
    capKey: capKeyValue,
    threadId,
    tz: validTimeZone(timeZone),
    env,
  };
  let text: string;
  try {
    const result =
      intent === "create"
        ? await createReminder(deps, question)
        : intent === "list"
          ? await listReminders(deps)
          : await cancelReminders(deps, question);
    text = result.text;
  } catch {
    text = "I couldn't save that reminder right now. Try again in a moment.";
  }
  if (threadId) {
    try {
      await appendMessage(db, threadId, "assistant", text);
    } catch {
      // Persistence is best-effort.
    }
  }
  return json({ text, model: true, tools_used: [], thread_id: threadId });
}

async function handleReminders(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ deliveries: [] });
  const identity = await identityFor(request, env);
  if (path === "/agent/reminders/due" && request.method === "GET") {
    try {
      return json({ deliveries: await pendingDeliveries(env.WORKSPACES_DB, identity.scope) });
    } catch {
      return json({ deliveries: [] });
    }
  }
  if (path === "/agent/reminders/ack" && request.method === "POST") {
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    return json({ acknowledged: await acknowledgeDeliveries(env.WORKSPACES_DB, identity.scope, ids) });
  }
  return json({ error: "Not found." }, 404);
}

async function handleFiles(request: Request, env: AgentEnv, path: string): Promise<Response> {
  if (!env.WORKSPACES_DB || !env.WORKSPACES) {
    return json({ error: "File reading isn't set up on this server yet." }, 503);
  }
  const identity = await identityFor(request, env);
  if (path === "/agent/files/limits" && request.method === "GET") {
    const allowance = await abilityAllowance({
      db: env.WORKSPACES_DB,
      kind: "files",
      scope: identity.scope,
      owner: identity.owner,
      caps: abilityCaps("files", env),
    });
    return json({ allowance });
  }
  if (path !== "/agent/files") return json({ error: "Not found." }, 404);
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > 5 * 1024 * 1024 + 1024) {
    return json({ error: "That file is too big. Keep it under 5 MB." }, 413);
  }
  const bytes = await request.arrayBuffer();
  try {
    const result = await uploadFile(
      {
        db: env.WORKSPACES_DB,
        bucket: env.WORKSPACES,
        ai: env.AI,
        scope: identity.scope,
        owner: identity.owner,
        env,
      },
      request.headers.get("X-File-Name"),
      request.headers.get("Content-Type"),
      bytes,
    );
    return json(result.body, result.status);
  } catch {
    return json({ error: "I couldn't save that file right now. Try again in a moment." }, 500);
  }
}

async function handleImages(request: Request, env: AgentEnv, path: string): Promise<Response> {
  if (!env.WORKSPACES_DB || !env.WORKSPACES) return json({ error: "Not found." }, 404);
  const identity = await identityFor(request, env);
  const db = env.WORKSPACES_DB;
  if (path === "/agent/images/limits" && request.method === "GET") {
    const tier: PlanTier = identity.signedIn ? await planTierFor(db, identity.userId, identity.owner) : "free";
    const limits = imageLimitsFor(tier, env);
    const allowance = await abilityAllowance({
      db,
      kind: "images",
      scope: identity.scope,
      owner: tier !== "free",
      caps: { ...abilityCaps("images", env), member: limits.daily, owner: limits.daily },
    });
    return json({
      allowance,
      plan: tier,
      plan_name: planLabel(tier),
      monthly: { limit: limits.monthly, used: await imagesThisMonth(db, identity.scope) },
      signed_in: identity.signedIn,
    });
  }
  if (path === "/agent/images" && request.method === "GET") {
    if (!identity.signedIn) return json({ images: [], signed_in: false });
    try {
      return json({ images: await listImages(db, identity.scope), signed_in: true });
    } catch {
      return json({ images: [], signed_in: true });
    }
  }
  if (path === "/agent/images/generate") {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    if (!identity.signedIn) {
      return json({ error: "Making images needs a free account. Create one to try it — text stays free.", signup_required: true }, 401);
    }
    if (!env.AI) return json({ error: "Image making isn't available right now." }, 503);
    let prompt = "";
    try {
      const parsed = (await request.json()) as { prompt?: unknown; style?: unknown };
      const style = typeof parsed?.style === "string" ? parsed.style.replace(/[^a-z0-9 ,-]/gi, "").trim().slice(0, 40) : "";
      prompt = typeof parsed?.prompt === "string" ? parsed.prompt.replace(/\s+/g, " ").trim().slice(0, 500) : "";
      if (prompt && style) prompt = prompt + ", " + style + " style";
    } catch {
      prompt = "";
    }
    if (prompt.length < 3) return json({ error: "Describe the image you want." }, 400);
    try {
      const tier = await planTierFor(db, identity.userId, identity.owner);
      const result = await generateImage(
        {
          ai: env.AI as AiLike,
          db,
          bucket: env.WORKSPACES as R2Like,
          scope: identity.scope,
          owner: identity.owner,
          capKey: capKey(identity, clientIp(request)),
          env,
          aiCaps: resolveAiCaps(env),
          tier,
        },
        "draw " + prompt,
      );
      return json({ text: result.text, image_id: result.imageId ?? null, capped: Boolean(result.capped), blocked: Boolean(result.blocked), plan: tier });
    } catch {
      return json({ error: "The image didn't come out this time. Give it another try in a moment." }, 502);
    }
  }
  if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
  const id = path.replace(/^\/agent\/images\//, "");
  return serveImage(env.WORKSPACES_DB, env.WORKSPACES, identity.scope, id);
}

async function handleMemory(
  request: Request,
  env: AgentEnv,
  path: string,
): Promise<Response> {
  if (!env.WORKSPACES_DB) {
    return json({ error: "Memory store is not configured." }, 503);
  }
  const identity = await identityFor(request, env);
  const db = env.WORKSPACES_DB;
  const keyPath = path.replace(/^\/agent\/memory\/?/, "");

  if (request.method === "GET" && !keyPath) {
    const facts = await listMemory(db, identity.scope);
    return json({
      scope: identity.signedIn ? (identity.owner ? "owner" : "user") : "visitor",
      signed_in: identity.signedIn,
      enabled: identity.signedIn ? await memoryEnabled(db, identity.scope) : false,
      facts,
    });
  }

  if (keyPath === "settings" && (request.method === "PUT" || request.method === "POST")) {
    if (!identity.signedIn) return json({ error: "Sign in to use memory." }, 401);
    let enabled: unknown = undefined;
    try {
      enabled = ((await request.json()) as { enabled?: unknown })?.enabled;
    } catch {
      enabled = undefined;
    }
    if (typeof enabled !== "boolean") return json({ error: "Send enabled: true or false." }, 400);
    await setMemoryEnabled(db, identity.scope, enabled);
    return json({ enabled });
  }

  if (request.method === "PUT" && !keyPath && !identity.signedIn) {
    return json({ error: "Sign in to use memory." }, 401);
  }

  if (request.method === "PUT" && !keyPath) {
    let body: Record<string, unknown> = {};
    try {
      const text = await request.text();
      if (text) body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid JSON." }, 400);
    }
    const key = typeof body.key === "string" ? body.key : "";
    const value = typeof body.value === "string" ? body.value : "";
    const result = await upsertMemory(db, identity.scope, key, value);
    if (!result.ok) return json({ error: result.error }, 400);
    return json({ fact: result.fact });
  }

  if (request.method === "DELETE" && !keyPath) {
    const deleted = await clearMemory(db, identity.scope);
    return json({ cleared: deleted });
  }

  if (request.method === "DELETE" && keyPath) {
    const removed = await deleteMemoryKey(db, identity.scope, decodeURIComponent(keyPath));
    if (!removed) return json({ error: "Not found." }, 404);
    return json({ deleted: keyPath });
  }

  return json({ error: "Method not allowed." }, 405);
}

function chatsSignedOut(): Response {
  return new Response(JSON.stringify({ detail: "Sign in to continue.", auth_required: true, threads: [] }), {
    status: 401,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private" },
  });
}

async function handleChats(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) {
    return json({ error: "Chat store is not configured." }, 503);
  }
  const identity = await identityFor(request, env);
  // Saved chats belong to an account. Signed out there is no history to
  // show: never fall back to an IP-scoped or shared list (defence in depth;
  // the front door already 401s /agent/chats without a session).
  if (!identity.signedIn) return chatsSignedOut();
  const db = env.WORKSPACES_DB;
  const rest = path.replace(/^\/agent\/chats\/?/, "");

  if (request.method === "GET" && !rest) {
    const url = new URL(request.url);
    const query = url.searchParams.get("q") || "";
    const projectParam = url.searchParams.get("project");
    const projectFilter = isProjectId(projectParam) ? projectParam : null;
    let threads;
    try {
      threads = query.trim()
        ? await searchThreads(db, identity.scope, query, projectFilter)
        : await listThreadsWithProjects(db, identity.scope, projectFilter, projectFilter ? 100 : 40);
    } catch {
      // Before migration 0029 (or on a read error) fall back to the plain list.
      threads = await listThreads(db, identity.scope);
    }
    return json({
      scope: identity.signedIn ? (identity.owner ? "owner" : "user") : "visitor",
      threads,
      ...(query.trim() ? { query: query.trim().slice(0, 100) } : {}),
    });
  }

  if (request.method === "POST" && !rest) {
    const title =
      typeof body?.title === "string" ? body.title : typeof body?.question === "string" ? body.question : "New chat";
    const thread = await createThread(db, identity.scope, title);
    return json({ thread });
  }

  if (!rest) {
    return json({ error: "Method not allowed." }, 405);
  }

  const threadId = decodeURIComponent(rest.split("/")[0] || "");
  if (!threadId) return json({ error: "Not found." }, 404);

  if (request.method === "GET") {
    const thread = await getThreadOwned(db, identity.scope, threadId);
    if (!thread) return json({ error: "Not found." }, 404);
    const messages = await listMessages(db, threadId);
    let projectOfThread: string | null = null;
    try {
      projectOfThread = await projectIdForThread(db, identity.scope, threadId);
    } catch {
      projectOfThread = null;
    }
    return json({ thread: { ...thread, project_id: projectOfThread }, messages });
  }

  if (request.method === "PUT" || request.method === "PATCH") {
    if (!identity.signedIn) return json({ error: "Sign in to organize chats." }, 401);
    const thread = await getThreadOwned(db, identity.scope, threadId);
    if (!thread) return json({ error: "Not found." }, 404);
    let title = thread.title;
    if (typeof body?.title === "string") {
      const renamed = await renameThread(db, identity.scope, threadId, body.title);
      if (!renamed) return json({ error: "Give the chat a title." }, 400);
      title = renamed;
    }
    if (body && "project_id" in body) {
      const raw = body.project_id;
      if (raw !== null && !isProjectId(raw)) return json({ error: "That project doesn't exist." }, 404);
      const moved = await assignThreadToProject(db, identity.scope, threadId, raw === null ? null : (raw as string));
      if (!moved.ok) return json({ error: moved.error }, moved.status);
    }
    const projectOfThread = await projectIdForThread(db, identity.scope, threadId);
    return json({ thread: { ...thread, title, project_id: projectOfThread } });
  }

  if (request.method === "DELETE") {
    const removed = await deleteThread(db, identity.scope, threadId);
    if (!removed) return json({ error: "Not found." }, 404);
    return json({ deleted: threadId });
  }

  return json({ error: "Method not allowed." }, 405);
}

async function handleScenarios(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) {
    return json({ error: "Scenario store is not configured." }, 503);
  }
  const identity = await identityFor(request, env);
  const db = env.WORKSPACES_DB;
  const rest = path.replace(/^\/agent\/scenarios\/?/, "");

  if (request.method === "GET" && !rest) {
    const scenarios = await listScenarios(db, identity.scope);
    return json({
      scope: identity.signedIn ? (identity.owner ? "owner" : "user") : "visitor",
      scenarios,
    });
  }

  if (request.method === "POST" && !rest) {
    const name = typeof body?.name === "string" ? body.name : "";
    const question = typeof body?.question === "string" ? body.question : "";
    const series = typeof body?.series === "string" ? body.series : null;
    const horizon =
      typeof body?.horizon === "number" && Number.isFinite(body.horizon) ? body.horizon : null;
    const result = await createScenario(db, identity.scope, { name, question, series, horizon });
    if (!result.ok) return json({ error: result.error }, 400);
    return json({ scenario: result.scenario });
  }

  if (!rest) return json({ error: "Method not allowed." }, 405);

  const parts = rest.split("/");
  const scenarioId = decodeURIComponent(parts[0] || "");
  if (!scenarioId) return json({ error: "Not found." }, 404);

  if (request.method === "GET" && parts.length === 1) {
    const scenario = await getScenarioOwned(db, identity.scope, scenarioId);
    if (!scenario) return json({ error: "Not found." }, 404);
    return json({ scenario, rerun_question: scenarioRerunQuestion(scenario) });
  }

  if (request.method === "DELETE" && parts.length === 1) {
    const removed = await deleteScenario(db, identity.scope, scenarioId);
    if (!removed) return json({ error: "Not found." }, 404);
    return json({ deleted: scenarioId });
  }

  return json({ error: "Method not allowed." }, 405);
}

async function handleReports(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) {
    return json({ error: "Report store is not configured." }, 503);
  }
  const db = env.WORKSPACES_DB;
  const rest = path.replace(/^\/agent\/reports\/?/, "");

  // Public share link — no auth required.
  if (request.method === "GET" && rest && !rest.includes("/")) {
    const reportId = decodeURIComponent(rest);
    const report = await getReport(db, reportId);
    if (!report) return json({ error: "Not found." }, 404);
    return json({
      id: report.id,
      series: report.series,
      title: report.title,
      created_at: report.created_at,
      snapshot: report.snapshot,
      share_path: `/agent/reports/${report.id}`,
    });
  }

  const identity = await identityFor(request, env);

  if (request.method === "GET" && !rest) {
    const reports = await listReports(db, identity.scope);
    return json({
      scope: identity.signedIn ? (identity.owner ? "owner" : "user") : "visitor",
      reports: reports.map((row) => ({
        id: row.id,
        series: row.series,
        title: row.title,
        created_at: row.created_at,
        share_path: `/agent/reports/${row.id}`,
      })),
    });
  }

  if (request.method === "POST" && !rest) {
    const series =
      typeof body?.series === "string" && body.series.trim() ? body.series.trim() : "weather";
    let snapshot =
      body?.snapshot && typeof body.snapshot === "object" && !Array.isArray(body.snapshot)
        ? (body.snapshot as Record<string, unknown>)
        : null;
    if (!snapshot) {
      const fetchContainer = makeContainerFetcher(env, request);
      const built = await fetchContainer("/analysis/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ series }),
      });
      if (built.status >= 400 || !built.json || typeof built.json !== "object") {
        return json({ error: `Could not build report (${built.status}).` }, built.status >= 400 ? built.status : 502);
      }
      snapshot = built.json as Record<string, unknown>;
    }
    const title =
      (typeof body?.title === "string" && body.title.trim()) ||
      (typeof snapshot.title === "string" && snapshot.title) ||
      `${series} report`;
    const result = await createReport(db, identity.scope, { series, title, snapshot });
    if (!result.ok) return json({ error: result.error }, 400);
    return json({
      report: {
        id: result.report.id,
        series: result.report.series,
        title: result.report.title,
        created_at: result.report.created_at,
        share_path: `/agent/reports/${result.report.id}`,
      },
      snapshot: result.report.snapshot,
    });
  }

  return json({ error: "Method not allowed." }, 405);
}

async function handleAlerts(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) {
    return json({ error: "Alert store is not configured." }, 503);
  }
  const identity = await identityFor(request, env);
  const db = env.WORKSPACES_DB;
  const rest = path.replace(/^\/agent\/alerts\/?/, "");

  if (request.method === "GET" && !rest) {
    const [rules, events] = await Promise.all([
      listAlertRules(db, identity.scope),
      listAlertEvents(db, identity.scope),
    ]);
    return json({
      scope: identity.signedIn ? (identity.owner ? "owner" : "user") : "visitor",
      rules,
      events,
    });
  }

  if (request.method === "POST" && !rest) {
    const name = typeof body?.name === "string" ? body.name : "";
    const series = typeof body?.series === "string" ? body.series : "weather";
    const kindRaw = typeof body?.kind === "string" ? body.kind : "threshold";
    const kind: AlertKind = kindRaw === "anomaly" ? "anomaly" : "threshold";
    const config =
      body?.config && typeof body.config === "object" && !Array.isArray(body.config)
        ? (body.config as Record<string, unknown>)
        : {};
    const result = await createAlertRule(db, identity.scope, { name, series, kind, config });
    if (!result.ok) return json({ error: result.error }, 400);
    return json({ rule: result.rule });
  }

  if (request.method === "POST" && rest === "check") {
    const rules = await listAlertRules(db, identity.scope);
    const seriesFilter =
      typeof body?.series === "string" && body.series.trim() ? body.series.trim() : null;
    const fetchContainer = makeContainerFetcher(env, request);
    const fired: Array<Record<string, unknown>> = [];
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (seriesFilter && rule.series !== seriesFilter) continue;
      const checked = await fetchContainer("/analysis/alert-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          series: rule.series,
          kind: rule.kind,
          config: rule.config,
        }),
      });
      if (checked.status >= 400 || !checked.json || typeof checked.json !== "object") {
        continue;
      }
      const payload = checked.json as Record<string, unknown>;
      if (payload.fired !== true) continue;
      const event = await insertAlertEvent(db, identity.scope, rule.id, {
        ...payload,
        rule_name: rule.name,
      });
      fired.push({ rule, event, result: payload });
    }
    return json({ checked: rules.length, fired });
  }

  if (!rest) return json({ error: "Method not allowed." }, 405);
  const parts = rest.split("/");
  const first = decodeURIComponent(parts[0] || "");
  if (!first) return json({ error: "Not found." }, 404);

  if (request.method === "DELETE" && parts.length === 1) {
    await deleteAlertRule(db, identity.scope, first);
    return json({ deleted: first });
  }

  if (
    request.method === "POST" &&
    parts.length === 3 &&
    parts[0] === "events" &&
    parts[2] === "ack"
  ) {
    const eventId = decodeURIComponent(parts[1] || "");
    await acknowledgeAlertEvent(db, identity.scope, eventId);
    return json({ acknowledged: eventId });
  }

  return json({ error: "Method not allowed." }, 405);
}

async function handleVision(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.AI || !env.WORKSPACES_DB) {
    return json({ text: "Image reading is not configured on this server yet.", capped: true });
  }
  const identity = await identityFor(request, env);
  const ip = capKey(identity, clientIp(request));
  const caps = resolveVisionCaps(env);
  if (path === "/agent/vision/limits") {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    try {
      const allowance = await visionAllowance({
        db: env.WORKSPACES_DB,
        owner: identity.owner,
        ip,
        identityScope: identity.scope,
        caps,
      });
      return json({ allowance, owner: identity.owner });
    } catch {
      return json({ error: "Allowance unavailable." }, 503);
    }
  }
  if (path !== "/agent/vision") return json({ error: "Not found." }, 404);
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const question = typeof body?.question === "string" ? body.question : "";
  const mode = chatMode(typeof body?.mode === "string" ? body.mode : null);
  const result = await answerVision(
    {
      ai: env.AI,
      db: env.WORKSPACES_DB,
      owner: identity.owner,
      ip,
      identityScope: identity.scope,
      env,
      chatModels: resolveChatModels(env),
    },
    body?.image,
    question,
    mode,
  );
  let threadId: string | null = null;
  if (result.status === 200 && result.threadText) {
    try {
      const userLine = `[Image] ${question.replace(/\s+/g, " ").trim() || "Read this image"}`;
      const thread = await ensureThreadForTurn(
        env.WORKSPACES_DB,
        identity.scope,
        threadIdFrom(body),
        userLine,
      );
      threadId = thread.id;
      await appendMessage(env.WORKSPACES_DB, thread.id, "user", userLine);
      await appendMessage(env.WORKSPACES_DB, thread.id, "assistant", result.threadText);
    } catch {
      threadId = null;
    }
  }
  return json({ ...result.body, thread_id: threadId }, result.status);
}

async function handleTranscribe(request: Request, env: AgentEnv): Promise<Response> {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!env.AI || !env.WORKSPACES_DB) return json({ error: "Voice input isn't set up on this server." }, 503);
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > STT_MAX_BYTES + 1024) {
    return json({ error: "That recording is too long. Try a shorter question." }, 413);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  try {
    const result = await transcribeAudio(
      { ai: env.AI, db: env.WORKSPACES_DB, ip: clientIp(request), caps: resolveAiCaps(env) },
      bytes,
    );
    return json(result.body, result.status);
  } catch {
    return json({ error: "I couldn't hear that. Try again." }, 502);
  }
}

export async function handleAgent(
  request: Request,
  env: AgentEnv,
  ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  configureSearchProviders(env);
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { Allow: "GET, POST, PUT, DELETE, OPTIONS" },
    });
  }
  if (path === "/agent/memory" || path.startsWith("/agent/memory/")) {
    return handleMemory(request, env, path);
  }
  if (path === "/agent/files" || path.startsWith("/agent/files/")) {
    return handleFiles(request, env, path);
  }
  if (path === "/agent/images" || path.startsWith("/agent/images/")) {
    return handleImages(request, env, path);
  }
  if (path === "/agent/transcribe") return handleTranscribe(request, env);
  let body: Record<string, unknown> | null = null;
  if (request.method === "POST" || request.method === "PUT") {
    const text = await request.text();
    if (text) {
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return json({ text: "I could not read that request." }, 400);
      }
    }
  }
  if (path === "/agent/scenarios" || path.startsWith("/agent/scenarios/")) {
    return handleScenarios(request, env, path, body);
  }
  if (path === "/agent/reports" || path.startsWith("/agent/reports/")) {
    return handleReports(request, env, path, body);
  }
  if (path === "/agent/alerts" || path.startsWith("/agent/alerts/")) {
    return handleAlerts(request, env, path, body);
  }
  if (path === "/agent/vision" || path.startsWith("/agent/vision/")) {
    return handleVision(request, env, path, body);
  }
  if (path === "/agent/chats" || path.startsWith("/agent/chats/")) {
    return handleChats(request, env, path, body);
  }
  if (path === "/agent/projects" || path.startsWith("/agent/projects/")) {
    return handleProjects(request, env, path, body);
  }
  if (path === "/agent/instructions") {
    return handleInstructions(request, env, body);
  }
  if (path === "/agent/research" || path.startsWith("/agent/research/")) {
    return handleResearch(request, env, path, body);
  }
  if (path === "/agent/canvases" || path.startsWith("/agent/canvases/")) {
    return handleCanvases(request, env, path, body);
  }
  if (path.startsWith("/agent/reminders/")) {
    return handleReminders(request, env, path, body);
  }
  if (path === "/agent/dual/feedback") {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    return handleDualFeedback(request, env, body);
  }
  if (path === "/agent/guest/status") {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    if (!env.WORKSPACES_DB) return json({ signed_in: false, guest: { remaining: 0, limit: resolveGuestCaps(env).perDevice } });
    const identity = await identityFor(request, env);
    if (identity.signedIn) return json({ signed_in: true, guest: null });
    // Issue the device cookie here so the count survives the first message.
    const existing = guestCookieFrom(request);
    const token = existing ?? newGuestToken();
    const status = await guestStatus({ db: env.WORKSPACES_DB, request, ip: clientIp(request), caps: resolveGuestCaps(env), token });
    const response = json({ signed_in: false, guest: status });
    if (!existing) response.headers.set("Set-Cookie", guestCookieHeader(token));
    return response;
  }
  if (path === "/agent/dual/compare") {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    return handleDualCompare(request, env, body);
  }
  if (path === "/agent/dual/export") {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    return handleDualExport(request, env, body);
  }
  if (path === "/agent/dual/evaluate") {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    return handleDualEvaluate(request, env, body);
  }
  if (path === "/agent/dual/meters") {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    return handleDualMeters(body);
  }
  if (path === "/agent/dual/profiles") {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    return json({ hosts: [HOST_PROFILES.henad, HOST_PROFILES.cohost], modes: THINKING_MODES });
  }
  if (path === "/agent/dual/history" || path.startsWith("/agent/dual/history/")) {
    return handleDualHistory(request, env, path, body);
  }
  if (path === "/agent/memory-sharing") {
    return handleMemorySharing(request, env, body);
  }
  if (path === "/agent/chat") {
    if (request.method !== "POST" && request.method !== "GET") {
      return json({ error: "Method not allowed." }, 405);
    }
    const identity = env.WORKSPACES_DB ? await identityFor(request, env) : null;
    const isGuest = Boolean(identity && !identity.signedIn);
    const guestBox: { decision?: GuestDecision } = {};
    const response = await answerAgentChat(
      request,
      env,
      questionFrom(url, body),
      modeFrom(url, body),
      historyFrom(body),
      threadIdFrom(body),
      ctx?.waitUntil?.bind(ctx),
      fileIdsFrom(body),
      typeof body?.tz === "string" ? body.tz : null,
      hostChoiceFrom(body?.host ?? url.searchParams.get("host")),
      body?.talk === true,
      body?.stream === true,
      presetFrom(body?.dual_preset ?? body?.dual)?.base ?? dualModeFrom(body?.dual),
      body?.dual_rounds ?? null,
      presetFrom(body?.dual_preset ?? body?.dual),
      isGuest,
      guestBox,
      replyModeFrom(url, body),
      projectIdFrom(body),
      body?.web_search === true,
      labFrom(body?.dual_lab),
      investigationEvidenceFrom(body?.investigation),
    );
    if (!isGuest || !guestBox.decision) return response;
    const headers = new Headers(response.headers);
    if (guestBox.decision.setCookie) headers.set("Set-Cookie", guestCookieHeader(guestBox.decision.token));
    headers.set("X-Henad-Guest-Remaining", String(guestBox.decision.ok ? guestBox.decision.remaining : 0));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  return json({ error: "Not found." }, 404);
}


/** "Which landed?" vote for a Dual Thinking run: henad, cohost (Nous), synthesis or neither. */
async function handleDualFeedback(
  request: Request,
  env: AgentEnv,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Not configured." }, 503);
  const conversationId = typeof body?.conversation_id === "string" ? body.conversation_id.trim().slice(0, 64) : "";
  const pick = feedbackPickFrom(body?.pick);
  if (!conversationId || !pick) return json({ error: "conversation_id and pick are required." }, 400);
  const identity = await identityFor(request, env);
  try {
    const saved = await saveDualFeedback(env.WORKSPACES_DB, conversationId, identity.scope, pick);
    if (!saved) return json({ error: "Not found." }, 404);
    return json({ ok: true, pick });
  } catch {
    return json({ error: "Could not save that right now." }, 500);
  }
}

function compareFromBody(raw: unknown): CompareResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const text = (value: unknown, max = 260) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const agree = (Array.isArray(row.agree) ? row.agree : []).map((item) => text(item)).filter(Boolean).slice(0, 5);
  const diverge = (Array.isArray(row.diverge) ? row.diverge : [])
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const itemRow = item as Record<string, unknown>;
      const point = text(itemRow.point, 200);
      if (!point) return null;
      return { point, henad: text(itemRow.henad), nous: text(itemRow.nous) };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .slice(0, 4);
  return agree.length || diverge.length ? { agree, diverge } : null;
}

/**
 * Compare both answers: one cheap text call, only when opened, then cached
 * per account in D1. No voice. Never declares a winner.
 */
async function handleDualCompare(
  request: Request,
  env: AgentEnv,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB || !env.AI) return json({ error: "Compare is not configured." }, 503);
  const input = normalizeCompareInput(body);
  if (!input) return json({ error: "question, henad and nous are required." }, 400);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Create a free account to compare both answers. Text chat is free (account required)." }, 401);
  }
  const db = env.WORKSPACES_DB;
  const key = await compareCacheKey(identity.scope, input);
  try {
    const cached = await readCachedCompare(db, key);
    if (cached) return json({ compare: cached, cached: true });
  } catch {
    // Cache is an optimisation; a missing table must not block the comparison.
  }
  const aIsHenad = Math.random() < 0.5;
  let compare: CompareResult | null = null;
  try {
    const lite = resolveLiteModels(env);
    const call = await callDualModel(
      env.AI,
      lite,
      COMPARE_SYSTEM,
      compareBrief({ question: input.question, a: aIsHenad ? input.henad : input.nous, b: aIsHenad ? input.nous : input.henad }),
      420,
    );
    await recordDualNeurons({
      db,
      owner: identity.owner || identity.ownerAccount,
      capKey: capKey(identity, clientIp(request)),
      neurons: call.neurons,
      direct: true,
    });
    compare = parseCompare(call.text, aIsHenad ? "henad" : "cohost", input.question);
  } catch {
    compare = null;
  }
  if (!compare) compare = fallbackCompare(input.henad, input.nous);
  try {
    await writeCachedCompare(db, key, identity.scope, compare);
  } catch {
    // Best-effort cache write.
  }
  return json({ compare, cached: false });
}

/**
 * Export a Debate/Synthesis as a polished report (Henad Plus perk).
 * Free accounts get a friendly 402 upsell; Plus accounts get Markdown plus
 * a public share link (`/app?report=<id>`, backed by the reports store).
 */
async function handleDualExport(
  request: Request,
  env: AgentEnv,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Export is not configured." }, 503);
  const input = normalizeCompareInput(body);
  if (!input) return json({ error: "question, henad and nous are required." }, 400);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Create a free account first — then Henad Plus can export this as a report.", upsell: true }, 401);
  }
  const plus = await isPlusUser(env.WORKSPACES_DB, identity.userId, identity.owner || identity.ownerAccount).catch(() => false);
  if (!plus) {
    return json(
      {
        error: "Exporting a polished report is a Henad Plus perk. Your chat stays free — Plus ($9/month, 60,000 voice characters a month) or Pro ($19/month, 150,000) adds voice and report exports.",
        upsell: true,
        plan: { name: "Henad Plus", price_usd: 9 },
        plans: [
          { id: "plus", name: "Henad Plus", price_usd: 9, monthly_chars: 60000 },
          { id: "pro", name: "Henad Pro", price_usd: 19, monthly_chars: 150000 },
        ],
      },
      402,
    );
  }
  const createdAt = new Date().toISOString();
  const reportInput = { ...input, compare: compareFromBody(body?.compare), createdAt };
  const markdown = buildReportMarkdown(reportInput);
  const snapshot = reportSnapshot(reportInput, markdown);
  const created = await createReport(env.WORKSPACES_DB, identity.scope, {
    series: "dual-report",
    title: input.question,
    snapshot,
  });
  if (!created.ok) return json({ error: created.error }, 400);
  return json({
    markdown,
    report: {
      id: created.report.id,
      title: created.report.title,
      created_at: created.report.created_at,
      share_path: `/agent/reports/${created.report.id}`,
      share_url: `/app?report=${created.report.id}`,
    },
  });
}


/** Projects: folders for chats with their own instructions and text files. */
async function handleProjects(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Projects are not configured." }, 503);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) return json({ error: "Create a free account to use projects.", signup_required: true }, 401);
  const db = env.WORKSPACES_DB;
  const scope = identity.scope;
  const parts = path.replace(/^\/agent\/projects\/?/, "").split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  try {
    if (!parts.length) {
      if (request.method === "GET") return json({ projects: await listProjects(db, scope) });
      if (request.method === "POST") {
        const created = await createProject(db, scope, { name: body?.name, instructions: body?.instructions });
        return created.ok ? json({ project: created.project }, 201) : json({ error: created.error }, created.status);
      }
      return json({ error: "Method not allowed." }, 405);
    }
    const projectId = parts[0];
    if (parts.length === 1) {
      if (request.method === "GET") {
        const project = await getProject(db, scope, projectId);
        if (!project) return json({ error: "Not found." }, 404);
        const [files, threads] = await Promise.all([
          listProjectFiles(db, scope, projectId),
          listThreadsWithProjects(db, scope, projectId, 100),
        ]);
        return json({ project, files, threads });
      }
      if (request.method === "PUT" || request.method === "PATCH") {
        const updated = await updateProject(db, scope, projectId, { name: body?.name, instructions: body?.instructions });
        return updated.ok ? json({ project: updated.project }) : json({ error: updated.error }, updated.status);
      }
      if (request.method === "DELETE") {
        const removed = await deleteProject(db, scope, projectId);
        return removed ? json({ deleted: projectId }) : json({ error: "Not found." }, 404);
      }
      return json({ error: "Method not allowed." }, 405);
    }
    if (parts[1] === "files") {
      if (parts.length === 2 && request.method === "GET") {
        if (!(await getProject(db, scope, projectId))) return json({ error: "Not found." }, 404);
        return json({ files: await listProjectFiles(db, scope, projectId) });
      }
      if (parts.length === 2 && request.method === "POST") {
        const added = await addProjectFile(db, scope, projectId, { name: body?.name, content: body?.content });
        return added.ok ? json({ file: added.file }, 201) : json({ error: added.error }, added.status);
      }
      if (parts.length === 3 && request.method === "DELETE") {
        const removed = await deleteProjectFile(db, scope, projectId, parts[2]);
        return removed ? json({ deleted: parts[2] }) : json({ error: "Not found." }, 404);
      }
    }
    return json({ error: "Not found." }, 404);
  } catch {
    return json({ error: "Projects are unavailable right now. Try again in a moment." }, 500);
  }
}

/** Custom instructions: what Henad and Nous should know about you and how to reply. */
async function handleInstructions(
  request: Request,
  env: AgentEnv,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Not configured." }, 503);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    if (request.method === "GET") return json({ signed_in: false, instructions: null });
    return json({ error: "Create a free account to save custom instructions.", signup_required: true }, 401);
  }
  const db = env.WORKSPACES_DB;
  try {
    if (request.method === "GET") return json({ signed_in: true, instructions: await getInstructions(db, identity.scope) });
    if (request.method === "PUT" || request.method === "POST") {
      const saved = await saveInstructions(db, identity.scope, {
        about: body?.about,
        style: body?.style,
        enabled: body?.enabled,
      });
      return json({ signed_in: true, instructions: saved });
    }
    if (request.method === "DELETE") {
      await clearInstructions(db, identity.scope);
      return json({ cleared: true });
    }
    return json({ error: "Method not allowed." }, 405);
  } catch {
    return json({ error: "Custom instructions are unavailable right now." }, 500);
  }
}


/** Deep research: multi-step web search -> structured cited report (per plan limits). */
async function handleResearch(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Deep research isn't configured." }, 503);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Deep research needs a free account. Create one to try it — text chat stays free.", signup_required: true }, 401);
  }
  const db = env.WORKSPACES_DB;
  const tier = await planTierFor(db, identity.userId, identity.owner);
  const rest = path.replace(/^\/agent\/research\/?/, "");
  if (rest === "limits" && request.method === "GET") {
    return json({ allowance: await researchAllowance(db, identity.scope, tier), plan_name: planLabel(tier) });
  }
  if (!rest && request.method === "GET") {
    try {
      return json({ reports: await listResearch(db, identity.scope) });
    } catch {
      return json({ reports: [] });
    }
  }
  if (!rest && request.method === "POST") {
    if (!env.AI) return json({ error: "Deep research isn't available right now." }, 503);
    const question = typeof body?.question === "string" ? body.question : "";
    const result = await runResearch(
      {
        ai: env.AI as AiLike,
        db,
        scope: identity.scope,
        userId: identity.userId,
        tier,
        capKey: capKey(identity, clientIp(request)),
        env,
      },
      question,
    );
    if (!result.ok) return json({ error: result.error, capped: Boolean(result.capped) }, result.status);
    // Keep it in chat history too, so it is searchable and reopenable.
    let threadId: string | null = null;
    try {
      const requested = threadIdFrom(body);
      const thread = await ensureThreadForTurn(db, identity.scope, requested, "Research: " + result.report.question);
      threadId = thread.id;
      const projectId = projectIdFrom(body);
      if (projectId && thread.id !== requested) await assignThreadToProject(db, identity.scope, thread.id, projectId);
      await appendMessage(db, thread.id, "user", "Deep research: " + result.report.question);
      const summary = result.report.markdown.length > 3_800
        ? result.report.markdown.slice(0, 3_700) + "\n\n…(full report: [[research:" + result.report.id + "]])"
        : result.report.markdown + "\n[[research:" + result.report.id + "]]";
      await appendMessage(db, thread.id, "assistant", summary);
    } catch {
      threadId = null;
    }
    return json({
      report: result.report,
      steps: result.steps,
      thread_id: threadId,
      allowance: await researchAllowance(db, identity.scope, tier),
    });
  }
  const id = decodeURIComponent(rest.split("/")[0] || "");
  if (request.method === "GET") {
    const report = await getResearch(db, identity.scope, id);
    return report ? json({ report }) : json({ error: "Not found." }, 404);
  }
  if (request.method === "DELETE") {
    return (await deleteResearch(db, identity.scope, id)) ? json({ deleted: id }) : json({ error: "Not found." }, 404);
  }
  return json({ error: "Method not allowed." }, 405);
}


async function handleCanvases(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Canvas isn't configured." }, 503);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Saving canvases needs a free account. Create one to keep your work — text chat stays free.", signup_required: true }, 401);
  }
  const db = env.WORKSPACES_DB;
  const scope = identity.scope;
  const rest = path.replace(/^\/agent\/canvases\/?/, "");
  const parts = rest ? rest.split("/") : [];
  const input = (body || {}) as Record<string, unknown>;
  try {
    if (!parts.length) {
      if (request.method === "GET") return json({ canvases: await listCanvases(db, scope) });
      if (request.method === "POST") {
        const created = await createCanvas(db, scope, input);
        return created.ok ? json({ canvas: created.value }, 201) : json({ error: created.error }, created.status);
      }
      return json({ error: "Method not allowed." }, 405);
    }
    if (parts[0] === "limits" && parts.length === 1 && request.method === "GET") {
      const tier = await planTierFor(db, identity.userId, identity.owner);
      return json({ allowance: await canvasAllowance(db, scope, tier), plan_name: planLabel(tier) });
    }
    const id = parts[0];
    if (!validCanvasId(id)) return json({ error: "Not found." }, 404);
    if (parts.length === 1) {
      if (request.method === "GET") {
        const canvas = await getCanvas(db, scope, id);
        return canvas ? json({ canvas, versions: await listVersions(db, scope, id) }) : json({ error: "Not found." }, 404);
      }
      if (request.method === "PUT" || request.method === "PATCH") {
        const saved = await updateCanvas(db, scope, id, {
          title: input.title,
          kind: input.kind,
          language: input.language,
          content: input.content,
        });
        return saved.ok ? json({ canvas: saved.value }) : json({ error: saved.error }, saved.status);
      }
      if (request.method === "DELETE") {
        return (await deleteCanvas(db, scope, id)) ? json({ deleted: id }) : json({ error: "Not found." }, 404);
      }
      return json({ error: "Method not allowed." }, 405);
    }
    if (parts[1] === "versions" && parts.length === 3 && request.method === "GET") {
      const content = await getVersion(db, scope, id, Number(parts[2]));
      return content === null ? json({ error: "Not found." }, 404) : json({ content });
    }
    if (parts[1] === "restore" && parts.length === 2 && request.method === "POST") {
      const restored = await restoreVersion(db, scope, id, Number(input.version_id));
      return restored.ok ? json({ canvas: restored.value, versions: await listVersions(db, scope, id) }) : json({ error: restored.error }, restored.status);
    }
    if (parts[1] === "revise" && parts.length === 2 && request.method === "POST") {
      if (!env.AI) return json({ error: "Canvas revisions aren't available right now." }, 503);
      const tier = await planTierFor(db, identity.userId, identity.owner);
      const revised = await reviseCanvas(
        { ai: env.AI as AiLike, db, scope, tier, capKey: capKey(identity, clientIp(request)), env },
        id,
        { instruction: input.instruction, selection: input.selection, host: input.host },
      );
      if (!revised.ok) return json({ error: revised.error, capped: Boolean(revised.capped) }, revised.status);
      return json({
        canvas: revised.value.canvas,
        host: revised.value.host,
        partial: revised.value.partial,
        versions: await listVersions(db, scope, id),
        allowance: await canvasAllowance(db, scope, tier),
      });
    }
    return json({ error: "Not found." }, 404);
  } catch {
    return json({ error: "Canvas hit a snag. Try again in a moment." }, 500);
  }
}


/* ---------------------------------------------------- Dual Thinking Phase 3 */

/** Confidence + uncertainty meters for two answers. Public, no model call. */
function handleDualMeters(body: Record<string, unknown> | null): Response {
  const input = normalizeEvaluateInput(body);
  if (!input) return json({ error: "question, henad and nous are required." }, 400);
  return json({
    henad: answerMeters(input.henad, input.henadSources, input.henadStated),
    nous: answerMeters(input.nous, input.nousSources, input.nousStated),
    note: "Levels come from each answer's own wording, stated confidence and sources. They are a reading aid, not a score, and never a winner.",
  });
}

/**
 * Third Opinion: a separate evaluator reviews both answers' reasoning,
 * assumptions and evidence. One cheap text call per distinct pair (cached
 * per account). No winner, ever: the person decides.
 */
async function handleDualEvaluate(
  request: Request,
  env: AgentEnv,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Third Opinion is not configured." }, 503);
  const input = normalizeEvaluateInput(body);
  if (!input) return json({ error: "question, henad and nous are required." }, 400);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Third Opinion needs a free account. Text chat is free (account required).", signup_required: true }, 401);
  }
  const db = env.WORKSPACES_DB;
  const meters = {
    henad: answerMeters(input.henad, input.henadSources, input.henadStated),
    nous: answerMeters(input.nous, input.nousSources, input.nousStated),
  };
  const key = await evaluateCacheKey(identity.scope, input);
  try {
    const cached = await readCachedOpinion(db, key);
    if (cached) return json({ opinion: cached, meters, cached: true });
  } catch {
    // Cache is an optimisation only.
  }
  let opinion: ThirdOpinion | null = null;
  const owner = identity.owner || identity.ownerAccount;
  if (env.AI) {
    try {
      const room = await dualRoomFor({ db, owner, caps: resolveAiCaps(env), neurons: 300 });
      if (room) {
        const aIsHenad = Math.random() < 0.5;
        const call = await callDualModel(
          env.AI,
          resolveLiteModels(env),
          EVALUATOR_SYSTEM,
          evaluatorBrief({
            question: input.question,
            a: aIsHenad ? input.henad : input.nous,
            b: aIsHenad ? input.nous : input.henad,
            aSources: aIsHenad ? input.henadSources : input.nousSources,
            bSources: aIsHenad ? input.nousSources : input.henadSources,
          }),
          700,
        );
        await recordDualNeurons({ db, owner, capKey: capKey(identity, clientIp(request)), neurons: call.neurons, direct: true });
        opinion = parseThirdOpinion(call.text, aIsHenad ? "henad" : "cohost", input);
      }
    } catch {
      opinion = null;
    }
  }
  if (!opinion) {
    // Signals-only review: honest about being a count, never cached so a
    // later try can still get the full read.
    return json({ opinion: signalsOpinion(input), meters, cached: false, partial: true });
  }
  try {
    await writeCachedOpinion(db, key, identity.scope, opinion);
  } catch {
    // Best-effort cache write.
  }
  return json({ opinion, meters, cached: false });
}

/** History of disagreements and how the person resolved them (signed-in only). */
async function handleDualHistory(
  request: Request,
  env: AgentEnv,
  path: string,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "History isn't configured." }, 503);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Saving disagreements needs a free account. Text chat is free (account required).", signup_required: true }, 401);
  }
  const db = env.WORKSPACES_DB;
  const scope = identity.scope;
  const rest = path.replace(/^\/agent\/dual\/history\/?/, "");
  try {
    if (!rest) {
      if (request.method === "GET") {
        const status = new URL(request.url).searchParams.get("status");
        const items = await listDisagreements(db, scope, status);
        const all = status ? await listDisagreements(db, scope, null) : items;
        return json({ items, summary: historySummary(all) });
      }
      if (request.method === "POST") {
        const saved = await saveDisagreement(db, scope, body || {});
        return saved.ok ? json({ item: saved.value }, 201) : json({ error: saved.error }, saved.status);
      }
      return json({ error: "Method not allowed." }, 405);
    }
    if (!validDisagreementId(rest)) return json({ error: "Not found." }, 404);
    if (request.method === "GET") {
      const item = await getDisagreement(db, scope, rest);
      return item ? json({ item }) : json({ error: "Not found." }, 404);
    }
    if (request.method === "PUT" || request.method === "PATCH") {
      const saved = await resolveDisagreement(db, scope, rest, body || {});
      return saved.ok ? json({ item: saved.value }) : json({ error: saved.error }, saved.status);
    }
    if (request.method === "DELETE") {
      return (await deleteDisagreement(db, scope, rest)) ? json({ deleted: rest }) : json({ error: "Not found." }, 404);
    }
    return json({ error: "Method not allowed." }, 405);
  } catch {
    return json({ error: "History hit a snag. Try again in a moment." }, 500);
  }
}

/** What Henad remembers, what Nous remembers, and what both share. */
async function handleMemorySharing(
  request: Request,
  env: AgentEnv,
  body: Record<string, unknown> | null,
): Promise<Response> {
  if (!env.WORKSPACES_DB) return json({ error: "Memory isn't configured." }, 503);
  const identity = await identityFor(request, env);
  if (!identity.signedIn) {
    return json({ error: "Memory controls need a free account. Text chat is free (account required).", signup_required: true }, 401);
  }
  const db = env.WORKSPACES_DB;
  const view = async () => {
    const [facts, sharing, enabled] = await Promise.all([
      listMemory(db, identity.scope),
      readSharing(db, identity.scope),
      memoryEnabled(db, identity.scope),
    ]);
    return {
      enabled,
      default: sharing.default,
      options: VISIBILITIES,
      facts: facts.map((fact) => ({ key: fact.key, value: fact.value, visibility: visibilityFor(sharing, fact.key) })),
    };
  };
  try {
    if (request.method === "GET") return json(await view());
    if (request.method === "PUT" || request.method === "POST") {
      const saved = await writeSharing(db, identity.scope, { default: body?.default, facts: body?.facts });
      if (!saved.ok) return json({ error: saved.error }, 400);
      return json(await view());
    }
    return json({ error: "Method not allowed." }, 405);
  } catch {
    return json({ error: "Memory controls hit a snag. Try again in a moment." }, 500);
  }
}

