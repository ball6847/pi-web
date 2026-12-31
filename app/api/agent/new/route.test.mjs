import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const testAgentDir = await mkdtemp(join(tmpdir(), "pi-web-agent-new-route-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST } = await jiti.import("./route.ts");

after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  await rm(testAgentDir, { recursive: true, force: true });
});

function request(body) {
  return new Request("http://localhost/api/agent/new", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("POST /api/agent/new rejects invalid, unknown and chat-only custom agents before starting a session", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-agent-new-route-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(testAgentDir, "preset.jsonc"), `{
    "presets": {
      "empty": { "tools": [], "instructions": "Chat only instructions." },
      "bad-tools": { "tools": ["read", 42] },
      "unsupported": { "instructions": "Ignored model.", "model": "x/y" },
    },
  }`);

  for (const [agent, pattern] of [
    ["  ", /agent must be a non-empty string/],
    [42, /agent must be a non-empty string/],
    ["preset:missing", /Unknown agent: preset:missing/],
    ["builtin:missing", /Unknown agent: builtin:missing/],
    ["preset:empty", /cannot be chat-only/],
    ["preset:bad-tools", /tools must be an array of strings/],
    ["preset:unsupported", /unsupported preset field/],
  ]) {
    const response = await POST(request({ cwd, type: "ensure_session", agent }));
    assert.equal(response.status, 400, String(agent));
    assert.match((await response.json()).error, pattern);
  }
  assert.equal(globalThis.__piSessions?.size ?? 0, 0);
});
