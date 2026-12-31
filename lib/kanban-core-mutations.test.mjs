import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const mutations = await jiti.import("./kanban-core-mutations.ts");
const { createKanbanCoreClient } = await jiti.import("./kanban-core-client.ts");
const { allowFileRoot } = await jiti.import("./file-access.ts");
const route = await jiti.import("../app/api/kanban/route.ts");

const API_KEY = "secret-token";
const DEVICE_ID = "dev-test";
const REMOTE = "git@example.test:owner/repo.git";
const BOARD_ID = "board-1";
const ADVANCE_REFUSED_ERROR = "The board's rules refuse \"advance-card\" here";
const MOVE_LANE_REFUSED_ERROR = "The board's rules refuse \"move-lane\" here";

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
  const dir = fs.mkdtempSync(join(tmpdir(), "kanban-core-mutations-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function coreState(overrides = {}) {
  return {
    boardId: BOARD_ID,
    cardPrefix: "PIW",
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
      { id: "lane-todo", name: "Todo", description: "Ready" },
      { id: "lane-plan", name: "Plan", description: "Planned" },
      { id: "lane-implement", name: "Implement", description: "In progress" },
      { id: "lane-done", name: "Done", description: "Finished" },
    ],
    cards: [],
    comments: [],
    revision: 10,
    nextNumber: 1,
    ...overrides,
  };
}

function coreCard(overrides = {}) {
  return {
    id: "card-1",
    number: 1,
    key: "PIW-1",
    title: "Card",
    description: "Body",
    laneId: "lane-todo",
    position: 0,
    deviceId: null,
    sessionId: null,
    sessionTitle: null,
    createdAt: 11,
    updatedAt: 22,
    ...overrides,
  };
}

function laneOf(state, laneId) {
  const lane = state.lanes.find((entry) => entry.id === laneId);
  if (!lane) return { id: laneId, name: laneId, description: "" };
  return {
    id: lane.id,
    name: lane.name,
    description: lane.description,
    ...(lane.instructions ? { instructions: lane.instructions } : {}),
    ...(lane.fixed ? { fixed: true } : {}),
  };
}

function laneOverviewOf(state, lane) {
  return {
    id: lane.id,
    name: lane.name,
    description: lane.description,
    instructions: lane.instructions ?? "",
    ...(lane.fixed ? { fixed: true } : {}),
    cardCount: state.cards.filter((card) => card.laneId === lane.id).length,
  };
}

function laneMutationBody(state, lane) {
  return {
    ok: true,
    boardId: state.boardId,
    ...(lane ? { lane: laneOf(state, lane.id) } : {}),
    lanes: state.lanes.map((entry) => laneOverviewOf(state, entry)),
    revision: state.revision,
  };
}

function nextLaneId(state, laneId) {
  const index = state.lanes.findIndex((lane) => lane.id === laneId);
  return index >= 0 && state.lanes[index + 1] ? state.lanes[index + 1].id : null;
}

function overviewBody(state) {
  return {
    ok: true,
    action: "read",
    boardId: state.boardId,
    cardPrefix: state.cardPrefix,
    noticeTemplate: state.noticeTemplate ?? null,
    noticeReminderTurns: state.noticeReminderTurns ?? null,
    lanes: state.lanes.map((lane) => ({
      id: lane.id,
      name: lane.name,
      description: lane.description,
      instructions: lane.instructions ?? "",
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

function mutationBody(action, state, card) {
  return {
    ok: true,
    action,
    boardId: state.boardId,
    card,
    lane: laneOf(state, card.laneId),
    nextLaneId: nextLaneId(state, card.laneId),
    currentCardId: null,
    revision: state.revision,
  };
}

function cardReadBody(state, card) {
  return {
    ok: true,
    action: "read",
    boardId: state.boardId,
    card,
    lane: laneOf(state, card.laneId),
    nextLaneId: nextLaneId(state, card.laneId),
    currentCardId: null,
    revision: state.revision,
    comments: [],
    commentCount: 0,
    activity: [],
    activityTotal: 0,
  };
}

function findCard(state, cardRef) {
  return state.cards.find((card) => card.id === cardRef || card.key === cardRef || String(card.number) === cardRef);
}

function bodyDeviceId(request) {
  return request.body?.deviceId ?? null;
}

async function coreServer(t, state, override = () => undefined) {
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
    if (request.method === "PATCH" && segments.length === 2) {
      const body = request.body ?? {};
      if (Object.hasOwn(body, "cardPrefix")) state.cardPrefix = String(body.cardPrefix).toUpperCase();
      if (Object.hasOwn(body, "noticeTemplate")) {
        const trimmed = String(body.noticeTemplate).trim();
        state.noticeTemplate = trimmed === "" ? null : trimmed;
      }
      if (Object.hasOwn(body, "noticeReminderTurns")) state.noticeReminderTurns = body.noticeReminderTurns;
      state.revision += 1;
      return {
        status: 200,
        body: {
          ok: true,
          boardId: state.boardId,
          cardPrefix: state.cardPrefix,
          noticeTemplate: state.noticeTemplate ?? null,
          noticeReminderTurns: state.noticeReminderTurns ?? null,
          revision: state.revision,
        },
      };
    }
    if (segments[2] === "lanes") {
      if (request.method === "POST" && segments.length === 3) {
        const body = request.body ?? {};
        const lane = {
          id: `lane-added-${state.revision}`,
          name: body.name,
          description: body.description ?? "",
          instructions: body.instructions ?? "",
        };
        const position = body.position === undefined ? state.lanes.length : body.position;
        state.lanes.splice(position, 0, lane);
        state.revision += 1;
        return { status: 201, body: laneMutationBody(state, lane) };
      }
      if (segments.length === 4) {
        const index = state.lanes.findIndex((lane) => lane.id === segments[3]);
        const lane = index >= 0 ? state.lanes[index] : undefined;
        if (!lane) return { status: 422, body: { ok: false, code: "refused", error: "Lane not found in this board." } };
        if (request.method === "PATCH") {
          const body = request.body ?? {};
          if (body.name !== undefined && lane.fixed) return { status: 422, body: { ok: false, code: "refused", error: "The fixed lane cannot be renamed." } };
          if (body.name !== undefined) lane.name = body.name;
          if (body.description !== undefined) lane.description = body.description;
          if (body.instructions !== undefined) lane.instructions = body.instructions;
          state.revision += 1;
          return { status: 200, body: laneMutationBody(state, lane) };
        }
        if (request.method === "DELETE") {
          if (lane.fixed) return { status: 422, body: { ok: false, code: "refused", error: "The fixed lane cannot be deleted." } };
          if (state.cards.some((card) => card.laneId === lane.id)) {
            return { status: 422, body: { ok: false, code: "refused", error: "Lane still holds cards and cannot be deleted." } };
          }
          state.lanes.splice(index, 1);
          state.revision += 1;
          return { status: 200, body: laneMutationBody(state) };
        }
      }
      if (request.method === "PATCH" && segments.length === 5 && segments[4] === "position") {
        const index = state.lanes.findIndex((lane) => lane.id === segments[3]);
        const lane = index >= 0 ? state.lanes[index] : undefined;
        if (!lane) return { status: 422, body: { ok: false, code: "refused", error: "Lane not found in this board." } };
        if (lane.fixed) return { status: 422, body: { ok: false, code: "refused", error: "The fixed lane cannot be moved." } };
        const toIndex = request.body?.toIndex;
        if (!Number.isInteger(toIndex) || toIndex < 1 || toIndex >= state.lanes.length) {
          return { status: 422, body: { ok: false, code: "refused", error: "The fixed lane must stay first." } };
        }
        state.lanes.splice(index, 1);
        state.lanes.splice(toIndex, 0, lane);
        state.revision += 1;
        return { status: 200, body: laneMutationBody(state, lane) };
      }
    }
    if (segments[2] !== "cards") {
      return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
    }
    if (request.method === "GET" && segments.length === 3) {
      return { status: 200, body: searchBody(state) };
    }
    if (request.method === "POST" && segments.length === 3) {
      const body = request.body ?? {};
      if (body.sessionId && body.deviceId && state.cards.some((card) => card.sessionId === body.sessionId && card.deviceId === body.deviceId)) {
        return { status: 422, body: { ok: false, code: "refused", error: "This session already owns a card on this board." } };
      }
      const number = state.nextNumber;
      state.nextNumber += 1;
      const card = coreCard({
        id: `card-${number}`,
        number,
        key: `${state.cardPrefix}-${number}`,
        title: body.title,
        description: body.description ?? "",
        laneId: body.laneId ?? state.lanes[0].id,
        deviceId: body.deviceId ?? null,
        sessionId: body.sessionId ?? null,
        sessionTitle: body.sessionTitle ?? null,
        position: state.cards.filter((entry) => entry.laneId === (body.laneId ?? state.lanes[0].id)).length,
        createdAt: 1000 + number,
        updatedAt: 1000 + number,
      });
      state.cards.push(card);
      state.revision += 1;
      return { status: 201, body: mutationBody("create", state, card) };
    }
    if (segments.length === 4 && segments[2] === "cards") {
      const card = findCard(state, segments[3]);
      if (!card) {
        return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      }
      if (request.method === "GET") {
        return { status: 200, body: cardReadBody(state, card) };
      }
      if (request.method === "PATCH") {
        const body = request.body ?? {};
        if (card.deviceId !== null && body.deviceId !== card.deviceId) {
          return {
            status: 422,
            body: { ok: false, code: "refused", error: "This card is linked to another device and cannot be edited or moved." },
          };
        }
        if (body.title !== undefined) card.title = body.title;
        if (body.description !== undefined) card.description = body.description;
        if (body.laneId !== undefined) card.laneId = body.laneId;
        if (body.position !== undefined) card.position = body.position;
        card.updatedAt += 1;
        state.revision += 1;
        return { status: 200, body: mutationBody("update", state, card) };
      }
      if (request.method === "DELETE") {
        if (card.deviceId !== null && bodyDeviceId(request) !== card.deviceId) {
          return {
            status: 422,
            body: { ok: false, code: "refused", error: "This card is linked to another device and cannot be edited or moved." },
          };
        }
        state.cards = state.cards.filter((entry) => entry.id !== card.id);
        state.comments = state.comments.filter((comment) => comment.cardId !== card.id);
        state.revision += 1;
        return { status: 200, body: { ok: true, action: "delete", boardId: state.boardId, cardId: card.id, revision: state.revision } };
      }
    }
    if (segments.length === 6 && segments[2] === "cards" && segments[4] === "comments" && request.method === "DELETE") {
      const card = findCard(state, segments[3]);
      if (!card) return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      const index = state.comments.findIndex((comment) => comment.id === segments[5] && comment.cardId === card.id);
      if (index < 0) return { status: 422, body: { ok: false, code: "refused", error: "Comment not found on this card." } };
      const [removed] = state.comments.splice(index, 1);
      state.revision += 1;
      return {
        status: 200,
        body: {
          ok: true,
          action: "delete",
          boardId: state.boardId,
          commentId: removed.id,
          card,
          lane: laneOf(state, card.laneId),
          nextLaneId: nextLaneId(state, card.laneId),
          currentCardId: null,
          revision: state.revision,
        },
      };
    }
    if (segments.length === 5 && segments[2] === "cards") {
      const card = findCard(state, segments[3]);
      if (!card) {
        return { status: 422, body: { ok: false, code: "refused", error: "Card not found in this board." } };
      }
      if (request.method === "POST" && segments[4] === "link") {
        const body = request.body ?? {};
        card.deviceId = body.deviceId;
        card.sessionId = body.sessionId;
        if (body.sessionTitle !== undefined) card.sessionTitle = body.sessionTitle;
        card.updatedAt += 1;
        state.revision += 1;
        return { status: 200, body: mutationBody("link", state, card) };
      }
      if (request.method === "POST" && segments[4] === "unlink") {
        card.deviceId = null;
        card.sessionId = null;
        card.updatedAt += 1;
        state.revision += 1;
        return { status: 200, body: mutationBody("unlink", state, card) };
      }
      if (request.method === "POST" && segments[4] === "comments") {
        const body = request.body ?? {};
        const comment = {
          id: "comment-1",
          cardId: card.id,
          author: "user",
          sessionId: body.sessionId ?? null,
          sessionTitle: body.sessionTitle ?? null,
          body: body.body,
          createdAt: 5000,
        };
        state.comments.push(comment);
        state.revision += 1;
        return {
          status: 201,
          body: {
            ok: true,
            action: "comment",
            boardId: state.boardId,
            comment,
            card,
            lane: laneOf(state, card.laneId),
            nextLaneId: nextLaneId(state, card.laneId),
            currentCardId: null,
            revision: state.revision,
          },
        };
      }
    }
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  });
  return { baseUrl, requests };
}

function mutationDeps(baseUrl, overrides = {}) {
  return {
    config: { baseUrl, apiKey: API_KEY },
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
    ...overrides,
  };
}

test("add-card creates a card with title, description and lane and refreshes the board", async (t) => {
  const state = coreState({ cards: [coreCard()] });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-card",
    laneId: "lane-todo",
    title: "New card",
    description: "Card body",
    cardId: "client-chosen-id",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  assert.equal(result.board.cards.length, 2);
  assert.equal(result.board.cards[1].title, "New card");
  assert.equal(result.board.cards[1].description, "Card body");
  assert.equal(result.board.cards[1].laneId, "lane-todo");
  assert.equal(result.board.cards[1].id, "card-1");
  assert.deepEqual(result.board.lanes.map((lane) => [lane.id, lane.name]), [
    ["lane-backlog", "Backlog"],
    ["lane-todo", "Todo"],
    ["lane-plan", "Plan"],
    ["lane-implement", "Implement"],
    ["lane-done", "Done"],
  ]);
  assert.equal(result.revision, state.revision);

  const create = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.ok(create);
  assert.deepEqual(create.body, { title: "New card", description: "Card body", laneId: "lane-todo" });
  assert.deepEqual(requests.map((request) => [request.method, new URL(request.path, "http://x").pathname]), [
    ["POST", "/projects/resolve"],
    ["POST", `/boards/${BOARD_ID}/cards`],
    ["GET", `/boards/${BOARD_ID}`],
    ["GET", `/boards/${BOARD_ID}/cards`],
  ]);
});

test("add-card with a session sends the resolved device id and session identity", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-card",
    laneId: "lane-todo",
    title: "Tracked",
    sessionId: "session-1",
    sessionTitle: "Session One",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  const create = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.deepEqual(create.body, {
    title: "Tracked",
    laneId: "lane-todo",
    sessionId: "session-1",
    sessionTitle: "Session One",
    deviceId: DEVICE_ID,
  });
});

test("edit-card patches only the provided fields", async (t) => {
  const state = coreState({ cards: [coreCard()] });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const titleOnly = await mutations.applyKanbanCoreMutation(cwd, {
    action: "edit-card",
    cardId: "card-1",
    title: "Renamed",
  }, mutationDeps(baseUrl));
  assert.equal(titleOnly.ok, true);
  assert.equal(titleOnly.board.cards[0].title, "Renamed");

  let patches = requests.filter((request) => request.method === "PATCH");
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].body, { title: "Renamed", deviceId: DEVICE_ID });
  assert.equal(new URL(patches[0].path, "http://x").pathname, `/boards/${BOARD_ID}/cards/card-1`);

  const descriptionOnly = await mutations.applyKanbanCoreMutation(cwd, {
    action: "edit-card",
    cardId: "card-1",
    description: "New body",
  }, mutationDeps(baseUrl));
  assert.equal(descriptionOnly.ok, true);
  assert.equal(descriptionOnly.board.cards[0].description, "New body");

  patches = requests.filter((request) => request.method === "PATCH");
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[1].body, { description: "New body", deviceId: DEVICE_ID });
});

test("move-card patches laneId, deviceId and beforeCardId or position", async (t) => {
  const state = coreState({ cards: [coreCard()] });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "move-card",
    cardId: "card-1",
    laneId: "lane-plan",
    beforeCardId: "card-2",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  assert.equal(result.board.cards[0].laneId, "lane-plan");
  const patch = requests.find((request) => request.method === "PATCH");
  assert.deepEqual(patch.body, { laneId: "lane-plan", deviceId: DEVICE_ID, beforeCardId: "card-2" });

  const positioned = await mutations.applyKanbanCoreMutation(cwd, {
    action: "move-card",
    cardId: "card-1",
    laneId: "lane-plan",
    position: 1,
  }, mutationDeps(baseUrl));
  assert.equal(positioned.ok, true);
  const patches = requests.filter((request) => request.method === "PATCH");
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[1].body, { laneId: "lane-plan", deviceId: DEVICE_ID, position: 1 });
});

test("move-card surfaces the core refusal for a card linked to another device", async (t) => {
  const state = coreState({
    cards: [coreCard({ deviceId: "other-device", sessionId: "other-session", sessionTitle: "Other session" })],
  });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "move-card",
    cardId: "card-1",
    laneId: "lane-plan",
  }, mutationDeps(baseUrl));

  assert.deepEqual(result, {
    ok: false,
    code: "refused",
    error: "This card is linked to another device and cannot be edited or moved.",
  });
  assert.equal(state.cards[0].laneId, "lane-todo", "the foreign card stays where it was");
  const patch = requests.at(-1);
  assert.equal(patch.method, "PATCH");
  assert.deepEqual(patch.body, { laneId: "lane-plan", deviceId: DEVICE_ID });
});

test("advance-card moves to the following overview lane and refuses from the last lane", async (t) => {
  const state = coreState({
    lanes: [
      { id: "lane-backlog", name: "Backlog", description: "Waiting", fixed: true },
      { id: "lane-plan", name: "Plan", description: "Planned" },
      { id: "lane-todo", name: "Todo", description: "Ready" },
    ],
    cards: [coreCard({ laneId: "lane-plan" })],
  });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const advanced = await mutations.applyKanbanCoreMutation(cwd, {
    action: "advance-card",
    cardId: "card-1",
  }, mutationDeps(baseUrl));

  assert.equal(advanced.ok, true);
  assert.equal(advanced.board.cards[0].laneId, "lane-todo");
  const patch = requests.find((request) => request.method === "PATCH");
  assert.deepEqual(patch.body, { laneId: "lane-todo", deviceId: DEVICE_ID });
  assert.equal(requests.filter((request) => new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`).length, 2);
  assert.equal(requests.filter((request) => request.method === "GET" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/card-1`).length, 1);

  const lastRequestsBefore = requests.length;
  const refused = await mutations.applyKanbanCoreMutation(cwd, {
    action: "advance-card",
    cardId: "card-1",
  }, mutationDeps(baseUrl));

  assert.deepEqual(refused, { ok: false, code: "refused", error: ADVANCE_REFUSED_ERROR });
  assert.equal(requests.slice(lastRequestsBefore).some((request) => request.method === "PATCH"), false);
});

test("link-session posts deviceId, sessionId and a trimmed or fallback sessionTitle", async (t) => {
  const state = coreState({
    cards: [
      coreCard({ id: "card-1", number: 1, key: "PIW-1" }),
      coreCard({ id: "card-2", number: 2, key: "PIW-2", title: "Second" }),
    ],
  });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const linked = await mutations.applyKanbanCoreMutation(cwd, {
    action: "link-session",
    cardId: "card-1",
    sessionId: "session-1",
    sessionTitle: "  Session One  ",
  }, mutationDeps(baseUrl));
  assert.equal(linked.ok, true);

  const fallback = await mutations.applyKanbanCoreMutation(cwd, {
    action: "link-session",
    cardId: "card-2",
    sessionId: "session-2",
    sessionTitle: "",
  }, mutationDeps(baseUrl));
  assert.equal(fallback.ok, true);

  const links = requests.filter((request) => request.method === "POST" && new URL(request.path, "http://x").pathname.endsWith("/link"));
  assert.equal(links.length, 2);
  assert.deepEqual(links[0].body, { deviceId: DEVICE_ID, sessionId: "session-1", sessionTitle: "Session One" });
  assert.deepEqual(links[1].body, { deviceId: DEVICE_ID, sessionId: "session-2", sessionTitle: "session-2" });
});

test("unlink-session posts to /unlink with no request body", async (t) => {
  const state = coreState({
    cards: [coreCard({ deviceId: DEVICE_ID, sessionId: "session-1", sessionTitle: "Session One" })],
  });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "unlink-session",
    cardId: "card-1",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  assert.equal(state.cards[0].sessionId, null);
  assert.equal(state.cards[0].sessionTitle, "Session One");
  const unlink = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/card-1/unlink`);
  assert.ok(unlink);
  assert.equal(unlink.rawBody, "");
  assert.equal(unlink.headers["content-type"], undefined);
});

test("create-card-for-session falls back to the first work lane and accepts a provided lane", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const fallback = await mutations.applyKanbanCoreMutation(cwd, {
    action: "create-card-for-session",
    sessionId: "session-1",
    sessionTitle: "Session One",
    laneId: null,
    cardId: "client-id",
  }, mutationDeps(baseUrl));
  assert.equal(fallback.ok, true);

  const firstCreate = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.deepEqual(firstCreate.body, {
    title: "Session One",
    laneId: "lane-todo",
    deviceId: DEVICE_ID,
    sessionId: "session-1",
    sessionTitle: "Session One",
  });
  assert.equal(requests.some((request) => request.method === "GET" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`), true);

  const requestsBefore = requests.length;
  const explicit = await mutations.applyKanbanCoreMutation(cwd, {
    action: "create-card-for-session",
    sessionId: "session-2",
    sessionTitle: "",
    laneId: "lane-plan",
  }, mutationDeps(baseUrl));
  assert.equal(explicit.ok, true);
  const creates = requests.slice(requestsBefore).filter((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`);
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].body, {
    title: "session-2",
    laneId: "lane-plan",
    deviceId: DEVICE_ID,
    sessionId: "session-2",
    sessionTitle: "session-2",
  });
});

test("add-comment posts the comment body and device id", async (t) => {
  const state = coreState({ cards: [coreCard()] });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-comment",
    cardId: "card-1",
    body: "A note",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  const comment = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/card-1/comments`);
  assert.deepEqual(comment.body, { body: "A note", deviceId: DEVICE_ID });
});

test("add-comment forwards attachmentIds only when the action carries them", async (t) => {
  const state = coreState({ cards: [coreCard()] });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const withAttachments = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-comment",
    cardId: "card-1",
    body: "With image",
    attachmentIds: ["att-1", "att-2"],
  }, mutationDeps(baseUrl));
  assert.equal(withAttachments.ok, true);
  const withIds = requests.find((request) => request.method === "POST" && request.body?.body === "With image");
  assert.deepEqual(withIds.body, { body: "With image", deviceId: DEVICE_ID, attachmentIds: ["att-1", "att-2"] });

  const plain = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-comment",
    cardId: "card-1",
    body: "Plain wrap",
  }, mutationDeps(baseUrl));
  assert.equal(plain.ok, true);
  const absent = requests.find((request) => request.method === "POST" && request.body?.body === "Plain wrap");
  assert.deepEqual(absent.body, { body: "Plain wrap", deviceId: DEVICE_ID });
  assert.equal("attachmentIds" in absent.body, false);
});

test("add-lane posts name and description and refreshes the board", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-lane",
    name: "Ship",
    description: "Release work",
    laneId: "client-lane-id",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  const added = result.board.lanes.find((lane) => lane.name === "Ship");
  assert.ok(added);
  assert.equal(added.description, "Release work");
  const post = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/lanes`);
  assert.ok(post);
  assert.deepEqual(post.body, { name: "Ship", description: "Release work" });
  assert.equal(result.revision, state.revision);
  assert.equal(requests.at(-1).method, "GET");
});

test("rename-lane and edit-lane patch the lane fields and refresh the board", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const renamed = await mutations.applyKanbanCoreMutation(cwd, {
    action: "rename-lane",
    laneId: "lane-todo",
    name: "Ready",
  }, mutationDeps(baseUrl));
  assert.equal(renamed.ok, true);
  assert.equal(renamed.board.lanes.find((lane) => lane.id === "lane-todo").name, "Ready");

  const edited = await mutations.applyKanbanCoreMutation(cwd, {
    action: "edit-lane",
    laneId: "lane-todo",
    description: "Ready to start",
    instructions: "Run the suite first.",
  }, mutationDeps(baseUrl));
  assert.equal(edited.ok, true);
  const lane = edited.board.lanes.find((entry) => entry.id === "lane-todo");
  assert.equal(lane.description, "Ready to start");
  assert.equal(lane.instructions, "Run the suite first.");

  const patches = requests.filter((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/lanes/lane-todo`);
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[0].body, { name: "Ready" });
  assert.deepEqual(patches[1].body, { description: "Ready to start", instructions: "Run the suite first." });
});

test("move-lane computes the target index and refuses the ends and the fixed lane", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const moved = await mutations.applyKanbanCoreMutation(cwd, {
    action: "move-lane",
    laneId: "lane-todo",
    direction: 1,
  }, mutationDeps(baseUrl));
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.board.lanes.map((lane) => lane.id), [
    "lane-backlog", "lane-plan", "lane-todo", "lane-implement", "lane-done",
  ]);
  let patches = requests.filter((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname.endsWith("/position"));
  assert.equal(patches.length, 1);
  assert.equal(new URL(patches[0].path, "http://x").pathname, `/boards/${BOARD_ID}/lanes/lane-todo/position`);
  assert.deepEqual(patches[0].body, { toIndex: 2 });

  const movedBack = await mutations.applyKanbanCoreMutation(cwd, {
    action: "move-lane",
    laneId: "lane-todo",
    direction: -1,
  }, mutationDeps(baseUrl));
  assert.equal(movedBack.ok, true);
  assert.deepEqual(movedBack.board.lanes.map((lane) => lane.id), [
    "lane-backlog", "lane-todo", "lane-plan", "lane-implement", "lane-done",
  ]);
  patches = requests.filter((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname.endsWith("/position"));
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[1].body, { toIndex: 1 });

  const patchesBefore = patches.length;
  for (const action of [
    { action: "move-lane", laneId: "lane-backlog", direction: 1 },
    { action: "move-lane", laneId: "lane-todo", direction: -1 },
    { action: "move-lane", laneId: "lane-done", direction: 1 },
    { action: "move-lane", laneId: "lane-missing", direction: 1 },
  ]) {
    const refused = await mutations.applyKanbanCoreMutation(cwd, action, mutationDeps(baseUrl));
    assert.deepEqual(refused, { ok: false, code: "refused", error: MOVE_LANE_REFUSED_ERROR });
  }
  patches = requests.filter((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname.endsWith("/position"));
  assert.equal(patches.length, patchesBefore, "refused moves send no reorder write");
});

test("reorder-lane patches position and delete-lane deletes an empty lane", async (t) => {
  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const reordered = await mutations.applyKanbanCoreMutation(cwd, {
    action: "reorder-lane",
    laneId: "lane-todo",
    toIndex: 2,
  }, mutationDeps(baseUrl));
  assert.equal(reordered.ok, true);
  assert.deepEqual(reordered.board.lanes.map((lane) => lane.id), [
    "lane-backlog", "lane-plan", "lane-todo", "lane-implement", "lane-done",
  ]);
  const positionPatch = requests.find((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/lanes/lane-todo/position`);
  assert.deepEqual(positionPatch.body, { toIndex: 2 });

  const deleted = await mutations.applyKanbanCoreMutation(cwd, {
    action: "delete-lane",
    laneId: "lane-implement",
  }, mutationDeps(baseUrl));
  assert.equal(deleted.ok, true);
  assert.equal(deleted.board.lanes.some((lane) => lane.id === "lane-implement"), false);
  const remove = requests.find((request) => request.method === "DELETE" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/lanes/lane-implement`);
  assert.ok(remove);
  assert.equal(remove.rawBody, "");
});

test("delete-lane surfaces the core refusal for a lane that still holds cards", async (t) => {
  const state = coreState({ cards: [coreCard()] });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "delete-lane",
    laneId: "lane-todo",
  }, mutationDeps(baseUrl));

  assert.deepEqual(result, {
    ok: false,
    code: "refused",
    error: "Lane still holds cards and cannot be deleted.",
  });
  assert.equal(state.lanes.some((lane) => lane.id === "lane-todo"), true);
  assert.equal(requests.filter((request) => request.method === "DELETE").length, 1);
  assert.equal(requests.at(-1).method, "DELETE", "a refusal is not followed by a board refresh");
});

test("set-card-prefix and set-notice patch board settings and refresh the board", async (t) => {
  const state = coreState({ noticeTemplate: "Old {cardKey}", noticeReminderTurns: 2 });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const prefixed = await mutations.applyKanbanCoreMutation(cwd, {
    action: "set-card-prefix",
    prefix: "new",
  }, mutationDeps(baseUrl));
  assert.equal(prefixed.ok, true);
  assert.equal(prefixed.board.cardPrefix, "NEW");

  const noticed = await mutations.applyKanbanCoreMutation(cwd, {
    action: "set-notice",
    template: "Card {cardKey} in {lane}",
    reminderTurns: 4,
  }, mutationDeps(baseUrl));
  assert.equal(noticed.ok, true);
  assert.deepEqual(noticed.board.notice, { template: "Card {cardKey} in {lane}", reminderTurns: 4 });

  const clearedTurns = await mutations.applyKanbanCoreMutation(cwd, {
    action: "set-notice",
    reminderTurns: null,
  }, mutationDeps(baseUrl));
  assert.equal(clearedTurns.ok, true);
  assert.deepEqual(clearedTurns.board.notice, { template: "Card {cardKey} in {lane}", reminderTurns: 0 });

  const clearedTemplate = await mutations.applyKanbanCoreMutation(cwd, {
    action: "set-notice",
    template: "",
  }, mutationDeps(baseUrl));
  assert.equal(clearedTemplate.ok, true);
  assert.equal("notice" in clearedTemplate.board, false);

  const settingsPatches = requests.filter((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`);
  assert.deepEqual(settingsPatches.map((request) => request.body), [
    { cardPrefix: "new" },
    { noticeTemplate: "Card {cardKey} in {lane}", noticeReminderTurns: 4 },
    { noticeReminderTurns: null },
    { noticeTemplate: "" },
  ]);
});

test("lane and board-settings failures map to board failures and redact the api key", async (t) => {
  const state = coreState();
  let reply = { status: 400, body: { ok: false, code: "invalid-request", error: "noticeReminderTurns must be an integer between 0 and 50 or null." } };
  const { baseUrl, requests } = await coreServer(t, state, (request) => {
    if (request.method === "PATCH" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`) return reply;
    return undefined;
  });
  const cwd = fixtureCwd(t);
  const deps = mutationDeps(baseUrl);

  reply = { status: 400, body: { ok: false, code: "invalid-request", error: "noticeReminderTurns must be an integer between 0 and 50 or null." } };
  const invalid = await mutations.applyKanbanCoreMutation(cwd, { action: "set-notice", reminderTurns: 51 }, deps);
  assert.deepEqual(invalid, { ok: false, code: "invalid-request", error: "noticeReminderTurns must be an integer between 0 and 50 or null." });

  reply = { status: 422, body: { ok: false, code: "refused", error: `This cardPrefix is already in use (${API_KEY}).` } };
  const refused = await mutations.applyKanbanCoreMutation(cwd, { action: "set-card-prefix", prefix: "TAKEN" }, deps);
  assert.deepEqual(refused, { ok: false, code: "refused", error: "This cardPrefix is already in use ([redacted])." });
  assert.equal(requests.some((request) => request.method === "GET" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`), false);
});

test("delete-card deletes the card with device id identity and refreshes the board", async (t) => {
  const state = coreState({
    cards: [
      coreCard(),
      coreCard({ id: "card-2", number: 2, key: "PIW-2", title: "Second", position: 1 }),
    ],
  });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "delete-card",
    cardId: "card-1",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  assert.deepEqual(result.board.cards.map((card) => card.id), ["card-2"]);
  const remove = requests.find((request) => request.method === "DELETE" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/card-1`);
  assert.ok(remove);
  assert.deepEqual(remove.body, { deviceId: DEVICE_ID });
  assert.equal(requests.at(-1).method, "GET", "the board is refreshed after the delete");
});

test("delete-comment deletes the comment on its card and refreshes the board", async (t) => {
  const state = coreState({
    cards: [coreCard()],
    comments: [{ id: "comment/1", cardId: "card-1" }],
  });
  const { baseUrl, requests } = await coreServer(t, state);
  const cwd = fixtureCwd(t);

  const result = await mutations.applyKanbanCoreMutation(cwd, {
    action: "delete-comment",
    cardId: "card-1",
    commentId: "comment/1",
  }, mutationDeps(baseUrl));

  assert.equal(result.ok, true);
  assert.equal(state.comments.length, 0);
  const remove = requests.find((request) => request.method === "DELETE" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/card-1/comments/comment%2F1`);
  assert.ok(remove);
  assert.equal(remove.rawBody, "");
  assert.equal(remove.headers["content-type"], undefined);
  assert.equal(requests.at(-1).method, "GET", "the board is refreshed after the delete");
});

test("failure codes map to board failures and never leak the api key", async (t) => {
  const state = coreState();
  let reply = { status: 500, body: { ok: false, code: "internal", error: "unset" } };
  const { baseUrl } = await coreServer(t, state, (request) => {
    if (request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards`) return reply;
    return undefined;
  });
  const cwd = fixtureCwd(t);
  const deps = mutationDeps(baseUrl);
  const cases = [
    { status: 422, coreCode: "refused", expected: "refused", error: "Card not found in this board." },
    { status: 401, coreCode: "unauthorized", expected: "refused", error: "Missing or invalid bearer token." },
    { status: 403, coreCode: "forbidden", expected: "refused", error: "This token may not perform this operation." },
    { status: 412, coreCode: "revision-conflict", expected: "refused", error: "The board has changed since revision 42." },
    { status: 409, coreCode: "session-missing", expected: "session-missing", error: "The executing session does not exist for this board yet." },
    { status: 423, coreCode: "locked", expected: "locked", error: "Another process is writing the kanban board." },
  ];

  for (const item of cases) {
    reply = { status: item.status, body: { ok: false, code: item.coreCode, error: item.error } };
    const result = await mutations.applyKanbanCoreMutation(cwd, {
      action: "add-card",
      laneId: "lane-todo",
      title: "Card",
    }, deps);
    assert.deepEqual(result, { ok: false, code: item.expected, error: item.error });
    assert.equal(JSON.stringify(result).includes(API_KEY), false);
  }

  reply = { status: 422, body: { ok: false, code: "refused", error: `failed with ${API_KEY}` } };
  const redacted = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-card",
    laneId: "lane-todo",
    title: "Card",
  }, deps);
  assert.deepEqual(redacted, { ok: false, code: "refused", error: "failed with [redacted]" });

  const networkConfig = { baseUrl: "http://kanban.invalid", apiKey: API_KEY };
  const networkClient = createKanbanCoreClient(networkConfig, async () => {
    throw new Error(`connect failed using ${API_KEY}`);
  });
  const networkResult = await mutations.applyKanbanCoreMutation(cwd, {
    action: "add-card",
    laneId: "lane-todo",
    title: "Card",
  }, {
    config: networkConfig,
    client: networkClient,
    deviceId: DEVICE_ID,
    runGit: async () => REMOTE,
  });
  assert.equal(networkResult.ok, false);
  assert.equal(networkResult.code, "internal");
  assert.match(networkResult.error, /connect failed/);
  assert.match(networkResult.error, /\[redacted\]/);
  assert.equal(networkResult.error.includes(API_KEY), false);
});

test("route POST writes supported actions to kanban-core and refuses unsupported actions", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-core-mutations-route-")));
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

  const state = coreState();
  const { baseUrl, requests } = await coreServer(t, state);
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

  const supportedResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "add-card", laneId: "lane-todo", title: "Route card" }),
  }));
  const supportedBody = await supportedResponse.json();
  assert.equal(supportedResponse.status, 200);
  assert.equal(supportedBody.revision, state.revision);
  assert.equal(supportedBody.board.cards.length, 1);
  assert.equal(supportedBody.board.cards[0].title, "Route card");
  assert.equal(supportedBody.board.cards[0].laneId, "lane-todo");

  const laneResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "add-lane", name: "Route lane", description: "From the route" }),
  }));
  const laneBody = await laneResponse.json();
  assert.equal(laneResponse.status, 200);
  assert.equal(laneBody.board.lanes.some((lane) => lane.name === "Route lane"), true);
  const lanePost = requests.find((request) => request.method === "POST" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/lanes`);
  assert.deepEqual(lanePost.body, { name: "Route lane", description: "From the route" });

  const noticeResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "set-notice", reminderTurns: null }),
  }));
  assert.equal(noticeResponse.status, 200);
  const noticePatch = requests.find((request) => request.method === "PATCH" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}`);
  assert.deepEqual(noticePatch.body, { noticeReminderTurns: null });

  const created = state.cards[0];
  const commentResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "add-comment", cardId: created.id, body: "Note" }),
  }));
  assert.equal(commentResponse.status, 200);
  const requestsBeforeAttached = requests.length;
  const attachedResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "add-comment", cardId: created.id, body: "With image", attachmentIds: ["att-1"] }),
  }));
  assert.equal(attachedResponse.status, 200);
  const attachedRequest = requests.slice(requestsBeforeAttached).find((request) => request.method === "POST" && request.body?.body === "With image");
  assert.deepEqual(attachedRequest.body, { body: "With image", deviceId: attachedRequest.body.deviceId, attachmentIds: ["att-1"] });
  const requestsBeforeInvalid = requests.length;
  const invalidAttachmentIds = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "add-comment", cardId: created.id, body: "Bad", attachmentIds: "att-1" }),
  }));
  assert.equal(invalidAttachmentIds.status, 400);
  assert.equal((await invalidAttachmentIds.json()).code, "invalid-request");
  assert.equal(requests.length, requestsBeforeInvalid);
  const deleteCommentResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "delete-comment", cardId: created.id, commentId: "comment-1" }),
  }));
  assert.equal(deleteCommentResponse.status, 200);
  const deleteCommentRequest = requests.find((request) => request.method === "DELETE" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/${created.id}/comments/comment-1`);
  assert.ok(deleteCommentRequest);
  assert.equal(deleteCommentRequest.rawBody, "");

  const deleteResponse = await route.POST(new Request("http://localhost/api/kanban", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: project, action: "delete-card", cardId: created.id }),
  }));
  const deleteBody = await deleteResponse.json();
  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteBody.board.cards.length, 0);
  const removeRequest = requests.find((request) => request.method === "DELETE" && new URL(request.path, "http://x").pathname === `/boards/${BOARD_ID}/cards/${created.id}`);
  assert.ok(removeRequest);
  assert.equal(typeof removeRequest.body.deviceId, "string");
  assert.ok(removeRequest.body.deviceId.length > 0);
});
