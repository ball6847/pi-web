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
const { BoardBindingSection, BoardNotice, KanbanBoard, KanbanBoardView } = await jiti.import("./KanbanBoard.tsx");
const noop = () => {};
globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener: noop, removeEventListener: noop, setTimeout: () => 1 };
globalThis.document = { addEventListener: noop, removeEventListener: noop };

const BOARDS = [
  { boardId: "board-1", cardPrefix: "PIW", revision: 1 },
  { boardId: "board-2", cardPrefix: "OPS", revision: 2 },
];

function mockFetch(t, respond) {
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const answer = await respond(call);
    return {
      ok: (answer.status ?? 200) < 400,
      status: answer.status ?? 200,
      json: async () => answer.body,
    };
  };
  t.after(() => {
    globalThis.fetch = previous;
  });
  return calls;
}

function nodes(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}

function byData(tree, name) {
  return nodes(tree).find((node) => node.props?.[name] !== undefined);
}

function boardAnswer(projectDir) {
  return {
    body: {
      board: { projectDir, cardPrefix: "PIW", nextCardNumber: 1, lanes: [], cards: [] },
      revision: 1,
    },
  };
}

async function settle(view, check, what) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    view.flush();
    if (check()) return;
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("the binding section shows automatic, lists boards, saves a pick and reloads the board", async (t) => {
  setMobile(false);
  const projectDir = "/p-binding-auto";
  const calls = mockFetch(t, (call) => {
    if (call.method === "GET" && call.url.startsWith("/api/kanban/binding?")) {
      return { body: { ok: true, binding: { boardId: null, source: "auto", resolvedSource: "git" }, boards: BOARDS } };
    }
    if (call.method === "PUT" && call.url === "/api/kanban/binding") {
      return {
        body: {
          ok: true,
          binding: { boardId: call.body.boardId, source: "bound", resolvedBoardId: call.body.boardId, resolvedSource: "bound" },
          boards: BOARDS,
        },
      };
    }
    if (call.method === "GET" && call.url.startsWith("/api/kanban?")) return boardAnswer(projectDir);
    throw new Error(`unexpected ${call.method} ${call.url}`);
  });

  const view = renderHook(BoardBindingSection, { projectDir });
  t.after(() => view.unmount());
  await settle(view, () => Boolean(byData(view.result, "data-kanban-binding-source")), "the binding to load");

  assert.equal(byData(view.result, "data-kanban-binding-source").props.children, "kanban.bindingSourceAuto");
  const select = byData(view.result, "data-kanban-binding-select");
  assert.equal(select.props.value, "");
  const options = nodes(view.result).filter((node) => node.type === "option");
  assert.deepEqual(options.map((option) => [option.props.value, option.props.children]), [
    ["", "kanban.bindingAutomatic"],
    ["board-1", "PIW · board-1"],
    ["board-2", "OPS · board-2"],
  ]);
  assert.equal(byData(view.result, "data-kanban-binding-save").props.children, "kanban.bindingSave");

  byData(view.result, "data-kanban-binding-select").props.onChange({ target: { value: "board-1" } });
  view.flush();
  assert.equal(byData(view.result, "data-kanban-binding-select").props.value, "board-1");

  byData(view.result, "data-kanban-binding-save").props.onClick();
  await settle(
    view,
    () => calls.length === 3 && byData(view.result, "data-kanban-binding-source").props.children === "kanban.bindingSourceBound",
    "save and reload",
  );
  assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [
    `GET /api/kanban/binding?cwd=${encodeURIComponent(projectDir)}`,
    "PUT /api/kanban/binding",
    `GET /api/kanban?cwd=${encodeURIComponent(projectDir)}&create=0`,
  ]);
  assert.deepEqual(calls[1].body, { cwd: projectDir, boardId: "board-1" });
  assert.equal(byData(view.result, "data-kanban-binding-select").props.value, "board-1");
  assert.equal(byData(view.result, "data-kanban-binding-select").props.disabled, false);
});

test("clearing a bound board saves null, returns to automatic and reloads", async (t) => {
  setMobile(false);
  const projectDir = "/p-binding-reset";
  const calls = mockFetch(t, (call) => {
    if (call.method === "GET" && call.url.startsWith("/api/kanban/binding?")) {
      return {
        body: {
          ok: true,
          binding: { boardId: "board-1", source: "bound", resolvedBoardId: "board-1", resolvedSource: "bound" },
          boards: BOARDS,
        },
      };
    }
    if (call.method === "PUT" && call.url === "/api/kanban/binding") {
      return {
        body: {
          ok: true,
          binding: { boardId: null, source: "auto", resolvedBoardId: "board-auto", resolvedRemoteUrl: "git@example.test:repo.git", resolvedSource: "git" },
          boards: BOARDS,
        },
      };
    }
    if (call.method === "GET" && call.url.startsWith("/api/kanban?")) return boardAnswer(projectDir);
    throw new Error(`unexpected ${call.method} ${call.url}`);
  });

  const view = renderHook(BoardBindingSection, { projectDir });
  t.after(() => view.unmount());
  await settle(view, () => Boolean(byData(view.result, "data-kanban-binding-source")), "the bound binding");
  assert.equal(byData(view.result, "data-kanban-binding-source").props.children, "kanban.bindingSourceBound");
  assert.equal(byData(view.result, "data-kanban-binding-select").props.value, "board-1");

  byData(view.result, "data-kanban-binding-select").props.onChange({ target: { value: "" } });
  view.flush();
  byData(view.result, "data-kanban-binding-save").props.onClick();
  await settle(
    view,
    () => calls.length === 3 && byData(view.result, "data-kanban-binding-source").props.children === "kanban.bindingSourceAuto",
    "clear and reload",
  );
  assert.deepEqual(calls[1].body, { cwd: projectDir, boardId: null });
  assert.equal(calls[2].url, `/api/kanban?cwd=${encodeURIComponent(projectDir)}&create=0`);
  assert.equal(byData(view.result, "data-kanban-binding-select").props.value, "");
});

test("a bound board stays listed and shown when the boards list fails", async (t) => {
  setMobile(false);
  mockFetch(t, () => ({
    body: {
      ok: true,
      binding: { boardId: "board-9", source: "bound", resolvedBoardId: "board-9", resolvedSource: "bound" },
      boardsError: "kanban-core is not configured",
    },
  }));
  const view = renderHook(BoardBindingSection, { projectDir: "/p-binding-error-list" });
  t.after(() => view.unmount());
  await settle(view, () => Boolean(byData(view.result, "data-kanban-binding-source")), "the binding");
  assert.equal(byData(view.result, "data-kanban-binding-source").props.children, "kanban.bindingSourceBound");
  const options = nodes(view.result).filter((node) => node.type === "option");
  assert.deepEqual(options.map((option) => [option.props.value, option.props.children]), [
    ["", "kanban.bindingAutomatic"],
    ["board-9", "board-9"],
  ]);
  assert.equal(byData(view.result, "data-kanban-binding-boards-error").props.children, "kanban.bindingBoardsError");
  assert.equal(byData(view.result, "data-kanban-binding-save").props.disabled, false);
});

test("a failed save shows its error inline and does not reload the board", async (t) => {
  setMobile(false);
  const projectDir = "/p-binding-save-error";
  const calls = mockFetch(t, (call) => {
    if (call.method === "GET" && call.url.startsWith("/api/kanban/binding?")) {
      return { body: { ok: true, binding: { boardId: null, source: "auto", resolvedSource: "git" }, boards: BOARDS } };
    }
    if (call.method === "PUT" && call.url === "/api/kanban/binding") {
      return { status: 422, body: { error: 'Bound kanban board "missing" is unavailable', code: "refused" } };
    }
    throw new Error(`unexpected ${call.method} ${call.url}`);
  });

  const view = renderHook(BoardBindingSection, { projectDir });
  t.after(() => view.unmount());
  await settle(view, () => Boolean(byData(view.result, "data-kanban-binding-select")), "the binding");
  byData(view.result, "data-kanban-binding-select").props.onChange({ target: { value: "missing" } });
  view.flush();
  byData(view.result, "data-kanban-binding-save").props.onClick();
  await settle(view, () => Boolean(byData(view.result, "data-kanban-binding-error")), "the inline error");
  assert.equal(byData(view.result, "data-kanban-binding-error").props.children, 'Bound kanban board "missing" is unavailable');
  assert.equal(byData(view.result, "data-kanban-binding-source").props.children, "kanban.bindingSourceAuto");
  assert.equal(byData(view.result, "data-kanban-binding-select").props.value, "missing");
  assert.equal(calls.filter((call) => call.url.startsWith("/api/kanban?")).length, 0);
});

test("a failed binding load shows an inline error", async (t) => {
  setMobile(false);
  mockFetch(t, () => ({ status: 400, body: { error: "kanban-bindings.json: invalid JSON", code: "refused" } }));
  const view = renderHook(BoardBindingSection, { projectDir: "/p-binding-load-error" });
  t.after(() => view.unmount());
  await settle(view, () => Boolean(byData(view.result, "data-kanban-binding-error")), "the load error");
  assert.equal(byData(view.result, "data-kanban-binding-error").props.children, "kanban-bindings.json: invalid JSON");
  assert.equal(byData(view.result, "data-kanban-binding-save").props.disabled, true);
});

test("the Configure dialog includes the board binding section", () => {
  setMobile(false);
  const board = {
    projectDir: "/p",
    cardPrefix: "PIW",
    nextCardNumber: 1,
    lanes: [{ id: "lane-backlog", name: "Backlog", description: "", fixed: true }],
    cards: [],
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
  const view = renderHook(KanbanBoardView, props);
  nodes(view.result).find((node) => node.props?.className === "kanban-board-configure").props.onClick();
  view.flush();
  const laneConfig = nodes(view.result).find((node) => node.type?.name === "LaneConfig");
  assert.ok(laneConfig);
  assert.equal(laneConfig.props.projectDir, "/p");
  const dialog = renderHook(laneConfig.type, laneConfig.props);
  const binding = nodes(dialog.result).find((node) => node.type === BoardBindingSection);
  assert.ok(binding, "the binding section renders in the Configure dialog");
  assert.equal(binding.props.projectDir, "/p");
  dialog.unmount();
  view.unmount();
});

test("the no-git-remote error banner offers Choose board and opens the binding dialog when the board read failed", async (t) => {
  setMobile(false);
  const projectDir = "/p-binding-banner";
  const error = "No git remote found for this project. kanban-core identifies boards by git remote URL; add a remote and retry.";
  mockFetch(t, (call) => {
    if (call.method === "GET" && call.url.startsWith("/api/kanban?")) {
      return { status: 422, body: { error, code: "refused" } };
    }
    throw new Error(`unexpected ${call.method} ${call.url}`);
  });
  const props = {
    board: null,
    projectDir,
    projectName: "P",
    sessions: [],
    runningSessionIds: new Set(),
    awaitingInputSessionIds: new Set(),
    unreadSessionIds: new Set(),
    query: "",
    onQueryChange: noop,
    onOpenSession: noop,
    onStartSession: noop,
  };
  const view = renderHook(KanbanBoard, props);
  t.after(() => view.unmount());
  await settle(view, () => nodes(view.result).some((node) => node.type?.name === "BoardNotice"), "the error banner");
  const shell = nodes(view.result).find((node) => node.type?.name === "BoardShell");
  assert.ok(shell, "the failed board renders the shell");
  assert.equal(typeof shell.props.onConfigure, "function");
  const shellView = renderHook(shell.type, shell.props);
  const configure = nodes(shellView.result).find((node) => node.props?.className === "kanban-board-configure");
  assert.equal(configure.props.disabled, false, "the header configure button is available when the board read failed");
  assert.equal(typeof configure.props.onClick, "function");
  shellView.unmount();

  const notice = nodes(view.result).find((node) => node.type?.name === "BoardNotice");
  assert.equal(notice.props.error, error);
  assert.equal(typeof notice.props.onChooseBoard, "function");
  const noticeView = renderHook(BoardNotice, {
    error: notice.props.error,
    onRetry: notice.props.onRetry,
    onChooseBoard: notice.props.onChooseBoard,
  });
  const choose = byData(noticeView.result, "data-kanban-choose-board");
  assert.ok(choose, "the banner has the Choose board action");
  assert.equal(choose.props.children, "kanban.bindingChooseBoard");
  choose.props.onClick();
  noticeView.unmount();
  view.flush();
  const dialog = nodes(view.result).find((node) => node.type?.name === "BoardBindingDialog");
  assert.ok(dialog, "clicking Choose board opens the binding dialog");
  assert.equal(dialog.props.projectDir, projectDir);
});
