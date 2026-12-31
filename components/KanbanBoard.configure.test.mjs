import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { renderHook } from "../hooks/__fixtures__/react-hook-shim.mjs";
import { setMobile } from "./__fixtures__/kanban-search-interactions.mjs";

const path = (url) => fileURLToPath(new URL(url, import.meta.url)).replaceAll("\\", "/");
const fixture = path("./__fixtures__/kanban-search-interactions.mjs");
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, alias: {
  "react/jsx-runtime": path("../node_modules/react/jsx-runtime.js"),
  react: path("../hooks/__fixtures__/react-hook-shim.mjs"),
  "react-dom": fixture,
  [path("../hooks/useI18n")]: path("./__fixtures__/kanban-i18n.mjs"),
  [path("../hooks/useIsMobile")]: fixture,
  [path("../hooks/useKanbanCardDrag")]: fixture,
  [path("../hooks/useKanbanLaneDrag")]: fixture,
  [path("./SidebarMenu")]: fixture,
} });
const { KanbanBoardView } = await jiti.import("./KanbanBoard.tsx");
const noop = () => {};
globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener: noop, removeEventListener: noop, setTimeout: () => 1 };
globalThis.document = { addEventListener: noop, removeEventListener: noop };
const board = {
  projectDir: "/p",
  cardPrefix: "PIW",
  nextCardNumber: 4,
  cardPrefixAliases: ["OLD"],
  notice: { template: "Card {cardKey} in {lane}", reminderTurns: 2 },
  lanes: [
    { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
    { id: "lane-todo", name: "Todo", description: "Ready", instructions: "Plan first." },
  ],
  cards: [{ id: "c1", number: 1, title: "Card", description: "", laneId: "lane-todo", sessionId: "s1", sessionTitle: "S", createdAt: 0, updatedAt: 0 }],
};
const props = {
  board,
  projectDir: "/p",
  projectName: "P",
  sessions: [],
  runningSessionIds: new Set(),
  awaitingInputSessionIds: new Set(),
  unreadSessionIds: new Set(),
  query: "",
  onQueryChange: noop,
  onOpenSession: noop,
  onStartSession: noop,
  notice: null,
};

function nodes(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}
const named = (root, name) => nodes(root).find((node) => node.type?.name === name);

test("the Configure lanes button opens the dialog with its settings and lane controls", () => {
  setMobile(false);
  const view = renderHook(KanbanBoardView, props);
  const configure = nodes(view.result).find((node) => node.props?.className === "kanban-board-configure");
  assert.ok(configure, "the Configure lanes button renders");
  configure.props.onClick();
  view.flush();
  const laneConfig = named(view.result, "LaneConfig");
  assert.ok(laneConfig, "clicking Configure opens the lane configuration dialog");
  assert.equal(laneConfig.props.board, board);
  assert.equal(laneConfig.props.projectDir, "/p");

  const dialog = renderHook(laneConfig.type, laneConfig.props);
  const tree = nodes(dialog.result);
  assert.ok(tree.find((node) => node.props?.role === "dialog"));
  assert.equal(tree.find((node) => node.props?.id === "kanban-card-prefix")?.props.value, "PIW");
  assert.equal(tree.find((node) => node.props?.["data-kanban-notice-template"])?.props.value, "Card {cardKey} in {lane}");
  assert.equal(tree.find((node) => node.props?.["data-kanban-notice-turns"])?.props.value, "2");
  assert.ok(tree.find((node) => node.props?.["data-kanban-notice-preview"]));
  assert.ok(JSON.stringify(view.result).includes("kanban.configurePrefixAliases") || JSON.stringify(dialog.result).includes("kanban.configurePrefixAliases"));
  assert.ok(tree.find((node) => node.props?.placeholder === "kanban.configureNamePlaceholder"));
  assert.ok(tree.find((node) => node.type === "button" && node.props.children === "kanban.configureAdd"));

  const rows = tree.filter((node) => node.type?.name === "ConfigLaneRow");
  assert.deepEqual(rows.map((row) => row.props.lane.id), ["lane-backlog", "lane-todo"]);
  for (const callback of ["onMoveUp", "onMoveDown", "onRename", "onEditDescription", "onEditInstructions", "onDelete", "onGripPointerDown"]) {
    assert.equal(typeof rows[1].props[callback], "function", `the work lane row wires ${callback}`);
  }
  assert.equal(rows[0].props.dragged, false);
  const row = renderHook(rows[1].type, rows[1].props);
  const rowTree = nodes(row.result);
  assert.ok(rowTree.find((node) => node.props?.["aria-label"] === "kanban.configureDrag — Todo"), "the work lane has a drag grip");
  const backlogRow = renderHook(rows[0].type, rows[0].props);
  assert.equal(nodes(backlogRow.result).some((node) => String(node.props?.["aria-label"] ?? "").includes("kanban.configureDrag")), false, "the fixed backlog has no drag grip");
  backlogRow.unmount();
  assert.ok(rowTree.find((node) => node.props?.["data-kanban-lane-description"] === "lane-todo"));
  const instructions = rowTree.find((node) => node.props?.["data-kanban-lane-instructions"] === "lane-todo");
  assert.ok(instructions, "the work lane's instructions textarea renders");
  assert.equal(instructions.props.value, "Plan first.");
  row.unmount();
  dialog.unmount();
  view.unmount();
});

test("the dialog surfaces the store's refusal message when a write fails", () => {
  setMobile(false);
  const error = "Lane still holds cards and cannot be deleted.";
  const view = renderHook(KanbanBoardView, { ...props, boardError: error });
  nodes(view.result).find((node) => node.props?.className === "kanban-board-configure").props.onClick();
  view.flush();
  const laneConfig = named(view.result, "LaneConfig");
  assert.equal(laneConfig.props.error, error);
  const dialog = renderHook(laneConfig.type, laneConfig.props);
  const alert = nodes(dialog.result).find((node) => node.props?.["data-kanban-configure-error"]);
  assert.ok(alert, "the refusal message is shown inside the dialog");
  assert.equal(alert.props.children, error);
  dialog.unmount();
  view.unmount();
});
