import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { moveCardInBoard, nextLane, sessionLinkForCard } from "./board";
import { useUiStore } from "./store";
import type { Board, Card } from "../types";

export const BOARDS_QUERY_KEY = ["boards"] as const;

export type BoardsData = { boards: Board[]; revision: number };

/** Patch one board in a cached board list. Pure: returns a new list, other boards keep identity. */
export function patchBoardInList(
  boards: Board[],
  boardId: string,
  updateBoard: (board: Board) => Board,
): Board[] {
  return boards.map((boardEntry) => (boardEntry.id === boardId ? updateBoard(boardEntry) : boardEntry));
}

/** Replace one board in a cached board list with the board from a server response. Pure. */
export function replaceBoardInList(boards: Board[], next: Board): Board[] {
  return patchBoardInList(boards, next.id, () => next);
}

/** Append a created board to a cached board list. Pure. */
export function appendBoardToList(boards: Board[], next: Board): Board[] {
  return [...boards, next];
}

export function patchLocalBoard(
  queryClient: QueryClient,
  boardIdToPatch: string,
  updateBoard: (board: Board) => Board,
) {
  queryClient.setQueryData<BoardsData>(BOARDS_QUERY_KEY, (cachedBoards) =>
    cachedBoards
      ? { ...cachedBoards, boards: patchBoardInList(cachedBoards.boards, boardIdToPatch, updateBoard) }
      : cachedBoards,
  );
}

export function replaceBoardInCache(queryClient: QueryClient, next: Board) {
  patchLocalBoard(queryClient, next.id, () => next);
}

/** The cached board for one id, or undefined when the cache/board is absent. */
export function snapshotBoardData(queryClient: QueryClient, boardId: string): Board | undefined {
  return queryClient.getQueryData<BoardsData>(BOARDS_QUERY_KEY)?.boards.find((b) => b.id === boardId);
}

/**
 * Restore only one card from a previous board snapshot, keeping every other
 * card/field as it now is in `board`. Pure. Used for drag cancel/drop rewind
 * and for rolling back a single card patch without clobbering interleaved
 * writes to other cards (F-014).
 */
export function restoreCardFromSnapshot(board: Board, previous: Board, cardId: string): Board {
  const previousCard = previous.cards.find((c) => c.id === cardId);
  if (!previousCard) return board;
  const previousIndex = previous.cards.findIndex((c) => c.id === cardId);
  const cards = board.cards.filter((c) => c.id !== cardId);
  cards.splice(Math.min(Math.max(previousIndex, 0), cards.length), 0, previousCard);
  return { ...board, cards };
}

/**
 * Undo only the fields a card patch touched, on the card as it now sits in
 * `board` (restoring its pre-patch position when the patch moved it). Pure.
 */
export function rollbackCardPatch(board: Board, previous: Board, cardId: string, patch: CardPatch): Board {
  const previousCard = previous.cards.find((c) => c.id === cardId);
  if (!previousCard) return board;
  const currentIndex = board.cards.findIndex((c) => c.id === cardId);
  const currentCard = currentIndex >= 0 ? board.cards[currentIndex] : previousCard;
  const restored: Record<string, unknown> = { ...currentCard };
  const previousRecord = previousCard as unknown as Record<string, unknown>;
  for (const field of Object.keys(patch)) {
    if (field === "beforeCardId") continue;
    if (previousRecord[field] !== undefined) restored[field] = previousRecord[field];
    else delete restored[field];
  }
  const cards = board.cards.filter((c) => c.id !== cardId);
  const insertAt =
    patch.lane !== undefined
      ? Math.min(
          Math.max(
            previous.cards.findIndex((c) => c.id === cardId),
            0,
          ),
          cards.length,
        )
      : Math.min(Math.max(currentIndex, 0), cards.length);
  cards.splice(insertAt, 0, restored as unknown as Card);
  return { ...board, cards };
}

/** Undo only the fields a board patch touched. Pure. */
export function rollbackBoardPatch(board: Board, previous: Board, patch: Partial<Board>): Board {
  const restored: Record<string, unknown> = { ...board };
  const previousRecord = previous as unknown as Record<string, unknown>;
  for (const field of Object.keys(patch)) {
    if (previousRecord[field] !== undefined) restored[field] = previousRecord[field];
    else delete restored[field];
  }
  return restored as unknown as Board;
}

/** Re-insert a deleted card at its pre-delete position, unless it is back already. Pure. */
export function rollbackCardDelete(board: Board, previous: Board, cardId: string): Board {
  if (board.cards.some((c) => c.id === cardId)) return board;
  const previousCard = previous.cards.find((c) => c.id === cardId);
  if (!previousCard) return board;
  const previousIndex = previous.cards.findIndex((c) => c.id === cardId);
  const cards = [...board.cards];
  cards.splice(Math.min(Math.max(previousIndex, 0), cards.length), 0, previousCard);
  return { ...board, cards };
}

/** Remove the optimistic comment a failed post added (at its known index, else the last match). Pure. */
export function rollbackAddedComment(
  board: Board,
  cardId: string,
  commentIndex: number,
  body: string,
): Board {
  return {
    ...board,
    cards: board.cards.map((card) => {
      if (card.id !== cardId) return card;
      const atIndex = card.comments[commentIndex]?.body === body ? commentIndex : -1;
      const lastMatch = card.comments.map((c) => c.body).lastIndexOf(body);
      const removeAt = atIndex >= 0 ? atIndex : lastMatch;
      if (removeAt < 0) return card;
      return { ...card, comments: card.comments.filter((_, i) => i !== removeAt) };
    }),
  };
}

type BoardsMutationContext = { previousBoard: Board | undefined; commentIndex?: number };

async function snapshotBeforePatch(
  queryClient: QueryClient,
  boardId: string,
): Promise<BoardsMutationContext> {
  await queryClient.cancelQueries({ queryKey: BOARDS_QUERY_KEY });
  return { previousBoard: snapshotBoardData(queryClient, boardId) };
}

export type CardPatch = Omit<Partial<Card>, "status"> & {
  beforeCardId?: string | null;
  /** `null` clears the unread/running status (the wire form of `status: undefined`). */
  status?: Card["status"] | null;
};

export function useBoards() {
  const authed = useUiStore((s) => s.authed);
  return useQuery({ queryKey: BOARDS_QUERY_KEY, queryFn: api.boards, enabled: authed });
}

export function usePatchCard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { boardId: string; cardId: string; patch: CardPatch }) =>
      api.patchCard(v.boardId, v.cardId, v.patch),
    onMutate: async (v) => {
      const context = await snapshotBeforePatch(queryClient, v.boardId);
      const { beforeCardId, status: statusPatch, ...cardPatch } = v.patch;
      patchLocalBoard(queryClient, v.boardId, (b) => {
        const moved = cardPatch.lane ? moveCardInBoard(b, v.cardId, cardPatch.lane, beforeCardId ?? null) : b;
        return {
          ...moved,
          cards: moved.cards.map((c) =>
            c.id === v.cardId
              ? {
                  ...c,
                  ...cardPatch,
                  ...(statusPatch !== undefined ? { status: statusPatch ?? undefined } : {}),
                }
              : c,
          ),
        };
      });
      return context;
    },
    onError: (_error, v, context) => {
      if (context?.previousBoard) {
        const previous = context.previousBoard;
        patchLocalBoard(queryClient, v.boardId, (b) => rollbackCardPatch(b, previous, v.cardId, v.patch));
      }
      useUiStore.getState().setMutationError("Couldn't save the card — change rolled back");
    },
    onSuccess: (data) => replaceBoardInCache(queryClient, data.board),
  });
}

export function useDeleteCard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { boardId: string; cardId: string }) => api.deleteCard(v.boardId, v.cardId),
    onMutate: async (v) => {
      const context = await snapshotBeforePatch(queryClient, v.boardId);
      patchLocalBoard(queryClient, v.boardId, (b) => ({
        ...b,
        cards: b.cards.filter((c) => c.id !== v.cardId),
      }));
      return context;
    },
    onError: (_error, v, context) => {
      if (context?.previousBoard) {
        const previous = context.previousBoard;
        patchLocalBoard(queryClient, v.boardId, (b) => rollbackCardDelete(b, previous, v.cardId));
      }
      useUiStore.getState().setMutationError("Couldn't delete the card — change rolled back");
    },
    onSuccess: (data) => replaceBoardInCache(queryClient, data.board),
  });
}

export function useAddComment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { boardId: string; cardId: string; body: string; images: string[] }) =>
      api.addComment(v.boardId, v.cardId, v.body, v.images),
    onMutate: async (v) => {
      const context = await snapshotBeforePatch(queryClient, v.boardId);
      const commentIndex = context.previousBoard?.cards.find((c) => c.id === v.cardId)?.comments.length ?? 0;
      patchLocalBoard(queryClient, v.boardId, (b) => ({
        ...b,
        cards: b.cards.map((c) =>
          c.id === v.cardId
            ? {
                ...c,
                comments: [
                  ...c.comments,
                  { who: "ball", body: v.body, at: "now", ...(v.images.length ? { images: v.images } : {}) },
                ],
              }
            : c,
        ),
      }));
      return { ...context, commentIndex };
    },
    onError: (_error, v, context) => {
      if (context?.previousBoard) {
        patchLocalBoard(queryClient, v.boardId, (b) =>
          rollbackAddedComment(b, v.cardId, context.commentIndex ?? 0, v.body),
        );
      }
      useUiStore.getState().setMutationError("Couldn't post the comment — change rolled back");
    },
    onSuccess: (data) => replaceBoardInCache(queryClient, data.board),
  });
}

export function useCreateCard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { boardId: string; title: string; desc?: string; lane: string }) =>
      api.createCard(v.boardId, v),
    // No optimistic card: the server mints the id/number, so a failure has
    // nothing to roll back — it only needs to surface instead of vanishing.
    onError: () => {
      useUiStore.getState().setMutationError("Couldn't create the card — nothing was added");
    },
    onSuccess: (data) => replaceBoardInCache(queryClient, data.board),
  });
}

export function useCreateBoard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.createBoard(name),
    onError: () => {
      useUiStore.getState().setMutationError("Couldn't create the board — nothing was added");
    },
    onSuccess: (data) => {
      queryClient.setQueryData<BoardsData>(BOARDS_QUERY_KEY, (old) =>
        old ? { ...old, boards: appendBoardToList(old.boards, data.board) } : old,
      );
    },
  });
}

export function usePatchBoard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { boardId: string; patch: Partial<Board> }) => api.patchBoard(v.boardId, v.patch),
    onMutate: async (v) => {
      const context = await snapshotBeforePatch(queryClient, v.boardId);
      patchLocalBoard(queryClient, v.boardId, (b) => ({ ...b, ...v.patch }));
      return context;
    },
    onError: (_error, v, context) => {
      if (context?.previousBoard) {
        const previous = context.previousBoard;
        patchLocalBoard(queryClient, v.boardId, (b) => rollbackBoardPatch(b, previous, v.patch));
      }
      useUiStore.getState().setMutationError("Couldn't save the board — change rolled back");
    },
    onSuccess: (data) => replaceBoardInCache(queryClient, data.board),
  });
}

/**
 * The card actions duplicated between the board page and the detail sheet,
 * in one hook (lib, so both features may use it). Session links come from
 * `sessionLinkForCard`; the hardcoded literals live only there (F-005/F-009).
 */
export function useCardActions() {
  const patchCardMut = usePatchCard();
  const deleteCardMut = useDeleteCard();

  function moveCard(boardId: string, cardId: string, laneId: string, beforeId?: string | null) {
    // No local pre-patch: usePatchCard patches optimistically after taking
    // its rollback snapshot, so a failed save restores the card's lane.
    patchCardMut.mutate({
      boardId,
      cardId,
      patch: { lane: laneId, beforeCardId: beforeId ?? null },
    });
  }

  function startSession(b: Board, card: Card) {
    const next = card.lane === "backlog" ? nextLane(b, card) : null;
    patchCardMut.mutate({
      boardId: b.id,
      cardId: card.id,
      patch: {
        session: card.session ?? sessionLinkForCard(card, "New session"),
        ...(next ? { lane: next.id } : {}),
      },
    });
  }

  function linkToggle(b: Board, card: Card) {
    patchCardMut.mutate({
      boardId: b.id,
      cardId: card.id,
      patch: card.session
        ? { session: null, status: null }
        : { session: sessionLinkForCard(card, "This session") },
    });
  }

  function deleteCard(boardId: string, cardId: string) {
    deleteCardMut.mutate({ boardId, cardId });
  }

  /** Mark-as-read persists through the card PATCH like every other write (F-017). */
  function markAsRead(boardId: string, cardId: string) {
    patchCardMut.mutate({ boardId, cardId, patch: { status: null } });
  }

  /** Comment delete persists by PATCHing the card's remaining comments (F-017). */
  function deleteComment(b: Board, card: Card, commentIndex: number) {
    patchCardMut.mutate({
      boardId: b.id,
      cardId: card.id,
      patch: { comments: card.comments.filter((_, i) => i !== commentIndex) },
    });
  }

  return { moveCard, startSession, linkToggle, deleteCard, markAsRead, deleteComment };
}
