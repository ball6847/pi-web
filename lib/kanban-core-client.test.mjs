import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { readKanbanCoreConfig, missingKanbanCoreConfigFailure } = await jiti.import("./kanban-core-config.ts");
const { createKanbanCoreClient } = await jiti.import("./kanban-core-client.ts");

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
  const baseUrl = `http://127.0.0.1:${port}`;
  return { baseUrl, requests };
}

function cardMutation(revision = 8) {
  const card = {
    id: "card-1",
    number: 42,
    key: "PIW-42",
    title: "Card",
    description: "",
    laneId: "lane-todo",
    position: 0,
    deviceId: null,
    sessionId: null,
    sessionTitle: null,
    createdAt: 1,
    updatedAt: 2,
  };
  return {
    ok: true,
    action: "create",
    boardId: "board-1",
    card,
    lane: { id: "lane-todo", name: "Todo", description: "" },
    nextLaneId: "lane-plan",
    currentCardId: null,
    revision,
  };
}

test("config is missing without a nonblank api key", () => {
  assert.equal(readKanbanCoreConfig({}), null);
  assert.equal(readKanbanCoreConfig({ KANBAN_CORE_API_KEY: "   " }), null);
});

test("missing config is a refused failure naming both env vars", () => {
  const failure = missingKanbanCoreConfigFailure();
  assert.equal(failure.ok, false);
  assert.equal(failure.code, "refused");
  assert.match(failure.error, /KANBAN_CORE_BASE_URL/);
  assert.match(failure.error, /KANBAN_CORE_API_KEY/);
});

test("config trims the key, defaults the base URL, and strips trailing slashes", () => {
  assert.deepEqual(readKanbanCoreConfig({ KANBAN_CORE_API_KEY: "  secret  " }), {
    baseUrl: "http://localhost:3000",
    apiKey: "secret",
  });
  assert.deepEqual(readKanbanCoreConfig({
    KANBAN_CORE_API_KEY: "secret",
    KANBAN_CORE_BASE_URL: "http://kanban.test:4100///",
  }), {
    baseUrl: "http://kanban.test:4100",
    apiKey: "secret",
  });
});

test("resolveProject posts the remote URL and maps a failure envelope", async (t) => {
  const { baseUrl, requests } = await startServer(t, (request) =>
    request.body.remoteUrl === "git@example.test:owner/repo.git"
      ? { status: 200, body: { ok: true, boardId: "board-1" } }
      : { status: 404, body: { ok: false, code: "board-not-found", error: "No board with this remote." } }
  );
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const okResult = await client.resolveProject("git@example.test:owner/repo.git");
  assert.equal(okResult.ok, true);
  assert.equal(okResult.data.ok, true);
  assert.equal(okResult.data.boardId, "board-1");
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/projects/resolve");
  assert.equal(requests[0].headers.authorization, "Bearer secret-key");
  assert.equal(requests[0].headers.accept, "application/json");
  assert.equal(requests[0].headers["content-type"], "application/json");
  assert.deepEqual(requests[0].body, { remoteUrl: "git@example.test:owner/repo.git" });

  const missingResult = await client.resolveProject("git@example.test:owner/missing.git");
  assert.deepEqual(missingResult, {
    ok: false,
    code: "board-not-found",
    error: "No board with this remote.",
    status: 404,
  });
});

test("getBoard sends identity headers only when nonblank and never sends X-Session-Title", async (t) => {
  const overview = {
    ok: true,
    action: "read",
    boardId: "board-1",
    cardPrefix: "PIW",
    lanes: [],
    totalCards: 0,
    currentCard: null,
    revision: 12,
  };
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: overview }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const withIdentity = await client.getBoard("board-1", { deviceId: "device-1", sessionId: " session-1 " });
  assert.equal(withIdentity.ok, true);
  assert.equal(withIdentity.revision, 12);
  assert.deepEqual(withIdentity.data, overview);
  assert.equal(requests[0].headers["x-device-id"], "device-1");
  assert.equal(requests[0].headers["x-session-id"], "session-1");
  assert.equal(requests[0].headers["x-session-title"], undefined);

  const blankIdentity = await client.getBoard("board-1", { deviceId: "  ", sessionId: "" });
  assert.equal(blankIdentity.ok, true);
  assert.equal(requests[1].headers["x-device-id"], undefined);
  assert.equal(requests[1].headers["x-session-id"], undefined);
  assert.equal(requests[1].headers["x-session-title"], undefined);
});

test("searchCards encodes query parameters and sends identity headers", async (t) => {
  const result = {
    ok: true,
    action: "search",
    boardId: "board-1",
    lanes: [],
    cards: [],
    matched: 0,
    total: 0,
    hasMore: true,
    nextCursor: "card/50",
    currentCardId: null,
    revision: 3,
  };
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: result }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const response = await client.searchCards(
    "board-1",
    {
      query: "hello world & more",
      laneId: "lane/with space",
      sessionId: "session/1",
      limit: 25,
      afterCardId: "card/50",
    },
    { deviceId: "device-1", sessionId: "session-1" },
  );
  assert.equal(response.ok, true);
  assert.equal(response.revision, 3);
  assert.equal(response.data.nextCursor, "card/50");
  const url = new URL(requests[0].path, "http://example.test");
  assert.equal(url.pathname, "/boards/board-1/cards");
  assert.equal(url.searchParams.get("query"), "hello world & more");
  assert.equal(url.searchParams.get("laneId"), "lane/with space");
  assert.equal(url.searchParams.get("sessionId"), "session/1");
  assert.equal(url.searchParams.get("limit"), "25");
  assert.equal(url.searchParams.get("afterCardId"), "card/50");
  assert.match(requests[0].path, /query=hello%20world%20%26%20more/);
  assert.match(requests[0].path, /laneId=lane%2Fwith%20space/);
  assert.match(requests[0].path, /sessionId=session%2F1/);
  assert.match(requests[0].path, /afterCardId=card%2F50/);
  assert.equal(requests[0].headers["x-device-id"], "device-1");
  assert.equal(requests[0].headers["x-session-id"], "session-1");
});

test("createCard sends body fields and quotes If-Match", async (t) => {
  const { baseUrl, requests } = await startServer(t, (request) => ({
    status: 201,
    body: { ...cardMutation(8), action: request.headers["if-match"] === '"9"' ? "update" : "create" },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const body = {
    title: "New card",
    description: "Details",
    laneId: "lane-todo",
    deviceId: "device-1",
    sessionId: "session-1",
    sessionTitle: "Session",
  };
  const response = await client.createCard("board-1", body, { ifMatch: "7" });
  assert.equal(response.ok, true);
  assert.equal(response.revision, 8);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/boards/board-1/cards");
  assert.equal(requests[0].headers["if-match"], '"7"');
  assert.equal(requests[0].headers["content-type"], "application/json");
  assert.equal(requests[0].headers.authorization, "Bearer secret-key");
  assert.deepEqual(requests[0].body, body);

  await client.createCard("board-1", { title: "Quoted" }, { ifMatch: '"9"' });
  assert.equal(requests[1].headers["if-match"], '"9"');
});

test("unlinkCard without a body sends no request body", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: { ...cardMutation(4), action: "unlink" } }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const response = await client.unlinkCard("board-1", "PIW-42");
  assert.equal(response.ok, true);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/boards/board-1/cards/PIW-42/unlink");
  assert.equal(requests[0].rawBody, "");
  assert.equal(requests[0].headers["content-type"], undefined);
});

test("a non-JSON 500 maps to internal with status 500", async (t) => {
  const { baseUrl } = await startServer(t, () => ({ status: 500, raw: "gateway down" }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const response = await client.listBoards();
  assert.equal(response.ok, false);
  assert.equal(response.code, "internal");
  assert.equal(response.status, 500);
  assert.match(response.error, /500/);
});

test("a fetch rejection maps to internal and redacts the api key", async () => {
  const apiKey = "super-secret-api-key";
  const client = createKanbanCoreClient(
    { baseUrl: "http://127.0.0.1:1", apiKey },
    async () => {
      throw new Error(`connection failed using ${apiKey}`);
    },
  );
  const response = await client.getBoard("board-1");
  assert.equal(response.ok, false);
  assert.equal(response.code, "internal");
  assert.equal(response.status, undefined);
  assert.equal(response.error.includes(apiKey), false);
  assert.match(response.error, /connection failed/);
});

test("cardRef and boardId path segments are URL-encoded", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 200,
    body: {
      ok: true,
      action: "read",
      boardId: "board 1",
      card: cardMutation().card,
      lane: { id: "lane-todo", name: "Todo", description: "" },
      nextLaneId: null,
      currentCardId: null,
      revision: 1,
      comments: [],
      commentCount: 0,
      activity: [],
      activityTotal: 0,
    },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  await client.getCard("board 1", "PIW 42");
  await client.getCard("board 1", "a/b");
  assert.equal(requests[0].path, "/boards/board%201/cards/PIW%2042");
  assert.equal(requests[1].path, "/boards/board%201/cards/a%2Fb");
});

test("remaining endpoints use the expected methods, paths, and bodies", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 200,
    body: {
      ...cardMutation(5),
      action: "update",
      boards: [],
    },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  await client.listBoards();
  await client.createBoard({ remoteUrl: "https://example.test/owner/repo.git", cardPrefix: "PIW" });
  await client.updateCard("board-1", "PIW-42", { title: "Renamed" }, { ifMatch: "5" });
  await client.updateCurrentCard("board-1", { laneId: "lane-plan" });
  await client.commentOnCard("board-1", "PIW-42", { body: "Note", deviceId: "device-1" }, { ifMatch: "6" });
  await client.commentOnCurrentCard("board-1", { body: "Current note" });
  await client.linkCard("board-1", "PIW-42", { deviceId: "device-1", sessionId: "session-1" }, { ifMatch: "7" });
  await client.unlinkCard("board-1", "PIW-42", { deviceId: "device-1", sessionId: "session-1" });
  await client.importBoard({ remoteUrl: "https://example.test/owner/repo.git", format: "json", export: {} });

  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["GET", "/boards"],
    ["POST", "/boards"],
    ["PATCH", "/boards/board-1/cards/PIW-42"],
    ["PATCH", "/boards/board-1/current-card"],
    ["POST", "/boards/board-1/cards/PIW-42/comments"],
    ["POST", "/boards/board-1/current-card/comments"],
    ["POST", "/boards/board-1/cards/PIW-42/link"],
    ["POST", "/boards/board-1/cards/PIW-42/unlink"],
    ["POST", "/boards/import"],
  ]);
  assert.deepEqual(requests[1].body, { remoteUrl: "https://example.test/owner/repo.git", cardPrefix: "PIW" });
  assert.deepEqual(requests[2].body, { title: "Renamed" });
  assert.equal(requests[2].headers["if-match"], '"5"');
  assert.deepEqual(requests[3].body, { laneId: "lane-plan" });
  assert.deepEqual(requests[4].body, { body: "Note", deviceId: "device-1" });
  assert.equal(requests[4].headers["if-match"], '"6"');
  assert.deepEqual(requests[5].body, { body: "Current note" });
  assert.deepEqual(requests[6].body, { deviceId: "device-1", sessionId: "session-1" });
  assert.equal(requests[6].headers["if-match"], '"7"');
  assert.deepEqual(requests[7].body, { deviceId: "device-1", sessionId: "session-1" });
  assert.deepEqual(requests[8].body, { remoteUrl: "https://example.test/owner/repo.git", format: "json", export: {} });
});

test("updateCard sends position and beforeCardId ordering fields", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({ status: 200, body: { ...cardMutation(6), action: "update" } }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  await client.updateCard("board-1", "card-1", { laneId: "lane-todo", beforeCardId: "card-2", deviceId: "device-1" });
  await client.updateCard("board-1", "card-1", { position: 2, deviceId: "device-1" });

  assert.deepEqual(requests[0].body, { laneId: "lane-todo", beforeCardId: "card-2", deviceId: "device-1" });
  assert.deepEqual(requests[1].body, { position: 2, deviceId: "device-1" });
});

test("deleteCard, deleteComment and paged history use expected methods, paths, bodies and cursors", async (t) => {
  const card = cardMutation().card;
  const cardDeleted = { ok: true, action: "delete", boardId: "board-1", cardId: "card-1", revision: 9 };
  const commentDeleted = {
    ok: true,
    action: "delete",
    boardId: "board-1",
    commentId: "comment/1",
    card,
    lane: { id: "lane-todo", name: "Todo", description: "" },
    nextLaneId: null,
    currentCardId: null,
    revision: 10,
  };
  const commentsPage = { ok: true, boardId: "board-1", cardId: "card-1", comments: [], total: 3, revision: 10 };
  const activityPage = {
    ok: true,
    boardId: "board-1",
    cardId: "card-1",
    activity: [{ id: "act-1", kind: "created", at: 5 }],
    total: 1,
    revision: 10,
  };
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.method === "DELETE" && request.path.includes("/comments/")) return { status: 200, body: commentDeleted };
    if (request.method === "DELETE") return { status: 200, body: cardDeleted };
    if (request.path.includes("/comments")) return { status: 200, body: commentsPage };
    if (request.path.includes("/activity")) return { status: 200, body: activityPage };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const removedCard = await client.deleteCard("board 1", "PIW 42", { deviceId: "device-1" }, { ifMatch: "8" });
  assert.equal(removedCard.ok, true);
  assert.equal(removedCard.revision, 9);
  assert.deepEqual(removedCard.data, cardDeleted);

  const removedCardNoBody = await client.deleteCard("board-1", "card-1");
  assert.equal(removedCardNoBody.ok, true);

  const removedComment = await client.deleteComment(
    "board 1",
    "PIW 42",
    "comment/1",
    { deviceId: "device-1" },
    { ifMatch: "9" },
  );
  assert.equal(removedComment.ok, true);
  assert.equal(removedComment.revision, 10);
  assert.deepEqual(removedComment.data, commentDeleted);

  const comments = await client.listCardComments("board 1", "PIW 42", { limit: 20, before: "comment/9" });
  assert.equal(comments.ok, true);
  assert.equal(comments.revision, 10);
  assert.deepEqual(comments.data, commentsPage);

  const activity = await client.listCardActivity("board 1", "PIW 42");
  assert.equal(activity.ok, true);
  assert.equal(activity.revision, 10);
  assert.deepEqual(activity.data, activityPage);

  assert.deepEqual(requests.map((request) => [request.method, new URL(request.path, "http://example.test").pathname]), [
    ["DELETE", "/boards/board%201/cards/PIW%2042"],
    ["DELETE", "/boards/board-1/cards/card-1"],
    ["DELETE", "/boards/board%201/cards/PIW%2042/comments/comment%2F1"],
    ["GET", "/boards/board%201/cards/PIW%2042/comments"],
    ["GET", "/boards/board%201/cards/PIW%2042/activity"],
  ]);
  assert.deepEqual(requests[0].body, { deviceId: "device-1" });
  assert.equal(requests[0].headers["if-match"], '"8"');
  assert.equal(requests[1].rawBody, "");
  assert.equal(requests[1].headers["content-type"], undefined);
  assert.deepEqual(requests[2].body, { deviceId: "device-1" });
  assert.equal(requests[2].headers["if-match"], '"9"');
  const commentsUrl = new URL(requests[3].path, "http://example.test");
  assert.equal(commentsUrl.searchParams.get("limit"), "20");
  assert.equal(commentsUrl.searchParams.get("before"), "comment/9");
  assert.equal(new URL(requests[4].path, "http://example.test").search, "");
});

test("lane and board-settings methods use the expected methods, paths, bodies and If-Match", async (t) => {
  const laneMutation = (revision) => ({
    ok: true,
    boardId: "board 1",
    lane: { id: "lane-todo", name: "Todo", description: "Ready" },
    lanes: [{ id: "lane-todo", name: "Todo", description: "Ready", instructions: "", cardCount: 0 }],
    revision,
  });
  const settingsResult = {
    ok: true,
    boardId: "board 1",
    cardPrefix: "NEW",
    noticeTemplate: "Card {cardKey}",
    noticeReminderTurns: null,
    revision: 21,
  };
  const { baseUrl, requests } = await startServer(t, (request) => {
    if (request.method === "PATCH" && request.path === "/boards/board%201") return { status: 200, headers: { "content-type": "application/json", ETag: '"21"' }, body: settingsResult };
    if (request.method === "DELETE") return { status: 200, body: { ok: true, boardId: "board 1", lanes: [], revision: 18 } };
    if (request.method === "PATCH" && request.path.endsWith("/position")) return { status: 200, body: laneMutation(17) };
    if (request.method === "POST") return { status: 201, body: laneMutation(15) };
    return { status: 200, body: laneMutation(16) };
  });
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  const created = await client.createLane("board 1", { name: "Ship", description: "Deploy", instructions: "Check logs" }, { ifMatch: "14" });
  assert.equal(created.ok, true);
  assert.equal(created.revision, 15);
  assert.deepEqual(created.data, laneMutation(15));

  const updated = await client.updateLane("board 1", "lane/todo", { name: "Ready", instructions: "Run tests" }, { ifMatch: '"15"' });
  assert.equal(updated.ok, true);
  assert.equal(updated.revision, 16);

  const reordered = await client.reorderLane("board 1", "lane/todo", 2, { ifMatch: "16" });
  assert.equal(reordered.ok, true);
  assert.equal(reordered.revision, 17);

  const deleted = await client.deleteLane("board 1", "lane/todo", { ifMatch: "17" });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.revision, 18);
  assert.equal("lane" in deleted.data, false);

  const settings = await client.updateBoardSettings("board 1", {
    cardPrefix: "NEW",
    noticeTemplate: "Card {cardKey}",
    noticeReminderTurns: null,
  }, { ifMatch: "20" });
  assert.equal(settings.ok, true);
  assert.equal(settings.revision, 21);
  assert.deepEqual(settings.data, settingsResult);

  assert.deepEqual(requests.map((request) => [request.method, request.path]), [
    ["POST", "/boards/board%201/lanes"],
    ["PATCH", "/boards/board%201/lanes/lane%2Ftodo"],
    ["PATCH", "/boards/board%201/lanes/lane%2Ftodo/position"],
    ["DELETE", "/boards/board%201/lanes/lane%2Ftodo"],
    ["PATCH", "/boards/board%201"],
  ]);
  assert.deepEqual(requests[0].body, { name: "Ship", description: "Deploy", instructions: "Check logs" });
  assert.equal(requests[0].headers["if-match"], '"14"');
  assert.deepEqual(requests[1].body, { name: "Ready", instructions: "Run tests" });
  assert.equal(requests[1].headers["if-match"], '"15"');
  assert.deepEqual(requests[2].body, { toIndex: 2 });
  assert.equal(requests[2].headers["if-match"], '"16"');
  assert.equal(requests[3].rawBody, "");
  assert.equal(requests[3].headers["content-type"], undefined);
  assert.equal(requests[3].headers["if-match"], '"17"');
  assert.deepEqual(requests[4].body, { cardPrefix: "NEW", noticeTemplate: "Card {cardKey}", noticeReminderTurns: null });
  assert.equal(requests[4].headers["if-match"], '"20"');
});

test("uploadAttachment posts raw bytes with the content type and parses the 201 attachment", async (t) => {
  const attachment = {
    id: "att-1",
    boardId: "board 1",
    contentType: "image/png",
    size: 9,
    url: "/boards/board%201/attachments/att-1",
  };
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 201,
    body: { ok: true, attachment },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });
  const bytes = new TextEncoder().encode("png-bytes");

  const result = await client.uploadAttachment("board 1", bytes, "image/png");

  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { ok: true, attachment });
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/boards/board%201/attachments");
  assert.equal(requests[0].headers.authorization, "Bearer secret-key");
  assert.equal(requests[0].headers.accept, "application/json");
  assert.equal(requests[0].headers["content-type"], "image/png");
  assert.equal(requests[0].rawBody, "png-bytes");
});

test("getAttachment sends bearer auth, returns raw bytes with headers and maps failures", async (t) => {
  const apiKey = "secret-key";
  let reply = {
    status: 200,
    raw: Buffer.from([1, 2, 3, 255]),
    headers: {
      "content-type": "image/webp",
      "content-length": "4",
      "cache-control": "private, max-age=31536000, immutable",
    },
  };
  const { baseUrl, requests } = await startServer(t, () => reply);
  const client = createKanbanCoreClient({ baseUrl, apiKey });

  const ok = await client.getAttachment("board 1", "att/1");
  assert.equal(ok.ok, true);
  assert.deepEqual(Buffer.from(ok.data.bytes), Buffer.from([1, 2, 3, 255]));
  assert.equal(ok.data.contentType, "image/webp");
  assert.equal(ok.data.contentLength, "4");
  assert.equal(ok.data.cacheControl, "private, max-age=31536000, immutable");
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].path, "/boards/board%201/attachments/att%2F1");
  assert.equal(requests[0].headers.authorization, `Bearer ${apiKey}`);
  assert.equal(requests[0].headers.accept, "image/*");

  reply = { status: 404, body: { ok: false, code: "attachment-not-found", error: `missing ${apiKey}` } };
  const missing = await client.getAttachment("board-1", "att-1");
  assert.deepEqual(missing, {
    ok: false,
    code: "attachment-not-found",
    error: "missing [redacted]",
    status: 404,
  });
});

test("comment creation encodes optional attachmentIds and leaves the absent body unchanged", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 201,
    body: {
      ok: true,
      action: "comment",
      boardId: "board-1",
      comment: { id: "comment-1", cardId: "card-1", author: "user", sessionId: null, sessionTitle: null, body: "Note", createdAt: 1 },
      card: cardMutation().card,
      lane: { id: "lane-todo", name: "Todo", description: "" },
      nextLaneId: null,
      currentCardId: null,
      revision: 8,
    },
  }));
  const client = createKanbanCoreClient({ baseUrl, apiKey: "secret-key" });

  await client.commentOnCard("board-1", "card-1", { body: "Note", attachmentIds: ["att-1", "att-2"], deviceId: "device-1" });
  await client.commentOnCard("board-1", "card-1", { body: "Plain" });

  assert.deepEqual(requests[0].body, { body: "Note", attachmentIds: ["att-1", "att-2"], deviceId: "device-1" });
  assert.deepEqual(requests[1].body, { body: "Plain" });
  assert.equal("attachmentIds" in requests[1].body, false);
});

test("the new methods map failure envelopes, status and api-key redaction", async (t) => {
  const apiKey = "secret-key";
  let reply = { status: 422, body: { ok: false, code: "refused", error: "Lane still holds cards and cannot be deleted." } };
  const { baseUrl } = await startServer(t, () => reply);
  const client = createKanbanCoreClient({ baseUrl, apiKey });

  const refused = await client.deleteLane("board-1", "lane-todo");
  assert.deepEqual(refused, {
    ok: false,
    code: "refused",
    error: "Lane still holds cards and cannot be deleted.",
    status: 422,
  });

  reply = { status: 400, body: { ok: false, code: "invalid-request", error: `bad body with ${apiKey}` } };
  const invalid = await client.updateBoardSettings("board-1", { noticeReminderTurns: 51 });
  assert.deepEqual(invalid, {
    ok: false,
    code: "invalid-request",
    error: "bad body with [redacted]",
    status: 400,
  });
});
