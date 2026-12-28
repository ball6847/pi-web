import { useNavigate } from "react-router-dom";
import { LogOut, Plus } from "lucide-react";
import { LOCAL_DEVICE_ID } from "../../lib/board";
import type { Board } from "../../types";

export function BoardsSidebar(props: {
  boards: Board[];
  board: Board;
  onNewBoard: () => void;
  onLogout: () => void;
}) {
  const navigate = useNavigate();
  const { boards, board } = props;
  return (
    <aside className="sidebar">
      <div className="side-label">Boards</div>
      {boards.map((b) => (
        <button
          key={b.id}
          className={b.id === board.id ? "side-item active" : "side-item"}
          onClick={() => navigate(`/board/${b.id}`)}
        >
          <span className="side-name">{b.name}</span>
          <span className="count">{b.cards.length}</span>
        </button>
      ))}
      <button className="side-add" onClick={props.onNewBoard}>
        <Plus size={14} /> New board
      </button>
      <div className="side-card">
        <div className="side-card-title">Client machine</div>
        <div className="side-card-row">
          <span>Device</span>
          <b>{LOCAL_DEVICE_ID}</b>
        </div>
        <div className="side-card-row">
          <span>Bridge</span>
          <b>kanban-hub-mcp</b>
        </div>
        <div className="side-card-row">
          <span>Token</span>
          <b>Shared · ok</b>
        </div>
        <button className="logout" onClick={props.onLogout}>
          <LogOut size={13} /> Log out
        </button>
      </div>
    </aside>
  );
}
