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
const BOARD_ID = "board-1";
const TRUSTED = { host: "localhost" };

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

async function fixture(t, respond) {
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kanban-activity-route-")));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", REMOTE]);
  resetGlobalState();
  process.env.PI_CODING_AGENT_DIR = agentDir;
  allowFileRoot(project);

  const { baseUrl, requests } = await startServer(t, respond);
  process.env.KANBAN_CORE_API_KEY = API_KEY;
  process.env.KANBAN_CORE_BASE_URL = baseUrl;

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
  return { project, requests };
}

function resolveThen(respond) {
  return (request) => request.path === "/projects/resolve"
    ? { status: 200, body: { ok: true, boardId: BOARD_ID } }
    : respond(request);
}

function activityPage(overrides = {}) {
  return {
    ok: true,
    boardId: BOARD_ID,
    cardId: "card-1",
    activity: [
      { id: "act-1", kind: "created", at: 41 },
      { id: "act-2", kind: "moved", at: 44, from: "Todo", to: "Plan", actor: "Session" },
    ],
    total: 9,
    revision: 15,
    ...overrides,
  };
}

async function getActivity(project, extra = "", headers = TRUSTED) {
  const response = await route.GET(new Request(
    `http://localhost/api/kanban/activity?cwd=${encodeURIComponent(project)}&cardId=card-1${extra}`,
    { headers },
  ));
  return { status: response.status, body: await response.json() };
}

test("GET maps a paged kanban-core activity page with real ids and forwards limit and before", async (t) => {
  const f = await fixture(t, resolveThen((request) => {
    if (request.path.startsWith(`/boards/${BOARD_ID}/cards/card-1/activity`)) return { status: 200, body: activityPage() };
    return { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } };
  }));

  const result = await getActivity(f.project, "&limit=12&before=act-1");

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    cardId: "card-1",
    activity: [
      {
        id: "act-1",
        cardId: "card-1",
        kind: "created",
        from: null,
        to: null,
        actorSessionId: null,
        actorSessionTitle: null,
        createdAt: 41,
      },
      {
        id: "act-2",
        cardId: "card-1",
        kind: "moved",
        from: "Todo",
        to: "Plan",
        actorSessionId: null,
        actorSessionTitle: "Session",
        createdAt: 44,
      },
    ],
    total: 9,
    revision: 15,
  });
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [
    ["POST", "/projects/resolve"],
    ["GET", `/boards/${BOARD_ID}/cards/card-1/activity?limit=12&before=act-1`],
  ]);
  assert.equal(f.requests[1].headers.authorization, `Bearer ${API_KEY}`);
});

test("GET defaults the activity page limit and rejects invalid limit or before", async (t) => {
  const f = await fixture(t, resolveThen(() => ({ status: 200, body: activityPage() })));

  const defaulted = await getActivity(f.project);
  assert.equal(defaulted.status, 200);
  assert.equal(f.requests.at(-1).path, `/boards/${BOARD_ID}/cards/card-1/activity?limit=10`);

  const maxed = await getActivity(f.project, "&limit=50");
  assert.equal(maxed.status, 200);
  assert.equal(f.requests.at(-1).path, `/boards/${BOARD_ID}/cards/card-1/activity?limit=50`);

  const requestsBefore = f.requests.length;
  for (const extra of ["&limit=0", "&limit=51", "&limit=abc", "&before=", "&before=%20%20"]) {
    const invalid = await getActivity(f.project, extra);
    assert.equal(invalid.status, 400, extra);
    assert.equal(invalid.body.code, "invalid-request", extra);
  }
  assert.equal(f.requests.length, requestsBefore, "invalid paging never reaches kanban-core");
});

test("GET answers an empty trail for a missing board without creating it", async (t) => {
  const f = await fixture(t, (request) => request.path === "/projects/resolve"
    ? { status: 404, body: { ok: false, code: "board-not-found", error: "No board registered for this remote." } }
    : { status: 500, body: { ok: false, code: "internal", error: "unexpected request" } });

  const result = await getActivity(f.project);

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { cardId: "card-1", activity: [], total: 0, revision: 0 });
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [["POST", "/projects/resolve"]]);
});

test("GET maps kanban-core failures like the board module and never leaks the api key", async (t) => {
  let reply = { status: 500, body: { ok: false, code: "internal", error: "unset" } };
  const f = await fixture(t, resolveThen(() => reply));
  const cases = [
    { status: 401, coreCode: "unauthorized", expectedStatus: 400, expectedCode: "refused", error: "Missing or invalid bearer token." },
    { status: 403, coreCode: "forbidden", expectedStatus: 400, expectedCode: "refused", error: "This token may not perform this operation." },
    { status: 404, coreCode: "board-not-found", expectedStatus: 400, expectedCode: "refused", error: "No board with this boardId." },
    { status: 412, coreCode: "revision-conflict", expectedStatus: 400, expectedCode: "refused", error: "The board has changed since revision 42." },
    { status: 422, coreCode: "refused", expectedStatus: 400, expectedCode: "refused", error: "Card not found in this board." },
    { status: 423, coreCode: "locked", expectedStatus: 423, expectedCode: "locked", error: "Another process is writing the kanban board." },
    { status: 400, coreCode: "invalid-request", expectedStatus: 400, expectedCode: "invalid-request", error: "bad request" },
    { status: 500, coreCode: "internal", expectedStatus: 500, expectedCode: "internal", error: "Unexpected server error." },
  ];

  for (const item of cases) {
    reply = { status: item.status, body: { ok: false, code: item.coreCode, error: item.error } };
    const result = await getActivity(f.project);
    assert.equal(result.status, item.expectedStatus);
    assert.deepEqual(result.body, { error: item.error, code: item.expectedCode });
    assert.equal(JSON.stringify(result.body).includes(API_KEY), false);
  }

  reply = { status: 500, body: { ok: false, code: "internal", error: `failed with ${API_KEY}` } };
  const redacted = await getActivity(f.project);
  assert.equal(redacted.status, 500);
  assert.deepEqual(redacted.body, { error: "failed with [redacted]", code: "internal" });
});

test("GET returns 400 with the env message when kanban-core config is missing", async (t) => {
  const f = await fixture(t, () => ({ status: 500, body: { ok: false, code: "internal", error: "unexpected request" } }));
  delete process.env.KANBAN_CORE_API_KEY;
  delete process.env.KANBAN_CORE_BASE_URL;

  const result = await getActivity(f.project);

  assert.equal(result.status, 400);
  assert.equal(result.body.code, "refused");
  assert.match(result.body.error, /KANBAN_CORE_BASE_URL/);
  assert.match(result.body.error, /KANBAN_CORE_API_KEY/);
  assert.equal(f.requests.length, 0);
});
