import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const testAgentDir = await mkdtemp(join(tmpdir(), "pi-web-agents-route-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");

after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  await rm(testAgentDir, { recursive: true, force: true });
});

test("GET /api/agents validates cwd and returns built-ins plus configured custom agents", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-agents-route-cwd-"));
  const outside = await mkdtemp(join(tmpdir(), "pi-web-agents-route-outside-"));
  allowFileRoot(cwd);
  t.after(async () => {
    await rm(cwd, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  await mkdir(join(testAgentDir, "agents"), { recursive: true });
  await writeFile(join(testAgentDir, "preset.jsonc"), `{
    "presets": {
      "orchestrator": { "instructions": "Hidden instructions." },
      "all": { "tools": ["read", "edit", "write", "bash", "grep", "find", "ls"] },
      "empty": { "tools": [] },
      "bad-tools": { "tools": ["read", 3] },
    },
  }`);
  await writeFile(join(testAgentDir, "agents", "qa.md"), `---
display_name: QA Engineer
description: Reviews tests
tools: read, grep
---
Profile instructions stay hidden.
`);
  await writeFile(join(testAgentDir, "agents", "replace.md"), `---
prompt_mode: replace
tools: read
---
Unsupported replace profile.
`);

  const response = await GET(new Request(`http://localhost/api/agents?cwd=${encodeURIComponent(cwd)}`));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["agents"]);
  assert.deepEqual(
    body.agents.slice(0, 5).map((agent) => agent.id),
    ["builtin:configured", "builtin:none", "builtin:read-only", "builtin:default", "builtin:full"],
  );
  assert.deepEqual(
    body.agents.filter((agent) => agent.kind === "custom").map((agent) => agent.id),
    ["preset:orchestrator", "preset:all", "profile:qa"],
  );
  assert.equal(body.agents.some((agent) => agent.id === "preset:empty"), false);
  assert.equal(body.agents.some((agent) => agent.id === "preset:bad-tools"), false);
  assert.equal(body.agents.some((agent) => agent.id === "profile:replace"), false);
  const qa = body.agents.find((agent) => agent.id === "profile:qa");
  assert.deepEqual(qa, {
    id: "profile:qa",
    name: "qa",
    label: "QA Engineer",
    description: "Reviews tests",
    kind: "custom",
    source: "profile",
    tools: ["read", "grep"],
    hasInstructions: true,
  });
  assert.doesNotMatch(JSON.stringify(body), /Hidden instructions|Profile instructions stay hidden/);

  assert.equal((await GET(new Request("http://localhost/api/agents"))).status, 400);
  assert.equal((await GET(new Request(`http://localhost/api/agents?cwd=${encodeURIComponent(join(cwd, "missing"))}`))).status, 400);
  const denied = await GET(new Request(`http://localhost/api/agents?cwd=${encodeURIComponent(outside)}`));
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "Access denied" });
});
