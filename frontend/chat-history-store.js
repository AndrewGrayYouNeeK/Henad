/* Sidebar chat history, scoped to the signed-in account.
 *
 * Rules (each one covered by deploy/cloudflare/test/chatHistoryStore.test.ts):
 * 1. The browser cache of saved chats is keyed by account id. One account's
 *    list can never be read while another account, or nobody, is signed in.
 * 2. Signed out (guest or visitor) there is no saved history: the sidebar only
 *    shows chats started in this page visit, kept in memory, never stored.
 * 3. Signing out (or losing the session) clears every cached list from this
 *    browser, plus the old shared key older builds wrote.
 * 4. A server list that comes back after the account changed (or for a
 *    visitor) is dropped instead of shown.
 *
 * Plain script for the page (window.HenadChatHistory) and CommonJS for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HenadChatHistory = api;
})(typeof self !== "undefined" ? self : this, function () {
  const KEY_PREFIX = "henadChatHistory:v2:";
  // Older builds kept every account's list under one shared key.
  const LEGACY_KEYS = ["neuralForgeChatHistory"];
  const MAX_ENTRIES = 40;

  function accountId(account) {
    if (!account || typeof account !== "object") return null;
    const id = typeof account.id === "string" ? account.id.trim() : "";
    return id || null;
  }

  function keyFor(account) {
    const id = accountId(account);
    return id ? KEY_PREFIX + id : null;
  }

  function cleanEntries(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter((row) => row && typeof row === "object" && typeof row.title === "string" && row.title);
  }

  function createChatHistory(options) {
    const opts = options || {};
    const storage = opts.storage || null;
    let guestEntries = [];

    function safe(fn, fallback) {
      if (!storage) return fallback;
      try {
        return fn();
      } catch {
        return fallback;
      }
    }

    function load(account) {
      const key = keyFor(account);
      if (!key) return guestEntries.slice();
      return safe(() => cleanEntries(JSON.parse(storage.getItem(key) || "[]")), []);
    }

    function save(account, entries) {
      const list = cleanEntries(entries).slice(0, MAX_ENTRIES);
      const key = keyFor(account);
      if (!key) {
        guestEntries = list;
        return;
      }
      safe(() => storage.setItem(key, JSON.stringify(list)), undefined);
    }

    function remember(account, entry) {
      const title = String((entry && entry.title) || "").replace(/\s+/g, " ").trim().slice(0, 80);
      if (!title) return load(account);
      const next = load(account).filter((row) => row.title !== title);
      next.unshift({ title, at: (entry && entry.at) || new Date().toISOString(), id: (entry && entry.id) || null });
      save(account, next);
      return load(account);
    }

    function removeLegacy() {
      safe(() => {
        for (const key of LEGACY_KEYS) storage.removeItem(key);
      }, undefined);
    }

    /** Sign-out / session lost: forget every cached list in this browser. */
    function clearAll() {
      guestEntries = [];
      safe(() => {
        const doomed = [];
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (key && (key.startsWith(KEY_PREFIX) || LEGACY_KEYS.includes(key))) doomed.push(key);
        }
        for (const key of doomed) storage.removeItem(key);
      }, undefined);
    }

    /** Server rows are only shown when they belong to whoever is signed in now. */
    function acceptRemote(data, requestedFor, currentAccount) {
      const asked = accountId(requestedFor);
      if (!asked || asked !== accountId(currentAccount)) return null;
      if (!data || typeof data !== "object") return null;
      if (data.scope === "visitor") return null;
      const threads = Array.isArray(data.threads) ? data.threads : [];
      return threads
        .filter((row) => row && typeof row.id === "string")
        .map((row) => ({
          id: row.id,
          title: String(row.title || ""),
          at: row.updated_at || row.created_at || new Date().toISOString(),
        }));
    }

    return { load, save, remember, clearAll, removeLegacy, acceptRemote };
  }

  return { createChatHistory, keyFor, KEY_PREFIX, LEGACY_KEYS };
});
