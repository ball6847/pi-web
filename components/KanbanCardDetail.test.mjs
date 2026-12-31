// The card detail tab's session controls: a card's only way into a session,
// and the one place the backlog's "no session" rule has to show its way out.
// A backlog card CAN start a session — the attach advances it one lane first
// (kanban-shared's attachSessionCard) — so the tab offers the button, with the
// lane it will move to as its consequence ("Start session → Todo", the rule in
// the arrow's tooltip); with no work lane to move it into the button is not
// offered, because the attach would be refused.
//
// The real component function runs against the shared hook harness; the board
// cache and the comment thread are stubs (they are other files' tests).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createJiti } from "jiti";
import * as hooks from "../hooks/__fixtures__/react-hook-shim.mjs";
import { isPlainActivation, sessionDeepLink } from "../lib/session-links.ts";

const { canRestInLane } = await createJiti(import.meta.url).import("../lib/kanban-shared.ts");
const { kanbanSessionOptions } = await createJiti(import.meta.url).import("../lib/kanban-sessions.ts");
// The key a card is drawn by (PIW-7): the real one, so a fixture's shape must be real too.
const { kanbanCardKey } = await createJiti(import.meta.url).import("../lib/kanban-types.ts");
const { KANBAN_COMMENT_PAGE_LIMIT } = await createJiti(import.meta.url).import("../lib/kanban-tool-limits.ts");

const text = await readFile(new URL("./KanbanCardDetail.tsx", import.meta.url), "utf8");
const source = ts.createSourceFile("KanbanCardDetail.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
// Everything but the imports and the props interface: the tab's labels, helpers
// and the component itself, so the render runs the file's own code.
const code = source.statements
  .filter((node) => !ts.isImportDeclaration(node) && !ts.isInterfaceDeclaration(node))
  .map((node) => node.getText(source).replace(/^export /, ""))
  .join("\n");
const compiled = ts.transpileModule(`${code}\nglobalThis.components = { KanbanCardDetail, CommentEntry };`, {
  compilerOptions: { target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.React },
}).outputText;

const noop = () => {};
const backlog = { id: "lane-backlog", name: "Backlog", description: "", fixed: true };
const todo = { id: "lane-todo", name: "Todo", description: "" };
const session = { id: "session-1", cwd: "/project", name: "A session" };
function card(laneId, extra = {}) {
  return { id: "card-1", number: 7, title: "A card", description: "Details", laneId, sessionId: null, sessionTitle: null, createdAt: 0, updatedAt: 0, ...extra };
}

function setup(options = {}) {
  const calls = [];
  let board = null;
  const context = vm.createContext({
    ...hooks,
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: "Fragment" },
    // The key plus the interpolation, so a test can name either.
    useI18n: () => ({ t: (key, params) => (params && params.lane !== undefined ? `${key}:${params.lane}` : key) }),
    useKanbanBoard: () => board,
    useKanbanCardComments: () => options.commentsView ?? ({
      status: "ready",
      comments: options.comments ?? [],
      total: (options.comments ?? []).length,
      hasMore: false,
      loadingOlder: false,
      loadOlder: noop,
    }),
    // The activity journal (another feature's route): an empty, ready page by default.
    useKanbanCardActivity: () => options.activity ?? ({ activity: [], total: 0, status: "ready", hasMore: false, loadingOlder: false, loadOlder: noop }),
    kanbanCardKey,
    canRestInLane,
    kanbanSessionOptions,
    isPlainActivation,
    sessionDeepLink,
    // The card's key chip (its own file: one click copies the reference).
    KanbanCardKeyChip: "KanbanCardKeyChip",
    MarkdownBody: "MarkdownBody",
    SpinnerIcon: "SpinnerIcon",
    CardMenu: "CardMenu",
  });
  for (const name of [
    "kanbanAddCard",
    "kanbanAddCardComment",
    "kanbanDeleteCard",
    "kanbanDeleteCardComment",
    "kanbanLinkCard",
    "kanbanMoveCard",
    "kanbanUnlinkCard",
    "kanbanUpdateCard",
  ]) {
    context[name] = (...args) => calls.push([name, ...args]);
  }
  vm.runInContext(compiled, context);
  const mounted = [];
  return {
    calls,
    context,
    render(nextBoard, props = {}) {
      board = nextBoard;
      const view = hooks.renderHook(context.components.KanbanCardDetail, {
        projectDir: "/project",
        projectName: "project",
        cardId: "card-1",
        draftLaneId: null,
        sessions: [session],
        runningSessionIds: new Set(),
        awaitingInputSessionIds: new Set(),
        unreadSessionIds: new Set(),
        onOpenSession: noop,
        onStartSession: (started) => calls.push(["start", started.id]),
        onCardCreated: noop,
        onCardDeleted: noop,
        onTitleChange: noop,
        ...props,
      });
      mounted.push(view);
      return view;
    },
    cleanup() { mounted.reverse().forEach((view) => view.unmount()); },
  };
}

function all(element, predicate) {
  if (!element || typeof element !== "object") return [];
  if (Array.isArray(element)) return element.flatMap((node) => all(node, predicate));
  return [...(predicate(element) ? [element] : []), ...all(element.props?.children, predicate)];
}
function startButton(view) {
  return all(view.result, (node) => node.type === "button" && node.props.children?.includes("kanban.detailStartSession"))[0] ?? null;
}
function hint(view) {
  return all(
    view.result,
    (node) => node.type === "span"
      && typeof node.props.children?.[0] === "string"
      && node.props.children[0].startsWith("kanban.detailBacklogHint"),
  )[0] ?? null;
}
/** The "→ Todo" beside a backlog card's start button: where the attach puts it. */
function moveLabel(view) {
  return all(
    view.result,
    (node) => node.type === "span"
      && typeof node.props.children?.[0] === "string"
      && node.props.children[0].startsWith("kanban.detailStartMovesTo"),
  )[0] ?? null;
}
function sessionPicker(view) {
  return all(view.result, (node) => node.type === "button" && node.props["data-kanban-detail-session"] === true)[0] ?? null;
}
function lanePicker(view) {
  return all(view.result, (node) => node.type === "button" && node.props["data-kanban-detail-lane"] === true)[0] ?? null;
}
function updatedLabel(view) {
  return all(
    view.result,
    (node) => node.type === "span"
      && typeof node.props.children?.[0] === "string"
      && node.props.children[0].startsWith("kanban.detailUpdated"),
  )[0] ?? null;
}
function menu(view) {
  return all(view.result, (node) => node.type === "CardMenu")[0] ?? null;
}
function childValue(node) {
  const children = node?.props?.children;
  return Array.isArray(children) ? children[0] : children;
}
function detailTab(view, id) {
  return all(view.result, (node) => node.props?.["data-kanban-detail-tab"] === id)[0] ?? null;
}
function tabCount(view, id) {
  const node = all(view.result, (entry) => entry.props?.["data-kanban-tab-count"] === id)[0];
  return node ? childValue(node) : null;
}
function detailPanel(view, id) {
  return all(view.result, (node) => node.props?.["data-kanban-detail-panel"] === id);
}
function commentEntries(view) {
  return all(view.result, (node) => node.type?.name === "CommentEntry");
}
function activityRows(view) {
  return all(view.result, (node) => node.type?.name === "ActivityRow");
}
function loadOlderButtons(view) {
  return all(view.result, (node) => node.type === "button" && node.props["data-kanban-load-older"] === true);
}
function commentInput(view) {
  return all(view.result, (node) => node.type === "textarea" && node.props["aria-label"] === "kanban.detailCommentPlaceholder")[0] ?? null;
}
function postButton(view) {
  return all(view.result, (node) => node.type === "button" && node.props["data-kanban-comment-submit"] === true)[0] ?? null;
}
function textNode(view, value) {
  return all(view.result, (node) => childValue(node) === value);
}

function agentComment(overrides = {}) {
  return {
    id: "comment-1",
    cardId: "card-1",
    author: "agent",
    sessionId: "session-1",
    sessionTitle: "A session",
    body: "Handoff note",
    createdAt: 0,
    ...overrides,
  };
}

function byline(ui, comment, options = {}) {
  return hooks.renderHook(ui.context.components.CommentEntry, {
    comment,
    sessions: options.sessions ?? [session],
    onOpenSession: options.onOpenSession ?? noop,
    onDelete: options.onDelete ?? noop,
  });
}

function sessionLink(view) {
  return all(view.result, (node) => node.type === "a")[0] ?? null;
}
/** A press on a chip picker: the menu opens over the control's box. */
const press = { currentTarget: { getBoundingClientRect: () => ({ x: 10, y: 10, width: 80, height: 20, top: 10, left: 10, right: 90, bottom: 30 }) } };
function boardOf(cards) {
  return { projectDir: "/project", cardPrefix: "PIW", lanes: [backlog, todo], cards };
}

test("a backlog card starts a session from the detail tab, and says which lane it moves to", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-backlog")]));

  const button = startButton(view);
  assert.ok(button, "the backlog card offers Start session");
  assert.equal(button.disabled, undefined, "always enabled while a work lane can take it");
  const arrow = moveLabel(view);
  assert.ok(arrow, "the start button carries its consequence: the lane it moves the card to");
  assert.equal(arrow.props.children[0], "kanban.detailStartMovesTo:Todo");
  assert.equal(arrow.props.title, "kanban.detailBacklogStartHint:Todo", "the tooltip says why: the backlog takes no session");
  assert.equal(hint(view), null, "no long sentence beside it: the button and the arrow are the whole row");
  assert.equal(sessionPicker(view), null, "the backlog still offers no session picker");

  button.props.onClick();
  assert.deepEqual(ui.calls, [["start", "card-1"]], "starting writes nothing: the attach lands with the session");
});

test("with no work lane to advance into, the backlog card keeps the plain hint and no start button", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  // The attach advances the card one lane first; with only the fixed backlog
  // left it would be refused, so the tab does not offer it.
  const view = ui.render({ projectDir: "/project", cardPrefix: "PIW", lanes: [backlog], cards: [card("lane-backlog")] });

  assert.equal(startButton(view), null);
  assert.equal(moveLabel(view), null, "nothing to promise: the attach would be refused");
  assert.equal(hint(view).props.children[0], "kanban.detailBacklogHint");
  assert.equal(hint(view).props.title, "kanban.backlogNoSessions");
});

test("a card in a work lane keeps its picker and its start button", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  assert.ok(sessionPicker(view), "a work lane offers the link picker");
  assert.equal(all(view.result, (node) => node.type === "select").length, 0, "no native select anywhere: its option list cannot be themed");
  const button = startButton(view);
  assert.ok(button);
  assert.equal(moveLabel(view), null, "a work-lane card is linked where it sits: no lane to name");
  button.props.onClick();
  assert.deepEqual(ui.calls, [["start", "card-1"]]);
});

test("a linked card offers open and unlink, never a second start", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo", { sessionId: session.id, sessionTitle: session.name })]));

  assert.equal(startButton(view), null, "one session, one card: a linked card starts nothing");
  assert.ok(all(view.result, (node) => node.type === "button" && node.props.title === "kanban.detailOpenSession")[0]);
});

test("saving a draft retargets the tab to the real card id the write answered", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const created = [];
  ui.context.kanbanAddCard = async (...args) => {
    ui.calls.push(["kanbanAddCard", ...args]);
    return { id: "real-card-9", title: "Draft title" };
  };
  const view = ui.render(boardOf([]), {
    cardId: null,
    draftLaneId: "lane-todo",
    onCardCreated: (id, title) => created.push([id, title]),
  });

  const titleInput = all(view.result, (node) => node.type === "input" && node.props["aria-label"] === "kanban.cardFormTitle")[0];
  titleInput.props.onChange({ target: { value: "Draft title" } });
  view.flush();
  const addButton = all(view.result, (node) => node.type === "button" && (node.props.children === "kanban.detailDraftAdd" || (Array.isArray(node.props.children) && node.props.children.includes("kanban.detailDraftAdd"))))[0];
  assert.ok(addButton);
  addButton.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  view.flush();

  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)), [[
    "kanbanAddCard",
    "/project",
    "lane-todo",
    { title: "Draft title", description: "", sessionId: null, sessionTitle: null },
  ]]);
  assert.deepEqual(JSON.parse(JSON.stringify(created)), [["real-card-9", "Draft title"]], "the tab follows the server's id, not the optimistic one");
});

test("the lane picker is a themed menu: every lane, the refused ones disabled with the rule", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  // A linked card cannot go back to the backlog; the refusal names the rule.
  const view = ui.render(boardOf([card("lane-todo", { sessionId: session.id, sessionTitle: session.name })]));

  lanePicker(view).props.onClick(press);
  view.flush();
  const entries = [...menu(view).props.entries];
  assert.deepEqual(entries.map((entry) => entry.label), ["Backlog", "Todo"]);
  const backlogEntry = entries[0];
  assert.equal(backlogEntry.disabled, true, "a linked card cannot rest in the backlog");
  assert.equal(backlogEntry.disabledTitle, "kanban.backlogNoSessions");
  assert.equal(entries[1].disabled, false, "the lane it already sits in stays a choice");
  entries[1].onSelect();
  assert.deepEqual(ui.calls, [["kanbanMoveCard", "/project", "card-1", "lane-todo"]], "a pick is the board's own move");
});

test("the session picker is a themed menu: the project's sessions, and the way back to none", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  sessionPicker(view).props.onClick(press);
  view.flush();
  // Nothing linked yet, so there is nothing to clear.
  assert.deepEqual([...menu(view).props.entries].map((entry) => entry.label), ["A session"]);
  menu(view).props.entries[0].onSelect();
  assert.deepEqual(ui.calls, [["kanbanLinkCard", "/project", "card-1", "session-1", "A session"]]);
});

test("a project with no sessions says so in the session menu instead of opening empty", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]), { sessions: [] });

  sessionPicker(view).props.onClick(press);
  view.flush();
  const entries = [...menu(view).props.entries];
  assert.equal(entries.length, 1);
  assert.equal(entries[0].label, "kanban.cardFormSessionRequired");
  assert.equal(entries[0].disabled, true);
});

test("the preview keeps the card's own line breaks, as the writer laid them out", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  // Agents write a card one point per line; a soft ending is a new line on
  // screen, not a space (the editor's and the preview's text stay identical).
  const description = "- bullet one\n- bullet two\nParagraph line\nnext line";
  const view = ui.render(boardOf([card("lane-todo", { description })]));

  const preview = all(view.result, (node) => node.type === "MarkdownBody")[0];
  assert.ok(preview, "a card with a description opens in Preview");
  assert.equal(preview.props.keepLineBreaks, true, "a typed note is not typeset: every line ending stays a line");
  assert.deepEqual(preview.props.children, [description], "and the editor's text is what is rendered");
  assert.equal(preview.props.cwd, "/project", "local file links still resolve against the project");
});

test("an agent note links its visible source session and opens it on plain activation", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const opened = [];
  const view = byline(ui, agentComment(), { onOpenSession: (...args) => opened.push(args) });
  t.after(() => view.unmount());

  const link = sessionLink(view);
  assert.ok(link, "an agent note's byline is a real link");
  assert.equal(link.props.href, "?session=session-1", "the href carries only the session id");
  assert.equal(link.props.title, "kanban.detailOpenSession");
  assert.equal(link.props["aria-label"], "kanban.detailOpenSession A session", "the accessible name names the session the link opens");
  assert.deepEqual(link.props.children, ["A session"], "the stored session title is the link text");

  link.props.onClick({ button: 1, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false });
  assert.deepEqual(opened, [], "a middle click stays the browser's");
  link.props.onClick({ button: 0, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false });
  assert.deepEqual(opened, [], "a modified click stays the browser's");

  let prevented = false;
  link.props.onClick({ button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, "a plain click stays in this page");
  assert.deepEqual(opened, [["session-1", "A session"]]);
});

test("a missing source session is plain muted text with the stored id", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = byline(ui, agentComment({ sessionId: "gone", sessionTitle: "Old session" }), { sessions: [] });
  t.after(() => view.unmount());

  assert.equal(sessionLink(view), null, "no link to a session that is gone");
  const bylineText = all(view.result, (node) => node.type === "span" && Array.isArray(node.props.children) && node.props.children[0]?.includes("Old session"));
  assert.equal(bylineText.length, 1);
  assert.deepEqual(bylineText[0].props.children, ["Old session · gone · kanban.detailCommentAgent"]);
  assert.equal(bylineText[0].props.style.color, "var(--text-muted)");
  view.unmount();

  const noTitle = byline(ui, agentComment({ sessionTitle: null }), { sessions: [] });
  const noTitleText = all(noTitle.result, (node) => node.type === "span" && Array.isArray(node.props.children) && node.props.children[0]?.includes("session-1"))[0];
  assert.deepEqual(noTitleText.props.children, ["session-1 · kanban.detailCommentAgent"], "with no stored name the id still names the writer");
  noTitle.unmount();
});

test("a browser note stays plain You with no session link and keeps its delete control", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const deleted = [];
  const view = byline(ui, agentComment({ author: "user", sessionId: null, sessionTitle: null }), {
    sessions: [],
    onDelete: (id) => deleted.push(id),
  });
  t.after(() => view.unmount());

  assert.equal(sessionLink(view), null);
  assert.ok(all(view.result, (node) => node.type === "span" && node.props.children?.[0] === "kanban.detailCommentYou")[0]);
  const remove = all(view.result, (node) => node.type === "button" && node.props.title === "kanban.detailCommentDelete");
  assert.equal(remove.length, 1, "a browser note keeps its delete button");
  remove[0].props.onClick();
  assert.deepEqual(deleted, ["comment-1"]);
});

test("an agent note has no delete control", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = byline(ui, agentComment(), { sessions: [] });
  t.after(() => view.unmount());

  assert.equal(all(view.result, (node) => node.type === "button" && node.props.title === "kanban.detailCommentDelete").length, 0);
});

test("the detail tab omits the Updated line until the card has a real timestamp", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());

  const undated = ui.render(boardOf([card("lane-todo", { createdAt: 0, updatedAt: 0 })]));
  assert.equal(updatedLabel(undated), null, "a zero timestamp is not rendered as decades ago");

  const dated = ui.render(boardOf([card("lane-todo", { updatedAt: Date.now() - 60_000 })]));
  assert.equal(updatedLabel(dated)?.props.children[0].startsWith("kanban.detailUpdated"), true);
});

test("the detail tab keeps card delete hidden", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  assert.equal(
    all(view.result, (node) => node.type === "button" && (node.props.title === "kanban.detailDelete" || node.props["aria-label"] === "kanban.detailDelete")).length,
    0,
    "card delete stays on the board card menu",
  );
});

test("the detail tab deletes a browser comment through kanbanDeleteCardComment", (t) => {
  const ui = setup({
    commentsView: {
      status: "ready",
      comments: [
        { id: "c1", cardId: "card-1", author: "user", sessionId: null, sessionTitle: null, body: "Note", createdAt: 10 },
      ],
      total: 1,
      hasMore: false,
      loadingOlder: false,
      loadOlder: noop,
    },
  });
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  const entry = all(view.result, (node) => node.type === ui.context.components.CommentEntry)[0];
  assert.ok(entry);
  entry.props.onDelete("c1");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)), [["kanbanDeleteCardComment", "/project", "card-1", "c1"]]);
});

test("Comments is the default tab: its count matches the total and activity rows stay hidden", (t) => {
  const ui = setup({
    activity: {
      activity: [
        { id: "a1", cardId: "card-1", kind: "created", from: null, to: "Todo", actorSessionId: null, actorSessionTitle: null, createdAt: 0 },
      ],
      total: 4,
      status: "ready",
      hasMore: false,
      loadingOlder: false,
      loadOlder: noop,
    },
    commentsView: {
      status: "ready",
      comments: [
        { id: "c1", cardId: "card-1", author: "user", sessionId: null, sessionTitle: null, body: "Note", createdAt: 1 },
      ],
      total: 3,
      hasMore: false,
      loadingOlder: false,
      loadOlder: noop,
    },
  });
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  const tablist = all(view.result, (node) => node.props?.role === "tablist")[0];
  assert.equal(tablist.props["aria-label"], "kanban.detailTabsLabel");
  assert.equal(detailTab(view, "comments").props["aria-selected"], true);
  assert.equal(detailTab(view, "activity").props["aria-selected"], false);
  assert.equal(tabCount(view, "comments"), 3, "the Comments tab shows the whole thread total");
  assert.equal(tabCount(view, "activity"), 4, "the Activity tab shows the whole history total");
  assert.equal(detailPanel(view, "comments").length, 1);
  assert.equal(detailPanel(view, "activity").length, 0, "the Activity panel is not mounted while Comments is active");
  assert.equal(commentEntries(view).length, 1);
  assert.equal(activityRows(view).length, 0, "activity rows never leak into the Comments tab");
});

test("selecting Activity shows only activity rows and hides comment entries", (t) => {
  const ui = setup({
    activity: {
      activity: [
        { id: "a1", cardId: "card-1", kind: "created", from: null, to: "Todo", actorSessionId: null, actorSessionTitle: null, createdAt: 0 },
      ],
      total: 4,
      status: "ready",
      hasMore: false,
      loadingOlder: false,
      loadOlder: noop,
    },
    commentsView: {
      status: "ready",
      comments: [
        { id: "c1", cardId: "card-1", author: "user", sessionId: null, sessionTitle: null, body: "Note", createdAt: 1 },
      ],
      total: 3,
      hasMore: false,
      loadingOlder: false,
      loadOlder: noop,
    },
  });
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  detailTab(view, "activity").props.onClick();
  view.flush();

  assert.equal(detailTab(view, "activity").props["aria-selected"], true);
  assert.equal(detailTab(view, "comments").props["aria-selected"], false);
  assert.equal(detailPanel(view, "activity").length, 1);
  assert.equal(detailPanel(view, "comments").length, 0, "comments unmount on the Activity tab");
  assert.equal(activityRows(view).length, 1);
  assert.equal(activityRows(view)[0].props.event.kind, "created");
  assert.equal(commentEntries(view).length, 0, "comment entries never leak into the Activity tab");
});

test("the tabs are keyboard accessible with arrow keys", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  let prevented = false;
  detailTab(view, "comments").props.onKeyDown({ key: "ArrowRight", preventDefault: () => { prevented = true; } });
  view.flush();
  assert.equal(prevented, true);
  assert.equal(detailTab(view, "activity").props["aria-selected"], true);
  assert.equal(detailTab(view, "activity").props.tabIndex, 0);
  assert.equal(detailTab(view, "comments").props.tabIndex, -1);

  let preventedBack = false;
  detailTab(view, "activity").props.onKeyDown({ key: "ArrowLeft", preventDefault: () => { preventedBack = true; } });
  view.flush();
  assert.equal(preventedBack, true);
  assert.equal(detailTab(view, "comments").props["aria-selected"], true);
});

test("each tab's Load older calls only that feed's loader", (t) => {
  const ui = setup({
    activity: {
      activity: [
        { id: "a1", cardId: "card-1", kind: "created", from: null, to: "Todo", actorSessionId: null, actorSessionTitle: null, createdAt: 0 },
      ],
      total: 100,
      status: "ready",
      hasMore: true,
      loadingOlder: false,
      loadOlder: () => ui.calls.push(["loadOlderActivity"]),
    },
    commentsView: {
      status: "ready",
      comments: [
        { id: "c1", cardId: "card-1", author: "user", sessionId: null, sessionTitle: null, body: "Note", createdAt: 1 },
      ],
      total: 200,
      hasMore: true,
      loadingOlder: false,
      loadOlder: () => ui.calls.push(["loadOlderComments"]),
    },
  });
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  let controls = loadOlderButtons(view);
  assert.equal(controls.length, 1);
  assert.equal(controls[0].props.disabled, false);
  assert.equal(controls[0].props.children[0], "kanban.activityLoadOlder");
  controls[0].props.onClick();
  assert.deepEqual(ui.calls, [["loadOlderComments"]]);

  detailTab(view, "activity").props.onClick();
  view.flush();
  controls = loadOlderButtons(view);
  assert.equal(controls.length, 1);
  controls[0].props.onClick();
  assert.deepEqual(ui.calls, [["loadOlderComments"], ["loadOlderActivity"]]);
});

test("the composer stays visible on both tabs and its draft survives switching tabs", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  assert.ok(commentInput(view), "the composer is part of an existing card");
  assert.equal(commentInput(view).props.placeholder, "kanban.detailCommentPlaceholder");
  assert.equal(commentInput(view).props["aria-label"], "kanban.detailCommentPlaceholder");
  assert.equal(postButton(view).props.children[0], "kanban.detailCommentAdd");
  assert.equal(postButton(view).props.disabled, true);
  assert.equal(textNode(view, "kanban.detailCommentHint").length, 1, "the keyboard hint sits beside Post");

  commentInput(view).props.onChange({ target: { value: "Pending note" } });
  view.flush();
  assert.equal(commentInput(view).props.value, "Pending note");
  assert.equal(postButton(view).props.disabled, false);

  detailTab(view, "activity").props.onClick();
  view.flush();
  assert.ok(commentInput(view), "the composer stays visible below the tabs on Activity");
  assert.equal(commentInput(view).props.value, "Pending note", "draft text survives the tab switch");
  assert.equal(postButton(view).props.disabled, false);

  postButton(view).props.onClick();
  view.flush();
  assert.deepEqual(ui.calls, [["kanbanAddCardComment", "/project", "card-1", "Pending note"]]);
  assert.equal(commentInput(view).props.value, "", "posting clears the draft");
});

test("the composer still posts with Ctrl+Enter", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "Shortcut note" } });
  view.flush();
  let prevented = false;
  commentInput(view).props.onKeyDown({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => { prevented = true; } });
  view.flush();
  assert.equal(prevented, true);
  assert.deepEqual(ui.calls, [["kanbanAddCardComment", "/project", "card-1", "Shortcut note"]]);
});

test("each tab shows only its own empty, loading and error state", () => {
  const loadingUi = setup({
    commentsView: { status: "loading", comments: [], total: 0, hasMore: false, loadingOlder: false, loadOlder: noop },
  });
  const loadingView = loadingUi.render(boardOf([card("lane-todo")]));
  assert.equal(textNode(loadingView, "kanban.detailCommentsEmpty").length, 0, "loading comments does not flash the empty state");
  assert.equal(textNode(loadingView, "kanban.activityEmpty").length, 0, "the Comments tab does not render Activity's empty state");
  loadingUi.cleanup();

  const emptyUi = setup();
  const emptyView = emptyUi.render(boardOf([card("lane-todo")]));
  assert.equal(textNode(emptyView, "kanban.detailCommentsEmpty").length, 1);
  assert.equal(textNode(emptyView, "kanban.activityEmpty").length, 0);
  detailTab(emptyView, "activity").props.onClick();
  emptyView.flush();
  assert.equal(textNode(emptyView, "kanban.activityEmpty").length, 1);
  assert.equal(textNode(emptyView, "kanban.detailCommentsEmpty").length, 0);
  emptyUi.cleanup();

  const errorUi = setup({
    activity: { activity: [], total: 0, status: "error", error: "Activity failed", hasMore: false, loadingOlder: false, loadOlder: noop },
    commentsView: { status: "error", comments: [], total: 0, error: "Comments failed", hasMore: false, loadingOlder: false, loadOlder: noop },
  });
  const errorView = errorUi.render(boardOf([card("lane-todo")]));
  assert.equal(textNode(errorView, "Comments failed").length, 1);
  assert.equal(textNode(errorView, "Activity failed").length, 0);
  detailTab(errorView, "activity").props.onClick();
  errorView.flush();
  assert.equal(textNode(errorView, "Activity failed").length, 1);
  assert.equal(textNode(errorView, "Comments failed").length, 0);
  errorUi.cleanup();
});

test("Load older paging appears after a 20-comment first page when the thread has 25", (t) => {
  const comments = Array.from({ length: KANBAN_COMMENT_PAGE_LIMIT }, (_, index) => ({
    id: `c${index + 1}`,
    cardId: "card-1",
    author: "user",
    sessionId: null,
    sessionTitle: null,
    body: `Note ${index + 1}`,
    createdAt: index + 1,
  }));
  let ui;
  ui = setup({
    commentsView: {
      status: "ready",
      comments,
      total: comments.length + 5,
      hasMore: true,
      loadingOlder: false,
      loadOlder: () => ui.calls.push(["loadOlderComments"]),
    },
  });
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  const controls = all(view.result, (node) => node.type === "button" && node.props["data-kanban-load-older"] === true);
  assert.equal(controls.length, 1, "20 of 25 comments leaves older rows to load");
  assert.equal(controls[0].props.disabled, false);
  controls[0].props.onClick();
  assert.deepEqual(ui.calls, [["loadOlderComments"]]);
});

test("Load older paging hides when neither feed has older rows", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  assert.equal(
    all(view.result, (node) => node.type === "button" && node.props["data-kanban-load-older"] === true).length,
    0,
  );
});

test("every authored body in the tab keeps its line breaks, notes included", () => {
  // The note component is reachable in the VM now; this still checks the source
  // so every preview in the file stays consistent.
  const bodies = text.match(/<MarkdownBody[^>]*>/g) ?? [];
  assert.ok(bodies.length >= 2, "the description preview and a note's body");
  for (const body of bodies) assert.match(body, /keepLineBreaks/, `typeset rendering in a detail tab: ${body}`);
});
