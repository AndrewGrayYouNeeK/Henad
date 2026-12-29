/* Plain-words errors for the shipped sample models (Tools > Forecast, the
 * sample chips in chat, Show futures, Train & compare). Says which of these
 * it is: sign-in required, today's sample limit, temporarily unavailable,
 * or another failure with the server's own reason.
 *
 * Plain script for the page (window.HenadSampleError) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadSampleError = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function capitalize(text) {
    const value = String(text || "This sample");
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  /**
   * error: an Error from fetchJson (status, message, data) or a network TypeError.
   * what: the sample in words, e.g. "the AAPL sample model".
   */
  function describe(error, what) {
    const name = capitalize(what);
    const status = error && Number.isFinite(Number(error.status)) ? Number(error.status) : 0;
    const data = (error && error.data) || {};
    const detail = typeof data.detail === "string" ? data.detail.trim() : "";
    if (status === 401 || (status === 403 && !data.email_unverified)) {
      return {
        kind: "signin",
        text: "Sign-in required: " + name.charAt(0).toLowerCase() + name.slice(1) + " needs a free account. Sign in or create one, then try again.",
      };
    }
    if (status === 403 && data.email_unverified) {
      return { kind: "signin", text: "Confirm your email first: " + name.charAt(0).toLowerCase() + name.slice(1) + " opens once your address is confirmed." };
    }
    if (status === 429) {
      return { kind: "limit", text: detail || "That is today's limit for sample runs. Create a free account to keep going, or try again tomorrow." };
    }
    if (!status || status >= 500) {
      return { kind: "unavailable", text: name + " is temporarily unavailable. Nothing is wrong on your side; please try again in a moment." };
    }
    const reason = detail || (error && error.message) || "";
    return { kind: "other", text: name + " could not run" + (reason ? ": " + reason : ".") };
  }

  return { describe };
});
