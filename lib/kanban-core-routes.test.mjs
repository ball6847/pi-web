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
const mutations = await jiti.import("./kanban-core-mutations.ts");
const { createKanbanExtension, KANBAN_CARD_NOTICE_TYPE } = await jiti.import("./kanban-extension.ts");
const { defaultCardPrefix, defaultLanes } = await jiti.import("./kanban-types.ts");

const API_KEY = "secret-token";
const DEVICE_ID = "dev-test";
const REMOTE = "git@example.test:owner/repo.git";
const BOARD_ID = "board-1";
const ATTACH_REFUSED_ERROR = "That card cannot be attached to this session. Pick a card this session may own, in a work lane.";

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
  const dir = fs.mkdtempSync(join(tmpdir(), "kanban-core-routes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixtureProject(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-core-routes-project-")));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  fs.mkdirSync(project);
  fs.mkdirSync(agentDir);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", REMOTE]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, project, agentDir };
}

function fixedGit(remoteUrl = REMOTE) {
  return async () => remoteUrl;
}

function coreCard(overrides = {}) {
  return {
    id: "card-7",
    number: 7,
    key: "PIW-7",
    title: "Card",
    description: "Body",
    laneId: "lane-todo",
    position: 0,
    deviceId: DEVICE_ID,
    sessionId: "session-1",
    sessionTitle: "Session",
    createdAt: 11,
    updatedAt: 22,
    ...overrides,
  };
}

function summaryFromCard(card) {
  return {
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
  };
}

function coreOverview(overrides = {}) {
  return {
    ok: true,
    action: "read",
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true, cardCount: 0 },
      { id: "lane-todo", name: "Todo", description: "Ready", cardCount: 1 },
    ],
    totalCards: 1,
    currentCard: coreCard(),
    revision: 12,
    ...overrides,
  };
}

function coreState(overrides = {}) {
  return {
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
      { id: "lane-todo", name: "Todo", description: "Ready" },
      { id: "lane-plan", name: "Plan", description: "Planned" },
    ],
    cards: [],
    revision: 10,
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

function searchBody(state) {
  return {
    ok: true,
    action: "search",
    boardId: state.boardId,
    lanes: state.lanes.map((lane) => ({
      id: lane.id,
      name: lane.name,
      cardCount: state.cards.filter((card) => card.laneId === lane.id).length,
    })),
    cards: state.cards.map((card) => ({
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
    hasMore: false,
    currentCardId: null,
    revision: state.revision,
  };
}

function cardReadBody(state, card) {
  const index = state.lanes.findIndex((lane) => lane.id === card.laneId);
  const lane = state.lanes[index];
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
  const lane = state.lanes[index];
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

async function coreWriteServer(t, state, override = () => undefined) {
  const { baseUrl, requests } = await startServer(t, (request) => {
    const overridden = override(request);
    if (overridden !== undefined) return overridden;
    const url = new URL(request.path, "http://127.0.0.1");
    const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (request.method === "POST" && segments.length === 2 && segments[0] === "projects" && segments[1] === "resolve") {
      return { status: 200, body: { ok: true, boardId: state.boardId } };
    }
    if (segments[0] !== "boards" || segments[1] !== state.boardId) {
      return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
    }
    if (request.method === "GET" && segments.length === 2) {
      return { status: 200, body: overviewBody(state) };
    }
    if (request.method === "GET" && segments.length === 3 && segments[2] === "cards") {
      return { status: 200, body: searchBody(state) };
    }
    if (request.method === "GET" && segments.length === 4 && segments[2] === "cards") {
      const card = state.cards.find((entry) => entry.id === segments[3]);
      if (!card) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      return { status: 200, body: cardReadBody(state, card) };
    }
    if (request.method === "PATCH" && segments.length === 4 && segments[2] === "cards") {
      const card = state.cards.find((entry) => entry.id === segments[3]);
      if (!card) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      const body = request.body ?? {};
      if (body.title !== undefined) card.title = body.title;
      if (body.description !== undefined) card.description = body.description;
      if (body.laneId !== undefined) {
        card.laneId = body.laneId;
        if (body.deviceId) card.deviceId = body.deviceId;
        if (body.sessionId) card.sessionId = body.sessionId;
        if (body.sessionTitle) card.sessionTitle = body.sessionTitle;
      }
      card.updatedAt += 1;
      state.revision += 1;
      return { status: 200, body: mutationBody("update", state, card) };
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
    if (request.method === "POST" && segments.length === 5 && segments[2] === "cards" && segments[4] === "link") {
      const card = state.cards.find((entry) => entry.id === segments[3]);
      if (!card) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      const body = request.body ?? {};
      card.deviceId = body.deviceId;
      card.sessionId = body.sessionId;
      if (body.sessionTitle !== undefined) card.sessionTitle = body.sessionTitle;
      card.updatedAt += 1;
      state.revision += 1;
      return { status: 200, body: mutationBody("link", state, card) };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });
  return { baseUrl, requests };
}

function mutationDeps(baseUrl, overrides = {}) {
  return {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: fixedGit(),
    ...overrides,
  };
}

function resolveThen(respond) {
  return (request) => request.path === "/projects/resolve"
    ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
    : respond(request);
}

test("readKanbanCoreNoticeBoard maps only currentCard and sends identity headers", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview() };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

  assert.deepEqual(result, {
    ok: true,
    board: {
      projectDir: cwd,
      lanes: [
        { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
        { id: "lane-todo", name: "Todo", description: "Ready" },
      ],
      cards: [{
        id: "card-7",
        number: 7,
        title: "Card",
        description: "Body",
        laneId: "lane-todo",
        position: 0,
        sessionId: "session-1",
        sessionTitle: "Session",
        createdAt: 11,
        updatedAt: 22,
      }],
      cardPrefix: "PIW",
      nextCardNumber: 8,
      cardPrefixAliases: [],
    },
    revision: 12,
  });
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
  ]);
  assert.equal(requests[1].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(requests[1].headers["x-device-id"], DEVICE_ID);
  assert.equal(requests[1].headers["x-session-id"], "session-1");
  assert.equal(requests[1].headers["x-session-title"], undefined);
});

test("readKanbanCoreNoticeBoard returns no cards and nextCardNumber 1 without a currentCard", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, resolveThen(() => ({
    status: 200,
    body: coreOverview({ currentCard: null, totalCards: 0 }),
  })));

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.cards, []);
  assert.equal(result.board.nextCardNumber, 1);
  assert.equal(result.board.projectDir, cwd);
  assert.equal(result.revision, 12);
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
  ]);
});

test("readKanbanCoreNoticeBoard answers the empty board for board-not-found without POSTing /boards", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } }
    : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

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
  });
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [["POST", "/projects/resolve"]]);
  assert.equal(requests.some((request) => request.path === "/boards"), false);
});

test("readKanbanCoreNoticeBoard maps lane instructions and notice settings", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) {
      return {
        status: 200,
        body: coreOverview({
          noticeTemplate: "Board line {cardKey}",
          noticeReminderTurns: 4,
          lanes: [
            { id: "lane-backlog", name: "Backlog", description: "Waiting", instructions: "", fixed: true, cardCount: 0 },
            { id: "lane-todo", name: "Todo", description: "Ready", instructions: "Run the suite first.", cardCount: 1 },
          ],
        }),
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.lanes, [
    { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
    { id: "lane-todo", name: "Todo", description: "Ready", instructions: "Run the suite first." },
  ]);
  assert.deepEqual(result.board.notice, { template: "Board line {cardKey}", reminderTurns: 4 });
});

test("readKanbanCoreNoticeBoard includes the delegator card from the sessionId filter", async (t) => {
  const cwd = fixtureCwd(t);
  const currentCard = coreCard({
    id: "card-child", number: 8, key: "PIW-8", title: "Child card", sessionId: "child-session", sessionTitle: "Child",
  });
  const parentCard = coreCard({
    id: "card-parent", number: 9, key: "PIW-9", title: "Parent card", description: "Parent body",
    laneId: "lane-plan", position: 0, sessionId: "parent-session", sessionTitle: "Parent", createdAt: 33, updatedAt: 44,
  });
  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) {
      return {
        status: 200,
        body: coreOverview({
          currentCard,
          totalCards: 2,
          lanes: [
            { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true, cardCount: 0 },
            { id: "lane-todo", name: "Todo", description: "Ready", cardCount: 1 },
            { id: "lane-plan", name: "Plan", description: "Planned", cardCount: 1 },
          ],
        }),
      };
    }
    if (request.path === `/boards/${BOARD_ID}/cards?sessionId=parent-session&limit=1`) {
      return {
        status: 200,
        body: {
          ok: true,
          action: "search",
          boardId: BOARD_ID,
          lanes: [{ id: "lane-plan", name: "Plan", cardCount: 1 }],
          cards: [summaryFromCard(parentCard)],
          matched: 1,
          total: 2,
          hasMore: false,
          currentCardId: currentCard.id,
          revision: 12,
        },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "child-session", deviceId: DEVICE_ID, delegatedFrom: "parent-session" },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.cards, [
    {
      id: "card-child", number: 8, title: "Child card", description: "Body", laneId: "lane-todo", position: 0,
      sessionId: "child-session", sessionTitle: "Child", createdAt: 11, updatedAt: 22,
    },
    {
      id: "card-parent", number: 9, title: "Parent card", description: "Parent body", laneId: "lane-plan", position: 0,
      sessionId: "parent-session", sessionTitle: "Parent", createdAt: 33, updatedAt: 44,
    },
  ]);
  assert.equal(result.board.nextCardNumber, 10);
  const lookup = requests.filter((request) => request.path.includes(`/boards/${BOARD_ID}/cards?`));
  assert.equal(lookup.length, 1);
  const url = new URL(lookup[0].path, "http://example.test");
  assert.equal(url.searchParams.get("sessionId"), "parent-session");
  assert.equal(url.searchParams.get("limit"), "1");
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
    ["GET", `/boards/${BOARD_ID}/cards?sessionId=parent-session&limit=1`],
  ]);
});

test("readKanbanCoreNoticeBoard dedupes a delegator card that is also the currentCard", async (t) => {
  const cwd = fixtureCwd(t);
  const currentCard = coreCard();
  const { baseUrl } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview({ currentCard }) };
    if (request.path === `/boards/${BOARD_ID}/cards?sessionId=parent-session&limit=1`) {
      return {
        status: 200,
        body: {
          ok: true,
          action: "search",
          boardId: BOARD_ID,
          lanes: [{ id: "lane-todo", name: "Todo", cardCount: 1 }],
          cards: [summaryFromCard(coreCard({ title: "Parent view", sessionId: "parent-session" }))],
          matched: 1,
          total: 1,
          hasMore: false,
          currentCardId: currentCard.id,
          revision: 12,
        },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID, delegatedFrom: "parent-session" },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

  assert.equal(result.ok, true);
  assert.equal(result.board.cards.length, 1);
  assert.equal(result.board.cards[0].id, "card-7");
  assert.equal(result.board.cards[0].title, "Card");
});

test("readKanbanCoreNoticeBoard makes no sessionId lookup without a delegator", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview() };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));
  const deps = { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() };

  const plain = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID },
    deps,
  );
  const blank = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "session-1", deviceId: DEVICE_ID, delegatedFrom: "   " },
    deps,
  );

  assert.equal(plain.ok, true);
  assert.equal(blank.ok, true);
  assert.equal(plain.board.cards.length, 1);
  assert.equal(blank.board.cards.length, 1);
  assert.equal(requests.some((request) => request.path.includes("sessionId=")), false);
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
  ]);
});

test("readKanbanCoreNoticeBoard keeps only the current card when the delegator lookup misses", async (t) => {
  const cwd = fixtureCwd(t);
  const currentCard = coreCard({
    id: "card-child", number: 8, key: "PIW-8", title: "Child card", sessionId: "child-session", sessionTitle: "Child",
  });
  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) return { status: 200, body: coreOverview({ currentCard }) };
    if (request.path === `/boards/${BOARD_ID}/cards?sessionId=parent-session&limit=1`) {
      return {
        status: 200,
        body: {
          ok: true,
          action: "search",
          boardId: BOARD_ID,
          lanes: [],
          cards: [],
          matched: 0,
          total: 1,
          hasMore: false,
          currentCardId: currentCard.id,
          revision: 12,
        },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));

  const result = await boardModule.readKanbanCoreNoticeBoard(
    cwd,
    { sessionId: "child-session", deviceId: DEVICE_ID, delegatedFrom: "parent-session" },
    { config: { baseUrl, apiKey: API_KEY }, runGit: fixedGit() },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.cards, [{
    id: "card-child", number: 8, title: "Child card", description: "Body", laneId: "lane-todo", position: 0,
    sessionId: "child-session", sessionTitle: "Child", createdAt: 11, updatedAt: 22,
  }]);
  assert.equal(result.board.nextCardNumber, 9);
  assert.equal(requests.filter((request) => request.path.includes("/cards?sessionId=")).length, 1);
});

test("extension notice uses the kanban-core notice snapshot", async (t) => {
  const { project, agentDir } = fixtureProject(t);
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) {
      return {
        status: 200,
        body: coreOverview({
          currentCard: coreCard({ description: "Body\n![shot](/boards/board-1/attachments/att-1)" }),
        }),
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));
  process.env.KANBAN_CORE_API_KEY = API_KEY;
  process.env.KANBAN_CORE_BASE_URL = baseUrl;
  t.after(() => {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  let beforeAgentStart;
  const extension = createKanbanExtension();
  await extension.factory({
    registerTool: () => {},
    on: (event, handler) => {
      if (event === "before_agent_start") beforeAgentStart = handler;
    },
    sendMessage: () => {},
  });
  const ctx = {
    cwd: project,
    sessionManager: {
      getSessionId: () => "session-1",
      getSessionName: () => "Session",
      getEntries: () => [],
      buildContextEntries: () => [],
    },
    isIdle: () => true,
  };
  const notice = await beforeAgentStart({}, ctx);

  assert.equal(notice.message.customType, KANBAN_CARD_NOTICE_TYPE);
  assert.equal(notice.message.display, false);
  assert.match(notice.message.content, /Kanban: this session is on card PIW-7 in Todo \(lane-todo\)/);
  assert.match(notice.message.content, /Kanban: this card has 1 image attachment\(s\): att-1\. Use the kanban tool with action "read-attachment" and the attachmentId to view one; when called from codemode, pass the returned image block to `image\(result\)`\./);
  assert.match(notice.message.content, /Kanban lanes in board order: lane-backlog,lane-todo/);
  assert.doesNotMatch(notice.message.content, /Kanban lane instructions/);
  const boardRequest = requests.find((request) => request.method === "GET" && request.path === `/boards/${BOARD_ID}`);
  assert.ok(boardRequest);
  assert.equal(boardRequest.headers["x-session-id"], "session-1");
  assert.equal(typeof boardRequest.headers["x-device-id"], "string");
  assert.notEqual(boardRequest.headers["x-device-id"].trim(), "");
});

test("extension notice uses the board's stored template and reminder from kanban-core", async (t) => {
  const { project, agentDir } = fixtureProject(t);
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const { baseUrl } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) {
      return {
        status: 200,
        body: coreOverview({ noticeTemplate: "PIW custom {cardKey} at {lane}.", noticeReminderTurns: 2 }),
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));
  process.env.KANBAN_CORE_API_KEY = API_KEY;
  process.env.KANBAN_CORE_BASE_URL = baseUrl;
  t.after(() => {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  let beforeAgentStart;
  const extension = createKanbanExtension();
  await extension.factory({
    registerTool: () => {},
    on: (event, handler) => {
      if (event === "before_agent_start") beforeAgentStart = handler;
    },
    sendMessage: () => {},
  });
  const ctx = {
    cwd: project,
    sessionManager: {
      getSessionId: () => "session-1",
      getSessionName: () => "Session",
      getEntries: () => [],
      buildContextEntries: () => [],
    },
    isIdle: () => true,
  };

  const first = await beforeAgentStart({}, ctx);
  assert.match(first.message.content, /^PIW custom PIW-7 at Todo\./);
  assert.doesNotMatch(first.message.content, /Kanban: this session is on card/);
  assert.equal(await beforeAgentStart({}, ctx), undefined, "an unchanged turn stays quiet");
  const reminder = await beforeAgentStart({}, ctx);
  assert.equal(reminder.message.content, "PIW custom PIW-7 at Todo.");
});

test("extension delegated notice resolves the delegator card from the sessionId filter", async (t) => {
  const { project, agentDir } = fixtureProject(t);
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const childId = "r15-child-delegated";
  const parentId = "r15-parent-delegated";
  const sessionsDir = join(agentDir, "sessions", "project");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(
    join(sessionsDir, `2026-01-01T00-00-00-000Z_${childId}.jsonl`),
    [
      JSON.stringify({ type: "session", version: 3, id: childId, timestamp: "2026-01-01T00:00:00.000Z", cwd: project }),
      JSON.stringify({
        type: "custom", customType: "pi-web:subagent", id: "meta", parentId: null, timestamp: "2026-01-01T00:00:00.000Z",
        data: {
          version: 1, parentSessionId: parentId, parentSessionPath: join(agentDir, "sessions", "parent.jsonl"),
          profile: "general", description: "helper", task: "help", createdAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    ].join("\n"),
  );

  const parentCard = coreCard({
    id: "card-parent", number: 9, key: "PIW-9", title: "Parent card", description: "Parent body",
    sessionId: parentId, sessionTitle: "Parent", laneId: "lane-todo", position: 0,
  });
  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.path === `/boards/${BOARD_ID}`) {
      return { status: 200, body: coreOverview({ currentCard: null, totalCards: 1 }) };
    }
    if (request.path === `/boards/${BOARD_ID}/cards?sessionId=${parentId}&limit=1`) {
      return {
        status: 200,
        body: {
          ok: true,
          action: "search",
          boardId: BOARD_ID,
          lanes: [{ id: "lane-todo", name: "Todo", cardCount: 1 }],
          cards: [summaryFromCard(parentCard)],
          matched: 1,
          total: 1,
          hasMore: false,
          currentCardId: null,
          revision: 12,
        },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));
  process.env.KANBAN_CORE_API_KEY = API_KEY;
  process.env.KANBAN_CORE_BASE_URL = baseUrl;
  t.after(() => {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  let beforeAgentStart;
  const extension = createKanbanExtension({ delegatedCard: true });
  await extension.factory({
    registerTool: () => {},
    on: (event, handler) => {
      if (event === "before_agent_start") beforeAgentStart = handler;
    },
    sendMessage: () => {},
  });
  const ctx = {
    cwd: project,
    sessionManager: {
      getSessionId: () => childId,
      getSessionName: () => "Child",
      getEntries: () => [],
      buildContextEntries: () => [],
    },
    isIdle: () => true,
  };
  const notice = await beforeAgentStart({}, ctx);

  assert.equal(notice.message.customType, KANBAN_CARD_NOTICE_TYPE);
  assert.equal(notice.message.display, false);
  assert.match(notice.message.content, /^Kanban: you are working on card PIW-9 in Todo \(lane-todo\), delegated by the session that owns it\./);
  assert.match(notice.message.content, /move it with kanban update passing cardId "PIW-9"/);
  assert.match(notice.message.content, /Kanban lanes in board order: lane-backlog,lane-todo/);
  assert.doesNotMatch(notice.message.content, /Kanban: this session is on card/);
  assert.equal(notice.message.details.card, "card-parent#lane-todo");
  const lookups = requests.filter((request) => request.path.includes("/cards?sessionId="));
  assert.equal(lookups.length, 1);
  const url = new URL(lookups[0].path, "http://example.test");
  assert.equal(url.searchParams.get("sessionId"), parentId);
  assert.equal(url.searchParams.get("limit"), "1");
});

test("extension tool update forwards the delegated session id only for a delegated session", async (t) => {
  const { project, agentDir } = fixtureProject(t);
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const childId = "r16-child-delegated";
  const parentId = "r16-parent-delegated";
  const plainId = "r16-plain-session";
  const sessionsDir = join(agentDir, "sessions", "project");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(
    join(sessionsDir, `2026-01-01T00-00-00-000Z_${childId}.jsonl`),
    [
      JSON.stringify({ type: "session", version: 3, id: childId, timestamp: "2026-01-01T00:00:00.000Z", cwd: project }),
      JSON.stringify({
        type: "custom", customType: "pi-web:subagent", id: "meta", parentId: null, timestamp: "2026-01-01T00:00:00.000Z",
        data: {
          version: 1, parentSessionId: parentId, parentSessionPath: join(agentDir, "sessions", "parent.jsonl"),
          profile: "general", description: "helper", task: "help", createdAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    ].join("\n"),
  );

  const parentCard = coreCard({
    id: "card-parent", number: 9, key: "PIW-9", title: "Parent card", description: "Parent body",
    sessionId: parentId, sessionTitle: "Parent", laneId: "lane-todo", position: 0,
  });
  let revision = 30;
  const { baseUrl, requests } = await startServer(t, resolveThen((request) => {
    if (request.method === "PATCH" && request.path === `/boards/${BOARD_ID}/cards/card-parent`) {
      const body = request.body ?? {};
      if (body.laneId === "lane-todo") {
        return {
          status: 422,
          body: { ok: false, code: "refused", error: "A delegated session may only move its delegator's card forward one lane." },
        };
      }
      revision += 1;
      const card = { ...parentCard, laneId: body.laneId ?? parentCard.laneId };
      const lane = card.laneId === "lane-plan"
        ? { id: "lane-plan", name: "Plan", description: "Planned" }
        : { id: "lane-todo", name: "Todo", description: "Ready" };
      return {
        status: 200,
        body: {
          ok: true,
          action: "update",
          boardId: BOARD_ID,
          card,
          lane,
          nextLaneId: card.laneId === "lane-plan" ? "lane-implement" : "lane-plan",
          currentCardId: null,
          revision,
        },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));
  process.env.KANBAN_CORE_API_KEY = API_KEY;
  process.env.KANBAN_CORE_BASE_URL = baseUrl;
  t.after(() => {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  const tools = [];
  const extension = createKanbanExtension();
  await extension.factory({
    registerTool: (definition) => tools.push(definition),
    on: () => {},
    sendMessage: () => {},
  });
  const [definition] = tools;
  assert.ok(definition);
  const ctxFor = (sessionId, name) => ({
    cwd: project,
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionName: () => name,
      getEntries: () => [],
      buildContextEntries: () => [],
    },
    isIdle: () => true,
  });

  const childCtx = ctxFor(childId, "Child");
  const moved = await definition.execute(
    "update-forward",
    { action: "update", cardId: "card-parent", laneId: "lane-plan" },
    undefined,
    undefined,
    childCtx,
  );
  assert.equal(moved.isError, false);
  assert.equal(moved.structuredContent.ok, true);
  assert.equal(moved.structuredContent.action, "update");
  const forward = requests.at(-1);
  assert.equal(forward.method, "PATCH");
  assert.equal(forward.path, `/boards/${BOARD_ID}/cards/card-parent`);
  assert.equal(forward.body.sessionId, childId);
  assert.equal(forward.body.sessionTitle, "Child");
  assert.equal(forward.body.delegatedFromSessionId, parentId);

  const refused = await definition.execute(
    "update-backward",
    { action: "update", cardId: "card-parent", laneId: "lane-todo" },
    undefined,
    undefined,
    childCtx,
  );
  assert.equal(refused.isError, true);
  assert.deepEqual(refused.structuredContent, {
    ok: false,
    code: "refused",
    error: "A delegated session may only move its delegator's card forward one lane.",
  });
  const backward = requests.at(-1);
  assert.equal(backward.method, "PATCH");
  assert.equal(backward.path, `/boards/${BOARD_ID}/cards/card-parent`);
  assert.equal(backward.body.delegatedFromSessionId, parentId);

  const plain = await definition.execute(
    "update-plain",
    { action: "update", cardId: "card-parent", laneId: "lane-plan" },
    undefined,
    undefined,
    ctxFor(plainId, "Plain"),
  );
  assert.equal(plain.isError, false);
  assert.equal(plain.structuredContent.ok, true);
  const plainRequest = requests.at(-1);
  assert.equal(plainRequest.method, "PATCH");
  assert.equal(plainRequest.path, `/boards/${BOARD_ID}/cards/card-parent`);
  assert.equal(plainRequest.body.sessionId, plainId);
  assert.equal("delegatedFromSessionId" in plainRequest.body, false);
});

test("attachKanbanCoreSessionCard links a picked card with identity and refreshes the board", async (t) => {
  const state = coreState({ cards: [coreCard({ deviceId: null, sessionId: null, sessionTitle: null })] });
  const { baseUrl, requests } = await coreWriteServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-1", sessionTitle: "  Session One  " },
    { cardId: "card-7" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, true);
  assert.equal(state.cards[0].sessionId, "session-1");
  assert.equal(result.revision, state.revision);
  const link = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/card-7/link`);
  assert.ok(link);
  assert.deepEqual(link.body, { deviceId: DEVICE_ID, sessionId: "session-1", sessionTitle: "Session One" });
  assert.deepEqual(requests.map((request) => [request.method, new URL(request.path, "http://x").pathname]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}/cards/card-7`],
    ["POST", `/boards/${BOARD_ID}/cards/card-7/link`],
    ["GET", `/boards/${BOARD_ID}`],
    ["GET", `/boards/${BOARD_ID}/cards`],
  ]);
});

test("attachKanbanCoreSessionCard refuses a picked card when the board does not exist", async (t) => {
  const { baseUrl, requests } = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } }
    : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-1", sessionTitle: "Session One" },
    { cardId: "card-7" },
    mutationDeps(baseUrl),
  );

  assert.deepEqual(result, { ok: false, code: "refused", error: ATTACH_REFUSED_ERROR });
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [["POST", "/projects/resolve"]]);
});

test("attachKanbanCoreSessionCard creates a lane pick with title, lane and identity", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreWriteServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-2", sessionTitle: "Fresh session" },
    { laneId: "lane-plan" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, true);
  assert.equal(result.board.cards.length, 1);
  assert.equal(result.board.cards[0].laneId, "lane-plan");
  assert.equal(state.cards[0].laneId, "lane-plan");
  assert.equal(state.cards[0].sessionId, "session-2");
  const create = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.ok(create);
  assert.deepEqual(create.body, {
    title: "Fresh session",
    laneId: "lane-plan",
    deviceId: DEVICE_ID,
    sessionId: "session-2",
    sessionTitle: "Fresh session",
  });
});

test("attachKanbanCoreSessionCard uses the session id as title and falls back to the first work lane", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreWriteServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-3", sessionTitle: "  " },
    { laneId: "" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, true);
  const create = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.deepEqual(create.body, {
    title: "session-3",
    laneId: "lane-todo",
    deviceId: DEVICE_ID,
    sessionId: "session-3",
    sessionTitle: "session-3",
  });
});

test("attachKanbanCoreSessionCard advances a backlog card one lane before claiming it", async (t) => {
  const card = coreCard({ id: "card-backlog", number: 1, key: "PIW-1", laneId: "lane-backlog", deviceId: null, sessionId: null, sessionTitle: null });
  const state = coreState({ cards: [card] });
  const { baseUrl, requests } = await coreWriteServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-1", sessionTitle: "Session One" },
    { cardId: "card-backlog" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, true);
  assert.equal(state.cards[0].laneId, "lane-todo");
  assert.equal(state.cards[0].sessionId, "session-1");
  assert.equal(state.cards[0].sessionTitle, "Session One");
  const patch = requests.find((request) => request.method === "PATCH");
  assert.ok(patch);
  assert.deepEqual(patch.body, {
    laneId: "lane-todo",
    deviceId: DEVICE_ID,
    sessionId: "session-1",
    sessionTitle: "Session One",
  });
  assert.equal(requests.some((request) => request.method === "POST" && new URL(request.path, "http://x").pathname.endsWith("/link")), false);
});

test("attachKanbanCoreSessionCard refuses a card already linked to another session without writing", async (t) => {
  const state = coreState({ cards: [coreCard({ deviceId: "other-device", sessionId: "other-session", sessionTitle: "Other" })] });
  const { baseUrl, requests } = await coreWriteServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-1", sessionTitle: "Session One" },
    { cardId: "card-7" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, false);
  assert.equal(result.code, "refused");
  assert.match(result.error, /already linked/);
  assert.equal(requests.some((request) => (request.method === "POST" || request.method === "PATCH") && new URL(request.path, "http://x").pathname.startsWith(`/boards/${BOARD_ID}/cards`)), false);
  assert.equal(state.cards[0].sessionId, "other-session");
});

test("attachKanbanCoreSessionCard falls back to the first work lane for an unknown lane pick", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreWriteServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-1", sessionTitle: "Session One" },
    { laneId: "lane-gone" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, true);
  assert.equal(state.cards[0].laneId, "lane-todo");
  const create = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.equal(create.body.laneId, "lane-todo");
});

test("attachKanbanCoreSessionCard reuses the session's existing card on a retried lane pick", async (t) => {
  const state = coreState({ cards: [coreCard({ deviceId: DEVICE_ID, sessionId: "session-2", sessionTitle: "Fresh session" })] });
  const overview = { ...overviewBody(state), currentCard: state.cards[0] };
  const { baseUrl, requests } = await coreWriteServer(t, state, (request) => {
    if (request.method === "GET" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`) {
      return { status: 200, body: overview };
    }
    return undefined;
  });
  const cwd = fixtureCwd(t);

  const result = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-2", sessionTitle: "Fresh session" },
    { laneId: "lane-plan" },
    mutationDeps(baseUrl),
  );

  assert.equal(result.ok, true);
  assert.equal(state.cards.length, 1);
  assert.equal(requests.some((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`), false);
});

test("attachKanbanCoreSessionCard maps failures and never leaks the api key", async (t) => {
  let reply = { status: 500, body: { ok: false, code: "internal", error: "unset" } };
  const state = coreState();
  const { baseUrl } = await startServer(t, resolveThen((request) => {
    const path = new URL(request.path, "http://x").pathname;
    if (path.startsWith(`/boards/${BOARD_ID}/cards/card-7`)) return reply;
    if (request.method === "POST" && path === `/boards/${BOARD_ID}/cards`) return reply;
    if (request.method === "GET" && path === `/boards/${BOARD_ID}`) return { status: 200, body: overviewBody(state) };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));
  const cwd = fixtureCwd(t);
  const deps = mutationDeps(baseUrl);
  const cases = [
    { status: 422, coreCode: "refused", expected: "refused", error: "Card not found in this board." },
    { status: 401, coreCode: "unauthorized", expected: "refused", error: "Missing or invalid bearer token." },
    { status: 412, coreCode: "revision-conflict", expected: "refused", error: "The board has changed since revision 42." },
    { status: 423, coreCode: "locked", expected: "locked", error: "Another process is writing the kanban board." },
  ];

  for (const item of cases) {
    reply = { status: item.status, body: { ok: false, code: item.coreCode, error: item.error } };
    const linked = await mutations.attachKanbanCoreSessionCard(
      cwd,
      { sessionId: "session-1", sessionTitle: "Session" },
      { cardId: "card-7" },
      deps,
    );
    assert.deepEqual(linked, { ok: false, code: item.expected, error: item.error });
    const created = await mutations.attachKanbanCoreSessionCard(
      cwd,
      { sessionId: "session-1", sessionTitle: "Session" },
      { laneId: "lane-todo" },
      deps,
    );
    assert.deepEqual(created, { ok: false, code: item.expected, error: item.error });
    assert.equal(JSON.stringify(linked).includes(API_KEY), false);
    assert.equal(JSON.stringify(created).includes(API_KEY), false);
  }

  reply = { status: 422, body: { ok: false, code: "refused", error: `failed with ${API_KEY}` } };
  const redacted = await mutations.attachKanbanCoreSessionCard(
    cwd,
    { sessionId: "session-1", sessionTitle: "Session" },
    { cardId: "card-7" },
    deps,
  );
  assert.deepEqual(redacted, { ok: false, code: "refused", error: "failed with [redacted]" });
});
