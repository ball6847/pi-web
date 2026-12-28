import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { BellRing, LoaderCircle, MessageSquare, MoreHorizontal } from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { keyOf, laneOf, markdownExcerpt, nextLane } from "../../lib/board";
import { CopyKeyChip } from "../../lib/ui/CopyKeyChip";
import { initials } from "../../lib/ui/text";
import type { Board, Card } from "../../types";

interface CardProps {
  board: Board;
  card: Card;
  index: number;
  copiedKey: string;
  onOpen: (board: Board, card: Card) => void;
  onCopy: (board: Board, card: Card, e: { stopPropagation: () => void }) => void;
  onMoveNext: (card: Card) => void;
  onStart: (board: Board, card: Card) => void;
  onLink: (board: Board, card: Card) => void;
  onDelete: (board: Board, card: Card) => void;
}

export function SortableCard(props: CardProps) {
  const { board, card, index, copiedKey } = props;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.id,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    animationDelay: `${Math.min(index, 8) * 35}ms`,
    opacity: isDragging ? 0.45 : undefined,
  };
  const laneAfterCard = nextLane(board, card);
  const cardKey = keyOf(board, card);
  return (
    <article
      ref={setNodeRef}
      style={style}
      className="card"
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.target !== e.currentTarget) return;
        e.preventDefault();
        props.onOpen(board, card);
      }}
      {...attributes}
      {...listeners}
      onClick={() => props.onOpen(board, card)}
    >
      <div className="card-top">
        <CopyKeyChip
          cardKey={cardKey}
          copied={copiedKey === cardKey}
          color={laneOf(board, card.lane).color}
          onCopy={(e) => props.onCopy(board, card, e)}
        />
        <span className="card-top-right">
          <span className="card-time">{card.at}</span>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button className="menu-btn" aria-label="Card menu" onClick={(e) => e.stopPropagation()}>
                <MoreHorizontal size={15} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="card-menu radix"
                sideOffset={6}
                align="end"
                onClick={(e) => e.stopPropagation()}
              >
                <DropdownMenu.Item className="menu-item" onSelect={() => props.onOpen(board, card)}>
                  Open
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={(e) => props.onCopy(board, card, e)}>
                  Copy key {cardKey}
                </DropdownMenu.Item>
                {laneAfterCard && (
                  <DropdownMenu.Item className="menu-item" onSelect={() => props.onMoveNext(card)}>
                    Move to {laneAfterCard.name}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Separator className="menu-sep" />
                <DropdownMenu.Item className="menu-item" onSelect={() => props.onStart(board, card)}>
                  {card.session ? "Open session" : "Start session"}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="menu-item" onSelect={() => props.onLink(board, card)}>
                  {card.session ? "Unlink session" : "Link this session"}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="menu-item menu-danger"
                  onSelect={() => props.onDelete(board, card)}
                >
                  Delete card
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </span>
      </div>
      <div className="card-title">{card.title}</div>
      <p className="card-desc">{markdownExcerpt(card.desc)}</p>
      <div className="card-foot">
        {card.session ? (
          <>
            <span className="avatar">{initials(card.session.deviceId)}</span>
            <span className="card-meta">
              {card.session.harness} · {card.session.deviceId}
            </span>
          </>
        ) : (
          <span className="card-meta faint">No session linked</span>
        )}
        <span className="card-counts">
          {card.status === "running" && (
            <span className="status-pill running">
              <LoaderCircle size={11} className="spin" /> Running
            </span>
          )}
          {card.status === "awaiting" && (
            <span className="status-pill awaiting">
              <BellRing size={11} /> Needs input
            </span>
          )}
          {card.status === "unread" && (
            <span className="status-pill unread">
              <span className="mini-dot" /> New activity
            </span>
          )}
          {card.comments.length > 0 && (
            <span className="count-ic">
              <MessageSquare size={12} />
              {card.comments.length}
            </span>
          )}
        </span>
      </div>
    </article>
  );
}
