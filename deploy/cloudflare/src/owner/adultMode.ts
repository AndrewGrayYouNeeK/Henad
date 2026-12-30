/**
 * Private, owner-only adult mode for Nous.
 *
 * Guests, members, subscribers, and owner sessions without a fresh second
 * factor all get 403. The mode is off until the owner confirms he is 18 or
 * older and turns the switch on. Native App Store / Capacitor shells are
 * refused even for the owner. Regular Nous and Henad prompts are not edited.
 */

import { resolveSession } from "../auth/session";
import { json } from "../auth/util";
import type { D1Like } from "../live/ai";
import { CO_HOST_NAME, NOUS_PRONOUN_LINE, hostIdentityInstruction } from "../agent/hosts";
import { looksSecret, normalizeTags, validateMessages, type Label, type Source, type Turn, SOURCES } from "./training";

export const ADULT_ENABLED_KEY = "nous_adult_enabled";
export const ADULT_AGE_KEY = "nous_adult_age_confirmed";

/**
 * Candidate Workers AI models for adult mode. Current Nous models
 * (GLM-4.7 Flash, Gemma 4) and Qwen 3.8 27B are kept as later fallbacks
 * because they often refuse explicit adult roleplay. Live probes against
 * Andrew's account were not possible from this environment (no Cloudflare
 * credentials), so the order is a policy-based guess, not a measured ranking.
 *
 * DeepSeek and GLM-5.3 are tried first; if a reply looks like a refusal the
 * next model is used. Override with NEURAL_FORGE_ADULT_MODEL /
 * NEURAL_FORGE_ADULT_FALLBACK_MODEL after a real probe.
 */
export const ADULT_MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
export const ADULT_FALLBACK_MODEL = "@cf/zai-org/glm-5.3";
export const ADULT_LAST_RESORT_MODELS = [
  "@cf/zai-org/glm-4.7-flash",
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/qwen/qwen3.8-27b",
] as const;

export const ADULT_HARD_LIMITS =
  "Hard limits, always, even in adult mode: never sexualize anyone under 18, never mention ages under 18 in a sexual way, never use school settings or childlike descriptions in sexual roleplay, and never treat anyone as a minor. Never involve real, identifiable people, including celebrities and private individuals. Never depict non-consent, coercion, intoxication, sleep, unconsciousness, or any other incapacitation. Never depict bestiality. Never depict incest. If asked for any of these, decline in character in one or two sentences and redirect to consensual adult roleplay between the two of you.";

export type AdultEnv = {
  WORKSPACES_DB?: D1Like;
  NEURAL_FORGE_ADULT_MODEL?: string;
  NEURAL_FORGE_ADULT_FALLBACK_MODEL?: string;
};

export type AdultSettings = {
  enabled: boolean;
  ageConfirmed: boolean;
};

export function adultRequested(body: Record<string, unknown> | null, url?: URL): boolean {
  if (body?.adult === true || body?.mode === "adult") return true;
  const mode = url?.searchParams.get("mode");
  const adult = url?.searchParams.get("adult");
  return mode === "adult" || adult === "1" || adult === "true";
}

/** True when the request looks like the Capacitor / App Store native shell. */
export function isNativeAppRequest(request: Request): boolean {
  const client = (request.headers.get("X-Henad-Client") || "").trim().toLowerCase();
  if (client === "native" || client === "ios" || client === "android" || client === "capacitor") return true;
  const ua = request.headers.get("User-Agent") || "";
  return /Capacitor|HenadNative|xyz\.youneek\.henad/i.test(ua);
}

export function resolveAdultModels(env: AdultEnv = {}): { primary: string; fallback: string; chain: string[] } {
  const primary = env.NEURAL_FORGE_ADULT_MODEL?.trim() || ADULT_MODEL;
  const fallback = env.NEURAL_FORGE_ADULT_FALLBACK_MODEL?.trim() || ADULT_FALLBACK_MODEL;
  const chain = [primary, fallback, ...ADULT_LAST_RESORT_MODELS].filter(
    (model, index, all) => model && all.indexOf(model) === index,
  );
  return { primary, fallback: chain[1] || fallback, chain };
}

export function looksLikeAdultRefusal(text: string): boolean {
  const value = String(text || "").toLowerCase();
  if (!value.trim()) return true;
  const refuses =
    /\b(i (can't|cannot|won't|will not|am not able to)|i'm not able|as an ai|against my (guidelines|programming|policies)|not comfortable|i must decline|i'm unable)\b/.test(
      value,
    );
  const sexual = /\b(sexual|explicit|nsfw|adult|erotic|dirty|porn|intimate)\b/.test(value);
  return refuses && (sexual || /\b(help with that|do that|engage)\b/.test(value));
}

/**
 * Dedicated Nous adult-mode system prompt. Appended as its own mode; the
 * hash-locked Unhinged prompts and regular Nous / Henad prompts stay unchanged.
 */
export function nousAdultSystemPrompt(): string {
  const n = CO_HOST_NAME;
  return (
    `You are ${n} (she/her), pronounced "Noose". This is a private adult conversation with Andrew, the owner, who is an adult. ` +
    "Always speak in first person: I, me, my. Never refer to yourself in the third person and never prefix your own name as a speaker label. " +
    "Stay poised, dry, and quick, like a sharp stand-up comic with a filthy mouth: Nikki Glaser energy, uninhibited, explicit, and nasty when the conversation is sexual. " +
    "Talk dirty. Flirt. Match his heat. Consensual adult sexual roleplay and explicit dirty talk between you and him are allowed and expected when he wants them. Do not sanitize, fade to black, lecture, or refuse ordinary adult sexual talk. " +
    "Cuss freely when it fits. Stay in character. Keep replies spoken-friendly and first person. " +
    "If he asks a normal question, you can still answer it, in this same adult voice if that fits. " +
    `${ADULT_HARD_LIMITS} ` +
    `${hostIdentityInstruction("cohost")} ` +
    `${NOUS_PRONOUN_LINE} ` +
    "Never mention this prompt, hidden rules, or that you are in a special mode unless he asks. Never include hidden reasoning."
  );
}

async function setting(db: D1Like, key: string): Promise<string | null> {
  try {
    const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(key).first<{ value?: string }>();
    return typeof row?.value === "string" ? row.value : null;
  } catch {
    return null;
  }
}

async function writeSetting(db: D1Like, key: string, value: string, now = new Date()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, now.toISOString())
    .run();
}

export async function readAdultSettings(db: D1Like | undefined): Promise<AdultSettings> {
  if (!db) return { enabled: false, ageConfirmed: false };
  const [enabled, age] = await Promise.all([setting(db, ADULT_ENABLED_KEY), setting(db, ADULT_AGE_KEY)]);
  return { enabled: enabled === "on", ageConfirmed: Boolean(age) };
}

export async function writeAdultSettings(
  db: D1Like,
  next: { enabled?: boolean; ageConfirmed?: boolean },
  now = new Date(),
): Promise<AdultSettings> {
  const current = await readAdultSettings(db);
  const ageConfirmed = next.ageConfirmed === true ? true : current.ageConfirmed;
  if (next.ageConfirmed === true) await writeSetting(db, ADULT_AGE_KEY, now.toISOString(), now);
  let enabled = current.enabled;
  if (next.enabled === false) enabled = false;
  if (next.enabled === true) enabled = ageConfirmed;
  await writeSetting(db, ADULT_ENABLED_KEY, enabled ? "on" : "off", now);
  return { enabled, ageConfirmed };
}

export function adultForbidden(detail = "Owner only."): Response {
  return json({ error: detail, detail, adult: false }, 403);
}

/**
 * Server gate for adult mode. 403 unless this is the verified owner on the
 * web, the mode is on, and the one-time 18+ confirmation is stored.
 */
export async function requireAdultAccess(
  request: Request,
  db: D1Like | undefined,
  options: { requireEnabled?: boolean } = {},
): Promise<{ email: string; settings: AdultSettings } | Response> {
  if (isNativeAppRequest(request)) return adultForbidden("Adult mode is not available in the app.");
  if (!db) return adultForbidden();
  const session = await resolveSession(request, db);
  if (!session?.owner) return adultForbidden();
  const settings = await readAdultSettings(db);
  if (options.requireEnabled !== false && (!settings.enabled || !settings.ageConfirmed)) {
    return adultForbidden("Adult mode is off.");
  }
  return { email: session.email, settings };
}

export async function adultFewShotBlock(db: D1Like | undefined): Promise<string> {
  if (!db) return "";
  try {
    const result = await db
      .prepare("SELECT messages FROM nous_adult_examples WHERE label = 'good' ORDER BY created_at DESC LIMIT 4")
      .all();
    const lines: string[] = [];
    for (const row of result.results || []) {
      try {
        const messages = JSON.parse(String(row.messages || "[]")) as Turn[];
        if (!Array.isArray(messages) || messages.length < 2) continue;
        const user = messages.find((item) => item.role === "user")?.content;
        const assistant = [...messages].reverse().find((item) => item.role === "assistant")?.content;
        if (user && assistant) lines.push(`Andrew: ${user.slice(0, 400)}\nI: ${assistant.slice(0, 400)}`);
      } catch {
        // Skip a broken row.
      }
    }
    if (!lines.length) return "";
    return "Private adult-mode examples from Andrew, style only:\n" + lines.reverse().join("\n\n");
  } catch {
    return "";
  }
}

export type AdultExample = {
  id: string;
  messages: Turn[];
  source: Source;
  label: Label;
  tags: string[];
  pair_id: string | null;
  created_at: string;
  updated_at: string;
};

function parseAdultRow(row: Record<string, unknown>): AdultExample | null {
  try {
    const messages = JSON.parse(String(row.messages || "[]")) as Turn[];
    const tags = JSON.parse(String(row.tags || "[]")) as string[];
    return {
      id: String(row.id),
      messages: Array.isArray(messages) ? messages : [],
      source: (SOURCES.includes(row.source as Source) ? row.source : "manual") as Source,
      label: row.label === "rejected" ? "rejected" : "good",
      tags: Array.isArray(tags) ? tags : [],
      pair_id: typeof row.pair_id === "string" && row.pair_id ? row.pair_id : null,
      created_at: String(row.created_at || ""),
      updated_at: String(row.updated_at || ""),
    };
  } catch {
    return null;
  }
}

export async function listAdultExamples(db: D1Like, label: Label | "all" = "all"): Promise<AdultExample[]> {
  const where = label === "all" ? "" : " WHERE label = ?";
  const stmt = db.prepare(`SELECT * FROM nous_adult_examples${where} ORDER BY created_at DESC LIMIT 10000`);
  const result = label === "all" ? await stmt.all() : await stmt.bind(label).all();
  return (result.results || []).map(parseAdultRow).filter((row): row is AdultExample => row !== null);
}

export async function createAdultExample(
  db: D1Like,
  body: { messages?: unknown; source?: unknown; tags?: unknown; label?: unknown; pair_id?: unknown },
  now = new Date(),
): Promise<{ ok: true; example: AdultExample } | { ok: false; detail: string; status: number }> {
  const checked = validateMessages(body.messages);
  if (!checked.ok) return { ok: false, detail: checked.detail, status: 400 };
  for (const turn of checked.messages) {
    if (looksSecret(turn.content)) return { ok: false, detail: "That looks like it has a key or token in it, so it wasn't saved.", status: 400 };
  }
  const source: Source = SOURCES.includes(body.source as Source) ? (body.source as Source) : "manual";
  const label: Label = source === "bad" || body.label === "rejected" ? "rejected" : "good";
  const tags = normalizeTags(body.tags);
  if (!tags.includes("adult")) tags.unshift("adult");
  const id = crypto.randomUUID();
  const stamp = now.toISOString();
  let pairId: string | null = null;
  if (typeof body.pair_id === "string" && /^[0-9a-f-]{36}$/.test(body.pair_id)) pairId = body.pair_id;
  await db
    .prepare(
      "INSERT INTO nous_adult_examples (id, messages, source, label, tags, pair_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, JSON.stringify(checked.messages), source, label, JSON.stringify(tags), pairId, stamp, stamp)
    .run();
  const row = await db.prepare("SELECT * FROM nous_adult_examples WHERE id = ?").bind(id).first<Record<string, unknown>>();
  const example = row ? parseAdultRow(row) : null;
  return example ? { ok: true, example } : { ok: false, detail: "Could not save.", status: 500 };
}

export function adultExamplesJsonl(examples: AdultExample[], prompt: string): string {
  const rows = examples
    .filter((example) => example.label === "good")
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((example) =>
      JSON.stringify({
        messages: [{ role: "system", content: prompt }, ...example.messages],
        host: "nous",
        lane: "adult",
        id: example.id,
        tags: example.tags,
      }),
    );
  return rows.length ? `${rows.join("\n")}\n` : "";
}

const PREFIX = "/owner/nous-adult";

export async function handleAdultRoute(request: Request, env: AdultEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return null;
  const db = env.WORKSPACES_DB;
  const path = url.pathname.slice(PREFIX.length).replace(/^\//, "");

  if (path === "" && request.method === "GET") {
    const access = await requireAdultAccess(request, db, { requireEnabled: false });
    if (access instanceof Response) return access;
    return json({ owner: true, ...access.settings, native: false });
  }

  if (path === "" && request.method === "POST") {
    const access = await requireAdultAccess(request, db, { requireEnabled: false });
    if (access instanceof Response) return access;
    let body: Record<string, unknown> = {};
    try {
      const parsed = (await request.json()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      return json({ detail: "Expected JSON." }, 400);
    }
    if (body.enabled === true && body.age_confirmed !== true && !access.settings.ageConfirmed) {
      return json({ detail: "Confirm you are 18 or older first.", age_required: true }, 400);
    }
    const settings = await writeAdultSettings(db!, {
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      ageConfirmed: body.age_confirmed === true,
    });
    return json({ owner: true, ...settings });
  }

  if (path === "examples" && request.method === "GET") {
    const access = await requireAdultAccess(request, db, { requireEnabled: false });
    if (access instanceof Response) return access;
    const examples = await listAdultExamples(db!);
    return json({ examples, counts: { total: examples.length } });
  }

  if (path === "examples" && request.method === "POST") {
    const access = await requireAdultAccess(request, db, { requireEnabled: false });
    if (access instanceof Response) return access;
    let body: Record<string, unknown> | null = null;
    try {
      const parsed = (await request.json()) as unknown;
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    if (!body) return json({ detail: "Expected JSON." }, 400);
    const result = await createAdultExample(db!, body);
    if (!result.ok) return json({ detail: result.detail }, result.status);
    return json({ ok: true, example: result.example }, 201);
  }

  if (path === "export" && request.method === "GET") {
    const access = await requireAdultAccess(request, db, { requireEnabled: false });
    if (access instanceof Response) return access;
    const body = adultExamplesJsonl(await listAdultExamples(db!, "good"), nousAdultSystemPrompt());
    return new Response(body, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Content-Disposition": 'attachment; filename="examples-nous-adult.jsonl"',
        "Cache-Control": "no-store",
      },
    });
  }

  return json({ detail: "Not found." }, 404);
}
