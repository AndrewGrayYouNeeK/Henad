/**
 * Keep each host's reply to that host's own words.
 *
 * Root cause of "answers inside each other's boxes": a host's model sometimes
 * writes a short script with both speakers ("Henad: ..." then, on a new line,
 * "Nous: ..."), copying the speaker labels it sees in chat history. The old
 * cleanup only removed one label at the very start of Nous's reply, so the
 * other host's lines were shown, spoken and saved as part of the wrong card.
 *
 * Rule: lines under the other host's label are dropped, the host's own labels
 * are removed, and an answer is never blanked. Same rule as frontend/host-turn.js.
 */

import type { HostId } from "./hosts";

const NAMES: Record<HostId, string> = { henad: "Henad(?:™|\\(TM\\))?", cohost: "Nous" };

function labelPattern(names: string): RegExp {
  return new RegExp(
    "^\\s*(?:\\[(?:" + names + ")\\]\\s*[:\\-–—]?|[*_]{0,2}(?:" + names + ")[*_]{0,2}\\s*[:：][*_]{0,2})\\s*",
    "i",
  );
}

const LABELS: Record<HostId, RegExp> = { henad: labelPattern(NAMES.henad), cohost: labelPattern(NAMES.cohost) };

/** A label right after a sentence end on the same line ("...or something? Nous: Calling me...") starts a turn too. */
const INLINE_LABEL = new RegExp(
  "([.!?…][\"'”’)\\]]*)[ \\t]+(?=(?:\\[(?:" + NAMES.henad + "|" + NAMES.cohost + ")\\]|[*_]{0,2}(?:" + NAMES.henad + "|" + NAMES.cohost + ")[*_]{0,2}\\s*[:：]))",
  "g",
);

export function ownTurnOnly(text: string, host: HostId): string {
  const original = String(text ?? "");
  const value = original.replace(INLINE_LABEL, "$1\n");
  const mine: HostId = host === "cohost" ? "cohost" : "henad";
  const theirs: HostId = mine === "cohost" ? "henad" : "cohost";
  const kept: string[] = [];
  let speaker: "mine" | "theirs" = "mine";
  let changed = false;
  for (const line of value.split("\n")) {
    if (LABELS[theirs].test(line)) {
      speaker = "theirs";
      changed = true;
      continue;
    }
    if (LABELS[mine].test(line)) {
      speaker = "mine";
      changed = true;
      kept.push(line.replace(LABELS[mine], ""));
      continue;
    }
    if (speaker === "mine") kept.push(line);
  }
  if (!changed) return original;
  const out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!out) {
    return value
      .split("\n")
      .map((line) => line.replace(LABELS[theirs], "").replace(LABELS[mine], ""))
      .join("\n")
      .trim();
  }
  return out;
}
