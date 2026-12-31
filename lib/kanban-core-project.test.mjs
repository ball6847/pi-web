import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { createKanbanCoreClient } = await jiti.import("./kanban-core-client.ts");
const { readGitRemoteUrl, createKanbanCoreProjectResolver } = await jiti.import("./kanban-core-project.ts");

const API_KEY = "secret-token";
const REMOTE = "git@example.test:owner/repo.git";
const NO_REMOTE_ERROR = "No git remote found for this project. kanban-core identifies boards by git remote URL; add a remote and retry.";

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
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { baseUrl, requests };
}

function assertBearer(requests) {
  for (const request of requests) {
    assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
  }
}

function fixedGit(remoteUrl) {
  return async () => remoteUrl;
}

test("readGitRemoteUrl prefers the trimmed origin URL", async () => {
  const calls = [];
  const url = await readGitRemoteUrl("/repo", async (cwd, args) => {
    calls.push([cwd, ...args]);
    return "  git@example.test:owner/repo.git\n";
  });
  assert.equal(url, REMOTE);
  assert.deepEqual(calls, [["/repo", "remote", "get-url", "origin"]]);
});

test("readGitRemoteUrl falls back to the first listed remote when origin is missing", async () => {
  const calls = [];
  const url = await readGitRemoteUrl("/repo", async (cwd, args) => {
    const command = args.join(" ");
    calls.push(command);
    if (command === "remote get-url origin") throw new Error("No such remote 'origin'");
    if (command === "remote") return "\n upstream \nsecond\n";
    if (command === "remote get-url upstream") return "  https://example.test/owner/repo.git \n";
    throw new Error(`unexpected command: ${command}`);
  });
  assert.equal(url, "https://example.test/owner/repo.git");
  assert.deepEqual(calls, ["remote get-url origin", "remote", "remote get-url upstream"]);
});

test("readGitRemoteUrl returns null on git failure and on blank output", async () => {
  const failed = await readGitRemoteUrl("/repo", async () => {
    throw new Error("not a git repository");
  });
  assert.equal(failed, null);

  const blank = await readGitRemoteUrl("/repo", async (_cwd, args) => {
    if (args.join(" ") === "remote get-url origin") return "   \n";
    if (args.join(" ") === "remote") return "\n  \n";
    return "   \n";
  });
  assert.equal(blank, null);
});

test("boardForCwd resolves a board, caches it, and resolves again after the TTL", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 200,
    body: { ok: true, boardId: "board-1" },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let clock = 1_000;
  const resolver = createKanbanCoreProjectResolver(client, {
    runGit: fixedGit(`  ${REMOTE}\n`),
    now: () => clock,
  });

  const first = await resolver.boardForCwd("/project", { create: false });
  assert.deepEqual(first, { ok: true, data: { boardId: "board-1", remoteUrl: REMOTE, source: "git" } });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/projects/resolve");
  assert.deepEqual(requests[0].body, { remoteUrl: REMOTE });
  assertBearer(requests);

  const second = await resolver.boardForCwd("/project", { create: false });
  assert.deepEqual(second, first);
  assert.equal(requests.length, 1);

  clock += 300_001;
  const third = await resolver.boardForCwd("/project", { create: false });
  assert.deepEqual(third, first);
  assert.equal(requests.length, 2);
  assertBearer(requests);
});

test("boardForCwd refuses when no git remote is found and sends no HTTP request", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({ status: 500, body: {} }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  const resolver = createKanbanCoreProjectResolver(client, {
    runGit: async () => {
      throw new Error("not a git repository");
    },
  });

  const result = await resolver.boardForCwd("/project", { create: true });
  assert.deepEqual(result, { ok: false, code: "refused", error: NO_REMOTE_ERROR, source: "none" });
  assert.equal(requests.length, 0);
});

test("boardForCwd returns board-not-found without creating when create is false", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 404,
    body: { ok: false, code: "board-not-found", error: "No board with this remote." },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  const resolver = createKanbanCoreProjectResolver(client, { runGit: fixedGit(REMOTE) });

  const result = await resolver.boardForCwd("/project", { create: false });
  assert.deepEqual(result, {
    ok: false,
    code: "board-not-found",
    error: "No board with this remote.",
    status: 404,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/projects/resolve");
  assert.equal(requests.some((request) => request.path === "/boards"), false);
  assertBearer(requests);
});

test("boardForCwd creates a board without a cardPrefix when create is true and caches it", async (t) => {
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") {
      return { status: 404, body: { ok: false, code: "board-not-found", error: "No board with this remote." } };
    }
    if (request.path === "/boards") {
      return {
        status: 201,
        body: { ok: true, boardId: "board-new", cardPrefix: "REPO", revision: 1, lanes: [], totalCards: 0 },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected path" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  const resolver = createKanbanCoreProjectResolver(client, { runGit: fixedGit(REMOTE) });

  const result = await resolver.boardForCwd("/project", { create: true });
  assert.deepEqual(result, { ok: true, data: { boardId: "board-new", remoteUrl: REMOTE, source: "git" } });
  const boardRequests = requests.filter((request) => request.path === "/boards");
  assert.equal(boardRequests.length, 1);
  assert.equal(boardRequests[0].method, "POST");
  assert.deepEqual(boardRequests[0].body, { remoteUrl: REMOTE });
  assert.equal("cardPrefix" in boardRequests[0].body, false);
  assertBearer(requests);

  const countAfterCreate = requests.length;
  const second = await resolver.boardForCwd("/project", { create: true });
  assert.deepEqual(second, result);
  assert.equal(requests.length, countAfterCreate);
});

test("ensureBoard passes cardPrefix when provided", async (t) => {
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") {
      return { status: 404, body: { ok: false, code: "board-not-found", error: "No board with this remote." } };
    }
    if (request.path === "/boards") {
      return {
        status: 201,
        body: { ok: true, boardId: "board-prefixed", cardPrefix: "REPO", revision: 1, lanes: [], totalCards: 0 },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected path" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  const resolver = createKanbanCoreProjectResolver(client, { runGit: fixedGit(REMOTE) });

  const result = await resolver.ensureBoard(REMOTE, { cardPrefix: "REPO" });
  assert.deepEqual(result, { ok: true, data: { boardId: "board-prefixed" } });
  const boardRequests = requests.filter((request) => request.path === "/boards");
  assert.equal(boardRequests.length, 1);
  assert.deepEqual(boardRequests[0].body, { remoteUrl: REMOTE, cardPrefix: "REPO" });
  assertBearer(requests);

  const countAfterCreate = requests.length;
  const second = await resolver.ensureBoard(REMOTE, { cardPrefix: "REPO" });
  assert.deepEqual(second, result);
  assert.equal(requests.length, countAfterCreate);
});

test("ensureBoard preserves a 422 refused failure and does not cache it", async (t) => {
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") {
      return { status: 404, body: { ok: false, code: "board-not-found", error: "No board with this remote." } };
    }
    if (request.path === "/boards") {
      return { status: 422, body: { ok: false, code: "refused", error: "cardPrefix already belongs to another board." } };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected path" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  const resolver = createKanbanCoreProjectResolver(client, { runGit: fixedGit(REMOTE) });

  const first = await resolver.ensureBoard(REMOTE, { cardPrefix: "PIW" });
  assert.deepEqual(first, {
    ok: false,
    code: "refused",
    error: "cardPrefix already belongs to another board.",
    status: 422,
  });
  assertBearer(requests);

  const countAfterFirst = requests.length;
  const second = await resolver.ensureBoard(REMOTE, { cardPrefix: "PIW" });
  assert.deepEqual(second, first);
  assert.equal(requests.length, countAfterFirst * 2);
  assert.equal(requests.filter((request) => request.path === "/boards").length, 2);
  assertBearer(requests);
});

test("a network failure maps to internal", async () => {
  const client = createKanbanCoreClient(
    { baseUrl: "http://kanban.invalid", apiKey: API_KEY },
    async () => {
      throw new Error("connection refused");
    },
  );
  const resolver = createKanbanCoreProjectResolver(client, { runGit: fixedGit(REMOTE) });

  const result = await resolver.boardForCwd("/project", { create: false });
  assert.equal(result.ok, false);
  assert.equal(result.code, "internal");
  assert.match(result.error, /connection refused/);
  assert.equal(result.error.includes(API_KEY), false);
});

function tempBindingsFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "kanban-project-binding-")));
  const agentDir = path.join(root, "agent");
  const project = path.join(root, "project");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(project);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, agentDir, project, fs, path };
}

function boardOverview(boardId) {
  return {
    ok: true,
    action: "read",
    boardId,
    cardPrefix: "PIW",
    noticeTemplate: null,
    noticeReminderTurns: null,
    lanes: [],
    totalCards: 0,
    currentCard: null,
    revision: 1,
  };
}

test("a bound path takes precedence over git, skips runGit and /projects/resolve, and reads bindings fresh", async (t) => {
  const { agentDir, project } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  const { baseUrl, requests } = await startServer(t, (request) => {
    const id = request.path?.startsWith("/boards/") ? decodeURIComponent(request.path.slice("/boards/".length)) : "";
    if (request.method === "GET" && id) return { status: 200, body: boardOverview(id) };
    if (request.method === "POST" && request.path === "/projects/resolve") return { status: 200, body: { ok: true, boardId: "board-auto" } };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      return REMOTE;
    },
  });
  await setKanbanBinding(project, "board-a", agentDir);

  const first = await resolver.boardForCwd(project, { create: false });
  assert.deepEqual(first, { ok: true, data: { boardId: "board-a", remoteUrl: null, source: "bound" } });
  assert.equal(gitCalls, 0);
  assert.deepEqual(requests.map((request) => `${request.method} ${request.path}`), ["GET /boards/board-a"]);

  const creating = await resolver.boardForCwd(project, { create: true });
  assert.deepEqual(creating, { ok: true, data: { boardId: "board-a", remoteUrl: null, source: "bound" } });
  assert.equal(gitCalls, 0);
  assert.equal(requests.some((request) => request.path === "/projects/resolve"), false);
  assert.equal(requests.filter((request) => request.method === "POST").length, 0);

  await setKanbanBinding(project, "board-b", agentDir);
  const second = await resolver.boardForCwd(project, { create: false });
  assert.deepEqual(second, { ok: true, data: { boardId: "board-b", remoteUrl: null, source: "bound" } });
  assert.equal(requests.at(-1).path, "/boards/board-b");

  await setKanbanBinding(project, null, agentDir);
  const unbound = await resolver.boardForCwd(project, { create: false });
  assert.deepEqual(unbound, { ok: true, data: { boardId: "board-auto", remoteUrl: REMOTE, source: "git" } });
  assert.equal(gitCalls, 1);
  assert.equal(requests.at(-1).path, "/projects/resolve");
});

test("an exact cwd binding beats git and a bound ancestor", async (t) => {
  const { root, agentDir, project } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  await setKanbanBinding(root, "board-parent", agentDir);
  await setKanbanBinding(project, "board-exact", agentDir);
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: boardOverview("board-exact") }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      return REMOTE;
    },
  });

  const result = await resolver.boardForCwd(project, { create: false });
  assert.deepEqual(result, { ok: true, data: { boardId: "board-exact", remoteUrl: null, source: "bound" } });
  assert.equal(gitCalls, 0);
  assert.deepEqual(requests.map((request) => request.path), ["/boards/board-exact"]);
});

test("git remote detection beats an ancestor binding for a nested repository", async (t) => {
  const { root, agentDir, project } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  const repo = path.join(project, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  await setKanbanBinding(root, "board-parent", agentDir);
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.method === "POST" && request.path === "/projects/resolve") {
      return { status: 200, body: { ok: true, boardId: "board-auto" } };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      return REMOTE;
    },
  });

  const result = await resolver.boardForCwd(repo, { create: false });
  assert.deepEqual(result, { ok: true, data: { boardId: "board-auto", remoteUrl: REMOTE, source: "git" } });
  assert.equal(gitCalls, 1);
  assert.deepEqual(requests.map((request) => `${request.method} ${request.path}`), ["POST /projects/resolve"]);
  assert.equal(requests.some((request) => request.path === "/boards/board-parent"), false);
});

test("an ancestor path binding applies to a nested cwd only when git finds no remote", async (t) => {
  const { root, agentDir, project } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  const nested = project + "/sub";
  fs.mkdirSync(nested);
  await setKanbanBinding(root, "board-parent", agentDir);
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: boardOverview("board-parent") }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      throw new Error("not a git repository");
    },
  });

  const result = await resolver.boardForCwd(nested, { create: false });
  assert.deepEqual(result, { ok: true, data: { boardId: "board-parent", remoteUrl: null, source: "bound" } });
  assert.ok(gitCalls > 0, "git remote detection runs before the ancestor fallback");
  assert.deepEqual(requests.map((request) => request.path), ["/boards/board-parent"]);
});

test("no exact, project-root or ancestor binding and no git remote keeps the no-remote refusal", async (t) => {
  const { agentDir, project } = tempBindingsFixture(t);
  const nested = path.join(project, "sub");
  fs.mkdirSync(nested);
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: {} }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      throw new Error("not a git repository");
    },
  });

  const result = await resolver.boardForCwd(nested, { create: true });
  assert.deepEqual(result, { ok: false, code: "refused", error: NO_REMOTE_ERROR, source: "none" });
  assert.ok(gitCalls > 0);
  assert.equal(requests.length, 0);
});

test("a bound non-git directory works for create true and false", async (t) => {
  const { agentDir, project } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  await setKanbanBinding(project, "board-plain", agentDir);
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: boardOverview("board-plain") }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      throw new Error("not a git repository");
    },
  });

  assert.deepEqual(await resolver.boardForCwd(project, { create: false }), { ok: true, data: { boardId: "board-plain", remoteUrl: null, source: "bound" } });
  assert.deepEqual(await resolver.boardForCwd(project, { create: true }), { ok: true, data: { boardId: "board-plain", remoteUrl: null, source: "bound" } });
  assert.equal(gitCalls, 0);
  assert.equal(requests.some((request) => request.path === "/projects/resolve"), false);
  assert.equal(requests.some((request) => request.method === "POST"), false);
});

test("a bound board kanban-core does not have fails clearly naming the boardId", async (t) => {
  const { agentDir, project } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  await setKanbanBinding(project, "missing-board", agentDir);
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/boards/missing-board") {
      return { status: 404, body: { ok: false, code: "board-not-found", error: "Board not found." } };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      return REMOTE;
    },
  });

  for (const create of [false, true]) {
    const result = await resolver.boardForCwd(project, { create });
    assert.equal(result.ok, false);
    assert.equal(result.code, "refused");
    assert.match(result.error, /missing-board/);
    assert.match(result.error, /Board not found/);
  }
  assert.equal(gitCalls, 0);
  assert.deepEqual(requests.map((request) => `${request.method} ${request.path}`), [
    "GET /boards/missing-board",
    "GET /boards/missing-board",
  ]);
  assert.equal(requests.some((request) => request.path === "/projects/resolve" || request.path === "/boards"), false);
});

test("a corrupt bindings file is refused naming the file and falls back to neither git nor HTTP", async (t) => {
  const { agentDir, project, fs, path } = tempBindingsFixture(t);
  const file = path.join(agentDir, "kanban-bindings.json");
  fs.writeFileSync(file, "{broken");
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: {} }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      return REMOTE;
    },
  });

  const result = await resolver.boardForCwd(project, { create: false });
  assert.equal(result.ok, false);
  assert.equal(result.code, "refused");
  assert.ok(result.error.includes(file));
  assert.equal(gitCalls, 0);
  assert.equal(requests.length, 0);
});

test("a project-root binding beats git for the repo and its worktree", async (t) => {
  const { root, agentDir, fs, path } = tempBindingsFixture(t);
  const { setKanbanBinding } = await jiti.import("./kanban-bindings.ts");
  const repo = path.join(root, "repo");
  const worktree = path.join(root, "repo-worktrees", "feature");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  await setKanbanBinding(repo, "board-repo", agentDir);
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: boardOverview("board-repo") }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: API_KEY });
  let gitCalls = 0;
  const resolver = createKanbanCoreProjectResolver(client, {
    agentDir,
    runGit: async () => {
      gitCalls += 1;
      return REMOTE;
    },
  });

  const fromRepo = await resolver.boardForCwd(repo, { create: false });
  assert.deepEqual(fromRepo, { ok: true, data: { boardId: "board-repo", remoteUrl: null, source: "bound" } });
  const fromWorktree = await resolver.boardForCwd(worktree, { create: false });
  assert.deepEqual(fromWorktree, { ok: true, data: { boardId: "board-repo", remoteUrl: null, source: "bound" } });
  assert.equal(gitCalls, 0);
  assert.deepEqual(requests.map((request) => request.path), ["/boards/board-repo", "/boards/board-repo"]);
});
