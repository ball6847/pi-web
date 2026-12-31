import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { renderHook } from "../hooks/__fixtures__/react-hook-shim.mjs";
import { calls, resetKanbanDragCalls } from "./__fixtures__/kanban-drag-actions.mjs";
import { dragOptions, laneBegins, setMobile } from "./__fixtures__/kanban-search-interactions.mjs";

const path = (url) => fileURLToPath(new URL(url, import.meta.url)).replaceAll("\\", "/");
const fixture = path("./__fixtures__/kanban-search-interactions.mjs");
const actions = path("./__fixtures__/kanban-drag-actions.mjs");
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, alias: {
  "react/jsx-runtime": path("../node_modules/react/jsx-runtime.js"),
  react: path("../hooks/__fixtures__/react-hook-shim.mjs"),
  "react-dom": fixture,
  [path("../hooks/useI18n")]: path("./__fixtures__/kanban-i18n.mjs"),
  [path("../hooks/useIsMobile")]: fixture,
  [path("../hooks/useKanbanCardDrag")]: fixture,
  [path("../hooks/useKanbanLaneDrag")]: fixture,
  [path("./SidebarMenu")]: fixture,
  [path("../lib/kanban")]: actions,
} });
const { KanbanBoardView } = await jiti.import("./KanbanBoard.tsx");
const noop = () => {};
globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener: noop, removeEventListener: noop, setTimeout: () => 1 };
globalThis.document = { addEventListener: noop, removeEventListener: noop };

const card = (id, laneId, title, sessionId = `s-${id}`) => ({
  id, number: Number(id), laneId, title, description: "",
  sessionId, sessionTitle: sessionId ? "secret" : null,
  createdAt: 0, updatedAt: 0,
});
const board = {
  projectDir: "/p",
  cardPrefix: "P",
  nextCardNumber: 6,
  lanes: [
    { id: "a", name: "Backlog", fixed: true },
    { id: "b", name: "Plan" },
    { id: "c", name: "Done" },
  ],
  cards: [
    card("1", "b", "auth plan"),
    card("2", "b", "other plan"),
    card("3", "c", "done card"),
    card("4", "a", "backlog one", null),
    card("5", "a", "backlog two", null),
  ],
};
const props = {
  board, projectDir: "/p", projectName: "P", sessions: [],
  runningSessionIds: new Set(), awaitingInputSessionIds: new Set(), unreadSessionIds: new Set(),
  query: "", onQueryChange: noop, onOpenSession: noop, onStartSession: noop, notice: null,
};

function nodes(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}
const component = (hook, name) => nodes(hook.result).find((node) => node.type?.name === name);

test("card drag across lanes and same-lane drops call move-card with the target lane and drop gap", () => {
  setMobile(false);
  resetKanbanDragCalls();
  const hook = renderHook(KanbanBoardView, props);
  assert.equal(dragOptions.card.mode, "drag");
  assert.equal(dragOptions.card.enabled, true);
  assert.deepEqual(dragOptions.card.laneIds, ["a", "b", "c"]);

  dragOptions.card.onMove("1", "c", "3");
  assert.deepEqual(calls, [["kanbanMoveCard", "/p", "1", "c", "3"]]);

  resetKanbanDragCalls();
  dragOptions.card.onMove("2", "b", "1");
  assert.deepEqual(calls, [["kanbanMoveCard", "/p", "2", "b", "1"]], "a same-lane drop reorders before its anchor");

  resetKanbanDragCalls();
  dragOptions.card.onMove("1", "c", null);
  assert.deepEqual(calls, [["kanbanMoveCard", "/p", "1", "c", null]], "a lane-end drop passes no anchor");

  hook.unmount();
});

test("drag refuses backlog-boundary moves locally without posting or writing", () => {
  setMobile(false);
  resetKanbanDragCalls();
  const hook = renderHook(KanbanBoardView, props);

  dragOptions.card.onMove("4", "b", null);
  dragOptions.card.onMove("1", "a", null);
  assert.deepEqual(calls, [], "sessionless -> work lane and linked -> backlog stay unposted");

  dragOptions.card.onMove("4", "a", "5");
  assert.deepEqual(calls, [["kanbanMoveCard", "/p", "4", "a", "5"]], "a backlog card may still reorder inside the backlog");
  hook.unmount();
});

test("lane drag reorder and column header wiring call reorder-lane with the final index", () => {
  setMobile(false);
  resetKanbanDragCalls();
  const hook = renderHook(KanbanBoardView, props);
  assert.deepEqual(dragOptions.lane.laneIds, ["a", "b", "c"]);

  dragOptions.lane.onReorder("b", 2);
  assert.deepEqual(calls, [["kanbanReorderLane", "/p", "b", 2]]);

  const before = laneBegins.length;
  component(hook, "LaneColumn").props.onLaneHeaderPointerDown({}, board.lanes[1]);
  assert.deepEqual(laneBegins.slice(before), ["b"]);
  hook.unmount();
});

test("mobile one-lane view uses menu hold: held press opens the card menu even while filtering", () => {
  setMobile(true);
  resetKanbanDragCalls();
  const hook = renderHook(KanbanBoardView, { ...props, query: "missing" });
  assert.equal(dragOptions.card.mode, "menu");
  assert.equal(dragOptions.card.enabled, true, "long-press stays available while filtering");
  dragOptions.card.onLongPress("1", { left: 0, top: 0, width: 10, height: 10 });
  hook.flush();
  assert.ok(component(hook, "CardMenu"));
  component(hook, "CardMenu").props.onClose();
  hook.flush();
  assert.equal(component(hook, "CardMenu"), undefined);
  dragOptions.card.onMove("1", "c", null);
  assert.deepEqual(calls, [], "filtering blocks a mobile drop write");
  hook.unmount();
});
