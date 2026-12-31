import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  getPreferredCustomAgent,
  setPreferredCustomAgent,
} = await jiti.import("./session-agent-preference.ts");

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };
}

const KEY = "pi-web:session-agent-by-project";
const stored = (map) => createStorage({ [KEY]: JSON.stringify(map) });

test("custom agent preferences are remembered per project and only for custom ids", () => {
  const storage = createStorage();
  assert.equal(getPreferredCustomAgent("/a", storage), null);
  setPreferredCustomAgent("/a", "preset:martin-fowler", storage);
  assert.equal(getPreferredCustomAgent("/a", storage), "preset:martin-fowler");
  assert.equal(getPreferredCustomAgent("/b", storage), null);
  setPreferredCustomAgent("/a", "profile:qa", storage);
  assert.equal(getPreferredCustomAgent("/a", storage), "profile:qa");
  setPreferredCustomAgent("/a", "builtin:read-only", storage);
  assert.equal(getPreferredCustomAgent("/a", storage), "profile:qa");
  setPreferredCustomAgent("/a", null, storage);
  assert.equal(getPreferredCustomAgent("/a", storage), null);
  assert.equal(getPreferredCustomAgent("constructor", stored({})), null);
  assert.equal(getPreferredCustomAgent("/a", stored({ "/a": "preset:" })), null);
  assert.equal(getPreferredCustomAgent("/a", createStorage({ [KEY]: "not json" })), null);
});

test("custom agent preferences tolerate unavailable browser storage", () => {
  const unavailable = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
  };
  assert.equal(getPreferredCustomAgent("/a", unavailable), null);
  assert.doesNotThrow(() => setPreferredCustomAgent("/a", "preset:orchestrator", unavailable));
  assert.equal(getPreferredCustomAgent("/a", null), null);
  assert.doesNotThrow(() => setPreferredCustomAgent("/a", "preset:orchestrator", null));
});
