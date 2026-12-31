import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useAgentMenu } = await jiti.import("./useAgentMenu.ts");

function keyEvent(key) {
  return {
    key,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
  };
}

function setup(t, count = 3) {
  const focused = [];
  const options = Array.from({ length: count }, (_, index) => ({
    index,
    focused: false,
    focus() {
      this.focused = true;
      focused.push(index);
    },
  }));
  const listeners = new Map();
  const doc = {
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) {
      if (listeners.get(type) === handler) listeners.delete(type);
    },
  };
  const button = {
    ownerDocument: doc,
    focused: false,
    focus() { this.focused = true; },
    contains(target) { return target === button; },
  };
  const menu = {
    ownerDocument: doc,
    querySelectorAll(selector) {
      assert.equal(selector, '[role="menuitemradio"]');
      return options;
    },
    contains(target) { return target === menu || options.includes(target); },
  };
  const selected = [];
  const hook = renderHook(useAgentMenu, {
    count,
    onSelect: (agentId) => selected.push(agentId),
  });
  hook.result.buttonRef.current = button;
  hook.result.menuRef.current = menu;
  t.after(() => { hook.unmount(); });
  return { hook, options, selected, listeners, button, menu, doc, focused };
}

test("agent menu opens from the keyboard and navigates options with arrows, Home and End", (t) => {
  const { hook, options, focused } = setup(t);
  const open = keyEvent("ArrowDown");
  hook.result.onButtonKeyDown(open);
  assert.equal(open.defaultPrevented, true);
  hook.flush();
  assert.equal(hook.result.open, true);
  assert.deepEqual(focused, [0]);

  const down = keyEvent("ArrowDown");
  hook.result.onMenuKeyDown(down);
  assert.equal(down.defaultPrevented, true);
  assert.deepEqual(focused, [0, 1]);
  hook.result.onMenuKeyDown(keyEvent("ArrowDown"));
  assert.deepEqual(focused, [0, 1, 2]);
  hook.result.onMenuKeyDown(keyEvent("ArrowDown"));
  assert.deepEqual(focused, [0, 1, 2, 0]);
  hook.result.onMenuKeyDown(keyEvent("ArrowUp"));
  assert.deepEqual(focused.at(-1), 2);
  hook.result.onMenuKeyDown(keyEvent("Home"));
  assert.equal(focused.at(-1), 0);
  hook.result.onMenuKeyDown(keyEvent("End"));
  assert.equal(focused.at(-1), 2);
  assert.ok(options.every((option) => option.focused));
});

test("agent menu closes on Escape and restores focus to its button", (t) => {
  const { hook, listeners, button } = setup(t);
  hook.result.toggle();
  hook.flush();
  assert.equal(hook.result.open, true);
  assert.equal(typeof listeners.get("mousedown"), "function");

  const escape = keyEvent("Escape");
  hook.result.onMenuKeyDown(escape);
  hook.flush();
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.propagationStopped, true);
  assert.equal(hook.result.open, false);
  assert.equal(button.focused, true);
  assert.equal(listeners.has("mousedown"), false);
});

test("agent menu closes on an outside click, stays open for inside clicks and restores focus after selection", (t) => {
  const { hook, listeners, button, menu, options, selected } = setup(t);
  hook.result.toggle();
  hook.flush();
  const onMouseDown = listeners.get("mousedown");
  onMouseDown({ target: options[1] });
  hook.flush();
  assert.equal(hook.result.open, true);
  onMouseDown({ target: menu });
  hook.flush();
  assert.equal(hook.result.open, true);
  onMouseDown({ target: {} });
  hook.flush();
  assert.equal(hook.result.open, false);
  assert.equal(button.focused, false);

  hook.result.toggle();
  hook.flush();
  hook.result.onOptionClick("preset:demo", true);
  hook.flush();
  assert.deepEqual(selected, []);
  assert.equal(hook.result.open, false);
  assert.equal(button.focused, true);

  hook.result.toggle();
  hook.flush();
  hook.result.onOptionClick("preset:demo", false);
  hook.flush();
  assert.deepEqual(selected, ["preset:demo"]);
  assert.equal(hook.result.open, false);
  assert.equal(button.focused, true);
});
