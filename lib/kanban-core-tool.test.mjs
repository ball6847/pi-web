import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { executeKanbanCoreToolRequest } = await jiti.import("./kanban-core-tool.ts");
const { parseKanbanToolRequest } = await jiti.import("./kanban-tool-domain.ts");

const API_KEY = "secret-token";
const DEVICE_ID = "dev-test";
const REMOTE = "git@example.test:owner/repo.git";
const BOARD_ID = "board-1";
const NO_REMOTE_ERROR = "No git remote found for this project. kanban-core identifies boards by git remote URL; add a remote and retry.";
const ACTOR = { sessionId: "session-1", sessionTitle: "Session" };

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
    if (reply?.raw !== undefined) {
      res.writeHead(reply.status ?? 200, reply.headers ?? { "content-type": "text/plain" });
      res.end(reply.raw);
      return;
    }
    res.writeHead(reply?.status ?? 200, reply?.headers ?? { "content-type": "application/json" });
    res.end(JSON.stringify(reply?.body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

function fixtureCwd(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "kanban-core-tool-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function resolveThen(respond) {
  return (request) => request.path === "/projects/resolve"
    ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
    : respond(request);
}

async function toolFixture(t, respond, overrides = {}) {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, resolveThen(respond));
  const deps = {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
    ...overrides,
  };
  return { cwd, deps, requests, baseUrl };
}

function coreCard(overrides = {}) {
  return {
    id: "card-1",
    number: 7,
    key: "PIW-7",
    title: "Card",
    description: "Body",
    laneId: "lane-todo",
    deviceId: DEVICE_ID,
    sessionId: "session-1",
    sessionTitle: "Session",
    createdAt: 11,
    updatedAt: 22,
    ...overrides,
  };
}

function coreLane(overrides = {}) {
  return {
    id: "lane-todo",
    name: "Todo",
    description: "Ready",
    ...overrides,
  };
}

function coreComment(overrides = {}) {
  return {
    id: "comment-1",
    cardId: "card-1",
    author: "agent",
    sessionId: "session-1",
    sessionTitle: "Session",
    body: "Note",
    createdAt: 33,
    attachments: [],
    ...overrides,
  };
}

test("read overview maps BoardOverview and sends only read identity headers", async (t) => {
  const overview = {
    ok: true,
    action: "read",
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true, cardCount: 1 },
      { id: "lane-todo", name: "Todo", description: "Ready", cardCount: 2 },
    ],
    totalCards: 3,
    currentCard: coreCard(),
    revision: 12,
  };
  const f = await toolFixture(t, () => ({ status: 200, body: overview }));

  const result = await executeKanbanCoreToolRequest(f.cwd, ACTOR, { action: "read" }, f.deps);

  assert.deepEqual(result, {
    ok: true,
    action: "read",
    projectDir: f.cwd,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true, cardCount: 1 },
      { id: "lane-todo", name: "Todo", description: "Ready", cardCount: 2 },
    ],
    totalCards: 3,
    currentCard: {
      id: "card-1",
      number: 7,
      key: "PIW-7",
      title: "Card",
      description: "Body",
      laneId: "lane-todo",
      sessionId: "session-1",
      sessionTitle: "Session",
      createdAt: 11,
      updatedAt: 22,
    },
    revision: 12,
  });
  assert.equal("deviceId" in result.currentCard, false);
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}`],
  ]);
  assert.deepEqual(f.requests[0].body, { remoteUrl: REMOTE });
  assert.equal(f.requests[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(f.requests[1].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(f.requests[1].headers["x-device-id"], DEVICE_ID);
  assert.equal(f.requests[1].headers["x-session-id"], ACTOR.sessionId);
  assert.equal(f.requests[1].headers["x-session-title"], undefined);
});

test("read card maps CardRead fields including comments and activity", async (t) => {
  const cardRead = {
    ok: true,
    action: "read",
    boardId: BOARD_ID,
    card: coreCard(),
    lane: coreLane({ instructions: "Keep it moving", fixed: true }),
    nextLaneId: "lane-plan",
    currentCardId: "card-1",
    revision: 15,
    comments: [coreComment(), coreComment({ id: "comment-2", author: "user", sessionId: null, sessionTitle: null, body: "Second", createdAt: 34 })],
    commentCount: 4,
    activity: [
      { kind: "created", at: 41 },
      { kind: "moved", at: 44, from: "Todo", to: "Plan", actor: "Session" },
    ],
    activityTotal: 9,
  };
  const f = await toolFixture(t, () => ({ status: 200, body: cardRead }));

  const result = await executeKanbanCoreToolRequest(f.cwd, ACTOR, { action: "read", cardId: "PIW-7" }, f.deps);

  assert.deepEqual(result, {
    ok: true,
    action: "read",
    projectDir: f.cwd,
    card: {
      id: "card-1",
      number: 7,
      key: "PIW-7",
      title: "Card",
      description: "Body",
      laneId: "lane-todo",
      sessionId: "session-1",
      sessionTitle: "Session",
      createdAt: 11,
      updatedAt: 22,
    },
    lane: { id: "lane-todo", name: "Todo", description: "Ready", instructions: "Keep it moving", fixed: true },
    nextLaneId: "lane-plan",
    currentCardId: "card-1",
    revision: 15,
    comments: [
      coreComment(),
      coreComment({ id: "comment-2", author: "user", sessionId: null, sessionTitle: null, body: "Second", createdAt: 34 }),
    ],
    commentCount: 4,
    attachments: [],
    activity: [
      { kind: "created", at: 41 },
      { kind: "moved", at: 44, from: "Todo", to: "Plan", actor: "Session" },
    ],
    activityTotal: 9,
  });
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}/cards/PIW-7`],
  ]);
  assert.equal(f.requests[1].headers["x-device-id"], DEVICE_ID);
  assert.equal(f.requests[1].headers["x-session-id"], ACTOR.sessionId);
  assert.equal(f.requests[1].headers["x-session-title"], undefined);
});

test("read card aggregates description and comment attachments with metadata", async (t) => {
  const attachment = { id: "att-c1", boardId: BOARD_ID, contentType: "image/webp", size: 456, url: `/boards/${BOARD_ID}/attachments/att-c1` };
  const cardRead = {
    ok: true,
    action: "read",
    boardId: BOARD_ID,
    card: coreCard({ description: `Text\n![shot](/boards/${BOARD_ID}/attachments/att-1)\n![again](/boards/${BOARD_ID}/attachments/att-1)` }),
    lane: coreLane(),
    nextLaneId: "lane-plan",
    currentCardId: "card-1",
    revision: 15,
    comments: [
      coreComment({ id: "comment-1", attachments: [attachment] }),
      coreComment({ id: "comment-2", createdAt: 34, attachments: undefined }),
    ],
    commentCount: 2,
    activity: [],
    activityTotal: 0,
  };
  const f = await toolFixture(t, () => ({ status: 200, body: cardRead }));

  const result = await executeKanbanCoreToolRequest(f.cwd, ACTOR, { action: "read", cardId: "card-1" }, f.deps);

  assert.equal(result.ok, true);
  assert.deepEqual(result.attachments, [
    { id: "att-1", url: `/boards/${BOARD_ID}/attachments/att-1`, alt: "shot", source: "description" },
    { id: "att-c1", url: `/boards/${BOARD_ID}/attachments/att-c1`, source: "comment", contentType: "image/webp", size: 456, commentId: "comment-1" },
  ]);
  assert.deepEqual(result.comments[0].attachments, [attachment]);
  assert.deepEqual(result.comments[1].attachments, []);
});

test("read-attachment downloads an image and returns base64 bytes plus metadata", async (t) => {
  const bytes = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
  const f = await toolFixture(t, (request) => {
    if (request.path === `/boards/${BOARD_ID}/attachments/att-1`) {
      return { status: 200, headers: { "content-type": "image/png" }, raw: bytes };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const result = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "read-attachment", attachmentId: "att-1" },
    f.deps,
  );

  assert.deepEqual(result, {
    ok: true,
    action: "read-attachment",
    projectDir: f.cwd,
    attachmentId: "att-1",
    contentType: "image/png",
    size: bytes.byteLength,
    url: `/boards/${BOARD_ID}/attachments/att-1`,
    image: { data: bytes.toString("base64"), mimeType: "image/png" },
  });
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}/attachments/att-1`],
  ]);
  assert.equal(f.requests[1].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(f.requests[1].headers.accept, "image/*");
});

test("read-attachment resolves an explicit cross-project cwd for reads without creating a board", async (t) => {
  const other = fixtureCwd(t);
  const bytes = Buffer.from([1, 2, 3, 4]);
  const f = await toolFixture(t, (request) => {
    if (request.path === `/boards/${BOARD_ID}/attachments/att-1`) {
      return { status: 200, headers: { "content-type": "image/gif" }, raw: bytes };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });
  const resolverReads = [];
  const resolver = {
    resolveBoardId: async () => ({ ok: true, data: { boardId: BOARD_ID } }),
    ensureBoard: async () => ({ ok: true, data: { boardId: BOARD_ID } }),
    boardForCwd: async (cwd, options) => {
      resolverReads.push({ cwd, create: options.create });
      return { ok: true, data: { boardId: BOARD_ID, remoteUrl: null, source: "bound" } };
    },
  };

  const result = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "read-attachment", attachmentId: "att-1", cwd: other },
    { ...f.deps, resolver },
  );

  assert.equal(result.ok, true);
  assert.equal(result.projectDir, other);
  assert.deepEqual(resolverReads, [{ cwd: other, create: false }]);
  assert.equal(f.requests.some((request) => request.path === "/projects/resolve"), false);
});

test("read-attachment maps download failures and refuses non-image content", async (t) => {
  let reply = {
    status: 404,
    body: { ok: false, code: "attachment-not-found", error: "Attachment not found." },
  };
  const f = await toolFixture(t, (request) => {
    if (request.path === `/boards/${BOARD_ID}/attachments/att-1`) return reply;
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });

  const missing = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "read-attachment", attachmentId: "att-1" },
    f.deps,
  );
  assert.deepEqual(missing, { ok: false, code: "refused", error: "Attachment not found." });

  reply = { status: 200, headers: { "content-type": "application/pdf" }, raw: Buffer.from("%PDF") };
  const notImage = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "read-attachment", attachmentId: "att-1" },
    f.deps,
  );
  assert.equal(notImage.ok, false);
  assert.equal(notImage.code, "refused");
  assert.match(notImage.error, /not an image/);
  assert.equal(JSON.stringify(notImage).includes("JVBERi0"), false);
});

test("search sends query parameters and maps SearchResult", async (t) => {
  const searchResult = {
    ok: true,
    action: "search",
    boardId: BOARD_ID,
    lanes: [{ id: "lane-todo", name: "Todo", cardCount: 4 }],
    cards: [
      { id: "card-1", key: "PIW-7", title: "Card", laneId: "lane-todo", linked: true, excerpt: "Find me" },
      { id: "card-2", key: "PIW-8", title: "Other", laneId: "lane-plan", excerpt: "Second" },
    ],
    matched: 4,
    total: 10,
    hasMore: true,
    hint: "2 of 4 matches shown; narrow with query or laneId, or raise limit (max 50).",
    currentCardId: "card-1",
    revision: 20,
  };
  const f = await toolFixture(t, () => ({ status: 200, body: searchResult }));

  const result = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "search", query: "deploy plan & more", laneId: "lane-todo", limit: 5 },
    f.deps,
  );

  assert.deepEqual(result, {
    ok: true,
    action: "search",
    projectDir: f.cwd,
    lanes: [{ id: "lane-todo", name: "Todo", cardCount: 4 }],
    cards: [
      { id: "card-1", key: "PIW-7", title: "Card", laneId: "lane-todo", linked: true, excerpt: "Find me" },
      { id: "card-2", key: "PIW-8", title: "Other", laneId: "lane-plan", excerpt: "Second" },
    ],
    matched: 4,
    total: 10,
    hasMore: true,
    hint: "2 of 4 matches shown; narrow with query or laneId, or raise limit (max 50).",
    currentCardId: "card-1",
    revision: 20,
  });
  const url = new URL(f.requests[1].path, "http://example.test");
  assert.equal(url.pathname, `/boards/${BOARD_ID}/cards`);
  assert.equal(url.searchParams.get("query"), "deploy plan & more");
  assert.equal(url.searchParams.get("laneId"), "lane-todo");
  assert.equal(url.searchParams.get("limit"), "5");
  assert.equal(f.requests[1].headers["x-device-id"], DEVICE_ID);
  assert.equal(f.requests[1].headers["x-session-id"], ACTOR.sessionId);
  assert.equal(f.requests[1].headers["x-session-title"], undefined);
});

test("create posts the card body with identity and maps CardMutation", async (t) => {
  const mutation = {
    ok: true,
    action: "create",
    boardId: BOARD_ID,
    card: coreCard({ title: "New card", description: "Details", laneId: "lane-todo" }),
    lane: coreLane(),
    nextLaneId: "lane-plan",
    currentCardId: "card-1",
    revision: 21,
  };
  const f = await toolFixture(t, () => ({ status: 201, body: mutation }));

  const result = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "create", title: "New card", description: "Details", laneId: "lane-todo" },
    f.deps,
  );

  assert.deepEqual(result, {
    ok: true,
    action: "create",
    projectDir: f.cwd,
    card: {
      id: "card-1",
      number: 7,
      key: "PIW-7",
      title: "New card",
      description: "Details",
      laneId: "lane-todo",
      sessionId: "session-1",
      sessionTitle: "Session",
      createdAt: 11,
      updatedAt: 22,
    },
    lane: { id: "lane-todo", name: "Todo", description: "Ready" },
    nextLaneId: "lane-plan",
    currentCardId: "card-1",
    revision: 21,
  });
  assert.equal(f.requests[1].method, "POST");
  assert.equal(f.requests[1].path, `/boards/${BOARD_ID}/cards`);
  assert.deepEqual(f.requests[1].body, {
    title: "New card",
    description: "Details",
    laneId: "lane-todo",
    deviceId: DEVICE_ID,
    sessionId: ACTOR.sessionId,
    sessionTitle: ACTOR.sessionTitle,
  });
});

test("update with cardId patches the card path with only provided fields plus identity", async (t) => {
  const mutation = {
    ok: true,
    action: "update",
    boardId: BOARD_ID,
    card: coreCard({ title: "Renamed", description: "", laneId: "lane-plan" }),
    lane: coreLane({ id: "lane-plan", name: "Plan", description: "Planned" }),
    nextLaneId: "lane-implement",
    currentCardId: "card-1",
    revision: 22,
  };
  const f = await toolFixture(t, () => ({ status: 200, body: mutation }));

  const result = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "update", cardId: "PIW-7", title: "Renamed", description: "", laneId: "lane-plan" },
    f.deps,
  );

  assert.deepEqual(result, {
    ok: true,
    action: "update",
    projectDir: f.cwd,
    card: {
      id: "card-1",
      number: 7,
      key: "PIW-7",
      title: "Renamed",
      description: "",
      laneId: "lane-plan",
      sessionId: "session-1",
      sessionTitle: "Session",
      createdAt: 11,
      updatedAt: 22,
    },
    lane: { id: "lane-plan", name: "Plan", description: "Planned" },
    nextLaneId: "lane-implement",
    currentCardId: "card-1",
    revision: 22,
  });
  assert.equal(f.requests[1].method, "PATCH");
  assert.equal(f.requests[1].path, `/boards/${BOARD_ID}/cards/PIW-7`);
  assert.deepEqual(f.requests[1].body, {
    title: "Renamed",
    description: "",
    laneId: "lane-plan",
    deviceId: DEVICE_ID,
    sessionId: ACTOR.sessionId,
    sessionTitle: ACTOR.sessionTitle,
  });
});

test("update without cardId patches current-card and sends delegatedFromSessionId", async (t) => {
  const mutation = {
    ok: true,
    action: "update",
    boardId: BOARD_ID,
    card: coreCard({ sessionId: "child-session", sessionTitle: "Child", laneId: "lane-plan" }),
    lane: coreLane({ id: "lane-plan", name: "Plan", description: "Planned" }),
    nextLaneId: "lane-implement",
    currentCardId: "card-1",
    revision: 23,
  };
  const f = await toolFixture(t, () => ({ status: 200, body: mutation }));
  const actor = { sessionId: "child-session", sessionTitle: "Child", delegatedFrom: "parent-session" };

  const result = await executeKanbanCoreToolRequest(
    f.cwd,
    actor,
    { action: "update", laneId: "lane-plan" },
    f.deps,
  );

  assert.equal(result.ok, true);
  assert.equal(result.action, "update");
  assert.equal(result.card.key, "PIW-7");
  assert.equal(result.revision, 23);
  assert.equal(f.requests[1].method, "PATCH");
  assert.equal(f.requests[1].path, `/boards/${BOARD_ID}/current-card`);
  assert.deepEqual(f.requests[1].body, {
    laneId: "lane-plan",
    deviceId: DEVICE_ID,
    sessionId: "child-session",
    sessionTitle: "Child",
    delegatedFromSessionId: "parent-session",
  });
});

test("delegated update by cardId forwards delegatedFromSessionId and maps a 422 refusal", async (t) => {
  let reply = {
    status: 200,
    body: {
      ok: true,
      action: "update",
      boardId: BOARD_ID,
      card: coreCard({ sessionId: "parent-session", sessionTitle: "Parent", laneId: "lane-plan" }),
      lane: coreLane({ id: "lane-plan", name: "Plan", description: "Planned" }),
      nextLaneId: "lane-implement",
      currentCardId: null,
      revision: 24,
    },
  };
  const f = await toolFixture(t, () => reply);
  const actor = { sessionId: "child-session", sessionTitle: "Child", delegatedFrom: "parent-session" };

  const moved = await executeKanbanCoreToolRequest(
    f.cwd,
    actor,
    { action: "update", cardId: "PIW-7", laneId: "lane-plan" },
    f.deps,
  );

  assert.equal(moved.ok, true);
  assert.equal(moved.action, "update");
  assert.equal(f.requests[1].method, "PATCH");
  assert.equal(f.requests[1].path, `/boards/${BOARD_ID}/cards/PIW-7`);
  assert.deepEqual(f.requests[1].body, {
    laneId: "lane-plan",
    deviceId: DEVICE_ID,
    sessionId: "child-session",
    sessionTitle: "Child",
    delegatedFromSessionId: "parent-session",
  });

  reply = {
    status: 422,
    body: { ok: false, code: "refused", error: "A delegated session may only move its delegator's card forward one lane." },
  };
  const refused = await executeKanbanCoreToolRequest(
    f.cwd,
    actor,
    { action: "update", cardId: "PIW-7", laneId: "lane-todo" },
    f.deps,
  );

  assert.deepEqual(refused, {
    ok: false,
    code: "refused",
    error: "A delegated session may only move its delegator's card forward one lane.",
  });
  assert.equal(f.requests.at(-1).method, "PATCH");
  assert.equal(f.requests.at(-1).body.delegatedFromSessionId, "parent-session");
});

test("create and comment omit delegatedFromSessionId because their schemas reject it", async (t) => {
  const f = await toolFixture(t, (request) => {
    if (request.path.endsWith("/comments")) {
      return {
        status: 201,
        body: {
          ok: true,
          action: "comment",
          boardId: BOARD_ID,
          comment: coreComment({ body: "Delegated note" }),
          card: coreCard({ sessionId: "parent-session", sessionTitle: "Parent" }),
          lane: coreLane(),
          nextLaneId: "lane-plan",
          currentCardId: null,
          revision: 25,
        },
      };
    }
    return {
      status: 201,
      body: {
        ok: true,
        action: "create",
        boardId: BOARD_ID,
        card: coreCard({ title: "Delegated create", sessionId: "child-session" }),
        lane: coreLane(),
        nextLaneId: "lane-plan",
        currentCardId: null,
        revision: 25,
      },
    };
  });
  const actor = { sessionId: "child-session", sessionTitle: "Child", delegatedFrom: "parent-session" };

  const created = await executeKanbanCoreToolRequest(
    f.cwd,
    actor,
    { action: "create", title: "Delegated create" },
    f.deps,
  );
  const commented = await executeKanbanCoreToolRequest(
    f.cwd,
    actor,
    { action: "comment", cardId: "PIW-7", body: "Delegated note" },
    f.deps,
  );

  assert.equal(created.ok, true);
  assert.equal(commented.ok, true);
  const createRequest = f.requests.find((request) => request.method === "POST" && request.path === `/boards/${BOARD_ID}/cards`);
  const commentRequest = f.requests.find((request) => request.method === "POST" && request.path === `/boards/${BOARD_ID}/cards/PIW-7/comments`);
  assert.ok(createRequest);
  assert.ok(commentRequest);
  assert.deepEqual(createRequest.body, {
    title: "Delegated create",
    deviceId: DEVICE_ID,
    sessionId: "child-session",
    sessionTitle: "Child",
  });
  assert.deepEqual(commentRequest.body, {
    body: "Delegated note",
    deviceId: DEVICE_ID,
    sessionId: "child-session",
    sessionTitle: "Child",
  });
  assert.equal("delegatedFromSessionId" in createRequest.body, false);
  assert.equal("delegatedFromSessionId" in commentRequest.body, false);
});

test("comment uses card and current-card endpoints with body identity and maps CommentResult", async (t) => {
  const f = await toolFixture(t, (request) => ({
    status: 201,
    body: {
      ok: true,
      action: "comment",
      boardId: BOARD_ID,
      comment: coreComment({ body: request.body.body }),
      card: coreCard(),
      lane: coreLane(),
      nextLaneId: "lane-plan",
      currentCardId: "card-1",
      revision: 24,
    },
  }));

  const onCard = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "comment", cardId: "PIW-7", body: "Looks good" },
    f.deps,
  );
  const onCurrent = await executeKanbanCoreToolRequest(
    f.cwd,
    ACTOR,
    { action: "comment", body: "Current note" },
    f.deps,
  );

  assert.deepEqual(onCard, {
    ok: true,
    action: "comment",
    projectDir: f.cwd,
    comment: coreComment({ body: "Looks good" }),
    card: {
      id: "card-1",
      number: 7,
      key: "PIW-7",
      title: "Card",
      description: "Body",
      laneId: "lane-todo",
      sessionId: "session-1",
      sessionTitle: "Session",
      createdAt: 11,
      updatedAt: 22,
    },
    lane: { id: "lane-todo", name: "Todo", description: "Ready" },
    nextLaneId: "lane-plan",
    currentCardId: "card-1",
    revision: 24,
  });
  assert.equal(onCurrent.ok, true);
  assert.equal(onCurrent.action, "comment");
  assert.equal(onCurrent.comment.body, "Current note");
  const actionRequests = f.requests.filter((request) => request.path !== "/projects/resolve");
  assert.deepEqual(actionRequests.map((request) => [request.method, request.path]), [
    ["POST", `/boards/${BOARD_ID}/cards/PIW-7/comments`],
    ["POST", `/boards/${BOARD_ID}/current-card/comments`],
  ]);
  assert.deepEqual(actionRequests[0].body, {
    body: "Looks good",
    deviceId: DEVICE_ID,
    sessionId: ACTOR.sessionId,
    sessionTitle: ACTOR.sessionTitle,
  });
  assert.deepEqual(actionRequests[1].body, {
    body: "Current note",
    deviceId: DEVICE_ID,
    sessionId: ACTOR.sessionId,
    sessionTitle: ACTOR.sessionTitle,
  });
});

test("failure mapping preserves server error text and never leaks the api key", async (t) => {
  const cases = [
    { status: 404, coreCode: "board-not-found", expected: "refused", error: "No board with this boardId." },
    { status: 401, coreCode: "unauthorized", expected: "refused", error: "Missing or invalid bearer token." },
    { status: 409, coreCode: "session-missing", expected: "session-missing", error: "The executing session does not exist for this board yet." },
    { status: 412, coreCode: "revision-conflict", expected: "refused", error: "The board has changed since revision 42. Read the board before retrying." },
    { status: 422, coreCode: "refused", expected: "refused", error: "Card not found in this board." },
    { status: 400, coreCode: "invalid-request", expected: "invalid-request", error: "update requires at least one of title, description, or laneId." },
    { status: 423, coreCode: "locked", expected: "locked", error: "Another process is writing the kanban board." },
    { status: 500, coreCode: "internal", expected: "internal", error: "Unexpected server error." },
    { status: 422, coreCode: "unknown-core-code", expected: "refused", error: "Something unexpected was refused." },
  ];
  let reply = { status: 500, body: { ok: false, code: "internal", error: "unset" } };
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
    : reply);
  const deps = {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
  };

  for (const item of cases) {
    reply = { status: item.status, body: { ok: false, code: item.coreCode, error: item.error } };
    const result = await executeKanbanCoreToolRequest(cwd, ACTOR, { action: "read" }, deps);
    assert.deepEqual(result, { ok: false, code: item.expected, error: item.error });
    assert.equal(JSON.stringify(result).includes(API_KEY), false);
    assert.equal(requests.at(-1).headers.authorization, `Bearer ${API_KEY}`);
  }

  reply = { status: 500, body: { ok: false, code: "internal", error: `failed with ${API_KEY}` } };
  const redacted = await executeKanbanCoreToolRequest(cwd, ACTOR, { action: "read" }, deps);
  assert.deepEqual(redacted, { ok: false, code: "internal", error: "failed with [redacted]" });
});

test("read on an unknown remote does not create a board", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => request.path === "/projects/resolve"
    ? { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } }
    : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });
  const deps = {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
  };

  const result = await executeKanbanCoreToolRequest(cwd, ACTOR, { action: "read" }, deps);

  assert.deepEqual(result, { ok: false, code: "refused", error: "No board registered for this remote." });
  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
  ]);
  assert.equal(requests.some((request) => request.path === "/boards"), false);
});

test("create on an unknown remote resolves, creates the board, then creates the card", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.path === "/projects/resolve") {
      return { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } };
    }
    if (request.path === "/boards" && request.method === "POST") {
      return {
        status: 201,
        body: { ok: true, boardId: "board-new", cardPrefix: "NEW", revision: 1, lanes: [], totalCards: 0 },
      };
    }
    if (request.path === "/boards/board-new/cards" && request.method === "POST") {
      return {
        status: 201,
        body: {
          ok: true,
          action: "create",
          boardId: "board-new",
          card: coreCard({ key: "NEW-1", number: 1 }),
          lane: coreLane(),
          nextLaneId: "lane-plan",
          currentCardId: null,
          revision: 2,
        },
      };
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });
  const deps = {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
  };

  const result = await executeKanbanCoreToolRequest(cwd, ACTOR, { action: "create", title: "New card" }, deps);

  assert.equal(result.ok, true);
  assert.equal(result.action, "create");
  assert.equal(result.projectDir, cwd);
  assert.equal(result.card.key, "NEW-1");
  assert.equal(result.card.number, 1);
  assert.equal(result.revision, 2);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/projects/resolve");
  assert.deepEqual(requests[0].body, { remoteUrl: REMOTE });
  const boardsIndex = requests.findIndex((request) => request.path === "/boards");
  assert.ok(boardsIndex > 0);
  assert.equal(requests.filter((request) => request.path === "/boards").length, 1);
  assert.ok(requests.slice(0, boardsIndex).every((request) => request.path === "/projects/resolve"));
  assert.equal(requests[boardsIndex].method, "POST");
  assert.deepEqual(requests[boardsIndex].body, { remoteUrl: REMOTE });
  const createRequest = requests.at(-1);
  assert.equal(createRequest.method, "POST");
  assert.equal(createRequest.path, "/boards/board-new/cards");
  assert.deepEqual(createRequest.body, {
    title: "New card",
    deviceId: DEVICE_ID,
    sessionId: ACTOR.sessionId,
    sessionTitle: ACTOR.sessionTitle,
  });
});

test("no git remote refuses with the no-remote error and sends no HTTP request", async (t) => {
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
    const result = await executeKanbanCoreToolRequest(cwd, ACTOR, { action: "read" }, {
      config: { baseUrl, apiKey: API_KEY },
      deviceId: DEVICE_ID,
      runGit,
    });
    assert.deepEqual(result, { ok: false, code: "refused", error: NO_REMOTE_ERROR });
  }
  assert.equal(requests.length, 0);
});

test("invalid input returns the parser failure unchanged without HTTP", async (t) => {
  const cwd = fixtureCwd(t);
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 200,
    body: { ok: true, boardId: BOARD_ID },
  }));
  const input = { action: "read", title: "not allowed" };

  const result = await executeKanbanCoreToolRequest(cwd, ACTOR, input, {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
  });

  assert.deepEqual(result, parseKanbanToolRequest(input));
  assert.equal(requests.length, 0);
});

test("missing env config returns a refused failure naming both env vars without HTTP", async (t) => {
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
  const { requests } = await startServer(t, () => ({
    status: 500,
    body: { ok: false, code: "internal", error: "unexpected request" },
  }));

  const result = await executeKanbanCoreToolRequest(cwd, ACTOR, { action: "read" }, {
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "refused");
  assert.match(result.error, /KANBAN_CORE_BASE_URL/);
  assert.match(result.error, /KANBAN_CORE_API_KEY/);
  assert.equal(requests.length, 0);
});
