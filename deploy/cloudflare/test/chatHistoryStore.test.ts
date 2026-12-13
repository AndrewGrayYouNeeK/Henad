import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createChatHistory, keyFor, KEY_PREFIX } = require("../../../frontend/chat-history-store.js") as {
  createChatHistory: (options: { storage: Storage | null }) => {
    load: (account: unknown) => Array<{ title: string; id?: string | null; at?: string }>;
    save: (account: unknown, entries: unknown[]) => void;
    remember: (account: unknown, entry: { title: string; id?: string | null; at?: string }) => unknown[];
    clearAll: () => void;
    removeLegacy: () => void;
    acceptRemote: (data: unknown, requestedFor: unknown, current: unknown) => unknown[] | null;
  };
  keyFor: (account: unknown) => string | null;
  KEY_PREFIX: string;
};

class MemoryStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

const alice = { id: "usr_alice", email: "a@example.test" };
const bob = { id: "usr_bob", email: "b@example.test" };

function setup() {
  const storage = new MemoryStorage();
  const history = createChatHistory({ storage: storage as unknown as Storage });
  return { storage, history };
}

describe("chat history is scoped to the signed-in account", () => {
  it("keys the cache by account id and has no key when signed out", () => {
    expect(keyFor(alice)).toBe(KEY_PREFIX + "usr_alice");
    expect(keyFor(null)).toBeNull();
    expect(keyFor({})).toBeNull();
  });

  it("never shows an account's chats when signed out", () => {
    const { storage, history } = setup();
    history.save(alice, [{ id: "t1", title: "Alice private question", at: "2026-12-12T00:00:00Z" }]);
    expect(history.load(alice)).toHaveLength(1);
    expect(history.load(null)).toEqual([]);
    // Even the old shared key from earlier builds is ignored signed out.
    storage.setItem("neuralForgeChatHistory", JSON.stringify([{ title: "Legacy leak", id: "t0" }]));
    expect(history.load(null)).toEqual([]);
  });

  it("does not let one account read another account's cached chats", () => {
    const { history } = setup();
    history.save(alice, [{ id: "t1", title: "Alice private question" }]);
    expect(history.load(bob)).toEqual([]);
    history.save(bob, [{ id: "t2", title: "Bob question" }]);
    expect(history.load(alice).map((row) => row.title)).toEqual(["Alice private question"]);
    expect(history.load(bob).map((row) => row.title)).toEqual(["Bob question"]);
  });

  it("keeps signed-out chats in memory only, never in storage", () => {
    const { storage, history } = setup();
    history.remember(null, { title: "guest   question" });
    expect(history.load(null).map((row) => row.title)).toEqual(["guest question"]);
    expect(storage.length).toBe(0);
    expect(history.load(alice)).toEqual([]);
  });

  it("sign-out clears every cached list, the legacy key and guest memory", () => {
    const { storage, history } = setup();
    storage.setItem("henadReplyMode", "fast");
    storage.setItem("neuralForgeChatHistory", "[]");
    history.save(alice, [{ id: "t1", title: "A" }]);
    history.save(bob, [{ id: "t2", title: "B" }]);
    history.remember(null, { title: "guest" });
    history.clearAll();
    expect(history.load(alice)).toEqual([]);
    expect(history.load(bob)).toEqual([]);
    expect(history.load(null)).toEqual([]);
    // Unrelated preferences survive.
    expect([...storage.map.keys()]).toEqual(["henadReplyMode"]);
  });

  it("removes the legacy shared key on boot", () => {
    const { storage, history } = setup();
    storage.setItem("neuralForgeChatHistory", JSON.stringify([{ title: "x" }]));
    history.removeLegacy();
    expect(storage.getItem("neuralForgeChatHistory")).toBeNull();
  });

  it("drops a server list that arrives after the account changed or for a visitor", () => {
    const { history } = setup();
    const data = { scope: "user", threads: [{ id: "t1", title: "Alice", updated_at: "2026-12-12T01:00:00Z" }] };
    expect(history.acceptRemote(data, alice, alice)).toEqual([{ id: "t1", title: "Alice", at: "2026-12-12T01:00:00Z" }]);
    expect(history.acceptRemote(data, alice, bob)).toBeNull();
    expect(history.acceptRemote(data, alice, null)).toBeNull();
    expect(history.acceptRemote(data, null, null)).toBeNull();
    expect(history.acceptRemote({ scope: "visitor", threads: data.threads }, alice, alice)).toBeNull();
  });

  it("survives blocked storage", () => {
    const history = createChatHistory({ storage: null });
    history.save(alice, [{ title: "x" }]);
    expect(history.load(alice)).toEqual([]);
    expect(() => history.clearAll()).not.toThrow();
  });
});

describe("page wiring", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const root = path.resolve(__dirname, "../../../frontend");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");

  it("loads the scoped history store before app.js", () => {
    const store = html.indexOf("/assets/chat-history-store.js");
    const main = html.indexOf("/assets/app.js");
    expect(store).toBeGreaterThan(-1);
    expect(store).toBeLessThan(main);
  });

  it("app.js no longer reads a shared, unscoped history key", () => {
    expect(app).not.toContain('"neuralForgeChatHistory"');
    expect(app).not.toMatch(/localStorage\.(get|set)Item\(HISTORY_KEY/);
  });

  it("both sign-out buttons and session loss clear chat state", () => {
    expect(app.match(/clearAccountChatState\(\);\s*try \{\s*await fetchJson\("\/auth\/logout"/g) || []).toHaveLength(2);
    expect(app).toMatch(/function onSessionLost\(\) \{[\s\S]*?clearAccountChatState\(\);[\s\S]*?\n\}/);
  });
});
