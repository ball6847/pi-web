import assert from "node:assert/strict";
import test from "node:test";

import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);

const {
  isToolCallAutoExpandEnabled,
  setToolCallAutoExpandEnabled,
  toolCallAutoExpandCategory,
  TOOL_CALL_AUTO_EXPAND_CATEGORIES,
  TOOL_CALL_AUTO_EXPAND_EVENT,
} = await jiti.import("./tool-call-auto-expand-preference.ts");

function installWindow() {
  const store = new Map();
  const listeners = new Set();
  const fakeWindow = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    addEventListener: (_type, handler) => listeners.add(handler),
    removeEventListener: (_type, handler) => listeners.delete(handler),
    dispatchEvent: (event) => {
      for (const handler of listeners) handler(event);
      return true;
    },
  };
  globalThis.window = fakeWindow;
  return { fakeWindow, listeners, store };
}

test("exposes the categories in the pinned order and the change event name", () => {
  assert.deepEqual(TOOL_CALL_AUTO_EXPAND_CATEGORIES, ["imageRead", "write", "edit", "applyPatch"]);
  assert.equal(TOOL_CALL_AUTO_EXPAND_EVENT, "pi-tool-call-auto-expand-changed");
});

test("defaults every category to disabled when no preference is stored", () => {
  installWindow();
  for (const category of TOOL_CALL_AUTO_EXPAND_CATEGORIES) {
    assert.equal(isToolCallAutoExpandEnabled(category), false);
  }
});

test("persists categories as merged JSON and notifies listeners on change", () => {
  const { store } = installWindow();
  let notified = 0;
  globalThis.window.addEventListener(TOOL_CALL_AUTO_EXPAND_EVENT, () => notified++);

  setToolCallAutoExpandEnabled("imageRead", true);
  setToolCallAutoExpandEnabled("write", true);

  assert.equal(isToolCallAutoExpandEnabled("imageRead"), true);
  assert.equal(isToolCallAutoExpandEnabled("write"), true);
  assert.equal(isToolCallAutoExpandEnabled("edit"), false);
  assert.equal(isToolCallAutoExpandEnabled("applyPatch"), false);
  assert.deepEqual(JSON.parse(store.get("pi-tool-call-auto-expand")), { imageRead: true, write: true });
  assert.equal(notified, 2);

  setToolCallAutoExpandEnabled("imageRead", false);
  assert.equal(isToolCallAutoExpandEnabled("imageRead"), false);
  assert.equal(isToolCallAutoExpandEnabled("write"), true);
  assert.equal(notified, 3);
});

test("treats malformed and non-boolean stored values as disabled", () => {
  const { store } = installWindow();
  for (const raw of ["not json", "\"true\"", "[true]", "null", "{\"write\":\"yes\"}", "{\"write\":1}"]) {
    store.set("pi-tool-call-auto-expand", raw);
    assert.equal(isToolCallAutoExpandEnabled("write"), false, raw);
  }
});

test("recovers from malformed stored JSON on the next save", () => {
  const { store } = installWindow();
  store.set("pi-tool-call-auto-expand", "not json");
  setToolCallAutoExpandEnabled("edit", true);
  assert.deepEqual(JSON.parse(store.get("pi-tool-call-auto-expand")), { edit: true });
  assert.equal(isToolCallAutoExpandEnabled("edit"), true);
});

test("falls back to disabled when accessing window.localStorage throws", () => {
  const { fakeWindow } = installWindow();
  Object.defineProperty(fakeWindow, "localStorage", {
    get() { throw new DOMException("blocked", "SecurityError"); },
  });
  let notified = 0;
  fakeWindow.addEventListener(TOOL_CALL_AUTO_EXPAND_EVENT, () => notified++);

  assert.equal(isToolCallAutoExpandEnabled("write"), false);
  assert.doesNotThrow(() => setToolCallAutoExpandEnabled("write", true));
  assert.equal(isToolCallAutoExpandEnabled("write"), false);
  assert.equal(notified, 0, "nothing was saved, so nothing is announced");
});

test("returns false and saves nothing when window is unavailable (SSR)", () => {
  const original = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(isToolCallAutoExpandEnabled("write"), false);
    assert.doesNotThrow(() => setToolCallAutoExpandEnabled("write", true));
  } finally {
    if (original !== undefined) globalThis.window = original;
  }
});

test("classifies only a read with an image result as imageRead", () => {
  assert.equal(toolCallAutoExpandCategory("read", true), "imageRead");
  assert.equal(toolCallAutoExpandCategory("Read", true), "imageRead");
  assert.equal(toolCallAutoExpandCategory("READ", true), "imageRead");
  assert.equal(toolCallAutoExpandCategory("read", false), null);
  assert.equal(toolCallAutoExpandCategory("read_file", true), null);
});

test("classifies write, edit and apply_patch tool names by the shared predicates", () => {
  assert.equal(toolCallAutoExpandCategory("write", false), "write");
  assert.equal(toolCallAutoExpandCategory("Write", false), "write");
  assert.equal(toolCallAutoExpandCategory("edit", false), "edit");
  assert.equal(toolCallAutoExpandCategory("apply_patch", false), "applyPatch");
  assert.equal(toolCallAutoExpandCategory("apply_patch", true), "applyPatch");
});

test("classifies ambiguous tool names as applyPatch before edit and write", () => {
  assert.equal(toolCallAutoExpandCategory("edit_apply_patch", false), "applyPatch");
  assert.equal(toolCallAutoExpandCategory("write_apply_patch", false), "applyPatch");
});

test("classifies names matching both edit and write predicates as edit", () => {
  assert.equal(toolCallAutoExpandCategory("write_edit", false), "edit");
  assert.equal(toolCallAutoExpandCategory("edit_write", false), "edit");
  assert.equal(toolCallAutoExpandCategory("write", false), "write");
});

test("returns null for tool names outside the four categories", () => {
  assert.equal(toolCallAutoExpandCategory("bash", false), null);
  assert.equal(toolCallAutoExpandCategory("grep", true), null);
  assert.equal(toolCallAutoExpandCategory("", true), null);
});
