/* Henad chat-first app. All API text is written with textContent only. */
const charts = window.HenadCharts;
const MODE_KEY = "neuralForgeChatMode";
const TALK_PREF_KEY = "neuralForgeTalkPref";
const VOICE_CHUNK_CHARS = 2000;
/** Per-unit voice ceilings (mirror src/voice/config.py UNIT_CEILINGS). */
const VOICE_UNIT_CEILINGS = { single: 4000, fast: 4000, speaker: 4000, expert: 6000, both: 6000, debate: 12000, collaborative: 12000, synthesis: 12000, podcast: 12000, dual: 12000, live: 4000, talk: 4000 };
let voiceUnitSeq = 0;
function newVoiceUnit(kind) {
  voiceUnitSeq += 1;
  return { id: `u${Date.now().toString(36)}-${voiceUnitSeq}-${Math.random().toString(36).slice(2, 8)}`, kind: VOICE_UNIT_CEILINGS[kind] ? kind : "single" };
}
/** Split long text into sentence-sized chunks of at most VOICE_CHUNK_CHARS, played back to back. */
function splitVoiceText(text, limit = VOICE_CHUNK_CHARS) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [clean];
  const chunks = [];
  let current = "";
  const pushLong = (sentence) => {
    let rest = sentence.trim();
    while (rest.length > limit) {
      const window = rest.slice(0, limit);
      const cut = Math.max(window.lastIndexOf(" "), Math.floor(limit * 0.6));
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) chunks.push(rest);
  };
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (sentence.length > limit) {
      if (current) { chunks.push(current); current = ""; }
      pushLong(sentence);
      continue;
    }
    if (!current) { current = sentence; continue; }
    if (`${current} ${sentence}`.length <= limit) current = `${current} ${sentence}`;
    else { chunks.push(current); current = sentence; }
  }
  if (current) chunks.push(current);
  return chunks;
}
window.henadVoiceChunks = splitVoiceText;
const VOICE_PICK_KEY = "henadVoicePick";
// Henad's co-host. Rename her here and in deploy/cloudflare/src/agent/hosts.ts.
const CO_HOST_NAME = "Nous";
const HOST_PICK_KEY = "henadHostPick";
const HOST_CHOICES = [
  { key: "both", label: "Both" },
  { key: "henad", label: "Henad™" },
  { key: "cohost", label: CO_HOST_NAME },
];
const DEFAULT_VOICES = [
  { key: "gq", name: "Henad" },
  { key: "female", name: "Nous" },
];

const state = {
  account: null,
  voiceStatus: null,
  checkoutSession: null,
  training: null,
  experiments: [],
  series: null,
  trainingWatch: null,
  csvTrainPending: false,
  csvTrainJobId: null,
  voiceResting: false,
  toldVoiceResting: false,
  // Owner "View as user" preview: { as, realAccount, realVoiceStatus,
  // realGuest } while active, otherwise null. The real account is only
  // ever held in memory here; nothing about it is sent or stored.
  preview: null,
  lastPca: null,
  lastRegimes: null,
  lastDiffusion: null,
  lastJepa: null,
};

const VOICE_RESTING_MESSAGE = "Voice is resting for today, text still works.";

/* ------------------------------------------------------------ guest trial */

/* Guests get 3 free text messages in /app before sign-up. The server counts
 * them (device cookie + IP + a global daily pool, on the cheapest text lane);
 * this state only mirrors the count for the banner and the friendly prompt.
 * Voice stays account-only, so guests never trigger a voice call. */
const guest = { active: false, remaining: null, limit: 3 };
/** Counts guest messages sent from this page; a status read that began before one went out is stale. */
let guestSendCount = 0;

function isGuest() {
  return guest.active && !state.account;
}

function guestSignupError(error) {
  const data = error && error.data;
  return Boolean(data && (data.guest_limit || data.signup_required));
}

function updateGuestBanner() {
  const banner = document.getElementById("guest-banner");
  const text = document.getElementById("guest-banner-text");
  if (!banner || !text) return;
  if (!isGuest()) {
    banner.hidden = true;
    return;
  }
  // Slim, dismissible bar: once closed it stays closed for this tab,
  // unless the free messages run out (then it comes back once).
  const used = guest.remaining != null && guest.remaining <= 0;
  banner.hidden = guestBannerDismissed() && !used;
  text.textContent =
    guest.remaining == null
      ? "Guest mode · 3 free text messages, no account needed."
      : guest.remaining > 0
        ? `Guest mode · ${guest.remaining} of ${guest.limit} free messages left today.`
        : "Your 3 free guest messages are used — create a free account to keep chatting.";
}

const GUEST_BANNER_DISMISS_KEY = "henadGuestBannerDismissed";

function guestBannerDismissed() {
  try {
    return sessionStorage.getItem(GUEST_BANNER_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

{
  const dismiss = document.getElementById("guest-banner-dismiss");
  if (dismiss) {
    dismiss.addEventListener("click", () => {
      try {
        sessionStorage.setItem(GUEST_BANNER_DISMISS_KEY, "1");
      } catch {
        // Storage blocked: hide for this page view only.
      }
      const banner = document.getElementById("guest-banner");
      if (banner) banner.hidden = true;
    });
  }
}

function showGuestPrompt(copy) {
  const prompt = document.getElementById("guest-prompt");
  const copyEl = document.getElementById("guest-prompt-copy");
  if (copy && copyEl) copyEl.textContent = copy;
  if (prompt) {
    prompt.hidden = false;
    prompt.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  updateGuestBanner();
}

function hideGuestPrompt() {
  const prompt = document.getElementById("guest-prompt");
  if (prompt) prompt.hidden = true;
}

async function refreshGuestStatus() {
  // Owner preview fakes the guest view; the real count must not overwrite it.
  if (state.preview) return;
  const sentBefore = guestSendCount;
  try {
    const data = await fetchJson("/agent/guest/status");
    if (data && data.signed_in) {
      guest.active = false;
    } else if (data && data.guest && guestSendCount === sentBefore) {
      // A read that started before a guest message went out can predate that
      // message's count (homepage box: status and question leave together), so
      // it is dropped; the refresh after the reply brings the right number.
      guest.remaining = Number(data.guest.remaining);
      guest.limit = Number(data.guest.limit) || guest.limit;
    }
  } catch {
    // The server still counts every message; the banner just stays generic.
  }
  updateGuestBanner();
}

/** The server sends the count left with every guest reply: show it right away. */
function applyGuestRemainingHeader(response) {
  if (!isGuest() || state.preview) return;
  const raw = response && response.headers ? response.headers.get("X-Henad-Guest-Remaining") : null;
  const left = raw == null || raw === "" ? NaN : Number(raw);
  if (!Number.isFinite(left)) return;
  guest.remaining = Math.max(0, left);
  updateGuestBanner();
}

function enterGuestApp() {
  guest.active = true;
  hideGuestPrompt();
  setAuthView("in");
  enterSharedApp();
  // Fill Talk & voice for guests too: the voice choices plus a plain note that voice needs a free account.
  refreshVoiceStatus().catch(() => {});
  document.body.classList.add("guest-in");
  if (window.location.pathname !== "/app") window.history.pushState({}, "", "/app");
  refreshGuestStatus().then(() => {
    if (isGuest() && guest.remaining === 0) showGuestPrompt();
  });
  if (gate.started) {
    consumeLandingIntent();
    return;
  }
  gate.started = true;
  // Voice and files are account-only: a landing tap on Talk or a chart goes
  // to the signup prompt inside the app instead of starting those flows.
  let action = "";
  try {
    action = sessionStorage.getItem("henadLandingAction") || "";
  } catch {
    action = "";
  }
  if (action === "talk" || action === "image") {
    try {
      sessionStorage.removeItem("henadLandingAction");
      sessionStorage.removeItem("henadLandingQuestion");
    } catch {
      // Storage blocked: the prompt below still explains.
    }
    showGuestPrompt(
      action === "talk"
        ? "Talk and listening need a free account — voice is the one thing guests don't get. Create a free account to unlock it; your account starts with a voice allowance, and text stays free either way. Or keep typing: your 3 free guest messages still work."
        : "Attaching a chart or photo needs a free account. Create one to use it — text stays free. Or keep typing: your 3 free guest messages still work.",
    );
    return;
  }
  consumeLandingIntent();
}

for (const [id, mode] of [["guest-banner-signup", "signup"], ["guest-prompt-signup", "signup"], ["guest-prompt-login", "login"]]) {
  const button = document.getElementById(id);
  if (button) button.addEventListener("click", () => openGate(mode));
}
const guestPromptDismiss = document.getElementById("guest-prompt-dismiss");
if (guestPromptDismiss) guestPromptDismiss.addEventListener("click", hideGuestPrompt);

/* Sample-model failures in plain words: sign-in required, today's limit, or temporarily unavailable. */
function sampleError(error, what) {
  if (window.HenadSampleError) return window.HenadSampleError.describe(error, what);
  return { kind: "other", text: (error && error.message) || "Please try again in a moment." };
}

/* ---------------------------------------------------------------- helpers */

function errorMessage(response, data, text) {
  const detail = data && typeof data === "object" ? data.detail : null;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const parts = detail.map((item) => {
      if (item && typeof item === "object" && typeof item.msg === "string") return item.msg;
      return String(item);
    });
    const joined = parts.filter(Boolean).join("; ");
    if (joined) return joined;
  } else if (detail != null) {
    return JSON.stringify(detail);
  }
  const body = text.trim();
  return body || response.statusText || `Request failed (${response.status})`;
}

// Sign-in lives in the HttpOnly session cookie only. Nothing secret is kept in
// localStorage, and no shared owner token exists any more.
function authHeaders(extra = {}) {
  return { ...extra };
}

/* True inside the Capacitor iOS/Android apps (native-bridge.js sets this).
 * Web checkout for Henad Plus must never open there: Apple/Google require
 * in-app purchase for digital subscriptions, and IAP is not built yet, so
 * in the apps the subscribe/manage actions are neutralised instead. */
function isNativeApp() {
  return Boolean(window.HenadNative && window.HenadNative.isNative);
}

/* True only inside the iPhone app with a US App Store storefront (native-bridge.js
 * asks the native HenadStore plugin; anything unknown or non-US is false).
 * There the app offers one explicit "Subscribe on the web" button that opens the
 * website's checkout in the system browser. It is never offered anywhere else,
 * and the app never starts a purchase or a web checkout on its own. */
function webCheckoutOffered() {
  return isNativeApp() && window.HenadNative.webCheckoutEligible === true;
}

/* Open the website's checkout in the system browser (US storefront only). */
async function openWebCheckoutExternally() {
  const opened = webCheckoutOffered() && (await window.HenadNative.openWebCheckout());
  if (!opened) {
    const message = document.getElementById("voice-message");
    if (message) {
      message.textContent =
        "Could not open the website just now. You can subscribe at henad.youneek.xyz in your browser.";
    }
    showToolView("voice");
  }
  return opened;
}

async function fetchJson(url, options = {}) {
  const headers = authHeaders(options.headers);
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      const error = new Error(
        response.ok
          ? `Expected JSON but received a non-JSON response (${response.status})`
          : text.trim() || response.statusText || `Request failed (${response.status})`
      );
      error.status = response.status;
      throw error;
    }
  }
  if (!response.ok) {
    const error = new Error(errorMessage(response, data, text));
    error.status = response.status;
    error.data = data;
    if (response.status === 401 && data && data.auth_required && typeof onSessionLost === "function") {
      onSessionLost();
    }
    // The server refuses accounts that have not confirmed their email yet.
    if (response.status === 403 && data && data.email_unverified && window.henadVerify) {
      window.henadVerify.show(state.account, () => window.location.reload());
    }
    throw error;
  }
  return data;
}

function asNumber(value) {
  if (typeof value === "boolean" || value == null || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatMetric(value) {
  const number = asNumber(value);
  if (number == null) return "—";
  const abs = Math.abs(number);
  const digits = abs !== 0 && abs < 0.001 ? 6 : 4;
  return number.toLocaleString(undefined, {
    maximumSignificantDigits: digits,
    notation: "standard",
  });
}

function reportError(error) {
  document.getElementById("notice").textContent =
    error && error.message ? error.message : "Request failed.";
}

function clearNotice() {
  document.getElementById("notice").textContent = "";
}

function numericArray(value) {
  if (!Array.isArray(value)) return null;
  const numbers = value.map(asNumber);
  return numbers.some((number) => number != null) ? numbers : null;
}

function stepsFromArrays(payload) {
  const forecast = numericArray(payload.forecast);
  const p10 = numericArray(payload.p10);
  const p50 = numericArray(payload.p50);
  const p90 = numericArray(payload.p90);
  if (forecast) return forecast.map((value, index) => ({
    step: index + 1,
    value,
    p10: p10 ? p10[index] : null,
    p50: p50 ? p50[index] : null,
    p90: p90 ? p90[index] : null,
  }));
  return [];
}

function stepsFromObjects(payload) {
  const list = Array.isArray(payload.forecast) ? payload.forecast : [];
  const steps = list
    .map((row, index) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const value = asNumber(row.value ?? row.p50 ?? row.prediction);
      if (value == null) return null;
      return {
        step: asNumber(row.step) ?? index + 1,
        value,
        p10: asNumber(row.p10),
        p50: asNumber(row.p50),
        p90: asNumber(row.p90),
      };
    })
    .filter(Boolean);
  return steps.length ? steps : stepsFromArrays(payload);
}

function normalizeForecast(payload) {
  if (!payload || typeof payload !== "object") return [];
  return stepsFromObjects(payload);
}

function hasInterval(steps) {
  return steps.some((step) => step.p10 != null && step.p90 != null);
}

/* ------------------------------------------------------------------ chat */

function chatLog() {
  return document.getElementById("chat-log");
}

function scrollToBottom() {
  const log = chatLog();
  log.scrollTop = log.scrollHeight;
}

function makeButton(label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn secondary btn-small";
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

const MARKDOWN_LINK = /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;

/** Render text with [label](https://…) source links as safe anchors (no innerHTML). */
function appendLinkedText(host, text) {
  const value = String(text || "");
  let last = 0;
  for (const match of value.matchAll(MARKDOWN_LINK)) {
    if (match.index > last) host.append(value.slice(last, match.index));
    const anchor = document.createElement("a");
    anchor.href = match[2];
    anchor.textContent = match[1];
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer nofollow";
    anchor.className = "source-link";
    host.append(anchor);
    last = match.index + match[0].length;
  }
  if (last < value.length) host.append(value.slice(last));
}

function addMessage(role, text) {
  const message = document.createElement("div");
  message.className = `message ${role}`;

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (role === "assistant") appendLinkedText(bubble, text);
  else bubble.textContent = text;
  message.append(bubble);

  if (role === "assistant") {
    message.dataset.speech = String(text || "").replace(MARKDOWN_LINK, "$1");
    // Hosts speak replies on their own (typed chat and Talk). No Listen button.
    const actions = document.createElement("div");
    actions.className = "message-actions";
    message.append(actions);
  }

  chatLog().append(message);
  scrollToBottom();
  return message;
}

function addReply(text, chartSpec, hostId = "henad") {
  const message = addMessage("assistant", text);
  // Every host reply carries that host's talking shape, not only duo cards.
  const host = hostId === "cohost" ? "cohost" : "henad";
  message.classList.add("host-reply", `host-reply-${host}`);
  message.dataset.host = host;
  const tag = document.createElement("div");
  tag.className = "host-reply-tag";
  // Ring and diamond meters are gone; the orbs carry speaking motion.
  message.prepend(tag);
  pulseReplying(message);
  if (chartSpec) {
    const host = document.createElement("div");
    host.className = "chart-host";
    message.querySelector(".bubble").append(host);
    charts.renderLineChart(host, chartSpec);
    scrollToBottom();
  }
  if (window.henadAbilities) window.henadAbilities.decorateReply(message, text);
  // Owner-only Save / Fix it / That was bad buttons (training.js).
  message.dataset.replyText = String(text || "");
  if (window.henadTraining) window.henadTraining.decorateReply(message, text);
  return message;
}

function showHint(message, text, buttons) {
  const actions = message.querySelector(".message-actions");
  if (!actions) return;
  const hint = document.createElement("p");
  hint.className = "inline-hint";
  hint.textContent = text;
  actions.append(hint);
  for (const [label, action] of buttons || []) {
    actions.append(makeButton(label, action));
  }
  scrollToBottom();
}

function rememberVoiceBudget(result) {
  if (result && result.voice_resting) state.voiceResting = true;
  rememberChatLimit(result);
}

/*
 * Past the daily chat allowance the server keeps answering in text (lite
 * lane) and flags `limited`. Voice stays off until `limit_resets_at`, and the
 * one-time `limit_notice` shows as a small UI notice, never as a host reply.
 */
const LIMIT_UNTIL_KEY = "henad-limit-until";
const LIMIT_NOTICE_KEY = "henad-limit-notice-shown";

function storageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode: the in-memory flag below still mutes voice this visit.
  }
}

let limitUntil = 0;

function voiceLimitedNow() {
  // The owner account is unlimited. A leftover daily-chat stamp from an
  // earlier visit must not mute Henad or Nous, and must not skip /voice/speak.
  if (typeof isVerifiedOwner === "function" && isVerifiedOwner()) return false;
  const until = Math.max(limitUntil, Number(storageGet(LIMIT_UNTIL_KEY) || 0));
  return until > Date.now();
}

function clearOwnerChatLimit() {
  if (!(typeof isVerifiedOwner === "function" && isVerifiedOwner())) return;
  limitUntil = 0;
  try {
    window.localStorage.removeItem(LIMIT_UNTIL_KEY);
  } catch {
    // Storage can be blocked; the owner skip above still lets speech start.
  }
}

function rememberChatLimit(result) {
  if (!result || !result.limited) return;
  const until = Date.parse(String(result.limit_resets_at || ""));
  if (Number.isFinite(until)) {
    limitUntil = until;
    storageSet(LIMIT_UNTIL_KEY, String(until));
  }
  state.voiceResting = true;
  const notice = typeof result.limit_notice === "string" ? result.limit_notice.trim() : "";
  if (notice) showLimitNotice(notice, until);
}

function showLimitNotice(text, until) {
  const stamp = Number.isFinite(until) ? String(until) : "today";
  if (storageGet(LIMIT_NOTICE_KEY) === stamp) return;
  storageSet(LIMIT_NOTICE_KEY, stamp);
  const note = document.createElement("div");
  note.className = "limit-notice";
  note.setAttribute("role", "status");
  let when = "";
  if (Number.isFinite(until)) {
    try {
      when = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    } catch {
      when = "";
    }
  }
  note.textContent = when ? `${text} Resets at ${when}.` : text;
  chatLog().append(note);
  scrollToBottom();
}

/* --------------------------------------------------------- topic replies */

function chartValue(starterId, value) {
  const number = asNumber(value);
  if (number == null) return null;
  return starterId === "weather" ? celsiusToFahrenheit(number) : number;
}

function forecastChart(series, steps, starterId) {
  const history = Array.isArray(series.history) ? series.history : [];
  const labels = history.map((point) => point.time || String(point.index));
  const actual = history.map((point) => chartValue(starterId, point.actual));
  const forecast = new Array(history.length).fill(null);
  const low = new Array(history.length).fill(null);
  const high = new Array(history.length).fill(null);
  const lastActual = actual.length ? actual[actual.length - 1] : null;
  if (lastActual != null) forecast[history.length - 1] = lastActual;
  steps.forEach((step, index) => {
    labels.push(`+${step.step || index + 1}`);
    actual.push(null);
    forecast.push(chartValue(starterId, step.p50 != null ? step.p50 : step.value));
    low.push(chartValue(starterId, step.p10));
    high.push(chartValue(starterId, step.p90));
  });
  const lines = [{ name: "Actual", color: "#e8eaed", values: actual }];
  if (forecast.some((value) => value != null)) {
    lines.push({
      name: "Forecast",
      color: "#a8b4c8",
      markers: true,
      values: forecast,
    });
  }
  return {
    ariaLabel: "Recent history with the model's forecast",
    labels,
    series: lines,
    bands: hasInterval(steps)
      ? [{ name: "p10–p90", color: "#a8b4c8", low, high }]
      : [],
    empty: "Not enough history to draw a forecast.",
  };
}

function stepText(steps, starterId) {
  if (!steps.length) return null;
  const format = (raw) => formatStarterValue(starterId || "", raw) || formatMetric(raw);
  const parts = steps.slice(0, 5).map((step, index) => {
    const value = format(step.p50 != null ? step.p50 : step.value);
    const band =
      step.p10 != null && step.p90 != null
        ? ` (likely between ${format(step.p10)} and ${format(step.p90)})`
        : "";
    const label = steps.length > 1 ? `Step ${step.step || index + 1}` : "Next value";
    return `${label}: ${value}${band}.`;
  });
  if (steps.length > 5) {
    parts.push(`…and ${steps.length - 5} more steps after that.`);
  }
  return parts.join(" ");
}

const FORECAST_STARTERS = {
  weather: "weather",
  markets: "stocks",
  crypto: "crypto",
};

function celsiusToFahrenheit(celsius) {
  return celsius * (9 / 5) + 32;
}

function formatStarterValue(kind, value) {
  const number = asNumber(value);
  if (number == null) return null;
  // Weather samples are stored in °C; user-facing replies always label °F.
  if (kind === "weather") return `${formatMetric(celsiusToFahrenheit(number))}°F`;
  if (kind === "lunar") return formatMetric(number);
  if (kind === "near-earth") return formatMetric(number);
  return formatMetric(number);
}

function displayUnitForStarter(starterId, rawUnit) {
  if (starterId === "weather") return "°F";
  return typeof rawUnit === "string" && rawUnit ? rawUnit : "";
}

function formatWeatherMaeFahrenheit(maeCelsius) {
  const mae = asNumber(maeCelsius);
  if (mae == null) return null;
  // Temperature MAE scales by 9/5 (no offset).
  return formatMetric(mae * (9 / 5));
}

function forecastPlainLines(kind, series, steps) {
  const name = series.name || series.dataset || "this sample series";
  const next = steps[0];
  const value = next
    ? formatStarterValue(kind, next.p50 != null ? next.p50 : next.value)
    : null;
  const history = Array.isArray(series.history) ? series.history : [];
  const last = history.length ? history[history.length - 1] : null;
  const lastValue =
    last && last.actual != null ? formatStarterValue(kind, last.actual) : null;
  const lastTime = last && last.time ? String(last.time) : null;
  const lines = [];
  if (kind === "weather") {
    lines.push(
      "I do not have a live forecast for your location. I can show the sample model for daily high temperatures at Central Park."
    );
    if (value) {
      lines.push(`On the next day in that sample, it expects a high of about ${value}.`);
    } else {
      lines.push("The sample is too short right now for a next-day read.");
    }
  } else if (kind === "markets" || kind === "crypto") {
    lines.push(
      `This is not live market advice. It is the sample model for ${name}.`
    );
    if (value) {
      lines.push(`It expects the next day's log return to be about ${value}.`);
    } else {
      lines.push("The sample is too short right now for a next-step read.");
    }
  } else {
    lines.push(`Here is what the sample model expects next on ${name}.`);
    const nextText = stepText(steps, kind);
    if (nextText) lines.push(nextText);
    else lines.push("The sample is too short right now for a forecast.");
  }
  if (lastValue && lastTime) {
    lines.push(`The last point in the sample is ${lastValue} on ${lastTime}.`);
  }
  if (series.checkpoint_loaded === false) {
    lines.push(
      "Heads up: no trained checkpoint is loaded at the moment, so treat this as a rough sketch."
    );
  }
  if (typeof series.summary === "string" && series.summary) lines.push(series.summary);
  const why = whyExplanationText(series);
  if (why) lines.push(why);
  return lines;
}

function whyExplanationText(payload) {
  if (!payload || typeof payload !== "object") return "";
  const why = payload.why;
  if (why && typeof why === "object" && typeof why.explanation === "string") {
    const text = why.explanation.trim();
    return text ? `Why: ${text}` : "";
  }
  if (typeof payload.explanation === "string" && payload.explanation.trim()) {
    return `Why: ${payload.explanation.trim()}`;
  }
  return "";
}

function liveUrl(path, question) {
  const join = path.includes("?") ? "&" : "?";
  return `${path}${join}q=${encodeURIComponent(question || "")}`;
}

async function optionalWeatherSampleLine() {
  try {
    const series = await fetchJson("/starters/weather/forecast?points=120");
    const steps = normalizeForecast(series);
    const next = steps[0];
    const celsius = asNumber(next && next.p50 != null ? next.p50 : next && next.value);
    if (celsius == null) return "";
    const fahrenheit = celsius * (9 / 5) + 32;
    return (
      `For comparison, the sample Central Park model expects a next-day high of about ${formatMetric(fahrenheit)}°F on that historical series. That is not the live forecast.`
    );
  } catch {
    return "";
  }
}

function starterIdFromQuestion(question) {
  const q = String(question || "").toLowerCase();
  if (/\b(bitcoin|btc|crypto)\b/.test(q)) return "crypto";
  if (/\b(aapl|stocks?)\b/.test(q)) return "stocks";
  if (/\b(near-?earth|approaches)\b/.test(q)) return "near-earth";
  if (/\b(moon|lunar|illumination)\b/.test(q)) return "lunar";
  return "weather";
}

function sampleNameFor(starterId) {
  const names = {
    weather: "the Central Park temperature sample",
    stocks: "the AAPL sample",
    crypto: "the Bitcoin sample",
    "near-earth": "the near-Earth sample",
    lunar: "the moon illumination sample",
  };
  return names[starterId] || "this sample model";
}

function sampleModelLines(starterId, series, steps) {
  const name = series.name || series.dataset || "this sample series";
  const unitLabel = displayUnitForStarter(starterId, series.unit);
  const unit = unitLabel ? ` (${unitLabel})` : "";
  const next = steps[0];
  const value = next
    ? formatStarterValue(starterId, next.p50 != null ? next.p50 : next.value)
    : null;
  const history = Array.isArray(series.history) ? series.history : [];
  const last = history.length ? history[history.length - 1] : null;
  const lastValue =
    last && last.actual != null
      ? formatStarterValue(starterId, last.actual)
      : null;
  const lastTime = last && last.time ? String(last.time) : null;
  const lines = [
    `This is the shipped “${name}” sample model, not a live forecast. No account is required to try it.`,
  ];
  if (value) {
    // formatStarterValue already includes °F for weather — do not append raw °C.
    const suffix = starterId === "weather" ? "" : unit;
    lines.push(`It expects the next step to be about ${value}${suffix}.`);
  } else {
    lines.push("The sample is too short right now for a next-step read.");
  }
  if (lastValue && lastTime) {
    lines.push(`The last point in the sample is ${lastValue} on ${lastTime}.`);
  }
  if (typeof series.summary === "string" && series.summary) lines.push(series.summary);
  const why = whyExplanationText(series);
  if (why) lines.push(why);
  return lines;
}

function approachHighlightLine(highlights) {
  if (!Array.isArray(highlights) || !highlights.length) return "";
  const bits = highlights.slice(0, 5).map((row) => {
    const name = row.name || row.designation || "An object";
    const when = row.date ? String(row.date).slice(0, 10) : "an upcoming date";
    const dist = asNumber(row.dist_ld);
    const distance = dist == null ? "" : ` (${dist.toFixed(2)} lunar distances)`;
    return `${name} on ${when}${distance}`;
  });
  return `Closest catalogued approaches in this saved snapshot: ${bits.join("; ")}.`;
}

function uncertaintyText(uncertainty, starterId) {
  if (!uncertainty || typeof uncertainty !== "object") return "";
  const lows = Array.isArray(uncertainty.p10) ? uncertainty.p10 : [];
  const highs = Array.isArray(uncertainty.p90) ? uncertainty.p90 : [];
  const low = asNumber(lows[0]);
  const high = asNumber(highs[0]);
  const lines = [];
  if (low != null && high != null && low !== high) {
    if (starterId === "weather") {
      lines.push(
        `Likely range: ${formatMetric(celsiusToFahrenheit(low))}°F to ${formatMetric(celsiusToFahrenheit(high))}°F.`
      );
    } else {
      lines.push(`Likely range: ${formatMetric(low)} to ${formatMetric(high)}.`);
    }
  }
  const confidence = asNumber(uncertainty.confidence);
  // Omit uncalibrated / zero confidence — it reads as noise, not skill.
  if (confidence != null && uncertainty.calibrated === true && confidence > 0) {
    const percent = Math.round(confidence * 100);
    lines.push(`Confidence ${percent}% (calibrated).`);
  }
  return lines.join(" ");
}

function sampleReplyParts(starterId, series, steps) {
  const lines = sampleModelLines(starterId, series, steps);
  const extra = approachHighlightLine(series.highlights);
  if (extra) lines.push(extra);
  if (steps.length > 1) {
    const path = stepText(steps, starterId);
    if (path) lines.push(path);
  }
  const band = uncertaintyText(series.uncertainty, starterId);
  if (band) lines.push(band);
  const why = whyExplanationText(series);
  if (why) lines.push(why);
  return { text: lines.join("\n\n"), chart: forecastChart(series, steps, starterId) };
}

async function baselineComparison(modelId) {
  try {
    const report = await fetchJson(`/evaluation/${encodeURIComponent(modelId)}/backtest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!report || typeof report !== "object") return "";
    const comparison =
      typeof report.comparison === "string" ? report.comparison.trim() : "";
    const mae = report.metrics && asNumber(report.metrics.mae);
    if (modelId === "weather") {
      const maeF = formatWeatherMaeFahrenheit(mae);
      const bits = [];
      if (comparison) bits.push(comparison);
      if (maeF != null) bits.push(`MAE about ${maeF}°F on the holdout.`);
      return bits.join(" ");
    }
    return comparison;
  } catch {
    return "";
  }
}

async function loadDefaultDemos() {
  // Warm starter forecasts in the background only — never auto-post sample
  // replies into the empty Grok-style chat.
  let ids = ["weather", "near-earth"];
  try {
    const catalog = await fetchJson("/starters");
    const marked = (catalog.starters || [])
      .filter((row) => row && row.demo)
      .map((row) => String(row.id));
    if (marked.length) ids = marked;
  } catch {
    // The two shipped demos still warm if the catalog request fails.
  }
  await Promise.all(
    ids.map(async (id) => {
      try {
        await fetchJson(`/starters/${id}/forecast?points=90`);
      } catch {
        // Sample chips still open the same model if warmup fails.
      }
    }),
  );
}

async function sampleModelReply(question) {
  const starterId = starterIdFromQuestion(question);
  try {
    const series = await fetchJson(`/starters/${starterId}/forecast?points=120`);
    const steps = normalizeForecast(series);
    const reply = sampleReplyParts(starterId, series, steps);
    const comparison = await baselineComparison(starterId);
    if (comparison) reply.text = `${reply.text}\n\n${comparison}`;
    return reply;
  } catch (error) {
    const problem = sampleError(error, sampleNameFor(starterId));
    const reply = { text: problem.text };
    if (problem.kind === "signin" && isGuest()) {
      reply.actions = [["Create a free account", () => openGate("signup")], ["Sign in", () => openGate("login")]];
    }
    return reply;
  }
}

async function forecastReply(kind, question) {
  const path =
    kind === "weather"
      ? "/live/weather"
      : kind === "crypto"
        ? "/live/quote?kind=crypto"
        : "/live/quote?kind=stock";
  try {
    const result = await fetchJson(liveUrl(path, question));
    const lines = [];
    if (result && typeof result.text === "string" && result.text.trim()) {
      lines.push(result.text.trim());
    } else {
      lines.push("I could not load that live answer right now.");
    }
    if (kind === "weather") {
      const extra = await optionalWeatherSampleLine();
      if (extra) lines.push(extra);
    }
    return { text: lines.join("\n\n") };
  } catch (error) {
    return {
      text:
        "I could not load that live answer right now. " +
        (error.message || "Please try again in a moment."),
    };
  }
}

async function moonReply() {
  try {
    const moon = await fetchJson("/lunar");
    const eclipse = moon.eclipse && moon.eclipse.kind ? moon.eclipse.kind : "none";
    const lines = [
      `Tonight's moon is a ${moon.named_phase} — about ${moon.illumination_percent}% lit.`,
      `It sits about ${formatMetric(moon.distance_km)} km away${
        moon.is_supermoon ? " (a supermoon window)" : ""
      }.`,
      `Chinese lunar date: ${moon.chinese_date}. Eclipse: ${eclipse}.`,
    ];
    return { text: lines.join("\n") };
  } catch (error) {
    return { text: `The lunar feed is unavailable right now. ${error.message}` };
  }
}

function closestApproachText(approaches, distanceKey, format) {
  const closest = approaches
    .filter((row) => asNumber(row[distanceKey]) != null)
    .sort((left, right) => Number(left[distanceKey]) - Number(right[distanceKey]))[0];
  if (!closest) return null;
  return `${closest.name || "An object"} passes about ${format(
    Number(closest[distanceKey])
  )} ${distanceKey === "dist_ld" ? "lunar distances" : "astronomical units"} away on ${
    closest.date || "an upcoming date"
  }.`;
}

async function spaceReply() {
  try {
    const payload = await fetchJson("/space/near-earth?days=90");
    if (!payload.available) {
      return {
        text:
          "The close-approach feed has not been cached yet on this server. " +
          "It fills in after a scheduled fetch runs.",
      };
    }
    const approaches = payload.approaches || [];
    const lines = [
      `Over the next ${payload.days || 90} days I see ${approaches.length} close approaches to Earth and the Moon.`,
    ];
    const closest = closestApproachText(approaches, "dist_ld", (value) =>
      value.toFixed(2)
    );
    if (closest) lines.push(`The closest: ${closest}`);
    const sentry = payload.sentry || {};
    if (sentry.count != null) {
      lines.push(
        `NASA's Sentry list currently tracks ${sentry.count} objects with any impact risk. ${
          sentry.count ? "None of these are near-term worries — the probabilities are tiny." : ""
        }`.trim()
      );
    }
    if (typeof payload.fireball_note === "string" && payload.fireball_note) {
      lines.push(payload.fireball_note);
    }
    return { text: lines.join("\n\n") };
  } catch (error) {
    return { text: `The near-Earth feed is unavailable right now. ${error.message}` };
  }
}

async function solarReply() {
  try {
    const payload = await fetchJson("/space/solar-system?days=365");
    if (!payload.available) {
      return {
        text:
          "The solar-system feed has not been cached yet on this server. " +
          "It fills in after a scheduled fetch runs.",
      };
    }
    const approaches = payload.approaches || [];
    const perihelia = payload.perihelia || [];
    const lines = [
      `In the next ${payload.days || 365} days: ${approaches.length} close approaches between planets, and ${perihelia.length} comet perihelia.`,
    ];
    const closest = closestApproachText(approaches, "dist_au", (value) =>
      value.toFixed(3)
    );
    if (closest) lines.push(`The closest: ${closest}`);
    const firstComet = perihelia[0];
    if (firstComet) {
      lines.push(`Next comet perihelion: ${firstComet.name || firstComet.designation} on ${firstComet.date}.`);
    }
    return { text: lines.join("\n\n") };
  } catch (error) {
    return { text: `The solar-system feed is unavailable right now. ${error.message}` };
  }
}

function trainingOutcomeText(status, message) {
  if (status === "running") {
    return "Training started in the background. It takes about a minute on this server — ask me again in a moment and I will check on it.";
  }
  if (status === "queued") {
    return "Your training run is queued. It will train in your own workspace, leaving the shared model alone. Ask me how it's going anytime.";
  }
  return message || "Training did not start.";
}

function isTrainStartRequest(question) {
  return /\b(start training|retrain|train(ing)? now|fit a model|train (a |the |my )?model)\b/i.test(
    question || ""
  );
}

function isCsvTrainRequest(question) {
  return /\b(train on my csv|upload (a |my )?csv|train on (a |this |my )?csv)\b/i.test(
    question || ""
  );
}

function formatBytesCap(bytes) {
  const number = asNumber(bytes);
  if (number == null) return "a small size limit";
  if (number >= 1_000_000) {
    const mb = Math.round((number / 1_000_000) * 10) / 10;
    return `${mb} MB`;
  }
  const kb = Math.max(1, Math.round(number / 1000));
  return `${kb} KB`;
}

function capLine(limits) {
  if (!limits) {
    return "Training runs are short and files are size-capped so this shared server stays on a small plan.";
  }
  return (
    `Runs are capped at ${limits.max_epochs} epochs and ${limits.max_run_seconds} seconds, ` +
    `and a CSV must stay under ${formatBytesCap(limits.max_dataset_bytes)}, ` +
    "so this shared server stays on a small plan."
  );
}

async function loadTrainLimits() {
  try {
    const data = await fetchJson("/workspace/limits");
    return data && data.limits ? data.limits : null;
  } catch {
    return null;
  }
}

function openSignUpModal() {
  openSignInModal();
  if (state.account) return;
  document.getElementById("sign-in-form").hidden = true;
  document.getElementById("sign-up-form").hidden = false;
  const field = document.getElementById("sign-up-email");
  if (field) field.focus();
}

function promptCsvPicker() {
  const input = document.getElementById("csv-train-file");
  if (!input) return;
  input.value = "";
  input.click();
}

function attachReplyActions(message, buttons) {
  const actions = message.querySelector(".message-actions");
  if (!actions) return;
  for (const [label, action] of buttons || []) {
    actions.append(makeButton(label, action));
  }
  scrollToBottom();
}

async function resumeCsvTrainIfPending() {
  if (!state.csvTrainPending || !state.account) return;
  state.csvTrainPending = false;
  closeSignInModal();
  const limits = await loadTrainLimits();
  const message = addReply(
    "You're in. Choose a CSV with a header row and at least 32 numeric values in the column you want to forecast. " +
      capLine(limits)
  );
  attachReplyActions(message, [["Choose a CSV", promptCsvPicker]]);
  promptCsvPicker();
}

async function csvTrainIntro() {
  const limits = await loadTrainLimits();
  const caps = capLine(limits);
  if (!state.account) {
    state.csvTrainPending = true;
    return {
      text:
        "I can train a small model on a CSV in your private workspace, then forecast what comes next. " +
        "Create a free account (or sign in), choose a file with a header row, pick the numeric column to learn, and I’ll queue a capped run. " +
        caps +
        " Nothing is started until you upload a file.",
      actions: [
        ["Create a free account", openSignUpModal],
        ["Sign in", openSignInModal],
      ],
    };
  }
  setTimeout(promptCsvPicker, 0);
  return {
    text:
      "Choose a CSV with a header row. I’ll list the numeric columns, you pick one, and I’ll train a small model in your private workspace. " +
      caps,
    actions: [["Choose a CSV", promptCsvPicker]],
  };
}

async function uploadCsvFile(file) {
  const response = await fetch(
    `/workspace/datasets?name=${encodeURIComponent(file.name || "dataset.csv")}`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: authHeaders({ "Content-Type": "text/csv" }),
      body: file,
    }
  );
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
  }
  if (!response.ok) {
    const error = new Error(errorMessage(response, data, text));
    error.status = response.status;
    throw error;
  }
  return data;
}

async function startDatasetTrain(datasetId, column) {
  const pending = addMessage("assistant", `Queueing a training run on “${column}”…`);
  try {
    const result = await fetchJson(`/workspace/datasets/${datasetId}/train`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_column: column }),
    });
    pending.remove();
    state.csvTrainJobId = result.id;
    addReply(
      `Training is queued in your private workspace on the “${result.target_column}” column. ` +
        `${capLine(result.limits)} I’ll post the first forecast here when the run finishes. ` +
        "Ask me how the run is going anytime."
    );
    watchTraining();
    refreshExperiments().catch(() => {});
    refreshWorkspace().catch(() => {});
  } catch (error) {
    pending.remove();
    addReply(`Training did not start. ${error.message}`);
  }
}

async function handleCsvTrainFile(file) {
  if (!state.account) {
    state.csvTrainPending = true;
    const message = addReply(
      "Training needs a free account first. Create one, then I’ll ask for the CSV again."
    );
    attachReplyActions(message, [
      ["Create a free account", openSignUpModal],
      ["Sign in", openSignInModal],
    ]);
    return;
  }
  addMessage("user", `Upload ${file.name || "dataset.csv"}`);
  const pending = addMessage("assistant", "Uploading your CSV…");
  try {
    const data = await uploadCsvFile(file);
    pending.remove();
    await refreshWorkspace().catch(() => {});
    const columns = (data.columns || []).filter((column) => column.usable);
    if (!columns.length) {
      addReply(
        "I need a CSV with a header row and at least 32 numeric values in one column. Empty files and non-numeric columns can’t be trained."
      );
      return;
    }
    if (data.pca) {
      state.lastPca = data.pca;
      renderPcaReport(data.pca);
    }
    if (columns.length === 1) {
      addReply(
        `I found a numeric column named “${columns[0].name}” (${columns[0].numeric_rows} rows). I’ll train a small capped model on it now.`
      );
      await startDatasetTrain(data.id, columns[0].name);
      return;
    }
    const suggested = data.suggested_target;
    const names = columns.map((column) => column.name).join(", ");
    const pcaLine =
      data.pca && data.pca.summary
        ? ` Column check (PCA): ${data.pca.summary}`
        : "";
    const message = addReply(
      `I found these numeric columns: ${names}.${pcaLine} Which should I train on?`
    );
    attachReplyActions(
      message,
      columns.map((column) => [
        column.name === suggested ? `${column.name} (suggested)` : column.name,
        () => startDatasetTrain(data.id, column.name),
      ])
    );
  } catch (error) {
    pending.remove();
    if (error.status === 401) {
      state.account = null;
      state.csvTrainPending = true;
      refreshAuthModal();
      const message = addReply(
        "Training needs a free account first. Create one, then I’ll ask for the CSV again."
      );
      attachReplyActions(message, [
        ["Create a free account", openSignUpModal],
        ["Sign in", openSignInModal],
      ]);
      return;
    }
    addReply(`I could not use that file. ${error.message}`);
  }
}

async function announceCsvTrainResult(status) {
  if (status.status === "failed") {
    const detail = status.result && status.result.error;
    addReply(`Training finished with an error. ${detail || "The run failed."}`);
    return;
  }
  const modelId = status.result && status.result.model_id;
  if (!modelId) {
    addReply("Training finished. Ask me about the run if you want the results.");
    refreshWorkspace().catch(() => {});
    return;
  }
  try {
    const forecast = await fetchJson(`/workspace/models/${modelId}/predict-latest`, {
      method: "POST",
    });
    const value = Array.isArray(forecast.prediction)
      ? forecast.prediction[0]
      : forecast.prediction;
    const column = forecast.target_column || "value";
    const lines = [
      `Training finished. My model forecasts the next “${column}” value as ${formatMetric(value)}. ` +
        "That forecast is from your trained model, not Henad™ or Nous. The run and this prediction are in your private workspace under Tools.",
    ];
    const band = uncertaintyText(forecast.uncertainty);
    if (band) lines.push(band);
    const why = whyExplanationText(forecast);
    if (why) lines.push(why);
    try {
      const metrics = await fetchJson(`/workspace/models/${modelId}/metrics`);
      if (metrics && typeof metrics.comparison === "string" && metrics.comparison) {
        lines.push(metrics.comparison);
      }
    } catch {
      // The point forecast still stands when the backtest is unavailable.
    }
    const message = addPersonalModelReply(lines.join("\n\n"));
    attachReplyActions(message, [
      ["Use My model in chat", () => setPersonalModel(modelId)],
      ["Stay with Henad™ & Nous", () => setPersonalModel(null)],
    ]);
    refreshWorkspace().catch(() => {});
  } catch (error) {
    addReply(
      `Training finished, but I could not build the first forecast. ${error.message} ` +
        "Ask me about the run if you want the results."
    );
  }
}

async function trainReply(question) {
  if (isCsvTrainRequest(question)) {
    return csvTrainIntro();
  }
  if (!isTrainStartRequest(question)) {
    return {
      text:
        "I can train a small model on a CSV in your private workspace. Attach a CSV or say “train on my data” to start. Until then, nothing is started.",
    };
  }
  let current = null;
  try {
    current = await fetchJson("/training/status");
  } catch {
    // Fall through and just try to start a run.
  }
  if (current && current.status === "running") {
    return {
      text: "A training run is already in progress. Give it about a minute, then ask me again for the status.",
    };
  }
  try {
    const result = await fetchJson("/train", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config_path: "config/config.yaml" }),
    });
    state.training = result;
    watchTraining();
    return { text: trainingOutcomeText(result.status, result.message) };
  } catch (error) {
    if (error.status === 401) {
      return {
        text:
          "Training needs an account. Create a free one and you can train on your own data in a private workspace — the reply lands in My workspace under Tools.",
        actions: [["Sign in", openSignInModal]],
      };
    }
    return { text: `Training did not start. ${error.message}` };
  }
}

async function voiceReply() {
  try {
    const status = await fetchVoiceStatus();
    state.voiceStatus = status;
    renderVoicePanel();
    if (!status.signed_in) {
      return {
        text:
          "Every reply here has a small speaker button. Press it and my voice reads the answer aloud. Reading text is always free; Henad's voice comes with Henad Plus, and a free account starts with a small allowance.",
        actions: [["Sign in", openSignInModal]],
      };
    }
    if (status.owner_unlimited) {
      return {
        text: "You are signed in as the owner, so Henad's voice is unlimited for you. Press any speaker button to listen.",
      };
    }
    const balance = status.balance || {};
    if (status.subscribed) {
      return {
        text:
          `${(status.plan && status.plan.name) || "Henad Plus"} includes Henad's voice. You have ${Number(
            balance.total || 0
          ).toLocaleString()} characters left this month. Press any speaker button to listen.`,
      };
    }
    return {
      text:
        `You have ${Number(balance.free || 0).toLocaleString()} free characters of Henad's voice left. ` +
        (isNativeApp()
          ? "Henad Plus ($9/month, 60,000 voice characters a month) or Henad Pro ($19/month, 150,000) brings voice back, with no packs to buy. Press any speaker button to listen."
          : "Henad Plus ($9/month, 60,000 voice characters a month) or Henad Pro ($19/month, 150,000) brings voice back, with no packs to buy. Press any speaker button to listen, or subscribe to keep going."),
      actions:
        !isNativeApp() && status.checkout_available
          ? [["Subscribe", startSubscribe]]
          : webCheckoutOffered()
            ? [["Subscribe on the web", startSubscribe]]
            : [],
    };
  } catch (error) {
    return { text: `I could not check Henad's voice right now. ${error.message}` };
  }
}

function helpReply() {
  return {
    text:
      "Here is what I can actually do, in plain words:\n" +
      "• Weather — a live forecast (high, low, rain, and conditions in °F) for a place you name, or your approximate location\n" +
      "• Markets and crypto — a live price for a ticker or coin, with the caveat that it is not advice\n" +
      "• Moon phase, near-Earth approaches, and the solar system\n" +
      "• Sample models — try the Central Park, AAPL, Bitcoin, near-Earth, or moon illumination starters. No account needed. These are historical samples, not live forecasts\n" +
      "• Training a small model on your CSV — use the Train on my CSV chip for the one-click flow\n" +
      "• Henad's voice — the speaker button on each reply, once you have an account. Voice comes with Henad Plus; text stays free\n" +
      "• General questions — a short AI answer, within a daily free allowance\n\n" +
      "If the AI allowance is used up, I will say so and still help with the live topics and sample models above.",
  };
}

function greetReply() {
  return {
    text:
      "Hello! I am Henad. Ask me for a live weather forecast, a market or crypto price, the moon, space, or a general question. You can also try a sample model with no account, or train a model on your data. What would you like to know?",
  };
}

const INTENTS = [
  {
    name: "greet",
    test: /^\s*(hi|hello|hey|yo|good (morning|afternoon|evening))\b/i,
    handler: greetReply,
  },
  {
    name: "help",
    test: /\b(what can you do|what do you do|how do (i|you) use|help me|what are you)\b/i,
    handler: helpReply,
  },
  {
    name: "demo",
    test: /\btry\b[\s\S]{0,80}\bsample\b/i,
    handler: sampleModelReply,
  },
  { name: "moon", test: /\b(moon|lunar|eclipse)\b/i, handler: moonReply },
  {
    name: "space",
    test: /\b(asteroid|near.?earth|close to earth|outer space|in space|space (news|weather|junk|station)|satellites?|comet)\b/i,
    handler: spaceReply,
  },
  {
    name: "solar",
    test: /\b(solar system|planet|planets|jupiter|saturn|mars|venus|mercury)\b/i,
    handler: solarReply,
  },
  {
    name: "crypto",
    test: /\b(crypto|bitcoin|btc|ethereum|eth)\b/i,
    handler: (question) => forecastReply("crypto", question),
  },
  {
    name: "markets",
    test: /\b(stock|stocks|market|markets|s&p|nasdaq|aapl|share price)\b/i,
    handler: (question) => forecastReply("markets", question),
  },
  {
    name: "weather",
    test: /\b(weather|temperature|rainfall|humidity|climate|how hot|how cold|rain|snow|sunny)\b/i,
    handler: (question) => forecastReply("weather", question),
  },
  {
    name: "voice",
    test: /\b(henad(?:'s)? voice|gq( voice)?|voice credit|henad plus|read (it |this |that )?aloud|speaker button|text to speech)\b/i,
    handler: voiceReply,
  },
  {
    name: "train",
    test: /\b(train(ing)?|retrain|fit a model)\b/i,
    handler: trainReply,
  },
];

function matchIntent(question) {
  for (const intent of INTENTS) {
    if (intent.test.test(question)) return intent;
  }
  return null;
}

// Unhinged is never on by default. It lives in memory for this page only and
// starts off on every load, every new chat, and every opened chat. Nothing
// saved (storage, URL, history) turns it on; only the user flipping the switch.
let unhingedOn = false;

function chatMode() {
  return unhingedOn ? "unhinged" : "normal";
}

/* ------------------------------------------------------------ reply pace */

/* Grok-style Fast / Expert switch. Fast shortens the selected host's answer;
 * Both still has Henad first, then Nous. Expert gives the fuller answer for
 * the selected host. Sent as `reply_mode` on every chat call; the server
 * treats a missing pace as legacy behaviour. */
const REPLY_MODE_KEY = "henadReplyMode";
let replyModeState = "fast";
try {
  const saved = localStorage.getItem(REPLY_MODE_KEY);
  if (saved === "expert" || saved === "fast") replyModeState = saved;
} catch {
  // Storage blocked: Fast stays the default for this page.
}

function selectedReplyMode() {
  return replyModeState;
}

function setReplyMode(mode) {
  replyModeState = mode === "expert" ? "expert" : "fast";
  try {
    localStorage.setItem(REPLY_MODE_KEY, replyModeState);
  } catch {
    // The pick still applies until the page reloads.
  }
  for (const [id, value] of [["reply-mode-fast", "fast"], ["reply-mode-expert", "expert"]]) {
    const button = document.getElementById(id);
    if (button) button.setAttribute("aria-pressed", replyModeState === value ? "true" : "false");
  }
}

/* ------------------------------------------------------------- dictation */

/* Separate mic button: browser speech recognition into the chat box only.
 * It never sends anything and never starts Talk. Browsers without the API
 * (Firefox, iPhone Safari outside Talk's recorder path) hide the button. */
const dictation = { recognition: null, active: false, base: "" };

function stopDictation() {
  const recognition = dictation.recognition;
  dictation.recognition = null;
  dictation.active = false;
  const button = document.getElementById("dictate-btn");
  if (button) {
    button.classList.remove("is-listening");
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-label", "Dictate into the chat box");
  }
  if (recognition) {
    recognition.onend = null;
    recognition.onresult = null;
    recognition.onerror = null;
    try {
      recognition.stop();
    } catch {
      // Already stopped.
    }
  }
}

function startDictation() {
  const Recognition = speechRecognitionCtor();
  const input = document.getElementById("chat-input");
  const button = document.getElementById("dictate-btn");
  if (!Recognition || !input || talk.active) return;
  dictation.base = input.value ? `${input.value.replace(/\s+$/, "")} ` : "";
  const recognition = new Recognition();
  dictation.recognition = recognition;
  dictation.active = true;
  recognition.lang = "en-US";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.onresult = (event) => {
    let finalText = "";
    let interimText = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const text = result && result[0] ? String(result[0].transcript || "") : "";
      if (result && result.isFinal) finalText += text;
      else interimText += text;
    }
    input.value = `${dictation.base}${finalText}${interimText}`;
    if (finalText) dictation.base = input.value.replace(/\s+$/, "") + " ";
    resizeComposer();
  };
  recognition.onerror = () => stopDictation();
  recognition.onend = () => {
    if (dictation.recognition === recognition) stopDictation();
    input.focus();
  };
  if (button) {
    button.classList.add("is-listening");
    button.setAttribute("aria-pressed", "true");
    button.setAttribute("aria-label", "Stop dictation");
  }
  try {
    recognition.start();
  } catch {
    stopDictation();
  }
}

const NORMAL_PLACEHOLDER = "What do you want to understand?";
const UNHINGED_PLACEHOLDER =
  "Unhinged is on. Ask anything. I'll roast the forecast and keep every number exact.";
const ASK_UNAVAILABLE =
  "I could not reach the general-answer model right now. I can still help with live weather, market prices, the moon, near-Earth space, and training.";

function setChatMode(mode) {
  unhingedOn = mode === "unhinged";
  const on = unhingedOn;
  const button = document.getElementById("unhinged-toggle");
  if (button) {
    button.setAttribute("aria-checked", on ? "true" : "false");
    button.classList.toggle("is-on", on);
    const label = button.querySelector(".switch-label");
    if (label) label.textContent = on ? "Unhinged on" : "Unhinged off";
    button.title = on ? "Unhinged is on. Tap to turn it off." : "Unhinged is off. Tap to turn it on.";
  }
  const gear = document.getElementById("chat-mode-btn");
  if (gear) {
    gear.classList.toggle("is-unhinged", on);
    const who = typeof selectedHost === "function" ? selectedHost() : "both";
    const hostBit = who === "both" ? "Both hosts" : who === "cohost" ? (typeof CO_HOST_NAME === "string" ? CO_HOST_NAME : "Nous") : "Henad™";
    gear.title = on ? `Chat mode: ${hostBit}, Unhinged on` : `Chat mode: ${hostBit}`;
  }
  const input = document.getElementById("chat-input");
  if (input) input.placeholder = on ? UNHINGED_PLACEHOLDER : NORMAL_PLACEHOLDER;
}

function chatHistoryPayload() {
  const log = chatLog();
  if (!log) return [];
  const messages = [...log.querySelectorAll(".message")].slice(-8);
  const history = [];
  for (const message of messages) {
    if (message.classList.contains("duo")) {
      for (const card of message.querySelectorAll(".host-card")) {
        const said = String(card.dataset.speech || "").trim();
        if (!said) continue;
        const tag = card.dataset.host === "cohost" ? `[${CO_HOST_NAME}] ` : "";
        history.push({ role: "assistant", content: `${tag}${said}`.slice(0, 500) });
      }
      continue;
    }
    const role = message.classList.contains("user")
      ? "user"
      : message.classList.contains("assistant")
        ? "assistant"
        : null;
    if (!role) continue;
    const bubble = message.querySelector(".bubble");
    const text = bubble ? String(message.dataset.speech || bubble.textContent).trim() : "";
    if (!text || text === "One moment — checking…") continue;
    const tag = role === "assistant" && message.dataset.host === "cohost" ? `[${CO_HOST_NAME}] ` : "";
    history.push({ role, content: `${tag}${text}`.slice(0, 500) });
  }
  return history;
}

/** Dual JSON or a Both `hosts` array. Null when this body is a single-host reply. */
async function duoOrDualFromJson(data) {
  if (!data || typeof data !== "object") return null;
  if (data.dual && window.henadDual) {
    if (removePendingReply) removePendingReply();
    const view = await window.henadDual.renderAll(data.dual);
    clearNotice();
    const synth = data.dual.synthesis;
    return {
      streamed: true,
      text: (synth && synth.answer) || String(data.text || ""),
      spoken: (view && view.spoken) || null,
    };
  }
  if (Array.isArray(data.hosts) && data.hosts.length) {
    // Both mode: Henad's answer, plus the co-host's addition or own take when
    // she had one (she skips when there is nothing useful to add).
    const duo = data.hosts
      .map((entry) => {
        const one = normalizeAskResult(entry, "");
        if (!one || !one.text) return null;
        return {
          ...one,
          hostId: entry.host_id === "cohost" ? "cohost" : "henad",
          modelId: entry.capped ? "" : String(entry.model_id || ""),
          capped: Boolean(entry.capped),
          mode: entry.mode === "add" || entry.mode === "take" ? entry.mode : "",
        };
      })
      .filter(Boolean);
    if (duo.length) return { ...duo[0], duo };
  }
  return null;
}

/** A host's own words only: lines written under the other host's label never reach that card. */
function hostText(hostId, text) {
  const value = String(text == null ? "" : text);
  return window.HenadHostTurn ? window.HenadHostTurn.ownTurnOnly(value, hostId === "cohost" ? "cohost" : "henad") : value;
}

function normalizeAskResult(result, facts) {
  rememberVoiceBudget(result);
  const rawText = result && typeof result.text === "string" ? result.text.trim() : "";
  const text = result && !result.capped && rawText ? hostText(result.host_id, rawText) : rawText;
  const toolsUsed = Array.isArray(result && result.tools_used)
    ? result.tools_used.filter((name) => typeof name === "string" && name.trim())
    : [];
  if (result && result.capped) return { text, capped: true, toolsUsed };
  if (facts && !(result && result.model === true)) return { text, failed: true, toolsUsed };
  if (text) {
    return {
      text,
      voiceResting: Boolean(result && result.voice_resting),
      voiceMessage: typeof result.voice_message === "string" ? result.voice_message : "",
      toolsUsed,
      ...agentReplyExtras(result),
    };
  }
  return null;
}

async function askLive(question, options) {
  const facts = options && typeof options.facts === "string" ? options.facts : "";
  const payload = { question, mode: chatMode(), reply_mode: selectedReplyMode() };
  if (facts) payload.facts = facts;
  payload.host = selectedHost();
  if (talkAskPending) {
    // Lets the server use a per-host Talk model when one is configured.
    payload.talk = true;
    talkAskPending = false;
  }
  if (window.henadAbilities) Object.assign(payload, window.henadAbilities.takeChatExtras());
  // Projects / web search toggle (features.js): project_id for a new chat, etc.
  if (window.henadFeatures && typeof window.henadFeatures.chatExtras === "function") {
    Object.assign(payload, window.henadFeatures.chatExtras());
  }
  const history = chatHistoryPayload();
  if (history.length) payload.history = history;
  if (currentThreadId) payload.thread_id = currentThreadId;
  const talking = payload.talk === true;
  // Dual Thinking (Collaborative / Debate) rides on Both mode; Talk stays on the relay.
  if (payload.host === "both" && !payload.talk && window.henadDual) {
    const dualFields = window.henadDual.payload ? window.henadDual.payload() : null;
    if (dualFields) Object.assign(payload, dualFields);
  }
  if ((payload.host === "both" || talking) && window.ReadableStream && window.TextDecoder) {
    // Both hosts stream in: her opener first, then Henad, then her note.
    // Talk also streams a single host so TTS can start on the first sentence.
    payload.stream = true;
    try {
      abortDuoStream();
      duoStreamAbort = new AbortController();
      const response = await fetch("/agent/chat", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
        signal: duoStreamAbort.signal,
      });
      const type = response.headers.get("Content-Type") || "";
      applyGuestRemainingHeader(response);
      if (!response.ok && isGuest() && (response.status === 429 || response.status === 403)) {
        // A guest refusal must not fall through to a second, counted request.
        const data = await response.json().catch(() => null);
        if (data && (data.guest_limit || data.signup_required)) {
          guest.remaining = 0;
          updateGuestBanner();
          return { text: data.text || data.error || "You've used your 3 free messages.", guestLimited: true };
        }
      }
      if (response.ok && type.includes("ndjson") && response.body) {
        return talking && payload.host !== "both" ? await consumeTalkStream(response) : await consumeDuoStream(response);
      }
      if (response.ok) {
        // Reminders, images and similar asks still come back as plain JSON.
        const data = await response.json();
        if (window.HenadBong) window.HenadBong.noteState(data);
        if (data && typeof data.thread_id === "string" && data.thread_id.trim()) currentThreadId = data.thread_id.trim();
        // Dual / Both JSON still has a lead `text`. Handle those shapes before
        // treating the body as a single-host reply, or Nous never gets spoken.
        const duoOrDual = await duoOrDualFromJson(data);
        if (duoOrDual) return duoOrDual;
        const normalized = normalizeAskResult(data, facts);
        if (normalized) return normalized;
      }
    } catch (error) {
      if (error && error.name === "AbortError") {
        return { text: "", streamed: true, aborted: true };
      }
      // Fall through to the plain request below.
    }
    delete payload.stream;
  }
  try {
    const agentResult = await fetchJson("/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (agentResult && typeof agentResult.thread_id === "string" && agentResult.thread_id.trim()) {
      currentThreadId = agentResult.thread_id.trim();
      void refreshRemoteChatHistory();
    }
    if (window.HenadBong) window.HenadBong.noteState(agentResult);
    const duoOrDual = await duoOrDualFromJson(agentResult);
    if (duoOrDual) return duoOrDual;
    if (agentResult && agentResult.dual_notice && window.henadDual) {
      window.henadDual.createView().handle({ stage: "dual_notice", notice: agentResult.dual_notice });
    }
    const normalized = normalizeAskResult(agentResult, facts);
    if (normalized) {
      if (agentResult && agentResult.host_id === "cohost") normalized.hostId = "cohost";
      return normalized;
    }
  } catch (error) {
    if (guestSignupError(error)) {
      // Never bypass the guest count via the signed-in fallback path.
      guest.remaining = 0;
      updateGuestBanner();
      const data = error.data || {};
      return { text: data.text || data.error || error.message || "You've used your 3 free messages.", guestLimited: true };
    }
    // Fall back to the unchanged /live/ask path when the agent route fails.
  }
  try {
    const livePayload = { question, mode: chatMode(), reply_mode: selectedReplyMode(), host: selectedHost() };
    if (facts) livePayload.facts = facts;
    const result = await fetchJson("/live/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(livePayload),
    });
    const normalized = normalizeAskResult(result, facts);
    if (normalized) return normalized;
  } catch (error) {
    return { text: (error && error.message) || ASK_UNAVAILABLE, failed: true };
  }
  return { text: ASK_UNAVAILABLE, failed: true };
}

// Multi-step asks ("get X, forecast it, chart it, then explain") go straight to
// the agent so every step runs; the quick local intents only do one thing.
function isMultiStepAsk(question) {
  const text = String(question || "");
  if (/\b(then|and then|after that)\b/i.test(text)) return true;
  const steps = [
    /\b(forecast|predict)/i,
    /\b(chart|graph|plot)\b/i,
    /\b(csv|spreadsheet|export)\b/i,
    /\b(explain|why)\b/i,
    /\b(simulat\w*|what[\s-]if|scenario|cold snap|heat wave)\b/i,
    /\b(back-?test|accuracy)\b/i,
    /\b(compar\w*|versus|vs\.?)\b/i,
    /\b(last|past)\s+\d+\s+(days?|weeks?)\b/i,
    /\btrain\b/i,
  ];
  return steps.filter((pattern) => pattern.test(text)).length >= 2;
}

function agentReplyExtras(result) {
  const extras = {};
  if (result && result.chart && Array.isArray(result.chart.labels) && Array.isArray(result.chart.series)) {
    extras.chart = result.chart;
  }
  if (result && Array.isArray(result.sources) && result.sources.length) extras.sources = result.sources;
  // A host's backup engine answered: explain it plainly (the engine is never named).
  if (result && result.backup && typeof result.backup_note === "string") extras.backupNote = result.backup_note;
  const csv = result && result.csv;
  if (csv && typeof csv.text === "string" && csv.text) {
    const filename = typeof csv.filename === "string" && csv.filename ? csv.filename : "henad-data.csv";
    extras.actions = [
      ["⬇ Download CSV", () => downloadText(csv.text, filename, "text/csv;charset=utf-8")],
    ];
  }
  return extras;
}

/* --------------------------------------------------------- personal model */

/* A user's trained model is separate from the default hosts: it lives in
 * their private workspace, is always labelled "My model", and only answers
 * when the user explicitly switches to it. Henad™ and Nous stay the default;
 * the bar above the composer is the one-tap way back. Reset (in Train) puts
 * My model back to blank and never touches the defaults. */
const PERSONAL_MODEL_KEY = "henadPersonalModelId";
let personalModelId = null;
let personalModels = [];
try {
  personalModelId = localStorage.getItem(PERSONAL_MODEL_KEY) || null;
} catch {
  personalModelId = null;
}

function personalModelActive() {
  return Boolean(personalModelId);
}

function setPersonalModel(modelId) {
  personalModelId = modelId || null;
  try {
    if (personalModelId) localStorage.setItem(PERSONAL_MODEL_KEY, personalModelId);
    else localStorage.removeItem(PERSONAL_MODEL_KEY);
  } catch {
    // The switch still applies until the page reloads.
  }
  updatePersonalModelUi();
}

function updatePersonalModelUi() {
  const bar = document.getElementById("personal-model-bar");
  if (bar) bar.hidden = !personalModelActive();
  const status = document.getElementById("personal-model-status");
  if (status) {
    status.textContent = personalModelActive()
      ? "My model is on in chat. Its answers carry a “My model” badge; Henad™ and Nous are unchanged."
      : personalModels.length
        ? `${personalModels.length} personal model${personalModels.length === 1 ? "" : "s"} in your workspace. Henad™ and Nous are answering (default).`
        : "No personal model yet. Train on your CSV and it will appear here.";
  }
  const useBtn = document.getElementById("personal-model-use");
  if (useBtn) useBtn.disabled = !personalModels.length;
}

function addPersonalModelReply(text) {
  const message = document.createElement("div");
  message.className = "message assistant personal-model-message";
  const head = document.createElement("div");
  head.className = "personal-model-head-row";
  const badge = document.createElement("span");
  badge.className = "personal-model-badge";
  badge.textContent = "My model";
  const label = document.createElement("span");
  label.className = "personal-model-label";
  label.textContent = "Your trained model — not Henad™ or Nous";
  head.append(badge, label);
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  appendLinkedText(bubble, String(text || ""));
  const actions = document.createElement("div");
  actions.className = "message-actions";
  message.append(head, bubble, actions);
  chatLog().append(message);
  scrollToBottom();
  return message;
}

async function personalModelAnswer() {
  try {
    const forecast = await fetchJson(`/workspace/models/${encodeURIComponent(personalModelId)}/predict-latest`, {
      method: "POST",
    });
    const value = Array.isArray(forecast.prediction) ? forecast.prediction[0] : forecast.prediction;
    const column = forecast.target_column || "value";
    const lines = [
      `My model forecasts the next “${column}” value as ${formatMetric(value)}. That is from your training data only — Henad™ and Nous did not make this forecast.`,
    ];
    const band = uncertaintyText(forecast.uncertainty);
    if (band) lines.push(band);
    return { text: lines.join("\n\n"), personalModel: true };
  } catch (error) {
    return {
      text: `My model could not make a forecast just now. ${error.message || error} You can reset it in Train, or tap “Back to Henad™ & Nous” above the chat box.`,
      personalModel: true,
    };
  }
}

async function answer(question) {
  if (personalModelActive()) return personalModelAnswer();
  if (window.henadAbilities && window.henadAbilities.hasPendingFile()) return askLive(question);
  if (isMultiStepAsk(question)) return askLive(question);
  const intent = matchIntent(question);
  if (!intent) return askLive(question);
  if (chatMode() !== "unhinged") return intent.handler(question);
  if (intent.name === "greet" || intent.name === "help") return askLive(question);
  const factual = await intent.handler(question);
  const facts = factual && typeof factual.text === "string" ? factual.text.trim() : "";
  if (!facts) return factual;
  const rewritten = await askLive(question, { facts });
  if (!rewritten || rewritten.capped || rewritten.failed || !rewritten.text) return factual;
  return { ...factual, text: rewritten.text, toolsUsed: rewritten.toolsUsed };
}

const KNOWLEDGE_TOOLS = new Set(["web_search", "wiki_summary", "read_page"]);

/** Plain-language note when a host's backup engine answered this turn. */
function showBackupNote(message, note) {
  if (!message || !note || message.querySelector(".backup-note")) return;
  const line = document.createElement("p");
  line.className = "backup-note";
  line.setAttribute("role", "note");
  const label = document.createElement("b");
  label.textContent = "Backup answered · ";
  line.append(label, document.createTextNode(String(note)));
  const bubble = message.querySelector(".bubble") || message;
  bubble.after(line);
}
window.henadShowBackupNote = showBackupNote;

/** Tiny "Searched N sources" line; tap to see the links. */
function showSources(message, sources) {
  if (!message || !Array.isArray(sources) || !sources.length) return;
  const bubble = message.querySelector(".bubble");
  if (!bubble) return;
  // Visible citation chips (1 · site) so sources are one tap away.
  const valid = sources.filter((item) => item && typeof item.url === "string" && /^https?:\/\//.test(item.url)).slice(0, 8);
  if (!valid.length) return;
  const chips = document.createElement("div");
  chips.className = "source-chips";
  valid.slice(0, 4).forEach((item, index) => {
    const chip = document.createElement("a");
    chip.className = "source-chip";
    chip.href = item.url;
    chip.target = "_blank";
    chip.rel = "noopener noreferrer nofollow";
    let site = "";
    try {
      site = new URL(item.url).hostname.replace(/^www\./, "").replace(/^en\.(m\.)?wikipedia\.org$/, "Wikipedia");
    } catch {
      site = "source";
    }
    chip.title = String(item.title || item.url).slice(0, 160);
    chip.textContent = `${index + 1} · ${site}`;
    chips.append(chip);
  });
  bubble.append(chips);
  const details = document.createElement("details");
  details.className = "sources-line";
  const summary = document.createElement("summary");
  summary.textContent = `Searched ${valid.length} source${valid.length === 1 ? "" : "s"}`;
  details.append(summary);
  for (const [index, item] of valid.entries()) {
    const anchor = document.createElement("a");
    anchor.href = item.url;
    anchor.textContent = `${index + 1}. ${String(item.title || item.url).slice(0, 120)}`;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer nofollow";
    details.append(anchor);
  }
  bubble.append(details);
}

function showToolsUsed(message, toolsUsed) {
  if (!message || !Array.isArray(toolsUsed) || !toolsUsed.length) return;
  const actions = message.querySelector(".message-actions");
  if (!actions) return;
  const unique = [...new Set(toolsUsed.map((name) => String(name).trim()).filter(Boolean))].filter(
    (name) => !KNOWLEDGE_TOOLS.has(name)
  );
  for (const name of unique.slice(0, 4)) {
    const chip = document.createElement("span");
    chip.className = "tool-used-chip";
    chip.textContent = `used: ${name}`;
    actions.append(chip);
  }
}

/* ------------------------------------------------ two hosts (Henad + co-host) */

function selectedHost() {
  try {
    const raw = localStorage.getItem(HOST_PICK_KEY);
    if (raw && HOST_CHOICES.some((choice) => choice.key === raw)) return raw;
  } catch {
    // Storage can be blocked; both hosts stay the default.
  }
  return "both";
}

function renderHostPicker() {
  const box = document.getElementById("host-picker");
  if (!box) return;
  const current = selectedHost();
  box.replaceChildren();
  for (const choice of HOST_CHOICES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `host-pick host-pick-${choice.key}`;
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", choice.key === current ? "true" : "false");
    button.textContent = choice.label;
    button.title =
      choice.key === "both"
        ? `Henad™ and ${CO_HOST_NAME} both answer`
        : `Only ${choice.label} answers`;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      try {
        localStorage.setItem(HOST_PICK_KEY, choice.key);
      } catch {
        // The pick still applies until the page reloads.
      }
      renderHostPicker();
      if (window.henadDual) window.henadDual.renderPicker();
      if (typeof setChatMode === "function") setChatMode(chatMode());
    });
    box.append(button);
  }
}

/** Fill every spot that shows the co-host's name from CO_HOST_NAME. */
function applyCohostName() {
  document.querySelectorAll("[data-cohost-name]").forEach((node) => {
    node.textContent = CO_HOST_NAME;
  });
  const label = document.querySelector('label[for="chat-input"]');
  if (label) label.textContent = `Ask Henad and ${CO_HOST_NAME}`;
}

// Henad's name shows as a trademark in labels; the co-host's does not.
function hostLabel(hostId) {
  return hostId === "cohost" ? CO_HOST_NAME : "Henad™";
}

function hostVoiceKey(hostId) {
  return hostId === "cohost" ? "female" : "gq";
}

function hostAvatar(hostId) {
  const avatar = document.createElement("span");
  avatar.className = `host-avatar host-avatar-${hostId}`;
  avatar.setAttribute("aria-hidden", "true");
  const img = document.createElement("img");
  img.src =
    hostId === "henad"
      ? "/assets/brand/henad-o.webp"
      : "/assets/brand/nous-symbol-256.webp";
  img.alt = "";
  avatar.append(img);
  return avatar;
}

/** The host's talking shape: Henad's amber diamond, Nous's rose ring + orbiting dot.
 * Always visible at rest; it moves while that host is replying or talking. */
function hostMeter(hostId) {
  const id = hostId === "cohost" ? "cohost" : "henad";
  const meter = document.createElement("span");
  meter.className = `voice-meter voice-meter-${id}`;
  meter.dataset.host = id;
  meter.setAttribute("aria-hidden", "true");
  const meterShape = document.createElement("span");
  meterShape.className = "voice-meter-shape";
  meter.append(meterShape);
  if (id === "cohost") {
    const dot = document.createElement("span");
    dot.className = "voice-meter-dot";
    meter.append(dot);
  }
  return meter;
}

/** Brief "replying" motion on a reply that lands all at once. */
function pulseReplying(element, ms = 1400) {
  if (!element || prefersReducedMotion()) return;
  element.classList.add("is-speaking");
  window.setTimeout(() => element.classList.remove("is-speaking"), ms);
}

function buildHostCard(hostId, modelId) {
  const card = document.createElement("article");
  card.className = `host-card host-${hostId}`;
  card.dataset.host = hostId;
  const head = document.createElement("header");
  head.className = "host-card-head";
  const name = document.createElement("span");
  name.className = "host-name";
  name.textContent = hostLabel(hostId);
  head.append(hostAvatar(hostId), name);
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const actions = document.createElement("div");
  actions.className = "message-actions";
  card.append(head, bubble, actions);
  return card;
}

function sleepMs(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Type a host's answer in, then swap in the linked text. Reduce Motion: instant. */
async function revealCardText(card, text) {
  const bubble = card.querySelector(".bubble");
  const value = String(text || "");
  card.classList.add("is-speaking");
  if (!prefersReducedMotion() && value.length) {
    const steps = Math.min(36, Math.max(6, Math.ceil(value.length / 18)));
    const chunk = Math.ceil(value.length / steps);
    for (let at = chunk; at < value.length; at += chunk) {
      bubble.textContent = value.slice(0, at);
      scrollToBottom();
      await sleepMs(22);
    }
  }
  bubble.replaceChildren();
  appendLinkedText(bubble, value);
  card.classList.remove("is-speaking");
  scrollToBottom();
}

function finishHostCard(card, reply) {
  const text = String(reply.text || "");
  card.dataset.speech = text.replace(MARKDOWN_LINK, "$1");
  card.dataset.replyText = text;
  if (reply.chart) {
    const host = document.createElement("div");
    host.className = "chart-host";
    card.querySelector(".bubble").append(host);
    charts.renderLineChart(host, reply.chart);
  }
  showToolsUsed(card, reply.toolsUsed);
  showSources(card, reply.sources);
  showBackupNote(card, reply.backupNote);
  if (reply.actions) {
    const actions = card.querySelector(".message-actions");
    for (const [label, action] of reply.actions) actions.append(makeButton(label, action));
  }
  if (window.henadAbilities) window.henadAbilities.decorateReply(card, text);
  // Owner training buttons collect each host's own answers.
  if (window.henadTraining) window.henadTraining.decorateReply(card, text);
}

function duoRow() {
  const message = document.createElement("div");
  message.className = "message assistant duo";
  const row = document.createElement("div");
  row.className = "duo-row";
  message.append(row);
  chatLog().append(message);
  return { message, row };
}

/**
 * One "both" answer, top to bottom: the co-host's short opener, Henad's main
 * answer card, then her optional note ("adds") or her own take. Each card's
 * text types in when it arrives. Stacks the same on desktop and iPhone.
 */
function createDuoView() {
  let message = null;
  let row = null;
  let notice = null;
  const ensure = () => {
    if (message) return;
    const made = duoRow();
    message = made.message;
    row = made.row;
    message.classList.add("solo");
  };
  return {
    async add(stage, reply) {
      if (reply.capped) {
        // A limit notice is not either host speaking: show it plainly, no host or model label.
        notice = addMessage("assistant", String(reply.text || ""));
        scrollToBottom();
        return notice;
      }
      ensure();
      const hostId = reply.hostId === "cohost" ? "cohost" : "henad";
      const card = buildHostCard(hostId, reply.modelId);
      const label = card.querySelector(".host-name");
      if (hostId === "cohost" && stage === "opener") {
        card.classList.add("host-opener");
      } else if (hostId === "cohost" && stage === "follow") {
        if (reply.mode === "add") {
          card.classList.add("host-note");
          if (label) label.textContent = `${CO_HOST_NAME} adds`;
        } else if (label) {
          label.textContent = `${CO_HOST_NAME}'s take`;
        }
      } else if (hostId === "henad") {
        card.classList.add("host-main");
      }
      row.append(card);
      const hasBothHosts = Boolean(row.querySelector(".host-henad") && row.querySelector(".host-cohost"));
      message.classList.toggle("solo", !hasBothHosts);
      message.classList.toggle("has-both", hasBothHosts);
      scrollToBottom();
      await revealCardText(card, reply.text);
      finishHostCard(card, reply);
      return card;
    },
    get element() {
      return message || notice;
    },
  };
}

function stageOf(entry, index) {
  if (entry && (entry.stage === "opener" || entry.stage === "main" || entry.stage === "follow")) return entry.stage;
  if (entry && entry.hostId !== "cohost") return "main";
  return index === 0 ? "opener" : "follow";
}

/** Non-streamed "both" reply (or a co-host-only reply): same layout, all at once. */
async function showDuoReply(replies) {
  const view = createDuoView();
  const segments = [];
  for (let index = 0; index < replies.length; index += 1) {
    const reply = replies[index];
    const card = await view.add(stageOf(reply, index), reply);
    segments.push({
      text: String(reply.text || ""),
      voice: hostVoiceKey(reply.hostId === "cohost" ? "cohost" : "henad"),
      element: card || null,
    });
  }
  clearNotice();
  let spoken = Promise.resolve();
  if (segments.some((seg) => seg.text)) {
    const mine = talk.active ? talk.turn : speechGen;
    if (talk.active && talk.state === "listening") setTalkState("thinking");
    spoken = speakTalkTurn(segments)
      .then(async () => {
        if (window.HenadBong) await window.HenadBong.playHit();
      })
      .catch(() => {
        if (talk.active && mine === talk.turn) startListening();
      });
  } else if (window.HenadBong) {
    spoken = window.HenadBong.playHit();
  }
  segments.spoken = spoken;
  return segments;
}

/**
 * Talk playlist fed while answers stream in: the co-host's opener plays while
 * Henad is still writing, then Henad, then her note. Clips go through the one
 * audio queue, so nothing overlaps, and the mic opens only after the last one.
 */
function createTalkPlaylist() {
  const mine = talk.active ? talk.turn : speechGen;
  let unitKind = talk.active ? "live" : "expert";
  let unit = null;
  const ensureUnit = () => { if (!unit) unit = newVoiceUnit(unitKind); return unit; };
  const items = [];
  let closed = false;
  let wake = null;
  const poke = () => {
    if (wake) {
      const resolve = wake;
      wake = null;
      resolve();
    }
  };
  const prefetch = (item) => {
    if (!item || item.clipPromise) return;
    const spoken = speechPlainText(item.text);
    item.clipPromise = fetchVoiceClip(spoken, item.voice, ensureUnit()).catch(() => ({ status: 0 }));
  };
  const done = (async () => {
    for (;;) {
      if (!speechIsLive(mine)) return;
      if (!items.length) {
        if (closed) break;
        if (talk.active && talk.state !== "thinking") setTalkState("thinking");
        await new Promise((resolve) => {
          wake = resolve;
        });
        continue;
      }
      items.forEach(prefetch);
      const first = items[0];
      if (first && first.clipPromise) await first.clipPromise;
      if (!speechIsLive(mine)) return;
      // If the next line's audio is already in, play the pair with a light handoff overlap.
      if (items.length >= 2 && conversationPlayer) {
        const batch = items.splice(0, Math.min(items.length, 2));
        const outcome = await speakConversationTurn(
          batch.map((queued) => ({ text: queued.text, voice: queued.voice, element: queued.element || null })),
          mine,
          ensureUnit(),
        );
        if (!speechIsLive(mine)) return;
        if (outcome === "conversation") continue;
        if (outcome === "stale") return;
        let batchOutcome = "ended";
        for (const queued of batch) {
          batchOutcome = await speakTalkSegment(queued.text, queued.voice, false, queued.element || null, ensureUnit());
          if (!speechIsLive(mine)) return;
          if (batchOutcome !== "ended" && batchOutcome !== "skipped") break;
        }
        if (batchOutcome === "error" && talk.voiceFailStreak < VOICE_FAIL_LIMIT) continue;
        if (batchOutcome !== "ended" && batchOutcome !== "skipped") return;
        continue;
      }
      const item = items.shift();
      const outcome = await speakTalkSegment(item.text, item.voice, false, item.element || null, ensureUnit());
      if (!speechIsLive(mine)) return;
      if (outcome === "error" && talk.voiceFailStreak < VOICE_FAIL_LIMIT) continue;
      if (outcome !== "ended" && outcome !== "skipped") return;
    }
    if (talk.active && mine === talk.turn && talk.state !== "listening") startListening();
  })();
  return {
    setUnitKind(kind) { if (!unit && VOICE_UNIT_CEILINGS[kind]) unitKind = kind; },
    push(text, voice, element) {
      if (typeof text === "string" && text.trim()) {
        const item = { text, voice, element: element || null };
        items.push(item);
        prefetch(item);
      }
      poke();
    },
    close() {
      closed = true;
      poke();
    },
    done,
  };
}

/** Abort the in-flight Both/debate stream (barge-in or a new question). */
let duoStreamAbort = null;
function abortDuoStream() {
  if (!duoStreamAbort) return;
  try {
    duoStreamAbort.abort();
  } catch {
    // Already aborted.
  }
  duoStreamAbort = null;
}

function debateStreamStillLive(mine) {
  const live = speechIsLive(mine);
  if (window.HenadConversation && typeof window.HenadConversation.debateStreamLive === "function") {
    return window.HenadConversation.debateStreamLive(live);
  }
  return live;
}

/** Read the NDJSON "both" stream: render (and speak) each answer as it lands. */
async function consumeDuoStream(response) {
  const mine = talk.active ? talk.turn : speechGen;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const view = createDuoView();
  const playlist = createTalkPlaylist();
  if (talk.active && talk.state === "listening") setTalkState("thinking");
  let buffer = "";
  let mainText = "";
  let anyText = "";
  let failed = "";
  let dualView = null;
  const spokenHosts = new Set();
  const handle = async (line) => {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!entry || typeof entry !== "object") return;
    if (typeof entry.thread_id === "string" && entry.thread_id.trim()) currentThreadId = entry.thread_id.trim();
    if (entry.stage === "error") {
      failed = typeof entry.text === "string" ? entry.text : ASK_UNAVAILABLE;
      return;
    }
    if (entry.stage === "done" || entry.stage === "start") {
      rememberVoiceBudget(entry);
      if (window.HenadBong) window.HenadBong.noteState(entry);
      if (entry.timing) console.log(JSON.stringify({ event: "client.timing", ...entry.timing, pace: entry.pace }));
      return;
    }
    if (entry.stage === "bong_hit") {
      if (window.HenadBong) window.HenadBong.noteState(entry);
      return;
    }
    if (entry.stage === "thinking") {
      playThinkingClip(entry.host_id === "cohost" ? "cohost" : "henad");
      return;
    }
    if (entry.stage === "sentence" && typeof entry.text === "string" && entry.text.trim()) {
      const hostId = entry.host_id === "cohost" ? "cohost" : "henad";
      if (removePendingReply) removePendingReply();
      playlist.push(entry.text, hostVoiceKey(hostId));
      spokenHosts.add(hostId);
      return;
    }
    if (typeof entry.stage === "string" && entry.stage.startsWith("dual_")) {
      // Dual Thinking: each host turn is spoken as it lands (Henad™ in Henad's voice, Nous in hers),
      // through the same Talk playlist and voice caps. Synthesis is queued only when short.
      if (!window.henadDual) return;
      if (removePendingReply) removePendingReply();
      if (!dualView) {
        playlist.setUnitKind("dual");
        window.henadDualSpeak = (hostId, text, element) =>
          playlist.push(text, hostVoiceKey(hostId === "cohost" ? "cohost" : "henad"), element);
        dualView = window.henadDual.createView();
      }
      await dualView.handle(entry);
      if (entry.stage === "dual_synthesis" && entry.synthesis) mainText = String(entry.synthesis.answer || "");
      if (entry.stage === "dual_message" && entry.message && !anyText) anyText = String(entry.message.text || "");
      return;
    }
    const reply = normalizeAskResult(entry, "");
    if (!reply || !reply.text) return;
    const hostId = entry.host_id === "cohost" ? "cohost" : "henad";
    if (removePendingReply) removePendingReply();
    if (playlist && !spokenHosts.has(hostId)) playlist.push(reply.text, hostVoiceKey(hostId));
    if (hostId === "henad") mainText = reply.text;
    anyText = anyText || reply.text;
    if (window.henadOrbView && window.henadOrbView.setSentiment) window.henadOrbView.setSentiment(reply.text);
    await view.add(entry.stage, {
      ...reply,
      hostId,
      modelId: entry.capped ? "" : String(entry.model_id || ""),
      capped: Boolean(entry.capped),
      mode: entry.mode === "add" || entry.mode === "take" ? entry.mode : "",
    });
  };
  try {
    for (;;) {
      if (!debateStreamStillLive(mine)) {
        try {
          await reader.cancel();
        } catch {
          // Stream already closed.
        }
        break;
      }
      const { value, done } = await reader.read();
      if (!debateStreamStillLive(mine)) {
        try {
          await reader.cancel();
        } catch {
          // Stream already closed.
        }
        break;
      }
      if (value) buffer += decoder.decode(value, { stream: true });
      const split = window.HenadHostTurn ? window.HenadHostTurn.splitLines(buffer) : null;
      if (split) {
        buffer = split.rest;
        for (const line of split.lines) {
          if (!debateStreamStillLive(mine)) break;
          await handle(line);
        }
      } else {
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          if (!debateStreamStillLive(mine)) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) await handle(line);
        }
      }
      if (done) break;
    }
    if (debateStreamStillLive(mine) && buffer.trim()) await handle(buffer.trim());
  } catch {
    // Barge-in or a new question cancels the fetch; keep turns already shown.
  } finally {
    if (window.henadDualSpeak) window.henadDualSpeak = undefined;
    if (playlist) playlist.close();
    duoStreamAbort = null;
  }
  const aborted = !debateStreamStillLive(mine);
  if (aborted) {
    if (removePendingReply) removePendingReply();
    if (currentThreadId) void refreshRemoteChatHistory();
    return { streamed: true, aborted: true, text: mainText || anyText, spoken: playlist ? playlist.done : null };
  }
  if (playlist) await playlist.done;
  if (window.HenadBong) await window.HenadBong.playHit();
  if (!view.element && !(dualView && dualView.element && dualView.element.querySelector(".dt-takes, .dt-synth"))) {
    if (removePendingReply) removePendingReply();
    addReply(failed || ASK_UNAVAILABLE);
  }
  if (currentThreadId) void refreshRemoteChatHistory();
  clearNotice();
  return { streamed: true, text: mainText || anyText, spoken: playlist ? playlist.done : null };
}

/** Single-host Talk stream: speak each complete sentence as it arrives. */
async function consumeTalkStream(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const playlist = createTalkPlaylist();
  if (talk.active && talk.state === "listening") setTalkState("thinking");
  let buffer = "";
  let text = "";
  let failed = "";
  let spokeSentences = false;
  let replyMessage = null;
  const showText = (value) => {
    const clean = String(value || "").trim();
    if (!clean) return;
    if (removePendingReply) removePendingReply();
    if (!replyMessage) replyMessage = addReply(clean);
    else {
      const bubble = replyMessage.querySelector(".bubble");
      if (bubble) bubble.textContent = clean;
      replyMessage.dataset.speech = clean;
    }
  };
  const handle = async (line) => {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!entry || typeof entry !== "object") return;
    if (typeof entry.thread_id === "string" && entry.thread_id.trim()) currentThreadId = entry.thread_id.trim();
    if (entry.stage === "error") {
      failed = typeof entry.text === "string" ? entry.text : ASK_UNAVAILABLE;
      return;
    }
    if (entry.stage === "done" || entry.stage === "start") {
      rememberVoiceBudget(entry);
      if (window.HenadBong) window.HenadBong.noteState(entry);
      if (entry.timing) console.log(JSON.stringify({ event: "client.timing", ...entry.timing, pace: entry.pace }));
      return;
    }
    if (entry.stage === "bong_hit") {
      if (window.HenadBong) window.HenadBong.noteState(entry);
      return;
    }
    if (entry.stage === "sentence" && typeof entry.text === "string" && entry.text.trim()) {
      text = text ? `${text} ${entry.text.trim()}` : entry.text.trim();
      showText(text);
      playlist.push(entry.text, hostVoiceKey(entry.host_id === "cohost" ? "cohost" : "henad"));
      spokeSentences = true;
      return;
    }
    const reply = normalizeAskResult(entry, "");
    if (!reply || !reply.text) return;
    // A bong command streams both hosts even when Talk is on a single picker.
    text = !spokeSentences && text && text !== reply.text ? `${text} ${reply.text}` : reply.text;
    showText(text);
    if (!spokeSentences) playlist.push(reply.text, hostVoiceKey(entry.host_id === "cohost" ? "cohost" : "henad"));
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      const split = window.HenadHostTurn ? window.HenadHostTurn.splitLines(buffer) : null;
      if (split) {
        buffer = split.rest;
        for (const line of split.lines) await handle(line);
      } else {
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) await handle(line);
        }
      }
      if (done) break;
    }
    if (buffer.trim()) await handle(buffer.trim());
  } finally {
    playlist.close();
  }
  await playlist.done;
  if (window.HenadBong) await window.HenadBong.playHit();
  if (!text) {
    if (removePendingReply) removePendingReply();
    addReply(failed || ASK_UNAVAILABLE);
  }
  if (currentThreadId) void refreshRemoteChatHistory();
  clearNotice();
  return { streamed: true, text: text || failed, spoken: playlist.done };
}

/** Reopened chat: put a saved co-host reply next to the Henad reply before it. */
function attachSavedCohostReply(text) {
  const log = chatLog();
  const last = log && log.lastElementChild;
  let row = null;
  if (last && last.classList.contains("duo") && !last.querySelector(".host-cohost")) {
    row = last.querySelector(".duo-row");
  } else if (last && last.classList.contains("assistant") && !last.classList.contains("duo")) {
    const henadText = hostText("henad", last.dataset.replyText || last.dataset.speech || "");
    last.remove();
    const made = duoRow();
    row = made.row;
    const henadCard = buildHostCard("henad", "");
    appendLinkedText(henadCard.querySelector(".bubble"), henadText);
    row.append(henadCard);
    finishHostCard(henadCard, { text: henadText });
  } else {
    const made = duoRow();
    made.message.classList.add("solo");
    row = made.row;
  }
  text = hostText("cohost", text);
  const card = buildHostCard("cohost", "");
  appendLinkedText(card.querySelector(".bubble"), text);
  row.append(card);
  const parentMsg = row.closest(".message.duo");
  if (parentMsg && row.querySelector(".host-henad") && row.querySelector(".host-cohost")) {
    parentMsg.classList.remove("solo");
    parentMsg.classList.add("has-both");
  }
  finishHostCard(card, { text });
  scrollToBottom();
}

/** One card of a reopened Both answer, styled like the live stream. */
function appendSavedHostCard(row, hostId, savedText, stage) {
  const text = hostText(hostId, savedText);
  const card = buildHostCard(hostId, "");
  const label = card.querySelector(".host-name");
  if (stage === "opener") card.classList.add("host-opener");
  else if (stage === "main") card.classList.add("host-main");
  else if (stage === "add") {
    card.classList.add("host-note");
    if (label) label.textContent = `${CO_HOST_NAME} adds`;
  } else if (stage === "take" && label) label.textContent = `${CO_HOST_NAME}'s take`;
  appendLinkedText(card.querySelector(".bubble"), text);
  row.append(card);
  const parentMsg = row.closest(".message.duo");
  if (parentMsg && row.querySelector(".host-henad") && row.querySelector(".host-cohost")) {
    parentMsg.classList.remove("solo");
    parentMsg.classList.add("has-both");
  }
  finishHostCard(card, { text });
  return card;
}

/* --------------------------------------------------- speaking meter */

/* Small audio-reactive shape beside the speaking host. Driven from the
 * playing audio itself: an AnalyserNode per host (the overlap player's Web
 * Audio graph, or a MediaElementSource on the sequential <audio> player
 * sharing that same context). Henad gets an amber diamond that pulses with
 * amplitude; Nous a rose ring whose dot orbits faster/brighter with the
 * dominant frequency. One rAF loop, fftSize 2048, only while a host talks;
 * prefers-reduced-motion gets a still shape. */
const voiceMeter = {
  raf: 0,
  host: null,
  meter: null,
  elementAnalyser: null,
  elementSource: null,
  timeData: null,
  freqData: null,
};

function elementAnalyser() {
  try {
    if (voiceMeter.elementAnalyser) return voiceMeter.elementAnalyser;
    const audio = talk.player;
    const ctx = conversationPlayer && conversationPlayer._context ? conversationPlayer._context() : null;
    if (!audio || !ctx || ctx.state !== "running") return null;
    voiceMeter.elementSource = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.75;
    voiceMeter.elementSource.connect(analyser);
    analyser.connect(ctx.destination);
    voiceMeter.elementAnalyser = analyser;
    return analyser;
  } catch {
    return null;
  }
}

function meterLevel(analyser) {
  if (!analyser) return { amp: 0, freq: 0 };
  if (!voiceMeter.timeData || voiceMeter.timeData.length !== analyser.fftSize) {
    voiceMeter.timeData = new Uint8Array(analyser.fftSize);
    voiceMeter.freqData = new Uint8Array(analyser.frequencyBinCount);
  }
  analyser.getByteTimeDomainData(voiceMeter.timeData);
  let sum = 0;
  for (let i = 0; i < voiceMeter.timeData.length; i += 1) {
    const v = (voiceMeter.timeData[i] - 128) / 128;
    sum += v * v;
  }
  const amp = Math.min(1, Math.sqrt(sum / voiceMeter.timeData.length) * 3.2);
  analyser.getByteFrequencyData(voiceMeter.freqData);
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < voiceMeter.freqData.length; i += 1) {
    weighted += i * voiceMeter.freqData[i];
    total += voiceMeter.freqData[i];
  }
  const freq = total > 0 ? Math.min(1, weighted / total / voiceMeter.freqData.length) : 0;
  return { amp, freq };
}

function stopVoiceMeter() {
  if (voiceMeter.raf) cancelAnimationFrame(voiceMeter.raf);
  voiceMeter.raf = 0;
  if (voiceMeter.meter) {
    voiceMeter.meter.classList.remove("is-synth");
    voiceMeter.meter.style.setProperty("--vm-amp", "0");
    voiceMeter.meter.style.setProperty("--vm-freq", "0");
  }
  voiceMeter.host = null;
  voiceMeter.meter = null;
}

function startVoiceMeter(hostId, card) {
  stopVoiceMeter();
  const meter = card ? card.querySelector(".voice-meter") : null;
  if (!meter) return;
  voiceMeter.host = hostId;
  voiceMeter.meter = meter;
  if (prefersReducedMotion()) {
    meter.style.setProperty("--vm-amp", "0.35");
    meter.style.setProperty("--vm-freq", "0.3");
    return;
  }
  const tick = () => {
    if (voiceMeter.meter !== meter) return;
    let overlapAnalyser = null;
    try {
      overlapAnalyser = conversationPlayer && conversationPlayer.analyserFor ? conversationPlayer.analyserFor(hostId) : null;
    } catch {
      overlapAnalyser = null;
    }
    const overlap = meterLevel(overlapAnalyser);
    const fallback = overlap.amp > 0.01 ? null : elementAnalyser();
    const level = overlap.amp > 0.01 ? overlap : meterLevel(fallback);
    // No analyser yet (audio graph not ready): keep the shape lively with CSS motion.
    meter.classList.toggle("is-synth", !overlapAnalyser && !fallback);
    meter.style.setProperty("--vm-amp", level.amp.toFixed(3));
    meter.style.setProperty("--vm-freq", level.freq.toFixed(3));
    voiceMeter.raf = requestAnimationFrame(tick);
  };
  voiceMeter.raf = requestAnimationFrame(tick);
}

/** Light up whichever host is talking in Talk mode. */
function markSpeakingHost(voice) {
  document.body.classList.toggle("talk-henad", voice === "gq");
  document.body.classList.toggle("talk-cohost", voice === "female");
  document.body.classList.toggle("orb-henad-talking", voice === "gq");
  document.body.classList.toggle("orb-nous-talking", voice === "female");
  const log = chatLog();
  if (!log) return;
  log.querySelectorAll(".host-card.is-talking, .host-reply.is-talking").forEach((card) => card.classList.remove("is-talking"));
  if (!voice) {
    stopVoiceMeter();
    return;
  }
  const hostId = voice === "female" ? "cohost" : "henad";
  const replies = log.querySelectorAll(".message.assistant");
  const newest = replies[replies.length - 1];
  let card = null;
  if (newest && newest.classList.contains("duo")) card = newest.querySelector(`.host-${hostId}`);
  else if (newest && newest.classList.contains(`host-reply-${hostId}`)) card = newest;
  if (!card) {
    const duos = log.querySelectorAll(".message.duo");
    const latest = duos[duos.length - 1];
    card = latest && latest.querySelector(`.host-${hostId}`);
  }
  if (!card) {
    const cards = log.querySelectorAll(voice === "female" ? ".host-card.host-cohost" : ".host-card.host-henad");
    card = cards[cards.length - 1] || null;
  }
  if (card) {
    card.classList.add("is-talking");
    startVoiceMeter(hostId, card);
  } else {
    stopVoiceMeter();
  }
}

let henadQuestionBusy = false;
/** Removes the "One moment" placeholder once the first streamed answer lands. */
let removePendingReply = null;
/** Set while a spoken Talk question is on its way to the server. */
let talkAskPending = false;
/** Bumps when a new typed question starts, so an older clip is dropped. */
let speechGen = 0;

function beginReplySpeech() {
  speechGen += 1;
  abortDuoStream();
  if (ambient) ambient.reset();
  // Retry voice each question; 401 / 402 / 429 will turn it off again if needed.
  talk.voiceOff = false;
  talk.voiceFailStreak = 0;
  if (!talk.active) stopTalkAudio();
  return talk.active ? talk.turn : speechGen;
}

function speechIsLive(mine) {
  return talk.active ? mine === talk.turn : mine === speechGen;
}

let firstAudioClock = 0;

function markTurnAudioStart() {
  firstAudioClock = Date.now();
}

function logFirstAudio() {
  if (!firstAudioClock) return;
  console.log(JSON.stringify({ event: "client.timing", first_audio_ms: Date.now() - firstAudioClock }));
  firstAudioClock = 0;
}

async function handleQuestion(question) {
  markTurnAudioStart();
  if (isGuest()) {
    if (guest.remaining != null && guest.remaining <= 0) {
      showGuestPrompt();
      return "";
    }
    // Optimistic mirror of the server count; the server is authoritative
    // and will answer 429 if this device/IP or the daily pool is spent.
    guestSendCount += 1;
    if (guest.remaining != null) {
      guest.remaining = Math.max(0, guest.remaining - 1);
      updateGuestBanner();
    }
  }
  beginReplySpeech();
  addMessage("user", question);
  const pending = addMessage("assistant", "One moment — checking…");
  removePendingReply = () => {
    pending.remove();
    removePendingReply = null;
  };
  henadQuestionBusy = true;
  setHenadMotion("thinking");
  try {
    const reply = await answer(question);
    pending.remove();
    removePendingReply = null;
    if (reply && reply.streamed) {
      // Already shown (and, in Talk, spoken) as it streamed.
      if (reply.aborted) return reply.text || "";
      if (isGuest() && guest.remaining === 0) showGuestPrompt();
      return reply.spoken ? { spoken: reply.spoken, text: reply.text } : reply.text || "";
    }
    if ((reply && reply.guestLimited) || (isGuest() && guest.remaining === 0)) showGuestPrompt();
    if (reply && reply.personalModel) {
      // My model answers under its own badge and is never spoken as a host.
      addPersonalModelReply(reply.text);
      return reply.text || "";
    }
    if (Array.isArray(reply.duo) && reply.duo.length) {
      const segments = await showDuoReply(reply.duo);
      if (talk.active) {
        return { spoken: segments.spoken || Promise.resolve(), text: segments.map((seg) => seg.text).join(" ") };
      }
      return segments;
    }
    if (reply.hostId === "cohost") {
      const segments = await showDuoReply([reply]);
      if (talk.active) {
        return { spoken: segments.spoken || Promise.resolve(), text: segments.map((seg) => seg.text).join(" ") };
      }
      return segments;
    }
    const replyMessage = addReply(reply.text, reply.chart);
    showToolsUsed(replyMessage, reply.toolsUsed);
    showSources(replyMessage, reply.sources);
    showBackupNote(replyMessage, reply.backupNote);
    if (reply.actions) {
      const actions = replyMessage.querySelector(".message-actions");
      for (const [label, action] of reply.actions) {
        actions.append(makeButton(label, action));
      }
      scrollToBottom();
    }
    clearNotice();
    const replyText = typeof reply.text === "string" ? reply.text : "";
    // Speak typed answers on their own. A spoken Talk question is already in
    // the "thinking" state and is spoken from onTalkUtterance, so skip it here.
    if (replyText && !isGuest() && (!talk.active || talk.state === "listening")) {
      const mine = talk.active ? talk.turn : speechGen;
      if (talk.active && talk.state === "listening") setTalkState("thinking");
      speakTalkTurn(replyText)
        .then(async () => {
          if (window.HenadBong) await window.HenadBong.playHit();
        })
        .catch(() => {
          if (talk.active && mine === talk.turn) startListening();
        });
    }
    return replyText;
  } catch (error) {
    pending.remove();
    addReply(`Something went wrong on my side. ${error.message || error}`);
    reportError(error);
    return "";
  } finally {
    henadQuestionBusy = false;
    if (talk.state !== "speaking" && talk.state !== "thinking") setHenadMotion("idle");
    // After each guest reply, re-read the server count so the banner decrements right away.
    if (isGuest() && !state.preview) refreshGuestStatus().catch(() => {});
  }
}

/* ------------------------------------------------- images & charts (Phase 4) */

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const IMAGE_MAX_SIDE = 1280;
const IMAGE_MAX_BYTES = 1400000;
const IMAGE_TRAIN_MIN_POINTS = 32;
const pendingImage = { dataUrl: "", name: "" };

function firstImageFile(files) {
  if (!files) return null;
  for (const file of files) {
    if (file && typeof file.type === "string" && file.type.startsWith("image/")) return file;
  }
  return null;
}

function promptImagePicker() {
  const input = document.getElementById("image-attach-file");
  if (!input) return;
  input.value = "";
  input.click();
}

function dataUrlBytes(dataUrl) {
  const comma = dataUrl.indexOf(",");
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.floor((base64.length * 3) / 4);
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That file does not look like an image."));
    image.src = src;
  });
}

/** Downsize big photos in the browser so uploads stay small and cheap. */
async function prepareImage(file) {
  if (!IMAGE_TYPES.includes(file.type)) {
    throw new Error("Use a PNG, JPEG, WebP, or GIF image.");
  }
  const original = await readAsDataUrl(file);
  const image = await loadImageElement(original);
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  if (longest <= IMAGE_MAX_SIDE && dataUrlBytes(original) <= IMAGE_MAX_BYTES && file.type !== "image/gif") {
    return original;
  }
  for (const [side, quality] of [
    [IMAGE_MAX_SIDE, 0.88],
    [1024, 0.8],
    [768, 0.72],
  ]) {
    const scale = Math.min(1, side / longest);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const resized = canvas.toDataURL("image/jpeg", quality);
    if (dataUrlBytes(resized) <= IMAGE_MAX_BYTES) return resized;
  }
  throw new Error("That image is too big even after shrinking. Try a smaller screenshot.");
}

async function setPendingImage(file) {
  const box = document.getElementById("image-attachment");
  const thumb = document.getElementById("image-attachment-thumb");
  const name = document.getElementById("image-attachment-name");
  try {
    const dataUrl = await prepareImage(file);
    pendingImage.dataUrl = dataUrl;
    pendingImage.name = file.name || "image";
    if (thumb) thumb.src = dataUrl;
    if (name) name.textContent = pendingImage.name;
    if (box) box.hidden = false;
    const input = document.getElementById("chat-input");
    if (input) {
      input.placeholder = "Ask about this image, or just press Ask";
      input.focus();
    }
    clearNotice();
  } catch (error) {
    clearPendingImage();
    reportError(error);
  }
}

function clearPendingImage() {
  pendingImage.dataUrl = "";
  pendingImage.name = "";
  const box = document.getElementById("image-attachment");
  const thumb = document.getElementById("image-attachment-thumb");
  if (thumb) thumb.removeAttribute("src");
  if (box) box.hidden = true;
  const input = document.getElementById("chat-input");
  if (input) input.placeholder = "Ask about your data, weather, markets… or drop in a chart";
}

function visionDisplayValue(series, value) {
  const number = asNumber(value);
  if (number == null) return null;
  const shown = series && series.unit === "°C" ? celsiusToFahrenheit(number) : number;
  return Math.round(shown * 100) / 100;
}

function visionChart(data) {
  const series = data && data.series;
  const display = data && data.display_series;
  if (!series || !display || !Array.isArray(display.values) || display.values.length < 2) return null;
  const values = display.values.map((value) => asNumber(value));
  const labels = Array.isArray(series.labels) ? series.labels.map((label) => String(label)) : [];
  while (labels.length < values.length) labels.push(String(labels.length + 1));
  const steps = data.forecast && Array.isArray(data.forecast.steps) ? data.forecast.steps : [];
  const pad = new Array(values.length - 1).fill(null);
  const last = values[values.length - 1];
  const median = [...pad, last];
  const low = [...pad, last];
  const high = [...pad, last];
  steps.forEach((step, index) => {
    labels.push(`+${index + 1}`);
    median.push(visionDisplayValue(series, step.p50));
    low.push(visionDisplayValue(series, step.p10));
    high.push(visionDisplayValue(series, step.p90));
  });
  const unit = display.unit ? ` (${display.unit})` : "";
  const chartSeries = [{ name: `${series.name || "From image"}${unit}`, color: "#e8eaed", values }];
  if (steps.length) {
    chartSeries.push({ name: "Quick forecast", color: "#7cffd6", markers: true, values: median });
  }
  return {
    ariaLabel: "Numbers read from the image with a quick forecast",
    labels,
    series: chartSeries,
    bands: steps.length ? [{ name: "Likely range", color: "#7cffd6", low, high }] : [],
    empty: "No numbers to chart.",
  };
}

function visionCsv(data) {
  const series = data.series;
  const display = data.display_series;
  const unit = String(display.unit || "")
    .replace("°", "")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase();
  const column =
    String(series.name || "value")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "value";
  const header = `label,${column}${unit ? `_${unit}` : ""}`;
  const labels = Array.isArray(series.labels) ? series.labels : [];
  const rows = display.values.map((value, index) => {
    const label = String(labels[index] ?? index + 1).replace(/[",\n]/g, " ");
    return `${label},${value}`;
  });
  return `${header}\n${rows.join("\n")}\n`;
}

function downloadText(text, filename, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function addImageUserMessage(question, dataUrl) {
  const message = addMessage("user", question || "Read this image");
  const image = document.createElement("img");
  image.className = "bubble-image";
  image.alt = "Image you attached";
  image.src = dataUrl;
  message.querySelector(".bubble").prepend(image);
  scrollToBottom();
  return message;
}

async function handleImageQuestion(question, dataUrl) {
  addImageUserMessage(question, dataUrl);
  const pending = addMessage("assistant", "Reading your image…");
  try {
    const payload = { image: dataUrl, question, mode: chatMode() };
    if (currentThreadId) payload.thread_id = currentThreadId;
    const data = await fetchJson("/agent/vision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    pending.remove();
    if (data && typeof data.thread_id === "string" && data.thread_id.trim()) {
      currentThreadId = data.thread_id.trim();
      void refreshRemoteChatHistory();
    }
    const text = data && typeof data.text === "string" ? data.text.trim() : "";
    const replyMessage = addReply(text || "I couldn't read that image.", visionChart(data));
    showToolsUsed(replyMessage, data && data.tools_used);
    if (data && data.series && data.display_series) {
      const buttons = [
        [
          "Download CSV",
          () => downloadText(visionCsv(data), "image-series.csv", "text/csv;charset=utf-8"),
        ],
      ];
      if (data.display_series.values.length >= IMAGE_TRAIN_MIN_POINTS) {
        buttons.push([
          "Train on this series",
          () =>
            void handleCsvTrainFile(
              new File([visionCsv(data)], "image-series.csv", { type: "text/csv" })
            ),
        ]);
      }
      attachReplyActions(replyMessage, buttons);
    }
    const allowance = data && data.allowance;
    if (allowance && Number(allowance.remaining) <= 2) {
      showHint(
        replyMessage,
        `${allowance.remaining} image read${Number(allowance.remaining) === 1 ? "" : "s"} left today.`
      );
    }
    clearNotice();
    if (text && (!talk.active || talk.state === "listening")) {
      const mine = beginReplySpeech();
      if (talk.active && talk.state === "listening") setTalkState("thinking");
      speakTalkTurn(text).catch(() => {
        if (talk.active && mine === talk.turn) startListening();
      });
    }
    return text;
  } catch (error) {
    pending.remove();
    addReply(`I couldn't read that image. ${error.message || error}`);
    return "";
  }
}

async function loadMultimodalAllowance() {
  const note = document.getElementById("multimodal-allowance");
  if (!note) return;
  try {
    const data = await fetchJson("/agent/vision/limits");
    const allowance = data && data.allowance;
    if (!allowance) return;
    note.textContent = `${allowance.remaining} of ${allowance.limit} image reads left today. Resets at midnight UTC.`;
  } catch {
    note.textContent = "";
  }
}

/* --------------------------------------------------------------- talk mode */

const TALK_UNSUPPORTED =
  "This browser can't use hands-free speech recognition, so Talk mode stays off. You can still type, and the speaker button reads replies in Henad's voice.";
const TALK_NO_CREDIT =
  "You've used up your voice allowance, so I'll answer in text from here. Text stays free — Henad Plus ($9/month) or Henad Pro ($19/month) brings the voice back, and a subscription allowance renews monthly.";
/* Out of voice allowance: the next two voice replies are playful (barks, then a short
   skit) and then voice stays off. The server counts them (POST /voice/degraded). */
const VOICE_OUT_FALLBACK = "You've used up your voice allowance.";
const VOICE_PLAYFUL_BARK_NOTE =
  " Before voice goes quiet, you get two playful replies instead. This first one is Henad and Nous barking.";
const VOICE_PLAYFUL_SKIT_NOTE =
  " This is the second and last playful reply: Henad and Nous argue over who is who. After this, voice stays off until your allowance returns or you upgrade.";
// While the dog barks are on hold, the skit is the only playful reply.
const VOICE_PLAYFUL_ONLY_SKIT_NOTE =
  " Before voice goes quiet, you get one playful reply: Henad and Nous argue over who is who. After this, voice stays off until your allowance returns or you upgrade.";
const VOICE_GLOBAL_BUDGET_MESSAGE =
  "Henad's voice has reached this month's site-wide budget, so voice is pausing for now. Text stays free, and voice returns at the next monthly reset.";
const TALK_VOICE_CAPPED =
  "Voice chat is resting for today, so I'll keep going in text. Keep typing and I'll answer.";
const TALK_HEARING_FAILED = "I couldn't hear that one. Say it again, or type it.";
const TALK_MIC_BLOCKED = "The microphone is blocked. Allow it in the browser, or keep typing.";
const TALK_SIGN_IN =
  "Henad's voice needs a free account, so Talk mode will keep answering in text. Tap Account to sign in; reading stays free.";
const TALK_PLAYBACK_BLOCKED =
  "This browser blocked the voice. Send another question or tap Talk to unlock sound. Text answers keep going.";
const TALK_VOICE_FAILED =
  "Voice is having trouble right now, so I'll keep going in text. Reading stays free.";
const TALK_AFTER_SPEECH_MS = 550;
/** Retry a failed voice clip once, then skip it; stop after this many in a row. */
const VOICE_FAIL_LIMIT = 2;
const VOICE_RETRY_MS = 1200;
/** Beat between Henad finishing and the co-host starting in Talk mode. */
const TALK_HANDOFF_MS = 350;
const TALK_RESTART_MS = 300;
const TALK_PLAYBACK_PAD_MS = 2500;
const TALK_PLAYBACK_MAX_MS = 120000;
// Tiny silent WAV (one silent sample) used only to unlock audio during a tap.
// A zero-sample WAV is not a playable clip on WebKit, so keep the one sample.
const TALK_SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQIAAAAAAA==";

/* Short bundled cues (frontend/talk-on.wav, talk-off.wav): a pleasant rising
 * chime when Talk starts, a softer falling one when it stops. No service,
 * no charge; a blocked or missing clip must never break Talk. */
let talkCueAudio = null;
function playTalkCue(kind) {
  try {
    if (!talkCueAudio) talkCueAudio = new Audio();
    talkCueAudio.src = kind === "off" ? "/assets/talk-off.wav" : "/assets/talk-on.wav";
    talkCueAudio.volume = kind === "off" ? 0.5 : 0.8;
    const played = talkCueAudio.play();
    if (played && typeof played.catch === "function") played.catch(() => {});
  } catch {
    // Sound is a nicety only.
  }
}
/* iPhone Safari only lets audio start from an activation tap: touchend, pointerup
   (touch), click or keydown. A touch pointerdown is NOT one, so an unlock run there
   is silently refused and every later host clip is blocked. */
const AUDIO_GESTURE_EVENTS = ["touchend", "pointerup", "click", "keydown"];

const talk = {
  active: false,
  state: "idle",
  recognition: null,
  audio: null,
  player: null,
  /** True once the shared player has played inside a real activation tap. */
  audioUnlocked: false,
  objectUrl: null,
  turn: 0,
  voiceOff: false,
  voiceFailStreak: 0,
  toldVoice: false,
  toldPlayback: false,
  restartTimer: 0,
  opening: false,
  armed: false,
  autoBound: false,
  overlayBound: false,
  mic: null,
  toldHearing: false,
};

// Hearing: one open microphone for the whole Talk session. Each spoken turn is cut
// out with a simple loudness gate, saved as a small 16 kHz WAV, and sent to
// /agent/transcribe. This works in every browser, including iPhone Safari and
// installed apps, where the built-in speech recognizer is missing or unreliable.
const TALK_STT_RATE = 16000;
const TALK_VAD_MIN_THRESHOLD = 0.012;
const TALK_VAD_MAX_THRESHOLD = 0.08;
const TALK_VAD_START_MS = 120;
const TALK_VAD_END_SILENCE_MS = 1000;
const TALK_VAD_MAX_TURN_MS = 25000;
const TALK_VAD_PREROLL_CHUNKS = 4;
const TALK_MIN_SPEECH_MS = 350;

function talkMicSupported() {
  return Boolean(
    navigator.mediaDevices &&
      navigator.mediaDevices.getUserMedia &&
      (window.AudioContext || window.webkitAudioContext)
  );
}

function talkCanHear() {
  return talkMicSupported() || Boolean(speechRecognitionCtor());
}

function speechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function speechPlainText(value) {
  // Money, dates, and units are normalized on the server before Henad's voice.
  return String(value || "").replace(/\s+/g, " ").trim();
}


function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function setHenadMotion(mode) {
  const body = document.body;
  if (prefersReducedMotion()) {
    body.classList.remove("henad-thinking", "henad-talking", "henad-talk-pulse");
    body.style.removeProperty("--henad-pulse");
    return;
  }
  if (mode === "thinking") {
    body.classList.add("henad-thinking");
    body.classList.remove("henad-talking", "henad-talk-pulse");
    body.style.removeProperty("--henad-pulse");
  } else if (mode === "talking") {
    body.classList.add("henad-talking");
    body.classList.remove("henad-thinking");
  } else {
    body.classList.remove("henad-thinking", "henad-talking", "henad-talk-pulse");
    body.style.removeProperty("--henad-pulse");
  }
}

// Talk pulse is a light CSS animation. It never touches the audio element, so
// voice playback (and the voice picker) stays exactly as it is.
function startTalkPulse() {
  if (prefersReducedMotion()) return;
  document.body.classList.add("henad-talk-pulse");
}

function setTalkState(state) {
  talk.state = state;
  // Only hear while listening; never pick up Henad's own voice or a half-done answer.
  if (talk.mic && state !== "listening") talk.mic.gate = false;
  if (state === "thinking") setHenadMotion("thinking");
  else if (state === "speaking") setHenadMotion("talking");
  else if (!henadQuestionBusy) setHenadMotion("idle");
  const button = document.getElementById("talk-toggle");
  if (!button) return;
  const labels = {
    idle: "Talk",
    armed: "Talk on",
    listening: "Listening",
    thinking: "Thinking",
    speaking: "Speaking",
  };
  const label = labels[state] || "Talk";
  const labelEl = button.querySelector(".talk-label");
  if (labelEl) labelEl.textContent = label;
  else button.textContent = label;
  button.dataset.state = state;
  const on = Boolean(talk.active || talk.armed);
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.setAttribute(
    "aria-label",
    talk.active
      ? `${label}. Tap to stop or interrupt.`
      : talk.armed
        ? "Talk mode is on. Tap to turn off."
        : "Start Talk mode"
  );
  document.body.classList.toggle("talk-armed", Boolean(talk.armed && !talk.active));
  const status = document.getElementById("talk-status");
  if (status) {
    if (talk.armed && !talk.active) {
      status.hidden = false;
      status.textContent = "Talk is on. Tap anywhere to start listening.";
    } else {
      status.hidden = true;
      status.textContent = "";
    }
  }
}

function isAppWrapper() {
  try {
    if (window.Capacitor || window.cordova) return true;
    if (window.navigator && window.navigator.standalone === true) return true;
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) {
      return true;
    }
  } catch {
    // matchMedia can throw in odd test or older environments.
  }
  return false;
}

function isPhoneSurface() {
  if (isAppWrapper()) return true;
  try {
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return true;
  } catch {
    // Ignore unsupportive matchMedia implementations.
  }
  try {
    if (window.matchMedia && window.matchMedia("(max-width: 900px)").matches) return true;
  } catch {
    // Ignore unsupportive matchMedia implementations.
  }
  const ua = String(
    (window.navigator && (window.navigator.userAgent || window.navigator.vendor)) || ""
  );
  return /iPhone|iPod|iPad|Android.+Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua);
}

function voiceChoices() {
  const list = state.voiceStatus && state.voiceStatus.voices;
  return Array.isArray(list) && list.length ? list : DEFAULT_VOICES;
}

// Henad unless the person picked the other voice. Falls back to Henad for any value
// that is not on the list.
function selectedVoice() {
  try {
    const raw = localStorage.getItem(VOICE_PICK_KEY);
    if (raw && voiceChoices().some((choice) => choice.key === raw)) return raw;
  } catch {
    // Storage can be blocked; Henad stays the default.
  }
  return "gq";
}

function renderVoicePickers() {
  const current = selectedVoice();
  document.querySelectorAll("[data-voice-picker]").forEach((box) => {
    box.replaceChildren();
    voiceChoices().forEach((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "voice-picker-option";
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", choice.key === current ? "true" : "false");
      button.textContent = choice.name;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          localStorage.setItem(VOICE_PICK_KEY, choice.key);
        } catch {
          // The pick still applies until the page reloads.
        }
        renderVoicePickers();
      });
      box.append(button);
    });
  });
}

function talkPreference() {
  try {
    const raw = localStorage.getItem(TALK_PREF_KEY);
    if (raw === "on" || raw === "off") return raw;
  } catch {
    // Storage can be blocked; fall through to the default.
  }
  return null;
}

function setTalkPreference(value) {
  try {
    localStorage.setItem(TALK_PREF_KEY, value === "on" ? "on" : "off");
  } catch {
    // The toggle still works for this page when storage is blocked.
  }
}

function shouldAutoArmTalk() {
  // Open like a voice app: start Talk unless the user disconnected.
  return talkPreference() !== "off";
}

function isTalkOffControl(target) {
  if (!target || typeof target.closest !== "function") return false;
  return Boolean(
    target.closest(
      "#talk-toggle, #talk-start-dismiss, #karaoke-follow-voice, .modal-backdrop, #sidebar-toggle, #sidebar, .sidebar-backdrop, .feature-dialog, .history-menu, #canvas-panel"
    )
  );
}

function talkStartOverlay() {
  return document.getElementById("talk-start-overlay");
}

function showTalkStartOverlay() {
  const overlay = talkStartOverlay();
  if (!overlay) return;
  overlay.hidden = false;
}

function hideTalkStartOverlay() {
  const overlay = talkStartOverlay();
  if (!overlay) return;
  overlay.hidden = true;
}

const TALK_AUTO_START_EVENTS = ["pointerup", "touchend", "click"];

function startTalkFromGesture() {
  if (talk.active || talk.opening) return;
  talk.armed = false;
  hideTalkStartOverlay();
  unbindTalkAutoStart();
  setTalkPreference("on");
  unlockTalkAudio();
  beginTalk().catch(() => {
    if (talk.active) stopTalk();
    addReply(TALK_MIC_BLOCKED);
  });
}

function onTalkAutoStartPointer(event) {
  if (!talk.armed || talk.active || talk.opening) return;
  if (!event || event.isTrusted !== true) return;
  // Only activation taps may start Talk: on iPhone a touch pointerdown cannot unlock
  // sound or the mic's AudioContext, so the hosts would stay silent.
  if (event.type === "pointerup" && event.pointerType === "mouse") return;
  if (isTalkOffControl(event && event.target)) return;
  startTalkFromGesture();
}

function bindTalkOverlayControls() {
  if (talk.overlayBound) return;
  talk.overlayBound = true;
  renderVoicePickers();
  const startButton = document.getElementById("talk-start-button");
  if (startButton) {
    startButton.addEventListener("click", (event) => {
      event.preventDefault();
      startTalkFromGesture();
    });
  }
  const dismiss = document.getElementById("talk-start-dismiss");
  if (dismiss) {
    dismiss.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      disarmTalk({ persist: true });
    });
  }
}

function bindTalkAutoStart() {
  bindTalkOverlayControls();
  if (talk.autoBound) return;
  talk.autoBound = true;
  // Not pointerdown: a touch pointerdown is not an activation tap on iPhone.
  for (const type of TALK_AUTO_START_EVENTS) {
    document.addEventListener(type, onTalkAutoStartPointer, true);
  }
}

function unbindTalkAutoStart() {
  if (!talk.autoBound) return;
  talk.autoBound = false;
  for (const type of TALK_AUTO_START_EVENTS) {
    document.removeEventListener(type, onTalkAutoStartPointer, true);
  }
}

function disarmTalk(options = {}) {
  talk.armed = false;
  hideTalkStartOverlay();
  unbindTalkAutoStart();
  if (talk.active || talk.opening) {
    stopTalk();
  } else {
    setTalkState("idle");
  }
  if (options.persist) setTalkPreference("off");
}

function armTalkForPhone() {
  if (!shouldAutoArmTalk()) return;
  if (!talkCanHear()) return;
  talk.armed = true;
  setTalkState("armed");
  bindTalkAutoStart();
  // Native app: try to start immediately. Safari web falls back to one tap.
  if (isAppWrapper()) {
    startTalkFromGesture();
    return;
  }
  showTalkStartOverlay();
}

// Play host clips at the synthesized pace; pitch stays put.
const TALK_PLAYBACK_RATE = 1.0;

/* One audio queue for both hosts. Speech recognition stays off while a host
   talks, but the mic stays live so the user can barge in (talk-queue.js). */
const talkAudioQueue = window.HenadTalkQueue.createAudioQueue({
  onPlaybackStart: () => setTalkMicMuted(true),
  onPlaybackEnd: () => setTalkMicMuted(false),
});

/* Overlapping two-host playback (interruptions, slight overlaps, listener
   sounds, shared laughs) on one shared Web Audio context. The context is
   only created/resumed inside a real tap (see onAudioGesture), which is
   what mobile Safari and the iOS wrapper require; when it is unavailable
   the sequential one-clip-at-a-time path below is used unchanged. */
const conversationPlayer =
  window.HenadOverlapPlayer && typeof window.HenadOverlapPlayer.createPlayer === "function"
    ? window.HenadOverlapPlayer.createPlayer({ window })
    : null;

/* Playful out-of-allowance replies (bark-voice.js): dog barks, then a skit. Bundled clips,
   so they never call the voice service or touch the allowance. Keyed by voice unit (one
   reply), so every part and both hosts of that reply share the same answer. */
const barkVoice =
  window.HenadBarkVoice && typeof window.HenadBarkVoice.createBarkVoice === "function"
    ? window.HenadBarkVoice.createBarkVoice({ window, player: conversationPlayer })
    : null;
const degradedUnits = new Map();

/* Ambient room sounds (ambient-sounds.js): now and then a very quiet door, page turn or chair creak fills the
   gap between one host's voice and the next. Settings live in the AMBIENT_CONFIG block of that file. The sound
   runs inside the one audio queue (so the mic stays muted) and only ever between two real voice clips. */
const ambientPlayer =
  window.HenadAmbient && typeof window.HenadAmbient.createWebPlayer === "function"
    ? window.HenadAmbient.createWebPlayer({ window })
    : null;
const ambient =
  ambientPlayer && typeof window.HenadAmbient.createAmbient === "function"
    ? window.HenadAmbient.createAmbient({
        storage: window.localStorage,
        playSound: (sound, gain) => ambientPlayer.play(sound, gain),
        wrap: (fn) => talkAudioQueue.play(fn),
      })
    : null;

/** Between two turns, with the next voice clip ready: maybe let a room sound play first. Never throws. */
async function ambientBeforeTurn(unit, mine) {
  if (!ambient) return;
  try {
    await ambient.beforeTurn({
      voiceActive: () =>
        speechIsLive(mine) && !isGuest() && !talk.voiceOff && !voiceLimitedNow() && !(unit && degradedUnits.has(unit.id)),
    });
  } catch {
    // A room sound must never hold up or break a host's voice.
  }
}

/** Ask the server whether this out-of-voice reply is a playful one. Null means locked (or unsure). */
async function claimDegradedReply(unit) {
  if (!barkVoice || !unit) return null;
  let data = null;
  try {
    const response = await fetch("/voice/degraded", {
      method: "POST",
      credentials: "same-origin",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ unit_id: unit.id }),
    });
    if (!response.ok) return null;
    data = await response.json();
  } catch {
    return null;
  }
  if (!data || (data.mode !== "bark" && data.mode !== "skit")) return null;
  const entry = { mode: data.mode, skit: Number(data.skit) || 1, skitPlayed: false };
  degradedUnits.set(unit.id, entry);
  const why = typeof data.detail === "string" && data.detail.trim() ? data.detail.trim() : VOICE_OUT_FALLBACK;
  const skitNote = data.barks === false ? VOICE_PLAYFUL_ONLY_SKIT_NOTE : VOICE_PLAYFUL_SKIT_NOTE;
  const reply = addReply(why + (entry.mode === "skit" ? skitNote : VOICE_PLAYFUL_BARK_NOTE));
  const actions = reply.querySelector(".message-actions");
  if (actions) actions.append(makeButton("Subscribe", startSubscribe));
  return entry;
}

/** Session cache for the little listener/laugh clips: fetched once, replayed. */
const soundBlobCache = new Map();

/** Show a listener sound ("hmm", "mm-mm", a chuckle) on the listener's card. */
function showHostReaction(hostId, display) {
  if (!display) return;
  const log = chatLog();
  if (!log) return;
  const selector =
    hostId === "cohost" ? ".host-cohost, .dt-msg-cohost" : ".host-henad, .dt-msg-henad";
  const cards = log.querySelectorAll(selector);
  const card = cards[cards.length - 1];
  if (!card) return;
  let chip = card.querySelector(".host-reaction");
  if (!chip) {
    chip = document.createElement("span");
    chip.className = "host-reaction";
    (card.querySelector(".host-name, .dt-msg-meta") || card).append(chip);
  }
  chip.textContent = display;
  chip.classList.add("is-on");
  window.clearTimeout(chip._nfTimer);
  chip._nfTimer = window.setTimeout(() => chip.classList.remove("is-on"), 1500);
}

/** Fetch one voice clip (main line or little sound) with its word timing. */
async function fetchVoiceClip(spoken, voice, unit) {
  const chunks = splitVoiceText(spoken);
  if (chunks.length > 1) {
    const blobs = [];
    let alignment = null;
    for (const chunk of chunks) {
      const part = await fetchVoiceClip(chunk, voice, unit);
      if (!part.blob) return part;
      blobs.push(part.blob);
      alignment = part.alignment || alignment;
    }
    return { blob: new Blob(blobs, { type: "audio/mpeg" }), alignment };
  }
  let response = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch("/voice/speak", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ text: spoken, voice, timestamps: true, unit_id: unit ? unit.id : undefined, unit_kind: unit ? unit.kind : undefined }),
      });
    } catch {
      response = null;
    }
    if (response && (response.ok || response.status < 500)) break;
    if (attempt === 0) await new Promise((resolve) => window.setTimeout(resolve, VOICE_RETRY_MS));
  }
  if (!response) return { status: 0 };
  if (!response.ok) return { status: response.status };
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      const payload = await response.json();
      if (payload && typeof payload.audio_base64 === "string") {
        const raw = audioBlobFromBase64(payload.audio_base64);
        const blob = window.HenadBong && window.HenadBong.prepareClip ? await window.HenadBong.prepareClip(raw, voice) : raw;
        return { blob, alignment: payload.alignment || null };
      }
    } catch {
      return { status: 0 };
    }
    return { status: 0 };
  }
  const blob = await response.blob();
  if (window.HenadBong && window.HenadBong.prepareClip) {
    return { blob: await window.HenadBong.prepareClip(blob, voice), alignment: null };
  }
  return { blob, alignment: null };
}

/** Merge cues that arrived with the generated messages into the local plan. */
function mergeServerCues(plans, lines) {
  if (!window.HenadConversation) return;
  lines.forEach((line, index) => {
    const cue = line && line.cue;
    const plan = plans[index];
    if (!cue || !plan) return;
    if (cue.backchannel) {
      const normalized = window.HenadConversation.normalizeCue({ ...cue.backchannel, role: "backchannel" });
      if (normalized) {
        plan.backchannels = [{ ...normalized, by: cue.backchannel.by === "cohost" ? "cohost" : "henad" }];
      }
    }
    if (cue.interruptsPrev) {
      plan.interruptsPrev = cue.interruptsPrev;
      plan.overlapSec = 0;
    } else if (cue.overlapSec) {
      plan.overlapSec = cue.overlapSec;
    }
    if (cue.laughWith) {
      const normalized = window.HenadConversation.normalizeCue({ ...cue.laughWith, role: "laugh" });
      if (normalized) plan.laughWith = { ...normalized, hosts: ["henad", "cohost"] };
    }
  });
}

/**
 * Play a two-host exchange with the human touches: the next host sometimes
 * starts a beat early, sometimes cuts the other off mid-sentence, the
 * listener makes quiet sounds (doubtful ones when their coming line
 * disagrees), and now and then they laugh together. Returns
 * "conversation" when it played, "fallback" when the caller should use
 * the sequential path, or "stale" when this turn was superseded.
 */
async function speakConversationTurn(segments, mine, unit) {
  const lines = segments.map((seg) => ({
    host: seg.voice === "female" ? "cohost" : "henad",
    text: String(seg.text || ""),
    spoken: speechPlainText(seg.text),
    element: seg.element || null,
    cue: seg.cue || null,
  }));
  if (lines.length < 1 || !window.HenadConversation || !conversationPlayer) return "fallback";
  if (!speechIsLive(mine) || talk.voiceOff || voiceLimitedNow() || (unit && degradedUnits.has(unit.id))) return "fallback";
  const plans = window.HenadConversation.planConversation(lines, {
    seed: `${mine}:${lines.map((l) => l.text).join("|")}`,
  });
  mergeServerCues(plans, lines);
  const clips = [];
  for (const line of lines) {
    if (!line.spoken) return "fallback";
    const got = await fetchVoiceClip(line.spoken, line.host === "cohost" ? "female" : "gq", unit);
    if (!speechIsLive(mine)) return "stale";
    if (!got.blob) {
      // Out of voice (401/402/429) or a failed clip: the sequential path
      // says the right thing to the user, so let it take over.
      if (got.status === 401 || got.status === 402 || got.status === 429) return "fallback";
      return "fallback";
    }
    clips.push({
      ...line,
      blob: got.blob,
      alignment: got.alignment,
      playbackRate: window.HenadBong ? window.HenadBong.playbackRateFor(line.host === "cohost" ? "female" : "gq") : 1,
    });
  }
  if (talk.active) setTalkState("speaking");
  else setHenadMotion("talking");
  const soundClipFor = async (event) => {
    const voice = event.by === "cohost" ? "female" : "gq";
    const key = `${voice}:${event.text}`;
    if (soundBlobCache.has(key)) return soundBlobCache.get(key);
    const got = await fetchVoiceClip(event.text, voice, unit);
    if (!got.blob) return null;
    soundBlobCache.set(key, got.blob);
    return got.blob;
  };
  await ambientBeforeTurn(unit, mine);
  if (!speechIsLive(mine)) return "stale";
  let played;
  try {
    played = await talkAudioQueue.play(() =>
      conversationPlayer.playConversation({
        clips,
        plans,
        playbackRate: TALK_PLAYBACK_RATE,
        soundClipFor,
        onEvent: (event) => {
          if (event.type === "sound") {
            showHostReaction(event.by, event.skeptical ? `${event.display}…` : event.display);
          } else if (event.type === "line-start") {
            logFirstAudio();
            markSpeakingHost(event.host === "cohost" ? "female" : "gq");
          } else if (event.type === "interrupted") {
            showHostReaction(event.by, "—");
          }
        },
      }),
    );
  } catch {
    played = "error";
  }
  markSpeakingHost(null);
  if (!speechIsLive(mine)) return "stale";
  if (played !== "ended") return "fallback";
  if (ambient) ambient.noteTurnEnd();
  talk.voiceFailStreak = 0;
  return "conversation";
}

function setTalkMicMuted(muted) {
  const mic = talk.mic;
  if (mic) {
    // Keep the mic tracks live so the user can cut a host off mid-sentence.
    try {
      for (const track of mic.stream.getAudioTracks()) track.enabled = true;
    } catch {
      // Track already stopped.
    }
    mic.barge = Boolean(muted);
    mic.bargeVoicedMs = 0;
    if (muted) {
      mic.gate = true;
      mic.speaking = false;
      mic.voicedMs = 0;
      mic.preroll = [];
    }
  }
  // The built-in recognizer must not run while a host is talking.
  if (muted) abortTalkRecognition();
}

/** User speech while a host is talking: stop the host immediately. */
function bargeInTalk() {
  if (!talk.active || !talkAudioQueue.isPlaying()) return;
  if (typeof talkAudioQueue.markBargeIn === "function") talkAudioQueue.markBargeIn();
  stopTalkAudio();
  talk.turn += 1;
  speechGen += 1;
  abortDuoStream();
  setTalkState("listening");
}

function ensureTalkPlayer() {
  if (!talk.player) {
    talk.player = new Audio();
    talk.player.preservesPitch = true;
    talk.player.webkitPreservesPitch = true;
  }
  return talk.player;
}

function unlockTalkAudio() {
  const audio = ensureTalkPlayer();
  // Never cut off a host clip that is already playing on this element.
  if (talk.audio === audio) return;
  if (talk.audioUnlocked) return;
  // Play the silent clip UNMUTED: a muted play is allowed without a tap, so it would
  // "succeed" without unlocking real sound. Unmuted, it only resolves inside a real
  // activation tap, which is exactly when the element is unlocked for later clips.
  try {
    audio.muted = false;
    audio.src = TALK_SILENT_WAV;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          talk.audioUnlocked = true;
          // A host clip may already be on this element; only stop the silent one.
          if (audio.src === TALK_SILENT_WAV) {
            try {
              audio.pause();
              audio.currentTime = 0;
            } catch {
              // Ignore seek failures on still-loading silent buffers.
            }
          }
        })
        .catch(() => {
          // Not a real activation tap (or still loading): the next tap retries.
        });
    } else {
      talk.audioUnlocked = true;
    }
  } catch {
    // The next tap retries.
  }
}

/** Unlock the shared player (and a suspended mic context) on any real tap or key. */
function onAudioGesture(event) {
  if (!event || event.isTrusted !== true) return;
  if (event.type === "pointerup" && event.pointerType === "mouse") return;
  if (event.type === "keydown" && event.key === "Escape") return;
  if (!talk.audioUnlocked) unlockTalkAudio();
  // The overlapping-playback context gets its one unlock on the same tap.
  if (conversationPlayer) conversationPlayer.unlock();
  if (ambientPlayer && ambientPlayer.unlock()) ambientPlayer.preload(window.HenadAmbient.effectiveConfig(null, window.localStorage).sounds);
  const ctx = talk.mic && talk.mic.ctx;
  if (ctx && ctx.state === "suspended") {
    try {
      ctx.resume();
    } catch {
      // Resumes on a later tap.
    }
  }
}

for (const type of AUDIO_GESTURE_EVENTS) {
  document.addEventListener(type, onAudioGesture, { capture: true, passive: true });
}

function clearTalkObjectUrl() {
  if (!talk.objectUrl) return;
  URL.revokeObjectURL(talk.objectUrl);
  talk.objectUrl = null;
}

function stopTalkAudio() {
  // Stopping playback clears the spoken-word highlight right away; a plain
  // pause (which never reaches here) keeps the current word lit instead.
  clearVoiceHighlight();
  const audio = talk.audio;
  stopVoiceMeter();
  if (conversationPlayer) conversationPlayer.stop();
  if (barkVoice) barkVoice.stop();
  if (ambient) ambient.stop();
  talk.audio = null;
  if (!audio) {
    clearTalkObjectUrl();
    return;
  }
  if (typeof audio._nfStop === "function") audio._nfStop();
  try {
    audio.pause();
  } catch {
    // Already stopped.
  }
  clearTalkObjectUrl();
  try {
    audio.removeAttribute("src");
    audio.load();
  } catch {
    // Keep the unlocked element even if src clear fails.
  }
}

function abortTalkRecognition() {
  const recognition = talk.recognition;
  talk.recognition = null;
  if (!recognition) return;
  recognition.onend = null;
  recognition.onresult = null;
  recognition.onerror = null;
  try {
    recognition.abort();
  } catch {
    // Already stopped.
  }
}

function scheduleListen(delay) {
  window.clearTimeout(talk.restartTimer);
  talk.restartTimer = window.setTimeout(() => {
    if (talk.active && talk.state === "listening") startListening();
  }, delay);
}

function stopTalk() {
  const wasActive = talk.active;
  window.clearTimeout(talk.restartTimer);
  talk.active = false;
  if (wasActive) playTalkCue("off");
  talk.armed = false;
  talk.turn += 1;
  abortTalkRecognition();
  closeTalkMic();
  stopTalkAudio();
  hideTalkStartOverlay();
  unbindTalkAutoStart();
  setTalkState("idle");
}

function resetTalkGate(mic) {
  mic.gate = false;
  mic.speaking = false;
  mic.voicedMs = 0;
  mic.silentMs = 0;
  mic.speechMs = 0;
  mic.floorMs = 0;
  mic.floor = 0;
  mic.chunks = [];
  mic.preroll = [];
}

function openTalkGate() {
  const mic = talk.mic;
  if (!mic) return;
  resetTalkGate(mic);
  mic.gate = true;
}

function talkChunkRms(data) {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
  return Math.sqrt(sum / Math.max(1, data.length));
}

function onTalkAudio(event) {
  const mic = talk.mic;
  if (!mic || !talk.active) return;
  const data = new Float32Array(event.inputBuffer.getChannelData(0));
  const frameMs = (data.length / mic.rate) * 1000;
  const rms = talkChunkRms(data);
  if (talkAudioQueue.isPlaying()) {
    mic.gate = true;
    // Barge-in: louder and a bit longer than normal VAD so host echo does not trip it.
    const bargeThreshold = Math.min(0.12, Math.max(0.045, (mic.floor || 0.01) * 5));
    mic.bargeVoicedMs = rms > bargeThreshold ? (mic.bargeVoicedMs || 0) + frameMs : 0;
    if (mic.bargeVoicedMs >= 220) {
      bargeInTalk();
      mic.gate = true;
      mic.speaking = true;
      mic.capturedAt = Date.now();
      mic.chunks = [data];
      mic.speechMs = frameMs;
      mic.silentMs = 0;
      mic.bargeVoicedMs = 0;
    }
    return;
  }
  if (!mic.gate) return;
  // Learn the room's background level in the first moments of each turn.
  if (mic.floorMs < 400 && !mic.speaking) {
    mic.floor = mic.floorMs === 0 ? rms : Math.min(mic.floor, rms);
    mic.floorMs += frameMs;
  }
  const threshold = Math.min(
    TALK_VAD_MAX_THRESHOLD,
    Math.max(TALK_VAD_MIN_THRESHOLD, mic.floor * 3)
  );
  const loud = rms > threshold;
  if (!mic.speaking) {
    mic.preroll.push(data);
    if (mic.preroll.length > TALK_VAD_PREROLL_CHUNKS) mic.preroll.shift();
    mic.voicedMs = loud ? mic.voicedMs + frameMs : 0;
    if (mic.voicedMs >= TALK_VAD_START_MS) {
      mic.speaking = true;
      mic.capturedAt = Date.now() - mic.preroll.length * frameMs;
      mic.chunks = mic.preroll.slice();
      mic.preroll = [];
      mic.speechMs = mic.chunks.length * frameMs;
      mic.silentMs = 0;
      setHenadMotion("thinking");
    }
    return;
  }
  mic.chunks.push(data);
  mic.speechMs += frameMs;
  mic.silentMs = loud ? 0 : mic.silentMs + frameMs;
  if (mic.silentMs >= TALK_VAD_END_SILENCE_MS || mic.speechMs >= TALK_VAD_MAX_TURN_MS) {
    finishTalkTurn();
  }
}

function talkWavFromChunks(chunks, rate) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  const ratio = rate / TALK_STT_RATE;
  const outLength = Math.max(1, Math.floor(merged.length / ratio));
  const pcm = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(merged.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += merged[j];
    const value = Math.max(-1, Math.min(1, sum / (end - start)));
    pcm[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const write = (at, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(at + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TALK_STT_RATE, true);
  view.setUint32(28, TALK_STT_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  new Int16Array(buffer, 44).set(pcm);
  return new Blob([buffer], { type: "audio/wav" });
}

function finishTalkTurn() {
  const mic = talk.mic;
  if (!mic || !mic.gate) return;
  const chunks = mic.chunks;
  const speechMs = mic.speechMs;
  const capturedAt = typeof mic.capturedAt === "number" ? mic.capturedAt : Date.now();
  mic.gate = false;
  mic.speaking = false;
  mic.chunks = [];
  const mine = talk.turn;
  if (speechMs < TALK_MIN_SPEECH_MS) {
    // A cough or a click, not a question. Keep listening.
    window.setTimeout(() => {
      if (talk.active && mine === talk.turn && talk.state === "listening") openTalkGate();
    }, 0);
    return;
  }
  setTalkState("thinking");
  transcribeTalkTurn(talkWavFromChunks(chunks, mic.rate), mine, capturedAt).catch(() => {
    if (talk.active && mine === talk.turn) startListening();
  });
}

async function transcribeTalkTurn(wav, mine, capturedAt) {
  let response;
  try {
    response = await fetch("/agent/transcribe", {
      method: "POST",
      credentials: "same-origin",
      headers: authHeaders({ "Content-Type": "audio/wav" }),
      body: wav,
    });
  } catch {
    if (!talk.active || mine !== talk.turn) return;
    if (!talk.toldHearing) {
      talk.toldHearing = true;
      addReply(TALK_HEARING_FAILED);
    }
    startListening();
    return;
  }
  if (!talk.active || mine !== talk.turn) return;
  if (response.status === 401) {
    stopTalk();
    addReply(TALK_SIGN_IN);
    return;
  }
  if (response.status === 429) {
    stopTalk();
    addReply(TALK_VOICE_CAPPED);
    return;
  }
  if (!response.ok) {
    if (!talk.toldHearing) {
      talk.toldHearing = true;
      addReply(TALK_HEARING_FAILED);
    }
    startListening();
    return;
  }
  let text = "";
  try {
    const data = await response.json();
    text = data && typeof data.text === "string" ? data.text : "";
  } catch {
    text = "";
  }
  if (!talk.active || mine !== talk.turn) return;
  if (!talkAudioQueue.acceptTranscript(capturedAt)) {
    // Heard during (or right after) a host's audio: never treat it as a question.
    startListening();
    return;
  }
  await onTalkUtterance(text);
}

// Open the microphone and start the audio tap. Call right after the Talk tap so
// the AudioContext can start on iPhone; the context is created before any await.
async function openTalkMic() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    if (ctx.state === "suspended") ctx.resume();
  } catch {
    // The resume below the stream open retries.
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (error) {
    try {
      ctx.close();
    } catch {
      // Already closed.
    }
    throw error;
  }
  try {
    if (ctx.state === "suspended") await ctx.resume();
  } catch {
    // Some browsers resume on their own once audio is flowing.
  }
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.7;
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const sink = ctx.createGain();
  sink.gain.value = 0;
  processor.onaudioprocess = onTalkAudio;
  source.connect(analyser);
  source.connect(processor);
  processor.connect(sink);
  sink.connect(ctx.destination);
  const mic = { ctx, stream, source, processor, sink, analyser, rate: ctx.sampleRate };
  resetTalkGate(mic);
  talk.mic = mic;
  return mic;
}

function closeTalkMic() {
  const mic = talk.mic;
  talk.mic = null;
  if (!mic) return;
  mic.gate = false;
  try {
    mic.processor.onaudioprocess = null;
    mic.source.disconnect();
    mic.processor.disconnect();
    mic.sink.disconnect();
  } catch {
    // Already disconnected.
  }
  for (const track of mic.stream.getTracks()) track.stop();
  try {
    mic.ctx.close();
  } catch {
    // Already closed.
  }
}

function startListening(options = {}) {
  if (!talk.active) return;
  if (talkAudioQueue.isPlaying()) {
    // Keep the mic live so the user can barge in; finish listening setup after.
    if (talk.mic) {
      talk.mic.gate = true;
      talk.mic.barge = true;
    }
    talkAudioQueue.idle().then(() => startListening(options));
    return;
  }
  window.clearTimeout(talk.restartTimer);
  if (talk.mic) {
    // A barge-in capture is already underway; do not wipe it when playback ends.
    if (talk.mic.speaking && talk.mic.chunks && talk.mic.chunks.length) {
      setTalkState("listening");
      return;
    }
    stopTalkAudio();
    abortTalkRecognition();
    setTalkState("listening");
    openTalkGate();
    return;
  }
  const Recognition = speechRecognitionCtor();
  if (!Recognition) {
    stopTalk();
    addReply(TALK_UNSUPPORTED);
    return;
  }
  stopTalkAudio();
  abortTalkRecognition();
  const recognition = new Recognition();
  talk.recognition = recognition;
  recognition.lang = "en-US";
  recognition.interimResults = false;
  recognition.continuous = false;
  const recognitionStartedAt = Date.now();
  recognition.onresult = (event) => {
    const first = event.results && event.results[0] && event.results[0][0];
    const transcript = first && first.transcript ? String(first.transcript) : "";
    if (!talkAudioQueue.acceptTranscript(recognitionStartedAt)) {
      startListening();
      return;
    }
    setTalkState("thinking");
    onTalkUtterance(transcript).catch(() => {
      if (talk.active) startListening();
    });
  };
  recognition.onerror = (event) => {
    if (!talk.active) return;
    const code = event && event.error;
    if (code === "not-allowed" || code === "service-not-allowed") {
      stopTalk();
      addReply(TALK_MIC_BLOCKED);
      return;
    }
    if (code === "aborted") return;
    if (talk.state === "listening") scheduleListen(TALK_RESTART_MS);
  };
  recognition.onend = () => {
    if (talk.active && talk.state === "listening") scheduleListen(TALK_RESTART_MS);
  };
  setTalkState("listening");
  const kick = () => {
    if (!talk.active || talk.recognition !== recognition || talk.state !== "listening") return;
    try {
      recognition.start();
    } catch {
      scheduleListen(TALK_RESTART_MS);
    }
  };
  // First tap must start inside the user-activation window on iOS.
  if (options.immediate) {
    kick();
    return;
  }
  window.setTimeout(kick, TALK_RESTART_MS);
}

function tellTalkVoiceIssue(message) {
  if (talk.toldVoice || talk.toldPlayback) return;
  talk.toldPlayback = true;
  addReply(message);
}

function waitForTalkPlayback(audio) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("loadedmetadata", onMeta);
      resolve(result);
    };
    const armTimeout = (ms) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => finish("timeout"), ms);
    };
    const onEnded = () => finish("ended");
    const onError = () => finish("error");
    const onMeta = () => {
      if (settled) return;
      const durationMs =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration * 1000 + TALK_PLAYBACK_PAD_MS
          : TALK_PLAYBACK_MAX_MS;
      armTimeout(Math.min(Math.max(durationMs, TALK_PLAYBACK_PAD_MS), TALK_PLAYBACK_MAX_MS));
    };
    audio._nfStop = () => finish("stopped");
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("loadedmetadata", onMeta);
    armTimeout(TALK_PLAYBACK_MAX_MS);
    startTalkPulse();
    audio.play().catch((err) => {
      const name = err && err.name;
      finish(name === "NotAllowedError" ? "blocked" : "error");
    });
  });
}

/**
 * Speak one answer, or the two hosts' answers strictly one after another
 * (Henad in Henad's voice, then the co-host in Nous). Each clip finishes before the next
 * one is even requested, so the voices never overlap. Listening resumes once
 * the last one ends.
 */
async function speakTalkTurn(textOrSegments, unitKind) {
  const segments = Array.isArray(textOrSegments)
    ? textOrSegments.filter((seg) => seg && typeof seg.text === "string" && seg.text.trim())
    : [{ text: String(textOrSegments || ""), voice: selectedVoice() }];
  const unit = newVoiceUnit(unitKind || (talk.active ? "live" : segments.length >= 2 ? "expert" : "single"));
  if (!segments.length) {
    if (talk.active) startListening();
    return;
  }
  const mine = talk.active ? talk.turn : speechGen;
  // Two hosts talking: try the overlapping human-conversation playback
  // first (interruptions, overlaps, listener sounds, shared laughs). Any
  // problem — no Web Audio, no tap unlock yet, a failed clip — falls back
  // to the sequential path below, unchanged.
  const voices = new Set(segments.map((seg) => seg.voice || selectedVoice()));
  if (segments.length >= 2 && voices.size >= 2 && conversationPlayer) {
    const outcome = await speakConversationTurn(segments, mine, unit);
    if (!speechIsLive(mine)) return;
    if (outcome === "conversation") {
      await new Promise((resolve) => window.setTimeout(resolve, TALK_AFTER_SPEECH_MS));
      if (talk.active && mine === talk.turn && talk.state !== "listening") startListening();
      else if (!talk.active && !henadQuestionBusy) setHenadMotion("idle");
      return;
    }
    if (outcome === "stale") return;
  }
  for (let index = 0; index < segments.length; index += 1) {
    const last = index === segments.length - 1;
    const outcome = await speakTalkSegment(
      segments[index].text,
      segments[index].voice || selectedVoice(),
      last,
      segments[index].element || null,
      unit,
    );
    if (!speechIsLive(mine)) return;
    if (outcome === "error" && talk.voiceFailStreak < VOICE_FAIL_LIMIT) continue;
    if (outcome !== "ended" && outcome !== "skipped") break;
  }
  if (talk.active && mine === talk.turn && talk.state !== "listening") startListening();
}

/** Dual Thinking "Two-Person Conversation": play the turns in each host's voice, on tap only. */
window.henadSpeakHosts = (lines, unitKind) => {
  const list = Array.isArray(lines) ? lines : [];
  return speakTalkTurn(
    list.map((line) => ({
      text: String((line && line.text) || ""),
      voice: hostVoiceKey(line && line.host === "cohost" ? "cohost" : "henad"),
      element: (line && line.element) || null,
      cue: (line && line.cue) || null,
    })),
    unitKind || (list.length >= 2 ? "dual" : "single"),
  );
};

function speakTalkSegment(text, voice, last, element, unit) {
  return talkAudioQueue.run(() => speakTalkSegmentNow(text, voice, last, element, unit));
}

/** Decode the base64 audio carried by a timed voice reply (chunked for mobile). */
function audioBlobFromBase64(encoded) {
  const binary = atob(String(encoded || ""));
  const parts = [];
  const CHUNK = 0x8000;
  for (let offset = 0; offset < binary.length; offset += CHUNK) {
    const slice = binary.slice(offset, offset + CHUNK);
    const bytes = new Uint8Array(slice.length);
    for (let i = 0; i < slice.length; i += 1) bytes[i] = slice.charCodeAt(i);
    parts.push(bytes);
  }
  return new Blob(parts, { type: "audio/mpeg" });
}

function startVoiceHighlight(audio, text, voice, alignment, element) {
  try {
    if (window.HenadKaraoke && typeof window.HenadKaraoke.start === "function") {
      window.HenadKaraoke.start({
        audio,
        text,
        host: voice === "female" ? "cohost" : "henad",
        alignment,
        element,
      });
    }
  } catch {
    // Highlighting must never break playback.
  }
}

function clearVoiceHighlight() {
  try {
    if (window.HenadKaraoke && typeof window.HenadKaraoke.clear === "function") {
      window.HenadKaraoke.clear();
    }
  } catch {
    // Highlighting must never break playback.
  }
}

async function speakTalkSegmentNow(text, voice, last, element, unit) {
  // Long replies are spoken in full: sentence chunks of at most
  // VOICE_CHUNK_CHARS, fetched and played back to back as one unit.
  const chunks = splitVoiceText(speechPlainText(text));
  if (chunks.length <= 1) return speakVoiceChunkNow(text, voice, last, element, unit);
  for (let index = 0; index < chunks.length; index += 1) {
    const outcome = await speakVoiceChunkNow(chunks[index], voice, last && index === chunks.length - 1, element, unit, index === 0);
    if (outcome !== "ended" && outcome !== "skipped") return outcome;
    if (!speechIsLive(talk.active ? talk.turn : speechGen)) return "stale";
  }
  return "ended";
}

/** Play one block of a playful reply: this host's barks, or the one shared skit. No voice request, no allowance use. */
async function playDegradedChunk(entry, spoken, voice, last, mine) {
  if (talk.active) setTalkState("speaking");
  else setHenadMotion("talking");
  startTalkPulse();
  let played;
  try {
    if (entry.mode === "skit") {
      entry.skitPlayed = true;
      played = await talkAudioQueue.play(() =>
        barkVoice.playSkit({
          index: entry.skit,
          onLine: (line) => {
            if (speechIsLive(mine)) markSpeakingHost(line.host === "cohost" ? "female" : "gq");
          },
        }),
      );
    } else {
      played = await talkAudioQueue.play(() =>
        barkVoice.play({ text: spoken, host: voice === "female" ? "cohost" : "henad" }),
      );
    }
  } catch {
    played = "error";
  }
  // A clip that could not load or play is skipped quietly: the text answer is already on screen.
  return finishVoiceChunk(played === "error" ? "ended" : played, mine, last);
}

async function speakVoiceChunkNow(text, voice, last, element, unit, turnStart = true) {
  if (isGuest()) return "skipped";
  const mine = talk.active ? talk.turn : speechGen;
  const spoken = speechPlainText(text);
  if (!speechIsLive(mine)) return "stale";
  if (!spoken || talk.voiceOff || voiceLimitedNow()) {
    if (last && talk.active) startListening();
    return "skipped";
  }
  const known = unit ? degradedUnits.get(unit.id) : null;
  if (known) {
    if (known.mode === "skit" && known.skitPlayed) {
      // The skit already covered this whole reply (both hosts, every part).
      if (last && talk.active) startListening();
      return "skipped";
    }
    markSpeakingHost(voice);
    return playDegradedChunk(known, spoken, voice, last, mine);
  }
  markSpeakingHost(voice);
  // Voice is limited by its own balance and daily budget (answered below with
  // 402 / 429). The daily "voice is resting" line never mutes it. The owner account
  // is unlimited and is not capped here.
  if (talk.active) setTalkState("speaking");
  else setHenadMotion("talking");
  let response = null;
  const ttsStarted = Date.now();
  // A flaky upstream clip gets one more try before it counts as a failure.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch("/voice/speak", {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders({ "Content-Type": "application/json" }),
        // timestamps asks for the character timing that returns with this
        // same synthesis call, so the spoken word can be highlighted.
        body: JSON.stringify({ text: spoken, voice, timestamps: true, unit_id: unit ? unit.id : undefined, unit_kind: unit ? unit.kind : undefined }),
      });
    } catch {
      response = null;
    }
    if (!speechIsLive(mine)) return "stale";
    if (response && (response.ok || response.status < 500)) break;
    if (attempt === 0) await new Promise((resolve) => window.setTimeout(resolve, VOICE_RETRY_MS));
    if (!speechIsLive(mine)) return "stale";
  }
  console.log(JSON.stringify({ event: "client.timing", tts_ms: Date.now() - ttsStarted }));
  if (!response) {
    talk.voiceFailStreak += 1;
    tellTalkVoiceIssue(TALK_VOICE_FAILED);
    if (talk.active && !last) startListening();
    else if (!talk.active) setHenadMotion("idle");
    return "error";
  }
  if (response.status === 402 && unit) {
    // Out of voice allowance: the server decides if this is a playful reply or voice is locked.
    const entry = await claimDegradedReply(unit);
    if (!speechIsLive(mine)) return "stale";
    if (entry) return playDegradedChunk(entry, spoken, voice, last, mine);
  }
  if (response.status === 401 || response.status === 402 || response.status === 429) {
    // Out of voice: keep the conversation going in text with one short note.
    talk.voiceOff = true;
    if (!talk.toldVoice) {
      talk.toldVoice = true;
      let serverNote = "";
      try {
        const data = await response.clone().json();
        if (data && typeof data.detail === "string" && data.detail.trim()) serverNote = data.detail.trim();
      } catch { /* keep the friendly fallback below */ }
      const note =
        response.status === 401
          ? TALK_SIGN_IN
          : serverNote || (response.status === 429 ? VOICE_GLOBAL_BUDGET_MESSAGE : TALK_NO_CREDIT);
      const reply = addReply(note);
      const actions = reply.querySelector(".message-actions");
      if (actions && response.status === 402) {
        actions.append(makeButton("Subscribe", startSubscribe));
      }
    }
    if (talk.active) startListening();
    else setHenadMotion("idle");
    return "no-voice";
  }
  if (!response.ok) {
    talk.voiceFailStreak += 1;
    tellTalkVoiceIssue(TALK_VOICE_FAILED);
    if (talk.active && (last || talk.voiceFailStreak >= VOICE_FAIL_LIMIT)) startListening();
    else if (!talk.active) setHenadMotion("idle");
    return "error";
  }
  let blob;
  let alignment = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      const payload = await response.json();
      if (payload && typeof payload.audio_base64 === "string") {
        blob = audioBlobFromBase64(payload.audio_base64);
        alignment = payload.alignment || null;
      }
    } catch {
      blob = null;
    }
  }
  if (!blob) {
    // An older server reply is the plain clip: play it, estimate the timing.
    if (!contentType.includes("application/json")) blob = await response.blob();
    else {
      talk.voiceFailStreak += 1;
      tellTalkVoiceIssue(TALK_VOICE_FAILED);
      if (!talk.active) setHenadMotion("idle");
      return "error";
    }
  }
  if (blob && window.HenadBong && window.HenadBong.prepareClip) {
    blob = await window.HenadBong.prepareClip(blob, voice);
  }
  if (!speechIsLive(mine)) return "stale";
  // The clip is ready and the previous host has finished: this is the gap where a room sound may play.
  if (turnStart) {
    await ambientBeforeTurn(unit, mine);
    if (!speechIsLive(mine)) return "stale";
  }
  const objectUrl = URL.createObjectURL(blob);
  const audio = ensureTalkPlayer();
  clearTalkObjectUrl();
  talk.objectUrl = objectUrl;
  talk.audio = audio;
  audio.src = objectUrl;
  audio.playbackRate = TALK_PLAYBACK_RATE;
  audio.defaultPlaybackRate = TALK_PLAYBACK_RATE;
  if (window.HenadBong) {
    const highRate = window.HenadBong.playbackRateFor(voice);
    if (highRate !== 1) {
      audio.playbackRate = highRate;
      audio.defaultPlaybackRate = highRate;
    }
  }
  // Highlight from fetch-time on; the loop finds the reply card even if it
  // is still rendering, and clears when this clip ends or is stopped.
  startVoiceHighlight(audio, text, voice, alignment, element);
  let played;
  try {
    logFirstAudio();
    played = await talkAudioQueue.play(() => waitForTalkPlayback(audio));
  } finally {
    clearVoiceHighlight();
  }
  if (played === "ended" && ambient) ambient.noteTurnEnd();
  if (talk.audio === audio) talk.audio = null;
  // Revoke only after playback finished or was interrupted — never while waiting.
  if (talk.objectUrl === objectUrl) clearTalkObjectUrl();
  try {
    audio.removeAttribute("src");
    audio.load();
  } catch {
    // Keep the unlocked element for the next turn.
  }
  return finishVoiceChunk(played, mine, last);
}

/** After a host's clip (or barks, or the skit) finishes or fails: reset the shapes, then hand on or listen. */
async function finishVoiceChunk(played, mine, last) {
  markSpeakingHost(null);
  if (played === "ended") talk.voiceFailStreak = 0;
  if (!speechIsLive(mine)) return "stale";
  if (talk.active && talk.state !== "speaking") return "stale";
  if (played === "blocked") {
    talk.voiceFailStreak = VOICE_FAIL_LIMIT;
    talk.audioUnlocked = false;
    tellTalkVoiceIssue(TALK_PLAYBACK_BLOCKED);
  } else if (played === "error" || played === "timeout") {
    talk.voiceFailStreak += 1;
    tellTalkVoiceIssue(TALK_VOICE_FAILED);
  }
  if (played === "ended") {
    // A short beat between hosts, and the usual pause before listening.
    await new Promise((resolve) => window.setTimeout(resolve, last ? TALK_AFTER_SPEECH_MS : TALK_HANDOFF_MS));
    if (!last) return "ended";
  }
  if (talk.active && mine === talk.turn) startListening();
  else if (!talk.active && !henadQuestionBusy) setHenadMotion("idle");
  return played === "ended" ? "ended" : "error";
}

async function onTalkUtterance(transcript) {
  const question = String(transcript || "").trim();
  if (!talk.active) return;
  if (!question) {
    startListening();
    return;
  }
  setTalkState("thinking");
  talkAskPending = true;
  // handleQuestion returns the final answer text only (never the placeholder).
  const answerText = await handleQuestion(question);
  talkAskPending = false;
  if (answerText && typeof answerText === "object" && answerText.spoken) {
    // The streamed playlist speaks each host in turn and reopens the mic.
    await answerText.spoken;
    return;
  }
  if (!talk.active) return;
  await speakTalkTurn(answerText);
}

async function beginTalk() {
  if (talk.opening || talk.active) return;
  if (!talkCanHear()) {
    addReply(TALK_UNSUPPORTED);
    return;
  }
  // Unlock autoplay and open the microphone inside the Talk tap gesture.
  unlockTalkAudio();
  talk.opening = true;
  talk.active = true;
  playTalkCue("on");
  talk.voiceOff = false;
  talk.toldVoice = false;
  talk.toldPlayback = false;
  talk.toldHearing = false;
  try {
    if (talkMicSupported()) {
      setTalkState("listening");
      try {
        await openTalkMic();
      } catch {
        if (talk.active) {
          stopTalk();
          addReply(TALK_MIC_BLOCKED);
        }
        return;
      }
      if (!talk.active) {
        closeTalkMic();
        return;
      }
      startListening({ immediate: true });
      return;
    }
    // Older browsers without a microphone API: use the built-in recognizer.
    startListening({ immediate: true });
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        // Recognition may already be running; only stop when the mic is blocked.
        if (talk.active) {
          stopTalk();
          addReply(TALK_MIC_BLOCKED);
        }
        return;
      } finally {
        if (stream) {
          for (const track of stream.getTracks()) track.stop();
        }
      }
    }
  } finally {
    talk.opening = false;
  }
}

function onTalkClick() {
  if (isGuest()) {
    showGuestPrompt("Talk and listening need a free account — voice is the one thing guests don't get. Create a free account to unlock it; your account starts with a voice allowance, and text stays free either way.");
    return;
  }
  if (talk.armed && !talk.active) {
    // Easy off switch while Talk is armed and waiting for a start gesture.
    disarmTalk({ persist: true });
    return;
  }
  if (!talk.active) {
    // Prime audio synchronously on the click path before any await.
    hideTalkStartOverlay();
    unbindTalkAutoStart();
    talk.armed = false;
    if (isPhoneSurface()) setTalkPreference("on");
    unlockTalkAudio();
    beginTalk().catch(() => {
      if (talk.active) stopTalk();
      addReply(TALK_MIC_BLOCKED);
    });
    return;
  }
  if (talk.state === "speaking") {
    talk.turn += 1;
    stopTalkAudio();
    startListening({ immediate: true });
    return;
  }
  stopTalk();
  if (isPhoneSurface()) setTalkPreference("off");
}

/* ------------------------------------------------------------------ voice */

function fillStatGrid(grid, cards) {
  grid.replaceChildren(
    ...cards.map(([label, value]) => {
      const card = document.createElement("div");
      card.className = "stat-card";
      const span = document.createElement("span");
      span.textContent = label;
      const strong = document.createElement("strong");
      strong.textContent = value == null ? "—" : String(value);
      card.append(span, strong);
      return card;
    })
  );
}

/* /voice/status sits behind sign-in at the Worker (src/auth/gate.ts), so a
 * signed-out visitor or guest gets a 401. Treat that as "signed out" and show the
 * public plan catalogue instead of failing: otherwise the plans sheet had no
 * plan data and the Pro button read "coming soon" for everyone not signed in. */
function signedOutVoiceStatus() {
  return {
    voice: true,
    signed_in: false,
    owner_unlimited: false,
    subscribed: false,
    checkout_available: false,
    plans: [HENAD_PLANS.free, HENAD_PLANS.plus, HENAD_PLANS.pro],
    plan: HENAD_PLANS.plus,
    message: "Create a free account to hear Henad. Reading the site in text stays free.",
  };
}

async function fetchVoiceStatus() {
  if (!state.account) return signedOutVoiceStatus();
  try {
    return await fetchJson("/voice/status");
  } catch (error) {
    if (error && error.status === 401) return signedOutVoiceStatus();
    throw error;
  }
}

function planPriceText(plan) {
  return `$${Number(plan.price_usd).toFixed(Number(plan.price_usd) % 1 ? 2 : 0)}/month`;
}

function dateLabel(stamp) {
  const date = new Date(stamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function renderVoicePanel() {
  renderVoicePickers();
  const status = state.voiceStatus;
  const grid = document.getElementById("voice-status-grid");
  const planBox = document.getElementById("voice-plan");
  const usage = document.getElementById("voice-usage-list");
  const message = document.getElementById("voice-message");
  planBox.replaceChildren();
  usage.replaceChildren();
  if (!status) {
    fillStatGrid(grid, [["Henad's voice", "checking"]]);
    return;
  }
  const plan = status.plan || { name: "Henad Plus", price_usd: 9, monthly_chars: 60000 };
  const plans = Array.isArray(status.plans) && status.plans.length ? status.plans : [plan];
  const sub = status.subscription || null;
  const cards = [["Text on the site", "always free"]];
  if (!status.signed_in) {
    cards.push(["Henad's voice", status.voice ? "sign in to listen" : "unavailable"]);
  } else if (status.owner_unlimited) {
    cards.push(["Henad's voice", status.voice ? "unlimited (owner)" : "unavailable"]);
  } else {
    const balance = status.balance || { free: 0, purchased: 0, plan: 0, spent: 0 };
    if (status.subscribed && sub) {
      cards.push([plan.name, sub.cancel_at_period_end ? "ends soon" : "active"]);
      cards.push([
        "Voice left this month",
        `${Number(balance.plan).toLocaleString()} of ${Number(sub.allowance_total).toLocaleString()}`,
      ]);
      cards.push([
        sub.cancel_at_period_end ? "Ends on" : "Renews on",
        dateLabel(sub.period_end) || "—",
      ]);
    }
    cards.push(["Free Henad voice left", Number(balance.free).toLocaleString()]);
    if (Number(balance.purchased) > 0) {
      cards.push(["Bonus Henad voice left", Number(balance.purchased).toLocaleString()]);
    }
  }
  fillStatGrid(grid, cards);
  if (!status.owner_unlimited) {
    const paidPlans = plans.filter((entry) => Number(entry.price_usd) > 0);
    for (const entry of (status.subscribed ? [plan] : paidPlans.length ? paidPlans : [plan])) {
      const card = document.createElement("article");
      card.className = "starter-card";
      const title = document.createElement("h3");
      title.textContent = `${entry.name} · ${planPriceText(entry)}`;
      const detail = document.createElement("p");
      detail.className = "hint";
      const features = Array.isArray(entry.features) ? entry.features : [];
      detail.textContent = features.length
        ? features.join(" · ")
        : `Includes Henad's voice: ${Number(entry.monthly_chars).toLocaleString()} characters every month.`;
      const action = document.createElement("button");
      action.type = "button";
      action.className = "btn primary btn-small";
      if (status.subscribed) {
        if (isNativeApp()) {
          action.textContent = `${entry.name} is on`;
          action.disabled = true;
        } else {
          action.textContent = "Manage subscription";
          action.disabled = !(sub && sub.can_manage);
          action.addEventListener("click", manageSubscription);
        }
      } else if (webCheckoutOffered()) {
        detail.textContent += " Plans are bought on our website, not in the app.";
        action.textContent = "Subscribe on the web";
        action.addEventListener("click", () => void openWebCheckoutExternally());
      } else if (isNativeApp()) {
        detail.textContent += " Paid plans are not sold in the app yet — text stays free, and you can use your free voice allowance here.";
        action.textContent = "Coming to the app soon";
        action.disabled = true;
      } else if (!status.signed_in) {
        action.textContent = "Sign up to subscribe";
        action.addEventListener("click", openSignInModal);
      } else if (!status.checkout_available) {
        action.textContent = "Subscriptions are not live yet";
        action.disabled = true;
      } else {
        action.textContent = `Subscribe · ${planPriceText(entry)}`;
        action.addEventListener("click", () => startSubscribe(entry.id));
      }
      card.append(title, detail, action);
      if (status.checkout_test_mode && !status.subscribed) {
        const note = document.createElement("p");
        note.className = "hint";
        note.textContent = "Checkout is in test mode and will not charge a real card.";
        card.append(note);
      }
      planBox.append(card);
    }
  }
  for (const row of status.usage || []) {
    const item = document.createElement("li");
    const cached = row.cached ? " (replayed, no charge)" : "";
    item.textContent =
      `${String(row.created_at).slice(0, 19)} · ${row.kind} · ` +
      `${Number(row.chars).toLocaleString()} chars${cached}`;
    usage.append(item);
  }
  if (!usage.children.length) {
    const item = document.createElement("li");
    item.textContent = "No Henad voice usage yet.";
    usage.append(item);
  }
  message.textContent = status.message || "";
}

// Stripe sends the buyer back to /?subscribed=<session id>#voice. Keep the id
// in memory, clean the address bar, and confirm it once the app is open.
(function readCheckoutReturn() {
  const params = new URLSearchParams(window.location.search);
  const session = params.get("subscribed");
  if (!session) return;
  state.checkoutSession = session;
  params.delete("subscribed");
  const rest = params.toString();
  window.history.replaceState(
    {},
    "",
    window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash
  );
})();

// The iPhone app's US-only "Subscribe on the web" button opens
// /app?subscribe=1 in the system browser. Remember it, clean the address bar,
// and open the plans sheet once the app is up (signed-out visitors see "Sign up
// to subscribe", which opens the sign-in form).
(function readSubscribeLink() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("subscribe") !== "1") return;
  state.wantPlans = true;
  params.delete("subscribe");
  const rest = params.toString();
  window.history.replaceState(
    {},
    "",
    window.location.pathname + (rest ? "?" + rest : "") + window.location.hash
  );
})();

async function confirmCheckout(sessionId) {
  const message = document.getElementById("voice-message");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const status = await fetchJson("/voice/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      });
      state.voiceStatus = status;
      if (status.subscribed) {
        state.checkoutSession = null;
        renderVoicePanel();
        showToolView("voice");
        message.textContent = "You are subscribed. Henad's voice is on.";
        return true;
      }
    } catch (error) {
      if (error.status === 401) return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  state.checkoutSession = null;
  return false;
}

async function refreshVoiceStatus() {
  if (state.preview) {
    renderVoicePanel();
    return;
  }
  if (state.checkoutSession && state.account) {
    const sessionId = state.checkoutSession;
    state.checkoutSession = null;
    if (await confirmCheckout(sessionId)) return;
  }
  try {
    state.voiceStatus = await fetchVoiceStatus();
  } catch (error) {
    document.getElementById("voice-message").textContent = error.message;
    return;
  }
  renderVoicePanel();
}

/* --------------------------------------------------------- plans popup */

/* Get Premium: the plans sheet (#289). The plan catalogue comes from
 * /voice/status "plans" (#290's ALL_PLANS in src/voice/config.py is the
 * source of truth: Free, Plus $9 / 60,000 chars, Pro $19 / 150,000 chars).
 * HENAD_PLANS below is only the fallback for an API that does not send
 * "plans" yet, and carries the same numbers. Subscribing goes through the
 * existing /voice/checkout flow with plan_id. Nothing here creates or
 * changes a Stripe product or price. */
const HENAD_PLANS = {
  free: { id: "free", name: "Free", price_usd: 0, voice_chars: 5000, voice_period: "one time" },
  plus: { id: "plus", name: "Henad Plus", price_usd: 9, monthly_chars: 60000 },
  pro: { id: "pro", name: "Henad Pro", price_usd: 19, monthly_chars: 150000 },
};

/** Plan from the server catalogue (/voice/status plans), else the fallback. */
function premiumPlan(id) {
  const status = state.voiceStatus;
  const list = status && Array.isArray(status.plans) ? status.plans : [];
  const found = list.find((entry) => entry && entry.id === id);
  return found || HENAD_PLANS[id];
}

/** True once the API sends the plan catalogue, which means it also accepts plan_id at checkout. */
function premiumServerHasPlans() {
  const status = state.voiceStatus;
  return Boolean(status && Array.isArray(status.plans) && status.plans.some((entry) => entry && entry.id === "pro"));
}

function renderPremiumModal() {
  const status = state.voiceStatus;
  const plan = premiumPlan("plus");
  const pro = premiumPlan("pro");
  const price = document.getElementById("plan-plus-price");
  if (price) price.textContent = planPriceText(plan);
  const chars = document.getElementById("plan-plus-chars");
  if (chars) chars.textContent = Number(plan.monthly_chars).toLocaleString();
  const proPrice = document.getElementById("plan-pro-price");
  if (proPrice) proPrice.textContent = planPriceText(pro);
  const proChars = document.getElementById("plan-pro-chars");
  if (proChars) proChars.textContent = Number(pro.monthly_chars).toLocaleString();
  const title = document.getElementById("plan-plus-title");
  if (title) title.textContent = plan.name || "Henad Plus";
  const proTitle = document.getElementById("plan-pro-title");
  if (proTitle) proTitle.textContent = pro.name || "Henad Pro";
  const freeBtn = document.getElementById("plan-free-btn");
  if (freeBtn) {
    if (status && status.subscribed) {
      freeBtn.textContent = "Free is included with your plan";
      freeBtn.disabled = true;
    } else if (state.account) {
      freeBtn.textContent = "Current plan";
      freeBtn.disabled = true;
    } else {
      freeBtn.textContent = "Start free";
      freeBtn.disabled = false;
    }
  }
  const plusBtn = document.getElementById("plan-plus-btn");
  if (plusBtn) {
    plusBtn.disabled = false;
    if (status && status.subscribed) {
      plusBtn.textContent = isNativeApp() ? ((status.plan && status.plan.name) || "Henad Plus") + " is on" : "Manage subscription";
      plusBtn.disabled = isNativeApp();
    } else if (webCheckoutOffered()) {
      plusBtn.textContent = "Subscribe on the web";
    } else if (isNativeApp()) {
      plusBtn.textContent = "Plus coming to the app soon";
      plusBtn.disabled = true;
    } else if (status && !status.signed_in) {
      plusBtn.textContent = "Sign up to subscribe";
    } else if (status && !status.checkout_available) {
      plusBtn.textContent = "Subscriptions are not live yet";
      plusBtn.disabled = true;
    } else {
      plusBtn.textContent = "Subscribe · " + planPriceText(plan);
    }
  }
  const proBtn = document.getElementById("plan-pro-btn");
  if (proBtn) {
    const currentId = status && status.plan && status.plan.id;
    if (!premiumServerHasPlans()) {
      // Older API: checkout ignores plan_id and would sell Plus, so do not offer Pro.
      proBtn.textContent = "Henad Pro is coming soon";
      proBtn.disabled = true;
    } else if (status.subscribed && currentId === "pro") {
      proBtn.textContent = isNativeApp() ? "Henad Pro is on" : "Manage subscription";
      proBtn.disabled = isNativeApp();
    } else if (status.subscribed) {
      proBtn.textContent = isNativeApp() ? "Henad Pro is on the website" : "Change plan in Manage subscription";
      proBtn.disabled = isNativeApp();
    } else if (webCheckoutOffered()) {
      proBtn.textContent = "Subscribe on the web";
      proBtn.disabled = false;
    } else if (isNativeApp()) {
      proBtn.textContent = "Pro coming to the app soon";
      proBtn.disabled = true;
    } else if (!status.signed_in) {
      proBtn.textContent = "Sign up to subscribe";
      proBtn.disabled = false;
    } else if (!status.checkout_available) {
      proBtn.textContent = "Subscriptions are not live yet";
      proBtn.disabled = true;
    } else {
      proBtn.textContent = "Subscribe · " + planPriceText(pro);
      proBtn.disabled = false;
    }
  }
  const note = document.getElementById("premium-note");
  if (note) {
    note.textContent =
      status && status.checkout_test_mode && !status.subscribed
        ? "Checkout is in test mode and will not charge a real card."
        : webCheckoutOffered()
          ? "Plans are bought on our website, in your browser — not in the app. Text stays free here."
          : isNativeApp()
            ? "Paid plans are not sold in the app yet — text stays free here."
            : "";
  }
}

async function openPremiumModal() {
  if (isNativeApp() && !webCheckoutOffered()) return;
  const modal = document.getElementById("premium-modal");
  if (!modal) return;
  renderPremiumModal();
  modal.hidden = false;
  try {
    await refreshVoiceStatus();
  } catch {
    // The sheet still shows the plan from the code defaults.
  }
  renderPremiumModal();
  const close = document.getElementById("premium-close");
  if (close) close.focus();
}

function closePremiumModal() {
  const modal = document.getElementById("premium-modal");
  if (modal) modal.hidden = true;
}

async function startSubscribe(planId) {
  const message = document.getElementById("voice-message");
  if (webCheckoutOffered()) {
    // US storefront only, from an explicit "Subscribe on the web" tap: open the
    // website in the system browser. Checkout itself never runs inside the app.
    await openWebCheckoutExternally();
    return;
  }
  if (isNativeApp()) {
    // Never open web checkout inside the apps (App Store / Play policy).
    message.textContent =
      "Paid plans are not sold in the app yet. Text stays free here.";
    showToolView("voice");
    return;
  }
  if (state.preview) {
    message.textContent = "This is a preview. Exit preview to subscribe as yourself.";
    return;
  }
  if (!state.account) {
    openSignInModal();
    return;
  }
  try {
    const result = await fetchJson("/voice/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(planId ? { plan_id: planId } : {}),
    });
    if (result && result.available && result.url) {
      window.location.assign(result.url);
      return;
    }
    message.textContent =
      (result && result.detail) || "Subscriptions are not live yet. Text stays free.";
  } catch (error) {
    message.textContent = error.message;
    if (error.status === 409) refreshVoiceStatus().catch(() => {});
  }
  showToolView("voice");
}

async function manageSubscription() {
  const message = document.getElementById("voice-message");
  if (isNativeApp()) {
    message.textContent =
      "To change or cancel Henad Plus, use the website where you subscribed. Your voice keeps working here.";
    return;
  }
  try {
    const result = await fetchJson("/voice/portal", { method: "POST" });
    if (result && result.url) {
      window.location.assign(result.url);
      return;
    }
    message.textContent = "Subscription management is not available right now.";
  } catch (error) {
    message.textContent = error.message;
  }
}

function openVoicePanel() {
  showToolView("voice");
}

/* ------------------------------------------------------------------- auth */

function openSignInModal() {
  const modal = document.getElementById("sign-in-modal");
  modal.hidden = false;
  refreshAuthModal();
  const field = document.getElementById("sign-in-email");
  if (field && !state.account) field.focus();
}

function closeSignInModal() {
  document.getElementById("sign-in-modal").hidden = true;
}

function refreshAuthModal() {
  const signedIn = document.getElementById("account-signed-in");
  const signedOut = document.getElementById("account-signed-out");
  const label = document.getElementById("account-label");
  const button = document.getElementById("account-btn");
  const security = document.getElementById("account-security");
  if (state.account) {
    signedIn.hidden = false;
    signedOut.hidden = true;
    const auth = state.account.auth === "local" ? "local owner" : state.account.role;
    label.textContent = state.account.email;
    button.textContent = "Account";
    const topAcctLabel = document.getElementById("topbar-account-label");
    if (topAcctLabel) topAcctLabel.textContent = state.account.role === "owner" ? "Owner" : "Account";
    renderOwnerTools();
    // Display only. The server decides what the account may do.
    if (security) {
      security.hidden = state.account.auth === "local";
      if (!security.hidden) refreshSecuritySummary().catch(() => {});
    }
  } else {
    signedIn.hidden = true;
    signedOut.hidden = false;
    if (security) security.hidden = true;
    button.textContent = "Log in";
    const topAcctLabel = document.getElementById("topbar-account-label");
    if (topAcctLabel) topAcctLabel.textContent = "Log in";
  }
  // Chat history follows the account (cleared on sign-out or a switch).
  syncChatHistoryAccount();
  // training.js re-checks owner powers with the server.
  window.dispatchEvent(new Event("henad:account"));
}

async function refreshAccount() {
  if (state.preview) return state.account;
  try {
    state.account = await fetchJson("/auth/me");
  } catch (error) {
    if (error.status !== 401) reportError(error);
    state.account = null;
  }
  refreshAuthModal();
  return state.account;
}

async function refreshAccountDependents() {
  await Promise.all([
    refreshVoiceStatus().catch(() => {}),
    refreshWorkspace().catch(() => {}),
    refreshExperiments().catch(() => {}),
    refreshStatusLine().catch(() => {}),
  ]);
}

async function refreshStatusLine() {
  try {
    const [health, modelInfo] = await Promise.all([
      fetchJson("/health"),
      fetchJson("/model/info"),
    ]);
    document.getElementById("status-line").textContent = "";
  } catch {
    document.getElementById("status-line").textContent = "";
  }
}

/* -------------------------------------------------------------- workspace */

function appendTextItem(list, text) {
  const item = document.createElement("li");
  item.textContent = text;
  list.append(item);
}

async function renameWorkspaceDataset(dataset) {
  const next = window.prompt("Rename series", dataset.name || "");
  if (next == null) return;
  const name = String(next).trim();
  if (!name || name === dataset.name) return;
  await fetchJson(`/workspace/datasets/${encodeURIComponent(dataset.id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  await refreshWorkspace();
}

async function deleteWorkspaceDataset(dataset) {
  const ok = window.confirm(`Delete series “${dataset.name}”? This cannot be undone.`);
  if (!ok) return;
  await fetchJson(`/workspace/datasets/${encodeURIComponent(dataset.id)}`, {
    method: "DELETE",
  });
  await refreshWorkspace();
}

async function retrainWorkspaceDataset(dataset) {
  const pending = addMessage("assistant", `Queueing a retrain on “${dataset.name}”…`);
  try {
    const result = await fetchJson(
      `/workspace/datasets/${encodeURIComponent(dataset.id)}/train`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }
    );
    pending.querySelector(".bubble").textContent =
      `Queued retrain for “${dataset.name}”` +
      (result && result.job_id ? ` (job ${result.job_id}).` : ".");
    watchTraining();
  } catch (error) {
    pending.querySelector(".bubble").textContent =
      error.message || "Could not start retrain.";
  }
}

function renderWorkspaceLists(datasets, models, predictions) {
  const datasetList = document.getElementById("dataset-list");
  const modelList = document.getElementById("model-list");
  const predictionList = document.getElementById("prediction-list");
  datasetList.replaceChildren();
  modelList.replaceChildren();
  predictionList.replaceChildren();
  if (!datasets.length) appendTextItem(datasetList, "No datasets yet.");
  for (const dataset of datasets) {
    const row = document.createElement("li");
    const shared = dataset.shared ? "shared starter" : "private copy";
    const label = document.createElement("span");
    label.textContent = `${dataset.name} · ${shared}`;
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const rename = document.createElement("button");
    rename.type = "button";
    rename.className = "btn secondary btn-small";
    rename.textContent = "Rename";
    rename.addEventListener("click", () => {
      void renameWorkspaceDataset(dataset).catch((error) => reportError(error));
    });
    const retrain = document.createElement("button");
    retrain.type = "button";
    retrain.className = "btn secondary btn-small";
    retrain.textContent = "Retrain";
    retrain.addEventListener("click", () => {
      showToolView("chat");
      void retrainWorkspaceDataset(dataset).catch((error) => reportError(error));
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn secondary btn-small";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => {
      void deleteWorkspaceDataset(dataset).catch((error) => reportError(error));
    });
    actions.append(rename, retrain, remove);
    row.append(label, actions);
    datasetList.append(row);
  }
  if (!models.length) appendTextItem(modelList, "No models yet.");
  personalModels = models.filter((model) => !model.shared);
  if (personalModelId && !personalModels.some((model) => model.id === personalModelId)) {
    // The personal model was reset or deleted: fall back to the defaults.
    personalModelId = null;
    try {
      localStorage.removeItem(PERSONAL_MODEL_KEY);
    } catch {
      // Nothing stored to clear.
    }
  }
  for (const model of models) {
    if (model.shared) {
      appendTextItem(modelList, `${model.name} · starter weights`);
      continue;
    }
    const row = document.createElement("li");
    row.className = "personal-model-row";
    const badge = document.createElement("span");
    badge.className = "personal-model-badge";
    badge.textContent = "My model";
    const label = document.createElement("span");
    label.textContent = `${model.name} · your checkpoint`;
    const use = document.createElement("button");
    use.type = "button";
    use.className = "btn secondary btn-small";
    use.textContent = personalModelId === model.id ? "In use in chat" : "Use in chat";
    use.disabled = personalModelId === model.id;
    use.setAttribute("aria-label", `Use ${model.name} in chat`);
    use.addEventListener("click", () => {
      setPersonalModel(model.id);
      showToolView("chat");
    });
    row.append(badge, label, use);
    modelList.append(row);
  }
  updatePersonalModelUi();
  if (!predictions.length) appendTextItem(predictionList, "No saved predictions yet.");
  for (const prediction of predictions) {
    const value =
      prediction.result && prediction.result.prediction
        ? JSON.stringify(prediction.result.prediction)
        : "";
    appendTextItem(
      predictionList,
      `${prediction.starter_id || prediction.model_id} ${value}`
    );
  }
}

async function refreshWorkspace() {
  const note = document.getElementById("workspace-note");
  const signedInBox = document.getElementById("workspace-signed-in");
  if (state.preview) {
    // Never load the owner's private workspace into a user preview.
    signedInBox.hidden = state.preview.as !== "member";
    note.hidden = false;
    note.textContent =
      state.preview.as === "member"
        ? "Preview: a signed-in member sees their own datasets, models and predictions here. Yours are not shown in preview."
        : "Sign in to see your sample datasets, models, and predictions.";
    if (state.preview.as === "member") renderWorkspaceLists([], [], []);
    return;
  }
  if (!state.account) {
    signedInBox.hidden = true;
    note.hidden = false;
    note.textContent = "Sign in to see your sample datasets, models, and predictions.";
    return;
  }
  let payloads;
  try {
    payloads = await Promise.all([
      fetchJson("/workspace/starters"),
      fetchJson("/workspace/datasets"),
      fetchJson("/workspace/models"),
      fetchJson("/workspace/predictions"),
    ]);
  } catch (error) {
    if (error.status === 401) {
      state.account = null;
      refreshAuthModal();
      return refreshWorkspace();
    }
    throw error;
  }
  const [starters, datasets, models, predictions] = payloads;
  note.hidden = true;
  signedInBox.hidden = false;
  const host = document.getElementById("starter-list");
  host.replaceChildren();
  for (const starter of starters.starters || []) {
    const card = document.createElement("article");
    card.className = "starter-card";
    const title = document.createElement("h3");
    title.textContent = starter.name;
    const summary = document.createElement("p");
    summary.className = "hint";
    summary.textContent = starter.summary;
    const output = document.createElement("pre");
    output.className = "output";
    output.hidden = true;
    const predict = document.createElement("button");
    predict.type = "button";
    predict.className = "btn secondary btn-small";
    predict.textContent = "Predict";
    const train = document.createElement("button");
    train.type = "button";
    train.className = "btn primary btn-small";
    train.textContent = "Train on this sample";
    predict.addEventListener("click", async () => {
      output.hidden = false;
      output.textContent = "Predicting…";
      try {
        const result = await fetchJson(`/workspace/starters/${starter.id}/predict`, {
          method: "POST",
        });
        output.textContent = JSON.stringify(result, null, 2);
      } catch (error) {
        output.textContent = error.message;
      }
    });
    train.addEventListener("click", async () => {
      output.hidden = false;
      output.textContent = "Queueing…";
      try {
        const result = await fetchJson(`/workspace/starters/${starter.id}/train`, {
          method: "POST",
        });
        output.textContent = JSON.stringify(result, null, 2);
        watchTraining();
      } catch (error) {
        output.textContent = error.message;
      }
    });
    const buttons = document.createElement("div");
    buttons.className = "message-actions";
    buttons.append(predict, train);
    card.append(title, summary, buttons, output);
    host.append(card);
  }
  renderWorkspaceLists(
    datasets.datasets || [],
    models.models || [],
    predictions.predictions || []
  );
}

/* ------------------------------------------------------- training + runs */

async function refreshExperiments() {
  const body = document.getElementById("experiments-body");
  const note = document.getElementById("experiments-note");
  if (state.preview) {
    body.replaceChildren();
    note.textContent =
      state.preview.as === "member"
        ? "Preview: a signed-in member sees their own training runs here."
        : "Sign in to see your training runs here.";
    return;
  }
  if (!state.account) {
    body.replaceChildren();
    note.textContent = "Sign in to see your training runs here.";
    return;
  }
  try {
    const payload = await fetchJson("/experiments?limit=25");
    state.experiments = payload.experiments || [];
  } catch (error) {
    if (error.status === 401) {
      state.account = null;
      refreshAuthModal();
      return;
    }
    throw error;
  }
  body.replaceChildren();
  if (!state.experiments.length) {
    note.textContent = "No training runs yet. Start one under Train a model.";
    return;
  }
  note.textContent = "Your most recent training runs.";
  for (const experiment of state.experiments) {
    const row = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = experiment.name || `Run ${experiment.id}`;
    const status = document.createElement("td");
    const badge = document.createElement("span");
    const statusText = String(experiment.status || "—");
    badge.className = "badge";
    if (["running", "completed", "failed"].includes(statusText)) {
      badge.classList.add(statusText);
    }
    badge.textContent = statusText;
    status.append(badge);
    const loss = document.createElement("td");
    loss.textContent = formatMetric(experiment.best_loss);
    row.append(name, status, loss);
    body.append(row);
  }
}

async function startTraining(output) {
  output.hidden = false;
  output.textContent = "Starting…";
  try {
    const response = await fetchJson("/train", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config_path: "config/config.yaml" }),
    });
    output.textContent = JSON.stringify(response, null, 2);
    watchTraining();
  } catch (error) {
    if (error.status === 401) {
      output.textContent =
        "Training needs an account. Use the Sign in button — owner accounts train the shared champion, free accounts train in their own workspace.";
      return;
    }
    output.textContent = error.message;
  }
}

function watchTraining() {
  if (state.trainingWatch) return;
  state.trainingWatch = setInterval(async () => {
    if (!state.account) {
      clearInterval(state.trainingWatch);
      state.trainingWatch = null;
      return;
    }
    try {
      const status = await fetchJson("/training/status");
      state.training = status;
      const busy = status.status === "running" || status.status === "queued";
      if (!busy) {
        clearInterval(state.trainingWatch);
        state.trainingWatch = null;
        refreshExperiments().catch(() => {});
        refreshStatusLine().catch(() => {});
        if (state.csvTrainJobId) {
          state.csvTrainJobId = null;
          announceCsvTrainResult(status).catch(() => {});
        }
      }
    } catch {
      // Keep watching; transient errors are fine.
    }
  }, 5000);
}

/* ----------------------------------------------------------- tool registry */

// Saved-chat cache is per account (chat-history-store.js); signed out it
// holds only this visit's chats in memory.
const chatHistory = (() => {
  const lib = typeof window !== "undefined" && window.HenadChatHistory;
  let storage = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  if (lib) return lib.createChatHistory({ storage });
  let memory = [];
  return {
    load: (account) => (account ? [] : memory.slice()),
    save: (account, entries) => {
      if (!account) memory = (entries || []).slice(0, 40);
    },
    remember: (account, entry) => {
      if (!account && entry && entry.title) memory = [entry, ...memory].slice(0, 40);
      return account ? [] : memory.slice();
    },
    clearAll: () => {
      memory = [];
    },
    removeLegacy: () => {},
    acceptRemote: () => null,
  };
})();
let currentThreadId = null;
let remoteChatThreads = null;
const toolsApi =
  (typeof window !== "undefined" && window.HenadTools) || {
    TOOL_REGISTRY: [],
    ROADMAP: [],
    byId() {
      return null;
    },
    statusLabel(status) {
      if (status === "live") return "Live";
      if (status === "in-progress") return "In progress";
      if (status === "coming-soon") return "Coming soon";
      return status || "";
    },
  };

function syncHasChatClass() {
  const log = chatLog();
  const hasUser = Boolean(log && log.querySelector(".message.user"));
  document.body.classList.toggle("has-chat", hasUser);
}

function closeMobileSidebar() {
  document.body.classList.remove("sidebar-open");
  const toggle = document.getElementById("sidebar-toggle");
  if (toggle) toggle.setAttribute("aria-expanded", "false");
  const backdrop = document.getElementById("sidebar-backdrop");
  if (backdrop) backdrop.hidden = true;
}

function renderRegimesReport(report) {
  const empty = document.getElementById("regimes-empty");
  const panel = document.getElementById("regimes-report");
  const summary = document.getElementById("regimes-summary");
  const list = document.getElementById("regimes-list");
  const anomalies = document.getElementById("regimes-anomalies");
  if (!empty || !panel || !summary || !list || !anomalies) return;
  if (!report || !Array.isArray(report.regimes)) {
    empty.hidden = false;
    panel.hidden = true;
    return;
  }
  empty.hidden = true;
  panel.hidden = false;
  summary.textContent = report.summary || "Regime report ready.";
  list.replaceChildren();
  report.regimes.forEach((regime) => {
    const item = document.createElement("li");
    const share = ((Number(regime.share) || 0) * 100).toFixed(0);
    item.textContent = `${regime.label || "regime"} — ${regime.count || 0} samples (${share}%)`;
    list.appendChild(item);
  });
  anomalies.replaceChildren();
  const rows = Array.isArray(report.anomalies) ? report.anomalies : [];
  if (!rows.length) {
    const item = document.createElement("li");
    item.textContent = "No points flagged as far from every centroid.";
    anomalies.appendChild(item);
    return;
  }
  rows.slice(0, 12).forEach((row) => {
    const item = document.createElement("li");
    item.textContent = `Index ${row.index}: distance ${Number(row.distance).toFixed(2)} (cluster ${row.cluster})`;
    anomalies.appendChild(item);
  });
  if (rows.length > 12) {
    const more = document.createElement("li");
    more.textContent = `…and ${rows.length - 12} more.`;
    anomalies.appendChild(more);
  }
}

function renderPcaReport(report) {
  const empty = document.getElementById("pca-empty");
  const panel = document.getElementById("pca-report");
  const summary = document.getElementById("pca-summary");
  const body = document.getElementById("pca-variance-body");
  const groups = document.getElementById("pca-groups");
  if (!empty || !panel || !summary || !body || !groups) return;
  if (!report || !Array.isArray(report.explained_variance_ratio)) {
    empty.hidden = false;
    panel.hidden = true;
    return;
  }
  empty.hidden = true;
  panel.hidden = false;
  summary.textContent = report.summary || "PCA report ready.";
  body.replaceChildren();
  const ratios = report.explained_variance_ratio;
  const cumulative = Array.isArray(report.cumulative_variance_ratio)
    ? report.cumulative_variance_ratio
    : ratios.map((_, index) =>
        ratios.slice(0, index + 1).reduce((sum, value) => sum + value, 0)
      );
  ratios.forEach((ratio, index) => {
    const row = document.createElement("tr");
    const cells = [
      `PC${index + 1}`,
      `${(Number(ratio) * 100).toFixed(1)}%`,
      `${(Number(cumulative[index]) * 100).toFixed(1)}%`,
    ];
    cells.forEach((text) => {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.appendChild(cell);
    });
    body.appendChild(row);
  });
  groups.replaceChildren();
  const groupRows = Array.isArray(report.groups) ? report.groups : [];
  if (!groupRows.length) {
    const item = document.createElement("li");
    item.textContent = "No strong co-moving groups at the default loading threshold.";
    groups.appendChild(item);
    return;
  }
  groupRows.forEach((group) => {
    const item = document.createElement("li");
    const share = ((Number(group.explained_variance_ratio) || 0) * 100).toFixed(1);
    if (group.direction === "opposite") {
      item.textContent =
        `PC${group.component} (${share}%): ` +
        `${(group.features_positive || []).join(", ")} ↔ ` +
        `${(group.features_negative || []).join(", ")}`;
    } else {
      item.textContent =
        `PC${group.component} (${share}%): ${(group.features || []).join(", ")} move together`;
    }
    groups.appendChild(item);
  });
}

function diffusionChart(payload) {
  const starterId = payload.starter_id || "weather";
  const history = Array.isArray(payload.history) ? payload.history : [];
  const steps = Array.isArray(payload.forecast) ? payload.forecast : [];
  const labels = history.map((point) => String(point.index));
  const actual = history.map((point) => chartValue(starterId, point.actual));
  const median = new Array(history.length).fill(null);
  const low = new Array(history.length).fill(null);
  const high = new Array(history.length).fill(null);
  const lastActual = actual.length ? actual[actual.length - 1] : null;
  if (lastActual != null) median[history.length - 1] = lastActual;
  steps.forEach((step, index) => {
    labels.push(`+${step.step || index + 1}`);
    actual.push(null);
    median.push(chartValue(starterId, step.p50));
    low.push(chartValue(starterId, step.p10));
    high.push(chartValue(starterId, step.p90));
  });
  const series = [
    { name: "Recent", color: "#e8eaed", values: actual },
    { name: "Median (p50)", color: "#7cffd6", markers: true, values: median },
  ];
  const paths = Array.isArray(payload.sample_paths) ? payload.sample_paths : [];
  paths.slice(0, 3).forEach((path, pathIndex) => {
    const values = new Array(history.length).fill(null);
    if (lastActual != null) values[history.length - 1] = lastActual;
    path.forEach((value) => values.push(chartValue(starterId, value)));
    series.push({
      name: pathIndex === 0 ? "Sample paths" : `Path ${pathIndex + 1}`,
      color: "#5a6578",
      dashed: true,
      values,
    });
  });
  return {
    ariaLabel: "Diffusion futures with p10 to p90 band",
    labels,
    series,
    bands: steps.length
      ? [{ name: "p10–p90", color: "#7cffd6", low, high }]
      : [],
    empty: "Run the demo to draw a range of futures.",
  };
}

function renderDiffusionReport(payload) {
  const summary = document.getElementById("diffusion-summary");
  const host = document.getElementById("diffusion-chart");
  const status = document.getElementById("diffusion-status");
  if (!summary || !host) return;
  if (!payload || !Array.isArray(payload.forecast)) {
    summary.hidden = true;
    host.hidden = true;
    return;
  }
  if (status) status.hidden = true;
  summary.hidden = false;
  summary.textContent = payload.summary || "Diffusion futures ready.";
  host.hidden = false;
  charts.renderLineChart(host, diffusionChart(payload));
}

async function runDiffusionDemo() {
  const status = document.getElementById("diffusion-status");
  const button = document.getElementById("diffusion-run-btn");
  if (status) {
    status.hidden = false;
    status.textContent = "Drawing futures on the weather sample…";
  }
  if (button) button.disabled = true;
  try {
    const payload = await fetchJson("/starters/weather/diffusion?horizon=7&n_paths=24");
    state.lastDiffusion = payload;
    renderDiffusionReport(payload);
  } catch (error) {
    if (status) {
      status.hidden = false;
      status.textContent = sampleError(error, "the weather sample futures").text;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

// ---- Phase 5: world model simulator ----------------------------------------

const SIM_COLORS = ["#ffb86b", "#8ab4ff", "#ff7aa8"];
const simState = { payload: null, step: 0, timer: null };

function simFormat(value, unit) {
  const number = asNumber(value);
  if (number == null) return "—";
  const text = Math.abs(number) >= 1 ? number.toFixed(1) : String(Number(number.toPrecision(3)));
  if (!unit) return text;
  return unit === "°F" || unit === "°C" ? `${text}${unit}` : `${text} ${unit}`;
}

function simChart(payload, upTo) {
  // Keep the last ~5 weeks so the rolled-forward steps stay readable.
  const history = Array.isArray(payload.history) ? payload.history.slice(-36) : [];
  const base = payload.baseline || {};
  const horizon = Array.isArray(base.p50) ? base.p50.length : 0;
  const shown = Math.max(1, Math.min(upTo || horizon, horizon));
  const labels = history.map((point) => point.date || String(point.index));
  const actual = history.map((point) => asNumber(point.value));
  const pad = () => new Array(history.length).fill(null);
  const lastActual = actual.length ? actual[actual.length - 1] : null;
  const future = (list) => {
    const values = pad();
    if (lastActual != null) values[history.length - 1] = lastActual;
    for (let i = 0; i < horizon; i += 1) {
      values.push(i < shown && Array.isArray(list) ? asNumber(list[i]) : null);
    }
    return values;
  };
  for (let i = 1; i <= horizon; i += 1) {
    labels.push(`+${i}`);
    actual.push(null);
  }
  const low = pad();
  const high = pad();
  for (let i = 0; i < horizon; i += 1) {
    low.push(i < shown ? asNumber(base.p10 && base.p10[i]) : null);
    high.push(i < shown ? asNumber(base.p90 && base.p90[i]) : null);
  }
  const series = [
    { name: "Recent", color: "#e8eaed", values: actual },
    { name: "Baseline (median)", color: "#7cffd6", markers: true, values: future(base.p50) },
  ];
  (payload.scenarios || []).forEach((scenario, index) => {
    series.push({
      name: scenario.name || `Scenario ${index + 1}`,
      color: SIM_COLORS[index % SIM_COLORS.length],
      dashed: true,
      values: future(scenario.p50),
    });
  });
  return {
    ariaLabel: "World model simulation: baseline band and scenario medians",
    labels,
    series,
    bands: horizon ? [{ name: "Baseline 80% range", color: "#7cffd6", low, high }] : [],
    empty: "Run a simulation to roll the world forward.",
  };
}

function renderSimStep(step) {
  const payload = simState.payload;
  if (!payload) return;
  const base = payload.baseline || {};
  const horizon = Array.isArray(base.p50) ? base.p50.length : 0;
  const k = Math.max(1, Math.min(step, horizon));
  simState.step = k;
  const unit = payload.unit || "";
  const host = document.getElementById("sim-chart");
  const label = document.getElementById("sim-step-label");
  const slider = document.getElementById("sim-step");
  const readout = document.getElementById("sim-readout");
  if (host) charts.renderLineChart(host, simChart(payload, k));
  if (label) label.textContent = `${k} of ${horizon}`;
  if (slider) slider.value = String(k);
  if (!readout) return;
  readout.replaceChildren();
  const i = k - 1;
  const regime = Array.isArray(base.regime) ? base.regime[i] : null;
  const baseItem = document.createElement("li");
  baseItem.textContent =
    `Baseline: ${simFormat(base.p50 && base.p50[i], unit)} ` +
    `(80% range ${simFormat(base.p10 && base.p10[i], unit)} to ${simFormat(base.p90 && base.p90[i], unit)})` +
    (regime ? ` · regime: ${regime}` : "");
  readout.appendChild(baseItem);
  (payload.scenarios || []).forEach((scenario) => {
    const item = document.createElement("li");
    const delta = asNumber(scenario.delta_p50 && scenario.delta_p50[i]);
    const sign = delta != null && delta > 0 ? "+" : "";
    item.textContent =
      `${scenario.name}: ${simFormat(scenario.p50 && scenario.p50[i], unit)} ` +
      `(${simFormat(scenario.p10 && scenario.p10[i], unit)} to ${simFormat(scenario.p90 && scenario.p90[i], unit)}), ` +
      `${delta == null ? "" : `${sign}${simFormat(delta, unit)} vs baseline`}`;
    readout.appendChild(item);
  });
}

function stopSimPlayback() {
  if (simState.timer) {
    clearInterval(simState.timer);
    simState.timer = null;
  }
  const play = document.getElementById("sim-play");
  if (play) play.textContent = "▶ Play";
}

function toggleSimPlayback() {
  const payload = simState.payload;
  if (!payload) return;
  if (simState.timer) {
    stopSimPlayback();
    return;
  }
  const horizon = (payload.baseline && payload.baseline.p50 || []).length;
  let step = simState.step >= horizon ? 1 : simState.step + 1;
  const play = document.getElementById("sim-play");
  if (play) play.textContent = "❚❚ Pause";
  renderSimStep(step);
  simState.timer = setInterval(() => {
    step += 1;
    if (step > horizon) {
      stopSimPlayback();
      return;
    }
    renderSimStep(step);
  }, 450);
}

function renderSimulation(payload) {
  const result = document.getElementById("sim-result");
  const summary = document.getElementById("sim-summary");
  const model = document.getElementById("sim-model");
  const slider = document.getElementById("sim-step");
  if (!result || !payload || !payload.baseline) return;
  stopSimPlayback();
  simState.payload = payload;
  result.hidden = false;
  if (summary) summary.textContent = payload.summary || "Simulation ready.";
  const horizon = (payload.baseline.p50 || []).length;
  if (slider) {
    slider.max = String(Math.max(1, horizon));
  }
  if (model) {
    const info = payload.model || {};
    const regimes = Array.isArray(info.regimes)
      ? info.regimes.map((r) => `${r.label} ${Math.round(Number(r.share) * 100)}%`).join(", ")
      : "";
    const bt = payload.backtest || {};
    const trust = bt.holdout
      ? bt.beats_persistence
        ? "It beat the persistence baseline on held-out data."
        : "It did not beat persistence on held-out data here, so treat runs as scenarios, not forecasts."
      : "";
    model.textContent =
      `${info.description || ""} ${regimes ? `Regimes: ${regimes}.` : ""} ${trust}`.trim();
  }
  renderSimStep(horizon);
}

function parseSimValues(text) {
  return String(text || "")
    .split(/[\s,;]+/)
    .map((part) => Number(part.replace(/[^0-9eE+.-]/g, "")))
    .filter((value) => Number.isFinite(value));
}

function simScenarioFromForm(form, suffix) {
  const kind = form[`kind${suffix}`] ? form[`kind${suffix}`].value : "";
  if (!kind) return null;
  const value = Number(form[`value${suffix}`].value);
  const step = Number(form[`step${suffix}`].value) || 1;
  const name = (form[`name${suffix}`].value || `Scenario ${suffix}`).trim().slice(0, 40);
  return {
    name,
    events: [{ kind, step, value: Number.isFinite(value) ? value : 0, mode: "abs" }],
  };
}

function syncSimForm() {
  const form = document.getElementById("sim-form");
  if (!form) return;
  const series = form.series.value;
  const custom = document.getElementById("sim-custom");
  if (custom) custom.hidden = series !== "custom";
  const hint = document.getElementById("sim-unit-hint");
  if (hint) {
    hint.textContent =
      series === "weather"
        ? "Weather values are °F. Volatility × multiplies the day-to-day noise."
        : "Values are in the series’ own units. Volatility × multiplies the noise.";
  }
}

async function submitSimForm(event) {
  if (event) event.preventDefault();
  const form = document.getElementById("sim-form");
  const status = document.getElementById("sim-status");
  const button = document.getElementById("sim-run");
  if (!form) return;
  const series = form.series.value || "weather";
  const horizon = Math.min(60, Math.max(1, Math.floor(Number(form.horizon.value) || 14)));
  const scenarios = ["A", "B"]
    .map((suffix) => simScenarioFromForm(form, suffix))
    .filter(Boolean)
    .map((scenario) => ({
      ...scenario,
      events: scenario.events.map((ev) => ({ ...ev, step: Math.min(horizon, Math.max(1, ev.step)) })),
    }));
  const body = { horizon, n_paths: 128, scenarios };
  if (series === "custom") {
    const values = parseSimValues(form.values.value);
    if (values.length < 24) {
      if (status) {
        status.hidden = false;
        status.textContent = `Paste at least 24 numbers (you have ${values.length}).`;
      }
      return;
    }
    body.values = values.slice(-2000);
    const unit = (form.unit.value || "").trim();
    if (unit) body.unit = unit.slice(0, 32);
  } else {
    body.starter_id = series;
    if (series === "weather") body.display_unit = "°F";
  }
  if (status) {
    status.hidden = false;
    status.textContent = "Rolling 128 futures forward…";
  }
  if (button) button.disabled = true;
  try {
    const payload = await fetchJson("/analysis/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (status) status.hidden = true;
    renderSimulation(payload);
  } catch (error) {
    if (status) {
      status.hidden = false;
      status.textContent = error.message || "Could not run the simulation.";
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function openSimulatorWithValues(values, unit) {
  const form = document.getElementById("sim-form");
  if (!form) return;
  form.series.value = "custom";
  form.values.value = values.join(", ");
  form.unit.value = unit || "";
  syncSimForm();
  showToolView("simulator", { id: "simulator", name: "Simulator" });
  void submitSimForm();
}

function isWeatherPayload(payload) {
  return Boolean(payload) && (payload.starter_id === "weather" || payload.unit === "°C");
}

/** JEPA MAE is a °C delta for weather: scale to °F (no +32 offset). */
function jepaMaeText(payload, mae) {
  const number = asNumber(mae);
  if (number == null) return "—";
  if (isWeatherPayload(payload)) return `${formatWeatherMaeFahrenheit(number)}°F`;
  return number.toFixed(4);
}

function jepaSummaryText(payload) {
  if (!isWeatherPayload(payload) || !Array.isArray(payload.models)) {
    return payload.summary || "JEPA compare ready.";
  }
  const parts = payload.models
    .map((row) => {
      const mae = jepaMaeText(payload, row.mae);
      return mae === "—" ? null : `${row.label || row.name || "model"} MAE ${mae}`;
    })
    .filter(Boolean);
  const name = payload.name ? `the “${payload.name}” sample` : "the weather sample";
  return parts.length
    ? `On ${name} holdout: ${parts.join(", ")}.`
    : payload.summary || "JEPA compare ready.";
}

function renderJepaReport(payload) {
  const summary = document.getElementById("jepa-summary");
  const report = document.getElementById("jepa-report");
  const body = document.getElementById("jepa-compare-body");
  const status = document.getElementById("jepa-status");
  if (!summary || !report || !body) return;
  if (!payload || !Array.isArray(payload.models)) {
    summary.hidden = true;
    report.hidden = true;
    return;
  }
  if (status) status.hidden = true;
  summary.hidden = false;
  summary.textContent = jepaSummaryText(payload);
  report.hidden = false;
  body.replaceChildren();
  payload.models.forEach((row) => {
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = row.label || row.name || "model";
    const maeCell = document.createElement("td");
    maeCell.textContent = jepaMaeText(payload, row.mae);
    tr.append(name, maeCell);
    body.appendChild(tr);
  });
}

async function runJepaDemo() {
  const status = document.getElementById("jepa-status");
  const button = document.getElementById("jepa-run-btn");
  if (status) {
    status.hidden = false;
    status.textContent = "Pretraining JEPA and comparing on the weather sample…";
  }
  if (button) button.disabled = true;
  try {
    const payload = await fetchJson("/starters/weather/jepa-compare");
    state.lastJepa = payload;
    renderJepaReport(payload);
  } catch (error) {
    if (status) {
      status.hidden = false;
      status.textContent = sampleError(error, "the weather sample compare").text;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

const WORKSPACE_TABS = {
  forecast: "forecast",
  diffusion: "forecast",
  why: "forecast",
  evaluation: "forecast",
  simulator: "simulate",
  "what-if": "simulate",
  regimes: "analyze",
  pca: "analyze",
  kmeans: "analyze",
  train: "train",
  jepa: "train",
  "world-encoder": "train",
  workspace: "train",
  synthetic: "train",
  alerts: "train",
  reports: "train",
};

function currentWorkspaceTab() {
  const selected = document.querySelector('#workspace-tabs [role="tab"][aria-selected="true"]');
  return (selected && selected.dataset.tab) || "forecast";
}

// The workspace board lives in the Tools drawer: picking a workspace tool
// slides the drawer open (side drawer on desktop, bottom sheet on phones).
function openToolsDrawer() {
  try {
    if (typeof setRightPanel === "function") setRightPanel(false);
  } catch {
    // Called before the panel controls are wired up during boot.
  }
}

function openWorkspaceTab(tabId, sectionId) {
  openToolsDrawer();
  const tab = tabId || "forecast";
  const tabs = [...document.querySelectorAll('#workspace-tabs [role="tab"]')];
  const panels = [...document.querySelectorAll("#workspace-board [role=tabpanel]")];
  if (!tabs.length) return;
  tabs.forEach((button) => {
    const on = button.dataset.tab === tab;
    button.setAttribute("aria-selected", on ? "true" : "false");
    button.tabIndex = on ? 0 : -1;
  });
  panels.forEach((panel) => {
    panel.hidden = panel.dataset.tab !== tab;
  });
  if (tab === "forecast") renderDiffusionReport(state.lastDiffusion);
  if (tab === "analyze") {
    renderPcaReport(state.lastPca);
    renderRegimesReport(state.lastRegimes);
  }
  if (tab === "train") renderJepaReport(state.lastJepa);
  if (tab !== "simulate") stopSimPlayback();
  if (sectionId) {
    const section =
      document.getElementById(`view-${sectionId}`) ||
      document.querySelector(`#workspace-board [data-tool-view="${sectionId}"]`);
    if (section && typeof section.scrollIntoView === "function") {
      section.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
}

function showToolView(viewId, toolMeta) {
  const stage = document.getElementById("main-stage");
  if (!stage) return;
  const next = viewId || "chat";
  const workspaceTab = WORKSPACE_TABS[next];
  const standalone = document.querySelectorAll("#main-stage > [data-tool-view]");
  if (next === "chat" || workspaceTab) {
    stage.dataset.view = "chat";
    standalone.forEach((panel) => {
      panel.hidden = true;
    });
    if (workspaceTab) openWorkspaceTab(workspaceTab, next);
    closeMobileSidebar();
    syncHasChatClass();
    return;
  }
  stage.dataset.view = next;
  standalone.forEach((panel) => {
    panel.hidden = panel.getAttribute("data-tool-view") !== next;
  });
  if (next === "coming-soon" && toolMeta) {
    const title = document.getElementById("coming-soon-title");
    const body = document.getElementById("coming-soon-body");
    if (title) title.textContent = toolMeta.name || "Coming soon";
    if (body) {
      body.textContent =
        (toolMeta.description || "This tool is on the roadmap.") +
        " Chat and the live tools stay available meanwhile.";
    }
  }
  if (next !== "simulator") stopSimPlayback();
  document.querySelectorAll(".tool-nav-btn").forEach((button) => {
    const current = button.dataset.toolId === (toolMeta && toolMeta.id);
    button.setAttribute("aria-current", current || (next === "chat" && button.dataset.toolId === "chat") ? "page" : "false");
  });
  closeMobileSidebar();
  syncHasChatClass();
}

async function loadScenarioPanel() {
  const list = document.getElementById("scenario-list");
  const empty = document.getElementById("scenario-empty");
  const note = document.getElementById("scenario-note");
  if (!list) return;
  list.replaceChildren();
  try {
    const data = await fetchJson("/agent/scenarios");
    const scenarios = Array.isArray(data.scenarios) ? data.scenarios : [];
    if (!scenarios.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    for (const scenario of scenarios) {
      const row = document.createElement("li");
      const label = document.createElement("span");
      const seriesBit = scenario.series
        ? ` · ${scenario.series}${scenario.horizon ? ` h${scenario.horizon}` : ""}`
        : "";
      label.textContent = `${scenario.name}${seriesBit}`;
      const run = document.createElement("button");
      run.type = "button";
      run.className = "btn secondary btn-small";
      run.textContent = "Run";
      run.addEventListener("click", () => {
        void runSavedScenario(scenario.id);
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn secondary btn-small";
      remove.textContent = "Delete";
      remove.addEventListener("click", async () => {
        try {
          await fetchJson(`/agent/scenarios/${encodeURIComponent(scenario.id)}`, {
            method: "DELETE",
          });
          await loadScenarioPanel();
        } catch (error) {
          if (note) note.textContent = error.message || "Could not delete scenario.";
        }
      });
      row.append(label, run, remove);
      list.append(row);
    }
  } catch (error) {
    if (empty) empty.hidden = true;
    if (note) note.textContent = error.message || "Could not load scenarios.";
  }
}

async function runSavedScenario(scenarioId) {
  const note = document.getElementById("scenario-note");
  try {
    const data = await fetchJson(`/agent/scenarios/${encodeURIComponent(scenarioId)}`);
    const question =
      (data && typeof data.rerun_question === "string" && data.rerun_question.trim()) ||
      (data && data.scenario && typeof data.scenario.question === "string" && data.scenario.question.trim()) ||
      "";
    if (!question) {
      if (note) note.textContent = "Scenario has no question to run.";
      return;
    }
    showToolView("chat");
    rememberChatTurn(question);
    await handleQuestion(question);
    syncHasChatClass();
  } catch (error) {
    if (note) note.textContent = error.message || "Could not run scenario.";
  }
}

function weatherWhatIfDisplay(result) {
  if (!result || typeof result !== "object") return result;
  const c2f = (c) =>
    typeof c === "number" && Number.isFinite(c)
      ? Math.round((c * (9 / 5) + 32) * 100) / 100
      : c;
  const d2f = (c) =>
    typeof c === "number" && Number.isFinite(c)
      ? Math.round(c * (9 / 5) * 100) / 100
      : c;
  const mapPath = (block) => {
    if (!block || typeof block !== "object") return block;
    return {
      ...block,
      p50: Array.isArray(block.p50) ? block.p50.map(c2f) : block.p50,
      forecast: Array.isArray(block.forecast) ? block.forecast.map(c2f) : block.forecast,
    };
  };
  return {
    ...result,
    unit: "°F",
    storage_unit: "°C",
    shock: result.shock
      ? { ...result.shock, before: c2f(result.shock.before), after: c2f(result.shock.after) }
      : result.shock,
    baseline: mapPath(result.baseline),
    shocked: mapPath(result.shocked),
    delta: result.delta
      ? {
          ...result.delta,
          mean: d2f(result.delta.mean),
          p50: Array.isArray(result.delta.p50) ? result.delta.p50.map(d2f) : result.delta.p50,
          text: formatWhatIfSummary(result, "weather"),
        }
      : result.delta,
    summary: formatWhatIfSummary(result, "weather"),
  };
}

function formatWhatIfSummary(result, series) {
  const raw =
    (result && typeof result.summary === "string" && result.summary) ||
    `What-if on ${series || "series"} finished.`;
  if (!result || String(series || result.starter_id || "").toLowerCase() !== "weather") {
    return raw;
  }
  // API stores weather in °C; chat forecast replies use °F — match that here.
  const meanC = result.delta && typeof result.delta.mean === "number" ? result.delta.mean : null;
  if (meanC == null || !Number.isFinite(meanC)) {
    return `${raw} (weather values shown in chat as °F)`;
  }
  const meanF = meanC * (9 / 5);
  const abs = Math.abs(meanF);
  const approx = abs < 1e-9 ? "0" : String(Math.round(abs * 1000) / 1000);
  if (/leaves the .+ forecast almost unchanged/i.test(raw)) {
    return raw.replace(/\.$/, "") + " (°F).";
  }
  if (/lifts the /i.test(raw)) {
    return raw.replace(
      /lifts the (.+?) by about [-+0-9.eE]+(?:\s*\S+)? on average\.?/i,
      `lifts the $1 by about ${approx}°F on average.`
    );
  }
  if (/lowers the /i.test(raw)) {
    return raw.replace(
      /lowers the (.+?) by about [-+0-9.eE]+(?:\s*\S+)? on average\.?/i,
      `lowers the $1 by about ${approx}°F on average.`
    );
  }
  return `${raw} (Δ ≈ ${approx}°F)`;
}

async function runScenarioWhatIf(scenario) {
  const series = scenario && scenario.series ? String(scenario.series) : "";
  if (!series) throw new Error("Save a series on the scenario first.");
  const starters = new Set(["weather", "stocks", "crypto", "lunar", "near-earth"]);
  const body = {
    mode: "pct",
    value: -10,
    horizon: scenario.horizon || 1,
  };
  let result;
  if (starters.has(series.toLowerCase())) {
    result = await fetchJson("/analysis/what-if", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ starter_id: series.toLowerCase(), ...body }),
    });
  } else {
    result = await fetchJson(`/workspace/models/${encodeURIComponent(series)}/what-if`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  const text = formatWhatIfSummary(result, series);
  showToolView("chat");
  addReply(`What-if on “${scenario.name || series}” (−10% last input):\n\n${text}`);
}

async function submitWhatIfForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const output = document.getElementById("what-if-output");
  const series = form.series.value;
  const value = Number(form.value.value);
  try {
    const result = await fetchJson("/analysis/what-if", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        starter_id: series,
        mode: "pct",
        value: Number.isFinite(value) ? value : -10,
      }),
    });
    if (output) {
      output.hidden = false;
      output.textContent = JSON.stringify(
        series === "weather" ? weatherWhatIfDisplay(result) : result,
        null,
        2
      );
    }
    const summary = formatWhatIfSummary(result, series);
    showToolView("chat");
    addReply(summary);
  } catch (error) {
    if (output) {
      output.hidden = false;
      output.textContent = error.message || "What-if failed.";
    }
  }
}

async function loadMemoryPanel() {
  const list = document.getElementById("memory-list");
  const empty = document.getElementById("memory-empty");
  const note = document.getElementById("memory-scope-note");
  if (!list) return;
  list.replaceChildren();
  try {
    const data = await fetchJson("/agent/memory");
    const facts = Array.isArray(data.facts) ? data.facts : [];
    if (note) {
      const scope = data.scope === "owner" ? "owner account" : data.scope === "user" ? "signed-in account" : "this visitor";
      note.textContent = `Showing memory for your ${scope}.`;
    }
    if (!facts.length) {
      if (empty) empty.hidden = false;
    } else {
      if (empty) empty.hidden = true;
      for (const fact of facts) {
        const row = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = `${fact.key}: ${fact.value}`;
        const forget = document.createElement("button");
        forget.type = "button";
        forget.className = "btn secondary btn-small";
        forget.textContent = "Forget";
        forget.addEventListener("click", async () => {
          try {
            await fetchJson(`/agent/memory/${encodeURIComponent(fact.key)}`, { method: "DELETE" });
            await loadMemoryPanel();
          } catch (error) {
            if (note) note.textContent = error.message || "Could not forget that fact.";
          }
        });
        row.append(label, forget);
        list.append(row);
      }
    }
  } catch (error) {
    if (empty) empty.hidden = true;
    if (note) note.textContent = error.message || "Could not load memory.";
  }
  await loadScenarioPanel();
}

async function clearAllMemory() {
  const note = document.getElementById("memory-scope-note");
  try {
    await fetchJson("/agent/memory", { method: "DELETE" });
    await loadMemoryPanel();
    if (note) note.textContent = "Memory cleared.";
  } catch (error) {
    if (note) note.textContent = error.message || "Could not clear memory.";
  }
}

function activateTool(tool) {
  if (!tool) return;
  if (tool.href) {
    window.location.assign(tool.href);
    return;
  }
  if (tool.id === "talk") {
    showToolView("voice", tool);
    const talkBtn = document.getElementById("talk-toggle");
    if (talkBtn && !talk.active) talkBtn.focus();
    return;
  }
  const hasPanel =
    tool.view && document.querySelector(`[data-tool-view="${tool.view}"]`) !== null;
  if (tool.status === "coming-soon" || (tool.status === "in-progress" && !hasPanel)) {
    showToolView("coming-soon", tool);
    return;
  }
  showToolView(tool.view || "chat", tool);
  if (tool.id === "multimodal") {
    void loadMultimodalAllowance();
  }
  if (tool.id === "memory") {
    void loadMemoryPanel();
  }
  if (tool.id === "reports") {
    void loadReportsPanel();
  }
  if (tool.id === "alerts") {
    void loadAlertsPanel();
  }
}

let lastSyntheticCsv = "";
let lastSyntheticName = "synthetic.csv";

async function submitSyntheticForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const note = document.getElementById("synthetic-note");
  const preview = document.getElementById("synthetic-preview");
  const download = document.getElementById("synthetic-download");
  const train = document.getElementById("synthetic-train");
  const pattern = form.pattern.value || "sine";
  const length = Number(form.length.value) || 256;
  const noise = Number(form.noise.value);
  try {
    const data = await fetchJson("/analysis/synthetic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pattern,
        length,
        noise: Number.isFinite(noise) ? noise : 0.05,
        seed: 0,
      }),
    });
    lastSyntheticCsv = typeof data.csv === "string" ? data.csv : "";
    lastSyntheticName = `synthetic-${pattern}.csv`;
    if (note) note.textContent = data.summary || "Series generated.";
    if (preview) {
      const rows = Array.isArray(data.series) ? data.series.slice(0, 8) : [];
      preview.hidden = false;
      preview.textContent = JSON.stringify({ pattern: data.pattern, preview: rows }, null, 2);
    }
    if (download) download.hidden = !lastSyntheticCsv;
    if (train) train.hidden = !lastSyntheticCsv;
  } catch (error) {
    if (note) note.textContent = error.message || "Could not generate series.";
  }
}

function downloadSyntheticCsv() {
  if (!lastSyntheticCsv) return;
  const blob = new Blob([lastSyntheticCsv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = lastSyntheticName;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function trainFromSyntheticCsv() {
  if (!lastSyntheticCsv) return;
  const note = document.getElementById("synthetic-note");
  const file = new File([lastSyntheticCsv], lastSyntheticName, { type: "text/csv" });
  try {
    showToolView("chat");
    await handleCsvTrainFile(file);
  } catch (error) {
    if (note) note.textContent = error.message || "Could not start train from synthetic CSV.";
  }
}

async function loadAlertsPanel() {
  const ruleList = document.getElementById("alert-rule-list");
  const eventList = document.getElementById("alert-event-list");
  const note = document.getElementById("alert-note");
  if (!ruleList || !eventList) return;
  ruleList.replaceChildren();
  eventList.replaceChildren();
  try {
    const data = await fetchJson("/agent/alerts");
    const rules = Array.isArray(data.rules) ? data.rules : [];
    const events = Array.isArray(data.events) ? data.events : [];
    if (!rules.length) {
      appendTextItem(ruleList, "No alert rules yet.");
    }
    for (const rule of rules) {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = `${rule.name} · ${rule.kind} · ${rule.series}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn secondary btn-small";
      remove.textContent = "Delete";
      remove.addEventListener("click", async () => {
        try {
          await fetchJson(`/agent/alerts/${encodeURIComponent(rule.id)}`, {
            method: "DELETE",
          });
          await loadAlertsPanel();
        } catch (error) {
          if (note) note.textContent = error.message || "Could not delete alert.";
        }
      });
      row.append(label, remove);
      ruleList.append(row);
    }
    if (!events.length) {
      appendTextItem(eventList, "No fired alerts yet.");
    }
    for (const event of events) {
      const message =
        event.payload && typeof event.payload.message === "string"
          ? event.payload.message
          : JSON.stringify(event.payload || {});
      appendTextItem(
        eventList,
        `${event.acknowledged ? "✓ " : ""}${message}`
      );
    }
  } catch (error) {
    if (note) note.textContent = error.message || "Could not load alerts.";
  }
}

async function submitAlertForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const note = document.getElementById("alert-note");
  const kind = form.kind.value === "anomaly" ? "anomaly" : "threshold";
  const body = {
    name: form.name.value.trim(),
    series: form.series.value,
    kind,
    config:
      kind === "threshold"
        ? { op: form.op.value, value: Number(form.value.value) }
        : {},
  };
  try {
    await fetchJson("/agent/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    form.name.value = "";
    if (note) note.textContent = "Alert saved.";
    await loadAlertsPanel();
  } catch (error) {
    if (note) note.textContent = error.message || "Could not save alert.";
  }
}

async function checkAlertsNow() {
  const note = document.getElementById("alert-note");
  try {
    const data = await fetchJson("/agent/alerts/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const fired = Array.isArray(data.fired) ? data.fired : [];
    if (note) {
      note.textContent = fired.length
        ? `Fired ${fired.length} alert(s).`
        : "No alerts fired.";
    }
    if (fired.length) {
      const lines = fired.map((row) => {
        const message =
          row.result && typeof row.result.message === "string"
            ? row.result.message
            : "Alert fired.";
        const name = row.rule && row.rule.name ? row.rule.name : "alert";
        return `${name}: ${message}`;
      });
      addReply(lines.join("\n\n"));
    }
    await loadAlertsPanel();
  } catch (error) {
    if (note) note.textContent = error.message || "Check failed.";
  }
}

async function createShareableReport(series) {
  const note = document.getElementById("report-note");
  const data = await fetchJson("/agent/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ series }),
  });
  const path =
    (data && data.report && data.report.share_path) ||
    (data && data.report && data.report.id
      ? `/agent/reports/${data.report.id}`
      : "");
  if (!path) throw new Error("Report was created without a share path.");
  const url = new URL(path, window.location.origin).href;
  try {
    await navigator.clipboard.writeText(url);
    if (note) note.textContent = `Copied share link: ${url}`;
  } catch {
    if (note) note.textContent = `Share link: ${url}`;
  }
  addReply(`Shareable report for ${series}: ${url}`);
  return data;
}

async function loadReportsPanel() {
  const list = document.getElementById("report-list");
  const note = document.getElementById("report-note");
  if (!list) return;
  list.replaceChildren();
  try {
    const data = await fetchJson("/agent/reports");
    const reports = Array.isArray(data.reports) ? data.reports : [];
    if (!reports.length) {
      if (note && !note.textContent) note.textContent = "No reports yet — create one above.";
      return;
    }
    for (const report of reports) {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = `${report.title || report.series} · ${report.id}`;
      const open = document.createElement("button");
      open.type = "button";
      open.className = "btn secondary btn-small";
      open.textContent = "Open";
      open.addEventListener("click", () => {
        void openShareableReport(report.id);
      });
      row.append(label, open);
      list.append(row);
    }
  } catch (error) {
    if (note) note.textContent = error.message || "Could not load reports.";
  }
}

async function openShareableReport(reportId) {
  const title = document.getElementById("report-view-title");
  const body = document.getElementById("report-view-body");
  const panel = document.getElementById("report-view");
  const data = await fetchJson(`/agent/reports/${encodeURIComponent(reportId)}`);
  if (title) title.textContent = data.title || data.series || reportId;
  if (body) {
    const snap = data.snapshot || data;
    const lines = [];
    if (snap.forecast && snap.forecast.why && snap.forecast.why.explanation) {
      lines.push(`Why: ${snap.forecast.why.explanation}`);
    }
    if (snap.accuracy && typeof snap.accuracy.comparison === "string") {
      lines.push(snap.accuracy.comparison);
    }
    if (snap.regimes && typeof snap.regimes.summary === "string") {
      lines.push(snap.regimes.summary);
    }
    body.textContent = lines.length ? lines.join("\n\n") : JSON.stringify(snap, null, 2);
  }
  if (panel) panel.hidden = false;
}

async function submitReportForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const series = form.series.value || "weather";
  try {
    await createShareableReport(series);
    await loadReportsPanel();
  } catch (error) {
    const note = document.getElementById("report-note");
    if (note) note.textContent = error.message || "Could not create report.";
  }
}

async function saveScenarioFromForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const note = document.getElementById("scenario-note");
  const name = form.name.value.trim();
  const question = form.question.value.trim();
  const series = form.series.value.trim();
  try {
    const body = { name, question };
    if (series) body.series = series;
    await fetchJson("/agent/scenarios", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    form.reset();
    if (note) note.textContent = "Scenario saved.";
    await loadScenarioPanel();
  } catch (error) {
    if (note) note.textContent = error.message || "Could not save scenario.";
  }
}

function toolStatusBadgeText(status) {
  if (typeof toolsApi.statusLabel === "function") {
    return toolsApi.statusLabel(status);
  }
  if (status === "live") return "Live";
  if (status === "in-progress") return "In progress";
  if (status === "coming-soon") return "Coming soon";
  return status || "";
}

const PINNED_TOOL_IDS = ["chat", "forecast", "train", "live", "talk"];

function toolNavButton(tool) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tool-nav-btn";
  button.dataset.toolId = tool.id;
  const icon = document.createElement("span");
  icon.className = "tool-nav-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = tool.icon || "·";
  const meta = document.createElement("span");
  meta.className = "tool-nav-meta";
  const name = document.createElement("span");
  name.className = "tool-nav-name";
  name.textContent = tool.name;
  meta.append(name);
  if (tool.status === "coming-soon" || tool.status === "in-progress") {
    const status = document.createElement("span");
    status.className = "tool-nav-status";
    status.textContent = toolStatusBadgeText(tool.status);
    meta.append(status);
  }
  button.append(icon, meta);
  button.addEventListener("click", () => activateTool(tool));
  return button;
}

function renderToolNav() {
  const nav = document.getElementById("tool-nav");
  if (!nav) return;
  nav.replaceChildren();
  nav.hidden = true;
}

function isVerifiedOwner() {
  // Previewing as a member/guest must hide every owner-only surface,
  // even though the signed-in session underneath is still the owner's.
  if (state.preview) return false;
  return Boolean(state.account && state.account.owner_powers === "yes");
}

function renderOwnerTools() {
  const box = document.getElementById("owner-settings");
  const list = document.getElementById("owner-tool-list");
  if (!box || !list) return;
  list.replaceChildren();
  if (!isVerifiedOwner() || !toolsApi.TOOL_REGISTRY) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  for (const tool of toolsApi.TOOL_REGISTRY) {
    if (tool.id === "chat") continue;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "btn secondary btn-small";
    item.textContent = tool.name;
    item.addEventListener("click", () => {
      closeSignInModal();
      closeProfileMenu();
      activateTool(tool);
    });
    list.append(item);
  }
}

function renderToolsMenu() {
  const menu = document.getElementById("tools-menu");
  if (!menu || !toolsApi.TOOL_REGISTRY) return;
  menu.replaceChildren();
  for (const tool of toolsApi.TOOL_REGISTRY) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "tools-menu-item";
    item.setAttribute("role", "menuitem");
    const title = document.createElement("strong");
    title.textContent = `${tool.icon || ""} ${tool.name}`.trim();
    const desc = document.createElement("span");
    desc.className = "muted";
    const pending =
      tool.status === "coming-soon" || tool.status === "in-progress";
    desc.textContent = pending
      ? `${toolStatusBadgeText(tool.status)} — ${tool.description || ""}`
      : tool.description || "";
    item.append(title, desc);
    item.addEventListener("click", () => {
      if (typeof closePlusMenu === "function") closePlusMenu();
      activateTool(tool);
    });
    menu.append(item);
  }
}

function renderRoadmap() {
  const root = document.getElementById("tools-roadmap-list");
  const phases = toolsApi.ROADMAP;
  if (!root || !Array.isArray(phases)) return;
  root.replaceChildren();
  for (const phase of phases) {
    const card = document.createElement("article");
    card.className = "roadmap-phase";
    card.dataset.status = phase.status || "coming-soon";

    const head = document.createElement("header");
    head.className = "roadmap-phase-head";
    const title = document.createElement("h3");
    title.className = "roadmap-phase-title";
    title.textContent = phase.title || "";
    const badge = document.createElement("span");
    badge.className = "roadmap-status";
    badge.dataset.status = phase.status || "coming-soon";
    badge.textContent = toolStatusBadgeText(phase.status);
    head.append(title, badge);

    const list = document.createElement("ul");
    list.className = "roadmap-item-list";
    for (const item of phase.items || []) {
      const li = document.createElement("li");
      li.className = "roadmap-item";
      const name = document.createElement("strong");
      name.textContent = item.name || "";
      const desc = document.createElement("span");
      desc.textContent = item.description || "";
      li.append(name, desc);
      if (item.toolId) {
        const tool = toolsApi.byId(item.toolId);
        if (tool) {
          li.classList.add("roadmap-item-link");
          li.tabIndex = 0;
          li.setAttribute("role", "link");
          li.addEventListener("click", () => activateTool(tool));
          li.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              activateTool(tool);
            }
          });
        }
      }
      list.append(li);
    }

    card.append(head, list);
    root.append(card);
  }
}

function historyBucket(iso) {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return "Previous 7 days";
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startYesterday = new Date(startToday);
  startYesterday.setDate(startYesterday.getDate() - 1);
  const weekAgo = new Date(startToday);
  weekAgo.setDate(weekAgo.getDate() - 7);
  if (when >= startToday) return "Today";
  if (when >= startYesterday) return "Yesterday";
  if (when >= weekAgo) return "Previous 7 days";
  return "Older";
}

function loadChatHistory() {
  return chatHistory.load(state.account);
}

function rememberChatTurn(question) {
  const title = String(question || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!title) return;
  chatHistory.remember(state.account, {
    title,
    at: new Date().toISOString(),
    id: currentThreadId || null,
  });
  // A signed-in list comes from the server; keep showing the fresh local row
  // until the next refresh lands.
  if (remoteChatThreads && state.account) {
    remoteChatThreads = [
      { title, at: new Date().toISOString(), id: currentThreadId || null },
      ...remoteChatThreads.filter((row) => row && row.title !== title),
    ];
  }
  renderChatHistory();
}

function rerenderChatHistory() {
  const search = document.getElementById("history-search");
  renderChatHistory(search ? search.value : "");
}

async function refreshRemoteChatHistory() {
  const askedFor = state.account;
  if (!askedFor) {
    // Signed out: there is no account history to fetch or show.
    remoteChatThreads = null;
    rerenderChatHistory();
    return;
  }
  try {
    const data = await fetchJson("/agent/chats");
    const rows = chatHistory.acceptRemote(data, askedFor, state.account);
    if (!rows) return; // Account changed (or signed out) while loading.
    remoteChatThreads = rows;
    chatHistory.save(state.account, rows);
  } catch (error) {
    if (error && error.status === 401) {
      // The session is gone: never fall back to a cached account list.
      remoteChatThreads = null;
      chatHistory.clearAll();
    } else if (state.account !== askedFor) {
      return;
    } else {
      remoteChatThreads = null;
    }
  }
  rerenderChatHistory();
}

/* Sign-out, session loss or an account switch: drop every trace of the last
 * account's chats from memory, the sidebar, the open chat and this browser. */
function clearAccountChatState() {
  remoteChatThreads = null;
  currentThreadId = null;
  chatHistory.clearAll();
  const log = chatLog();
  if (log) log.replaceChildren();
  try {
    localStorage.removeItem(PERSONAL_MODEL_KEY);
  } catch {
    // Storage blocked: nothing saved to clear.
  }
  personalModelId = null;
  try {
    // Open project, canvas draft and landing hand-off are per tab and per account.
    sessionStorage.clear();
  } catch {
    // Storage blocked: nothing saved to clear.
  }
  const search = document.getElementById("history-search");
  if (search) search.value = "";
  renderChatHistory();
  if (typeof syncHasChatClass === "function") syncHasChatClass();
}

/* Called whenever the signed-in account may have changed. The owner's
 * preview modes swap state.account without changing who is signed in. */
function syncChatHistoryAccount() {
  if (state.preview) {
    renderChatHistory();
    return;
  }
  const id = (state.account && state.account.id) || null;
  if (id === (state.chatHistoryAccountId || null)) return;
  const previous = state.chatHistoryAccountId || null;
  state.chatHistoryAccountId = id;
  if (previous) clearAccountChatState();
  remoteChatThreads = null;
  renderChatHistory();
  if (id) void refreshRemoteChatHistory();
}

async function openSavedChat(entry) {
  showToolView("chat");
  if (!entry || !entry.id) {
    if (entry && entry.title) await handleQuestion(entry.title);
    return;
  }
  try {
    const data = await fetchJson(`/agent/chats/${encodeURIComponent(entry.id)}`);
    const messages = Array.isArray(data.messages) ? data.messages : [];
    const log = chatLog();
    if (log) log.replaceChildren();
    currentThreadId = entry.id;
    setChatMode("normal");
    document.dispatchEvent(
      new CustomEvent("henad:chat-opened", {
        detail: { id: entry.id, project_id: (data.thread && data.thread.project_id) || null },
      })
    );
    // A saved Both answer is: her opener (right after the question), Henad's
    // answer, then maybe her note. Rebuild it in the same stacked layout.
    let saved = null;
    let last = "";
    for (const message of messages) {
      if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
      const text = String(message.content || "").trim();
      if (!text) continue;
      const tag = `[${CO_HOST_NAME}] `;
      const isCohost = message.role === "assistant" && text.startsWith(tag);
      const body = isCohost ? text.slice(tag.length) : text;
      if (message.role === "user") {
        addMessage("user", text);
        saved = null;
        last = "user";
      } else if (message.role === "assistant" && text.startsWith("[Synthesis] ") && window.henadDual) {
        window.henadDual.savedSynthesis(text.slice("[Synthesis] ".length));
        saved = null;
        last = "synthesis";
      } else if (isCohost && last === "user") {
        saved = duoRow();
        saved.message.classList.add("solo");
        appendSavedHostCard(saved.row, "cohost", body, "opener");
        last = "opener";
      } else if (!isCohost && last === "opener" && saved) {
        appendSavedHostCard(saved.row, "henad", body, "main");
        last = "main";
      } else if (isCohost && last === "main" && saved) {
        appendSavedHostCard(saved.row, "cohost", body, body.length <= 320 ? "add" : "take");
        last = "follow";
      } else if (isCohost) {
        attachSavedCohostReply(body);
        last = "cohost";
      } else {
        addReply(hostText("henad", text));
        saved = null;
        last = "henad";
      }
    }
    syncHasChatClass();
    closeMobileSidebar();
  } catch {
    if (entry.title) await handleQuestion(entry.title);
  }
}

function renderChatHistory(filterText) {
  const host = document.getElementById("history-groups");
  if (!host) return;
  const needle = String(filterText || "").trim().toLowerCase();
  let entries = (state.account && remoteChatThreads) || loadChatHistory();
  if (needle) {
    entries = entries.filter((row) => String(row.title || "").toLowerCase().includes(needle));
  }
  host.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "hint history-empty";
    empty.textContent = needle ? "No matching chats." : "No saved chats yet.";
    host.append(empty);
    return;
  }
  const order = ["Today", "Yesterday", "Previous 7 days", "Older"];
  const groups = new Map(order.map((name) => [name, []]));
  for (const entry of entries) {
    const bucket = historyBucket(entry.at);
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(entry);
  }
  for (const name of order) {
    const rows = groups.get(name) || [];
    if (!rows.length) continue;
    const label = document.createElement("p");
    label.className = "history-group-label";
    label.textContent = name;
    host.append(label);
    for (const row of rows) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "history-item";
      if (row.id) button.dataset.threadId = row.id;
      if (row.id && row.id === currentThreadId) button.setAttribute("aria-current", "true");
      button.textContent = row.title;
      button.addEventListener("click", () => {
        void openSavedChat(row);
      });
      host.append(button);
    }
  }
}

function startNewChat() {
  setChatMode("normal");
  const log = chatLog();
  if (log) log.replaceChildren();
  currentThreadId = null;
  showToolView("chat");
  syncHasChatClass();
  document.dispatchEvent(new CustomEvent("henad:new-chat"));
  const search = document.getElementById("history-search");
  renderChatHistory(search ? search.value : "");
  const input = document.getElementById("chat-input");
  if (input) input.focus();
}

function resizeComposer() {
  const input = document.getElementById("chat-input");
  if (!input || input.tagName !== "TEXTAREA") return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}

/* ------------------------------------------------------------------ wire-up */

// Older builds saved the mode; drop it so it can never switch Unhinged on.
try {
  localStorage.removeItem(MODE_KEY);
} catch {
  // Storage blocked: nothing saved to clear.
}
// Older builds kept every account's chat list under one shared key.
chatHistory.removeLegacy();
setChatMode("normal");
renderHostPicker();
applyCohostName();
renderToolNav();
renderToolsMenu();
renderRoadmap();
renderChatHistory();
void refreshRemoteChatHistory();
showToolView("chat");

const memoryRefresh = document.getElementById("memory-refresh");
if (memoryRefresh) memoryRefresh.addEventListener("click", () => void loadMemoryPanel());
const memoryClear = document.getElementById("memory-clear");
if (memoryClear) memoryClear.addEventListener("click", () => void clearAllMemory());
const scenarioForm = document.getElementById("scenario-save-form");
if (scenarioForm) scenarioForm.addEventListener("submit", (event) => void saveScenarioFromForm(event));
const whatIfForm = document.getElementById("what-if-form");
if (whatIfForm) whatIfForm.addEventListener("submit", (event) => void submitWhatIfForm(event));
const reportForm = document.getElementById("report-create-form");
if (reportForm) reportForm.addEventListener("submit", (event) => void submitReportForm(event));
const alertForm = document.getElementById("alert-create-form");
if (alertForm) alertForm.addEventListener("submit", (event) => void submitAlertForm(event));
const alertCheck = document.getElementById("alert-check");
if (alertCheck) alertCheck.addEventListener("click", () => void checkAlertsNow());
const alertRefresh = document.getElementById("alert-refresh");
if (alertRefresh) alertRefresh.addEventListener("click", () => void loadAlertsPanel());
const syntheticForm = document.getElementById("synthetic-form");
if (syntheticForm) {
  syntheticForm.addEventListener("submit", (event) => void submitSyntheticForm(event));
}
const syntheticDownload = document.getElementById("synthetic-download");
if (syntheticDownload) {
  syntheticDownload.addEventListener("click", () => downloadSyntheticCsv());
}
const syntheticTrain = document.getElementById("synthetic-train");
if (syntheticTrain) {
  syntheticTrain.addEventListener("click", () => void trainFromSyntheticCsv());
}

document.getElementById("unhinged-toggle").addEventListener("click", () => {
  setChatMode(chatMode() === "unhinged" ? "normal" : "unhinged");
});
document.getElementById("talk-toggle").addEventListener("click", onTalkClick);

document.getElementById("chat-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.preview) {
    // Sending would run as the owner underneath, so preview stays
    // view-only: it shows limits and gates without acting as anyone.
    reportError(new Error("This is a preview — exit preview (top of the page) to send as yourself."));
    return;
  }
  // Unlock autoplay inside the send tap/Enter gesture so typed answers can speak.
  unlockTalkAudio();
  const input = document.getElementById("chat-input");
  const question = input.value.trim();
  if (pendingImage.dataUrl) {
    const image = pendingImage.dataUrl;
    input.value = "";
    resizeComposer();
    clearPendingImage();
    rememberChatTurn(`[Image] ${question || "Read this image"}`);
    handleImageQuestion(question, image).then(() => syncHasChatClass());
    return;
  }
  const fileAttached = Boolean(window.henadAbilities && window.henadAbilities.hasPendingFile());
  if (!question && !fileAttached) return;
  const asked = question || "Summarize this file.";
  input.value = "";
  resizeComposer();
  rememberChatTurn(asked);
  handleQuestion(asked).then(() => syncHasChatClass());
});

const attachImageBtn = document.getElementById("attach-image-btn");
const attachMenu = document.getElementById("attach-menu");
function closeAttachMenu() {
  if (!attachMenu || !attachImageBtn) return;
  attachMenu.hidden = true;
  attachImageBtn.setAttribute("aria-expanded", "false");
}
if (attachImageBtn && attachMenu) {
  attachImageBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = attachMenu.hidden;
    attachMenu.hidden = !open;
    attachImageBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  const attachMenuFile = document.getElementById("attach-menu-file");
  if (attachMenuFile) {
    attachMenuFile.addEventListener("click", () => {
      closeAttachMenu();
      closePlusMenu();
      promptImagePicker();
    });
  }
  const attachMenuCsv = document.getElementById("attach-menu-csv");
  if (attachMenuCsv) {
    attachMenuCsv.addEventListener("click", () => {
      closeAttachMenu();
      closePlusMenu();
      promptCsvPicker();
    });
  }
  document.addEventListener("click", (event) => {
    if (!attachMenu.hidden && !attachImageBtn.contains(event.target) && !attachMenu.contains(event.target)) {
      closeAttachMenu();
    }
  });
}

const chatModeBtn = document.getElementById("chat-mode-btn");
const chatModeMenu = document.getElementById("chat-mode-menu");
function closeChatModeMenu() {
  if (!chatModeMenu || !chatModeBtn) return;
  chatModeMenu.hidden = true;
  chatModeBtn.setAttribute("aria-expanded", "false");
}
function openChatModeMenu() {
  if (!chatModeMenu || !chatModeBtn) return;
  chatModeMenu.hidden = false;
  chatModeBtn.setAttribute("aria-expanded", "true");
}
if (chatModeBtn && chatModeMenu) {
  chatModeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (chatModeMenu.hidden) openChatModeMenu();
    else closeChatModeMenu();
  });
  chatModeMenu.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", (event) => {
    if (chatModeMenu.hidden) return;
    if (chatModeBtn.contains(event.target) || chatModeMenu.contains(event.target)) return;
    closeChatModeMenu();
  });
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeChatModeMenu();
});

(function bindWorkspaceTabs() {
  const tablist = document.getElementById("workspace-tabs");
  if (!tablist) return;
  const tabs = () => [...tablist.querySelectorAll('[role="tab"]')];
  tablist.addEventListener("click", (event) => {
    const tab = event.target.closest('[role="tab"]');
    if (!tab || !tablist.contains(tab)) return;
    openWorkspaceTab(tab.dataset.tab);
  });
  tablist.addEventListener("keydown", (event) => {
    const current = event.target.closest('[role="tab"]');
    if (!current || !tablist.contains(current)) return;
    const list = tabs();
    const index = list.indexOf(current);
    if (index < 0) return;
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % list.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + list.length) % list.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = list.length - 1;
    if (next < 0) return;
    event.preventDefault();
    list[next].focus();
    openWorkspaceTab(list[next].dataset.tab);
  });
})();

const forecastSeriesSelect = document.getElementById("forecast-series-select");
if (forecastSeriesSelect) {
  forecastSeriesSelect.addEventListener("change", () => {
    const question = forecastSeriesSelect.value;
    if (!question) return;
    rememberChatTurn(question);
    handleQuestion(question).then(() => syncHasChatClass());
  });
}
const forecastUploadBtn = document.getElementById("forecast-upload-btn");
const forecastCsvFile = document.getElementById("forecast-csv-file");
if (forecastUploadBtn && forecastCsvFile) {
  forecastUploadBtn.addEventListener("click", () => forecastCsvFile.click());
  forecastCsvFile.addEventListener("change", (event) => {
    const file = event.currentTarget.files && event.currentTarget.files[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (typeof uploadCsvFile === "function") {
      void uploadCsvFile(file);
    } else if (typeof handleCsvTrainFile === "function") {
      void handleCsvTrainFile(file);
    }
  });
}

document.querySelectorAll("[data-sim-preset]").forEach((button) => {
  button.addEventListener("click", () => applySimPreset(button.dataset.simPreset));
});

function applySimPreset(name) {
  if (name === "shock-10") {
    const form = document.getElementById("what-if-form");
    if (!form) return;
    const value = form.querySelector('[name="value"], #what-if-pct');
    if (value) value.value = "-10";
    if (typeof form.requestSubmit === "function") form.requestSubmit();
    else form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    return;
  }
  const form = document.getElementById("sim-form");
  if (!form) return;
  const set = (key, val) => {
    if (form.elements[key] != null) form.elements[key].value = val;
  };
  set("series", "weather");
  if (name === "cold") {
    set("nameA", "Cold snap");
    set("kindA", "shock");
    set("stepA", "1");
    set("valueA", "-15");
    set("kindB", "");
  } else if (name === "warm") {
    set("nameA", "Warm drift");
    set("kindA", "drift");
    set("stepA", "3");
    set("valueA", "1");
    set("kindB", "");
  }
  if (typeof form.requestSubmit === "function") form.requestSubmit();
  else form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
}

const loadSampleCsvBtn = document.getElementById("load-sample-csv-btn");
if (loadSampleCsvBtn) {
  loadSampleCsvBtn.addEventListener("click", () => {
    const form = document.getElementById("synthetic-form");
    if (!form) return;
    openWorkspaceTab("train", "synthetic");
    if (typeof form.requestSubmit === "function") form.requestSubmit();
    else form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  });
}

const multimodalAttach = document.getElementById("multimodal-attach");
if (multimodalAttach) {
  multimodalAttach.addEventListener("click", () => {
    showToolView("chat");
    promptImagePicker();
  });
}
const imageAttachRemove = document.getElementById("image-attachment-remove");
if (imageAttachRemove) imageAttachRemove.addEventListener("click", () => clearPendingImage());
const imageAttachFile = document.getElementById("image-attach-file");
if (imageAttachFile) {
  imageAttachFile.addEventListener("change", (event) => {
    const input = event.currentTarget;
    const file = input.files && input.files[0];
    input.value = "";
    if (file && window.henadAbilities && !window.henadAbilities.isImageFile(file)) {
      void window.henadAbilities.attach(file);
      return;
    }
    if (file) void setPendingImage(file);
  });
}
const chatSendBtn = document.querySelector("#chat-form .send-btn");
if (chatSendBtn) {
  // pointerup, not pointerdown: a touch pointerdown cannot unlock sound on iPhone.
  chatSendBtn.addEventListener("pointerup", () => unlockTalkAudio());
}

const chatFormEl = document.getElementById("chat-form");
if (chatFormEl) {
  chatFormEl.addEventListener("dragover", (event) => {
    if (event.dataTransfer && [...event.dataTransfer.items].some((item) => item.kind === "file")) {
      event.preventDefault();
    }
  });
  chatFormEl.addEventListener("drop", (event) => {
    const file = firstImageFile(event.dataTransfer && event.dataTransfer.files);
    const dropped = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (!file && dropped && window.henadAbilities) {
      event.preventDefault();
      void window.henadAbilities.attach(dropped);
      return;
    }
    if (!file) return;
    event.preventDefault();
    void setPendingImage(file);
  });
}

const chatInput = document.getElementById("chat-input");
if (chatInput) {
  chatInput.addEventListener("paste", (event) => {
    const file = firstImageFile(event.clipboardData && event.clipboardData.files);
    if (!file) return;
    event.preventDefault();
    void setPendingImage(file);
  });
  chatInput.addEventListener("input", resizeComposer);
  chatInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      unlockTalkAudio();
      document.getElementById("chat-form").requestSubmit();
    }
  });
}

function runChipAction(action) {
  const click = (id) => {
    const target = document.getElementById(id);
    if (target) target.click();
  };
  if (action === "simulator") showToolView("simulator");
  else if (action === "image") promptImagePicker();
  else if (action === "talk") click("talk-toggle");
  else if (action === "unhinged") click("unhinged-toggle");
}

document.querySelectorAll("#suggestion-chips .chip, #demo-chips .chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    if (chip.dataset.action) {
      runChipAction(chip.dataset.action);
      return;
    }
    rememberChatTurn(chip.dataset.question);
    handleQuestion(chip.dataset.question).then(() => syncHasChatClass());
  });
});

document.querySelectorAll(".tool-view .chip[data-question]").forEach((chip) => {
  chip.addEventListener("click", () => {
    showToolView("chat");
    rememberChatTurn(chip.dataset.question);
    handleQuestion(chip.dataset.question).then(() => syncHasChatClass());
  });
});

document.querySelectorAll(".back-to-chat").forEach((button) => {
  button.addEventListener("click", () => showToolView("chat"));
});

const simForm = document.getElementById("sim-form");
if (simForm) {
  simForm.addEventListener("submit", (event) => void submitSimForm(event));
  simForm.series.addEventListener("change", () => syncSimForm());
  syncSimForm();
}
const simPlay = document.getElementById("sim-play");
if (simPlay) simPlay.addEventListener("click", () => toggleSimPlayback());
const simStep = document.getElementById("sim-step");
if (simStep) {
  simStep.addEventListener("input", () => {
    stopSimPlayback();
    renderSimStep(Number(simStep.value) || 1);
  });
}
const diffusionRunBtn = document.getElementById("diffusion-run-btn");
if (diffusionRunBtn) {
  diffusionRunBtn.addEventListener("click", () => {
    void runDiffusionDemo();
  });
}

const jepaRunBtn = document.getElementById("jepa-run-btn");
if (jepaRunBtn) {
  jepaRunBtn.addEventListener("click", () => {
    void runJepaDemo();
  });
}

const newChatBtn = document.getElementById("new-chat-btn");
if (newChatBtn) newChatBtn.addEventListener("click", startNewChat);

const historySearch = document.getElementById("history-search");
if (historySearch) {
  historySearch.addEventListener("input", () => renderChatHistory(historySearch.value));
}

const toolsMenuBtn = document.getElementById("tools-menu-btn");
const plusMenu = document.getElementById("plus-menu");
function closePlusMenu() {
  if (!plusMenu || !toolsMenuBtn) return;
  plusMenu.hidden = true;
  toolsMenuBtn.setAttribute("aria-expanded", "false");
}
if (toolsMenuBtn && plusMenu) {
  toolsMenuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = plusMenu.hidden;
    plusMenu.hidden = !open;
    toolsMenuBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  plusMenu.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", (event) => {
    if (plusMenu.hidden) return;
    if (toolsMenuBtn.contains(event.target) || plusMenu.contains(event.target)) return;
    closePlusMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePlusMenu();
  });
}

setReplyMode(replyModeState);
for (const [id, value] of [["reply-mode-fast", "fast"], ["reply-mode-expert", "expert"]]) {
  const button = document.getElementById(id);
  if (button) button.addEventListener("click", () => setReplyMode(value));
}

const dictateBtn = document.getElementById("dictate-btn");
if (dictateBtn) {
  if (!speechRecognitionCtor()) {
    dictateBtn.hidden = true;
    dictateBtn.disabled = true;
  } else {
    dictateBtn.addEventListener("click", () => {
      if (dictation.active) stopDictation();
      else startDictation();
    });
  }
}

const getPremiumBtn = document.getElementById("get-premium-btn");
if (getPremiumBtn) {
  getPremiumBtn.addEventListener("click", () => {
    closePlusMenu();
    void openPremiumModal();
  });
}
// native-bridge.js reports the App Store storefront after launch; re-draw the
// plan buttons when it says the web checkout link is (or is no longer) offered.
window.addEventListener("henad:web-checkout", () => {
  if (state.voiceStatus) renderVoicePanel();
  renderPremiumModal();
});
const premiumClose = document.getElementById("premium-close");
if (premiumClose) premiumClose.addEventListener("click", closePremiumModal);
const premiumModal = document.getElementById("premium-modal");
if (premiumModal) {
  premiumModal.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closePremiumModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePremiumModal();
  });
}
updatePersonalModelUi();
const personalExit = document.getElementById("personal-model-exit");
if (personalExit) personalExit.addEventListener("click", () => setPersonalModel(null));
const personalUse = document.getElementById("personal-model-use");
if (personalUse) {
  personalUse.addEventListener("click", () => {
    const latest = personalModels[personalModels.length - 1];
    if (latest) {
      setPersonalModel(latest.id);
      showToolView("chat");
    }
  });
}
const personalDefault = document.getElementById("personal-model-default");
if (personalDefault) personalDefault.addEventListener("click", () => setPersonalModel(null));

function closeResetModelModal() {
  const modal = document.getElementById("reset-model-modal");
  if (modal) modal.hidden = true;
}
const personalReset = document.getElementById("personal-model-reset");
if (personalReset) {
  personalReset.addEventListener("click", () => {
    const modal = document.getElementById("reset-model-modal");
    if (modal) modal.hidden = false;
    const note = document.getElementById("reset-model-note");
    if (note) note.textContent = "";
    const cancel = document.getElementById("reset-model-cancel");
    if (cancel) cancel.focus();
  });
}
for (const id of ["reset-model-close", "reset-model-cancel"]) {
  const button = document.getElementById(id);
  if (button) button.addEventListener("click", closeResetModelModal);
}
const resetModal = document.getElementById("reset-model-modal");
if (resetModal) {
  resetModal.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeResetModelModal();
  });
}
const personalResetConfirm = document.getElementById("reset-model-confirm");
if (personalResetConfirm) {
  personalResetConfirm.addEventListener("click", async () => {
    const note = document.getElementById("reset-model-note");
    personalResetConfirm.disabled = true;
    try {
      const result = await fetchJson("/workspace/personal-model/reset", { method: "POST" });
      setPersonalModel(null);
      personalModels = [];
      updatePersonalModelUi();
      closeResetModelModal();
      await refreshWorkspace().catch(() => {});
      const status = document.getElementById("personal-model-status");
      if (status) {
        const removed = (result && result.removed) || {};
        status.textContent = `My model is blank again. Removed ${Number(removed.models || 0)} personal model(s) and ${Number(removed.datasets || 0)} private dataset(s). Henad™ and Nous were not touched.`;
      }
    } catch (error) {
      if (note) note.textContent = error.message || "Reset did not work. Try again.";
    } finally {
      personalResetConfirm.disabled = false;
    }
  });
}

const planFreeBtn = document.getElementById("plan-free-btn");
if (planFreeBtn) {
  planFreeBtn.addEventListener("click", () => {
    closePremiumModal();
    if (!state.account) openGate("signup");
  });
}
const planPlusBtn = document.getElementById("plan-plus-btn");
if (planPlusBtn) {
  planPlusBtn.addEventListener("click", () => {
    const status = state.voiceStatus;
    closePremiumModal();
    if (status && status.subscribed && !isNativeApp()) {
      void manageSubscription();
      return;
    }
    void startSubscribe("plus");
  });
}
const planProBtn = document.getElementById("plan-pro-btn");
if (planProBtn) {
  planProBtn.addEventListener("click", () => {
    const status = state.voiceStatus;
    if (!premiumServerHasPlans()) return;
    closePremiumModal();
    if (status && status.subscribed && !isNativeApp()) {
      void manageSubscription();
      return;
    }
    void startSubscribe("pro");
  });
}

const attachCsvBtn = document.getElementById("attach-csv-btn");
if (attachCsvBtn) {
  attachCsvBtn.addEventListener("click", () => {
    promptCsvPicker();
  });
}

const trainCsvPanelBtn = document.getElementById("train-csv-panel-btn");
if (trainCsvPanelBtn) {
  trainCsvPanelBtn.addEventListener("click", () => {
    showToolView("chat");
    handleQuestion("Train on my CSV").then(() => syncHasChatClass());
  });
}

const forecastActions = document.getElementById("forecast-panel-actions");
if (forecastActions) {
  for (const [label, question] of [
    ["Central Park temperature", "Try the Central Park temperature sample"],
    ["AAPL sample", "Try the AAPL sample"],
    ["Bitcoin sample", "Try the Bitcoin sample"],
  ]) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = label;
    chip.addEventListener("click", () => {
      showToolView("chat");
      rememberChatTurn(question);
      handleQuestion(question).then(() => syncHasChatClass());
    });
    forecastActions.append(chip);
  }
  const share = document.createElement("button");
  share.type = "button";
  share.className = "chip";
  share.textContent = "Share weather report";
  share.addEventListener("click", () => {
    showToolView("reports");
    void createShareableReport("weather")
      .then(() => loadReportsPanel())
      .catch((error) => reportError(error));
  });
  forecastActions.append(share);
}

const heroSignup = document.getElementById("hero-signup-btn");
if (heroSignup) {
  heroSignup.addEventListener("click", () => openGate("signup"));
}
document.getElementById("modal-close").addEventListener("click", closeSignInModal);
document.getElementById("sign-in-modal").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closeSignInModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeSignInModal();
  }
});

document.getElementById("sign-out-btn").addEventListener("click", async () => {
  clearAccountChatState();
  try {
    await fetchJson("/auth/logout", { method: "POST" });
  } catch (error) {
    reportError(error);
  }
  state.account = null;
  window.location.assign("/");
});

document.getElementById("train-btn").addEventListener("click", (event) => {
  startTraining(document.getElementById("training-output"));
  event.currentTarget.blur();
});

document.getElementById("dataset-upload-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.getElementById("dataset-file");
  const file = input.files && input.files[0];
  if (!file) {
    reportError(new Error("Choose a CSV file first."));
    return;
  }
  try {
    await uploadCsvFile(file);
    input.value = "";
    clearNotice();
    await refreshWorkspace();
  } catch (error) {
    reportError(error);
  }
});

document.getElementById("csv-train-file").addEventListener("change", (event) => {
  const input = event.currentTarget;
  const file = input.files && input.files[0];
  input.value = "";
  if (file) handleCsvTrainFile(file);
});

const sidebarToggle = document.getElementById("sidebar-toggle");
const sidebarBackdrop = document.getElementById("sidebar-backdrop");
const panelRightToggle = document.getElementById("panel-right-toggle");
const panelRightBackdrop = document.getElementById("panel-right-backdrop");
const isMobile = () => window.matchMedia("(max-width: 900px)").matches;
const LEFT_PANEL_KEY = "henadPanelLeftCollapsed";
const RIGHT_PANEL_KEY = "henadPanelRightCollapsed";

function panelPref(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePanelPref(key, collapsed) {
  try {
    localStorage.setItem(key, collapsed ? "1" : "0");
  } catch {
    // Storage blocked: the panels still toggle for this page view.
  }
}

function setSidebarControls() {
  const expanded = isMobile()
    ? document.body.classList.contains("sidebar-open")
    : !document.body.classList.contains("sidebar-collapsed");
  sidebarToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
  if (sidebarBackdrop) {
    sidebarBackdrop.hidden = !(isMobile() && document.body.classList.contains("sidebar-open"));
  }
  const rightExpanded = isMobile()
    ? document.body.classList.contains("panel-right-open")
    : !document.body.classList.contains("panel-right-collapsed");
  if (panelRightToggle) panelRightToggle.setAttribute("aria-expanded", rightExpanded ? "true" : "false");
  if (panelRightBackdrop) {
    panelRightBackdrop.hidden = !(isMobile() && document.body.classList.contains("panel-right-open"));
  }
}

function setLeftPanel(collapsed) {
  if (isMobile()) {
    document.body.classList.toggle("sidebar-open", !collapsed);
  } else {
    document.body.classList.toggle("sidebar-collapsed", collapsed);
  }
  savePanelPref(LEFT_PANEL_KEY, collapsed);
  setSidebarControls();
}

function setRightPanel(collapsed) {
  if (isMobile()) {
    document.body.classList.toggle("panel-right-open", !collapsed);
  } else {
    document.body.classList.toggle("panel-right-collapsed", collapsed);
  }
  savePanelPref(RIGHT_PANEL_KEY, collapsed);
  setSidebarControls();
}

function toggleLeftPanel() {
  const collapsed = isMobile()
    ? document.body.classList.contains("sidebar-open")
    : !document.body.classList.contains("sidebar-collapsed");
  setLeftPanel(collapsed);
}

function toggleRightPanel() {
  const collapsed = isMobile()
    ? document.body.classList.contains("panel-right-open")
    : !document.body.classList.contains("panel-right-collapsed");
  setRightPanel(collapsed);
}

function restorePanelPrefs() {
  // Desktop remembers hidden/shown; mobile always starts as a closed
  // drawer so a remembered "open" never covers a fresh page load.
  if (!isMobile()) {
    if (panelPref(LEFT_PANEL_KEY) === "1") document.body.classList.add("sidebar-collapsed");
    if (panelPref(RIGHT_PANEL_KEY) === "1" || panelPref(RIGHT_PANEL_KEY) === null) {
      document.body.classList.add("panel-right-collapsed");
    }
  } else if (panelPref(RIGHT_PANEL_KEY) === null) {
    document.body.classList.add("panel-right-collapsed");
  }
  setSidebarControls();
}

function renderPanelRightNav() {
  const nav = document.getElementById("panel-right-nav");
  if (!nav || !toolsApi.TOOL_REGISTRY) return;
  nav.replaceChildren();
  for (const tool of toolsApi.TOOL_REGISTRY) {
    if (tool.id === "chat") continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tool-nav-btn";
    button.textContent = `${tool.icon || "·"} ${tool.name}`;
    button.addEventListener("click", () => {
      if (isMobile()) setRightPanel(true);
      activateTool(tool);
    });
    nav.append(button);
  }
}

sidebarToggle.addEventListener("click", toggleLeftPanel);
if (panelRightToggle) panelRightToggle.addEventListener("click", toggleRightPanel);

document.getElementById("sidebar-close").addEventListener("click", () => setLeftPanel(true));
const panelRightClose = document.getElementById("panel-right-close");
if (panelRightClose) panelRightClose.addEventListener("click", () => setRightPanel(true));

if (sidebarBackdrop) {
  sidebarBackdrop.addEventListener("click", closeMobileSidebar);
}
if (panelRightBackdrop) {
  panelRightBackdrop.addEventListener("click", () => setRightPanel(true));
}

function toolsDrawerOpen() {
  return isMobile()
    ? document.body.classList.contains("panel-right-open")
    : !document.body.classList.contains("panel-right-collapsed");
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (!toolsDrawerOpen()) return;
  const modal = document.querySelector(".modal-backdrop:not([hidden])");
  if (modal) return;
  setRightPanel(true);
});

window.henadTools = {
  open: () => setRightPanel(false),
  close: () => setRightPanel(true),
  isOpen: toolsDrawerOpen,
};

// Elevated color-coded mode banner above the conversation area.
function updateModeBanner(override) {
  const banner = document.getElementById("mode-banner");
  const labelNode = document.getElementById("mode-banner-label");
  const subNode = document.getElementById("mode-banner-sub");
  if (!banner || !labelNode) return;
  const pickedText = (selector) => {
    const node = document.querySelector(selector + ' [role="radio"][aria-checked="true"]');
    return node ? node.textContent.trim() : "";
  };
  const hostKey = typeof selectedHost === "function" ? selectedHost() : "both";
  const hostLabel = pickedText("#host-picker") || (hostKey === "henad" ? "Henad™" : hostKey === "cohost" ? CO_HOST_NAME : "Both");
  const dualKey = window.henadDual && typeof window.henadDual.mode === "function" ? window.henadDual.mode() : "independent";
  const modeLabel = pickedText("#dual-picker") || pickedText("#dual-presets") || "Independent";
  const subMap = {
    independent: "Two minds, independent takes",
    debate: "Locked first takes, then cross-examination",
    collaborative: "Challenge each other, then build together",
    synthesis: "Both takes combined; disagreements kept",
  };
  let dataMode = dualKey;
  let text = "";
  let sub = "";
  if (override && override.label) {
    text = override.label;
    dataMode = override.mode || dualKey || "debate";
    sub = subMap[dataMode] || "Live dual thinking";
  } else if (hostKey === "henad") {
    dataMode = "solo-henad";
    text = "Henad™ · Solo";
    sub = "Single-host view";
  } else if (hostKey === "cohost") {
    dataMode = "solo-cohost";
    text = `${CO_HOST_NAME} · Solo`;
    sub = "Single-host view";
  } else {
    const isPreset = !subMap[dualKey];
    dataMode = isPreset ? "preset" : dualKey;
    text = `${hostLabel} · ${modeLabel}`;
    sub = subMap[dualKey] || "Preset dual thinking mode";
  }
  banner.dataset.mode = dataMode;
  labelNode.textContent = text;
  if (subNode) subNode.textContent = sub;
}
window.henadUpdateModeBanner = updateModeBanner;

// Compact "who answers · how they think" chip above the composer.
function updateComposerModeChip() {
  const label = document.getElementById("composer-mode-label");
  if (!label) return;
  const pickedText = (selector) => {
    const node = document.querySelector(selector + ' [role="radio"][aria-checked="true"]');
    return node ? node.textContent.trim() : "";
  };
  const host = pickedText("#host-picker") || "Both";
  const wrap = document.getElementById("dual-picker-wrap");
  const modeVisible = wrap && !wrap.hidden && getComputedStyle(wrap).display !== "none";
  const mode = modeVisible ? (pickedText("#dual-picker") || pickedText("#dual-presets")) : "";
  label.textContent = mode ? `${host} · ${mode}` : host;
  updateModeBanner();
}

// Wire top-bar History & Account controls and the sticky Presets popover.
{
  const topHistory = document.getElementById("topbar-history-btn");
  if (topHistory) {
    topHistory.addEventListener("click", () => {
      toggleLeftPanel();
      const open = isMobile()
        ? document.body.classList.contains("sidebar-open")
        : !document.body.classList.contains("sidebar-collapsed");
      if (open) {
        const search = document.getElementById("history-search");
        if (search) search.focus();
      }
    });
  }
  const topAccount = document.getElementById("topbar-account-btn");
  if (topAccount) {
    topAccount.addEventListener("click", () => {
      openSignInModal();
    });
  }
  const presetsBtn = document.getElementById("presets-menu-btn");
  const presetsPop = document.getElementById("presets-popover");
  if (presetsBtn && presetsPop) {
    const closePresets = () => {
      presetsPop.hidden = true;
      presetsBtn.setAttribute("aria-expanded", "false");
    };
    presetsBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = presetsPop.hidden;
      presetsPop.hidden = !willOpen;
      presetsBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });
    document.addEventListener("click", (event) => {
      if (presetsPop.hidden) return;
      if (presetsPop.contains(event.target) || event.target.closest("#presets-menu-btn")) return;
      closePresets();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !presetsPop.hidden) closePresets();
    });
  }
}

{
  const menu = document.getElementById("chat-mode-menu");
  if (menu && window.MutationObserver) {
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        updateComposerModeChip();
      });
    }).observe(menu, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-checked", "hidden"] });
  }
  updateComposerModeChip();
}

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  const typing =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable);
  if (typing) return;
  if (event.key === "[") {
    event.preventDefault();
    toggleLeftPanel();
  } else if (event.key === "]") {
    event.preventDefault();
    toggleRightPanel();
  }
});

window.addEventListener("resize", setSidebarControls);
restorePanelPrefs();
renderPanelRightNav();
setSidebarControls();
syncHasChatClass();

/* ------------------------------------------------- owner view-as-user */

const PREVIEW_ACCOUNT = {
  id: "preview-member",
  email: "member@example.test (preview)",
  role: "member",
  auth: "preview",
  mfa: "none",
  owner_powers: "no",
};

function previewVoiceStatus(as) {
  const plan = (state.voiceStatus && state.voiceStatus.plan) || {
    name: "Henad Plus",
    price_usd: 9,
    monthly_chars: 60000,
  };
  const plans = (state.voiceStatus && state.voiceStatus.plans) || [
    { id: "free", name: "Free", price_usd: 0, monthly_chars: 0, trial_chars: 5000, features: [] },
    { ...plan, id: "plus", features: [] },
    { id: "pro", name: "Henad Pro", price_usd: 19, monthly_chars: 150000, features: [] },
  ];
  if (as === "guest") {
    return {
      signed_in: false,
      voice: true,
      owner_unlimited: false,
      subscribed: false,
      checkout_available: false,
      plan,
      plans,
      subscription: null,
      balance: { free: 0, purchased: 0, plan: 0, spent: 0 },
      usage: [],
      message: "",
    };
  }
  return {
    signed_in: true,
    voice: true,
    owner_unlimited: false,
    subscribed: false,
    checkout_available: Boolean(state.voiceStatus && state.voiceStatus.checkout_available),
    plan,
    plans,
    subscription: null,
    balance: { free: 5000, purchased: 0, plan: 0, spent: 0 },
    usage: [],
    message: "",
  };
}

function enterPreview(as) {
  if (state.preview || (as !== "member" && as !== "guest")) return false;
  // Owner-only: the real signed-in account must be the verified owner.
  // This mirrors the server check (Actor.is_owner / session.owner);
  // the server still enforces every /owner/* route on its own.
  if (!isVerifiedOwner()) return false;
  state.preview = {
    as,
    realAccount: state.account,
    realVoiceStatus: state.voiceStatus,
    realGuest: { active: guest.active, remaining: guest.remaining, limit: guest.limit },
  };
  if (as === "member") {
    state.account = { ...PREVIEW_ACCOUNT };
    guest.active = false;
  } else {
    state.account = null;
    guest.active = true;
    guest.remaining = guest.limit;
  }
  state.voiceStatus = previewVoiceStatus(as);
  document.body.classList.add("preview-active");
  const banner = document.getElementById("preview-banner");
  const text = document.getElementById("preview-banner-text");
  if (banner && text) {
    banner.hidden = false;
    text.textContent =
      as === "member"
        ? "Previewing as a signed-in member — plan limits and gates are theirs, not yours. Your owner account is unchanged and nothing here sends as them."
        : "Previewing as a guest — 3 free text messages, voice is account-only. Your owner account is unchanged and nothing here sends as them.";
  }
  setAuthView("in");
  document.body.classList.toggle("guest-in", as === "guest");
  refreshAuthModal();
  renderVoicePanel();
  updateGuestBanner();
  refreshWorkspace().catch(() => {});
  refreshExperiments().catch(() => {});
  return true;
}

function exitPreview() {
  if (!state.preview) return;
  const real = state.preview;
  state.preview = null;
  state.account = real.realAccount;
  state.voiceStatus = real.realVoiceStatus;
  guest.active = real.realGuest.active;
  guest.remaining = real.realGuest.remaining;
  guest.limit = real.realGuest.limit;
  document.body.classList.remove("preview-active", "guest-in");
  const banner = document.getElementById("preview-banner");
  if (banner) banner.hidden = true;
  refreshAuthModal();
  renderVoicePanel();
  updateGuestBanner();
  refreshAccountDependents().catch(() => {});
}

const previewExit = document.getElementById("preview-exit");
if (previewExit) previewExit.addEventListener("click", exitPreview);

/* Small bridge for features.js / canvas.js (Projects, search, research, Canvas). */
window.henadChat = {
  fetchJson,
  addMessage,
  addReply,
  showSources,
  handleQuestion,
  startNewChat,
  openSavedChat,
  refreshHistory: refreshRemoteChatHistory,
  renderHistory: renderChatHistory,
  currentThreadId: () => currentThreadId,
  setThreadId: (id) => {
    currentThreadId = typeof id === "string" && id ? id : null;
  },
  closePlusMenu: () => closePlusMenu(),
  showChat: () => {
    showToolView("chat");
    syncHasChatClass();
  },
};

window.henadPreview = {
  enter: enterPreview,
  exit: exitPreview,
  active: () => Boolean(state.preview),
  as: () => (state.preview ? state.preview.as : null),
};


/* ------------------------------------------------------------- auth gate */

const HAS_ACCOUNT_KEY = "henadHasAccount";
const gate = { mode: "signup", step: "email", started: false, afterRecovery: null, setupToken: null };

// One-time owner setup link: /app?setup=<token>. Kept in memory only and
// stripped from the address bar right away.
(function readSetupLink() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("setup");
  if (!token) return;
  gate.setupToken = token;
  params.delete("setup");
  const rest = params.toString();
  window.history.replaceState({}, "", window.location.pathname + (rest ? `?${rest}` : ""));
})();

function setAuthView(view) {
  const body = document.body;
  body.classList.remove("auth-pending", "auth-in", "auth-out", "gate-open");
  if (view === "in") body.classList.add("auth-in");
  else if (view === "gate") body.classList.add("auth-out", "gate-open");
  else body.classList.add("auth-out");
}

function gateError(message) {
  const box = document.getElementById("gate-error");
  if (!box) return;
  box.textContent = message || "";
  box.hidden = !message;
}

function showGatePanel(id) {
  ["sign-in-form", "gate-mfa", "gate-setup", "gate-recovery"].forEach((panelId) => {
    const panel = document.getElementById(panelId);
    if (panel) panel.hidden = panelId !== id;
  });
  const signOut = document.getElementById("gate-sign-out");
  if (signOut) signOut.hidden = id === "sign-in-form";
  const title = document.getElementById("gate-title");
  if (title) {
    title.textContent =
      id === "gate-mfa"
        ? "Two-step sign-in"
        : id === "gate-setup"
          ? "Secure your account"
          : id === "gate-recovery"
            ? "Recovery codes"
            : "Sign up or log in";
  }
}

function syncGateMode() {
  const signup = gate.mode === "signup";
  const label = document.getElementById("gate-mode-label");
  const toggle = document.getElementById("show-sign-up");
  const password = document.getElementById("sign-in-password");
  const hint = document.getElementById("gate-password-hint");
  if (label) label.textContent = signup ? "Have an account?" : "New here?";
  if (toggle) toggle.textContent = signup ? "Log in" : "Create account";
  if (password) password.setAttribute("autocomplete", signup ? "new-password" : "current-password");
  if (hint) hint.hidden = !signup || gate.step !== "password";
  const button = document.getElementById("gate-continue");
  if (button) button.textContent = gate.step === "email" ? "Continue" : signup ? "Create account" : "Log in";
}

function openGate(mode) {
  if (mode === "login" || mode === "signup") gate.mode = mode;
  else gate.mode = localStorage.getItem(HAS_ACCOUNT_KEY) ? "login" : "signup";
  gate.step = "email";
  const row = document.getElementById("gate-password-row");
  if (row) row.hidden = true;
  gateError("");
  showGatePanel("sign-in-form");
  if (gate.setupToken) {
    gate.mode = "signup";
    const title = document.getElementById("gate-title");
    if (title) title.textContent = "Set up the owner account";
  }
  syncGateMode();
  setAuthView("gate");
  if (window.location.pathname !== "/app") window.history.pushState({}, "", "/app");
  syncGatePendingQuestion();
  const email = document.getElementById("sign-in-email");
  if (email) email.focus();
}

function onSessionLost() {
  if (isGuest()) return;
  if (!document.body.classList.contains("auth-in")) return;
  state.account = null;
  clearAccountChatState();
  syncChatHistoryAccount();
  openGate("login");
}

async function bootAuth() {
  // Read ?preview= before sign-in rewrites the address bar (enterApp
  // replaces /app with /). Owner-only either way: enterPreview refuses
  // anyone who is not the verified owner.
  const bootParams = new URLSearchParams(window.location.search);
  const wantedPreview = bootParams.get("preview");
  const account = await refreshAccount();
  if (account) {
    afterSignIn(account);
    if (wantedPreview === "member" || wantedPreview === "guest") {
      enterPreview(wantedPreview);
    }
  } else if (window.location.pathname === "/app") {
    // No account: guests go straight into the app with 3 free text messages.
    enterGuestApp();
  } else {
    setAuthView("out");
  }
  if (state.wantPlans) {
    state.wantPlans = false;
    if (!isNativeApp() && !document.body.classList.contains("gate-open")) void openPremiumModal();
  }
}

function afterSignIn(account) {
  guest.active = false;
  hideGuestPrompt();
  updateGuestBanner();
  state.account = account;
  localStorage.setItem(HAS_ACCOUNT_KEY, "1");
  clearOwnerChatLimit();
  refreshAuthModal();
  if (account.role === "owner" && account.auth !== "local" && account.mfa !== "ok") {
    setAuthView("gate");
    gateError("");
    if (account.mfa === "setup") {
      showGatePanel("gate-setup");
      syncPasskeyButtons();
    } else {
      showGatePanel("gate-mfa");
      syncPasskeyButtons();
    }
    return;
  }
  if (account.verify_required && window.henadVerify) {
    // Email not confirmed yet: the app waits until it is (server enforces too).
    window.henadVerify.show(account, () => {
      account.verify_required = false;
      enterApp();
    });
    return;
  }
  enterApp();
}

function playThinkingClip(hostId) {
  const host = hostId === "cohost" ? "nous" : "henad";
  const src = `/assets/thinking/${host}-1.wav`;
  try {
    const audio = new Audio(src);
    audio.volume = 0.85;
    const played = audio.play();
    if (played && typeof played.catch === "function") played.catch(() => {});
    if (window.henadOrbView && window.henadOrbView.setSentiment) {
      window.henadOrbView.setSentiment("Hmm, let me think...");
    }
  } catch {
    // A missing thinking clip must never block the answer.
  }
}

let orbStageBound = false;

function sizeOrbCanvas() {
  const canvas = document.getElementById("orb-canvas");
  if (!canvas) return;
  if (window.henadOrbView && typeof window.henadOrbView.resize === "function") {
    window.henadOrbView.resize();
    return;
  }
  const stage = document.getElementById("orb-stage") || canvas.parentElement || canvas;
  const canvasRect = canvas.getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  const width = canvasRect.width >= 2 ? canvasRect.width : stageRect.width;
  const height = canvasRect.height >= 2 ? canvasRect.height : stageRect.height;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(2, Math.floor(width * dpr));
  canvas.height = Math.max(2, Math.floor(height * dpr));
}

function bindOrbStage() {
  const canvas = document.getElementById("orb-canvas");
  if (!window.henadOrbView && canvas && window.HenadOrbs && typeof window.HenadOrbs.mount === "function") {
    window.henadOrbView = window.HenadOrbs.mount(canvas, {
      readAmps(readAnalyser) {
        if (window.__orbDebugVoice) return window.__orbDebugVoice;
        if (window.__orbDebugAmps) return window.__orbDebugAmps;
        const henad =
          conversationPlayer && conversationPlayer.analyserFor
            ? readAnalyser(conversationPlayer.analyserFor("henad"), "henad")
            : 0;
        const nous =
          conversationPlayer && conversationPlayer.analyserFor
            ? readAnalyser(conversationPlayer.analyserFor("cohost"), "nous")
            : 0;
        let mic = 0;
        try {
          if (talk.mic && talk.mic.analyser) mic = readAnalyser(talk.mic.analyser, "mic");
        } catch {
          mic = 0;
        }
        return { henad, nous, mic };
      },
    });
  }
  sizeOrbCanvas();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(sizeOrbCanvas);
  if (orbStageBound) return;
  orbStageBound = true;
  const stopBtn = document.getElementById("orb-stop");
  if (stopBtn) {
    stopBtn.addEventListener("click", () => {
      if (conversationPlayer && conversationPlayer.stop) conversationPlayer.stop();
      stopTalkAudio();
    });
  }
  const disconnectBtn = document.getElementById("orb-disconnect");
  if (disconnectBtn) {
    disconnectBtn.addEventListener("click", () => {
      disarmTalk({ persist: true });
    });
  }
  const historyBtn = document.getElementById("orb-history");
  const overlay = document.getElementById("history-overlay");
  const slot = document.getElementById("history-log-slot");
  const closeBtn = document.getElementById("history-close");
  const log = document.getElementById("chat-log");
  const stage = document.getElementById("chat-stage");
  function openHistory() {
    if (!overlay || !slot || !log) return;
    slot.append(log);
    overlay.hidden = false;
    if (window.henadTraining && typeof window.henadTraining.decorateReply === "function") {
      log.querySelectorAll(".message.assistant, .host-card").forEach((message) => {
        window.henadTraining.decorateReply(message, message.dataset.replyText || "");
      });
    }
  }
  function closeHistory() {
    if (!overlay || !stage || !log) return;
    overlay.hidden = true;
    stage.append(log);
  }
  if (historyBtn) historyBtn.addEventListener("click", openHistory);
  if (closeBtn) closeBtn.addEventListener("click", closeHistory);
  if (overlay) {
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeHistory();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && overlay && !overlay.hidden) closeHistory();
  });
}

function enterSharedApp() {
  bindOrbStage();
}

function enterApp() {
  setAuthView("in");
  enterSharedApp();
  if (window.location.pathname === "/app") window.history.replaceState({}, "", "/");
  if (gate.started) {
    consumeLandingIntent();
    return;
  }
  gate.started = true;
  loadDefaultDemos().catch(() => {});
  refreshAccountDependents().catch(() => {});
  refreshVoiceStatus().catch(() => {});
  armTalkForPhone();
  consumeLandingIntent();
}

function passkeysAvailable() {
  return typeof window.PublicKeyCredential === "function" && !!navigator.credentials;
}

function syncPasskeyButtons() {
  const ok = passkeysAvailable();
  ["gate-passkey-btn", "gate-add-passkey", "security-add-passkey"].forEach((id) => {
    const button = document.getElementById(id);
    if (button) button.hidden = !ok;
  });
}

function b64urlToBuffer(text) {
  const clean = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out.buffer;
}

function bufferToB64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function postJson(url, body) {
  return fetchJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
}

function showRecoveryCodes(codes, then) {
  if (!codes || !codes.length) {
    then();
    return;
  }
  const list = document.getElementById("gate-recovery-list");
  list.replaceChildren();
  codes.forEach((code) => {
    const item = document.createElement("li");
    item.textContent = code;
    list.append(item);
  });
  gate.afterRecovery = then;
  setAuthView("gate");
  showGatePanel("gate-recovery");
}

async function finishSecondFactor(result) {
  const account = await refreshAccount();
  const done = () => {
    if (account) afterSignIn(account);
    else openGate("login");
  };
  showRecoveryCodes(result && result.recovery_codes, done);
}

async function registerPasskey() {
  gateError("");
  const options = await postJson("/auth/webauthn/register/options");
  const publicKey = options.publicKey;
  publicKey.challenge = b64urlToBuffer(publicKey.challenge);
  publicKey.user.id = b64urlToBuffer(publicKey.user.id);
  publicKey.excludeCredentials = (publicKey.excludeCredentials || []).map((item) => ({
    ...item,
    id: b64urlToBuffer(item.id),
  }));
  const credential = await navigator.credentials.create({ publicKey });
  if (!credential) throw new Error("Passkey setup was cancelled.");
  const result = await postJson("/auth/webauthn/register/verify", {
    challenge_id: options.challenge_id,
    id: credential.id,
    clientDataJSON: bufferToB64url(credential.response.clientDataJSON),
    attestationObject: bufferToB64url(credential.response.attestationObject),
  });
  await finishSecondFactor(result);
}

async function usePasskey() {
  gateError("");
  const options = await postJson("/auth/webauthn/login/options");
  const publicKey = options.publicKey;
  publicKey.challenge = b64urlToBuffer(publicKey.challenge);
  publicKey.allowCredentials = (publicKey.allowCredentials || []).map((item) => ({
    ...item,
    id: b64urlToBuffer(item.id),
  }));
  const assertion = await navigator.credentials.get({ publicKey });
  if (!assertion) throw new Error("Passkey sign-in was cancelled.");
  const result = await postJson("/auth/webauthn/login/verify", {
    challenge_id: options.challenge_id,
    id: assertion.id,
    clientDataJSON: bufferToB64url(assertion.response.clientDataJSON),
    authenticatorData: bufferToB64url(assertion.response.authenticatorData),
    signature: bufferToB64url(assertion.response.signature),
  });
  await finishSecondFactor(result);
}

async function startTotpSetup() {
  gateError("");
  const result = await postJson("/auth/mfa/totp/setup");
  setAuthView("gate");
  showGatePanel("gate-setup");
  document.getElementById("gate-totp").hidden = false;
  document.getElementById("gate-totp-secret").textContent = result.secret.replace(/(.{4})/g, "$1 ").trim();
  document.getElementById("gate-totp-link").href = result.otpauth_url;
  document.getElementById("gate-totp-code").focus();
}

async function refreshSecuritySummary() {
  const summary = document.getElementById("security-summary");
  if (!summary) return;
  try {
    const status = await fetchJson("/auth/mfa/status");
    const parts = [];
    parts.push(status.passkeys ? `${status.passkeys} passkey${status.passkeys === 1 ? "" : "s"}` : "no passkey");
    parts.push(status.totp ? "authenticator app on" : "no authenticator app");
    parts.push(`${status.recovery_codes_left} recovery codes left`);
    summary.textContent = parts.join(" · ");
  } catch {
    summary.textContent = "";
  }
  syncPasskeyButtons();
}

function gateAction(fn) {
  return (event) => {
    if (event) event.preventDefault();
    Promise.resolve()
      .then(fn)
      .catch((error) => {
        const message =
          error && error.name === "NotAllowedError"
            ? "Passkey request was cancelled or timed out."
            : (error && error.message) || "Something went wrong.";
        if (document.body.classList.contains("gate-open")) gateError(message);
        else reportError(error);
      });
  };
}

document.getElementById("sign-in-form").addEventListener(
  "submit",
  gateAction(async () => {
    const form = document.getElementById("sign-in-form");
    const email = form.email.value.trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      gateError("Enter your email.");
      return;
    }
    gateError("");
    if (gate.step === "email") {
      gate.step = "password";
      document.getElementById("gate-password-row").hidden = false;
      syncGateMode();
      form.password.focus();
      return;
    }
    const password = form.password.value;
    if (!password) {
      gateError("Enter your password.");
      return;
    }
    const payload = { email, password };
    let account;
    if (gate.mode === "signup") {
      if (gate.setupToken) payload.setup_token = gate.setupToken;
      try {
        account = await postJson("/auth/signup", payload);
      } catch (error) {
        // Someone who already has an account often taps "Create account".
        // Try their password as a log-in before showing an error.
        if (!error || error.status !== 409 || !/already exists/i.test(error.message || "")) throw error;
        gate.mode = "login";
        syncGateMode();
        try {
          account = await postJson("/auth/login", { email, password });
        } catch (loginError) {
          if (loginError && loginError.status === 401 && /invalid email or password/i.test(loginError.message || "")) {
            throw new Error("That email already has an account. Enter its password and tap Log in.");
          }
          throw loginError;
        }
      }
    } else {
      account = await postJson("/auth/login", payload);
    }
    gate.setupToken = null;
    form.password.value = "";
    afterSignIn(account);
  })
);

document.getElementById("show-sign-up").addEventListener("click", () => {
  gate.mode = gate.mode === "signup" ? "login" : "signup";
  gateError("");
  syncGateMode();
});

document.getElementById("gate-code-form").addEventListener(
  "submit",
  gateAction(async () => {
    const field = document.getElementById("gate-code");
    const result = await postJson("/auth/mfa/verify", { code: field.value.trim() });
    field.value = "";
    await finishSecondFactor(result);
  })
);

document.getElementById("gate-totp-form").addEventListener(
  "submit",
  gateAction(async () => {
    const field = document.getElementById("gate-totp-code");
    const result = await postJson("/auth/mfa/totp/confirm", { code: field.value.trim() });
    field.value = "";
    document.getElementById("gate-totp").hidden = true;
    await finishSecondFactor(result);
  })
);

document.getElementById("gate-passkey-btn").addEventListener("click", gateAction(usePasskey));
document.getElementById("gate-add-passkey").addEventListener("click", gateAction(registerPasskey));
document.getElementById("gate-add-totp").addEventListener("click", gateAction(startTotpSetup));
document.getElementById("gate-recovery-done").addEventListener("click", () => {
  document.getElementById("gate-recovery-list").replaceChildren();
  const next = gate.afterRecovery;
  gate.afterRecovery = null;
  if (next) next();
});
document.getElementById("gate-sign-out").addEventListener("click", async () => {
  clearAccountChatState();
  try {
    await fetchJson("/auth/logout", { method: "POST" });
  } catch {
    // Leaving anyway.
  }
  state.account = null;
  window.location.assign("/");
});
document.getElementById("security-add-passkey").addEventListener(
  "click",
  gateAction(async () => {
    closeSignInModal();
    await registerPasskey();
  })
);
document.getElementById("security-add-totp").addEventListener(
  "click",
  gateAction(async () => {
    closeSignInModal();
    await startTotpSetup();
  })
);
document.getElementById("security-new-codes").addEventListener(
  "click",
  gateAction(async () => {
    const result = await postJson("/auth/mfa/recovery/regenerate");
    closeSignInModal();
    showRecoveryCodes(result.recovery_codes, () => enterApp());
  })
);
document.getElementById("account-open-gate").addEventListener("click", () => {
  closeSignInModal();
  openGate("login");
});
document.querySelectorAll("[data-open-gate]").forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openGate(link.dataset.openGate);
  });
});
window.addEventListener("popstate", () => {
  if (document.body.classList.contains("auth-in")) return;
  if (window.location.pathname === "/app") {
    if (state.account) openGate();
    else enterGuestApp();
  } else setAuthView("out");
});

/* ------------------------------------------------------------------- boot */

document.querySelectorAll("[data-view-open]").forEach((button) => {
  button.addEventListener("click", () => showToolView(button.dataset.viewOpen));
});


function closeProfileMenu() {
  const menu = document.getElementById("profile-menu");
  const btn = document.getElementById("account-btn");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function openProfileMenu() {
  const menu = document.getElementById("profile-menu");
  const btn = document.getElementById("account-btn");
  if (!menu || !btn) return;
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
}

function pendingLandingQuestion() {
  try {
    return sessionStorage.getItem("henadLandingQuestion") || "";
  } catch {
    return "";
  }
}

function showLandingNeedAccount(question, action) {
  const box = document.getElementById("landing-need-account");
  const quote = document.getElementById("landing-need-account-q");
  const lead = document.getElementById("landing-need-account-lead");
  if (!box) {
    openGate("signup");
    return;
  }
  const text = String(question || "").trim();
  if (quote) {
    quote.textContent = text && !action ? text : "";
    quote.hidden = !quote.textContent;
  }
  if (lead) {
    lead.textContent = action === "talk"
      ? "Talk is available after you create a free account or sign in."
      : action === "image"
        ? "To attach a chart or photo, create a free account or sign in."
        : text
          ? "To send this, create a free account or sign in. Your question stays with you."
          : "To chat, create a free account or sign in.";
  }
  box.hidden = false;
  box.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function syncGatePendingQuestion() {
  const text = pendingLandingQuestion();
  const lead = document.getElementById("gate-pending-lead");
  const quote = document.getElementById("gate-pending-q");
  if (lead) {
    lead.hidden = !text;
    lead.textContent = text ? "Your question is saved and will be sent after you sign in." : "";
  }
  if (quote) {
    quote.hidden = !text;
    quote.textContent = text;
  }
}

function startFromLanding(question, action) {
  const input = document.getElementById("landing-input");
  const text = String(question || (input && input.value) || "").trim();
  if (text && input) input.value = text;
  if (text) {
    try {
      sessionStorage.setItem("henadLandingQuestion", text);
    } catch {
      // Storage blocked: the account prompt still appears.
    }
  }
  if (action) {
    try {
      sessionStorage.setItem("henadLandingAction", action);
    } catch {
      // Storage blocked.
    }
  }
  // Guests can send text right away: go into the app, where the question is
  // sent against the 3 free guest messages (or the signup prompt is shown).
  enterGuestApp();
}

const landingForm = document.getElementById("landing-composer");
if (landingForm) {
  landingForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = document.getElementById("landing-input");
    startFromLanding(input && input.value.trim(), null);
  });
  const landingInput = document.getElementById("landing-input");
  if (landingInput) {
    landingInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        landingForm.requestSubmit();
      }
    });
  }
}
document.querySelectorAll("[data-landing-q], [data-landing-action]").forEach((chip) => {
  chip.addEventListener("click", () => {
    startFromLanding(chip.dataset.landingQ || "", chip.dataset.landingAction || "");
  });
});

document.getElementById("account-btn").addEventListener("click", (event) => {
  event.stopPropagation();
  if (!state.account) {
    openSignInModal();
    return;
  }
  openProfileMenu();
});
const profileSettings = document.getElementById("profile-settings");
if (profileSettings) profileSettings.addEventListener("click", () => {
  closeProfileMenu();
  openSignInModal();
});
const profileAbout = document.getElementById("profile-about");
if (profileAbout) profileAbout.addEventListener("click", () => {
  closeProfileMenu();
  closeSignInModal();
  showToolView("about");
});
const profileSignOut = document.getElementById("profile-sign-out");
if (profileSignOut) profileSignOut.addEventListener("click", () => {
  closeProfileMenu();
  document.getElementById("sign-out-btn").click();
});
const settingsVoice = document.getElementById("settings-voice-btn");
if (settingsVoice) settingsVoice.addEventListener("click", () => {
  closeSignInModal();
  showToolView("voice");
});
const settingsAbout = document.getElementById("settings-about-btn");
if (settingsAbout) settingsAbout.addEventListener("click", () => {
  closeSignInModal();
  showToolView("about");
});
document.addEventListener("click", (event) => {
  const menu = document.getElementById("profile-menu");
  if (!menu || menu.hidden) return;
  if (menu.contains(event.target) || event.target.closest("#account-btn")) return;
  closeProfileMenu();
});

function consumeLandingIntent() {
  let question = "";
  let action = "";
  try {
    question = sessionStorage.getItem("henadLandingQuestion") || "";
    action = sessionStorage.getItem("henadLandingAction") || "";
    sessionStorage.removeItem("henadLandingQuestion");
    sessionStorage.removeItem("henadLandingAction");
  } catch {
    return;
  }
  if (action === "talk") {
    const talkBtn = document.getElementById("talk-toggle");
    if (talkBtn) talkBtn.click();
  } else if (action === "image") {
    const imgBtn = document.getElementById("attach-image-btn");
    if (imgBtn) imgBtn.click();
  } else if (question) {
    const input = document.getElementById("chat-input");
    if (input) input.value = question;
    handleQuestion(question);
  }
}

bootAuth();

