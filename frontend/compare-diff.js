/* Compare both answers: the two answers side by side, with the sentences
 * that have no close counterpart in the other answer highlighted. Runs in
 * the browser only; no model call, no network.
 *
 * Plain script for the page (window.HenadCompareDiff) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadCompareDiff = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STOP = new Set(
    ("the and for are but not you your with that this from have has had was were will would could should " +
      "can its it's than then there their they them what when where which while who why how all any each " +
      "about into over also just more most some such very really only been being does did doing because " +
      "his her she him our out one two get got let lets may might must yes too like make makes made")
      .split(/\s+/),
  );

  /** Sentences in reading order (line breaks and . ! ? end a sentence). Decimal points stay inside a number. */
  function splitSentences(text) {
    const out = [];
    for (const block of String(text || "").split(/\n+/)) {
      const protectedBlock = block.replace(/(\d)\.(\d)/g, "$1\u0000$2");
      const parts = protectedBlock.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) || [];
      for (const part of parts) {
        const sentence = part.replace(/\u0000/g, ".").trim();
        if (sentence) out.push(sentence);
      }
    }
    return out;
  }

  function stem(word) {
    return word.replace(/(?:ing|ed|es|s)$/, "");
  }

  function terms(sentence) {
    const words = String(sentence || "").toLowerCase().match(/[a-z0-9][a-z0-9'’-]*/g) || [];
    const set = new Set();
    for (const word of words) {
      const clean = word.replace(/['’]/g, "");
      if (clean.length < 3 || STOP.has(clean)) continue;
      set.add(stem(clean));
    }
    return set;
  }

  /** Overlap of key terms, 0..1 (Dice coefficient). */
  function similarity(a, b) {
    if (!a.size || !b.size) return 0;
    let shared = 0;
    for (const term of a) if (b.has(term)) shared += 1;
    return (2 * shared) / (a.size + b.size);
  }

  /**
   * Mark each sentence of both answers. differs: true when no sentence in the
   * other answer shares enough key terms with it (threshold 0.34).
   */
  function markSentences(henad, nous, threshold) {
    const limit = typeof threshold === "number" ? threshold : 0.34;
    const left = splitSentences(henad).map((text) => ({ text, terms: terms(text) }));
    const right = splitSentences(nous).map((text) => ({ text, terms: terms(text) }));
    const mark = (mine, theirs) =>
      mine.map((row) => {
        let best = 0;
        for (const other of theirs) best = Math.max(best, similarity(row.terms, other.terms));
        // Sentences with no key terms (e.g. "Yes.") are never highlighted.
        return { text: row.text, differs: row.terms.size > 0 && best < limit, score: Math.round(best * 100) / 100 };
      });
    return { henad: mark(left, right), nous: mark(right, left) };
  }

  return { splitSentences, terms, similarity, markSentences };
});
