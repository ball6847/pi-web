import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useKanbanLaneDrag } = await jiti.import("./useKanbanLaneDrag.ts");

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

const mounted = [];
test.afterEach(() => {
  for (const hook of mounted.splice(0)) hook.unmount();
});

function setup({ allowTouch = false, axis = "x" } = {}) {
  const timers = new Map();
  let nextTimer = 0;
  const win = emitter({
    innerWidth: 1000,
    innerHeight: 800,
    setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  globalThis.window = win;
  globalThis.document = { body: { style: {} } };
  const rects = {
    a: { left: 0, top: 0, right: 100, bottom: 200, width: 100, height: 200 },
    b: { left: 100, top: 0, right: 200, bottom: 200, width: 100, height: 200 },
    c: { left: 200, top: 0, right: 300, bottom: 200, width: 100, height: 200 },
  };
  const elements = new Map(Object.entries(rects).map(([id, rect]) => [id, { getBoundingClientRect: () => rect }]));
  const reorders = [];
  const ghost = { style: {}, offsetWidth: 80, offsetHeight: 28 };
  const props = {
    laneIds: ["a", "b", "c"],
    elementOf: (id) => elements.get(id) ?? null,
    axis,
    allowTouch,
    scrollElement: () => null,
    onReorder: (...args) => reorders.push(args),
  };
  const hook = renderHook(useKanbanLaneDrag, props);
  mounted.push(hook);
  const begin = (laneId, { x = 150, y = 50, pointerType = "mouse", pointerId = 1 } = {}) => {
    let prevented = false;
    hook.result.beginDrag({
      button: 0,
      pointerId,
      pointerType,
      clientX: x,
      clientY: y,
      preventDefault() { prevented = true; },
    }, laneId);
    hook.flush();
    return prevented;
  };
  const move = (x, { y = 50, pointerId = 1 } = {}) => {
    win.emit("pointermove", { pointerId, clientX: x, clientY: y });
    hook.flush();
  };
  const up = (pointerId = 1) => {
    win.emit("pointerup", { pointerId, clientX: 0, clientY: 0 });
    hook.flush();
  };
  const cancel = () => {
    win.emit("keydown", { key: "Escape" });
    hook.flush();
  };
  const runTimers = () => {
    for (const [id, fn] of [...timers]) {
      timers.delete(id);
      fn();
    }
    hook.flush();
  };
  return { hook, win, ghost, reorders, begin, move, up, cancel, runTimers };
}

test("a mouse drag posts the lane's final index and drops the listeners", () => {
  const lane = setup();
  assert.equal(lane.begin("b"), true, "pressing a lane handle prevents text selection");
  assert.ok(lane.win.count() > 0, "listening while pressed");
  lane.move(260);
  assert.equal(lane.hook.result.view.draggingLaneId, "b");
  assert.equal(lane.hook.result.view.dropIndex, 2);
  lane.up();
  assert.deepEqual(lane.reorders, [["b", 2]]);
  assert.equal(lane.hook.result.view.draggingLaneId, null);
  assert.equal(lane.hook.result.view.dropIndex, null);
  assert.equal(lane.win.count(), 0, "every listener is gone");
});

test("a release on the lane's own position posts nothing", () => {
  const lane = setup();
  lane.begin("b");
  lane.move(160);
  assert.equal(lane.hook.result.view.draggingLaneId, "b");
  assert.equal(lane.hook.result.view.dropIndex, null);
  lane.up();
  assert.deepEqual(lane.reorders, []);
  assert.equal(lane.win.count(), 0);
});

test("the fixed first lane never starts a drag", () => {
  const lane = setup();
  lane.begin("a");
  assert.equal(lane.win.count(), 0);
  assert.equal(lane.hook.result.view.draggingLaneId, null);
  lane.move(260);
  lane.up();
  assert.deepEqual(lane.reorders, []);
});

test("Escape cancels a lane drag without reordering", () => {
  const lane = setup();
  lane.begin("b");
  lane.move(260);
  assert.equal(lane.hook.result.view.dropIndex, 2);
  lane.cancel();
  assert.equal(lane.hook.result.view.draggingLaneId, null);
  assert.equal(lane.hook.result.view.dropIndex, null);
  assert.deepEqual(lane.reorders, []);
  lane.up();
  assert.deepEqual(lane.reorders, []);
});

test("touch holds the handle before picking the lane up", () => {
  const lane = setup({ allowTouch: true });
  lane.begin("b", { pointerType: "touch", pointerId: 2 });
  assert.equal(lane.hook.result.view.draggingLaneId, null, "not dragged yet");
  lane.runTimers();
  assert.equal(lane.hook.result.view.draggingLaneId, "b");
  lane.move(260, { pointerId: 2 });
  lane.up(2);
  assert.deepEqual(lane.reorders, [["b", 2]]);
});
