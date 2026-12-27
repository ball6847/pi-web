import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const originalActive = process.env.PI_WEB_ACTIVE;
const originalProbe = process.env.PI_WEB_ACTIVE_PROBE;
const root = await mkdtemp(join(tmpdir(), "pi-web-active-"));
process.env.HOME = root;
process.env.USERPROFILE = root;

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { startRpcSession } = await jiti.import("./rpc-manager.ts");

after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
  if (originalActive === undefined) delete process.env.PI_WEB_ACTIVE;
  else process.env.PI_WEB_ACTIVE = originalActive;
  if (originalProbe === undefined) delete process.env.PI_WEB_ACTIVE_PROBE;
  else process.env.PI_WEB_ACTIVE_PROBE = originalProbe;
  await rm(root, { recursive: true, force: true });
});

async function startWithProbe(t) {
  const agentDir = await mkdtemp(join(root, "agent-"));
  const projectDir = await mkdtemp(join(root, "project-"));
  const probeFile = join(root, `probe-${randomUUID()}.txt`);
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_WEB_ACTIVE_PROBE = probeFile;
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:9",
          apiKey: "dummy",
          api: "openai-completions",
          models: [{ id: "local-model", name: "Local", reasoning: false, contextWindow: 1000, maxTokens: 100 }],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "local", defaultModel: "local-model" }),
  );
  await writeFile(
    join(agentDir, "extensions", "probe.js"),
    `import { writeFileSync } from "node:fs";\nexport default function () { writeFileSync(process.env.PI_WEB_ACTIVE_PROBE, process.env.PI_WEB_ACTIVE ?? "UNSET"); }\n`,
  );
  const { session } = await startRpcSession(`__new__${randomUUID()}`, "", projectDir, {});
  t.after(() => session.shutdown());
  await session.waitUntilReady();
  return readFile(probeFile, "utf8");
}

test("an extension loaded for a session sees PI_WEB_ACTIVE=1 when it was unset", async (t) => {
  delete process.env.PI_WEB_ACTIVE;
  assert.equal(await startWithProbe(t), "1");
  assert.equal(process.env.PI_WEB_ACTIVE, "1");
});

test("a PI_WEB_ACTIVE value set before a session starts is kept", async (t) => {
  process.env.PI_WEB_ACTIVE = "custom";
  assert.equal(await startWithProbe(t), "custom");
  assert.equal(process.env.PI_WEB_ACTIVE, "custom");
});
