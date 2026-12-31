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
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");

const API_KEY = "secret-token";
const REMOTE = "git@example.test:owner/repo.git";
const BOARD_ID = "board-1";
const NO_REMOTE_ERROR = "No git remote found for this project. kanban-core identifies boards by git remote URL; add a remote and retry.";
const TRUSTED = { host: "localhost" };
const UNTRUSTED = { host: "evil.example" };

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

function coreState(overrides = {}) {
  return {
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting work, no session yet", fixed: true },
      { id: "lane-todo", name: "Todo", description: "Ready to start" },
      { id: "lane-plan", name: "Plan", description: "Planned" },
    ],
    cards: [],
    revision: 1,
    nextNumber: 1,
    ...overrides,
  };
}

function overviewBody(state) {
  return {
    ok: true,
    action: "read",
    boardId: state.boardId,
    cardPrefix: state.cardPrefix,
    lanes: state.lanes.map((lane) => ({
      id: lane.id,
      name: lane.name,
      description: lane.description,
      ...(lane.fixed ? { fixed: true } : {}),
      cardCount: state.cards.filter((card) => card.laneId === lane.id).length,
    })),
    totalCards: state.cards.length,
    currentCard: null,
    revision: state.revision,
  };
}

function searchBody(state, url) {
  const limitParam = url?.searchParams.get("limit");
  const limit = limitParam === null || limitParam === undefined ? state.cards.length : Number(limitParam);
  const afterCardId = url?.searchParams.get("afterCardId") ?? null;
  const cursorIndex = afterCardId === null ? -1 : state.cards.findIndex((card) => card.id === afterCardId);
  const start = cursorIndex >= 0 ? cursorIndex + 1 : 0;
  const pageCards = state.cards.slice(start, start + limit);
  const hasMore = start + pageCards.length < state.cards.length;
  const nextCursor = hasMore && pageCards.length > 0 ? pageCards[pageCards.length - 1].id : null;
  return {
    ok: true,
    action: "search",
    boardId: state.boardId,
    lanes: state.lanes.map((lane) => ({
      id: lane.id,
      name: lane.name,
      cardCount: state.cards.filter((card) => card.laneId === lane.id).length,
    })),
    cards: pageCards.map((card) => ({
      id: card.id,
      key: card.key,
      title: card.title,
      laneId: card.laneId,
      position: card.position ?? 0,
      description: card.description,
      sessionId: card.sessionId ?? null,
      sessionTitle: card.sessionTitle ?? null,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      ...(card.sessionId ? { linked: true } : {}),
      excerpt: card.description,
    })),
    matched: state.cards.length,
    total: state.cards.length,
    hasMore,
    nextCursor,
    currentCardId: null,
    revision: state.revision,
  };
}

function cardReadBody(state, card) {
  const index = state.lanes.findIndex((lane) => lane.id === card.laneId);
  const lane = state.lanes[index] ?? state.lanes[0];
  return {
    ok: true,
    action: "read",
    boardId: state.boardId,
    card,
    lane: { id: lane.id, name: lane.name, description: lane.description, ...(lane.fixed ? { fixed: true } : {}) },
    nextLaneId: index >= 0 && state.lanes[index + 1] ? state.lanes[index + 1].id : null,
    currentCardId: null,
    revision: state.revision,
    comments: [],
    commentCount: 0,
    activity: [],
    activityTotal: 0,
  };
}

function mutationBody(action, state, card) {
  const index = state.lanes.findIndex((lane) => lane.id === card.laneId);
  const lane = state.lanes[index] ?? state.lanes[0];
  return {
    ok: true,
    action,
    boardId: state.boardId,
    card,
    lane: { id: lane.id, name: lane.name, description: lane.description, ...(lane.fixed ? { fixed: true } : {}) },
    nextLaneId: index >= 0 && state.lanes[index + 1] ? state.lanes[index + 1].id : null,
    currentCardId: null,
    revision: state.revision,
  };
}

function coreServer(state) {
  return (request) => {
    const url = new URL(request.path, "http://127.0.0.1");
    const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (request.method === "POST" && segments.length === 2 && segments[0] === "projects" && segments[1] === "resolve") {
      if (state.resolveNotFound) {
        return { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } };
      }
      return { status: 200, body: { ok: true, boardId: state.boardId } };
    }
    if (segments[0] !== "boards" || segments[1] !== state.boardId) {
      return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
    }
    if (request.method === "GET" && segments.length === 2) {
      return { status: 200, body: overviewBody(state) };
    }
    if (request.method === "GET" && segments.length === 3 && segments[2] === "cards") {
      return { status: 200, body: searchBody(state, url) };
    }
    if (request.method === "GET" && segments.length === 4 && segments[2] === "cards") {
      const card = state.cards.find((entry) => entry.id === segments[3]);
      if (!card) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      return { status: 200, body: cardReadBody(state, card) };
    }
    if (request.method === "POST" && segments.length === 5 && segments[2] === "cards" && segments[4] === "link") {
      const card = state.cards.find((entry) => entry.id === segments[3]);
      if (!card) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      if (card.sessionId !== null) {
        return { status: 422, body: { ok: false, code: "refused", error: "Card is already linked to a session. Unlink it before linking it again." } };
      }
      const body = request.body ?? {};
      card.deviceId = body.deviceId ?? null;
      card.sessionId = body.sessionId ?? null;
      card.sessionTitle = body.sessionTitle ?? null;
      card.updatedAt += 1;
      state.revision += 1;
      return { status: 200, body: mutationBody("link", state, card) };
    }
    if (request.method === "POST" && segments.length === 3 && segments[2] === "cards") {
      const body = request.body ?? {};
      const number = state.nextNumber;
      state.nextNumber += 1;
      const card = {
        id: `card-${number}`,
        number,
        key: `${state.cardPrefix}-${number}`,
        title: body.title,
        description: body.description ?? "",
        laneId: body.laneId ?? state.lanes[0].id,
        position: state.cards.filter((entry) => entry.laneId === (body.laneId ?? state.lanes[0].id)).length,
        deviceId: body.deviceId ?? null,
        sessionId: body.sessionId ?? null,
        sessionTitle: body.sessionTitle ?? null,
        createdAt: 1000 + number,
        updatedAt: 1000 + number,
      };
      state.cards.push(card);
      state.revision += 1;
      return { status: 201, body: mutationBody("create", state, card) };
    }
    if (request.method === "DELETE" && segments.length === 4 && segments[2] === "cards") {
      const index = state.cards.findIndex((entry) => entry.id === segments[3]);
      if (index < 0) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      const [card] = state.cards.splice(index, 1);
      state.revision += 1;
      return { status: 200, body: { ok: true, action: "delete", boardId: state.boardId, cardId: card.id, revision: state.revision } };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  };
}

async function fixture(t, { env = true } = {}) {
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-route-")));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", REMOTE]);
  resetGlobalState();
  process.env.PI_CODING_AGENT_DIR = agentDir;
  allowFileRoot(project);

  const state = coreState();
  const { baseUrl, requests } = await startServer(t, coreServer(state));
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
  return { root, agentDir, project, state, requests };
}

async function get(project, extra = "", headers = TRUSTED) {
  const response = await route.GET(new Request(`http://localhost/api/kanban?cwd=${encodeURIComponent(project)}${extra}`, { headers }));
  return { status: response.status, body: await response.json() };
}

async function post(body, headers = { ...TRUSTED, "Content-Type": "application/json" }) {
  const response = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

test("GET reads the board and revision from kanban-core and keeps the request gate", async (t) => {
  const f = await fixture(t);
  const read = await get(f.project);
  assert.equal(read.status, 200);
  assert.equal(read.body.board.projectDir, f.project);
  assert.equal(read.body.board.cardPrefix, "PIW");
  assert.equal(read.body.board.lanes.length, 3);
  assert.deepEqual(read.body.board.cards, []);
  assert.equal(read.body.revision, 1);
  assert.deepEqual(read.body.boardSource, {
    mode: "auto",
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    remoteUrl: REMOTE,
  });
  assert.deepEqual(f.requests.map((request) => [request.method, request.url ?? request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
    ["GET", `/boards/${BOARD_ID}/cards?limit=50`],
  ]);
  assert.equal(f.requests[0].headers.authorization, `Bearer ${API_KEY}`);

  const requestsBeforeDenied = f.requests.length;
  const denied = await get(f.project, "", UNTRUSTED);
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.body, { error: "Untrusted API request", code: "request-denied" });
  assert.equal(f.requests.length, requestsBeforeDenied);

  const nonCreating = await get(f.project, "&create=0", UNTRUSTED);
  assert.equal(nonCreating.status, 200);
  assert.equal(nonCreating.body.revision, 1);

  const revOnly = await get(f.project, "&revOnly=1", UNTRUSTED);
  assert.equal(revOnly.status, 200);
  assert.deepEqual(revOnly.body, { revision: 1 });
});

test("GET returns every card when the board read pages through all cards", async (t) => {
  const f = await fixture(t);
  const cards = Array.from({ length: 62 }, (_, index) => {
    const number = index + 1;
    const laneId = index < 40 ? "lane-todo" : "lane-plan";
    const position = index < 40 ? index : index - 40;
    return {
      id: `card-${number}`,
      number,
      key: `PIW-${number}`,
      title: `Card ${number}`,
      description: `Body ${number}`,
      laneId,
      position,
      deviceId: null,
      sessionId: null,
      sessionTitle: null,
      createdAt: 1000 + number,
      updatedAt: 2000 + number,
    };
  });
  f.state.cards.push(...cards);
  f.state.nextNumber = 63;

  const read = await get(f.project);

  assert.equal(read.status, 200);
  assert.equal(read.body.board.cards.length, 62);
  assert.deepEqual(read.body.board.cards.map((card) => card.id), cards.map((card) => card.id));
  assert.equal(read.body.board.nextCardNumber, 63);
  const cardRequests = f.requests.filter((request) => request.path.startsWith(`/boards/${BOARD_ID}/cards?`));
  assert.deepEqual(cardRequests.map((request) => request.path), [
    `/boards/${BOARD_ID}/cards?limit=50`,
    `/boards/${BOARD_ID}/cards?limit=50&afterCardId=card-50`,
  ]);
});

test("GET reports a bound board's source and skips git remote resolution", async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(join(f.agentDir, "kanban-bindings.json"), JSON.stringify({
    version: 1,
    projects: { [f.project]: { boardId: BOARD_ID } },
  }));
  const read = await get(f.project);
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.boardSource, {
    mode: "bound",
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    remoteUrl: null,
  });
  assert.equal(f.requests.some((request) => request.path === "/projects/resolve"), false);
  assert.deepEqual(f.requests.map((request) => `${request.method} ${request.path}`), [
    `GET /boards/${BOARD_ID}`,
    `GET /boards/${BOARD_ID}`,
    `GET /boards/${BOARD_ID}/cards?limit=50`,
  ]);
});

test("GET reports none for an empty auto board and for a path without a git remote", async (t) => {
  const f = await fixture(t);
  f.state.resolveNotFound = true;
  const empty = await get(f.project, "&create=0");
  assert.equal(empty.status, 200);
  assert.equal(empty.body.revision, 0);
  assert.deepEqual(empty.body.boardSource, { mode: "none", remoteUrl: null });

  const plain = join(f.root, "plain");
  fs.mkdirSync(plain);
  allowFileRoot(plain);
  const requestsBefore = f.requests.length;
  const noRemote = await get(plain);
  assert.equal(noRemote.status, 400);
  assert.deepEqual(noRemote.body, {
    error: NO_REMOTE_ERROR,
    code: "refused",
    boardSource: { mode: "none", remoteUrl: null },
  });
  assert.equal(f.requests.length, requestsBefore);
});

test("GET and POST return 400 with the env message when kanban-core config is missing", async (t) => {
  const f = await fixture(t, { env: false });
  const read = await get(f.project);
  assert.equal(read.status, 400);
  assert.equal(read.body.code, "refused");
  assert.match(read.body.error, /KANBAN_CORE_BASE_URL/);
  assert.match(read.body.error, /KANBAN_CORE_API_KEY/);

  const write = await post({ cwd: f.project, action: "add-card", laneId: "lane-todo", title: "X" });
  assert.equal(write.status, 400);
  assert.equal(write.body.code, "refused");
  assert.match(write.body.error, /KANBAN_CORE_BASE_URL/);
  assert.match(write.body.error, /KANBAN_CORE_API_KEY/);
  assert.equal(f.requests.length, 0);
});

test("POST writes supported actions to kanban-core and rejects an unknown action with zero HTTP", async (t) => {
  const f = await fixture(t);
  const created = await post({ cwd: f.project, action: "add-card", laneId: "lane-todo", title: "Route card" });
  assert.equal(created.status, 200);
  assert.equal(created.body.revision, 2);
  assert.equal(created.body.board.cards.length, 1);
  assert.equal(created.body.board.cards[0].title, "Route card");
  assert.equal(created.body.board.cards[0].laneId, "lane-todo");
  assert.equal(created.body.board.cards[0].position, 0);
  assert.equal(created.body.createdCardId, created.body.board.cards[0].id, "the route names the card the backend actually created");
  assert.equal(created.body.createdCardId, f.state.cards[0].id);
  assert.deepEqual(created.body.boardSource, {
    mode: "auto",
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    remoteUrl: REMOTE,
  });
  const createRequest = f.requests.find((request) => request.method === "POST" && request.path.startsWith(`/boards/${BOARD_ID}/cards`));
  assert.ok(createRequest);
  assert.equal(createRequest.body.title, "Route card");
  assert.equal(createRequest.body.laneId, "lane-todo");

  const createdId = created.body.createdCardId;
  const removed = await post({ cwd: f.project, action: "delete-card", cardId: createdId });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.board.cards.length, 0);
  const deleteRequest = f.requests.find((request) => request.method === "DELETE" && request.path === `/boards/${BOARD_ID}/cards/${createdId}`);
  assert.ok(deleteRequest);
  assert.equal(typeof deleteRequest.body.deviceId, "string");
  assert.ok(deleteRequest.body.deviceId.length > 0);

  const requestsBeforeUnknown = f.requests.length;
  const unknown = await post({ cwd: f.project, action: "not-an-action" });
  assert.equal(unknown.status, 400);
  assert.deepEqual(unknown.body, { error: "Unknown action", code: "invalid-request" });
  assert.equal(f.requests.length, requestsBeforeUnknown);
});

test("POST link-session links an unlinked card and returns the linked card state; an already-linked card is refused", async (t) => {
  const f = await fixture(t);
  const unlinked = { id: "card-unlinked", number: 3, key: "PIW-3", title: "Fresh", description: "", laneId: "lane-todo", deviceId: null, sessionId: null, sessionTitle: null, createdAt: 300, updatedAt: 300 };
  const linked = { id: "card-linked", number: 4, key: "PIW-4", title: "Taken", description: "", laneId: "lane-todo", deviceId: "other-device", sessionId: "other-session", sessionTitle: "Other session", createdAt: 400, updatedAt: 400 };
  f.state.cards.push(unlinked, linked);

  const link = await post({ cwd: f.project, action: "link-session", cardId: unlinked.id, sessionId: "session-fresh", sessionTitle: "Fresh session" });
  assert.equal(link.status, 200);
  assert.equal(unlinked.sessionId, "session-fresh");
  assert.equal(unlinked.sessionTitle, "Fresh session");
  const shown = link.body.board.cards.find((card) => card.id === unlinked.id);
  assert.equal(shown.sessionId, "session-fresh", "the refreshed board keeps the session link visible");
  assert.equal(shown.sessionTitle, "Fresh session");

  const refused = await post({ cwd: f.project, action: "link-session", cardId: linked.id, sessionId: "session-thief", sessionTitle: "Thief" });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, "refused");
  assert.match(refused.body.error, /already linked/);
  assert.equal(linked.sessionId, "other-session", "the linked card was not stolen");
});

test("POST create-card-for-session returns the created card id", async (t) => {
  const f = await fixture(t);
  const created = await post({ cwd: f.project, action: "create-card-for-session", sessionId: "session-new", sessionTitle: "New session", laneId: "lane-plan" });
  assert.equal(created.status, 200);
  assert.equal(created.body.board.cards.length, 1);
  assert.equal(created.body.createdCardId, created.body.board.cards[0].id);
  assert.equal(created.body.board.cards[0].sessionId, "session-new");
});

test("route validates cwd and request shape before calling kanban-core", async (t) => {
  const f = await fixture(t);
  const missingCwd = await route.GET(new Request("http://localhost/api/kanban", { headers: TRUSTED }))
    .then(async (response) => ({ status: response.status, body: await response.json() }));
  assert.equal(missingCwd.status, 400);
  assert.equal(missingCwd.body.code, "cwd-invalid");

  assert.equal((await get(f.root)).status, 403);
  assert.equal((await get(f.root)).body.code, "cwd-denied");

  const plain = join(f.project, "plain.txt");
  fs.writeFileSync(plain, "x");
  const fileAsCwd = await get(plain);
  assert.equal(fileAsCwd.status, 400);
  assert.equal(fileAsCwd.body.code, "cwd-not-directory");

  const untrusted = await post({ cwd: f.project, action: "add-card", laneId: "lane-todo", title: "X" }, UNTRUSTED);
  assert.equal(untrusted.status, 403);
  assert.equal(untrusted.body.code, "request-denied");

  const wrongType = await post({ cwd: f.project, action: "add-card", laneId: "lane-todo", title: "X" }, { ...TRUSTED, "Content-Type": "text/plain" });
  assert.equal(wrongType.status, 415);
  assert.equal(wrongType.body.code, "content-type");

  const badJson = await post("not json");
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, "invalid-request");

  const notAnObject = await post("[1, 2]");
  assert.equal(notAnObject.status, 400);
  assert.equal(notAnObject.body.code, "invalid-request");

  const unknownAction = await post({ cwd: f.project, action: "explode" });
  assert.equal(unknownAction.status, 400);
  assert.equal(unknownAction.body.code, "invalid-request");

  const blankTitle = await post({ cwd: f.project, action: "add-card", laneId: "lane-todo", title: "   " });
  assert.equal(blankTitle.status, 400);
  assert.equal(blankTitle.body.code, "invalid-request");

  const foreignCwd = await post({ cwd: f.root, action: "add-card", laneId: "lane-todo", title: "X" });
  assert.equal(foreignCwd.status, 403);
  assert.equal(foreignCwd.body.code, "cwd-denied");

  assert.equal(f.requests.length, 0);
});
