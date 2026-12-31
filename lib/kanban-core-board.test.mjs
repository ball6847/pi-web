import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const boardModule = await jiti.import("./kanban-core-board.ts");
const { createKanbanCoreClient } = await jiti.import("./kanban-core-client.ts");
const { defaultLanes, defaultCardPrefix } = await jiti.import("./kanban-types.ts");
const { allowFileRoot } = await jiti.import("./file-access.ts");
const route = await jiti.import("../app/api/kanban/route.ts");

const API_KEY = "secret-token";
const REMOTE = "git@example.test:owner/repo.git";
const BOARD_ID = "board-1";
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
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

function fixtureCwd(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "kanban-core-board-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixedGit(remoteUrl = REMOTE) {
  return async () => remoteUrl;
}

function coreOverview(overrides = {}) {
  return {
    ok: true,
    action: "read",
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true, cardCount: 0 },
      { id: "lane-todo", name: "Todo", description: "Ready", cardCount: 2 },
    ],
    totalCards: 2,
    currentCard: null,
    revision: 12,
    ...overrides,
  };
}

function coreCardRead() {
  return {
    ok: true,
    action: "read",
    boardId: BOARD_ID,
    card: {
      id: "card-7",
      number: 7,
      key: "PIW-7",
      title: "Second",
      description: "Excerpt two",
      laneId: "lane-todo",
      position: 0,
      deviceId: "dev-1",
      sessionId: "session-7",
      sessionTitle: "Session Seven",
      createdAt: 11,
      updatedAt: 22,
    },
    lane: { id: "lane-todo", name: "Todo", description: "Ready" },
    nextLaneId: null,
    currentCardId: null,
    revision: 12,
    comments: [],
    commentCount: 0,
    activity: [],
    activityTotal: 0,
  };
}

function coreSearch(overrides = {}) {
  return {
    ok: true,
    action: "search",
    boardId: BOARD_ID,
    lanes: [{ id: "lane-todo", name: "Todo", cardCount: 2 }],
    cards: [
      {
        id: "card-42",
        key: "PIW-42",
        title: "First",
        laneId: "lane-todo",
        position: 0,
        description: "Full one",
        sessionId: null,
        sessionTitle: null,
        createdAt: 101,
        updatedAt: 201,
        excerpt: "Excerpt one",
      },
      {
        id: "card-7",
        key: "PIW-7",
        title: "Second",
        laneId: "lane-todo",
        position: 1,
        description: "Full two",
        sessionId: "session-7",
        sessionTitle: "Session Seven",
        createdAt: 102,
        updatedAt: 202,
        linked: true,
        excerpt: "Excerpt two",
      },
      {
        id: "card-weird",
        key: "NOKEY",
        title: "Weird",
        laneId: "lane-todo",
        position: 2,
        description: "Full three",
        sessionId: null,
        sessionTitle: null,
        createdAt: 103,
        updatedAt: 203,
        excerpt: "Excerpt three",
      },
    ],
    matched: 3,
    total: 3,
    hasMore: false,
    currentCardId: null,
    revision: 12,
    ...overrides,
  };
}

test("readKanbanCoreBoard maps overview and summary fields directly without hydration reads", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") return { status: 200, body: { ok: true, boardId: BOARD_ID } };
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview() };
    if (request.path === `/boards/${BOARD_ID}/cards?limit=50`) return { status: 200, body: coreSearch() };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: true }, {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });

  assert.deepEqual(result, {
    ok: true,
    board: {
      projectDir: cwd,
      cardPrefix: "PIW",
      lanes: [
        { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
        { id: "lane-todo", name: "Todo", description: "Ready" },
      ],
      cards: [
        {
          id: "card-42",
          number: 42,
          title: "First",
          description: "Full one",
          laneId: "lane-todo",
          position: 0,
          sessionId: null,
          sessionTitle: null,
          createdAt: 101,
          updatedAt: 201,
        },
        {
          id: "card-7",
          number: 7,
          title: "Second",
          description: "Full two",
          laneId: "lane-todo",
          position: 1,
          sessionId: "session-7",
          sessionTitle: "Session Seven",
          createdAt: 102,
          updatedAt: 202,
        },
        {
          id: "card-weird",
          number: 0,
          title: "Weird",
          description: "Full three",
          laneId: "lane-todo",
          position: 2,
          sessionId: null,
          sessionTitle: null,
          createdAt: 103,
          updatedAt: 203,
        },
      ],
      nextCardNumber: 43,
      cardPrefixAliases: [],
    },
    revision: 12,
    boardSource: { mode: "auto", boardId: BOARD_ID, cardPrefix: "PIW", remoteUrl: REMOTE },
  });
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
    ["GET", `/boards/${BOARD_ID}/cards?limit=50`],
  ]);
  assert.deepEqual(requests[0].body, { remoteUrl: REMOTE });
  for (const request of requests) {
    assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(request.headers.accept, "application/json");
    assert.equal(request.headers["x-device-id"], undefined);
    assert.equal(request.headers["x-session-id"], undefined);
    assert.equal(request.headers["x-session-title"], undefined);
  }
});

test("readKanbanCoreBoard orders cards within a lane by position stably", async (t) => {
  const cwd = fixtureCwd(t);
  const summary = (id, position, laneId = "lane-todo") => ({
    id,
    key: `PIW-${id}`,
    title: id,
    laneId,
    position,
    description: id,
    sessionId: null,
    sessionTitle: null,
    createdAt: 1,
    updatedAt: 2,
    excerpt: id,
  });
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") return { status: 200, body: { ok: true, boardId: BOARD_ID } };
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview() };
    if (request.path === `/boards/${BOARD_ID}/cards?limit=50`) {
      return {
        status: 200,
        body: coreSearch({
          cards: [summary("a", 2), summary("b", 0), summary("c", 1), summary("d", 0)],
          matched: 4,
          total: 4,
        }),
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: true }, {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.cards.map((card) => [card.id, card.position]), [
    ["b", 0],
    ["d", 0],
    ["c", 1],
    ["a", 2],
  ]);
  assert.equal(requests.some((request) => request.path.includes("/cards/")), false, "no per-card hydration reads");
});

test("unknown remote with creating false returns the empty board and never POSTs /boards", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } }
    : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: false }, {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });

  assert.deepEqual(result, {
    ok: true,
    board: {
      projectDir: cwd,
      lanes: defaultLanes(),
      cards: [],
      cardPrefix: defaultCardPrefix(cwd),
      nextCardNumber: 1,
    },
    revision: 0,
    boardSource: { mode: "none", remoteUrl: null },
  });
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [["POST", "/projects/resolve"]]);
  assert.equal(requests.some((request) => request.path === "/boards"), false);
});

test("unknown remote with creating true creates the board and reads it", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") {
      return { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } };
    }
    if (request.path === "/boards" && request.method === "POST") {
      return { status: 201, body: { ok: true, boardId: "board-new", cardPrefix: "NEW", revision: 1, lanes: [], totalCards: 0 } };
    }
    if (request.path === "/boards/board-new") {
      return {
        status: 200,
        body: coreOverview({
          boardId: "board-new",
          cardPrefix: "NEW",
          lanes: [{ id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true, cardCount: 0 }],
          totalCards: 0,
          revision: 1,
        }),
      };
    }
    if (request.path === "/boards/board-new/cards?limit=50") {
      return { status: 200, body: coreSearch({ boardId: "board-new", cards: [], matched: 0, total: 0, revision: 1 }) };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: true }, {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });

  assert.deepEqual(result, {
    ok: true,
    board: {
      projectDir: cwd,
      cardPrefix: "NEW",
      lanes: [{ id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true }],
      cards: [],
      nextCardNumber: 1,
      cardPrefixAliases: [],
    },
    revision: 1,
    boardSource: { mode: "auto", boardId: "board-new", cardPrefix: "NEW", remoteUrl: REMOTE },
  });
  const boardIndex = requests.findIndex((request) => request.path === "/boards");
  assert.ok(boardIndex > 0);
  assert.equal(requests.filter((request) => request.path === "/boards").length, 1);
  assert.equal(
    requests.slice(0, boardIndex).every((request) => request.method === "POST" && request.path === "/projects/resolve"),
    true,
  );
  assert.deepEqual(requests.slice(boardIndex + 1).map((request) => [request.method, request.path]), [
    ["GET", "/boards/board-new"],
    ["GET", "/boards/board-new/cards?limit=50"],
  ]);
  assert.deepEqual(requests[boardIndex].body, { remoteUrl: REMOTE });
  assert.equal(requests.every((request) => request.headers.authorization === `Bearer ${API_KEY}`), true);
});

test("readKanbanCoreRevision reads a known remote's revision and answers 0 for an unknown remote", async (t) => {
  const cwd = fixtureCwd(t);
  const unknown = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } }
    : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });
  const unknownResult = await boardModule.readKanbanCoreRevision(cwd, {
    config: { baseUrl: unknown.baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });
  assert.deepEqual(unknownResult, { ok: true, revision: 0 });
  assert.deepEqual(unknown.requests.map((request) => [request.method, request.path]), [["POST", "/projects/resolve"]]);

  const known = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
    : request.path === `/boards/${BOARD_ID}`
      ? { status: 200, body: coreOverview({ revision: 17 }) }
      : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });
  const knownResult = await boardModule.readKanbanCoreRevision(cwd, {
    config: { baseUrl: known.baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });
  assert.deepEqual(knownResult, { ok: true, revision: 17 });
  assert.deepEqual(known.requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
  ]);
  assert.equal(known.requests[1].headers["x-device-id"], undefined);
  assert.equal(known.requests[1].headers["x-session-id"], undefined);
});

test("failure codes map to board failures and preserve server error text", async (t) => {
  const cases = [
    { status: 404, coreCode: "board-not-found", expected: "refused", error: "No board with this boardId." },
    { status: 401, coreCode: "unauthorized", expected: "refused", error: "Missing or invalid bearer token." },
    { status: 403, coreCode: "forbidden", expected: "refused", error: "This token may not perform this operation." },
    { status: 412, coreCode: "revision-conflict", expected: "refused", error: "The board has changed since revision 42." },
    { status: 409, coreCode: "session-missing", expected: "session-missing", error: "The executing session does not exist for this board yet." },
    { status: 422, coreCode: "refused", expected: "refused", error: "Card not found in this board." },
    { status: 400, coreCode: "invalid-request", expected: "invalid-request", error: "limit is out of range." },
    { status: 423, coreCode: "locked", expected: "locked", error: "Another process is writing the kanban board." },
    { status: 500, coreCode: "internal", expected: "internal", error: "Unexpected server error." },
    { status: 422, coreCode: "unknown-core-code", expected: "refused", error: "Something unexpected was refused." },
  ];
  let reply = { status: 500, body: { ok: false, code: "internal", error: "unset" } };
  const cwd = fixtureCwd(t);
  const { baseUrl } = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
    : reply);
  const deps = {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  };

  for (const item of cases) {
    reply = { status: item.status, body: { ok: false, code: item.coreCode, error: item.error } };
    const result = await boardModule.readKanbanCoreBoard(cwd, { creating: false }, deps);
    assert.deepEqual(result, { ok: false, code: item.expected, error: item.error });
    assert.equal(JSON.stringify(result).includes(API_KEY), false);
  }

  reply = { status: 500, body: { ok: false, code: "internal", error: `failed with ${API_KEY}` } };
  const redacted = await boardModule.readKanbanCoreBoard(cwd, { creating: false }, deps);
  assert.deepEqual(redacted, { ok: false, code: "internal", error: "failed with [redacted]" });
});

test("network failure maps to internal and never leaks the api key", async (t) => {
  const cwd = fixtureCwd(t);
  const config = { baseUrl: "http://kanban.invalid", apiKey: API_KEY };
  const client = createKanbanCoreClient(config, async () => {
    throw new Error(`connect failed using ${API_KEY}`);
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: false }, {
    config,
    client,
    runGit: fixedGit(),
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "internal");
  assert.match(result.error, /connect failed/);
  assert.match(result.error, /\[redacted\]/);
  assert.equal(result.error.includes(API_KEY), false);
});

test("no git remote refuses with the round-2 message and sends no HTTP request", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 500,
    body: { ok: false, code: "internal", error: "unexpected request" },
  }));
  const runners = [
    async () => "",
    async () => {
      throw new Error("not a git repository");
    },
  ];

  for (const runGit of runners) {
    const result = await boardModule.readKanbanCoreBoard(cwd, { creating: false }, {
      config: { baseUrl, apiKey: API_KEY },
      runGit,
    });
    assert.deepEqual(result, {
      ok: false,
      code: "refused",
      error: NO_REMOTE_ERROR,
      boardSource: { mode: "none", remoteUrl: null },
    });
    assert.equal(JSON.stringify(result).includes(API_KEY), false);
  }
  assert.equal(requests.length, 0);
});

test("missing env config is a refused board failure naming both env vars", async (t) => {
  const cwd = fixtureCwd(t);
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  delete process.env.KANBAN_CORE_API_KEY;
  delete process.env.KANBAN_CORE_BASE_URL;
  t.after(() => {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: false }, { runGit: fixedGit() });

  assert.equal(result.ok, false);
  assert.equal(result.code, "refused");
  assert.match(result.error, /KANBAN_CORE_BASE_URL/);
  assert.match(result.error, /KANBAN_CORE_API_KEY/);
});

test("route GET reads the board and revision from kanban-core, and POST refuses unsupported writes", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-core-board-route-")));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  fs.mkdirSync(project);
  fs.mkdirSync(agentDir);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", REMOTE]);

  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  globalThis.__piAllowedRootsCache = undefined;
  globalThis.__piAdditionalAllowedRoots = undefined;
  globalThis.__piProjectCache = undefined;
  globalThis.__piProjectRefresh = undefined;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  allowFileRoot(project);

  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") return { status: 200, body: { ok: true, boardId: BOARD_ID } };
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview() };
    if (request.path === `/boards/${BOARD_ID}/cards?limit=50`) return { status: 200, body: coreSearch() };
    if (request.path === `/boards/${BOARD_ID}/cards/card-7`) return { status: 200, body: coreCardRead() };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });
  process.env.KANBAN_CORE_API_KEY = API_KEY;
  process.env.KANBAN_CORE_BASE_URL = baseUrl;

  t.after(() => {
    globalThis.__piAllowedRootsCache = undefined;
    globalThis.__piAdditionalAllowedRoots = undefined;
    globalThis.__piProjectCache = undefined;
    globalThis.__piProjectRefresh = undefined;
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const response = await route.GET(new Request(`http://localhost/api/kanban?cwd=${encodeURIComponent(project)}`, {
    headers: { host: "localhost" },
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.revision, 12);
  assert.equal(body.board.projectDir, project);
  assert.equal(body.board.cardPrefix, "PIW");
  assert.equal(body.board.cards.length, 3);
  assert.equal(body.board.cards.find((card) => card.id === "card-7")?.sessionId, "session-7");
  assert.equal(body.board.cards.find((card) => card.id === "card-7")?.sessionTitle, "Session Seven");
  assert.equal(body.board.lanes.length, 2);

  const revisionResponse = await route.GET(new Request(
    `http://localhost/api/kanban?cwd=${encodeURIComponent(project)}&revOnly=1`,
    { headers: { host: "localhost" } },
  ));
  assert.deepEqual(await revisionResponse.json(), { revision: 12 });

  const requestsBeforePost = requests.length;
  const postResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "not-an-action" }),
  }));
  assert.equal(postResponse.status, 400);
  assert.deepEqual(await postResponse.json(), {
    error: "Unknown action",
    code: "invalid-request",
  });
  assert.equal(requests.length, requestsBeforePost);
  assert.equal(fs.existsSync(join(agentDir, "kanban")), false);
});

test("readKanbanCoreBoard maps lane instructions and board notice settings", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") return { status: 200, body: { ok: true, boardId: BOARD_ID } };
    if (request.path === `/boards/${BOARD_ID}`) {
      return {
        status: 200,
        body: coreOverview({
          noticeTemplate: "Card {cardKey} in {lane}.",
          noticeReminderTurns: 3,
          lanes: [
            { id: "lane-backlog", name: "Backlog", description: "Waiting", instructions: "", fixed: true, cardCount: 0 },
            { id: "lane-todo", name: "Todo", description: "Ready", instructions: "Run the suite before done.", cardCount: 0 },
          ],
        }),
      };
    }
    if (request.path === `/boards/${BOARD_ID}/cards?limit=50`) {
      return { status: 200, body: coreSearch({ lanes: [], cards: [], matched: 0, total: 0 }) };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: true }, {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.lanes, [
    { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
    { id: "lane-todo", name: "Todo", description: "Ready", instructions: "Run the suite before done." },
  ]);
  assert.deepEqual(result.board.notice, { template: "Card {cardKey} in {lane}.", reminderTurns: 3 });
});

test("readKanbanCoreBoard omits empty lane instructions and an empty notice", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") return { status: 200, body: { ok: true, boardId: BOARD_ID } };
    if (request.path === `/boards/${BOARD_ID}`) {
      return {
        status: 200,
        body: coreOverview({
          noticeTemplate: null,
          noticeReminderTurns: 0,
          lanes: [
            { id: "lane-backlog", name: "Backlog", description: "Waiting", instructions: "   ", fixed: true, cardCount: 0 },
          ],
        }),
      };
    }
    if (request.path === `/boards/${BOARD_ID}/cards?limit=50`) {
      return { status: 200, body: coreSearch({ lanes: [], cards: [], matched: 0, total: 0 }) };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const result = await boardModule.readKanbanCoreBoard(cwd, { creating: true }, {
    config: { baseUrl, apiKey: API_KEY },
    runGit: fixedGit(),
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.lanes, [{ id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true }]);
  assert.equal("notice" in result.board, false);
});
