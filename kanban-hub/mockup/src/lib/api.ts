import type { Board, Card } from "../types";

/** Repoint at the real server with VITE_API_BASE; empty = same origin (mock). */
const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, "") ?? "";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function json<T>(response: Response): Promise<T> {
  // Parse defensively: a non-JSON error body (502 from a proxy) must not mask
  // the HTTP status behind a JSON parse error (F-008).
  const text = await response.text();
  let data: (T & { error?: string }) | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as T & { error?: string };
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    throw new ApiError(data?.error ?? `Request failed (${response.status})`, response.status);
  }
  if (data === null) throw new ApiError(`Invalid response (${response.status})`, response.status);
  return data;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Minimal shape check on the boards payload before the UI trusts it (F-008). */
export function isBoardsPayload(value: unknown): value is { boards: Board[]; revision: number } {
  if (!isRecord(value) || !Array.isArray(value.boards) || typeof value.revision !== "number") return false;
  return value.boards.every(
    (board) =>
      isRecord(board) &&
      typeof board.id === "string" &&
      typeof board.name === "string" &&
      typeof board.prefix === "string" &&
      Array.isArray(board.lanes) &&
      Array.isArray(board.cards) &&
      board.lanes.every((lane) => isRecord(lane) && typeof lane.id === "string") &&
      board.cards.every(
        (card) =>
          isRecord(card) &&
          typeof card.id === "string" &&
          typeof card.title === "string" &&
          typeof card.lane === "string" &&
          Array.isArray(card.comments) &&
          Array.isArray(card.activity),
      ),
  );
}

const boardPath = (boardId: string) => `${API_BASE}/api/boards/${encodeURIComponent(boardId)}`;
const cardPath = (boardId: string, cardId: string) =>
  `${boardPath(boardId)}/cards/${encodeURIComponent(cardId)}`;

export const api = {
  login: (token: string) =>
    fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }).then((r) => json<{ ok: true }>(r)),

  boards: async () => {
    const data = await fetch(`${API_BASE}/api/boards`).then((r) =>
      json<{ boards: Board[]; revision: number }>(r),
    );
    if (!isBoardsPayload(data)) throw new Error("Boards response had an unexpected shape");
    return data;
  },

  createBoard: (name: string) =>
    fetch(`${API_BASE}/api/boards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => json<{ board: Board }>(r)),

  createCard: (boardId: string, input: { title: string; desc?: string; lane: string }) =>
    fetch(`${boardPath(boardId)}/cards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }).then((r) => json<{ board: Board; card: Card }>(r)),

  patchCard: (
    boardId: string,
    cardId: string,
    patch: Omit<Partial<Card>, "status"> & {
      beforeCardId?: string | null;
      status?: Card["status"] | null;
    },
  ) =>
    fetch(cardPath(boardId, cardId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<{ board: Board }>(r)),

  deleteCard: (boardId: string, cardId: string) =>
    fetch(cardPath(boardId, cardId), { method: "DELETE" }).then((r) => json<{ board: Board }>(r)),

  addComment: (boardId: string, cardId: string, body: string, images: string[] = []) =>
    fetch(`${cardPath(boardId, cardId)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body, images }),
    }).then((r) => json<{ board: Board }>(r)),

  patchBoard: (boardId: string, patch: Partial<Board>) =>
    fetch(boardPath(boardId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<{ board: Board }>(r)),
};
