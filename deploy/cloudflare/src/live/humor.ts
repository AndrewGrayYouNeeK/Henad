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
