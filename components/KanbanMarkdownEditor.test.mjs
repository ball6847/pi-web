import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createJiti } from "jiti";
import * as hooks from "../hooks/__fixtures__/react-hook-shim.mjs";

const attachmentHelpers = await createJiti(import.meta.url, { interopDefault: true, moduleCache: false })
  .import("../lib/kanban-attachments.ts");

const text = await readFile(new URL("./KanbanMarkdownEditor.tsx", import.meta.url), "utf8");
const source = ts.createSourceFile("KanbanMarkdownEditor.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const code = source.statements
  .filter((node) => !ts.isImportDeclaration(node) && !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node))
  .map((node) => node.getText(source).replace(/^export /, ""))
  .join("\n");
const compiled = ts.transpileModule(`${code}\nglobalThis.components = { KanbanMarkdownEditor };`, {
  compilerOptions: { target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.React },
}).outputText;

function all(element, predicate) {
  if (!element || typeof element !== "object") return [];
  if (Array.isArray(element)) return element.flatMap((node) => all(node, predicate));
  return [...(predicate(element) ? [element] : []), ...all(element.props?.children, predicate)];
}

function labelOf(node) {
  const children = node?.props?.children;
  return (Array.isArray(children) ? children : [children]).filter((child) => typeof child === "string").join("");
}

function setup(initialValue = "", initialProps = {}) {
  const frames = [];
  let value = initialValue;
  const changes = [];
  const fetches = [];
  let respond = async () => ({
    ok: true,
    status: 201,
    json: async () => ({
      ok: true,
      attachment: {
        id: "att-1",
        boardId: "board-1",
        contentType: "image/png",
        size: 3,
        url: "/boards/board-1/attachments/att-1",
      },
    }),
  });
  const context = vm.createContext({
    ...hooks,
    ...attachmentHelpers,
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: "Fragment" },
    MarkdownBody: "MarkdownBody",
    requestAnimationFrame: (callback) => {
      frames.push(callback);
      return frames.length;
    },
  });
  vm.runInContext(compiled, context);
  context.fetch = async (url, init) => {
    fetches.push({ url: String(url), init });
    return respond(fetches.length, String(url), init);
  };
  let props = { projectDir: "/project", ...initialProps };
  let view;
  const onChange = (next) => {
    value = next;
    changes.push(next);
    if (view) view.rerender({ ...props, value, onChange });
  };
  return {
    context,
    changes,
    fetches,
    get value() {
      return value;
    },
    setFetch(next) {
      respond = next;
    },
    render(extra = {}) {
      props = { ...props, ...extra };
      view = hooks.renderHook(context.components.KanbanMarkdownEditor, { value, onChange, ...props });
      return view;
    },
    flushFrames() {
      const pending = frames.splice(0);
      for (const callback of pending) callback();
    },
  };
}

function buttonByTitle(view, title) {
  return all(view.result, (node) => node.type === "button" && (node.props.title === title || node.props["aria-label"] === title))[0] ?? null;
}

function textareaOf(view) {
  return all(view.result, (node) => node.type === "textarea")[0] ?? null;
}

function fileInputOf(view) {
  return all(view.result, (node) => node.type === "input" && node.props.type === "file")[0] ?? null;
}

function alertOf(view) {
  return all(view.result, (node) => node.props?.role === "alert")[0] ?? null;
}

function statusOf(view) {
  return all(view.result, (node) => node.props?.role === "status")[0] ?? null;
}

function tabOf(view, name) {
  return all(view.result, (node) => node.type === "button" && node.props.role === "tab" && labelOf(node) === name)[0] ?? null;
}

function previewOf(view) {
  return all(view.result, (node) => node.type === "MarkdownBody")[0] ?? null;
}

async function waitFor(predicate, budgetMs, what) {
  const deadline = Date.now() + budgetMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("switches between Write and Preview and previews attachment images through the proxy resolver", (t) => {
  const openFile = () => {};
  const ui = setup("![shot](/boards/board-1/attachments/att-1)", { onOpenFile: openFile });
  const view = ui.render();
  t.after(() => view.unmount());

  assert.ok(textareaOf(view), "Write mode renders the textarea");
  assert.equal(previewOf(view), null, "Preview is not rendered yet");
  assert.equal(tabOf(view, "Preview").props["aria-selected"], false);

  tabOf(view, "Preview").props.onClick();
  view.flush();

  assert.equal(textareaOf(view), null);
  const preview = previewOf(view);
  assert.ok(preview, "Preview renders MarkdownBody");
  assert.equal(preview.props.keepLineBreaks, true);
  assert.equal(preview.props.cwd, "/project");
  assert.equal(preview.props.onOpenFile, openFile);
  assert.equal(
    preview.props.resolveImageSrc("/boards/board-1/attachments/att-1?download=1#top"),
    "/api/kanban/attachments/board-1/att-1",
  );
  assert.equal(preview.props.resolveImageSrc("https://example.test/shot.png"), undefined);
  assert.deepEqual(preview.props.children, ["![shot](/boards/board-1/attachments/att-1)"]);

  tabOf(view, "Write").props.onClick();
  view.flush();
  assert.ok(textareaOf(view), "Write returns the editor");
});

test("toolbar buttons wrap the selection, insert fallback text and restore the selection", (t) => {
  const ui = setup("hello world");
  const view = ui.render();
  t.after(() => view.unmount());
  const textarea = textareaOf(view);
  let focused = 0;
  let selected = null;
  textarea.props.ref.current = {
    selectionStart: 6,
    selectionEnd: 11,
    focus() {
      focused += 1;
    },
    setSelectionRange(start, end) {
      selected = [start, end];
    },
  };
  let prevented = false;
  const bold = buttonByTitle(view, "Bold");
  bold.props.onMouseDown({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true, "toolbar mouse down keeps textarea focus");
  assert.equal(bold.props["aria-label"], "Bold");
  bold.props.onClick();
  assert.equal(ui.value, "hello **world**");
  assert.equal(focused, 0, "selection is restored after the state update");
  ui.flushFrames();
  assert.equal(focused, 1);
  assert.deepEqual(selected, [8, 13]);

  const fallback = setup("");
  const fallbackView = fallback.render();
  t.after(() => fallbackView.unmount());
  const emptyTextarea = textareaOf(fallbackView);
  emptyTextarea.props.ref.current = {
    selectionStart: 0,
    selectionEnd: 0,
    focus() {},
    setSelectionRange() {},
  };
  buttonByTitle(fallbackView, "Heading").props.onClick();
  assert.equal(fallback.value, "## Heading");
});

test("image upload inserts markdown at the latest value without overwriting typing", async (t) => {
  const ui = setup("Start");
  let resolveUpload;
  ui.setFetch(() => new Promise((resolve) => {
    resolveUpload = () => resolve({
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        attachment: { id: "att-1", boardId: "board-1", contentType: "image/png", size: 3, url: "/boards/board-1/attachments/att-1" },
      }),
    });
  }));
  const view = ui.render();
  t.after(() => view.unmount());
  const file = { name: "shot.png", type: "image/png", size: 3 };
  const input = fileInputOf(view);
  assert.equal(input.props.accept, "image/*");
  assert.equal(input.props.hidden, true);
  input.props.onChange({ target: { files: [file], value: "shot.png" } });
  view.flush();

  assert.match(labelOf(statusOf(view)), /Uploading/);
  assert.equal(buttonByTitle(view, "Attach image").props.disabled, true);

  textareaOf(view).props.onChange({ target: { value: "Start typed" } });
  assert.equal(ui.value, "Start typed");

  resolveUpload();
  await waitFor(() => ui.value.includes("![image]"), 2000, "the uploaded image markdown");
  view.flush();
  assert.equal(ui.value, "Start typed\n![image](/boards/board-1/attachments/att-1)\n");
  assert.equal(ui.fetches.length, 1);
  assert.equal(ui.fetches[0].url, "/api/kanban/attachments?cwd=%2Fproject");
  assert.equal(ui.fetches[0].init.method, "POST");
  assert.equal(ui.fetches[0].init.headers["Content-Type"], "image/png");
  assert.equal(ui.fetches[0].init.body, file);
  assert.equal(statusOf(view), null);
  assert.equal(buttonByTitle(view, "Attach image").props.disabled, false);
});

test("upload failures surface a readable error and leave the value unchanged", async (t) => {
  const ui = setup("Draft");
  ui.setFetch(async () => ({
    ok: false,
    status: 500,
    json: async () => ({ error: "Disk full", code: "internal" }),
  }));
  const view = ui.render();
  t.after(() => view.unmount());
  fileInputOf(view).props.onChange({
    target: { files: [{ name: "shot.png", type: "image/png", size: 3 }], value: "shot.png" },
  });
  view.flush();
  await waitFor(() => {
    view.flush();
    return Boolean(alertOf(view));
  }, 2000, "the upload error alert");
  assert.match(labelOf(alertOf(view)), /Disk full/);
  assert.equal(ui.value, "Draft");
  assert.equal(statusOf(view), null);
  assert.equal(buttonByTitle(view, "Attach image").props.disabled, false);
});

test("non-image and oversize files are refused before any upload request", (t) => {
  for (const [file, expected] of [
    [{ name: "doc.pdf", type: "application/pdf", size: 10 }, /Only PNG, JPEG, WebP, or GIF/],
    [{ name: "huge.png", type: "image/png", size: attachmentHelpers.KANBAN_ATTACHMENT_MAX_BYTES + 1 }, /10 MiB/],
  ]) {
    const ui = setup("Keep");
    const view = ui.render();
    t.after(() => view.unmount());
    fileInputOf(view).props.onChange({ target: { files: [file], value: file.name } });
    view.flush();
    assert.match(labelOf(alertOf(view)), expected);
    assert.equal(ui.fetches.length, 0, "invalid files never reach the upload route");
    assert.equal(ui.value, "Keep");
  }
});

test("Ctrl/Cmd+Enter calls onSubmit while plain Enter leaves it alone", (t) => {
  let submitted = 0;
  const ui = setup("Note", { onSubmit: () => { submitted += 1; } });
  const view = ui.render();
  t.after(() => view.unmount());
  let prevented = 0;
  const key = (overrides) => ({
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    preventDefault() {
      prevented += 1;
    },
    ...overrides,
  });
  textareaOf(view).props.onKeyDown(key({ ctrlKey: true }));
  textareaOf(view).props.onKeyDown(key({ metaKey: true }));
  textareaOf(view).props.onKeyDown(key({}));
  assert.equal(submitted, 2);
  assert.equal(prevented, 2);
});

test("labels, placeholder, rows, aria label and disabled reach the textarea and tabs", (t) => {
  const ui = setup("", {
    placeholder: "Describe the work",
    rows: 4,
    ariaLabel: "Card description",
    disabled: true,
    labels: { write: "Write mode", preview: "Preview mode" },
  });
  const view = ui.render();
  t.after(() => view.unmount());
  const textarea = textareaOf(view);
  assert.equal(textarea.props.placeholder, "Describe the work");
  assert.equal(textarea.props.rows, 4);
  assert.equal(textarea.props["aria-label"], "Card description");
  assert.equal(textarea.props.disabled, true);
  assert.equal(labelOf(tabOf(view, "Write mode")), "Write mode");
  assert.equal(labelOf(tabOf(view, "Preview mode")), "Preview mode");
  assert.equal(buttonByTitle(view, "Attach image").props.disabled, true);
});
