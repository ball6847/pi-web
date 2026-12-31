import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useAgentSession } = await jiti.import("./useAgentSession.ts");
const { getPreferredCustomAgent } = await jiti.import("@/lib/session-agent-preference.ts");

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };

test("fresh composer agent selection saves the custom preference and sends agent without toolNames", async (t) => {
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedFetch = globalThis.fetch;
  const savedEventSource = globalThis.EventSource;
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.window = Object.assign(new EventTarget(), { localStorage: storage });
  const sources = [];
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = 2; }
    emit(event) {
      this.readyState = 1;
      this.onmessage?.({ data: JSON.stringify(event) });
    }
  };
  const newSessionBodies = [];
  globalThis.fetch = async (url, init = {}) => {
    const command = init.body ? JSON.parse(init.body) : null;
    if (url.startsWith("/api/agents")) {
      return json({
        agents: [
          { id: "builtin:configured", name: "configured", label: "From settings", description: "Follow settings", kind: "builtin", source: "builtin", toolPreset: "configured", hasInstructions: false },
          { id: "builtin:read-only", name: "read-only", label: "Read only", description: "Read files", kind: "builtin", source: "builtin", toolPreset: "read-only", tools: ["read", "grep", "find", "ls"], hasInstructions: false },
          { id: "preset:orchestrator", name: "orchestrator", label: "Orchestrator", description: "Custom agent preset", kind: "custom", source: "preset", hasInstructions: true },
        ],
      });
    }
    if (url.startsWith("/api/models")) return json({ models: {}, modelList: [] });
    if (url === "/api/agent/new") {
      newSessionBodies.push(command);
      return json({ sessionId: "s1" });
    }
    if (url.startsWith("/api/sessions/s1")) {
      return json({
        sessionId: "s1", filePath: "/s1.jsonl", leafId: null, tree: [], treeFormat: "summary",
        context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, turnsBefore: 0, thinkingLevel: "off", model: null },
      });
    }
    if (url === "/api/agent/s1" && command) return json({ success: true, data: null });
    if (url === "/api/agent/s1") return json({ running: false });
    return json({});
  };
  const hook = renderHook(useAgentSession, {
    session: null,
    newSessionCwd: "/project",
    newSessionDraftKey: "new:draft",
    t: (key) => key,
  });
  t.after(() => {
    hook.unmount();
    for (const source of sources) source.close();
    globalThis.fetch = savedFetch;
    globalThis.EventSource = savedEventSource;
    if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow;
    if (savedDocument === undefined) delete globalThis.document; else globalThis.document = savedDocument;
  });
  await settle();
  hook.flush();
  assert.equal(hook.result.selectedAgentId, "builtin:configured");

  await hook.result.handleAgentChange("preset:orchestrator");
  await settle();
  hook.flush();
  assert.equal(hook.result.selectedAgentId, "preset:orchestrator");
  assert.equal(hook.result.activeAgentLabel, "Orchestrator");
  assert.equal(getPreferredCustomAgent("/project", storage), "preset:orchestrator");

  const sending = hook.result.handleSend("hello");
  await settle();
  assert.deepEqual(newSessionBodies, [{ cwd: "/project", type: "ensure_session", agent: "preset:orchestrator" }]);
  sources.at(-1)?.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  await sending;
  await settle();

  const fresh = renderHook(useAgentSession, {
    session: null,
    newSessionCwd: "/project",
    newSessionDraftKey: "new:draft-2",
    t: (key) => key,
  });
  await settle();
  fresh.flush();
  assert.equal(fresh.result.selectedAgentId, "preset:orchestrator");
  await fresh.result.handleAgentChange("builtin:read-only");
  await settle();
  fresh.flush();
  assert.equal(fresh.result.selectedAgentId, "builtin:read-only");
  assert.equal(getPreferredCustomAgent("/project", storage), null);
  fresh.unmount();
});

test("keeps a saved custom agent preference through agent-list failures and clears it only after a successful list omits it", async (t) => {
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedFetch = globalThis.fetch;
  const savedEventSource = globalThis.EventSource;
  const values = new Map([["pi-web:session-agent-by-project", JSON.stringify({ "/project": "preset:orchestrator" })]]);
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.window = Object.assign(new EventTarget(), { localStorage: storage });
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; }
    close() { this.readyState = 2; }
  };
  let agentsReply = json({ error: "unavailable" }, 503);
  globalThis.fetch = async (url) => {
    if (url.startsWith("/api/agents")) return agentsReply;
    if (url.startsWith("/api/models")) return json({ models: {}, modelList: [] });
    return json({});
  };
  const hooks = [];
  t.after(() => {
    for (const hook of hooks) hook.unmount();
    globalThis.fetch = savedFetch;
    globalThis.EventSource = savedEventSource;
    if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow;
    if (savedDocument === undefined) delete globalThis.document; else globalThis.document = savedDocument;
  });

  const offline = renderHook(useAgentSession, {
    session: null,
    newSessionCwd: "/project",
    newSessionDraftKey: "new:draft-offline",
    t: (key) => key,
  });
  hooks.push(offline);
  await settle();
  offline.flush();
  assert.equal(getPreferredCustomAgent("/project", storage), "preset:orchestrator");
  assert.equal(offline.result.selectedAgentId, "preset:orchestrator");
  offline.unmount();

  agentsReply = json({
    agents: [
      { id: "builtin:configured", name: "configured", label: "From settings", description: "Follow settings", kind: "builtin", source: "builtin", toolPreset: "configured", hasInstructions: false },
    ],
  });
  const online = renderHook(useAgentSession, {
    session: null,
    newSessionCwd: "/project",
    newSessionDraftKey: "new:draft-online",
    t: (key) => key,
  });
  hooks.push(online);
  await settle();
  online.flush();
  assert.equal(getPreferredCustomAgent("/project", storage), null);
  assert.equal(online.result.selectedAgentId, "builtin:configured");
});
