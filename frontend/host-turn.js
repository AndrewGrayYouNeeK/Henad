/* Keep each host's card to that host's own words.
 *
 * A host's model sometimes writes a little script with both speakers in it
 * ("Henad: ...", then "Nous: ..." on a new line), copying the speaker labels it
 * sees in the chat history. Without this, the other host's lines showed up
 * inside the wrong card. The server applies the same rule to new replies
 * (deploy/cloudflare/src/agent/hostTurn.ts); this copy also cleans chats
 * that were saved before that fix.
 *
 * Plain script for the page (window.HenadHostTurn) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadHostTurn = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const NAMES = { henad: "Henad(?:™|\\(TM\\))?", cohost: "Nous" };

  function labelPattern(names) {
    // "[Nous]", "Nous:", "**Nous:**" style labels at the start of a line.
    return new RegExp(
      "^\\s*(?:\\[(?:" + names + ")\\]\\s*[:\\-–—]?|[*_]{0,2}(?:" + names + ")[*_]{0,2}\\s*[:：][*_]{0,2})\\s*",
      "i",
    );
  }

  const LABELS = { henad: labelPattern(NAMES.henad), cohost: labelPattern(NAMES.cohost) };
  // A speaker label right after the end of a sentence on the same line ("...or something? Nous: Calling me...")
  // starts a new turn too, so it is moved onto its own line before the line check.
  const INLINE_LABEL = new RegExp(
    "([.!?…][\"'”’)\\]]*)[ \\t]+(?=(?:\\[(?:" + NAMES.henad + "|" + NAMES.cohost + ")\\]|[*_]{0,2}(?:" + NAMES.henad + "|" + NAMES.cohost + ")[*_]{0,2}\\s*[:：]))",
    "g",
  );

  /** Text that belongs to this host only: lines under the other host's label are dropped, own labels removed. */
  function ownTurnOnly(text, host) {
    const value = String(text == null ? "" : text).replace(INLINE_LABEL, "$1\n");
    const mine = host === "cohost" ? "cohost" : "henad";
    const theirs = mine === "cohost" ? "henad" : "cohost";
    const kept = [];
    let speaker = "mine";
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
    if (!changed) return String(text == null ? "" : text);
    const out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    // Never blank a card: if every line was under the other label, keep the words without labels.
    if (!out) {
      return value
        .split("\n")
        .map((line) => line.replace(LABELS[theirs], "").replace(LABELS[mine], ""))
        .join("\n")
        .trim();
    }
    return out;
  }

  /** Split streamed NDJSON text into whole lines; the unfinished tail is kept for the next chunk. */
  function splitLines(buffer) {
    const parts = String(buffer || "").split("\n");
    const rest = parts.pop();
    return { lines: parts.map((line) => line.trim()).filter(Boolean), rest: rest || "" };
  }

  /** Which card a streamed "both" entry belongs to, and the text that card may show. */
  function cardEntry(entry) {
    if (!entry || typeof entry !== "object" || typeof entry.text !== "string") return null;
    const hostId = entry.host_id === "cohost" ? "cohost" : "henad";
    const text = entry.capped ? entry.text.trim() : ownTurnOnly(entry.text.trim(), hostId);
    return { hostId, text };
  }

  return { ownTurnOnly, splitLines, cardEntry };
});
