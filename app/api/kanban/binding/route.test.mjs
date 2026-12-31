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

const API_KEY = "secret-token";
const REMOTE = "git@example.test:owner/repo.git";
const TRUSTED = { host: "localhost" };
const UNTRUSTED = { host: "evil.example" };
const BOARDS = [
  { boardId: "board-1", cardPrefix: "PIW", revision: 3 },
  { boardId: "board-2", cardPrefix: "OPS", revision: 7 },
];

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
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const request = {
      method: req.method,
      path: req.url,
      headers: req.headers,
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

function coreResponder(overrides = {}) {
  return (request) => {
    if (request.method === "GET" && request.path === "/boards") {
      return { status: overrides.boardsStatus ?? 200, body: overrides.boards ?? { ok: true, boards: BOARDS } };
    }
    if (request.method === "POST" && request.path === "/projects/resolve") {
      return { status: 200, body: overrides.resolve ?? { ok: true, boardId: "board-auto" } };
    }
    return { status: 500, body: { ok: false, code: "internal", error: `unexpected ${request.method} ${request.path}` } };
  };
}

async function fixture(t, { env = true, git = true, respond = coreResponder() } = {}) {
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-binding-route-")));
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

  const { baseUrl, requests } = await startServer(t, respond);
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
  return { root, agentDir, project, requests, bindingsFile: join(agentDir, "kanban-bindings.json") };
}

async function getBinding(project, headers = TRUSTED) {
  const response = await route.GET(new Request(`http://localhost/api/kanban/binding?cwd=${encodeURIComponent(project)}`, { headers }));
  return { status: response.status, body: await response.json() };
}

async function putBinding(body, headers = { ...TRUSTED, "Content-Type": "application/json" }) {
  const response = await route.PUT(new Request("http://localhost/api/kanban/binding", {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

test("GET reports an unbound git project's automatic resolution and lists boards", async (t) => {
  const f = await fixture(t);
  const result = await getBinding(f.project);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    ok: true,
    binding: {
      boardId: null,
      source: "auto",
      resolvedBoardId: "board-auto",
      resolvedRemoteUrl: REMOTE,
      resolvedSource: "git",
    },
    boards: BOARDS,
  });
  assert.deepEqual(f.requests.map((request) => `${request.method} ${request.path}`), [
    "POST /projects/resolve",
    "GET /boards",
  ]);
  assert.equal(f.requests[0].headers.authorization, `Bearer ${API_KEY}`);

  const denied = await getBinding(f.project, UNTRUSTED);
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.body, { error: "Untrusted API request", code: "request-denied" });
  assert.equal(f.requests.length, 2);
});

test("GET reports none for an unbound non-git path without calling kanban-core", async (t) => {
  const f = await fixture(t, { git: false });
  const result = await getBinding(f.project);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    ok: true,
    binding: { boardId: null, source: "auto", resolvedSource: "none" },
    boards: BOARDS,
  });
  assert.equal(f.requests.some((request) => request.path === "/projects/resolve"), false);
});

test("GET reports git resolution when an ancestor binding is shadowed by a nested repo remote", async (t) => {
  const f = await fixture(t);
  const nested = join(f.project, "nested");
  fs.mkdirSync(nested);
  execFileSync("git", ["init", "-q", nested]);
  execFileSync("git", ["-C", nested, "remote", "add", "origin", REMOTE]);
  allowFileRoot(nested);
  fs.writeFileSync(f.bindingsFile, JSON.stringify({ version: 1, projects: { [f.project]: { boardId: "board-1" } } }));
  f.requests.length = 0;

  const result = await getBinding(nested);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    ok: true,
    binding: {
      boardId: null,
      source: "auto",
      resolvedBoardId: "board-auto",
      resolvedRemoteUrl: REMOTE,
      resolvedSource: "git",
    },
    boards: BOARDS,
  });
  assert.deepEqual(f.requests.map((request) => `${request.method} ${request.path}`), [
    "POST /projects/resolve",
    "GET /boards",
  ]);
});

test("GET reports a bound board for an ancestor binding when the nested path has no git remote", async (t) => {
  const f = await fixture(t, { git: false });
  const nested = join(f.project, "nested");
  fs.mkdirSync(nested);
  allowFileRoot(nested);
  fs.writeFileSync(f.bindingsFile, JSON.stringify({ version: 1, projects: { [f.project]: { boardId: "board-1" } } }));
  f.requests.length = 0;

  const result = await getBinding(nested);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    ok: true,
    binding: { boardId: "board-1", source: "bound", resolvedBoardId: "board-1", resolvedSource: "bound" },
    boards: BOARDS,
  });
  assert.deepEqual(f.requests.map((request) => `${request.method} ${request.path}`), ["GET /boards"]);
});

test("PUT sets and clears a binding on disk and GET follows it", async (t) => {
  const f = await fixture(t);

  const set = await putBinding({ cwd: f.project, boardId: "  board-1 " });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body, {
    ok: true,
    binding: { boardId: "board-1", source: "bound", resolvedBoardId: "board-1", resolvedSource: "bound" },
    boards: BOARDS,
  });
  assert.equal(fs.statSync(f.bindingsFile).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.bindingsFile, "utf8")), {
    version: 1,
    projects: { [f.project]: { boardId: "board-1" } },
  });
  assert.equal(f.requests.some((request) => request.path === "/projects/resolve"), false, "a bound read never resolves a git remote");

  const read = await getBinding(f.project);
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.binding, {
    boardId: "board-1",
    source: "bound",
    resolvedBoardId: "board-1",
    resolvedSource: "bound",
  });

  const cleared = await putBinding({ cwd: f.project, boardId: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.binding, {
    boardId: null,
    source: "auto",
    resolvedBoardId: "board-auto",
    resolvedRemoteUrl: REMOTE,
    resolvedSource: "git",
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(f.bindingsFile, "utf8")), { version: 1, projects: {} });
});

test("PUT validates the request, cwd and boardId before writing", async (t) => {
  const f = await fixture(t);
  const untrusted = await putBinding({ cwd: f.project, boardId: "board-1" }, UNTRUSTED);
  assert.equal(untrusted.status, 403);
  assert.equal(untrusted.body.code, "request-denied");

  const wrongType = await putBinding({ cwd: f.project, boardId: "board-1" }, { ...TRUSTED, "Content-Type": "text/plain" });
  assert.equal(wrongType.status, 415);
  assert.equal(wrongType.body.code, "content-type");

  const badJson = await putBinding("not json");
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, "invalid-request");

  const notAnObject = await putBinding("[1]");
  assert.equal(notAnObject.status, 400);
  assert.equal(notAnObject.body.code, "invalid-request");

  for (const boardId of ["", "   ", 12, undefined, {}]) {
    const invalid = await putBinding({ cwd: f.project, boardId });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "invalid-request");
  }

  const missingCwd = await putBinding({ boardId: "board-1" });
  assert.equal(missingCwd.status, 400);
  assert.equal(missingCwd.body.code, "cwd-invalid");

  const outside = await putBinding({ cwd: f.root, boardId: "board-1" });
  assert.equal(outside.status, 403);
  assert.equal(outside.body.code, "cwd-denied");

  assert.equal(fs.existsSync(f.bindingsFile), false);
  assert.equal(f.requests.length, 0);
});

test("binding routes still read and manage the local file when kanban-core is unconfigured", async (t) => {
  const f = await fixture(t, { env: false });
  const initial = await getBinding(f.project);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.ok, true);
  assert.deepEqual(initial.body.binding, {
    boardId: null,
    source: "auto",
    resolvedRemoteUrl: REMOTE,
    resolvedSource: "git",
  });
  assert.match(initial.body.boardsError, /KANBAN_CORE_BASE_URL/);
  assert.match(initial.body.boardsError, /KANBAN_CORE_API_KEY/);
  assert.equal("boards" in initial.body, false);

  const set = await putBinding({ cwd: f.project, boardId: "board-1" });
  assert.equal(set.status, 200);
  assert.equal(set.body.binding.source, "bound");
  assert.equal(set.body.binding.boardId, "board-1");
  assert.match(set.body.boardsError, /KANBAN_CORE_BASE_URL/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.bindingsFile, "utf8")).projects, {
    [f.project]: { boardId: "board-1" },
  });

  const cleared = await putBinding({ cwd: f.project, boardId: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.binding.source, "auto");
  assert.equal(cleared.body.binding.boardId, null);
  assert.equal(f.requests.length, 0);
});

test("a corrupt bindings file is refused naming the file and left untouched", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(f.bindingsFile, "{bad json");
  for (const result of [await getBinding(f.project), await putBinding({ cwd: f.project, boardId: "board-1" })]) {
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "refused");
    assert.ok(result.body.error.includes(f.bindingsFile), "the refusal names the file");
  }
  assert.equal(fs.readFileSync(f.bindingsFile, "utf8"), "{bad json");
});

test("listBoards failure keeps the binding readable and reports boardsError", async (t) => {
  const f = await fixture(t, {
    respond: coreResponder({
      boardsStatus: 500,
      boards: { ok: false, code: "refused", error: "boards unavailable" },
    }),
  });
  const result = await getBinding(f.project);
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.binding.source, "auto");
  assert.equal(result.body.boardsError, "boards unavailable");
  assert.equal("boards" in result.body, false);
});

test("PUT on a linked worktree keys the binding by the main repo root shared by both routes", async (t) => {
  const f = await fixture(t);
  execFileSync("git", ["-C", f.project, "config", "user.email", "test@example.test"]);
  execFileSync("git", ["-C", f.project, "config", "user.name", "Test"]);
  fs.writeFileSync(join(f.project, "file.txt"), "x");
  execFileSync("git", ["-C", f.project, "add", "file.txt"]);
  execFileSync("git", ["-C", f.project, "commit", "-q", "-m", "init"]);
  const worktreesBase = join(f.root, "project-worktrees");
  const worktree = join(worktreesBase, "feature");
  fs.mkdirSync(worktreesBase);
  execFileSync("git", ["-C", f.project, "worktree", "add", "-q", "-b", "feature", worktree]);
  allowFileRoot(worktree);

  const set = await putBinding({ cwd: worktree, boardId: "board-2" });
  assert.equal(set.status, 200);
  assert.equal(set.body.binding.source, "bound");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.bindingsFile, "utf8")).projects), [f.project]);

  const fromMain = await getBinding(f.project);
  assert.equal(fromMain.body.binding.boardId, "board-2");
  assert.equal(fromMain.body.binding.source, "bound");

  const fromWorktree = await getBinding(worktree);
  assert.equal(fromWorktree.body.binding.boardId, "board-2");
  assert.equal(fromWorktree.body.binding.source, "bound");

  const cleared = await putBinding({ cwd: f.project, boardId: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.binding.source, "auto");
  const afterClear = await getBinding(worktree);
  assert.equal(afterClear.body.binding.source, "auto");
});
