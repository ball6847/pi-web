import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useKanbanCardDrag } = await jiti.import("./useKanbanCardDrag.ts");

function emitter(extra = {}) {
  const listeners = new Map();
  return {
    ...extra,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type, event) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      return event;
    },
    count() {
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
  };
}

class FakeElement {
  constructor(extra = {}) {
    Object.assign(this, { dataset: {}, style: {}, isConnected: true }, extra);
  }
  closest() { return null; }
  getClientRects() { return [{}]; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  cloneNode() { return new FakeElement(); }
  removeAttribute() {}
  appendChild() {}
  setPointerCapture() {}
  hasPointerCapture() { return false; }
  releasePointerCapture() {}
}

const timers = new Map();
let nextTimer = 0;
const frames = new Map();
let nextFrame = 0;
const mounted = [];

test.beforeEach(() => {
  globalThis.Element = FakeElement;
  globalThis.window = emitter({
    innerWidth: 1000,
    innerHeight: 800,
    setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  globalThis.document = emitter({ visibilityState: "visible", body: { style: {} } });
  globalThis.requestAnimationFrame = (fn) => { const id = ++nextFrame; frames.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
});

test.afterEach(() => {
  for (const hook of mounted.splice(0)) hook.unmount();
  timers.clear();
  frames.clear();
});

function runTimers() {
  for (const [id, fn] of [...timers]) {
    timers.delete(id);
    fn();
  }
}

function setup({ mode = "drag", enabled = true } = {}) {
  const cards = [
    { id: "c1", laneId: "b" },
    { id: "c2", laneId: "b" },
    { id: "c3", laneId: "c" },
  ];
  const cardRect = {
    c1: { left: 110, top: 20, right: 290, bottom: 100, width: 180, height: 80 },
    c2: { left: 110, top: 120, right: 290, bottom: 200, width: 180, height: 80 },
    c3: { left: 330, top: 20, right: 510, bottom: 100, width: 180, height: 80 },
  };
  const cardElements = new Map(Object.entries(cardRect).map(([id, rect]) => [id, new FakeElement({
    dataset: { kanbanCard: id },
    getBoundingClientRect: () => rect,
  })]));
  const laneB = new FakeElement({
    dataset: { kanbanLane: "b" },
    getBoundingClientRect: () => ({ left: 100, top: 0, right: 300, bottom: 600, width: 200, height: 600 }),
    querySelectorAll: (selector) => selector === "[data-kanban-card]" ? [cardElements.get("c1"), cardElements.get("c2")] : [],
  });
  const laneC = new FakeElement({
    dataset: { kanbanLane: "c" },
    getBoundingClientRect: () => ({ left: 320, top: 0, right: 520, bottom: 600, width: 200, height: 600 }),
    querySelectorAll: (selector) => selector === "[data-kanban-card]" ? [cardElements.get("c3")] : [],
  });
  const row = new FakeElement({
    scrollLeft: 0,
    scrollWidth: 800,
    clientWidth: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    querySelectorAll: (selector) => selector === "[data-kanban-lane]" ? [laneB, laneC] : [],
  });
  const ghost = new FakeElement();
  const moves = [];
  const longPresses = [];
  const props = {
    mode,
    enabled,
    cards,
    laneIds: ["a", "b", "c"],
    rowRef: { current: row },
    boardRef: { current: new FakeElement({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }) }) },
    ghostRef: { current: ghost },
    onMove: (...args) => moves.push(args),
    onLongPress: (...args) => longPresses.push(args),
  };
  const hook = renderHook(useKanbanCardDrag, props);
  mounted.push(hook);
  let time = 1000;
  const press = (cardId, { x, y, pointerType = "mouse", pointerId = 1 } = {}) => {
    const rect = cardRect[cardId];
    const cx = x ?? rect.left + rect.width / 2;
    const cy = y ?? rect.top + rect.height / 2;
    hook.result.handlers.onPointerDown({
      isPrimary: true,
      button: 0,
      ctrlKey: false,
      pointerId,
      pointerType,
      clientX: cx,
      clientY: cy,
      currentTarget: cardElements.get(cardId),
      target: new FakeElement(),
    }, cardId);
    hook.flush();
    return { cx, cy };
  };
  const move = (x, y, { pointerId = 1, buttons = 1 } = {}) => {
    window.emit("pointermove", { pointerId, pointerType: "mouse", buttons, clientX: x, clientY: y });
    hook.flush();
  };
  const up = (pointerId = 1) => {
    time += 10;
    window.emit("pointerup", { pointerId, clientX: 0, clientY: 0, timeStamp: time });
    hook.flush();
  };
  const click = (delay = 5) => {
    const event = { timeStamp: time + delay, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
    hook.result.onClickCapture(event);
    return event.prevented && event.stopped;
  };
  return { hook, cardElements, ghost, moves, longPresses, press, move, up, click, getTime: () => time };
}

test("a mouse drag across lanes drops before the card under the pointer", () => {
  const drag = setup();
  drag.press("c1", { x: 150, y: 60 });
  drag.move(400, 30);
  assert.equal(drag.hook.result.view.phase, "dragging");
  assert.equal(drag.hook.result.view.laneId, "c");
  assert.equal(drag.hook.result.view.beforeCardId, "c3");
  assert.equal(document.body.style.userSelect, "none", "a dragged card does not select text");
  drag.up();
  assert.deepEqual(drag.moves, [["c1", "c", "c3"]]);
  assert.equal(drag.hook.result.view, null);
  assert.equal(window.count() + document.count(), 0, "every listener is gone");
  assert.equal(drag.click(), true, "the drag's click is suppressed");
  assert.equal(drag.click(), false, "only that click is suppressed");
});

test("a same-lane drop reorders before its anchor and a drop over itself is suppressed from writes by the reducer", () => {
  const drag = setup();
  drag.press("c2", { x: 150, y: 160 });
  drag.move(150, 30);
  drag.up();
  assert.deepEqual(drag.moves, [["c2", "b", "c1"]]);

  const second = setup();
  second.press("c1", { x: 150, y: 60 });
  second.move(150, 30);
  second.up();
  assert.deepEqual(second.moves, [["c1", "b", "c2"]], "dropping above the first card anchors on its neighbour");
});

test("menu mode opens the menu on a held touch press and suppresses that press's click", () => {
  const drag = setup({ mode: "menu" });
  drag.press("c1", { pointerType: "touch", pointerId: 2 });
  runTimers();
  drag.hook.flush();
  assert.equal(drag.moves.length, 0);
  window.emit("pointerup", { pointerId: 2, clientX: 150, clientY: 60, timeStamp: 1200 });
  drag.hook.flush();
  assert.equal(drag.longPresses.length, 1);
  assert.equal(drag.longPresses[0][0], "c1");
  assert.deepEqual(drag.longPresses[0][1], { left: 110, top: 20, right: 290, bottom: 100, width: 180, height: 80 });
  assert.equal(drag.click(10), true, "the release's synthetic click is eaten");
  assert.equal(drag.click(10), false, "only that click is eaten");
});

test("a disabled drag ignores the press", () => {
  const drag = setup({ enabled: false });
  drag.press("c1", { x: 150, y: 60 });
  drag.move(400, 30);
  drag.up();
  assert.deepEqual(drag.moves, []);
  assert.equal(drag.hook.result.view, null);
});
