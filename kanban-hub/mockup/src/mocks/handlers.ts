import { delay, http, HttpResponse } from "msw";
import { laneTemplate, boards as seed } from "../data/seed";
import { moveCardInBoard, nextCardNumber } from "../lib/board";
import type { Board, Card } from "../types";

interface SeedBoard {
  id: string;
  name: string;
  prefix: string;
  updated: string;
  cards: Card[];
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const seedDb = (): Board[] =>
  (seed as SeedBoard[]).map((board) => ({
    ...clone(board),
    lanes: clone(laneTemplate),
    noticeTemplate: "",
    reminderTurns: 0,
  }));

// The store is in-memory, but a page reload must not silently discard writes
// the API already accepted (lane edits included), so the in-memory db is
// mirrored to sessionStorage — same tab, same session, nothing longer-lived.
// The key is versioned: a seed/shape change ships a new key and the stale
// mirror is ignored instead of silently shadowing the new seed (F-015).
// Reset the mock by clearing this key (or opening a new tab).
export const DB_STORAGE_KEY = "kh-mock-db:v1";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Shape-check a stored payload before trusting it; anything else reseeds. */
export function isStoredBoards(value: unknown): value is Board[] {
  return (
    Array.isArray(value) &&
    value.every(
      (board) =>
        isRecord(board) &&
        typeof board.id === "string" &&
        typeof board.name === "string" &&
        typeof board.prefix === "string" &&
        typeof board.noticeTemplate === "string" &&
        typeof board.reminderTurns === "number" &&
        Array.isArray(board.lanes) &&
        Array.isArray(board.cards) &&
        board.lanes.every(
          (lane) => isRecord(lane) && typeof lane.id === "string" && typeof lane.name === "string",
        ) &&
        board.cards.every(
          (card) =>
            isRecord(card) &&
            typeof card.id === "string" &&
            typeof card.number === "number" &&
            typeof card.title === "string" &&
            typeof card.lane === "string" &&
            typeof card.desc === "string" &&
            Array.isArray(card.comments) &&
            Array.isArray(card.activity),
        ),
    )
  );
}

/** Parse a stored payload; corrupt or wrong-shape data returns null (reseed). */
export function parseStoredDb(raw: string | null): Board[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isStoredBoards(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Write the mirror; quota/JSON failures are non-fatal to handlers. */
export function writeStoredDb(storage: Pick<Storage, "setItem">, data: Board[]): boolean {
  try {
    storage.setItem(DB_STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

function loadDb(): Board[] {
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(DB_STORAGE_KEY);
    const stored = parseStoredDb(raw);
    if (stored) return stored;
    if (raw) sessionStorage.removeItem(DB_STORAGE_KEY);
  } catch {
    // Corrupt or unavailable storage: fall back to the seed.
  }
  return seedDb();
}

function saveDb() {
  // Storage full/unavailable: the in-memory db still serves this page load.
  if (typeof sessionStorage !== "undefined") writeStoredDb(sessionStorage, db);
}

let db: Board[] = loadDb();

const findBoard = (id: string | readonly string[] | undefined): Board | undefined =>
  db.find((board) => board.id === String(id));

const notFound = (error: string) =>
  HttpResponse.json({ ok: false, code: "board-not-found", error }, { status: 404 });

export const handlers = [
  http.post("/api/auth/login", async ({ request }) => {
    await delay(250);
    const body = (await request.json()) as { token?: string };
    if (body.token !== "demo") {
      return HttpResponse.json(
        { ok: false, error: "Invalid token. For this mockup, use: demo" },
        { status: 401 },
      );
    }
    return HttpResponse.json({ ok: true });
  }),

  http.get("/api/boards", async () => {
    await delay(220);
    return HttpResponse.json({ boards: db, revision: 248 });
  }),

  http.post("/api/boards", async ({ request }) => {
    await delay(150);
    const body = (await request.json()) as { name?: string };
    const slug = (body.name ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (!slug) return HttpResponse.json({ ok: false, error: "Name is required" }, { status: 400 });
    if (db.some((board) => board.id === slug)) {
      return HttpResponse.json(
        { ok: false, code: "duplicate-board", error: `Board ${slug} already exists` },
        { status: 409 },
      );
    }
    const board: Board = {
      id: slug,
      name: slug,
      prefix:
        slug
          .replace(/[^a-z]/gi, "")
          .slice(0, 4)
          .toUpperCase() || "CARD",
      updated: "just now",
      lanes: clone(laneTemplate),
      cards: [],
      noticeTemplate: "",
      reminderTurns: 0,
    };
    db = [...db, board];
    saveDb();
    return HttpResponse.json({ board }, { status: 201 });
  }),

  http.post("/api/boards/:boardId/cards", async ({ params, request }) => {
    await delay(120);
    const board = findBoard(params.boardId);
    if (!board) return notFound("Board not found");
    const body = (await request.json()) as { title: string; desc?: string; lane: string };
    const card: Card = {
      id: `c${Date.now()}`,
      number: nextCardNumber(board),
      title: body.title,
      desc: body.desc ?? "",
      lane: body.lane,
      session: null,
      at: "now",
      comments: [],
      activity: [{ text: "Created", at: "now" }],
    };
    board.cards = [card, ...board.cards];
    saveDb();
    return HttpResponse.json({ board, card }, { status: 201 });
  }),

  http.patch("/api/boards/:boardId/cards/:cardId", async ({ params, request }) => {
    await delay(90);
    const board = findBoard(params.boardId);
    if (!board) return notFound("Board not found");
    const body = (await request.json()) as Partial<Card> & { beforeCardId?: string | null };
    if (body.lane) {
      const moved = moveCardInBoard(board, String(params.cardId), body.lane, body.beforeCardId ?? null);
      board.cards = moved.cards;
    }
    board.cards = board.cards.map((card) => {
      if (card.id !== String(params.cardId)) return card;
      const { beforeCardId, ...patch } = body;
      void beforeCardId;
      const next = { ...card, ...patch };
      // `status: null` is the wire form of clearing the status (F-017).
      if ((patch as { status?: unknown }).status === null) delete next.status;
      return next;
    });
    saveDb();
    return HttpResponse.json({ board });
  }),

  http.delete("/api/boards/:boardId/cards/:cardId", async ({ params }) => {
    await delay(90);
    const board = findBoard(params.boardId);
    if (!board) return notFound("Board not found");
    board.cards = board.cards.filter((card) => card.id !== String(params.cardId));
    saveDb();
    return HttpResponse.json({ board });
  }),

  http.post("/api/boards/:boardId/cards/:cardId/comments", async ({ params, request }) => {
    await delay(90);
    const board = findBoard(params.boardId);
    if (!board) return notFound("Board not found");
    const body = (await request.json()) as { body: string; images?: string[] };
    board.cards = board.cards.map((card) =>
      card.id === String(params.cardId)
        ? {
            ...card,
            comments: [
              ...card.comments,
              {
                who: "ball",
                body: body.body,
                at: "now",
                ...(body.images?.length ? { images: body.images } : {}),
              },
            ],
          }
        : card,
    );
    saveDb();
    return HttpResponse.json({ board });
  }),

  http.patch("/api/boards/:boardId", async ({ params, request }) => {
    await delay(90);
    const board = findBoard(params.boardId);
    if (!board) return notFound("Board not found");
    const body = (await request.json()) as Partial<Board>;
    Object.assign(board, body);
    saveDb();
    return HttpResponse.json({ board });
  }),
];
