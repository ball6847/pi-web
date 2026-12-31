import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
const { createSideSession } = await jiti.import("./session-fork.ts");
const { allowFileRoot } = await jiti.import("./file-access.ts");

const HIDDEN = "fixture_hidden_tool";
const CALLER = "fixture_caller";
const textOf = (message) => message.content.map((block) => block.text ?? "").join("");
const answer = () => fauxAssistantMessage([fauxText("done")]);
const names = (wrapper) => wrapper.inner.getAllTools().map((tool) => tool.name);

async function writeFixtureFiles(agentDir) {
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await mkdir(join(agentDir, "agents"), { recursive: true });
  await writeFile(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  await writeFile(join(agentDir, "agents", "fixture-child.md"), [
    "---",
    "description: fixture child",
    "tools: read",
    "load_extensions: true",
    "load_skills: false",
    "---",
    "Complete the assigned task.",
  ].join("\n"));
  await writeFile(join(agentDir, "extensions", "fixture.ts"), `export default function (pi) {
  pi.registerTool({
    name: "${HIDDEN}",
    label: "${HIDDEN}",
    description: "fixture tool that piWeb.disabledTools can hide",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "fixture hidden ran" }], details: undefined }),
  });
  pi.registerTool({
    name: "mcp__fixture__probe",
    label: "mcp__fixture__probe",
    description: "MCP-named fixture tool",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "mcp fixture ran" }], details: undefined }),
  });
  pi.registerTool({
    name: "${CALLER}",
    label: "${CALLER}",
    description: "calls the fixture tool through ctx.executeTool, as a codemode script does",
    parameters: { type: "object", properties: {} },
    execute: async (_id, _params, _signal, _onUpdate, ctx) => {
      const outcome = await ctx.executeTool("${HIDDEN}", {});
      const body = outcome.result.content.map((block) => block.text ?? "").join("");
      return { content: [{ type: "text", text: "caller:" + (outcome.isError ? "error" : "ok") + ":" + body }], details: undefined };
    },
  });
}
`);
}

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-web-disabled-tools-")));
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "project");
  const wrappers = new Set();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  await mkdir(cwd);
  allowFileRoot(cwd);
  await writeFixtureFiles(agentDir);
  const faux = fauxProvider({ models: [{ id: "disabled-tools-test" }] });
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
  const writeSettings = (disabledTools) => writeFile(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "faux",
    defaultModel: "disabled-tools-test",
    defaultTools: ["+codemode"],
    retry: { enabled: false },
    compaction: { enabled: false },
    ...(disabledTools !== undefined ? { piWeb: { disabledTools } } : {}),
  }));
  const keep = async (started) => {
    const wrapper = (await started).session;
    wrappers.add(wrapper);
    await wrapper.waitUntilReady();
    return wrapper;
  };
  const start = () => keep(startRpcSession(`__new__${randomUUID()}`, "", cwd, {
    initialModel: { provider: "faux", modelId: "disabled-tools-test" },
  }));
  const reopen = async (wrapper) => {
    const id = wrapper.inner.sessionId;
    const file = wrapper.sessionFile;
    await wrapper.shutdown();
    return keep(startRpcSession(id, file));
  };
  let callNumber = 0;
  const call = async (wrapper, name, args) => {
    const id = `disabled-tools-${++callNumber}`;
    let declared;
    faux.setResponses([
      (context) => {
        declared = getCurrentTools(context.messages).map((tool) => tool.name);
        return fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
      },
      answer(),
    ]);
    await wrapper.inner.prompt("Exercise the tool.");
    const result = wrapper.inner.sessionManager.getEntries().findLast((entry) =>
      entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId === id)?.message;
    assert.ok(result, `missing ${name} result`);
    return { result, declared };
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
    const spawn = async (name, args) => {
      const id = `disabled-tools-child-${++callNumber}`;
      let declared;
      faux.setResponses([
        (context) => {
          declared = getCurrentTools(context.messages).map((tool) => tool.name);
          return fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
        },
        answer(),
      ]);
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
      const result = child.inner.sessionManager.getEntries().findLast((entry) =>
        entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId === id)?.message;
      assert.ok(result, `missing child ${name} result`);
      return { result, declared };
    };
    return { spawn, get child() { return child; } };
  };
  return { agentDir, cwd, dir, faux, writeSettings, start, reopen, keep, call, children };
}

const CODEMODE_SCRIPT = [
  `try { const ran = await tools.${HIDDEN}({}); return JSON.stringify({ ran: true, ranText: JSON.stringify(ran) }); }`,
  "catch (error) { return JSON.stringify({ ran: false, error: String(error) }); }",
].join("\n");

function assertHiddenEverywhere(wrapper) {
  assert.equal(names(wrapper).includes(HIDDEN), false, `getAllTools must not list ${HIDDEN}`);
  assert.equal(names(wrapper).includes(CALLER), true, `${CALLER} stays registered`);
}

async function assertUncallable(f, wrapper) {
  const direct = await f.call(wrapper, HIDDEN, {});
  assert.equal(direct.declared.includes(HIDDEN), false, "the model is never shown the tool");
  assert.equal(direct.result.isError, true, textOf(direct.result));
  assert.match(textOf(direct.result), /not found/i);

  const caller = await f.call(wrapper, CALLER, {});
  assert.equal(caller.result.isError, false, textOf(caller.result));
  assert.match(textOf(caller.result), /caller:error:/);
  assert.match(textOf(caller.result), /not found/i);

  const script = await f.call(wrapper, "codemode", { code: CODEMODE_SCRIPT });
  assert.equal(script.result.isError, false, textOf(script.result));
  const returned = JSON.parse(script.result.content.at(-1).text);
  assert.equal(returned.ran, false, JSON.stringify(returned));
  assert.match(returned.error, new RegExp(HIDDEN));
}

test("a normal session hides the disabled tool at every layer; unlisted, the same calls run it", async (t) => {
  const f = await fixture(t);
  await f.writeSettings([HIDDEN]);
  const wrapper = await f.start();
  assertHiddenEverywhere(wrapper);
  const tools = await wrapper.send({ type: "get_tools" });
  assert.equal(tools.some((tool) => tool.name === HIDDEN), false, "get_tools must not list the disabled tool");
  assert.equal(tools.some((tool) => tool.name === CALLER), true);
  await assertUncallable(f, wrapper);

  await f.writeSettings([]);
  await wrapper.send({ type: "reload" });
  assertHiddenEverywhere(wrapper);

  const control = await f.start();
  assert.equal(names(control).includes(HIDDEN), true, "negative control exposes the tool");
  const controlTools = await control.send({ type: "get_tools" });
  assert.equal(controlTools.some((tool) => tool.name === HIDDEN), true);
  const direct = await f.call(control, HIDDEN, {});
  assert.equal(direct.declared.includes(HIDDEN), true);
  assert.equal(direct.result.isError, false, textOf(direct.result));
  assert.match(textOf(direct.result), /fixture hidden ran/);
  const caller = await f.call(control, CALLER, {});
  assert.match(textOf(caller.result), /caller:ok:fixture hidden ran/);
  const script = await f.call(control, "codemode", { code: CODEMODE_SCRIPT });
  const returned = JSON.parse(script.result.content.at(-1).text);
  assert.equal(returned.ran, true, JSON.stringify(returned));
});

test("a pattern in the list hides matching tools only", async (t) => {
  const f = await fixture(t);
  await f.writeSettings(["fixture_hidden_*"]);
  const wrapper = await f.start();
  assertHiddenEverywhere(wrapper);
  const direct = await f.call(wrapper, HIDDEN, {});
  assert.equal(direct.result.isError, true, textOf(direct.result));
});

test("an mcp__* entry hides MCP-named tools; unlisted, one is registered", async (t) => {
  const f = await fixture(t);
  await f.writeSettings(["mcp__*"]);
  const wrapper = await f.start();
  assert.equal(names(wrapper).includes("mcp__fixture__probe"), false, "MCP-named tool must be excluded");
  assert.equal(names(wrapper).includes(HIDDEN), true);
  await f.writeSettings([]);
  const control = await f.start();
  assert.equal(names(control).includes("mcp__fixture__probe"), true, "negative control registers the MCP-named tool");
});

test("pi-web's own tool names in the list warn as having no effect and stay present", async (t) => {
  const f = await fixture(t);
  await f.writeSettings(["Agent", "kanban", "get_subagent_result", "steer_subagent", "stop_subagent", HIDDEN]);
  const warnings = [];
  const previousWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  let wrapper;
  try {
    wrapper = await f.start();
  } finally {
    console.warn = previousWarn;
  }
  for (const name of ["Agent", "kanban"]) {
    assert.ok(
      warnings.some((warning) => warning.includes("disabledTools") && warning.includes(name) && warning.includes("has no effect")),
      `expected a no-effect warning for ${name}: ${warnings.join(" | ")}`,
    );
    assert.equal(names(wrapper).includes(name), true, `${name} stays registered`);
  }
  for (const name of ["get_subagent_result", "steer_subagent", "stop_subagent"]) {
    assert.equal(names(wrapper).includes(name), true, `${name} stays registered`);
  }
  assertHiddenEverywhere(wrapper);
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  delete process.env.KANBAN_CORE_API_KEY;
  delete process.env.KANBAN_CORE_BASE_URL;
  try {
    const read = await f.call(wrapper, "kanban", { action: "read" });
    assert.equal(read.result.isError, true, textOf(read.result));
    assert.match(textOf(read.result), /kanban refused: kanban-core is not configured/);
    assert.match(textOf(read.result), /KANBAN_CORE_BASE_URL/);
    assert.match(textOf(read.result), /KANBAN_CORE_API_KEY/);
    assert.doesNotMatch(textOf(read.result), /not found/i);
  } finally {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
  }
});

test("a side session hides the disabled tool; unlisted, it keeps it", async (t) => {
  const f = await fixture(t);
  const parentFile = () => {
    const manager = SessionManager.create(f.cwd, join(f.dir, "sessions"));
    const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} } });
    manager.appendMessage({ role: "system", content: "parent prompt", toolsAdded: ["read", HIDDEN].map(tool), timestamp: Date.now() });
    manager.appendMessage({ role: "user", content: "question", timestamp: Date.now() });
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: Date.now() });
    return manager.getSessionFile();
  };

  await f.writeSettings([HIDDEN]);
  const side = createSideSession(parentFile());
  const hidden = await f.keep(startRpcSession(side.sessionId, side.path, undefined));
  assert.equal(names(hidden).includes(HIDDEN), false, "side getAllTools must not list the disabled tool");
  assert.equal(names(hidden).includes("read"), true);

  await f.writeSettings([]);
  const controlSide = createSideSession(parentFile());
  const control = await f.keep(startRpcSession(controlSide.sessionId, controlSide.path, undefined));
  assert.equal(names(control).includes(HIDDEN), true, "negative control side session exposes the tool");
});

test("an Agent-spawned child and its reopened session hide the disabled tool; a child spawned unlisted runs it", async (t) => {
  const f = await fixture(t);
  await f.writeSettings([HIDDEN]);
  const parent = await f.start();
  const children = f.children(parent);

  const spawned = await children.spawn(HIDDEN, {});
  assertHiddenEverywhere(children.child);
  assert.equal(spawned.declared.includes(HIDDEN), false);
  assert.equal(spawned.result.isError, true, textOf(spawned.result));
  assert.match(textOf(spawned.result), /not found/i);

  const reopened = await f.reopen(children.child);
  assertHiddenEverywhere(reopened);
  const direct = await f.call(reopened, HIDDEN, {});
  assert.equal(direct.declared.includes(HIDDEN), false);
  assert.equal(direct.result.isError, true, textOf(direct.result));
  assert.match(textOf(direct.result), /not found/i);

  await f.writeSettings([]);
  const control = await children.spawn(HIDDEN, {});
  assert.equal(names(children.child).includes(HIDDEN), true, "negative control child exposes the tool");
  assert.equal(control.result.isError, false, textOf(control.result));
  assert.match(textOf(control.result), /fixture hidden ran/);
});
