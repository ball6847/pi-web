import type { Board, Card, Lane, SessionLink } from "../types";

export const keyOf = (board: Pick<Board, "prefix">, card: Pick<Card, "number">): string =>
  `${board.prefix}-${card.number}`;

/** The one place the mock's local device identity is spelled (F-009). */
export const LOCAL_DEVICE_ID = "ball-macbook";

/** Build the canonical session-link shape for a card (types.ts / GLOSSARY). */
export function sessionLinkForCard(card: Pick<Card, "id">, title: string): SessionLink {
  return { harness: "pi", deviceId: LOCAL_DEVICE_ID, sessionId: `sess-${card.id}`, title };
}

/** Shared card filter matcher for the board filter and the search page. */
export function cardMatches(boardToSearch: Board, card: Card, searchText: string): boolean {
  const normalized = searchText.trim().toLowerCase();
  return (
    !normalized ||
    card.title.toLowerCase().includes(normalized) ||
    card.desc.toLowerCase().includes(normalized) ||
    keyOf(boardToSearch, card).toLowerCase().includes(normalized)
  );
}

/** Plain-text excerpt of a Markdown description, for board cards and lists. */
export function markdownExcerpt(markdown: string, maxChars = 140): string {
  const text = markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "[$1]")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__|\*|_|`{1,3}|~~)/g, "")
    .replace(/^[-*>+]\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

export const laneOf = (board: Board, laneId: string): Lane =>
  board.lanes.find((lane) => lane.id === laneId) ??
  board.lanes[0] ??
    // Zero-lane board: an explicit placeholder instead of an undefined Lane.
    { id: laneId, name: laneId, color: "#86868b", instructions: "", description: "" };

export function nextLane(board: Board, card: Card): Lane | null {
  const index = board.lanes.findIndex((lane) => lane.id === card.lane);
  return index >= 0 && index < board.lanes.length - 1 ? board.lanes[index + 1] : null;
}

export const nextCardNumber = (board: Pick<Board, "cards">): number =>
  Math.max(0, ...board.cards.map((card) => card.number)) + 1;

/** Set or clear the open-card param, keeping every other param. Never mutates the input. */
export function withCardParam(prev: URLSearchParams, cardKey: string | null): URLSearchParams {
  const next = new URLSearchParams(prev);
  if (cardKey) next.set("card", cardKey);
  else next.delete("card");
  return next;
}

/** Set the list view param, or clear it for the default board view. Never mutates the input. */
export function withViewParam(prev: URLSearchParams, mode: "board" | "list"): URLSearchParams {
  const next = new URLSearchParams(prev);
  if (mode === "list") next.set("view", "list");
  else next.delete("view");
  return next;
}

/** Move a lane one step in board order. The function is pure. It returns the board unchanged at either end. */
export function moveLaneInBoard(board: Board, laneId: string, direction: -1 | 1): Board {
  const index = board.lanes.findIndex((lane) => lane.id === laneId);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= board.lanes.length) return board;
  const lanes = [...board.lanes];
  [lanes[index], lanes[targetIndex]] = [lanes[targetIndex], lanes[index]];
  return { ...board, lanes };
}

/** Delete a lane and move its cards to Backlog. The function is pure. Backlog itself stays. */
export function removeLaneFromBoard(board: Board, laneId: string): Board {
  if (laneId === "backlog") return board;
  return {
    ...board,
    lanes: board.lanes.filter((lane) => lane.id !== laneId),
    cards: board.cards.map((card) => (card.lane === laneId ? { ...card, lane: "backlog" } : card)),
  };
}

/** Move a card to a lane, optionally before another card. The function is pure. It returns a new board. */
export function moveCardInBoard(
  board: Board,
  cardId: string,
  laneId: string,
  beforeId?: string | null,
): Board {
  const moving = board.cards.find((card) => card.id === cardId);
  if (!moving) return board;
  const remainingCards = board.cards.filter((card) => card.id !== cardId);
  const moved: Card =
    moving.lane === laneId
      ? moving
      : {
          ...moving,
          lane: laneId,
          activity: [
            ...moving.activity,
            { text: `Moved ${laneOf(board, moving.lane).name} → ${laneOf(board, laneId).name}`, at: "now" },
          ],
        };
  const insertIndex = beforeId ? remainingCards.findIndex((card) => card.id === beforeId) : -1;
  if (insertIndex >= 0) remainingCards.splice(insertIndex, 0, moved);
  else remainingCards.push(moved);
  return { ...board, cards: remainingCards };
}
