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
const attachmentHelpers = await createJiti(import.meta.url, { interopDefault: true, moduleCache: false })
  .import("../lib/kanban-attachments.ts");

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

const editorText = await readFile(new URL("./KanbanMarkdownEditor.tsx", import.meta.url), "utf8");
const editorSource = ts.createSourceFile("KanbanMarkdownEditor.tsx", editorText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const editorCode = editorSource.statements
  .filter((node) => !ts.isImportDeclaration(node) && !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node))
  .map((node) => node.getText(editorSource).replace(/^export /, ""))
  .join("\n");
const editorCompiled = ts.transpileModule(`${editorCode}\nglobalThis.KanbanMarkdownEditor = KanbanMarkdownEditor;`, {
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
  const uploads = [];
  let board = null;
  let uploadHandler = async (_projectDir, file) => ({
    id: "att-1",
    boardId: "board-1",
    contentType: file.type,
    size: file.size,
    url: "/boards/board-1/attachments/att-1",
  });
  const context = vm.createContext({
    ...hooks,
    ...attachmentHelpers,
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
    ImagePreview: "ImagePreview",
    SpinnerIcon: "SpinnerIcon",
    CardMenu: "CardMenu",
    requestAnimationFrame: (callback) => {
      callback();
      return 1;
    },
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
  vm.runInContext(editorCompiled, context);
  vm.runInContext(compiled, context);
  context.uploadKanbanImage = async (projectDir, file) => {
    uploads.push([projectDir, file]);
    return uploadHandler(projectDir, file);
  };
  const mounted = [];
  return {
    calls,
    context,
    uploads,
    setUpload(handler) { uploadHandler = handler; },
    render(nextBoard, props = {}) {
      board = nextBoard;
      const baseProps = {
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
      };
      const view = hooks.renderHook(context.components.KanbanCardDetail, baseProps);
      view.rerenderWithBoard = (nextBoard, nextProps = {}) => {
        board = nextBoard;
        view.rerender({ ...baseProps, ...nextProps });
      };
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
function commentAttachButton(view) {
  return all(view.result, (node) => node.type === "button" && node.props["data-kanban-comment-attach"] === true)[0] ?? null;
}
function commentFileInput(view) {
  return all(view.result, (node) => node.type === "input" && node.props["data-kanban-comment-file"] === true)[0] ?? null;
}
function pendingAttachments(view) {
  return all(view.result, (node) => typeof node.props?.["data-kanban-comment-attachment"] === "string");
}
function alertNode(view) {
  return all(view.result, (node) => node.props?.role === "alert")[0] ?? null;
}
function statusNode(view) {
  return all(view.result, (node) => node.props?.role === "status")[0] ?? null;
}
function descriptionEditor(view) {
  return all(view.result, (node) => node.type?.name === "KanbanMarkdownEditor")[0] ?? null;
}
function editorTab(editorView, label) {
  return all(editorView.result, (node) => node.type === "button" && node.props.role === "tab" && textContent(node) === label)[0] ?? null;
}
function editorToolbar(editorView) {
  return all(editorView.result, (node) => node.props?.role === "toolbar")[0] ?? null;
}
function editorToolbarButton(editorView, label) {
  return all(editorView.result, (node) => node.type === "button" && (node.props.title === label || node.props["aria-label"] === label))[0] ?? null;
}
function textContent(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(textContent).join("");
  return textContent(node.props?.children);
}
function textNode(view, value) {
  return all(view.result, (node) => childValue(node) === value);
}
async function waitFor(predicate, budgetMs = 1000, what = "condition") {
  const deadline = Date.now() + budgetMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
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
  descriptionEditor(view).props.onChange("Draft body");
  view.flush();
  assert.equal(descriptionEditor(view).props.value, "Draft body", "the draft description uses the markdown editor");
  const addButton = all(view.result, (node) => node.type === "button" && (node.props.children === "kanban.detailDraftAdd" || (Array.isArray(node.props.children) && node.props.children.includes("kanban.detailDraftAdd"))))[0];
  assert.ok(addButton);
  addButton.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  view.flush();

  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)), [[
    "kanbanAddCard",
    "/project",
    "lane-todo",
    { title: "Draft title", description: "Draft body", sessionId: null, sessionTitle: null },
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

test("the description uses the markdown editor with Write/Preview tabs, toolbar and attachment preview resolver", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const description = "- bullet one\n- bullet two\nParagraph line\nnext line";
  const openFile = () => {};
  const view = ui.render(boardOf([card("lane-todo", { description })]), { onOpenFile: openFile });

  const node = descriptionEditor(view);
  assert.ok(node, "the description field is the shared markdown editor");
  assert.equal(node.props.value, description);
  assert.equal(node.props.projectDir, "/project");
  assert.equal(node.props.ariaLabel, "kanban.detailDescription");
  assert.equal(node.props.placeholder, "kanban.detailDescriptionPlaceholder");
  assert.equal(node.props.rows, 10);
  assert.equal(node.props.onOpenFile, openFile);
  assert.equal(node.props.labels.write, "kanban.detailWrite");
  assert.equal(node.props.labels.preview, "kanban.detailPreview");
  assert.equal(node.props.labels.bold, "kanban.editorBold");
  assert.equal(node.props.labels.attachImage, "kanban.editorAttachImage");

  const editor = hooks.renderHook(node.type, node.props);
  t.after(() => editor.unmount());
  assert.ok(editorTab(editor, "kanban.detailWrite"));
  assert.ok(editorTab(editor, "kanban.detailPreview"));
  const toolbar = editorToolbar(editor);
  assert.ok(toolbar, "the write mode carries the markdown toolbar");
  for (const label of [
    "kanban.editorBold",
    "kanban.editorItalic",
    "kanban.editorHeading",
    "kanban.editorQuote",
    "kanban.editorList",
    "kanban.editorCode",
    "kanban.editorLink",
    "kanban.editorAttachImage",
  ]) {
    assert.ok(editorToolbarButton(editor, label), `toolbar button ${label}`);
  }

  editorTab(editor, "kanban.detailPreview").props.onClick();
  editor.flush();
  const preview = all(editor.result, (instance) => instance.type === "MarkdownBody")[0];
  assert.ok(preview, "Preview renders MarkdownBody");
  assert.equal(preview.props.keepLineBreaks, true, "a typed note is not typeset: every line ending stays a line");
  assert.deepEqual(preview.props.children, [description], "the editor's text is what is rendered");
  assert.equal(preview.props.cwd, "/project", "local file links still resolve against the project");
  assert.equal(preview.props.onOpenFile, openFile);
  assert.equal(
    preview.props.resolveImageSrc("/boards/board-1/attachments/att-1"),
    "/api/kanban/attachments/board-1/att-1",
    "description images render through the attachment proxy",
  );
});

test("editing the description marks it dirty and saves through Save or Ctrl+Enter", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  descriptionEditor(view).props.onChange("Updated description");
  view.flush();
  assert.equal(descriptionEditor(view).props.value, "Updated description");
  assert.equal(textNode(view, "kanban.detailUnsaved").length, 1);
  const save = all(view.result, (node) => node.type === "button" && textContent(node) === "kanban.detailSave")[0];
  assert.ok(save);
  assert.equal(save.props.disabled, false);

  const editor = hooks.renderHook(descriptionEditor(view).type, descriptionEditor(view).props);
  t.after(() => editor.unmount());
  const textarea = all(editor.result, (node) => node.type === "textarea")[0];
  let prevented = false;
  textarea.props.onKeyDown({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)), [[
    "kanbanUpdateCard",
    "/project",
    "card-1",
    { title: "A card", description: "Updated description" },
  ]]);
  view.flush();
  assert.equal(textNode(view, "kanban.detailUnsaved").length, 0, "saving clears the dirty flag");

  descriptionEditor(view).props.onChange("Saved with the button");
  view.flush();
  all(view.result, (node) => node.type === "button" && textContent(node) === "kanban.detailSave")[0].props.onClick();
  view.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls.at(-1))), [
    "kanbanUpdateCard",
    "/project",
    "card-1",
    { title: "A card", description: "Saved with the button" },
  ]);
});

test("canceling a draft clears the editor and closes the tab", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const deleted = [];
  const view = ui.render(boardOf([]), {
    cardId: null,
    draftLaneId: "lane-todo",
    onCardDeleted: () => deleted.push("closed"),
  });

  all(view.result, (node) => node.type === "input" && node.props["aria-label"] === "kanban.cardFormTitle")[0]
    .props.onChange({ target: { value: "Draft title" } });
  descriptionEditor(view).props.onChange("Draft body");
  view.flush();
  const cancel = all(view.result, (node) => node.type === "button" && textContent(node) === "kanban.detailDraftCancel")[0];
  assert.ok(cancel);
  cancel.props.onClick();
  view.flush();
  assert.deepEqual(deleted, ["closed"]);
  assert.equal(
    all(view.result, (node) => node.type === "input" && node.props["aria-label"] === "kanban.cardFormTitle")[0].props.value,
    "",
  );
  assert.equal(descriptionEditor(view).props.value, "");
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

test("the composer stays visible on both tabs and its draft survives switching tabs", async (t) => {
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
  await Promise.resolve();
  await Promise.resolve();
  view.flush();
  assert.deepEqual(ui.calls, [["kanbanAddCardComment", "/project", "card-1", "Pending note"]]);
  assert.equal(commentInput(view).props.value, "", "posting clears the draft");
});

test("the composer still posts with Ctrl+Enter", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "Shortcut note" } });
  view.flush();
  let prevented = false;
  commentInput(view).props.onKeyDown({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault: () => { prevented = true; } });
  await Promise.resolve();
  await Promise.resolve();
  view.flush();
  assert.equal(prevented, true);
  assert.deepEqual(ui.calls, [["kanbanAddCardComment", "/project", "card-1", "Shortcut note"]]);
  assert.equal(commentInput(view).props.value, "", "posting clears the draft");
});

test("the comment composer offers an image attachment control on both tabs", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  const attach = commentAttachButton(view);
  assert.ok(attach, "the attach button sits in the pinned composer");
  assert.equal(attach.props.title, "kanban.editorAttachImage");
  assert.equal(attach.props["aria-label"], "kanban.editorAttachImage");
  const input = commentFileInput(view);
  assert.ok(input);
  assert.equal(input.props.type, "file");
  assert.equal(input.props.accept, "image/*");
  assert.equal(input.props.multiple, true);
  assert.equal(input.props.hidden, true);

  detailTab(view, "activity").props.onClick();
  view.flush();
  assert.ok(commentAttachButton(view), "the attach button stays visible on Activity");
  assert.ok(commentFileInput(view), "the file input stays mounted on Activity");
});

test("comment attachments upload with status, show pending thumbnails and can be removed", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  let resolveUpload;
  ui.setUpload(() => new Promise((resolve) => { resolveUpload = resolve; }));
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "See image" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "shot.png", type: "image/png", size: 9 }], value: "shot.png" },
  });
  view.flush();
  assert.match(textContent(statusNode(view)), /kanban\.editorUploading/);
  assert.equal(postButton(view).props.disabled, true, "Post waits for the upload to finish");
  assert.equal(commentAttachButton(view).props.disabled, true);
  assert.equal(pendingAttachments(view).length, 0);

  resolveUpload({
    id: "att-1",
    boardId: "board-1",
    contentType: "image/png",
    size: 9,
    url: "/boards/board-1/attachments/att-1",
  });
  await waitFor(() => {
    view.flush();
    return pendingAttachments(view).length === 1;
  }, 1000, "the pending thumbnail");
  view.flush();
  const thumb = pendingAttachments(view)[0];
  const img = all(thumb, (node) => node.type === "img")[0];
  assert.equal(img.props.src, "/api/kanban/attachments/board-1/att-1");
  assert.equal(img.props.alt, "kanban.detailAttachmentAlt");
  assert.equal(statusNode(view), null);
  assert.equal(postButton(view).props.disabled, false);
  const remove = all(thumb, (node) => node.type === "button" && node.props["data-kanban-comment-attachment-remove"] === "att-1")[0];
  assert.ok(remove);
  assert.equal(remove.props["aria-label"], "kanban.detailAttachmentRemove");
  remove.props.onClick();
  view.flush();
  assert.equal(pendingAttachments(view).length, 0, "the remove button drops the pending attachment");
});

test("comment attachment validation and upload errors are readable and attach nothing", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  ui.setUpload(async () => { throw new Error("Disk full"); });
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "Keep draft" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "shot.png", type: "image/png", size: 3 }], value: "shot.png" },
  });
  await waitFor(() => {
    view.flush();
    return Boolean(alertNode(view));
  }, 1000, "the upload error");
  assert.equal(textContent(alertNode(view)), "Disk full");
  assert.equal(commentInput(view).props.value, "Keep draft");
  assert.equal(pendingAttachments(view).length, 0);
  assert.equal(statusNode(view), null);
  assert.equal(commentAttachButton(view).props.disabled, false);

  const uploadsBefore = ui.uploads.length;
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "doc.pdf", type: "application/pdf", size: 3 }], value: "doc.pdf" },
  });
  view.flush();
  assert.equal(textContent(alertNode(view)), "kanban.editorInvalidImageType");
  commentFileInput(view).props.onChange({
    target: {
      files: [{ name: "big.png", type: "image/png", size: attachmentHelpers.KANBAN_ATTACHMENT_MAX_BYTES + 1 }],
      value: "big.png",
    },
  });
  view.flush();
  assert.equal(textContent(alertNode(view)), "kanban.editorImageTooLarge");
  assert.equal(ui.uploads.length, uploadsBefore, "invalid files never reach the upload helper");
});

test("Post sends attachmentIds and clears the draft and pending attachments on success", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  ui.setUpload(async (_projectDir, file) => {
    const id = file.name === "a.png" ? "att-1" : "att-2";
    return {
      id,
      boardId: "board-1",
      contentType: file.type,
      size: file.size,
      url: `/boards/board-1/attachments/${id}`,
    };
  });
  ui.context.kanbanAddCardComment = async (...args) => {
    ui.calls.push(["kanbanAddCardComment", ...args]);
    return true;
  };
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "With images" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: {
      files: [
        { name: "a.png", type: "image/png", size: 3 },
        { name: "b.jpg", type: "image/jpeg", size: 4 },
      ],
      value: "a.png",
    },
  });
  await waitFor(() => {
    view.flush();
    return pendingAttachments(view).length === 2;
  }, 1000, "both pending attachments");

  postButton(view).props.onClick();
  await waitFor(() => {
    view.flush();
    return commentInput(view).props.value === "" && pendingAttachments(view).length === 0;
  }, 1000, "the posted draft to clear");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)), [[
    "kanbanAddCardComment",
    "/project",
    "card-1",
    "With images",
    ["att-1", "att-2"],
  ]]);
  assert.equal(postButton(view).props.disabled, true);
});

test("a failed Post keeps the draft and pending attachments", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  ui.context.kanbanAddCardComment = async (...args) => {
    ui.calls.push(["kanbanAddCardComment", ...args]);
    return false;
  };
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "Keep on failure" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "a.png", type: "image/png", size: 3 }], value: "a.png" },
  });
  await waitFor(() => {
    view.flush();
    return pendingAttachments(view).length === 1;
  }, 1000, "the pending attachment");

  postButton(view).props.onClick();
  await waitFor(() => ui.calls.length === 1, 1000, "the failed post");
  await new Promise((resolve) => setTimeout(resolve, 0));
  view.flush();
  assert.equal(commentInput(view).props.value, "Keep on failure");
  assert.equal(pendingAttachments(view).length, 1);
  assert.equal(postButton(view).props.disabled, false);
});

test("comment draft and pending attachments survive switching tabs", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "Keep me" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "a.png", type: "image/png", size: 3 }], value: "a.png" },
  });
  await waitFor(() => {
    view.flush();
    return pendingAttachments(view).length === 1;
  }, 1000, "the pending attachment");

  detailTab(view, "activity").props.onClick();
  view.flush();
  assert.equal(commentInput(view).props.value, "Keep me");
  assert.equal(pendingAttachments(view).length, 1);
  detailTab(view, "comments").props.onClick();
  view.flush();
  assert.equal(commentInput(view).props.value, "Keep me");
  assert.equal(pendingAttachments(view).length, 1);
});

test("switching cards clears the composer and ignores late uploads from the previous card", async (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  let resolveUpload;
  ui.setUpload(() => new Promise((resolve) => { resolveUpload = resolve; }));
  const cardTwo = card("lane-todo", { id: "card-2", number: 8, title: "Second card" });
  const cardThree = card("lane-todo", { id: "card-3", number: 9, title: "Third card" });
  const view = ui.render(boardOf([card("lane-todo")]));

  commentInput(view).props.onChange({ target: { value: "Card one draft" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "late.png", type: "image/png", size: 3 }], value: "late.png" },
  });
  view.flush();

  view.rerenderWithBoard(boardOf([card("lane-todo"), cardTwo, cardThree]), { cardId: "card-2" });
  view.flush();
  assert.equal(commentInput(view).props.value, "", "switching cards clears the draft");
  assert.equal(pendingAttachments(view).length, 0);

  resolveUpload({
    id: "att-late",
    boardId: "board-1",
    contentType: "image/png",
    size: 3,
    url: "/boards/board-1/attachments/att-late",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  view.flush();
  assert.equal(pendingAttachments(view).length, 0, "the late upload is ignored on the new card");

  ui.setUpload(async () => ({
    id: "att-2",
    boardId: "board-1",
    contentType: "image/png",
    size: 3,
    url: "/boards/board-1/attachments/att-2",
  }));
  commentInput(view).props.onChange({ target: { value: "Card two draft" } });
  view.flush();
  commentFileInput(view).props.onChange({
    target: { files: [{ name: "second.png", type: "image/png", size: 3 }], value: "second.png" },
  });
  await waitFor(() => {
    view.flush();
    return pendingAttachments(view).length === 1;
  }, 1000, "card two's pending attachment");

  view.rerenderWithBoard(boardOf([card("lane-todo"), cardTwo, cardThree]), { cardId: "card-3" });
  view.flush();
  assert.equal(commentInput(view).props.value, "");
  assert.equal(pendingAttachments(view).length, 0, "switching cards clears pending attachments");
});

test("comment entries render attachment images through the attachment proxy", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  const attachment = {
    id: "att-1",
    boardId: "board-1",
    contentType: "image/png",
    size: 4,
    url: "/boards/board-1/attachments/att-1",
  };
  const view = byline(ui, agentComment({ attachments: [attachment] }));
  t.after(() => view.unmount());

  const preview = all(view.result, (node) => node.type === "ImagePreview")[0];
  assert.ok(preview, "an attachment uses the shared image preview");
  assert.equal(preview.props.src, "/api/kanban/attachments/board-1/att-1");
  assert.equal(preview.props.alt, "kanban.detailAttachmentAlt");
  assert.equal(preview.props.className, "kanban-comment-image");
  const img = all(preview, (node) => node.type === "img")[0];
  assert.ok(img);
  assert.equal(img.props.src, "/api/kanban/attachments/board-1/att-1");
  assert.equal(img.props.alt, "kanban.detailAttachmentAlt");
});

test("old comments without attachments render unchanged", (t) => {
  const ui = setup();
  t.after(() => ui.cleanup());
  for (const comment of [agentComment(), agentComment({ attachments: [] })]) {
    const view = byline(ui, comment);
    assert.equal(all(view.result, (node) => node.type === "ImagePreview").length, 0);
    assert.equal(all(view.result, (node) => node.type === "img").length, 0);
    const body = all(view.result, (node) => node.type === "MarkdownBody")[0];
    assert.ok(body);
    assert.deepEqual(body.props.children, ["Handoff note"]);
    view.unmount();
  }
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

test("every authored body in the tab keeps its line breaks, notes and description preview included", () => {
  const noteBodies = text.match(/<MarkdownBody[^>]*>/g) ?? [];
  assert.ok(noteBodies.length >= 1, "a note's body");
  for (const body of noteBodies) assert.match(body, /keepLineBreaks/, `typeset rendering in a detail tab: ${body}`);
  assert.match(editorText, /<MarkdownBody[\s\S]*?keepLineBreaks[\s\S]*?>/);
});
