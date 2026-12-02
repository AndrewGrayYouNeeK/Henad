/**
 * Shared humor rule for both hosts: wit can land inside a real answer,
 * but never as a random joke or a labeled "joke".
 */

/** Appended to both hosts' prompts, including Unhinged and Talk. */
export const NO_RANDOM_JOKES =
  "Humor may show up naturally inside a real answer (a wry aside or a sharp comparison), but never tell a random or unprompted joke, never open with a joke unrelated to the question, and never label humor as a joke: do not say \"here's a joke\", \"Joke:\", \"just kidding\", or \"(joke)\". If they ask for a joke, tell one without labeling it.";

/**
 * Announcements that a line is a joke. Used to flag and strip labels, not to
 * hunt for humor itself (a wry aside inside an answer is fine).
 */
const JOKE_LABEL = new RegExp(
  String.raw`\bhere(?:'s| is)(?: a| an)?(?: quick| little| short| funny)? joke(?:\s+for you)?(?:\s*[:.\u2014\u2013-]\s*|\s+|$)` +
    String.raw`|\bjoke\s+of\s+the\s+day(?:\s*[:.\u2014\u2013-]\s*|\s+|$)` +
    String.raw`|(?:^|[.!?]\s+)joke\s*[:\u2014\u2013-]\s*` +
    String.raw`|\(\s*joke\s*\)|\[\s*joke\s*\]` +
    String.raw`|\bjust kidding\b[!.]?`,
  "gi",
);

/** A standalone joke setup at the very start of a reply, when nobody asked for one. */
const UNRELATED_JOKE_OPENER =
  /^(?:here(?:'s| is)(?: a| an)?(?: quick| little| short| funny)? joke\b|joke\s*(?:of the day)?\s*[:\u2014\u2013-]|knock[ -]?knock\b|why did the \w+|a \w+, an? \w+, and an? \w+)/i;

export function hasJokeLabel(text: string): boolean {
  JOKE_LABEL.lastIndex = 0;
  return JOKE_LABEL.test(String(text || ""));
}

export function opensWithUnrelatedJoke(text: string): boolean {
  return UNRELATED_JOKE_OPENER.test(String(text || "").trim());
}

/** Drop "Joke:", "here's a joke", "just kidding", and "(joke)" labels from a reply. */
export function stripJokeLabels(text: string): string {
  const value = String(text || "");
  JOKE_LABEL.lastIndex = 0;
  if (!JOKE_LABEL.test(value)) return value;
  JOKE_LABEL.lastIndex = 0;
  const next = value.replace(JOKE_LABEL, (match) => {
    if (/^[.!?]\s+joke/i.test(match)) return match[0] + " ";
    return " ";
  });
  // Only tidy punctuation around a removed label. Do not collapse whitespace
  // globally: that would flatten indented code blocks.
  return next
    .replace(/[ \t]+,/g, ",")
    .replace(/[ \t]+([.!?])/g, "$1")
    .replace(/[,;][ \t]*$/g, "")
    .trim();
}

/**
 * Shared rule for every host prompt: the hosts answer the question and never
 * volunteer how they were built or trained. A direct "how do you work?" gets one
 * short plain line, with no model or provider names.
 */
export const NO_TRAINING_TALK =
  "Never talk about how you were built or what you were trained on: no training data, fine-tuning, datasets, model versions, knowledge cutoffs, or providers, and no \"as an AI\" or \"in my training\". Just answer the question. Only if the person directly asks how you work or where your answers come from, give one short plain sentence (YouNeeK built you, and you check live sources when you can) with no model or provider names and no technical detail, then get back to being useful.";

/** Did the person ask how the host works / where it learned things? Then a short answer is fine. */
export function asksHowItWorks(question: string): boolean {
  const q = String(question || "").toLowerCase();
  return (
    /\b(trained|training|fine-?tun\w*|dataset|data set|knowledge cut-?off|pre-?train\w*)\b/.test(q) ||
    /\bhow (?:do|did|does) (?:you|henad|nous)\b[^?]{0,40}\b(?:work|know|learn|think|get (?:your|the) (?:answers?|info\w*)|answer)\b/.test(q) ||
    /\bwhere (?:do|did) you (?:get|learn|pull|find)\b/.test(q) ||
    /\b(?:what|which) (?:data|sources?|info\w*) (?:do|did) you\b/.test(q) ||
    /\bhow (?:are|were) you (?:built|made|created|put together)\b/.test(q) ||
    /\btell me about (?:yourself|how you work)\b/.test(q) ||
    /\bwhat (?:are|is) (?:you|henad|nous)\b[^?]{0,20}\b(?:made of|built on|running on)\b/.test(q)
  );
}

const TRAINING_CLAUSE =
  /\b(?:i|i'm|i am|i was|i've|i have|we were|my|our)\b[^.!?\n]{0,70}\b(?:trained|training|fine-?tun\w*|pre-?train\w*|data ?sets?|knowledge cut-?off|large language model|language model|llm)\b/i;

/**
 * Drop sentences where a host volunteers its own training ("I was trained on...", "in my
 * training data...") unless the question asked how it works. Never empties a reply.
 */
export function scrubTrainingTalk(question: string, text: string): string {
  const value = String(text || "");
  if (!value || asksHowItWorks(question)) return value;
  const parts = value.match(/[^.!?\n]+(?:[.!?]+|$)|\n+/g) || [value];
  if (!parts.some((part) => TRAINING_CLAUSE.test(part))) return value;
  const cleaned = parts
    .filter((part) => !TRAINING_CLAUSE.test(part))
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length >= 12 ? cleaned : value;
}
