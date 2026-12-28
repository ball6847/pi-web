import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragCancelEvent,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { moveCardInBoard } from "../../lib/board";
import {
  patchLocalBoard,
  restoreCardFromSnapshot,
  snapshotBoardData,
  usePatchCard,
} from "../../lib/boards-data";
import type { Board } from "../../types";

export function useBoardDrag(board: Board) {
  const queryClient = useQueryClient();
  const patchCardMut = usePatchCard();
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [overLaneId, setOverLaneId] = useState<string | null>(null);
  // This board as it was before this drag's first optimistic move, so cancel
  // (and a failed drop save) puts the dragged card back where it started —
  // restoring only that card, never later writes to other cards (F-014).
  const preDragBoardRef = useRef<Board | undefined | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const activeCard = activeCardId ? (board.cards.find((c) => c.id === activeCardId) ?? null) : null;

  function rewindDraggedCard(cardId: string) {
    const preDragBoard = preDragBoardRef.current;
    preDragBoardRef.current = null;
    if (preDragBoard) {
      patchLocalBoard(queryClient, board.id, (b) => restoreCardFromSnapshot(b, preDragBoard, cardId));
    }
  }

  function onDragStart(event: DragStartEvent) {
    preDragBoardRef.current = snapshotBoardData(queryClient, board.id);
    setActiveCardId(String(event.active.id));
  }
  function onDragOver(event: DragOverEvent) {
    if (!event.over) return;
    const overId = String(event.over.id);
    const activeId = String(event.active.id);
    const targetLaneId = overId.startsWith("lane:")
      ? overId.slice("lane:".length)
      : board.cards.find((c) => c.id === overId)?.lane;
    setOverLaneId(targetLaneId ?? null);
    if (targetLaneId)
      patchLocalBoard(queryClient, board.id, (b) =>
        moveCardInBoard(b, activeId, targetLaneId, overId.startsWith("lane:") ? null : overId),
      );
  }
  function onDragEnd(event: DragEndEvent) {
    const activeId = String(event.active.id);
    const card = board.cards.find((c) => c.id === activeId);
    // Rewind the dragged card to its pre-drag state first: the mutation then
    // snapshots that state, patches optimistically to the drop lane, and
    // rolls back to the pre-drag state if the save fails.
    rewindDraggedCard(activeId);
    if (card) {
      patchCardMut.mutate({
        boardId: board.id,
        cardId: card.id,
        patch: { lane: card.lane, beforeCardId: null },
      });
    }
    setActiveCardId(null);
    setOverLaneId(null);
  }
  function onDragCancel(event: DragCancelEvent) {
    rewindDraggedCard(String(event.active.id));
    setActiveCardId(null);
    setOverLaneId(null);
  }

  return { sensors, activeCard, overLaneId, onDragStart, onDragOver, onDragEnd, onDragCancel };
}
