import assert from "node:assert/strict";
import test from "node:test";
import { renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

const builtinConfigured = {
  id: "builtin:configured",
  name: "configured",
  label: "From settings",
  description: "Follow the tools enabled in settings",
  kind: "builtin",
  source: "builtin",
  toolPreset: "configured",
  hasInstructions: false,
};
const builtinReadOnly = {
  id: "builtin:read-only",
  name: "read-only",
  label: "Read only",
  description: "Read files",
  kind: "builtin",
  source: "builtin",
  toolPreset: "read-only",
  tools: ["read", "grep", "find", "ls"],
  hasInstructions: false,
};
const customOrchestrator = {
  id: "preset:orchestrator",
  name: "orchestrator",
  label: "Orchestrator",
  description: "Custom agent preset",
  kind: "custom",
  source: "preset",
  tools: ["read", "grep"],
  hasInstructions: true,
};

test("a fresh composer applies agent changes after ensure_session and switches custom and built-in both ways", async (t) => {
  const agents = [builtinConfigured, builtinReadOnly, customOrchestrator];
  const setAgentCalls = [];
  let currentAgent = null;
  let promptAgent = null;
  let loadSystemInfo = null;

  const session = await renderSession(t, {
    session: null,
    props: {
      onSystemInfoLoaderChange: (loader) => { if (loader) loadSystemInfo = loader; },
    },
    server: {
      agents,
      newSessionId: "s1",
      commands: {
        set_agent: (command, sid) => {
          setAgentCalls.push({ sid, ...command });
          currentAgent = agents.find((agent) => agent.id === command.agent) ?? null;
          return { sessionId: sid, recreated: false };
        },
        get_state: () => ({
          agent: currentAgent
            ? { id: currentAgent.id, name: currentAgent.name, kind: currentAgent.kind, source: currentAgent.source }
            : null,
          model: null,
          thinkingLevel: "off",
          systemPrompt: currentAgent?.id === "preset:orchestrator" ? "PROMPT CUSTOM" : "PROMPT",
        }),
        get_tools: () => {
          const names = currentAgent?.id === "preset:orchestrator"
            ? ["read", "grep"]
            : currentAgent?.id === "builtin:read-only"
              ? ["read", "grep", "find", "ls"]
              : ["read", "bash"];
          return names.map((name) => ({ name, description: "", active: true }));
        },
        prompt: () => {
          promptAgent = currentAgent?.id ?? null;
          return null;
        },
      },
    },
  });
  await session.step();
  assert.equal(session.hook.result.selectedAgentId, "builtin:configured");
  assert.equal(typeof loadSystemInfo, "function");

  await loadSystemInfo();
  await session.step();
  const createdBodies = session.requests
    .filter((request) => request.url === "/api/agent/new")
    .map((request) => request.command);
  assert.deepEqual(createdBodies, [{ cwd: "/project", type: "ensure_session" }]);
  assert.equal(currentAgent, null);

  await session.hook.result.handleAgentChange("preset:orchestrator");
  await session.step();
  assert.deepEqual(setAgentCalls.at(-1), { sid: "s1", type: "set_agent", agent: "preset:orchestrator" });
  assert.equal(currentAgent.id, "preset:orchestrator");
  assert.equal(session.hook.result.selectedAgentId, "preset:orchestrator");
  assert.equal(session.hook.result.activeAgentLabel, "Orchestrator");
  assert.equal(session.hook.result.toolPreset, "default");

  const sending = session.hook.result.handleSend("hello");
  await session.step();
  await session.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  await sending;
  await session.step();
  assert.equal(promptAgent, "preset:orchestrator");
  assert.equal(session.requests.filter((request) => request.url === "/api/agent/new").length, 1);

  await session.hook.result.handleAgentChange("builtin:read-only");
  await session.step();
  assert.deepEqual(setAgentCalls.at(-1), { sid: "s1", type: "set_agent", agent: "builtin:read-only" });
  assert.equal(currentAgent.id, "builtin:read-only");
  assert.equal(session.hook.result.selectedAgentId, "builtin:read-only");
  assert.equal(session.hook.result.activeAgentLabel, undefined);
  assert.equal(session.hook.result.toolPreset, "read-only");

  await session.hook.result.handleAgentChange("preset:orchestrator");
  await session.step();
  assert.deepEqual(setAgentCalls.at(-1), { sid: "s1", type: "set_agent", agent: "preset:orchestrator" });
  assert.equal(currentAgent.id, "preset:orchestrator");
  assert.equal(session.hook.result.selectedAgentId, "preset:orchestrator");
  assert.equal(session.hook.result.activeAgentLabel, "Orchestrator");
});

const reviewerAgents = [
  builtinConfigured,
  {
    id: "profile:qa",
    name: "qa",
    label: "QA Engineer",
    description: "Reviews tests",
    kind: "custom",
    source: "profile",
    tools: ["read", "grep"],
    hasInstructions: true,
  },
];

test("a cold-reopened session shows its persisted custom agent label and pinned tool state", async (t) => {
  const session = await renderSession(t, {
    session: { id: "cold", cwd: "/project", path: "/cold.jsonl", name: "cold" },
    server: {
      agents: reviewerAgents,
      read: (sid) => sessionRead(sid, { toolNames: ["read", "grep"] }),
      state: () => ({
        running: false,
        state: { agent: { id: "profile:qa", name: "qa", kind: "custom", source: "profile" } },
      }),
    },
  });
  await session.step();
  assert.equal(session.hook.result.selectedAgentId, "profile:qa");
  assert.equal(session.hook.result.activeAgentLabel, "QA Engineer");
  assert.equal(session.hook.result.toolPreset, "default");
});

test("a reconnected stream applies the live agent state read", async (t) => {
  const session = await renderSession(t, {
    session: { id: "reconnect", cwd: "/project", path: "/reconnect.jsonl", name: "reconnect" },
    connect: false,
    server: {
      agents: reviewerAgents,
      read: (sid) => sessionRead(sid),
      state: () => ({ running: false }),
      status: () => ({
        running: true,
        state: { agent: { id: "profile:qa", name: "qa", kind: "custom", source: "profile" }, isStreaming: false },
      }),
    },
  });
  await session.step();
  assert.equal(session.hook.result.selectedAgentId, "builtin:configured");
  await session.emit({ type: "connected", sessionId: "reconnect", isStreaming: false });
  assert.equal(session.hook.result.selectedAgentId, "profile:qa");
  assert.equal(session.hook.result.activeAgentLabel, "QA Engineer");
});
