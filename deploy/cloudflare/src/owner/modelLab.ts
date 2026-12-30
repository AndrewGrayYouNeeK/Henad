/**
 * Owner / secret-gated side-by-side model lab.
 * Public visitors must never reach this page or see model names.
 * The lab key is a wrangler secret, never a repo var.
 */

import { resolveSession } from "../auth/session";
import {
  NORMAL_TEMPERATURE,
  addExtraNeurons,
  chatModelExtras,
  extractModelText,
  resolveAiCaps,
  sanitizeQuestion,
  systemPromptFor,
  tryReserve,
  usageNeurons,
  type AiLike,
  type D1Like,
} from "../live/ai";
import { hostBackground } from "../agent/hosts";
import { UNHINGED_OFF_NOTE } from "../live/humor";
import { todayNote } from "../agent/loop";

export const MODEL_LAB_PATH = "/internal/model-lab";
export const MODEL_LAB_COMPARE_PATH = "/internal/model-lab/compare";
export const MODEL_LAB_COOKIE = "henad_model_lab";
export const MODEL_LAB_DAILY_IP = 12;
export const MODEL_LAB_DAILY_GLOBAL = 20;
export const MODEL_LAB_MAX_TOKENS = 400;
export const MODEL_LAB_RESERVE_NEURONS = 700;
export const MODEL_LAB_MODEL_TIMEOUT_MS = 25_000;

export const LAB_MODELS: Array<{ id: string; label: string }> = [
  { id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B (Henad and Nous)" },
  { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", label: "Flash (previous Henad)" },
  { id: "@cf/openai/gpt-oss-120b", label: "GPT-OSS 120B" },
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B" },
  { id: "@cf/zai-org/glm-4.7-flash", label: "GLM 4.7 Flash" },
  { id: "@cf/zai-org/glm-5.3", label: "GLM 5.3" },
];

export type ModelLabEnv = {
  AI?: AiLike;
  WORKSPACES_DB?: D1Like;
  NEURAL_FORGE_MODEL_LAB_KEY?: string;
};

export function labSystemPrompt(now = new Date()): string {
  return (
    `${systemPromptFor("normal")}\n\n${UNHINGED_OFF_NOTE}\n\n${hostBackground("henad")}\n\n${todayNote(now)}\n\n` +
    "This is a side-by-side model test. Answer as Henad in your usual voice. " +
    "Do not call tools, and do not emit tool JSON. " +
    "Only mention weather, prices, the moon, or space if the person asked about those."
  );
}

export function keysEqual(left: string, right: string): boolean {
  if (!left || !right) return false;
  const enc = new TextEncoder();
  const a = enc.encode(left);
  const b = enc.encode(right);
  const n = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < n; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function cookieValue(request: Request, name: string): string {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

function clientIp(request: Request): string | null {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    null
  );
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      ...headers,
    },
  });
}

function notFound(): Response {
  return json({ detail: "Not found." }, 404);
}

function setLabCookie(key: string): string {
  return `${MODEL_LAB_COOKIE}=${encodeURIComponent(key)}; Path=${MODEL_LAB_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`;
}

export async function authorizeModelLab(
  request: Request,
  env: ModelLabEnv,
  url: URL,
): Promise<{ ok: true; key: string | null } | Response> {
  const db = env.WORKSPACES_DB;
  if (db) {
    try {
      const session = await resolveSession(request, db);
      if (session?.owner) return { ok: true, key: null };
    } catch {
      // Fall through to the lab key.
    }
  }
  const configured = (env.NEURAL_FORGE_MODEL_LAB_KEY || "").trim();
  if (!configured) return notFound();
  const offered =
    url.searchParams.get("k") ||
    request.headers.get("X-Model-Lab-Key") ||
    cookieValue(request, MODEL_LAB_COOKIE);
  if (!keysEqual(offered.trim(), configured)) return notFound();
  return { ok: true, key: configured };
}

async function takeLabSlot(db: D1Like | undefined, ip: string | null, now: Date): Promise<boolean> {
  if (!db) return true;
  const day = now.toISOString().slice(0, 10);
  const ipScope = `model-lab:ip:${(ip || "unknown").slice(0, 64)}`;
  const scopes: Array<{ scope: string; max: number }> = [
    { scope: "model-lab:global", max: MODEL_LAB_DAILY_GLOBAL },
    { scope: ipScope, max: MODEL_LAB_DAILY_IP },
  ];
  try {
    for (const item of scopes) {
      await db
        .prepare(
          "INSERT INTO ai_usage (day, scope, requests, neurons) VALUES (?, ?, 0, 0) ON CONFLICT(day, scope) DO NOTHING",
        )
        .bind(day, item.scope)
        .all();
      const updated = await db
        .prepare(
          "UPDATE ai_usage SET requests = requests + 1 WHERE day = ? AND scope = ? AND requests + 1 <= ?",
        )
        .bind(day, item.scope, item.max)
        .all();
      if ((updated.meta?.changes || 0) < 1) return false;
    }
    return true;
  } catch {
    return true;
  }
}

function labInputs(model: string, system: string, content: string): Record<string, unknown> {
  if (model.includes("gpt-oss")) {
    return {
      input: [
        { role: "system", content: system },
        { role: "user", content },
      ],
      reasoning: { effort: "low" },
      max_output_tokens: MODEL_LAB_MAX_TOKENS,
    };
  }
  return {
    messages: [
      { role: "system", content: system },
      { role: "user", content },
    ],
    max_tokens: MODEL_LAB_MAX_TOKENS,
    temperature: NORMAL_TEMPERATURE,
    ...chatModelExtras(model),
  };
}

export type LabResult = {
  label: string;
  model: string;
  text: string;
  ms: number;
  error?: string;
};

async function runOneModel(
  ai: AiLike,
  model: string,
  label: string,
  system: string,
  question: string,
): Promise<LabResult & { neurons: number }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_LAB_MODEL_TIMEOUT_MS);
  try {
    // Workers AI binding has no AbortSignal; the timer is a best-effort guard around the await.
    void controller;
    const raw = await ai.run(model, labInputs(model, system, question));
    const text = extractModelText(raw) || "";
    const ms = Date.now() - started;
    if (!text) {
      return { label, model, text: "", ms, error: "empty reply", neurons: 0 };
    }
    const prompt = `${system}\n${question}`;
    return { label, model, text, ms, neurons: usageNeurons(raw, prompt, text, model) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "model failed";
    return { label, model, text: "", ms: Date.now() - started, error: message.slice(0, 160), neurons: 0 };
  } finally {
    clearTimeout(timer);
  }
}

function labPage(): Response {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Henad model lab</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #0b0b10; color: #f3f1ea; }
    main { max-width: 1200px; margin: 0 auto; padding: 24px 16px 64px; }
    h1 { font-size: 1.4rem; margin: 0 0 8px; }
    p.note { color: #b7b3a9; line-height: 1.45; margin: 0 0 20px; max-width: 48rem; }
    form { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; }
    textarea { flex: 1; min-width: 16rem; min-height: 72px; padding: 10px 12px; border-radius: 10px; border: 1px solid #333; background: #16161c; color: inherit; font: inherit; }
    button { padding: 10px 16px; border: 0; border-radius: 10px; background: #e8c872; color: #1a1406; font-weight: 700; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: wait; }
    .err { color: #ff8d8d; margin: 0 0 16px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
    article { background: #16161c; border: 1px solid #2a2a33; border-radius: 12px; padding: 12px 14px; min-height: 8rem; display: flex; flex-direction: column; gap: 8px; }
    article h2 { font-size: 0.95rem; margin: 0; color: #e8c872; }
    article .meta { font-size: 0.8rem; color: #8e8a82; }
    article .body { white-space: pre-wrap; line-height: 1.45; flex: 1; }
    @media (max-width: 900px) { .grid { grid-template-columns: 1fr 1fr; } }
    @media (max-width: 560px) { .grid { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <main>
    <h1>Henad model lab</h1>
    <p class="note">Private page for you only. Type one question and compare answers, each using Henad's current persona. Qwen 3.8 27B is the main chat model for both Henad and Nous. Tools are off so you can hear the voice, not a data dump. Model names are shown only here, never on the public site. Limited to 12 comparisons a day so it stays inside the monthly budget. Six models run per compare.</p>
    <form id="f">
      <textarea id="q" required maxlength="500" placeholder="what's up"></textarea>
      <button type="submit" id="go">Compare</button>
    </form>
    <p class="err" id="err" hidden></p>
    <div class="grid" id="grid">
      <article><h2>Qwen 3.8 27B (Henad and Nous)</h2><div class="meta">Henad and Nous main model</div><div class="body"></div></article>
      <article><h2>Flash (previous Henad)</h2><div class="meta">previous</div><div class="body"></div></article>
      <article><h2>GPT-OSS 120B</h2><div class="meta">candidate</div><div class="body"></div></article>
      <article><h2>Llama 3.3 70B</h2><div class="meta">candidate</div><div class="body"></div></article>
      <article><h2>GLM 4.7 Flash</h2><div class="meta">Nous's previous model</div><div class="body"></div></article>
      <article><h2>GLM 5.3</h2><div class="meta">candidate</div><div class="body"></div></article>
    </div>
  </main>
  <script>
    const form = document.getElementById("f");
    const input = document.getElementById("q");
    const go = document.getElementById("go");
    const err = document.getElementById("err");
    const grid = document.getElementById("grid");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      err.hidden = true;
      go.disabled = true;
      go.textContent = "Comparing…";
      grid.innerHTML = "";
      try {
        const response = await fetch(${JSON.stringify(MODEL_LAB_COMPARE_PATH)}, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: input.value }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.detail || "Could not run the comparison.");
        }
        for (const item of data.results) {
          const card = document.createElement("article");
          const title = document.createElement("h2");
          title.textContent = item.label;
          const meta = document.createElement("div");
          meta.className = "meta";
          meta.textContent = item.error ? item.error : (item.ms / 1000).toFixed(1) + "s";
          const body = document.createElement("div");
          body.className = "body";
          body.textContent = item.text || "";
          card.append(title, meta, body);
          grid.append(card);
        }
      } catch (error) {
        err.hidden = false;
        err.textContent = error instanceof Error ? error.message : "Could not run the comparison.";
      } finally {
        go.disabled = false;
        go.textContent = "Compare";
      }
    });
  </script>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function handleModelLabRoute(request: Request, env: ModelLabEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== MODEL_LAB_PATH && url.pathname !== MODEL_LAB_COMPARE_PATH) return null;

  const auth = await authorizeModelLab(request, env, url);
  if (auth instanceof Response) return auth;

  if (request.method === "GET" && url.pathname === MODEL_LAB_PATH) {
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    });
    if (auth.key && url.searchParams.has("k")) {
      const clean = new URL(url.toString());
      clean.searchParams.delete("k");
      headers.set("Set-Cookie", setLabCookie(auth.key));
      headers.set("Location", clean.pathname);
      return new Response(null, { status: 302, headers });
    }
    const page = labPage();
    if (auth.key && !cookieValue(request, MODEL_LAB_COOKIE)) {
      page.headers.set("Set-Cookie", setLabCookie(auth.key));
    }
    return page;
  }

  if (request.method !== "POST" || url.pathname !== MODEL_LAB_COMPARE_PATH) {
    return json({ detail: "Method not allowed." }, 405);
  }

  if (!env.AI) return json({ detail: "The language model is not available right now." }, 503);

  let question = "";
  try {
    const body = (await request.json()) as { question?: unknown };
    question = typeof body?.question === "string" ? sanitizeQuestion(body.question) : "";
  } catch {
    question = "";
  }
  if (!question) return json({ detail: "Type a question first." }, 400);

  const now = new Date();
  const db = env.WORKSPACES_DB;
  if (!(await takeLabSlot(db, clientIp(request), now))) {
    return json(
      {
        detail:
          "This test page has hit today's limit so it stays inside the monthly budget. Try again after midnight UTC.",
      },
      429,
    );
  }

  if (db) {
    const reserved = await tryReserve({
      db,
      ip: clientIp(request),
      owner: true,
      reserveNeurons: MODEL_LAB_RESERVE_NEURONS,
      caps: resolveAiCaps(),
      now,
    });
    if (!reserved.ok) {
      return json(
        {
          detail:
            "The daily AI budget is used up, so this test page is paused until tomorrow (midnight UTC).",
        },
        429,
      );
    }
  }

  const system = labSystemPrompt(now);
  const settled = await Promise.all(
    LAB_MODELS.map((item) => runOneModel(env.AI as AiLike, item.id, item.label, system, question)),
  );
  let extra = 0;
  for (const item of settled) extra += item.neurons;
  if (db && extra > MODEL_LAB_RESERVE_NEURONS) {
    await addExtraNeurons(db, "global", extra - MODEL_LAB_RESERVE_NEURONS, now);
  }

  return json({
    question,
    results: settled.map(({ label, model, text, ms, error }) => ({
      label,
      model,
      text,
      ms,
      ...(error ? { error } : {}),
    })),
  });
}
