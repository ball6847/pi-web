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

test("starting with a custom agent persists it, appends instructions and reapplies them on reopen", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-session-agent-start-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const sessions = [];
  t.after(async () => {
    for (const session of sessions) await session.shutdown().catch(() => {});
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
        "tools": ["read", "grep", "not-a-tool"],
        "instructions": "AGENT_PROFILE_DEMO_INSTRUCTION_MARKER",
      },
      "empty": {
        "tools": [],
        "instructions": "CHAT_ONLY_CUSTOM_MARKER",
      },
    },
  }`);

  const { startRpcSession } = await jiti.import("./rpc-manager.ts");
  const { SESSION_AGENT_TYPE } = await jiti.import("./session-agents.ts");
  const { writeUnflushedSession } = await jiti.import("./session-file-write.ts");

  const started = await startRpcSession("__new__agent-profile-demo", "", cwd, { agent: "preset:demo" });
  sessions.push(started.session);
  const state = await started.session.send({ type: "get_state" });
  assert.deepEqual(state.agent, { id: "preset:demo", name: "demo", kind: "custom", source: "preset" });
  assert.match(state.systemPrompt, /AGENT_PROFILE_DEMO_INSTRUCTION_MARKER/);

  const entries = started.session.inner.sessionManager.getEntries();
  const agentEntry = entries.find((entry) => entry.type === "custom" && entry.customType === SESSION_AGENT_TYPE);
  assert.deepEqual(agentEntry.data, {
    version: 1,
    id: "preset:demo",
    name: "demo",
    source: "preset",
    instructions: "AGENT_PROFILE_DEMO_INSTRUCTION_MARKER",
  });
  const active = started.session.inner.getActiveToolNames();
  assert.ok(active.includes("read"));
  assert.ok(active.includes("grep"));
  assert.equal(active.includes("bash"), false);

  const sessionFile = started.session.sessionFile;
  assert.ok(sessionFile, "the session has a file to reopen");
  assert.equal(writeUnflushedSession(started.session.inner.sessionManager, sessionFile), true);
  await started.session.shutdown();

  const reopened = await startRpcSession(started.realSessionId, sessionFile, undefined, {});
  sessions.push(reopened.session);
  const reopenedState = await reopened.session.send({ type: "get_state" });
  assert.deepEqual(reopenedState.agent, { id: "preset:demo", name: "demo", kind: "custom", source: "preset" });
  assert.match(reopenedState.systemPrompt, /AGENT_PROFILE_DEMO_INSTRUCTION_MARKER/);

  const builtin = await startRpcSession("__new__agent-profile-builtin", "", cwd, {
    agent: "builtin:read-only",
    toolNames: ["bash", "write"],
  });
  sessions.push(builtin.session);
  const builtinState = await builtin.session.send({ type: "get_state" });
  assert.deepEqual(builtinState.agent, { id: "builtin:read-only", name: "read-only", kind: "builtin", source: "builtin" });
  const builtinTools = builtin.session.inner.getActiveToolNames();
  assert.ok(builtinTools.includes("read"));
  assert.equal(builtinTools.includes("bash"), false);
  assert.equal(builtinTools.includes("write"), false);

  await assert.rejects(
    () => startRpcSession("__new__agent-profile-chat-only", "", cwd, { agent: "preset:empty" }),
    /cannot be chat-only/,
  );
  await assert.rejects(
    () => startRpcSession("__new__agent-profile-unknown", "", cwd, { agent: "preset:missing" }),
    /Unknown agent/,
  );
});
