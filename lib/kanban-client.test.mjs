import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { renderHook } from "../hooks/__fixtures__/react-hook-shim.mjs";

// The client store of `lib/kanban.ts` driven through its exported actions with
// a mocked fetch (no React rendering; the one document the watch-lifecycle test
// needs is a visibility stub: the exported actions only touch the shared reducer
// and the request pipeline, the watcher only document.visibilityState). The rules under test, from docs/agents/kanban.md:
//   - a reducer refusal (null) never posts and changes nothing;
//   - a same-board result does not post either;
//   - without a loaded board mutations are no-ops, except
//     kanbanCreateCardForSession, which posts blind;
//   - a success adopts the server's board and revision;
//   - writes of one board go out one at a time, in order;
//   - a session-missing failure re-posts 1.5 s apart before it counts as
//     failed; exhaustion rolls the write back and resyncs quietly;
//   - the revision poll stays quiet while a write is pending.
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const kanban = await jiti.import("./kanban.ts");
const types = await jiti.import("./kanban-types.ts");
const shared = await jiti.import("./kanban-shared.ts");
const { KANBAN_COMMENT_PAGE_LIMIT } = await jiti.import("./kanban-tool-limits.ts");
const hookJiti = createJiti(import.meta.url, {
  alias: { react: fileURLToPath(new URL("../hooks/__fixtures__/react-hook-shim.mjs", import.meta.url)) },
  interopDefault: true,
  moduleCache: false,
});
const hooksKanban = await hookJiti.import("./kanban.ts");

/** The board the mock server holds for a project key. */
function serverBoard(project, card = {}, done = {}) {
  return {
    projectDir: project,
    lanes: types.defaultLanes(),
    cards: [
      { id: "c1", title: "Existing", description: "", laneId: "lane-todo", sessionId: null, sessionTitle: null, createdAt: 1, updatedAt: 1, ...card },
      { id: "cd", title: "Done card", description: "", laneId: "lane-done", sessionId: "sd", sessionTitle: "D", createdAt: 1, updatedAt: 1, ...done },
    ],
  };
}

/**
 * A scripted fetch: `step(index)` chooses the answer for the nth call; every
 * call is recorded with its method, body and start/end times.
 */
function mockFetch(t, step) {
  const calls = [];
  const previous = globalThis.fetch;
  let i = 0;
  globalThis.fetch = async (url, init) => {
    const answer = step(i);
    const call = { url: String(url), method: init?.method ?? "GET", body: init?.body, start: Date.now() };
    calls.push(call);
    await new Promise((resolve) => setTimeout(resolve, answer.delay ?? 0));
    call.end = Date.now();
    i += 1;
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
  };
  t.after(() => {
    globalThis.fetch = previous;
  });
  return calls;
}

async function waitFor(predicate, budgetMs, what) {
  const deadline = Date.now() + budgetMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Loads a board the only way an unwatched project gets one: a blind post. */
async function loadBoard(t, project, then) {
  const calls = mockFetch(t, (i) =>
    i === 0
      ? { status: 200, body: { board: serverBoard(project), revision: 1 } }
      : then ? then(i - 1) : { status: 200, body: { board: serverBoard(project), revision: 1 } }
  );
  kanban.kanbanCreateCardForSession(project, "s0", "Seed", "lane-todo");
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 10_000, "the blind write to answer");
  return calls;
}

test("without a loaded board a mutation is a no-op: null back, nothing posted", async (t) => {
  const calls = mockFetch(t, () => ({ status: 200, body: { board: serverBoard("/k1"), revision: 1 } }));
  assert.equal(await kanban.kanbanAddCard("/k1", "lane-todo", { title: "No board yet" }), null);
  assert.equal(kanban.kanbanAdvanceCard("/k1", "c1"), null);
  assert.equal(calls.length, 0);
});

test("kanbanCreateCardForSession posts blind for an unloaded board; the answer loads it", (t) => {
  const calls = mockFetch(t, () => ({ status: 200, body: { board: serverBoard("/k2"), revision: 7 } }));
  kanban.kanbanCreateCardForSession("/k2", "s1", "Session one", "lane-todo");
  return waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 10_000, "the blind post").then(async () => {
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url, "/api/kanban");
    const posted = JSON.parse(calls[0].body);
    assert.equal(posted.action, "create-card-for-session");
    assert.equal(posted.cwd, "/k2");
    assert.equal(posted.sessionId, "s1");
    assert.equal(posted.laneId, "lane-todo");

    // The success adopted the server's board: ordinary mutations now run.
    const card = await kanban.kanbanAddCard("/k2", "lane-todo", { title: "After load" });
    assert.ok(card && card.title === "After load");
    await waitFor(() => calls.length >= 2, 5_000, "the mutation's post");
    assert.equal(calls.length, 2);
  });
});

test("a refused action never posts: advancing the card already in the last lane", async (t) => {
  const calls = await loadBoard(t, "/k3");
  assert.equal(kanban.kanbanAdvanceCard("/k3", "cd"), null);
  assert.equal(calls.length, 1, "the refusal changes nothing and posts nothing");
});

test("an edit that changes nothing does not post", async (t) => {
  const calls = await loadBoard(t, "/k4");
  kanban.kanbanUpdateCard("/k4", "c1", { title: "Existing" });
  assert.equal(calls.length, 1, "the same-board result is not posted");
});

test("a manual move reorders optimistically and posts its beforeCardId; add-card answers the server card id", async (t) => {
  const base = serverBoard("/kmv");
  const added = { id: "card-server-2", title: "Second", description: "", laneId: "lane-todo", sessionId: null, sessionTitle: null, createdAt: 2, updatedAt: 2 };
  const withAdded = { ...base, cards: [...base.cards, added] };
  const moved = shared.moveCardToLane(withAdded, added.id, "lane-todo", 3, "c1");
  const calls = await loadBoard(t, "/kmv", (i) =>
    i === 0
      ? { status: 200, body: { board: withAdded, revision: 2, createdCardId: added.id } }
      : { status: 200, body: { board: moved, revision: 3 } }
  );
  const second = await kanban.kanbanAddCard("/kmv", "lane-todo", { title: "Second" });
  assert.ok(second);
  assert.equal(second.id, "card-server-2", "kanbanAddCard returns the real server card, not the client-chosen id");
  kanban.kanbanMoveCard("/kmv", second.id, "lane-todo", "c1");
  assert.deepEqual(
    kanban.kanbanBoardSnapshotForTests("/kmv").cards.filter((c) => c.laneId === "lane-todo").map((c) => c.id),
    [second.id, "c1"],
    "the reorder shows at once",
  );
  await waitFor(() => calls.length >= 3, 5_000, "the move's post");
  assert.deepEqual(JSON.parse(calls[1].body).laneId, "lane-todo", "the add went first");
  const posted = JSON.parse(calls[2].body);
  assert.equal(posted.action, "move-card");
  assert.equal(posted.cardId, second.id);
  assert.equal(posted.laneId, "lane-todo");
  assert.equal(posted.beforeCardId, "c1");
});

test("a move that lands where the card already is posts nothing", async (t) => {
  const calls = await loadBoard(t, "/kmv3");
  // c1 is alone in Todo: last is where it already is.
  kanban.kanbanMoveCard("/kmv3", "c1", "lane-todo", null);
  assert.equal(calls.length, 1, "the same-board result is not posted");
});

test("a move the board forbids posts nothing: a linked card into the backlog", async (t) => {
  const calls = await loadBoard(t, "/kmv4");
  const before = kanban.kanbanBoardSnapshotForTests("/kmv4");
  kanban.kanbanMoveCard("/kmv4", "cd", "lane-backlog", null);
  assert.equal(calls.length, 1);
  assert.equal(kanban.kanbanBoardSnapshotForTests("/kmv4"), before, "the refusal changes nothing");
});

test("writes of one board go out one at a time, in order", async (t) => {
  const calls = await loadBoard(t, "/k5", (i) => ({ status: 200, body: { board: serverBoard("/k5"), revision: 2 + i }, delay: 200 }));
  kanban.kanbanAddCard("/k5", "lane-todo", { title: "Second" });
  kanban.kanbanAddCard("/k5", "lane-todo", { title: "Third" });
  await waitFor(() => calls.length >= 3, 10_000, "the two queued writes");
  const [first, second, third] = calls;
  assert.ok(second.start >= first.end, "the second write starts only after the first answered");
  assert.ok(third.start >= second.end, "the third waits for the second");
});

test("a session-missing failure re-posts 1.5 s apart and links when the session appears", { timeout: 30_000 }, async (t) => {
  // Mocked clock (+ Date): the 1.5 s retries run on tick(), so the spacing
  // assertion is exact and a loaded machine cannot stretch the real 4.5 s.
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.document = previousDoc;
    globalThis.fetch = previousFetch;
  });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const missing = () => ({ status: 404, body: { error: "That session does not exist in this project", code: "session-missing" } });
  const linked = { status: 200, body: { board: serverBoard("/k6", { sessionId: "s1", sessionTitle: "S1" }), revision: 9 } };
  const calls = [];
  let i = 0;
  globalThis.fetch = (url, init) => {
    const n = i++;
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    const answer = n === 0 ? { status: 200, body: { board: serverBoard("/k6"), revision: 1 } } : n < 4 ? missing() : linked;
    return (async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
    })();
  };

  kanban.kanbanCreateCardForSession("/k6", "s0", "Seed", "lane-todo"); // the blind seed
  await flush();
  t.mock.timers.tick(0);
  await flush(); // seed adopted

  const started = Date.now();
  kanban.kanbanLinkCard("/k6", "c1", "s1", "S1"); // attempt 1, missing
  await flush();
  t.mock.timers.tick(0);
  await flush(); // retry armed at 1.5 s
  for (let attempt = 2; attempt <= 4; attempt++) {
    t.mock.timers.tick(1500); // the 1.5 s retry
    await flush();
    t.mock.timers.tick(0);
    await flush(); // missing again, or (attempt 4) the linked board adopted
  }
  assert.equal(calls.length, 5, "the four attempts");
  assert.ok(Date.now() - started >= 4_400, "the three retries keep their 1.5 s spacing");
  // The success adopted the linked board: a later edit posts against it.
  kanban.kanbanUpdateCard("/k6", "c1", { title: "Renamed" });
  await flush();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(calls.length, 6, "the edit's post");
});

test("a permanently missing session is dropped after the retries: rollback, quiet resync, Retry re-posts the kept write, board linked", { timeout: 30_000 }, async (t) => {
  // Mocked clock: the three 1.5 s retries and the exhaustion are ticked,
  // so the rollback + quiet resync land at exact mocked times.
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.document = previousDoc;
    globalThis.fetch = previousFetch;
  });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const missing = () => ({ status: 404, body: { error: "That session does not exist in this project", code: "session-missing" } });
  const calls = [];
  let i = 0;
  globalThis.fetch = (url, init) => {
    const n = i++;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), method: init?.method ?? "GET", body });
    // From the Retry on, the server's board already has the link (the session
    // exists by then): both the re-posted write and the refetch answer it.
    const linked = { status: 200, body: { board: serverBoard("/k7", { sessionId: "s1", sessionTitle: "S1" }), revision: 9 } };
    const answer = n === 0 ? { status: 200, body: { board: serverBoard("/k7"), revision: 1 } } : n < 5 ? missing() : n >= 7 && (body?.action === "link-session" || body === undefined) ? linked : { status: 200, body: { board: serverBoard("/k7"), revision: 2 } };
    return (async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
    })();
  };

  kanban.kanbanCreateCardForSession("/k7", "s0", "Seed", "lane-todo"); // the blind seed
  await flush();
  t.mock.timers.tick(0);
  await flush(); // seed adopted

  kanban.kanbanLinkCard("/k7", "c1", "s1", "S1"); // attempt 1, missing
  await flush();
  t.mock.timers.tick(0);
  await flush();
  for (let attempt = 2; attempt <= 4; attempt++) {
    t.mock.timers.tick(1500); // the 1.5 s retry
    await flush();
    t.mock.timers.tick(0);
    await flush(); // attempt 4 fails for good: rollback, then the quiet resync GET
  }
  assert.ok(calls.slice(1, 5).every((c) => c.method === "POST"), "the four attempts");
  // The quiet resync is a read-only GET (no board view watches this board: create=0).
  assert.equal(calls[5].method, "GET");
  assert.ok(calls[5].url.includes("create=0"));
  // The rolled-back board is still what the server holds: a new card posts.
  kanban.kanbanAddCard("/k7", "lane-todo", { title: "After rollback" });
  await flush();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(calls.length, 7, "the card's post");
  // The banner's Retry does not just refetch: it re-posts what the entry kept.
  kanban.retryBoardForTests("/k7");
  await flush();
  t.mock.timers.tick(0);
  await flush();
  // The refetch uses the entry's normal read kind (create=0 here: no board
  // view watches this board in the test), and the kept write is re-posted
  // (the POST lands a microtask later: enqueue chains, the fetch fires first).
  assert.equal(calls[7].method, "GET");
  assert.ok(calls[7].url.includes("create=0"), "a strip-only board refetches without creating");
  assert.equal(calls[8].method, "POST", "the kept write is re-posted, not dropped");
  assert.equal(calls[8].body.action, "link-session");
  assert.equal(calls[8].body.sessionId, "s1");
  // This time the session exists: the success adopts and the board is linked.
  assert.equal(kanban.kanbanBoardSnapshotForTests("/k7")?.cards.find((c) => c.id === "c1")?.sessionId, "s1");
  assert.equal(calls.length, 9);
});

test("the watch lifecycle: the first watcher polls, the last stops it, a re-acquire on a cached board checks now", async (t) => {
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    globalThis.document = previousDoc;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    const body = String(url).includes("revOnly=1") ? { revision: 7 } : { board: serverBoard("/pw"), revision: 7 };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  };
  t.after(() => {
    globalThis.fetch = previous;
  });

  const revs = () => calls.filter((c) => c.url.includes("revOnly=1")).length;
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const release1 = kanban.acquireBoardWatcherForTests("/pw", true);
  await flush();
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].url.includes("revOnly=1"), "the creating read goes out immediately");
  assert.equal(revs(), 0);

  t.mock.timers.tick(2500);
  await flush(); // the poll reschedules itself in a microtask
  assert.equal(revs(), 1, "one revision poll per tick while watched");
  t.mock.timers.tick(2500);
  await flush();
  assert.equal(revs(), 2);

  const release2 = kanban.acquireBoardWatcherForTests("/pw");
  await flush();
  assert.equal(revs(), 3, "re-acquiring a cached board checks now");

  release1();
  t.mock.timers.tick(2500);
  await flush();
  assert.equal(revs(), 4, "one watcher left, the poll continues");

  release2();
  t.mock.timers.tick(2500);
  await flush();
  t.mock.timers.tick(2500);
  await flush();
  assert.equal(revs(), 4, "no watcher left, no more polls");
});

test("the revision poll stays quiet while a write is pending, then resumes", { timeout: 30_000 }, async (t) => {
  // Mocked timers: real-time waits let a loaded machine reorder the 2.5 s poll
  // tick against the 3 s write (check.sh has seen the tick land after the write
  // "answered"). On a mocked clock the order is the assertion.
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const previousFetch = globalThis.fetch;
  const calls = [];
  let writeDone = false; // a revOnly after the write answers 9 (no spurious refetch)
  globalThis.fetch = (url, init) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const call = { url: u, method };
    calls.push(call);
    const isRev = u.includes("revOnly=1");
    const hang = method === "POST" && String(init?.body ?? "").includes("New"); // the pending write
    const delay = hang ? 3000 : 0;
    const body = method === "POST"
      ? { board: serverBoard("/pw", hang ? { title: "New" } : {}), revision: hang ? 9 : 1 }
      : isRev ? { revision: writeDone ? 9 : 1 } : { board: serverBoard("/pw"), revision: 1 };
    return (async () => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (hang) writeDone = true;
      call.end = Date.now();
      return { ok: true, status: 200, json: async () => body };
    })();
  };
  let release = null;
  t.after(() => {
    release?.();
    globalThis.document = previousDoc;
    globalThis.fetch = previousFetch;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const revs = () => calls.filter((c) => c.url.includes("revOnly=1")).length;

  // Seed the board through the client's own blind path, not loadBoard:
  // loadBoard installs its own fetch mock, which would shadow this one.
  // The sandwich order matters: the fetch (and its mocked response delay)
  // only exists after the write's microtask has run, so flush, then tick,
  // then flush again to adopt the answer.
  kanban.kanbanCreateCardForSession("/pw", "s0", "Seed", "lane-todo");
  await flush();
  t.mock.timers.tick(0);
  await flush();

  release = kanban.acquireBoardWatcherForTests("/pw");
  await flush();
  t.mock.timers.tick(0);
  await flush(); // the acquire's immediate revision check
  assert.equal(revs(), 1, "the acquire of a cached board checks the revision now");

  kanban.kanbanAddCard("/pw", "lane-todo", { title: "New" }); // the POST answers at 3 s
  await flush();
  const write = calls.filter((c) => c.method === "POST").pop();
  assert.ok(write, "the write POST went out");

  t.mock.timers.tick(2500); // the poll tick lands inside the pending window (answers at 3 s)
  await flush();
  assert.equal(write.end, undefined, "the write is still pending");
  assert.equal(revs(), 1, "the tick inside the pending window sent no request");

  t.mock.timers.tick(500); // the write answers at 3 s and is adopted
  await flush();
  assert.ok(write.end !== undefined, "the pending write answered");

  t.mock.timers.tick(2500); // the next tick: queue drained, the poll resumes
  await flush();
  t.mock.timers.tick(0);
  await flush(); // ...and its revOnly answer lands
  assert.ok(revs() >= 2, "the poll resumed once the queue drained");
});
test("one fetch in flight per board: a second watcher during the load starts no second request", { timeout: 30_000 }, async (t) => {
  // Mocked timers: the 300 ms load delay sits on the mocked clock, so the
  // mid-flight assertion and the resumption tick are exact, not raced.
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  let release1 = null;
  let release2 = null;
  t.after(() => {
    release1?.();
    release2?.();
    globalThis.document = previousDoc;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const calls = mockFetch(t, (i) => {
    if (i === 0) return { status: 200, delay: 300, body: { board: serverBoard("/pw2"), revision: 3 } };
    return { status: 200, body: { revision: 3 } };
  });

  release1 = kanban.acquireBoardWatcherForTests("/pw2", true);
  release2 = kanban.acquireBoardWatcherForTests("/pw2");
  await flush(); // the first load is in flight (answers at 300 ms)
  assert.equal(calls.length, 1, "the second watcher reuses the in-flight load, not a new request");

  t.mock.timers.tick(300); // the load answers and is adopted
  await flush();
  assert.equal(calls.filter((c) => c.url.includes("revOnly=1")).length, 0, "not loaded yet means no revision poll");

  release1(); // one watcher left: the next tick polls
  t.mock.timers.tick(2500);
  await flush();
  t.mock.timers.tick(0);
  await flush(); // its revOnly answer lands (3 === 3, no refetch)
  assert.ok(calls.filter((c) => c.url.includes("revOnly=1")).length >= 1, "the poll went out once the load has answered and fetching is clear");
  assert.equal(calls[0].method, "GET");
});

test("a hidden tab skips the poll and the visible check is immediate", { timeout: 30_000 }, async (t) => {
  // Mocked timers: the post-show check arrives via a setTimeout(0), and the
  // real-clock version timed out on a loaded machine waiting for it.
  const previousDoc = globalThis.document;
  const handlers = {};
  const stub = {
    visibilityState: "visible",
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: (type) => { delete handlers[type]; },
  };
  globalThis.document = stub;
  let release = null;
  t.after(() => {
    release?.();
    globalThis.document = previousDoc;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const calls = mockFetch(t, () => ({ status: 200, body: { board: serverBoard("/pw3"), revision: 4 } }));
  const revs = () => calls.filter((c) => c.url.includes("revOnly=1")).length;

  release = kanban.acquireBoardWatcherForTests("/pw3");
  await flush(); // the creating GET goes out in a microtask
  t.mock.timers.tick(0);
  await flush(); // its answer is adopted
  assert.equal(calls[0].method, "GET");
  assert.equal(revs(), 0);

  stub.visibilityState = "hidden";
  handlers.visibilitychange(); // disarms the 2.5 s timer
  t.mock.timers.tick(2700); // past one poll interval, while hidden
  await flush();
  assert.equal(revs(), 0, "a hidden tab's poll never fires");

  stub.visibilityState = "visible";
  handlers.visibilitychange(); // one check straight away, then re-arm
  t.mock.timers.tick(0);
  await flush();
  assert.equal(revs(), 1, "one check as soon as the tab is shown, no burst");
});

test("an identical refetch keeps the board object; a changed one replaces it", async (t) => {
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const previousFetch = globalThis.fetch;
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  let revCount = 0;
  let fullCount = 0;
  const settle = async () => {
    for (let n = 0; n < 5; n++) {
      await flush();
      t.mock.timers.tick(0);
      await flush();
    }
  };
  globalThis.fetch = (url, init) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const isRev = u.includes("revOnly=1");
    let body;
    if (method === "POST") body = { board: serverBoard("/pw4"), revision: 1 };
    else if (isRev) body = { revision: ++revCount + 1 }; // each distinct → each forces a full fetch
    else body = { board: serverBoard(fullCount++ < 2 ? {} : { title: "Replaced" }), revision: revCount + 1 };
    return (async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { ok: true, status: 200, json: async () => body };
    })();
  };
  let release = null;
  t.after(() => {
    release?.();
    globalThis.document = previousDoc;
    globalThis.fetch = previousFetch;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  kanban.kanbanCreateCardForSession("/pw4", "s0", "Seed", "lane-todo");
  await settle();
  release = kanban.acquireBoardWatcherForTests("/pw4");
  await settle(); // immediate check (rev 2) → identical full fetch #1
  assert.equal(revCount, 1);
  assert.equal(fullCount, 1, "one full fetch after the changed revision");
  const before = kanban.kanbanBoardSnapshotForTests("/pw4");
  assert.ok(before, "the board is settled and non-null");

  t.mock.timers.tick(2500);
  await settle(); // rev 3 → identical full fetch #2
  assert.equal(fullCount, 2, "a second full fetch went out");
  assert.equal(kanban.kanbanBoardSnapshotForTests("/pw4"), before, "identical JSON keeps the object: no re-render");

  t.mock.timers.tick(2500);
  await settle(); // rev 4 → full fetch #3, changed board
  assert.ok(fullCount >= 3, "the changed board was fetched");
  assert.notEqual(kanban.kanbanBoardSnapshotForTests("/pw4"), before, "changed JSON replaces the object");
});

test("a GET answering while a write is pending is discarded: that write's board lands", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  let release = null;
  t.after(() => {
    release?.();
    globalThis.document = previousDoc;
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const key = "/pw5";
  // Self-contained mock (no shared helper: this file has two writers).
  const calls = [];
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  let i = 0;
  globalThis.fetch = (url, init) => {
    const call = { url: String(url), method: init?.method ?? "GET" };
    calls.push(call);
    const n = i++;
    const answer =
      n === 0 ? { delay: 0, body: { board: serverBoard(key), revision: 1 } } // the blind seed
      : n === 1 ? { delay: 0, body: { revision: 9 } } // revision moved → full refetch follows
      : n === 2 ? { delay: 1000, body: { board: serverBoard(key, { id: "c-x" }), revision: 9 } } // the slow GET
      : n === 3 ? { delay: 3000, body: { board: serverBoard(key, { id: "c-y" }), revision: 10 } } // the pending write
      : { delay: 0, body: { board: serverBoard(key, { id: "c-y" }), revision: 10 } };
    return (async () => {
      await new Promise((resolve) => setTimeout(resolve, answer.delay));
      call.end = Date.now();
      return { ok: true, status: 200, json: async () => answer.body };
    })();
  };

  kanban.kanbanCreateCardForSession(key, "s0", "Seed", "lane-todo");
  await flush();
  t.mock.timers.tick(0);
  await flush(); // seed adopted, board shown

  release = kanban.acquireBoardWatcherForTests(key);
  await flush();
  t.mock.timers.tick(0);
  await flush(); // revOnly answered 9, the slow full GET is now in flight

  kanban.kanbanAddCard(key, "lane-todo", { title: "In flight" });
  await flush(); // the write posts and hangs for 3 s

  t.mock.timers.tick(1000);
  await flush(); // the GET answers while the write is still pending → discarded
  t.mock.timers.tick(2000);
  await flush(); // the write answers → adopted

  const moved = kanban.kanbanAdvanceCard(key, "c-y");
  assert.ok(moved && moved.id === "lane-plan", "the in-flight GET was discarded; the pending write's board is current");
});

test("a GET answering after a finished write is discarded via loadId: the write's board stays", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  let release = null;
  t.after(() => {
    release?.();
    globalThis.document = previousDoc;
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const key = "/pw6";
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  let i = 0;
  globalThis.fetch = () => {
    const n = i++;
    const answer =
      n === 0 ? { delay: 0, body: { board: serverBoard(key), revision: 1 } } // the blind seed
      : n === 1 ? { delay: 0, body: { revision: 9 } } // revision moved → full refetch follows
      : n === 2 ? { delay: 1000, body: { board: serverBoard(key, { id: "c-x" }), revision: 9 } } // the slow GET, captured loadId
      : { delay: 300, body: { board: serverBoard(key, { id: "c-y" }), revision: 10 } }; // the write, answers first
    return (async () => {
      await new Promise((resolve) => setTimeout(resolve, answer.delay));
      return { ok: true, status: 200, json: async () => answer.body };
    })();
  };

  kanban.kanbanCreateCardForSession(key, "s0", "Seed", "lane-todo");
  await flush(); t.mock.timers.tick(0); await flush(); // seed adopted
  release = kanban.acquireBoardWatcherForTests(key);
  await flush(); t.mock.timers.tick(0); await flush(); // rev 9 seen, slow GET in flight

  kanban.kanbanAddCard(key, "lane-todo", { title: "New" }); // POST answers at 300 ms
  await flush(); t.mock.timers.tick(300); await flush(); // write lands: loadId bumped, queue empty
  const settled = kanban.kanbanBoardSnapshotForTests(key);
  assert.ok(settled && settled.cards[0].id === "c-y", "the write's board is shown");

  t.mock.timers.tick(700); await flush(); // the slow GET answers at 1000 ms: too late
  const after = kanban.kanbanBoardSnapshotForTests(key);
  assert.equal(after, settled, "the stale GET changed nothing: loadId discarded it");
  assert.equal(after.cards[0].id, "c-y", "the write's board stays, not the stale c-x");
});

test("kanbanMoveCard moves a card last in the target lane; refusals and no-ops never post", async (t) => {
  const project = "/pw-move";
  // A sessionless card ahead of the linked one in the target lane, so the
  // append is observable (the moved card lands after it).
  const seed = () => ({
    projectDir: project,
    lanes: types.defaultLanes(),
    cards: [
      { id: "ca", title: "A", description: "", laneId: "lane-deploy", sessionId: null, sessionTitle: null, createdAt: 1, updatedAt: 1 },
      { id: "cd", title: "D", description: "", laneId: "lane-done", sessionId: "sd", sessionTitle: "D", createdAt: 2, updatedAt: 2 },
    ],
  });
  const calls = mockFetch(t, (i) =>
    i === 0
      ? { status: 200, body: { board: seed(), revision: 1 } } // the blind seed
      : { status: 200, body: { board: shared.moveCardToLane(seed(), "cd", "lane-deploy", Date.now()), revision: 2 } } // the write
  );
  kanban.kanbanCreateCardForSession(project, "s0", "Seed", "lane-todo");
  await waitFor(() => calls.length === 1 && calls[0].end !== undefined, 10_000, "the seed to answer");

  const moved = kanban.kanbanMoveCard(project, "cd", "lane-deploy");
  assert.ok(moved && moved.id === "lane-deploy", "the move answers with the target lane");
  await waitFor(() => calls.length === 2 && calls[1].end !== undefined, 10_000, "the move to post");
  const posted = JSON.parse(calls[1].body);
  assert.deepEqual({ action: posted.action, cardId: posted.cardId, laneId: posted.laneId }, { action: "move-card", cardId: "cd", laneId: "lane-deploy" }, "the POST carries the move-card action");

  let board = kanban.kanbanBoardSnapshotForTests(project);
  assert.equal(board.cards.find((c) => c.id === "cd").laneId, "lane-deploy", "the adopted server board shows the card in the new lane");
  assert.equal(board.cards[board.cards.length - 1].id, "cd", "the moved card is last in the board's card list (append)");

  // Refusals: a sessionless card to a work lane, a linked card to the backlog,
  // and a same-lane move — none of them posts, the board is untouched.
  const postedBefore = calls.length;
  assert.equal(kanban.kanbanMoveCard(project, "ca", "lane-implement"), null, "a sessionless card to a work lane is refused");
  assert.equal(kanban.kanbanMoveCard(project, "cd", "lane-backlog"), null, "a linked card to the backlog is refused");
  assert.equal(kanban.kanbanMoveCard(project, "cd", "lane-deploy")?.id, "lane-deploy", "a same-lane move answers but is a no-op");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls.length, postedBefore, "no refusal or no-op posted");
  board = kanban.kanbanBoardSnapshotForTests(project);
  assert.equal(board.cards.find((c) => c.id === "ca").laneId, "lane-deploy", "the refused card did not move");
  assert.equal(board.cards.find((c) => c.id === "cd").laneId, "lane-deploy", "the linked card stayed out of the backlog");
});

test("kanbanMoveCard rolls back a foreign-device refusal and keeps the server text for the banner", async (t) => {
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  let view;
  t.after(() => {
    view?.unmount();
    globalThis.document = previousDoc;
  });
  const refusal = "This card is linked to another device and cannot be edited or moved.";
  const project = "/pw-move-foreign";
  const board = serverBoard(project, { id: "c1", laneId: "lane-todo", sessionId: "s1", sessionTitle: "Other device" });
  const calls = mockFetch(t, (i) => {
    if (i === 0) return { status: 200, body: { board, revision: 1 } };
    if (i === 1) return { status: 200, body: { revision: 1 } };
    if (i === 2) return { status: 400, body: { error: refusal, code: "refused" } };
    return { status: 200, body: { board, revision: 1 } };
  });
  hooksKanban.kanbanCreateCardForSession(project, "s0", "Seed", "lane-todo");
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 10_000, "the board seed");
  view = renderHook(() => hooksKanban.useKanbanBoardStatus(project), {});
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the watcher's revision check");
  view.flush();
  assert.equal(view.result.status, "ready");

  const cardLane = () => hooksKanban.kanbanBoardSnapshotForTests(project).cards.find((c) => c.id === "c1").laneId;
  hooksKanban.kanbanMoveCard(project, "c1", "lane-plan", null);
  assert.equal(cardLane(), "lane-plan", "the move is optimistic");
  await waitFor(() => {
    view.flush();
    return view.result.status === "error";
  }, 5_000, "the refused move's error state");
  assert.equal(view.result.error, refusal, "the server refusal text is kept for the banner");
  assert.equal(cardLane(), "lane-todo", "the optimistic move rolled back");
  assert.deepEqual(JSON.parse(calls[2].body), { cwd: project, action: "move-card", cardId: "c1", laneId: "lane-plan", beforeCardId: null });
});

// -- comments ---------------------------------------------------------------
// A thread is not part of the board: it has its own read and its own cache,
// while its writes go through the board route (one lock, one revision). The
// revision that write answers with is what makes every open thread refetch.

test("adding a comment posts once, adopts the bumped revision, then reloads that card's thread", async (t) => {
  const calls = mockFetch(t, (i) =>
    i === 0
      ? { status: 200, body: { board: serverBoard("/kc"), revision: 9 } }
      : { status: 200, body: { cardId: "c1", comments: [], total: 0, revision: 9 } }
  );
  const posted = kanban.kanbanAddCardComment("/kc", "c1", "  a note  ");
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 10_000, "the write and the thread read");
  assert.equal(await posted, true);

  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "/api/kanban");
  assert.deepEqual(JSON.parse(calls[0].body), { cwd: "/kc", cardId: "c1", action: "add-comment", body: "a note" });

  assert.equal(calls[1].method, "GET");
  assert.match(calls[1].url, /^\/api\/kanban\/comments\?cwd=%2Fkc&cardId=c1&limit=20$/);
});

test("adding a comment forwards optional attachmentIds", async (t) => {
  const calls = mockFetch(t, (i) =>
    i === 0
      ? { status: 200, body: { board: serverBoard("/kcimg"), revision: 2 } }
      : { status: 200, body: { cardId: "c1", comments: [], total: 0, revision: 2 } }
  );
  kanban.kanbanAddCardComment("/kcimg", "c1", "With image", ["att-1", "att-2"]);
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 10_000, "the write and the thread read");

  assert.deepEqual(JSON.parse(calls[0].body), {
    cwd: "/kcimg",
    cardId: "c1",
    action: "add-comment",
    body: "With image",
    attachmentIds: ["att-1", "att-2"],
  });
});

test("comment cache keeps attachment metadata and normalizes legacy comments to an empty list", async (t) => {
  const attachment = {
    id: "att-1",
    boardId: "board-1",
    contentType: "image/png",
    size: 4,
    url: "/boards/board-1/attachments/att-1",
  };
  const calls = mockFetch(t, () => ({
    status: 200,
    body: {
      cardId: "c1",
      comments: [commentRow(1, { attachments: [attachment] }), commentRow(2)],
      total: 2,
      revision: 1,
    },
  }));
  const view = renderHook(() => hooksKanban.useKanbanCardComments("/kcimgcache", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the comment page");
  view.flush();
  assert.deepEqual(view.result.comments[0].attachments, [attachment]);
  assert.deepEqual(view.result.comments[1].attachments, []);
});

test("a blank comment is not posted at all", (t) => {
  const calls = mockFetch(t, () => ({ status: 200, body: { board: serverBoard("/kc2"), revision: 1 } }));
  kanban.kanbanAddCardComment("/kc2", "c1", "   ");
  kanban.kanbanAddCardComment(null, "c1", "note");
  assert.equal(calls.length, 0);
});

test("deleting a comment posts its id; the thread is reloaded, not patched", async (t) => {
  const calls = mockFetch(t, (i) =>
    i === 0
      ? { status: 200, body: { board: serverBoard("/kc3"), revision: 4 } }
      : { status: 200, body: { cardId: "c1", comments: [], total: 0, revision: 4 } }
  );
  kanban.kanbanDeleteCardComment("/kc3", "c1", "m1");
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 10_000, "the delete and the thread read");
  assert.deepEqual(JSON.parse(calls[0].body), { cwd: "/kc3", cardId: "c1", action: "delete-comment", commentId: "m1" });
  assert.equal(calls[1].url, "/api/kanban/comments?cwd=%2Fkc3&cardId=c1&limit=20");
});

test("a failed comment write changes no board and reads no thread", async (t) => {
  const calls = mockFetch(t, () => ({ status: 423, body: { error: "Another process is writing the kanban board", code: "locked" } }));
  const posted = kanban.kanbanAddCardComment("/kc4", "c1", "note");
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 10_000, "the refused write");
  assert.equal(await posted, false);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls.length, 1, "a refusal is not followed by a thread read");
});

function commentRow(index, overrides = {}) {
  return {
    id: `comment-${index}`,
    cardId: "c1",
    author: "user",
    sessionId: null,
    sessionTitle: null,
    body: `Note ${index}`,
    createdAt: index,
    ...overrides,
  };
}

function activityRow(index, overrides = {}) {
  return {
    id: `act-${index}`,
    cardId: "c1",
    kind: "created",
    from: null,
    to: null,
    actorSessionId: null,
    actorSessionTitle: null,
    createdAt: index,
    ...overrides,
  };
}

test("comment paging requests the 20-row page then the page before the oldest id with the page size", async (t) => {
  assert.equal(KANBAN_COMMENT_PAGE_LIMIT, 20);
  const page = Array.from({ length: KANBAN_COMMENT_PAGE_LIMIT }, (_, index) => commentRow(index + 1));
  const total = KANBAN_COMMENT_PAGE_LIMIT + 5;
  const older = Array.from({ length: 5 }, (_, index) => commentRow(index + 1, {
    id: `comment-older-${index + 1}`,
    body: `Older note ${index + 1}`,
  }));
  const calls = mockFetch(t, (index) => index === 0
    ? { status: 200, body: { cardId: "c1", comments: page, total, revision: 1 } }
    : { status: 200, body: { cardId: "c1", comments: older, total, revision: 1 } });
  const view = renderHook(() => hooksKanban.useKanbanCardComments("/kcpage", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the first comment page");
  view.flush();
  assert.equal(calls[0].url, `/api/kanban/comments?cwd=%2Fkcpage&cardId=c1&limit=${KANBAN_COMMENT_PAGE_LIMIT}`);
  assert.equal(view.result.status, "ready");
  assert.equal(view.result.hasMore, true);
  assert.equal(view.result.comments.length, KANBAN_COMMENT_PAGE_LIMIT);

  view.result.loadOlder();
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the older comment page");
  view.flush();
  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].url, `/api/kanban/comments?cwd=%2Fkcpage&cardId=c1&limit=20&before=comment-1`);
  assert.equal(view.result.comments.length, total);
  assert.equal(view.result.comments[0].id, "comment-older-1", "the older page goes first");
  assert.equal(view.result.hasMore, false, "loaded >= total hides the control");
});

test("a short older page below total keeps Load older available", async (t) => {
  const page = Array.from({ length: KANBAN_COMMENT_PAGE_LIMIT }, (_, index) => commentRow(index + 1));
  const total = KANBAN_COMMENT_PAGE_LIMIT + 5;
  const older = commentRow(0, { id: "comment-extra", body: "Short older page" });
  const calls = mockFetch(t, (index) => index === 0
    ? { status: 200, body: { cardId: "c1", comments: page, total, revision: 1 } }
    : { status: 200, body: { cardId: "c1", comments: [older], total, revision: 1 } });
  const view = renderHook(() => hooksKanban.useKanbanCardComments("/kcshort", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the first comment page");
  view.flush();
  view.result.loadOlder();
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the short older comment page");
  view.flush();
  assert.equal(view.result.comments.length, KANBAN_COMMENT_PAGE_LIMIT + 1);
  assert.equal(view.result.hasMore, true, "loaded < total keeps Load older even after a short page");
});

test("deleting a comment and refreshing the first page drops the deleted row from the cached thread", async (t) => {
  const comments = [commentRow(1), commentRow(2), commentRow(3)];
  const refreshed = [comments[0], comments[2]];
  const calls = mockFetch(t, (index) => {
    if (index === 0) return { status: 200, body: { cardId: "c1", comments, total: 3, revision: 1 } };
    if (index === 1) return { status: 200, body: { board: serverBoard("/kcdel"), revision: 2 } };
    return { status: 200, body: { cardId: "c1", comments: refreshed, total: 2, revision: 2 } };
  });
  const view = renderHook(() => hooksKanban.useKanbanCardComments("/kcdel", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the first comment page");
  view.flush();
  assert.deepEqual(view.result.comments.map((comment) => comment.id), ["comment-1", "comment-2", "comment-3"]);

  hooksKanban.kanbanDeleteCardComment("/kcdel", "c1", "comment-2");
  await waitFor(() => calls.length >= 3 && calls[2].end !== undefined, 5_000, "the delete and refreshed page");
  view.flush();
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(JSON.parse(calls[1].body), { cwd: "/kcdel", cardId: "c1", action: "delete-comment", commentId: "comment-2" });
  assert.equal(calls[2].url, "/api/kanban/comments?cwd=%2Fkcdel&cardId=c1&limit=20");
  assert.deepEqual(view.result.comments.map((comment) => comment.id), ["comment-1", "comment-3"]);
  assert.equal(view.result.total, 2);
  assert.equal(view.result.hasMore, false);
});

test("a loaded older page survives a first-page refresh while the deleted first-page row disappears", async (t) => {
  const all = Array.from({ length: 25 }, (_, index) => commentRow(index + 1));
  const firstPage = all.slice(5);
  const olderPage = all.slice(0, 5);
  const afterDelete = all.filter((comment) => comment.id !== "comment-10");
  const refreshedPage = afterDelete.slice(-KANBAN_COMMENT_PAGE_LIMIT);
  const calls = mockFetch(t, (index) => {
    if (index === 0) return { status: 200, body: { cardId: "c1", comments: firstPage, total: 25, revision: 1 } };
    if (index === 1) return { status: 200, body: { cardId: "c1", comments: olderPage, total: 25, revision: 1 } };
    if (index === 2) return { status: 200, body: { board: serverBoard("/kcolder"), revision: 2 } };
    return { status: 200, body: { cardId: "c1", comments: refreshedPage, total: 24, revision: 2 } };
  });
  const view = renderHook(() => hooksKanban.useKanbanCardComments("/kcolder", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the first comment page");
  view.flush();
  assert.equal(view.result.comments.length, 20);
  assert.equal(view.result.hasMore, true);

  view.result.loadOlder();
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the older comment page");
  view.flush();
  assert.equal(calls[1].url, "/api/kanban/comments?cwd=%2Fkcolder&cardId=c1&limit=20&before=comment-6");
  assert.equal(view.result.comments.length, 25);
  assert.equal(view.result.hasMore, false);

  hooksKanban.kanbanDeleteCardComment("/kcolder", "c1", "comment-10");
  await waitFor(() => calls.length >= 4 && calls[3].end !== undefined, 5_000, "the delete and refreshed page");
  view.flush();
  const ids = view.result.comments.map((comment) => comment.id);
  assert.deepEqual(ids, afterDelete.map((comment) => comment.id), "older rows stay oldest first and the deleted first-page row is gone");
  assert.equal(ids.filter((id) => id === "comment-5").length, 1, "the boundary row moved into the page without duplication");
  assert.equal(view.result.total, 24);
  assert.equal(view.result.hasMore, false);
});

test("activity paging requests the 10-row page then the page before the oldest id with the page size", async (t) => {
  const limit = types.KANBAN_ACTIVITY_PAGE_LIMIT;
  assert.equal(limit, 10);
  const page = Array.from({ length: limit }, (_, index) => activityRow(index + 1));
  const older = Array.from({ length: limit }, (_, index) => activityRow(index + 1, { id: `old-${index + 1}` }));
  const total = limit * 2;
  const calls = mockFetch(t, (index) => index === 0
    ? { status: 200, body: { cardId: "c1", activity: page, total, revision: 1 } }
    : { status: 200, body: { cardId: "c1", activity: older, total, revision: 1 } });
  const view = renderHook(() => hooksKanban.useKanbanCardActivity("/kapage", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the first activity page");
  view.flush();
  assert.equal(calls[0].url, `/api/kanban/activity?cwd=%2Fkapage&cardId=c1&limit=${limit}`);
  assert.equal(view.result.status, "ready");
  assert.equal(view.result.hasMore, true);

  view.result.loadOlder();
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the older activity page");
  view.flush();
  assert.equal(calls[1].url, `/api/kanban/activity?cwd=%2Fkapage&cardId=c1&limit=10&before=act-1`);
  assert.equal(view.result.activity.length, total);
  assert.equal(view.result.hasMore, false, "loaded >= total hides the control");
});

test("an activity first-page refresh drops rows missing from the refreshed range and keeps strict older pages", async (t) => {
  const limit = types.KANBAN_ACTIVITY_PAGE_LIMIT;
  const all = Array.from({ length: 20 }, (_, index) => activityRow(index + 1));
  const firstPage = all.slice(10);
  const olderPage = all.slice(0, 10);
  const afterDelete = all.filter((event) => event.id !== "act-15");
  const refreshed = afterDelete.slice(-limit);
  const board = serverBoard("/kactmerge");
  const calls = mockFetch(t, (index) => {
    if (index === 0) return { status: 200, body: { board, revision: 1 } };
    if (index === 1) return { status: 200, body: { cardId: "c1", activity: firstPage, total: 20, revision: 1 } };
    if (index === 2) return { status: 200, body: { cardId: "c1", activity: olderPage, total: 20, revision: 1 } };
    if (index === 3) return { status: 200, body: { board, revision: 2 } };
    return { status: 200, body: { cardId: "c1", activity: refreshed, total: 19, revision: 2 } };
  });
  hooksKanban.kanbanCreateCardForSession("/kactmerge", "s0", "Seed", "lane-todo");
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 5_000, "the board seed");
  const view = renderHook(() => hooksKanban.useKanbanCardActivity("/kactmerge", "c1"), {});
  t.after(() => view.unmount());
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the first activity page");
  view.flush();
  assert.equal(view.result.activity.length, limit);
  assert.equal(view.result.hasMore, true);

  view.result.loadOlder();
  await waitFor(() => calls.length >= 3 && calls[2].end !== undefined, 5_000, "the older activity page");
  view.flush();
  assert.equal(calls[1].url, "/api/kanban/activity?cwd=%2Fkactmerge&cardId=c1&limit=10");
  assert.equal(calls[2].url, "/api/kanban/activity?cwd=%2Fkactmerge&cardId=c1&limit=10&before=act-11");
  assert.equal(view.result.activity.length, 20);
  assert.equal(view.result.hasMore, false);

  await hooksKanban.kanbanAddCard("/kactmerge", "lane-todo", { title: "Trigger revision" });
  view.flush();
  await waitFor(() => calls.length >= 5 && calls[4].end !== undefined, 5_000, "the refreshed activity page");
  view.flush();
  const ids = view.result.activity.map((event) => event.id);
  assert.deepEqual(ids, afterDelete.map((event) => event.id), "older rows stay oldest first and the row missing from the first page is gone");
  assert.equal(ids.filter((id) => id === "act-10").length, 1, "the boundary row moved into the page without duplication");
  assert.equal(view.result.total, 19);
  assert.equal(view.result.hasMore, false);
});

test("a server refusal message reaches the board status error", async (t) => {
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  let view;
  t.after(() => {
    view?.unmount();
    globalThis.document = previousDoc;
  });
  const refusal = "This card is linked to another device; it may be read and commented on, but not edited or moved.";
  const board = serverBoard("/kerr");
  const calls = mockFetch(t, (i) => {
    if (i === 0) return { status: 200, body: { board, revision: 1 } };
    if (i === 1) return { status: 200, body: { revision: 1 } };
    if (i === 2) return { status: 400, body: { error: refusal, code: "refused" } };
    return { status: 200, body: { board, revision: 1 } };
  });
  hooksKanban.kanbanCreateCardForSession("/kerr", "s0", "Seed", "lane-todo");
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 10_000, "the blind seed");
  view = renderHook(() => hooksKanban.useKanbanBoardStatus("/kerr"), {});
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the watcher's revision check");
  view.flush();
  assert.equal(view.result.status, "ready");
  hooksKanban.kanbanAddCard("/kerr", "lane-todo", { title: "Refused" });
  await waitFor(() => {
    view.flush();
    return view.result.status === "error";
  }, 5_000, "the refused write's error state");
  assert.equal(view.result.error, refusal, "the server's refusal text is kept for the banner");
});

// ---------------------------------------------------------------------------
// Card keys (`PIW-42`)
// ---------------------------------------------------------------------------

test("a prefix rename shows at once, posts once, and rolls back when the server refuses it", async (t) => {
  const board = { ...serverBoard("/kkey"), cardPrefix: "PROJE", nextCardNumber: 3 };
  const renamed = { ...board, cardPrefix: "WEB", cardPrefixAliases: ["PROJE"] };
  const calls = mockFetch(t, (i) => {
    if (i === 0) return { status: 200, body: { board, revision: 1 } };
    if (i === 1) return { status: 200, body: { board: renamed, revision: 2 } };
    if (i === 2) return { status: 400, body: { error: "The prefix \"BEE\" already belongs to another project's board on this machine.", code: "refused" } };
    return { status: 200, body: { board: renamed, revision: 2 } };
  });
  kanban.kanbanCreateCardForSession("/kkey", "s0", "Seed", "lane-todo");
  await waitFor(() => calls.length >= 1 && calls[0].end !== undefined, 10_000, "the blind write to answer");
  assert.equal(kanban.kanbanBoardSnapshotForTests("/kkey").cardPrefix, "PROJE");

  kanban.kanbanSetCardPrefix("/kkey", "web");
  assert.equal(kanban.kanbanBoardSnapshotForTests("/kkey").cardPrefix, "WEB", "the optimistic board already reads WEB");
  await waitFor(() => calls.length >= 2 && calls[1].end !== undefined, 5_000, "the rename's post");
  assert.equal(JSON.parse(calls[1].body).action, "set-card-prefix");
  assert.equal(JSON.parse(calls[1].body).prefix, "web", "the server normalizes; the client sends what was typed");
  await waitFor(() => calls.length >= 3 ? true : kanban.kanbanBoardSnapshotForTests("/kkey").cardPrefix === "WEB", 5_000, "the server's board");

  // A refusal (another project owns the prefix) drops the pending write and
  // resyncs: the board reads what the server holds, not what was typed.
  kanban.kanbanSetCardPrefix("/kkey", "bee");
  assert.equal(kanban.kanbanBoardSnapshotForTests("/kkey").cardPrefix, "BEE");
  await waitFor(() => calls.length >= 3 && calls[2].end !== undefined, 5_000, "the refused post");
  await waitFor(() => kanban.kanbanBoardSnapshotForTests("/kkey").cardPrefix === "WEB", 5_000, "the rollback");
  assert.equal(JSON.parse(calls[2].body).prefix, "bee");
});

// ---------------------------------------------------------------------------
// Board source (`bound` | `auto` | `none`)
// ---------------------------------------------------------------------------

test("the board source survives revision polls, updates on reload and empty boards, and reads a failed path as none", async (t) => {
  const previousDoc = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const previousFetch = globalThis.fetch;
  let view;
  let errorView;
  t.after(() => {
    view?.unmount();
    errorView?.unmount();
    globalThis.document = previousDoc;
    globalThis.fetch = previousFetch;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const settle = async () => {
    for (let n = 0; n < 6; n += 1) {
      await flush();
      t.mock.timers.tick(0);
      await flush();
    }
  };
  const project = "/kbs-source";
  const calls = [];
  let revision = 1;
  let board = serverBoard(project);
  let source = {
    mode: "auto",
    boardId: "board-auto",
    cardPrefix: "PIW",
    remoteUrl: "git@example.test:owner/repo.git",
  };
  globalThis.fetch = (url, init) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: u, method });
    const body = u.includes("revOnly=1")
      ? { revision }
      : { board, revision, boardSource: source };
    return Promise.resolve({ ok: true, status: 200, json: async () => body });
  };

  view = renderHook(() => hooksKanban.useKanbanBoardSource(project), {});
  await settle();
  view.flush();
  assert.deepEqual(view.result, source);
  const firstSource = view.result;

  revision = 2;
  t.mock.timers.tick(2500);
  await settle();
  view.flush();
  assert.equal(calls.filter((call) => call.url.includes("revOnly=1")).length >= 1, true, "the revision poll ran");
  assert.equal(calls.filter((call) => !call.url.includes("revOnly=1")).length >= 2, true, "the moved revision refetched the board");
  assert.equal(view.result, firstSource, "an unchanged source keeps its object across polls: no flicker");

  source = { mode: "bound", boardId: "be0ddc48-1111-2222-3333-444455556666", cardPrefix: "KBC", remoteUrl: null };
  revision = 3;
  t.mock.timers.tick(2500);
  await settle();
  view.flush();
  assert.deepEqual(view.result, source, "a changed source reaches the header from the poll");

  source = { mode: "none", remoteUrl: null };
  revision = 4;
  board = { ...serverBoard(project), cards: [] };
  await hooksKanban.kanbanReloadBoard(project);
  await settle();
  view.flush();
  assert.deepEqual(view.result, source, "an empty board keeps the response's source");

  globalThis.fetch = () => Promise.resolve({
    ok: false,
    status: 400,
    json: async () => ({ error: "No git remote", code: "refused", boardSource: { mode: "none", remoteUrl: null } }),
  });
  errorView = renderHook(() => hooksKanban.useKanbanBoardSource("/kbs-source-none"), {});
  await settle();
  errorView.flush();
  assert.deepEqual(errorView.result, { mode: "none", remoteUrl: null }, "a failed no-git read still reports none");
});
