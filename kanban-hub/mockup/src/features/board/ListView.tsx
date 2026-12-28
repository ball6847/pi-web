import { keyOf, laneOf } from "../../lib/board";
import type { Board, Card } from "../../types";

export function ListView(props: { board: Board; cards: Card[]; onOpen: (board: Board, card: Card) => void }) {
  const { board, cards } = props;
  return (
    <div className="list">
      {board.lanes
        .flatMap((lane) => cards.filter((c) => c.lane === lane.id))
        .map((card) => (
          <button key={card.id} className="list-row" onClick={() => props.onOpen(board, card)}>
            <span className="chip" style={{ color: laneOf(board, card.lane).color }}>
              {keyOf(board, card)}
            </span>
            <span className="list-title">{card.title}</span>
            <span className="lane-tag">
              <span className="lane-dot" style={{ background: laneOf(board, card.lane).color }} />
              {laneOf(board, card.lane).name}
            </span>
            <span className="card-meta">
              {card.session ? `${card.session.harness} · ${card.session.deviceId}` : "No session"}
            </span>
            <span className="card-time">{card.at}</span>
          </button>
        ))}
    </div>
  );
}
