import { useNavigate } from "react-router-dom";
import type { Board } from "../../types";

export function BoardsPage(props: { boards: Board[] }) {
  const navigate = useNavigate();
  const { boards } = props;
  return (
    <section className="page">
      <h1>Boards</h1>
      <div className="board-grid">
        {boards.map((b) => {
          const done = b.cards.filter((c) => c.lane === "done").length;
          return (
            <button key={b.id} className="board-tile" onClick={() => navigate(`/board/${b.id}`)}>
              <div className="tile-top">
                <span className="tile-name">{b.name}</span>
                <span className="chip">{b.prefix}</span>
              </div>
              <div className="tile-meta">
                {b.cards.length} cards · {done} done · {b.updated}
              </div>
              <div className="tile-bar">
                {b.lanes.map((lane) => {
                  const n = b.cards.filter((c) => c.lane === lane.id).length;
                  return n ? <span key={lane.id} style={{ flex: n, background: lane.color }} /> : null;
                })}
              </div>
              <div className="tile-lanes">
                {b.lanes
                  .filter((l) => b.cards.some((c) => c.lane === l.id))
                  .map((lane) => (
                    <span key={lane.id}>
                      {lane.name} {b.cards.filter((c) => c.lane === lane.id).length}
                    </span>
                  ))}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
