import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DndContext, DragOverlay, closestCorners } from "@dnd-kit/core";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Columns3, List, Plus, SlidersHorizontal } from "lucide-react";
import {
  cardMatches,
  keyOf,
  laneOf,
  moveLaneInBoard,
  nextLane,
  removeLaneFromBoard,
  withCardParam,
  withViewParam,
} from "../../lib/board";
import { useCardActions, usePatchBoard } from "../../lib/boards-data";
import { useUiStore } from "../../lib/store";
import { LaneColumn } from "./LaneColumn";
import { ListView } from "./ListView";
import { SortableCard } from "./SortableCard";
import { useBoardDrag } from "./useBoardDrag";
import type { Board, Card } from "../../types";

export function BoardPage(props: {
  board: Board;
  copiedKey: string;
  onCopy: (board: Board, card: Card, e: { stopPropagation: () => void }) => void;
  onOpen: (board: Board, card: Card) => void;
  onNewCard: (laneId: string) => void;
  onConfigure: () => void;
}) {
  const { board } = props;
  const mode = useUiStore((s) => s.mode);
  const setMode = useUiStore((s) => s.setMode);
  const selected = useUiStore((s) => s.selected);
  const setSelected = useUiStore((s) => s.setSelected);
  const [, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const cardActions = useCardActions();
  const patchBoardMut = usePatchBoard();
  const drag = useBoardDrag(board);

  const applyMode = (nextMode: typeof mode) => {
    setMode(nextMode);
    setSearchParams((prev) => withViewParam(prev, nextMode), { replace: true });
  };
  const visibleCards = board.cards.filter((c) => cardMatches(board, c, query));
  const linkedCount = board.cards.filter((c) => c.session).length;
  const activeCount = board.cards.filter((c) => c.lane === "implement" || c.lane === "review").length;

  function moveCard(card: Card, laneId: string, beforeId?: string | null) {
    cardActions.moveCard(board.id, card.id, laneId, beforeId);
  }
  function startSession(b: Board, card: Card) {
    cardActions.startSession(b, card);
  }
  function linkToggle(b: Board, card: Card) {
    cardActions.linkToggle(b, card);
  }
  function deleteCard(b: Board, card: Card) {
    cardActions.deleteCard(b.id, card.id);
    if (selected?.cardId === card.id && selected?.boardId === b.id) {
      setSelected(null);
      setSearchParams((prev) => withCardParam(prev, null), { replace: true });
    }
  }

  return (
    <section className="page board-page">
      <div className="board-head">
        <div>
          <div className="crumb">
            {board.id} · prefix {board.prefix}
          </div>
          <h1>{board.name}</h1>
          <div className="stats">
            <span>
              <b>{board.cards.length}</b> cards
            </span>
            <span>
              <b>{activeCount}</b> in flight
            </span>
            <span>
              <b>{linkedCount}</b> sessions linked
            </span>
            <span>Updated {board.updated}</span>
          </div>
        </div>
        <div className="board-actions">
          <div className="segmented">
            <button className={mode === "board" ? "on" : ""} onClick={() => applyMode("board")}>
              <Columns3 size={13} />
              Board
            </button>
            <button className={mode === "list" ? "on" : ""} onClick={() => applyMode("list")}>
              <List size={13} />
              List
            </button>
          </div>
          <input
            className="filter"
            name="filter"
            aria-label="Filter cards"
            autoComplete="off"
            placeholder="Filter cards"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button className="ghost icon-btn" onClick={props.onConfigure}>
                <SlidersHorizontal size={14} />
                Configure
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content className="tooltip" sideOffset={7}>
                Prefix, notice, lanes
                <Tooltip.Arrow className="tooltip-arrow" />
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
          <button className="primary icon-btn" onClick={() => props.onNewCard("backlog")}>
            <Plus size={14} />
            Card
          </button>
        </div>
      </div>

      {query && (
        <div className="filter-note">
          {visibleCards.length} of {board.cards.length} cards.
          {visibleCards.length === 0 && (
            <>
              {" "}
              <button className="linklike" onClick={() => setQuery("")}>
                Clear filter
              </button>
            </>
          )}
        </div>
      )}

      {mode === "board" ? (
        <DndContext
          sensors={drag.sensors}
          collisionDetection={closestCorners}
          onDragStart={drag.onDragStart}
          onDragOver={drag.onDragOver}
          onDragEnd={drag.onDragEnd}
          onDragCancel={drag.onDragCancel}
        >
          <div className="columns">
            {board.lanes.map((lane) => {
              const laneCards = visibleCards.filter((c) => c.lane === lane.id);
              return (
                <LaneColumn
                  key={lane.id}
                  board={board}
                  lane={lane}
                  cards={laneCards}
                  overId={drag.overLaneId}
                  onConfigure={props.onConfigure}
                  onMoveLane={(laneToMove, direction) => {
                    const nextBoard = moveLaneInBoard(board, laneToMove.id, direction);
                    patchBoardMut.mutate({ boardId: board.id, patch: { lanes: nextBoard.lanes } });
                  }}
                  onDeleteLane={(laneToDelete) => {
                    const nextBoard = removeLaneFromBoard(board, laneToDelete.id);
                    patchBoardMut.mutate({
                      boardId: board.id,
                      patch: { lanes: nextBoard.lanes, cards: nextBoard.cards },
                    });
                  }}
                  quickAdd={
                    <button className="quick-add" onClick={() => props.onNewCard(lane.id)}>
                      <Plus size={13} /> Add a card
                    </button>
                  }
                >
                  {laneCards.map((card, i) => (
                    <SortableCard
                      key={card.id}
                      board={board}
                      card={card}
                      index={i}
                      copiedKey={props.copiedKey}
                      onOpen={props.onOpen}
                      onCopy={props.onCopy}
                      onMoveNext={(cardToMove) => {
                        const laneAfterCard = nextLane(board, cardToMove);
                        if (laneAfterCard) moveCard(cardToMove, laneAfterCard.id);
                      }}
                      onStart={startSession}
                      onLink={linkToggle}
                      onDelete={deleteCard}
                    />
                  ))}
                </LaneColumn>
              );
            })}
          </div>
          <DragOverlay>
            {drag.activeCard ? (
              <article className="card overlay-card">
                <div className="card-title">{drag.activeCard.title}</div>
                <span className="chip" style={{ color: laneOf(board, drag.activeCard.lane).color }}>
                  {keyOf(board, drag.activeCard)}
                </span>
              </article>
            ) : null}
          </DragOverlay>
        </DndContext>
      ) : (
        <ListView board={board} cards={visibleCards} onOpen={props.onOpen} />
      )}
    </section>
  );
}
