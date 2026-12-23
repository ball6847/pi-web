import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const draftStore = await jiti.import("@/lib/draft-store");

function callbackBody(name, nextName) {
  const start = source.indexOf(`const ${name} = useCallback`);
  const end = source.indexOf(`\n  const ${nextName}`, start);
  assert.notEqual(start, -1, `${name} callback not found`);
  assert.notEqual(end, -1, `${nextName} callback not found after ${name}`);
  return source.slice(start, end);
}

const callbacks = callbackBody("handleSelectSession", "handleNewSession");
const parkedKeyHelper = source.slice(source.indexOf("function parkedNewSessionDraftKey"), source.indexOf("export function AppShell"));

function makeContext(overrides = {}) {
  const context = vm.createContext({
    ...draftStore,
    crypto: globalThis.crypto,
    URLSearchParams,
    window: { location: { pathname: "/", search: "" } },
    router: { replace() {} },
    workspaceKeyOf: (value) => value.projectKey ?? value.cwd,
    useCallback: (callback) => callback,
    noteSessionNavigation() {},
    focusComposerWhenReady() {},
    changeFileWorkspace() {},
    invalidateWorkspaceRestore() {},
    activeNewSessionDraftKeyRef: { current: null },
    activeProjectKeyRef: { current: "/p" },
    branchLeafChangeFnRef: { current: null },
    suppressCwdBumpRef: { current: false },
    isMobile: false,
    activeCwd: "/p",
    newSessionCwd: null,
    newSessionDraftId: "initial",
    selectedSession: null,
    sessionKey: 0,
    activeTopPanel: "agents",
    sessionsWithSelection: [],
    ...overrides,
  });
  for (const [setter] of callbacks.matchAll(/\bset[A-Z]\w*(?=\()/g)) {
    const state = setter[3].toLowerCase() + setter.slice(4);
    context[setter] = (value) => {
      context[state] = typeof value === "function" ? value(context[state]) : value;
    };
  }
  vm.runInContext(stripTypeScriptTypes(`${parkedKeyHelper}\n${callbacks}
    globalThis.pick = handleSelectSession;
  `), context);
  return context;
}

const session = { id: "picked", cwd: "/p", projectKey: "/p" };

test("a session pick closes the open top panel", () => {
  const context = makeContext();
  context.pick(session);
  assert.equal(context.selectedSession, session);
  assert.equal(context.activeTopPanel, null, "the agent switcher closes once the user picked an agent");
});

test("re-picking the session already open closes the panel too", () => {
  const context = makeContext({ selectedSession: session });
  context.pick(session);
  assert.equal(context.activeTopPanel, null, "the early return for the open session still closes the picker");
});

test("a restore leaves the panel as it is", () => {
  const context = makeContext();
  context.pick(session, true);
  assert.equal(context.activeTopPanel, "agents", "URL/tab-memory replay is not a pick");
});


// Outside-close lives in lib/top-panel-dismiss.ts since the upstream split
// (the bar's DOM holds the buttons and the open panel, so "outside" is one
// composedPath check against the bar); lib/top-panel-dismiss.test.mjs covers
// it, including the Debug exception.
