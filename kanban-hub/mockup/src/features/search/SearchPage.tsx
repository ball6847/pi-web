import { useState } from "react";
import { cardMatches, keyOf, laneOf } from "../../lib/board";
import type { Board, Card } from "../../types";

export function SearchPage(props: { boards: Board[]; onOpen: (board: Board, card: Card) => void }) {
  const [query, setQuery] = useState("");
  const { boards } = props;
  const allResults = boards.flatMap((boardToSearch) =>
    boardToSearch.cards
      .filter((entry) => cardMatches(boardToSearch, entry, query))
      .map((entry) => ({ board: boardToSearch, card: entry })),
  );

  return (
    <section className="page narrow">
      <h1>Search</h1>
      <input
        className="search-input"
        name="search"
        aria-label="Search cards"
        autoComplete="off"
        placeholder="Search by title or key, e.g. PIW-132"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus
      />
      <div className="results">
        {allResults.map(({ board: b, card }) => (
          <button key={`${b.id}-${card.id}`} className="result" onClick={() => props.onOpen(b, card)}>
            <span className="chip" style={{ color: laneOf(b, card.lane).color }}>
              {keyOf(b, card)}
            </span>
            <span className="result-title">{card.title}</span>
            <span className="card-meta">
              {b.name} · {laneOf(b, card.lane).name}
            </span>
          </button>
        ))}
        {allResults.length === 0 && (
          <div className="empty">
            No cards match “{query}”.{" "}
            <button className="linklike" onClick={() => setQuery("")}>
              Clear search
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
