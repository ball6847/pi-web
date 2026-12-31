import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
const { createSideSession } = await jiti.import("./session-fork.ts");
const { allowFileRoot } = await jiti.import("./file-access.ts");

const EXT = "disabled-fixture";
const TOOL = "fixture_ext_tool";
const PROVIDER = "fixture-ext-provider";
const MCP_SERVER = "fixture-ext-server";
const textOf = (message) => message.content.map((block) => block.text ?? "").join("");
const answer = () => fauxAssistantMessage([fauxText("done")]);
const toolNames = (wrapper) => wrapper.inner.getAllTools().map((tool) => tool.name);
const counters = () => (globalThis.__fixtureExtCounters ??= { factory: 0, sessionStart: 0 });

function loadedExtensions(wrapper) {
  return wrapper.inner.resourceLoader.getExtensions();
}

function assertExtensionAbsent(wrapper, label) {
  const { extensions, runtime } = loadedExtensions(wrapper);
  assert.equal(extensions.some((item) => item.path.includes(EXT)), false, `${label}: extension must be dropped`);
  assert.equal(toolNames(wrapper).includes(TOOL), false, `${label}: tool must be unregistered`);
  assert.equal(
    extensions.some((item) => item.commands.has("fixturecmd")),
    false,
    `${label}: command must be unregistered`,
  );
  assert.equal(wrapper.inner.modelRuntime.getProvider(PROVIDER), undefined, `${label}: provider must not register`);
  assert.equal(runtime.mcpServers.list().some((server) => server.name === MCP_SERVER), false, `${label}: MCP server must be unregistered`);
}

function assertExtensionPresent(wrapper, label) {
  const { extensions, runtime } = loadedExtensions(wrapper);
  assert.equal(extensions.some((item) => item.path.includes(EXT)), true, `${label}: extension must load`);
  assert.equal(toolNames(wrapper).includes(TOOL), true, `${label}: tool must register`);
  assert.equal(extensions.some((item) => item.commands.has("fixturecmd")), true, `${label}: command must register`);
  assert.ok(wrapper.inner.modelRuntime.getProvider(PROVIDER), `${label}: provider must register`);
  assert.equal(runtime.mcpServers.list().some((server) => server.name === MCP_SERVER), true, `${label}: MCP server must stay registered`);
}

async function writeFixtureFiles(agentDir) {
  await mkdir(join(agentDir, "extensions", EXT), { recursive: true });
  await mkdir(join(agentDir, "agents"), { recursive: true });
  await writeFile(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  await writeFile(join(agentDir, "agents", "fixture-child.md"), [
    "---",
    "description: fixture child",
    "tools: read",
    "load_extensions: true",
    "load_skills: false",
    `extensions: [${EXT}]`,
    "---",
    "Complete the assigned task.",
  ].join("\n"));
  await writeFile(join(agentDir, "extensions", EXT, "index.ts"), `export default function (pi) {
  const counters = (globalThis.__fixtureExtCounters ??= { factory: 0, sessionStart: 0 });
  counters.factory += 1;
  pi.on("session_start", () => { counters.sessionStart += 1; });
  pi.on("before_agent_start", (event) => ({ systemPrompt: event.systemPrompt + "\\nFIXTURE_EXT_MARKER" }));
  pi.registerTool({
    name: "${TOOL}",
    label: "${TOOL}",
    description: "fixture extension tool",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "fixture ext ran" }], details: undefined }),
  });
  pi.registerCommand("fixturecmd", {
    description: "fixture extension command",
    handler: async () => {},
  });
  pi.registerProvider("${PROVIDER}", { baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: "openai-completions",
    models: [{ id: "fixture-ext-model", name: "fixture-ext", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }] });
  pi.registerMcpServer("${MCP_SERVER}", { url: "http://127.0.0.1:9/mcp" });
}
`);
}

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-web-disabled-extensions-")));
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "project");
  const wrappers = new Set();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  await mkdir(cwd);
  allowFileRoot(cwd);
  await writeFixtureFiles(agentDir);
  const faux = fauxProvider({ models: [{ id: "disabled-extensions-test" }] });
  const originalCreate = ModelRuntime.create;
  t.mock.method(ModelRuntime, "create", async (...args) => {
    const runtime = await originalCreate.call(ModelRuntime, { ...args[0], refreshOnCreate: false });
    runtime.registerNativeProvider(faux.provider);
    return runtime;
  });
  t.after(async () => {
    for (const wrapper of wrappers) if (wrapper.isAlive()) await wrapper.shutdown();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const writeSettings = ({ disabledExtensions, disabledTools } = {}) => writeFile(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "faux",
    defaultModel: "disabled-extensions-test",
    retry: { enabled: false },
    compaction: { enabled: false },
    ...((disabledExtensions !== undefined || disabledTools !== undefined)
      ? {
          piWeb: {
            ...(disabledExtensions !== undefined ? { disabledExtensions } : {}),
            ...(disabledTools !== undefined ? { disabledTools } : {}),
          },
        }
      : {}),
  }));
  const keep = async (started) => {
    const wrapper = (await started).session;
    wrappers.add(wrapper);
    await wrapper.waitUntilReady();
    return wrapper;
  };
  const start = () => keep(startRpcSession(`__new__${randomUUID()}`, "", cwd, {
    initialModel: { provider: "faux", modelId: "disabled-extensions-test" },
  }));
  const reopen = async (wrapper) => {
    const id = wrapper.inner.sessionId;
    const file = wrapper.sessionFile;
    await wrapper.shutdown();
    return keep(startRpcSession(id, file));
  };
  let callNumber = 0;
  const promptForMarker = async (wrapper) => {
    let systemPrompt = "";
    faux.setResponses([(context) => {
      systemPrompt = getCurrentSystemPrompt(context.messages);
      return answer();
    }]);
    await wrapper.inner.prompt("Check the prompt.");
    return systemPrompt;
  };
  const callTool = async (wrapper, name, args = {}) => {
    const id = `disabled-extensions-${++callNumber}`;
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }),
      answer(),
    ]);
    await wrapper.inner.prompt("Exercise the tool.");
    const result = wrapper.inner.sessionManager.getEntries().findLast((entry) =>
      entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId === id)?.message;
    assert.ok(result, `missing ${name} result`);
    return result;
  };
  const children = (parent) => {
    let child;
    const byId = new Map();
    const paths = new Map();
    const controller = createSubagentController({
      getSession: (id) => id === parent.inner.sessionId ? parent : byId.get(id),
      registerSession(inner, options) {
        child = new AgentSessionWrapper(inner, options);
        child.start();
        child.beginExtensionBinding();
        wrappers.add(child);
        byId.set(inner.sessionId, child);
        paths.set(inner.sessionId, child.sessionFile);
        return child;
      },
      async reopenSession(id, file) {
        child = await keep(startRpcSession(id, file));
        byId.set(id, child);
        return child;
      },
      resolveSessionPath: async (id) => paths.get(id) ?? null,
      invalidateSessionList() {},
      isBuiltInSubagentsEnabled: () => true,
    });
    const spawn = async () => {
      faux.setResponses([answer()]);
      const execution = await controller.extensionRuntime.start({
        parentContext: parent.inner,
        parentToolCallId: "delegate",
        task: "work",
        description: "work",
        runInBackground: false,
        profile: "fixture-child",
      });
      const completed = await execution.completion;
      assert.equal(completed.status, "completed", completed.error);
      return child;
    };
    return { spawn, get child() { return child; } };
  };
  return { agentDir, cwd, dir, faux, writeSettings, start, reopen, keep, promptForMarker, callTool, children };
}

test("a normal session binds nothing from a disabled extension; unlisted, it binds all of it", async (t) => {
  const f = await fixture(t);
  counters().factory = 0;
  counters().sessionStart = 0;
  await f.writeSettings({ disabledExtensions: [EXT] });
  const wrapper = await f.start();
  assertExtensionAbsent(wrapper, "disabled normal");
  assert.ok(counters().factory >= 1, "the factory still ran once: this is not a sandbox");
  assert.equal(counters().sessionStart, 0, "no handler from the dropped extension may bind");
  assert.equal((await f.promptForMarker(wrapper)).includes("FIXTURE_EXT_MARKER"), false);
  const missing = await f.callTool(wrapper, TOOL);
  assert.equal(missing.isError, true, textOf(missing));
  assert.match(textOf(missing), /not found/i);

  await f.writeSettings({});
  await wrapper.send({ type: "reload" });
  assertExtensionAbsent(wrapper, "reloaded with a cleared list keeps the creation snapshot");

  counters().factory = 0;
  counters().sessionStart = 0;
  const control = await f.start();
  assertExtensionPresent(control, "unlisted control");
  assert.ok(counters().factory >= 1);
  assert.ok(counters().sessionStart >= 1, "the control extension's session_start handler binds");
  assert.equal((await f.promptForMarker(control)).includes("FIXTURE_EXT_MARKER"), true);
  const ran = await f.callTool(control, TOOL);
  assert.equal(ran.isError, false, textOf(ran));
  assert.match(textOf(ran), /fixture ext ran/);
});

test("disabledTools alone leaves the extension loaded and only hides its tool", async (t) => {
  const f = await fixture(t);
  await f.writeSettings({ disabledTools: [TOOL] });
  const wrapper = await f.start();
  const { extensions } = loadedExtensions(wrapper);
  assert.equal(extensions.some((item) => item.path.includes(EXT)), true, "extension stays loaded");
  assert.equal(toolNames(wrapper).includes(TOOL), false, "its tool is hidden");
  assert.equal((await f.promptForMarker(wrapper)).includes("FIXTURE_EXT_MARKER"), true, "its hooks still run");
});

test("reopened and side sessions keep the disabled extension out", async (t) => {
  const f = await fixture(t);
  await f.writeSettings({ disabledExtensions: [EXT] });
  const wrapper = await f.start();
  await f.promptForMarker(wrapper);
  const reopened = await f.reopen(wrapper);
  assertExtensionAbsent(reopened, "reopened");

  const parentFile = () => {
    const manager = SessionManager.create(f.cwd, join(f.dir, "sessions"));
    const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} } });
    manager.appendMessage({ role: "system", content: "parent prompt", toolsAdded: ["read", TOOL].map(tool), timestamp: Date.now() });
    manager.appendMessage({ role: "user", content: "question", timestamp: Date.now() });
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: Date.now() });
    return manager.getSessionFile();
  };
  const side = createSideSession(parentFile());
  const sideWrapper = await f.keep(startRpcSession(side.sessionId, side.path, undefined));
  assertExtensionAbsent(sideWrapper, "side");
});

test("an Agent child selected by extensions: stays disabled, and so does its reopen", async (t) => {
  const f = await fixture(t);
  await f.writeSettings({ disabledExtensions: [EXT] });
  const parent = await f.start();
  const children = f.children(parent);
  const child = await children.spawn();
  assertExtensionAbsent(child, "spawned child whose profile selects the extension");
  const missing = await f.callTool(child, TOOL);
  assert.equal(missing.isError, true, textOf(missing));

  const reopened = await f.reopen(child);
  assertExtensionAbsent(reopened, "reopened child");

  await f.writeSettings({});
  const controlParent = await f.start();
  const controlChildren = f.children(controlParent);
  const control = await controlChildren.spawn();
  assertExtensionPresent(control, "unlisted spawned child");
});

test("protected entries warn and pi-web's own tools stay usable while the fixture drops", async (t) => {
  const f = await fixture(t);
  await f.writeSettings({ disabledExtensions: ["codemode", "pi-web-kanban", "kanban", EXT] });
  const warnings = [];
  const previousWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  let wrapper;
  try {
    wrapper = await f.start();
  } finally {
    console.warn = previousWarn;
  }
  for (const name of ["codemode", "kanban"]) {
    assert.ok(
      warnings.some((warning) => warning.includes("disabledExtensions") && warning.includes(name) && warning.includes("has no effect")),
      `expected a no-effect warning for ${name}: ${warnings.join(" | ")}`,
    );
  }
  assertExtensionAbsent(wrapper, "fixture beside protected entries");
  for (const name of ["Agent", "kanban"]) {
    assert.equal(toolNames(wrapper).includes(name), true, `${name} stays registered`);
  }
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  delete process.env.KANBAN_CORE_API_KEY;
  delete process.env.KANBAN_CORE_BASE_URL;
  try {
    const read = await f.callTool(wrapper, "kanban", { action: "read" });
    assert.equal(read.isError, true, textOf(read));
    assert.match(textOf(read), /kanban refused: kanban-core is not configured/);
    assert.match(textOf(read), /KANBAN_CORE_BASE_URL/);
    assert.match(textOf(read), /KANBAN_CORE_API_KEY/);
    assert.doesNotMatch(textOf(read), /not found/i);
  } finally {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
  }
});
