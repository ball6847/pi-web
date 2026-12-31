import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const route = await jiti.import("./route.ts");

const API_KEY = "secret-token";
const TRUSTED = { host: "localhost" };
const UNTRUSTED = { host: "evil.example" };
const BOARD_ID = "board-1";
const ATTACHMENT_ID = "att-1";

async function startServer(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = {
      method: req.method,
      path: req.url,
      headers: req.headers,
      rawBuffer: Buffer.concat(chunks),
    };
    requests.push(request);
    const reply = await respond(request);
    res.setHeader("connection", "close");
    if (reply?.raw !== undefined) {
      res.writeHead(reply.status ?? 200, reply.headers ?? { "content-type": "application/octet-stream" });
      res.end(reply.raw);
      return;
    }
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

async function fixture(t, { env = true, respond } = {}) {
  const previousKey = process.env.KANBAN_CORE_API_KEY;
  const previousUrl = process.env.KANBAN_CORE_BASE_URL;
  const { baseUrl, requests } = await startServer(t, respond ?? (() => ({
    status: 200,
    raw: Buffer.from([1, 2, 3]),
    headers: { "content-type": "image/png", "cache-control": "no-store" },
  })));
  if (env) {
    process.env.KANBAN_CORE_API_KEY = API_KEY;
    process.env.KANBAN_CORE_BASE_URL = baseUrl;
  } else {
    delete process.env.KANBAN_CORE_API_KEY;
    delete process.env.KANBAN_CORE_BASE_URL;
  }
  t.after(() => {
    if (previousKey === undefined) delete process.env.KANBAN_CORE_API_KEY;
    else process.env.KANBAN_CORE_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.KANBAN_CORE_BASE_URL;
    else process.env.KANBAN_CORE_BASE_URL = previousUrl;
  });
  return { baseUrl, requests };
}

async function getAttachment(headers = TRUSTED, params = { boardId: BOARD_ID, attachmentId: ATTACHMENT_ID }) {
  return route.GET(new Request(`http://localhost/api/kanban/attachments/${encodeURIComponent(params.boardId)}/${encodeURIComponent(params.attachmentId)}`, { headers }), {
    params: Promise.resolve(params),
  });
}

test("GET proxies the attachment bytes with bearer auth and immutable cache headers", async (t) => {
  const bytes = Buffer.from([137, 80, 78, 71, 255]);
  const f = await fixture(t, {
    respond: () => ({
      status: 200,
      raw: bytes,
      headers: { "content-type": "image/webp", "content-length": String(bytes.length), "cache-control": "no-store" },
    }),
  });

  const response = await getAttachment();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(response.headers.get("content-length"), String(bytes.length));
  assert.equal(response.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("authorization"), null);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.deepEqual(f.requests.map((request) => [request.method, request.path]), [
    ["GET", `/boards/${BOARD_ID}/attachments/${ATTACHMENT_ID}`],
  ]);
  assert.equal(f.requests[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(f.requests[0].headers["x-device-id"], undefined);
});

test("GET keeps the request gate and validates ids before calling kanban-core", async (t) => {
  const f = await fixture(t);

  const denied = await getAttachment(UNTRUSTED);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "Untrusted API request", code: "request-denied" });

  for (const params of [
    { boardId: "", attachmentId: ATTACHMENT_ID },
    { boardId: "   ", attachmentId: ATTACHMENT_ID },
    { boardId: BOARD_ID, attachmentId: "" },
    { boardId: "a".repeat(201), attachmentId: ATTACHMENT_ID },
  ]) {
    const invalid = await getAttachment(TRUSTED, params);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "invalid-request");
  }
  assert.equal(f.requests.length, 0);
});

test("GET reports missing config and passes kanban-core errors through with redaction", async (t) => {
  const noConfig = await fixture(t, { env: false });
  const unconfigured = await getAttachment();
  assert.equal(unconfigured.status, 400);
  assert.equal((await unconfigured.json()).code, "refused");
  assert.equal(noConfig.requests.length, 0);

  let reply = {
    status: 404,
    body: { ok: false, code: "attachment-not-found", error: "Attachment not found." },
  };
  const f = await fixture(t, {
    respond: () => reply,
  });

  const missing = await getAttachment();
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Attachment not found.", code: "attachment-not-found" });

  reply = { status: 401, body: { ok: false, code: "unauthorized", error: "Missing or invalid bearer token." } };
  const unauthorized = await getAttachment();
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(await unauthorized.json(), { error: "Missing or invalid bearer token.", code: "unauthorized" });

  reply = { status: 500, body: { ok: false, code: "internal", error: `failed with ${API_KEY}` } };
  const internal = await getAttachment();
  assert.equal(internal.status, 500);
  const body = await internal.json();
  assert.deepEqual(body, { error: "failed with [redacted]", code: "internal" });
  assert.equal(JSON.stringify(body).includes(API_KEY), false);
  assert.equal(f.requests.length, 3);
});
