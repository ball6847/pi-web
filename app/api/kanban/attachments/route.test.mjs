import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const route = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { KANBAN_ATTACHMENT_MAX_BYTES } = await jiti.import("../../../../lib/kanban-attachments.ts");

const API_KEY = "secret-token";
const REMOTE = "git@example.test:owner/repo.git";
const BOARD_ID = "board-1";
const TRUSTED = { host: "localhost" };
const UNTRUSTED = { host: "evil.example" };
const NO_REMOTE_ERROR = "No git remote found for this project. kanban-core identifies boards by git remote URL; add a remote and retry.";
const ATTACHMENT = {
  id: "att-1",
  boardId: BOARD_ID,
  contentType: "image/png",
  size: 4,
  url: `/boards/${BOARD_ID}/attachments/att-1`,
};

function parseBody(raw) {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function startServer(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBuffer = Buffer.concat(chunks);
    const rawBody = rawBuffer.toString("utf8");
    const request = {
      method: req.method,
      path: req.url,
      headers: req.headers,
      rawBuffer,
      rawBody,
      body: parseBody(rawBody),
    };
    requests.push(request);
    const reply = await respond(request);
    res.setHeader("connection", "close");
    res.writeHead(reply?.status ?? 200, reply?.headers ?? { "content-type": "application/json" });
    res.end(JSON.stringify(reply?.body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

function resetGlobalState() {
  globalThis.__piSessionListCache = undefined;
  globalThis.__piSessionListPromise = undefined;
  globalThis.__piSessionListPromiseGeneration = undefined;
  globalThis.__piSessionListGeneration = 0;
  globalThis.__piSessionPathCache = undefined;
  globalThis.__piPathToSessionIdCache = undefined;
  globalThis.__piAllowedRootsCache = undefined;
  globalThis.__piAdditionalAllowedRoots = undefined;
  globalThis.__piProjectCache = undefined;
  globalThis.__piProjectRefresh = undefined;
}

async function fixture(t, { env = true, git = true, respond } = {}) {
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-attachments-route-")));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(project);
  if (git) {
    execFileSync("git", ["init", "-q", project]);
    execFileSync("git", ["-C", project, "remote", "add", "origin", REMOTE]);
  }
  resetGlobalState();
  process.env.PI_CODING_AGENT_DIR = agentDir;
  allowFileRoot(project);

  const { baseUrl, requests } = await startServer(t, respond ?? ((request) => {
    if (request.method === "POST" && request.path === "/projects/resolve") {
      return { status: 200, body: { ok: true, boardId: BOARD_ID } };
    }
    if (request.method === "POST" && request.path === `/boards/${BOARD_ID}/attachments`) {
      return { status: 201, body: { ok: true, attachment: ATTACHMENT } };
    }
    return { status: 500, body: { ok: false, code: "internal", error: `unexpected ${request.method} ${request.path}` } };
  }));
  if (env) {
    process.env.KANBAN_CORE_API_KEY = API_KEY;
    process.env.KANBAN_CORE_BASE_URL = baseUrl;
  } else {
    delete process.env.KANBAN_CORE_API_KEY;
    delete process.env.KANBAN_CORE_BASE_URL;
  }

  t.after(() => {
    resetGlobalState();
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, project, agentDir, requests };
}

async function upload(project, bytes, contentType = "image/png", headers = TRUSTED) {
  const response = await route.POST(new Request(
    `http://localhost/api/kanban/attachments?cwd=${encodeURIComponent(project)}`,
    {
      method: "POST",
      headers: { ...headers, ...(contentType ? { "Content-Type": contentType } : {}) },
      body: bytes,
    },
  ));
  return { status: response.status, body: await response.json() };
}

test("POST uploads raw image bytes through the project's board and returns the attachment", async (t) => {
  const f = await fixture(t);
  const bytes = new Uint8Array([137, 80, 78, 71]);

  const result = await upload(f.project, bytes, "image/png; charset=binary");

  assert.equal(result.status, 201);
  assert.deepEqual(result.body, { ok: true, attachment: ATTACHMENT });
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["POST", `/boards/${BOARD_ID}/attachments`],
  ]);
  const coreUpload = f.requests[1];
  assert.equal(coreUpload.headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(coreUpload.headers["content-type"], "image/png");
  assert.deepEqual([...coreUpload.rawBuffer], [...bytes]);
});

test("POST validates the request gate, content type, cwd and size before calling kanban-core", async (t) => {
  const f = await fixture(t);
  const bytes = new Uint8Array([1, 2, 3]);

  const denied = await upload(f.project, bytes, "image/png", UNTRUSTED);
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.body, { error: "Untrusted API request", code: "request-denied" });

  for (const contentType of ["application/json", "image/svg+xml", ""]) {
    const wrongType = await upload(f.project, bytes, contentType);
    assert.equal(wrongType.status, 415, contentType || "missing");
    assert.equal(wrongType.body.code, "content-type", contentType || "missing");
  }

  const missingCwd = await route.POST(new Request("http://localhost/api/kanban/attachments", {
    method: "POST",
    headers: { ...TRUSTED, "Content-Type": "image/png" },
    body: bytes,
  }));
  assert.equal(missingCwd.status, 400);
  assert.equal((await missingCwd.json()).code, "cwd-invalid");

  const foreign = await upload(f.root, bytes);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.code, "cwd-denied");

  const oversized = await upload(f.project, new Uint8Array(KANBAN_ATTACHMENT_MAX_BYTES + 1));
  assert.equal(oversized.status, 413);
  assert.deepEqual(oversized.body, { error: "Image must be 10 MiB or smaller", code: "payload-too-large" });
  assert.equal(f.requests.length, 0);
});

test("POST reports missing config and an unbound project before calling kanban-core", async (t) => {
  const noConfig = await fixture(t, { env: false });
  const unconfigured = await upload(noConfig.project, new Uint8Array([1]));
  assert.equal(unconfigured.status, 400);
  assert.equal(unconfigured.body.code, "refused");
  assert.match(unconfigured.body.error, /KANBAN_CORE_BASE_URL/);
  assert.match(unconfigured.body.error, /KANBAN_CORE_API_KEY/);
  assert.equal(noConfig.requests.length, 0);

  const noRemote = await fixture(t, {
    git: false,
    respond: () => ({ status: 200, body: { ok: true, boardId: BOARD_ID } }),
  });
  const unbound = await upload(noRemote.project, new Uint8Array([1]));
  assert.equal(unbound.status, 400);
  assert.deepEqual(unbound.body, { error: NO_REMOTE_ERROR, code: "refused" });
  assert.equal(noRemote.requests.length, 0);
});

test("POST maps kanban-core upload failures like the board route and redacts the api key", async (t) => {
  let reply = { status: 401, body: { ok: false, code: "unauthorized", error: "Missing or invalid bearer token." } };
  const f = await fixture(t, {
    respond: (request) => request.path === "/projects/resolve"
      ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
      : reply,
  });

  const unauthorized = await upload(f.project, new Uint8Array([1]));
  assert.equal(unauthorized.status, 400);
  assert.deepEqual(unauthorized.body, { error: "Missing or invalid bearer token.", code: "refused" });

  reply = { status: 423, body: { ok: false, code: "locked", error: "Another process is writing the kanban board." } };
  const locked = await upload(f.project, new Uint8Array([1]));
  assert.equal(locked.status, 423);
  assert.deepEqual(locked.body, { error: "Another process is writing the kanban board.", code: "locked" });

  reply = { status: 500, body: { ok: false, code: "internal", error: `failed with ${API_KEY}` } };
  const internal = await upload(f.project, new Uint8Array([1]));
  assert.equal(internal.status, 500);
  assert.deepEqual(internal.body, { error: "failed with [redacted]", code: "internal" });
  assert.equal(JSON.stringify(internal.body).includes(API_KEY), false);
});
