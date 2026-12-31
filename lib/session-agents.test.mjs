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
  appendClearedSessionAgent,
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
    },
    "martin-fowler": {
      "tools": ["read", "bash", "made-up", "powershell", "read"],
      "instructions": "Preset instructions win over the profile.",
    },
    "all": {
      "tools": ["read", "edit", "write", "bash", "grep", "find", "ls"],
    },
    "empty": {
      "tools": [],
      "instructions": "No tools here.",
    },
    "ext-only": {
      "tools": ["ext:demo"],
    },
    "non-array-tools": {
      "tools": "read",
    },
    "mixed-tools": {
      "tools": ["read", 42],
    },
    "unsupported-model": {
      "instructions": "Ignored model semantics.",
      "model": "ignored/model",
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
await writeFile(join(testAgentDir, "agents", "demo-reviewer.md"), `---
display_name: Demo Reviewer
description: Reviews the demo
---
Demo reviewer instructions.
`);
await writeFile(join(testAgentDir, "agents", "disabled.md"), `---
enabled: false
tools: read
---
Disabled profile.
`);
for (const [name, frontmatter, body] of [
  ["replace", "prompt_mode: replace\ntools: read", "Replace profile."],
  ["skills", "load_skills: true\ntools: read", "Skills profile."],
  ["extensions", "load_extensions: true\ntools: read", "Extensions profile."],
  ["codemode", "codemode: on\ntools: read", "Codemode profile."],
  ["mcp", "mcp: on\ntools: read", "MCP profile."],
  ["model", "model: anthropic/claude\ntools: read", "Model profile."],
  ["thinking", "thinking: high\ntools: read", "Thinking profile."],
  ["empty-tools", "tools: none", "Empty profile."],
  ["extension-only", "tools: ext:demo", "Extension-only profile."],
  ["malformed-tools", "tools:\n  - read\n  - 42", "Malformed tools profile."],
]) {
  await writeFile(join(testAgentDir, "agents", `${name}.md`), `---\n${frontmatter}\n---\n${body}\n`);
}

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

test("lists only startable built-ins, presets and profiles without leaking instructions", () => {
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

  const profiles = agents.filter((agent) => agent.source === "profile");
  assert.deepEqual(profiles.map((agent) => agent.id), ["profile:demo-reviewer", "profile:qa"]);
  const qa = profiles.find((agent) => agent.id === "profile:qa");
  assert.equal(qa.label, "QA Engineer");
  assert.equal(qa.description, "Reviews tests and regressions");
  assert.deepEqual(qa.tools, ["read", "grep"]);
  assert.equal(qa.kind, "custom");
  assert.equal(qa.hasInstructions, true);
  const reviewer = profiles.find((agent) => agent.id === "profile:demo-reviewer");
  assert.equal(reviewer.label, "Demo Reviewer");
  assert.deepEqual(reviewer.tools, ["read", "bash", "edit", "write", "grep", "find", "ls"]);
  assert.equal(reviewer.hasInstructions, true);
  for (const omitted of [
    "preset:empty",
    "preset:ext-only",
    "preset:non-array-tools",
    "preset:mixed-tools",
    "preset:unsupported-model",
    "profile:replace",
    "profile:skills",
    "profile:extensions",
    "profile:codemode",
    "profile:mcp",
    "profile:model",
    "profile:thinking",
    "profile:empty-tools",
    "profile:extension-only",
    "profile:malformed-tools",
    "profile:disabled",
  ]) {
    assert.equal(ids.includes(omitted), false, omitted);
  }
  assert.equal(agents.some((agent) => agent.id === "profile:martin-fowler"), false);
  assert.equal(agents.some((agent) => agent.id.startsWith("profile:explore")), false);

  const serialized = JSON.stringify(agents);
  assert.doesNotMatch(serialized, /Orchestrate\.|Preset instructions win|QA profile instructions|Demo reviewer instructions/);
  assert.equal(Object.values(agents).some((agent) => "instructions" in agent), false);
});

test("resolves strict agent ids and rejects unsupported definitions with a clear error", () => {
  const orchestrator = resolveSessionAgent(testCwd, "preset:orchestrator");
  assert.equal(orchestrator.label, "Orchestrator");
  assert.equal(orchestrator.tools, undefined);
  assert.match(orchestrator.instructions, /Orchestrate\./);

  const martin = resolveSessionAgent(testCwd, "preset:martin-fowler");
  assert.deepEqual(martin.tools, ["read", "bash"]);
  assert.equal(martin.source, "preset");

  const qa = resolveSessionAgent(testCwd, "profile:qa");
  assert.deepEqual(qa.tools, ["read", "grep"]);
  assert.match(qa.instructions, /QA profile instructions/);

  const reviewer = resolveSessionAgent(testCwd, "profile:demo-reviewer");
  assert.equal(reviewer.label, "Demo Reviewer");
  assert.match(reviewer.instructions, /Demo reviewer instructions/);

  const builtin = resolveSessionAgent(testCwd, "builtin:read-only");
  assert.equal(builtin.toolPreset, "read-only");
  assert.deepEqual(builtin.tools, ["read", "grep", "find", "ls"]);
  assert.equal(builtin.instructions, undefined);

  for (const [id, pattern] of [
    ["preset:empty", /cannot be chat-only/],
    ["preset:ext-only", /cannot be chat-only/],
    ["preset:non-array-tools", /tools must be an array of strings/],
    ["preset:mixed-tools", /tools must be an array of strings/],
    ["preset:unsupported-model", /unsupported preset field/],
    ["profile:replace", /prompt_mode replace/],
    ["profile:skills", /skills are not supported/],
    ["profile:extensions", /extensions are not supported/],
    ["profile:codemode", /codemode is not supported/],
    ["profile:mcp", /mcp is not supported/],
    ["profile:model", /model is not supported/],
    ["profile:thinking", /thinking is not supported/],
    ["profile:empty-tools", /cannot be chat-only/],
    ["profile:extension-only", /extensions are not supported/],
    ["profile:malformed-tools", /tools must be strings/],
  ]) {
    assert.throws(() => resolveSessionAgent(testCwd, id), pattern, id);
  }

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

test("reads the newest valid agent entry, honors cleared markers and appends selections", () => {
  const entries = [
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, id: "preset:old", name: "old", source: "preset", instructions: "old" } },
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, id: "preset:bad", name: "bad", source: "other" } },
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, id: "profile:qa", name: "qa", source: "profile", instructions: "new" } },
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 2, id: "preset:future", name: "future", source: "preset" } },
  ];
  const entry = readSessionAgentEntry(entries);
  assert.deepEqual(entry, { version: 1, id: "profile:qa", name: "qa", source: "profile", instructions: "new" });
  assert.deepEqual(sessionAgentStateFromEntry(entry), { id: "profile:qa", name: "qa", kind: "custom", source: "profile" });

  assert.equal(readSessionAgentEntry([
    ...entries,
    { type: "custom", customType: SESSION_AGENT_TYPE, data: { version: 1, cleared: true } },
  ]), undefined);

  const appended = [];
  const manager = { appendCustomEntry(customType, data) { appended.push({ customType, data }); } };
  appendSessionAgent(manager, {
    id: "builtin:read-only",
    name: "read-only",
    source: "builtin",
  });
  appendSessionAgent(manager, {
    id: "preset:orchestrator",
    name: "orchestrator",
    source: "preset",
    instructions: "Do the thing.",
  });
  appendClearedSessionAgent(manager);
  assert.deepEqual(appended, [
    { customType: SESSION_AGENT_TYPE, data: { version: 1, id: "builtin:read-only", name: "read-only", source: "builtin" } },
    { customType: SESSION_AGENT_TYPE, data: { version: 1, id: "preset:orchestrator", name: "orchestrator", source: "preset", instructions: "Do the thing." } },
    { customType: SESSION_AGENT_TYPE, data: { version: 1, cleared: true } },
  ]);
});
