import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const testAgentDir = await mkdtemp(join(tmpdir(), "pi-web-session-agents-"));
const testCwd = await mkdtemp(join(tmpdir(), "pi-web-session-agents-cwd-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  SESSION_AGENT_TYPE,
  appendSessionAgent,
  listSessionAgents,
  parsePresetJsonc,
  readSessionAgentEntry,
  resolveSessionAgent,
  sessionAgentStateFromEntry,
} = await jiti.import("./session-agents.ts");
const { builtinSessionAgentSummaries } = await jiti.import("./session-agent-shared.ts");

after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  await rm(testAgentDir, { recursive: true, force: true });
  await rm(testCwd, { recursive: true, force: true });
});

const presetSource = `{
  // comments and trailing commas are accepted
  "presets": {
    "orchestrator": {
      "instructions": "Orchestrate. // this is text, not a comment",
      "model": "ignored/model",
      "thinkingLevel": "high",
    },
    "martin-fowler": {
      "tools": ["read", "bash", "made-up", "powershell", "read"],
      "instructions": "Preset instructions win over the profile.",
      "provider": "ignored",
    },
    "all": {
      "tools": ["read", "edit", "write", "bash", "grep", "find", "ls"],
    },
    "empty": {
      "tools": [],
      "instructions": "No tools here.",
    },
  },
}
`;

await mkdir(join(testAgentDir, "agents"), { recursive: true });
await writeFile(join(testAgentDir, "preset.jsonc"), presetSource);
await writeFile(join(testAgentDir, "agents", "martin-fowler.md"), `---
display_name: Profile Martin
description: Shadowed by preset
tools: read
---
Profile instructions must not be used.
`);
await writeFile(join(testAgentDir, "agents", "qa.md"), `---
display_name: QA Engineer
description: Reviews tests and regressions
tools: read, grep, powershell, made-up
---
QA profile instructions.
`);
await writeFile(join(testAgentDir, "agents", "disabled.md"), `---
enabled: false
tools: read
---
Disabled profile.
`);

test("built-in agents cover every tool preset in fixed order", () => {
  const builtins = builtinSessionAgentSummaries();
  assert.deepEqual(
    builtins.map((agent) => [agent.id, agent.label, agent.toolPreset]),
    [
      ["builtin:configured", "From settings", "configured"],
      ["builtin:none", "Chat only", "none"],
      ["builtin:read-only", "Read only", "read-only"],
      ["builtin:default", "Default", "default"],
      ["builtin:full", "Full", "full"],
    ],
  );
  for (const agent of builtins) {
    assert.equal(agent.kind, "builtin");
    assert.equal(agent.source, "builtin");
    assert.equal(agent.hasInstructions, false);
    assert.ok(agent.description.length > 0);
  }
  assert.equal(builtins[0].tools, undefined);
  assert.deepEqual(builtins[1].tools, []);
  assert.deepEqual(builtins[2].tools, ["read", "grep", "find", "ls"]);
  assert.deepEqual(builtins[3].tools, ["read", "bash", "edit", "write"]);
  assert.deepEqual(builtins[4].tools, ["bash", "read", "edit", "write", "grep", "find", "ls"]);
});

test("lists built-ins first, then JSONC presets, then enabled non-builtin profiles without preset duplicates", () => {
  const agents = listSessionAgents(testCwd);
  const ids = agents.map((agent) => agent.id);
  assert.deepEqual(ids.slice(0, 5), [
    "builtin:configured",
    "builtin:none",
    "builtin:read-only",
    "builtin:default",
    "builtin:full",
  ]);

  const presets = agents.filter((agent) => agent.source === "preset");
  assert.deepEqual(presets.map((agent) => agent.id), [
    "preset:orchestrator",
    "preset:martin-fowler",
    "preset:all",
    "preset:empty",
  ]);
  const orchestrator = presets.find((agent) => agent.name === "orchestrator");
  assert.equal(orchestrator.label, "Orchestrator");
  assert.equal(orchestrator.kind, "custom");
  assert.equal(orchestrator.tools, undefined);
  assert.equal(orchestrator.hasInstructions, true);
  assert.equal(orchestrator.description, "Custom agent preset");

  const martin = presets.find((agent) => agent.name === "martin-fowler");
  assert.equal(martin.label, "Martin Fowler");
  assert.deepEqual(martin.tools, ["read", "bash"]);
  assert.equal(martin.hasInstructions, true);

  const all = presets.find((agent) => agent.name === "all");
  assert.deepEqual(all.tools, ["read", "edit", "write", "bash", "grep", "find", "ls"]);
  assert.equal(all.hasInstructions, false);

  const empty = presets.find((agent) => agent.name === "empty");
  assert.deepEqual(empty.tools, []);

  const profiles = agents.filter((agent) => agent.source === "profile");
  assert.deepEqual(profiles.map((agent) => agent.id), ["profile:qa"]);
  assert.equal(profiles[0].label, "QA Engineer");
  assert.equal(profiles[0].description, "Reviews tests and regressions");
  assert.deepEqual(profiles[0].tools, ["read", "grep"]);
  assert.equal(profiles[0].kind, "custom");
  assert.equal(profiles[0].hasInstructions, true);
  assert.equal(agents.some((agent) => agent.id === "profile:martin-fowler"), false);
  assert.equal(agents.some((agent) => agent.id === "profile:disabled"), false);
  assert.equal(agents.some((agent) => agent.id.startsWith("profile:explore")), false);

  const serialized = JSON.stringify(agents);
  assert.doesNotMatch(serialized, /Orchestrate\.|Preset instructions win|QA profile instructions/);
  assert.equal(Object.values(agents).some((agent) => "instructions" in agent), false);
});

test("resolves strict agent ids and keeps absent tools distinct from an empty list", () => {
  const orchestrator = resolveSessionAgent(testCwd, "preset:orchestrator");
  assert.equal(orchestrator.label, "Orchestrator");
  assert.equal(orchestrator.tools, undefined);
  assert.match(orchestrator.instructions, /Orchestrate\./);

  const martin = resolveSessionAgent(testCwd, "preset:martin-fowler");
  assert.deepEqual(martin.tools, ["read", "bash"]);
  assert.equal(martin.source, "preset");

  const empty = resolveSessionAgent(testCwd, "preset:empty");
  assert.deepEqual(empty.tools, []);

  const qa = resolveSessionAgent(testCwd, "profile:qa");
  assert.deepEqual(qa.tools, ["read", "grep"]);
  assert.match(qa.instructions, /QA profile instructions/);

  const builtin = resolveSessionAgent(testCwd, "builtin:read-only");
  assert.equal(builtin.toolPreset, "read-only");
  assert.deepEqual(builtin.tools, ["read", "grep", "find", "ls"]);
  assert.equal(builtin.instructions, undefined);

  for (const invalid of ["", "   ", " builtin:read-only ", "builtin:", "builtin:unknown", "builtin:none:extra", "preset:", "preset:missing", "profile:martin-fowler", "profile:disabled", "profile:missing", "orchestrator", "preset: orchestrator", 42, null]) {
    assert.equal(resolveSessionAgent(testCwd, invalid), undefined, String(invalid));
  }
});

test("malformed preset files yield no preset agents instead of throwing", async () => {
  const invalidDir = await mkdtemp(join(tmpdir(), "pi-web-session-agents-invalid-"));
  try {
    await writeFile(join(invalidDir, "preset.jsonc"), "{ presets: { broken");
    const agents = listSessionAgents(testCwd, { agentDir: invalidDir });
    assert.equal(agents.some((agent) => agent.source === "preset"), false);
    assert.ok(agents.some((agent) => agent.id === "builtin:configured"));
    assert.equal(parsePresetJsonc("{ not json"), undefined);
  } finally {
    await rm(invalidDir, { recursive: true, force: true });
  }
});

test("parses comments and trailing commas without touching string contents", () => {
  const parsed = parsePresetJsonc(`{
    "presets": {
      "demo": {
        "instructions": "keep // this and /* this */ and ,}",
        "tools": ["read",],
      },
    },
  }`);
  assert.equal(parsed.presets.demo.instructions, "keep // this and /* this */ and ,}");
  assert.deepEqual(parsed.presets.demo.tools, ["read"]);
});

test("reads the newest valid agent entry and appends persisted selections", () => {
  const entries = [
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, id: "preset:old", name: "old", source: "preset", instructions: "old" } },
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, id: "preset:bad", name: "bad", source: "other" } },
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, id: "profile:qa", name: "qa", source: "profile", instructions: "new" } },
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 2, id: "preset:future", name: "future", source: "preset" } },
  ];
  const entry = readSessionAgentEntry(entries);
  assert.deepEqual(entry, { version: 1, id: "profile:qa", name: "qa", source: "profile", instructions: "new" });
  assert.deepEqual(sessionAgentStateFromEntry(entry), { id: "profile:qa", name: "qa", kind: "custom", source: "profile" });

  const appended = [];
  appendSessionAgent({ appendCustomEntry(customType, data) { appended.push({ customType, data }); } }, {
    id: "builtin:read-only",
    name: "read-only",
    source: "builtin",
  });
  appendSessionAgent({ appendCustomEntry(customType, data) { appended.push({ customType, data }); } }, {
    id: "preset:orchestrator",
    name: "orchestrator",
    source: "preset",
    instructions: "Do the thing.",
  });
  assert.deepEqual(appended, [
    { customType: SESSION_AGENT_TYPE, data: { version: 1, id: "builtin:read-only", name: "read-only", source: "builtin" } },
    { customType: SESSION_AGENT_TYPE, data: { version: 1, id: "preset:orchestrator", name: "orchestrator", source: "preset", instructions: "Do the thing." } },
  ]);
});
