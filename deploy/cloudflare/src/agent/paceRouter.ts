/**
 * Cheap built-in router: quick vs think. No external service.
 *
 * Quick uses the Talk-mode models already in the repo. Think uses each
 * host's stronger chat models. The first host plays a bundled let-me-think
 * clip before a think answer.
 */

export type Pace = "quick" | "think";

const THINK =
  /\b(why|how come|how does|how do|explain|compare|versus|vs\.?|should i|pros and cons|trade-?offs?|what if|walk me through|in depth|deeper|prove|evidence|research|analyse|analyze|debate|argue|opinion|controversial|conspiracy|code|debug|implement|write a|forecast|simulate|back-?test)\b/i;

const QUICK =
  /^(hey+|hi+|hello+|yo+|sup+|thanks|thank you|thx|ok|okay|cool|bye|yes|no|yep|nope)\b/i;

/**
 * Pick quick or think from the question text alone.
 * Short greetings and simple facts stay quick. Why/how/compare/code and
 * longer multi-part asks go to think.
 */
export function routePace(question: string): Pace {
  const text = String(question || "").replace(/\s+/g, " ").trim();
  if (!text) return "quick";
  if (QUICK.test(text) && text.split(" ").length <= 8) return "quick";
  if (THINK.test(text)) return "think";
  const words = text.split(" ").filter(Boolean).length;
  if (words >= 28) return "think";
  if ((text.match(/\?/g) || []).length >= 2) return "think";
  return "quick";
}

/** Short-answer line appended after every host prompt, including hash-locked Unhinged. */
export const SHORT_ANSWER_NOTE =
  "Short by default: answer in one or two sentences, only what was asked, then stop. No side topics, no lists, no follow-up offers. Simple questions such as math or everyday facts get one short sentence and no citations or source names. If they ask why, how, or to go deeper, add one more layer. Controversial, political, or conspiracy questions still get both sides fairly, kept short unless they ask for more. Research questions, current events, and asks for sources still cite sources. Honesty, safety, and every fact stay exact.";

export const CONVERSATION_TURN_NOTE =
  "This is a spoken back-and-forth. One or two short sentences. Add something new or react to what was just said. If nothing is left, reply with exactly: [SKIP] nothing to add";
