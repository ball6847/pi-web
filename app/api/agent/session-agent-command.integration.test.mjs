import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});

test("set_agent replaces and clears a session's persisted agent, instructions and tool pin", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-session-agent-command-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    const { getRpcSession } = await jiti.import("../../../lib/rpc-manager.ts");
    for (const id of commandIds) await getRpcSession(id)?.shutdown().catch(() => {});
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });
  const cwd = join(dir, "project");
  await mkdir(cwd);
  await writeFile(join(dir, "settings.json"), "{}");
  await writeFile(join(dir, "preset.jsonc"), `{
    "presets": {
      "demo": {
        "tools": ["read", "grep"],
        "instructions": "AGENT_PROFILE_DEMO_INSTRUCTION_MARKER",
      },
      "empty": { "tools": [] },
    },
  }`);

  const { startRpcSession } = await jiti.import("../../../lib/rpc-manager.ts");
  const { writeUnflushedSession } = await jiti.import("../../../lib/session-file-write.ts");
  const { POST } = await jiti.import("./[id]/route.ts");
  const commandIds = [];
  const started = await startRpcSession("__new__agent-set-command", "", cwd, {});
  const id = started.realSessionId;
  commandIds.push(id);
  const sessionFile = started.session.sessionFile;
  assert.ok(sessionFile);
  assert.equal(writeUnflushedSession(started.session.inner.sessionManager, sessionFile), true);

  const post = async (sessionId, body) => {
    const response = await POST(
      new Request(`http://localhost/api/agent/${sessionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: sessionId }) },
    );
    return { status: response.status, body: await response.json() };
  };
  const activeToolNames = async (sessionId) => {
    const state = await post(sessionId, { type: "get_tools" });
    assert.equal(state.status, 200);
    return state.body.data.filter((tool) => tool.active).map((tool) => tool.name);
  };

  const custom = await post(id, { type: "set_agent", agent: "preset:demo" });
  assert.equal(custom.status, 200);
  assert.deepEqual(custom.body.data, { sessionId: id, recreated: true });
  let state = await post(id, { type: "get_state" });
  assert.deepEqual(state.body.data.agent, { id: "preset:demo", name: "demo", kind: "custom", source: "preset" });
  assert.match(state.body.data.systemPrompt, /AGENT_PROFILE_DEMO_INSTRUCTION_MARKER/);
  const customTools = await activeToolNames(id);
  assert.ok(customTools.includes("read"));
  assert.ok(customTools.includes("grep"));
  assert.equal(customTools.includes("bash"), false);

  const toolsRefused = await post(id, { type: "set_tools", toolNames: ["bash"] });
  assert.equal(toolsRefused.status, 409);
  assert.match(toolsRefused.body.error, /custom agent/);

  const builtin = await post(id, { type: "set_agent", agent: "builtin:read-only" });
  assert.equal(builtin.status, 200);
  assert.deepEqual(builtin.body.data, { sessionId: id, recreated: true });
  state = await post(id, { type: "get_state" });
  assert.deepEqual(state.body.data.agent, { id: "builtin:read-only", name: "read-only", kind: "builtin", source: "builtin" });
  assert.doesNotMatch(state.body.data.systemPrompt, /AGENT_PROFILE_DEMO_INSTRUCTION_MARKER/);
  const builtinTools = await activeToolNames(id);
  assert.ok(builtinTools.includes("read"));
  assert.ok(builtinTools.includes("grep"));
  assert.equal(builtinTools.includes("bash"), false);
  assert.equal(builtinTools.includes("write"), false);

  const cleared = await post(id, { type: "set_agent", agent: null });
  assert.equal(cleared.status, 200);
  state = await post(id, { type: "get_state" });
  assert.equal(state.body.data.agent, null);
  assert.doesNotMatch(state.body.data.systemPrompt, /AGENT_PROFILE_DEMO_INSTRUCTION_MARKER/);

  const fromBuiltin = await post(id, { type: "set_agent", agent: "preset:demo" });
  assert.equal(fromBuiltin.status, 200);
  state = await post(id, { type: "get_state" });
  assert.deepEqual(state.body.data.agent, { id: "preset:demo", name: "demo", kind: "custom", source: "preset" });
  assert.match(state.body.data.systemPrompt, /AGENT_PROFILE_DEMO_INSTRUCTION_MARKER/);

  const missing = await post(id, { type: "set_agent" });
  assert.equal(missing.status, 400);
  const unsupported = await post(id, { type: "set_agent", agent: "preset:empty" });
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.body.error, /cannot be chat-only/);
  const unknown = await post(id, { type: "set_agent", agent: "preset:missing" });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /Unknown agent/);
});

test("set_agent recreates a transient ensured session with the chosen agent before its first prompt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-session-agent-transient-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const ids = [];
  t.after(async () => {
    const { getRpcSession } = await jiti.import("../../../lib/rpc-manager.ts");
    for (const id of ids) await getRpcSession(id)?.shutdown().catch(() => {});
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });
  const cwd = join(dir, "project");
  await mkdir(cwd);
  await writeFile(join(dir, "settings.json"), "{}");
  await writeFile(join(dir, "preset.jsonc"), `{
    "presets": {
      "demo": {
        "tools": ["read", "grep"],
        "instructions": "TRANSIENT_AGENT_INSTRUCTION_MARKER",
      },
    },
  }`);

  const { POST: NewPost } = await jiti.import("./new/route.ts");
  const { POST } = await jiti.import("./[id]/route.ts");
  const post = async (route, sessionId, body) => {
    const response = await route(
      new Request(`http://localhost/api/agent/${sessionId ?? "new"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      sessionId ? { params: Promise.resolve({ id: sessionId }) } : undefined,
    );
    return { status: response.status, body: await response.json() };
  };

  const created = await post(NewPost, null, { cwd, type: "ensure_session" });
  assert.equal(created.status, 200);
  const firstId = created.body.sessionId;
  ids.push(firstId);

  const changed = await post(POST, firstId, { type: "set_agent", agent: "preset:demo" });
  assert.equal(changed.status, 200);
  const secondId = changed.body.data.sessionId;
  assert.notEqual(secondId, firstId);
  assert.equal(changed.body.data.recreated, true);
  ids.push(secondId);

  const state = await post(POST, secondId, { type: "get_state" });
  assert.deepEqual(state.body.data.agent, { id: "preset:demo", name: "demo", kind: "custom", source: "preset" });
  assert.match(state.body.data.systemPrompt, /TRANSIENT_AGENT_INSTRUCTION_MARKER/);
  const tools = await post(POST, secondId, { type: "get_tools" });
  const active = tools.body.data.filter((tool) => tool.active).map((tool) => tool.name);
  assert.ok(active.includes("read"));
  assert.ok(active.includes("grep"));
  assert.equal(active.includes("bash"), false);
});
