import assert from "node:assert/strict";
import { createServer } from "node:http";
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
  assert.deepEqual(first, { ok: true, data: { boardId: "board-1", remoteUrl: REMOTE } });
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
  assert.deepEqual(result, { ok: false, code: "refused", error: NO_REMOTE_ERROR });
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
  assert.deepEqual(result, { ok: true, data: { boardId: "board-new", remoteUrl: REMOTE } });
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
