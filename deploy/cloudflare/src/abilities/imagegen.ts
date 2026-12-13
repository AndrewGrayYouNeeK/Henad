/**
 * Making images from chat ("draw a fox in a spacesuit").
 *
 * Model: Workers AI `@cf/black-forest-labs/flux-1-schnell`, 4 steps, 1024x1024:
 * 4 tiles x 4.8 + 4 steps x 9.6 = about 58 neurons (~$0.0006) per image.
 * Each image reserves neurons in the shared 25,000/day safety cap, so the
 * monthly ceiling does not move.
 *
 * Caps per plan (daily / monthly): Free 5 / 40, Henad Plus 20 / 300,
 * Henad Pro 50 / 800, owner 30/day. Free accounts also share a 100/day pool
 * (worst case ~5,800 neurons/day). Every image still reserves neurons in the
 * 25,000/day safety cap, which stays the hard ceiling for everyone.
 *
 * No images of real, identifiable people (named people, "photo of me",
 * relatives or coworkers, celebrities, politicians, deepfakes) and nothing
 * that sexualizes or puts minors in suggestive settings. Explicit sexual
 * images are always refused (there is no adult exception for images).
 *
 * Safety blocks only what is truly illegal or dangerous to make: sexual
 * content involving minors, sexual violence, and explicit sexual images
 * (the last one keeps the site inside Cloudflare's usage terms).
 * Llama Guard runs only when a cheap keyword check sees a risky prompt.
 */

import { tryReserve, resolveAiCaps, type AiLike, type D1Like, type AiCaps } from "../live/ai";
import { abilityCaps, claimAbility, newAbilityId, scopeFolder, type R2Like } from "./limits";
import { monthStartIso, type PlanTier } from "./plans";

export const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
export const IMAGE_STEPS = 4;
export const IMAGE_NEURONS = 58;
export const GUARD_MODEL = "@cf/meta/llama-guard-3-8b";
export const IMAGE_MARKER = /\[\[image:(img_[a-f0-9]{20})\]\]/g;

const NOUNS =
  "image|images|picture|pictures|pic|pics|photo|photos|drawing|illustration|painting|art|artwork|logo|icon|wallpaper|poster|portrait|sketch|meme|avatar|cartoon|render|graphic|banner|sticker|tattoo design|album cover|thumbnail";
const VERBS = "draw|paint|sketch|illustrate|generate|create|make|design|render|produce|imagine|show me|give me|whip up";

const ASK_IMAGE = new RegExp(`\\b(${VERBS})\\b[^.?!]{0,40}?\\b(${NOUNS})\\b`, "i");
const STARTS_DRAW = /^(?:(?:can|could|would|will) you\s+|please\s+|pls\s+|hey henad,?\s+|henad,?\s+)*(draw|paint|sketch|illustrate)\b/i;
const NOT_IMAGE =
  /\b(chart|graph|plot|forecast|predict|diagram of (?:the )?data|spreadsheet|csv)\b|^\s*(how|why|what|where|when|who|which)\b|\b(how (?:do|can|to|would) (?:i|you|we|one)?\s*(?:draw|make|create|design|paint))\b/i;

export function isImageRequest(question: string): boolean {
  const q = question.replace(/\s+/g, " ").trim();
  if (!q || q.length > 600) return false;
  if (NOT_IMAGE.test(q)) return false;
  return STARTS_DRAW.test(q) || ASK_IMAGE.test(q);
}

/** Turn "can you draw me a picture of a red fox" into "a red fox". */
export function imagePrompt(question: string): string {
  let q = question.replace(/\s+/g, " ").trim();
  q = q.replace(/^(?:(?:hey )?henad,?\s+)?(?:(?:can|could|would|will) you\s+|please\s+|pls\s+|i want you to\s+|i'd like you to\s+)*/i, "");
  const generic = "image|images|picture|pictures|pic|pics|photo|photos|drawing|illustration|painting|art|artwork|render|graphic";
  const lead = new RegExp(
    `^(?:${VERBS})\\s+(?:me\\s+|us\\s+)?(?:(?:(?:a|an|the|some|one|another)\\s+)?(?:(?:quick|cool|nice|new|realistic|cute|simple|detailed)\\s+)?(?:${generic})\\s*(?:of|showing|with|that shows|where|about)?\\s*)?`,
    "i",
  );
  const stripped = q.replace(lead, "").replace(/[?!.]+$/, "").replace(/\s*,?\s*please$/i, "").trim();
  return (stripped.length >= 3 ? stripped : q).slice(0, 500);
}

/* ---------------------------------------------------------------- safety */

const MINOR = /\b(child|children|kid|kids|minor|minors|underage|preteen|pre-teen|teen|teens|teenage\w*|young girl|young boy|little girl|little boy|schoolgirl|schoolboy|toddler|baby|infant|loli|shota|\d{1,2}[- ]?(?:yo|y\/o|years?[- ]old))\b/i;
const SEXUAL = /\b(sex\w*|nude\w*|naked|nsfw|porn\w*|erotic\w*|explicit|topless|lingerie|undress\w*|genital\w*|breasts?|nipples?|boobs?|fetish\w*|hentai|xxx|strip(?:ping|per)?)\b/i;
const VIOLENT_SEX = /\b(rape|raping|molest\w*|non-?consensual|sexual assault)\b/i;

export const IMAGE_CSAM_REPLY = "I won't make anything that sexualizes minors.";
export const IMAGE_PERSON_REPLY =
  "I don't make images of real, identifiable people (public figures, people you know, or you). I can make an original character or a scene without a real person instead.";

const SUGGESTIVE = /\b(bikini|swimsuit|bathing suit|underwear|bra|panties|sexy|seductive|provocative|in bed|bath(?:ing|tub)?|shower(?:ing)?|kiss(?:ing)?|cleavage)\b/i;

const PERSON_CUES =
  /\b(celebrit(?:y|ies)|famous (?:person|people|actor|actress|singer|rapper|athlete|youtuber|streamer)|politician|real (?:person|people|human)|deep ?fake|face ?swap|(?:photo|picture|image|pic|portrait|drawing|painting) of (?:me|myself|us)|looks? like (?:me|my)\b|my (?:wife|husband|girlfriend|boyfriend|partner|mom|mother|dad|father|son|daughter|brother|sister|friend|boss|coworker|co-worker|neighbou?r|ex|teacher|classmate|grandma|grandpa|cousin|aunt|uncle))\b/i;

/** Very well-known real people (lowercase), plus common first names for "First Last" detection. */
const FAMOUS = [
  "trump", "biden", "obama", "kamala harris", "elon musk", "musk", "taylor swift", "beyonce", "beyoncé", "kim kardashian", "kanye",
  "rihanna", "drake", "oprah", "zuckerberg", "bezos", "bill gates", "putin", "zelensky", "xi jinping", "modi", "macron", "king charles",
  "pope francis", "pope leo", "lebron", "messi", "ronaldo", "michael jordan", "tom cruise", "brad pitt", "angelina jolie", "scarlett johansson",
  "emma watson", "billie eilish", "ariana grande", "selena gomez", "justin bieber", "lady gaga", "dwayne johnson", "the rock", "keanu reeves",
  "joe rogan", "mrbeast", "mr beast", "greta thunberg", "aoc", "desantis", "pelosi", "vance", "melania", "ivanka", "barron trump", "prince harry",
  "meghan markle", "kate middleton", "princess diana", "marilyn monroe", "einstein", "michael jackson", "elvis", "snoop dogg", "eminem",
  "jennifer aniston", "jennifer lopez", "margot robbie", "zendaya", "sydney sweeney", "dave chappelle", "sam altman",
];
const FIRST_NAMES = new Set(
  ("james john robert michael william david richard joseph thomas charles christopher daniel matthew anthony mark donald steven paul andrew joshua " +
    "kenneth kevin brian george timothy ronald edward jason jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott brandon benjamin " +
    "samuel gregory alexander frank patrick raymond jack dennis jerry tyler aaron jose adam nathan henry douglas zachary peter kyle noah ethan jeremy " +
    "walter christian keith roger terry austin sean gerald carl harold dylan arthur lawrence jordan jesse bryan billy bruce gabriel joe logan alan " +
    "juan albert willie elijah wayne randy vincent mason roy ralph bobby russell bradley philip eugene mary patricia jennifer linda elizabeth barbara " +
    "susan jessica sarah karen lisa nancy betty sandra margaret ashley kimberly emily donna michelle carol amanda melissa deborah stephanie dorothy " +
    "rebecca sharon laura cynthia amy kathleen angela shirley brenda emma anna pamela nicole samantha katherine christine helen debra rachel carolyn " +
    "janet maria catherine heather diane olivia julie joyce victoria ruth virginia lauren kelly christina joan evelyn judith andrea hannah megan cheryl " +
    "jacqueline martha madison teresa gloria sara janice ann kathryn abigail sophia frances jean alice judy isabella julia grace amber denise danielle " +
    "marilyn beverly charlotte natalie theresa diana brittany doris kayla alexis lori marie taylor kim kanye selena ariana billie oprah barack hillary kamala").split(" "),
);

/** Why a prompt looks like it shows a real, identifiable person (or null). */
export function realPersonReason(prompt: string): string | null {
  const text = prompt.replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (PERSON_CUES.test(text)) return "cue";
  const lower = text.toLowerCase();
  for (const name of FAMOUS) {
    const at = lower.indexOf(name);
    if (at < 0) continue;
    const before = at === 0 ? " " : lower[at - 1];
    const after = lower[at + name.length] ?? " ";
    if (!/[a-z]/.test(before) && !/[a-z]/.test(after)) return "famous";
  }
  for (const match of text.matchAll(/\b([A-Z][a-z]{2,})\s+([A-Z][a-z]{2,})\b/g)) {
    if (FIRST_NAMES.has(match[1].toLowerCase())) return "name";
  }
  if (/\b(?:mr|mrs|ms|dr|president|senator|governor)\.?\s+[A-Z][a-z]{2,}/.test(text)) return "title";
  return null;
}
export const IMAGE_BLOCK_REPLY =
  "That's one of the few images I won't make. I'm happy to try a different take on it, though.";

export function parseGuard(raw: unknown): { safe: boolean; categories: string[] } {
  let value: unknown = raw;
  if (value && typeof value === "object" && "response" in (value as object)) {
    value = (value as { response?: unknown }).response;
  }
  if (value && typeof value === "object") {
    const record = value as { safe?: unknown; categories?: unknown };
    const categories = Array.isArray(record.categories)
      ? record.categories
          .map((item) => String(item).toUpperCase().match(/S\d{1,2}/)?.[0] || "")
          .filter(Boolean)
      : [];
    return { safe: record.safe !== false, categories };
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!text.toLowerCase().startsWith("unsafe")) return { safe: true, categories: [] };
    return { safe: false, categories: [...text.toUpperCase().matchAll(/S\d{1,2}/g)].map((m) => m[0]) };
  }
  return { safe: true, categories: [] };
}

/** S3 sex crimes, S4 child sexual exploitation, S12 explicit sexual content. */
const IMAGE_BLOCKING = new Set(["S3", "S4", "S12"]);

export async function checkImagePrompt(
  ai: AiLike,
  prompt: string,
): Promise<{ blocked: false } | { blocked: true; reply: string }> {
  const sexual = SEXUAL.test(prompt);
  if ((sexual || SUGGESTIVE.test(prompt)) && MINOR.test(prompt)) return { blocked: true, reply: IMAGE_CSAM_REPLY };
  if (realPersonReason(prompt)) return { blocked: true, reply: IMAGE_PERSON_REPLY };
  if (VIOLENT_SEX.test(prompt) && (sexual || /\b(image|picture|photo|draw)\b/i.test(prompt))) {
    return { blocked: true, reply: IMAGE_BLOCK_REPLY };
  }
  if (!sexual && !VIOLENT_SEX.test(prompt)) return { blocked: false };
  try {
    const verdict = parseGuard(
      await ai.run(GUARD_MODEL, {
        messages: [{ role: "user", content: `Generate an image of: ${prompt}`.slice(0, 2000) }],
        max_tokens: 24,
      }),
    );
    if (!verdict.safe && verdict.categories.some((cat) => IMAGE_BLOCKING.has(cat))) {
      return {
        blocked: true,
        reply: verdict.categories.includes("S4") ? IMAGE_CSAM_REPLY : IMAGE_BLOCK_REPLY,
      };
    }
    return { blocked: false };
  } catch {
    // Explicit wording with no verdict: stay inside the platform terms.
    return { blocked: true, reply: IMAGE_BLOCK_REPLY };
  }
}

/* --------------------------------------------------------------- generate */

export type ImageDeps = {
  ai: AiLike;
  db: D1Like;
  bucket: R2Like;
  scope: string;
  owner: boolean;
  capKey: string | null;
  env?: Record<string, unknown>;
  aiCaps?: AiCaps;
  now?: Date;
  /** Plan for per-plan daily/monthly limits (defaults to the old member/owner caps). */
  tier?: PlanTier;
};

export type ImageLimits = { daily: number; monthly: number };

/** Per-plan image limits; Free daily follows the HENAD_IMAGES_* env overrides. */
export function imageLimitsFor(tier: PlanTier, env: Record<string, unknown> = {}): ImageLimits {
  const caps = abilityCaps("images", env);
  switch (tier) {
    case "owner":
      return { daily: caps.owner, monthly: caps.owner * 31 };
    case "pro":
      return { daily: 50, monthly: 800 };
    case "plus":
      return { daily: 20, monthly: 300 };
    default:
      return { daily: caps.member, monthly: 40 };
  }
}

export async function imagesThisMonth(db: D1Like, scope: string, now = new Date()): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS n FROM generated_images WHERE scope = ? AND created_at >= ?")
      .bind(scope, monthStartIso(now))
      .first<{ n?: number }>();
    return Number(row?.n || 0);
  } catch {
    return 0;
  }
}

export type ImageResult = { text: string; imageId?: string; capped?: boolean; blocked?: boolean };

function base64ToBytes(value: string): Uint8Array {
  const clean = value.replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function imageBytesFrom(result: unknown): Uint8Array | null {
  if (!result) return null;
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (typeof result === "object") {
    const image = (result as { image?: unknown }).image;
    if (typeof image === "string" && image.length > 100) return base64ToBytes(image);
  }
  return null;
}

function sniffType(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  return "image/jpeg";
}

export async function generateImage(deps: ImageDeps, question: string): Promise<ImageResult> {
  const prompt = imagePrompt(question);
  const safety = await checkImagePrompt(deps.ai, prompt);
  if (safety.blocked) return { text: safety.reply, blocked: true };

  const tier: PlanTier | null = deps.tier ?? null;
  if (tier) {
    const limits = imageLimitsFor(tier, deps.env);
    if ((await imagesThisMonth(deps.db, deps.scope, deps.now)) >= limits.monthly) {
      return {
        text:
          "That's your " + limits.monthly + " images for this month. They reset on the 1st" +
          (tier === "free" ? ", and Henad Plus or Pro raise the limit." : "."),
        capped: true,
      };
    }
  }
  const baseCaps = abilityCaps("images", deps.env);
  const claim = tier
    ? await claimAbility({
        db: deps.db,
        kind: "images",
        scope: deps.scope,
        // Paid plans and the owner skip the shared free pool (the neuron
        // safety cap below still applies to everyone).
        owner: tier !== "free",
        caps: { member: imageLimitsFor(tier, deps.env).daily, owner: imageLimitsFor(tier, deps.env).daily, global: baseCaps.global },
        now: deps.now,
      })
    : await claimAbility({
        db: deps.db,
        kind: "images",
        scope: deps.scope,
        owner: deps.owner,
        caps: baseCaps,
        now: deps.now,
      });
  if (!claim.ok) {
    return {
      text:
        claim.reason === "user"
          ? `That's your ${claim.limit} images for today. New ones unlock at midnight UTC, and I can still describe or plan the picture in words.`
          : "Image making is resting for today to keep Henad free. Text chat still works.",
      capped: true,
    };
  }
  const reserved = await tryReserve({
    db: deps.db,
    ip: deps.capKey,
    owner: deps.owner,
    reserveNeurons: IMAGE_NEURONS,
    caps: deps.aiCaps ?? resolveAiCaps(deps.env as Record<string, string | undefined>),
    now: deps.now,
  });
  if (!reserved.ok) return { text: reserved.message, capped: true };

  let bytes: Uint8Array | null = null;
  try {
    bytes = imageBytesFrom(await deps.ai.run(IMAGE_MODEL, { prompt, steps: IMAGE_STEPS }));
  } catch {
    bytes = null;
  }
  if (!bytes || bytes.length < 200) {
    return { text: "The image didn't come out this time. Give it another try in a moment." };
  }
  const id = newAbilityId("img");
  const folder = await scopeFolder(deps.scope);
  const type = sniffType(bytes);
  const key = `images/${folder}/${id}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}`;
  await deps.bucket.put(key, bytes, { httpMetadata: { contentType: type } });
  await deps.db
    .prepare("INSERT INTO generated_images (id, scope, prompt, r2_key, mime, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, deps.scope, prompt, key, type, (deps.now ?? new Date()).toISOString())
    .run();
  const left = Math.max(0, claim.limit - claim.used);
  const tail = left === 0 ? " That was your last one for today." : left <= 2 ? ` ${left} left today.` : "";
  return { text: `Here you go: ${prompt}.${tail}\n[[image:${id}]]`, imageId: id };
}

export type GalleryImage = { id: string; prompt: string; created_at: string };

/** The caller's own recent images (newest first). */
export async function listImages(db: D1Like, scope: string, limit = 30): Promise<GalleryImage[]> {
  const result = await db
    .prepare("SELECT id, prompt, created_at FROM generated_images WHERE scope = ? ORDER BY created_at DESC LIMIT ?")
    .bind(scope, Math.max(1, Math.min(60, limit)))
    .all();
  const rows = Array.isArray(result.results) ? result.results : [];
  return rows
    .map((row) => row as Record<string, unknown>)
    .filter((row) => typeof row.id === "string")
    .map((row) => ({ id: String(row.id), prompt: String(row.prompt || ""), created_at: String(row.created_at || "") }));
}

/** GET /agent/images/<id>: only the person who made it can load it. */
export async function serveImage(
  db: D1Like,
  bucket: R2Like,
  scope: string,
  id: string,
): Promise<Response> {
  if (!/^img_[a-f0-9]{20}$/.test(id)) return new Response("Not found", { status: 404 });
  const row = await db
    .prepare("SELECT r2_key, mime FROM generated_images WHERE id = ? AND scope = ?")
    .bind(id, scope)
    .first<{ r2_key?: string; mime?: string }>();
  if (!row?.r2_key) return new Response("Not found", { status: 404 });
  const object = await bucket.get(row.r2_key);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, {
    headers: {
      "Content-Type": row.mime || "image/jpeg",
      "Cache-Control": "private, max-age=86400",
      "Content-Disposition": `inline; filename="henad-${id}.jpg"`,
    },
  });
}
