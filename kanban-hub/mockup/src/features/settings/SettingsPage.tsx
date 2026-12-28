import { useState } from "react";
import { Plus } from "lucide-react";
import { ThemeSwitch } from "../theme/ThemeSwitch";
import type { Board } from "../../types";

export function SettingsPage(props: { boards: Board[]; revision: number; onNewBoard: () => void }) {
  const [rotateArmed, setRotateArmed] = useState(false);
  const { boards, revision } = props;
  const serverHost =
    typeof window !== "undefined" && window.location.host ? window.location.host : "kanban-hub.local";

  return (
    <section className="page">
      <h1>Settings</h1>
      <div className="settings">
        <div className="setting-card">
          <h2>Connection</h2>
          <div className="row">
            <span>Server</span>
            <span className="mono">{serverHost}</span>
          </div>
          <div className="row">
            <span>Status</span>
            <span>
              <span className="dot" /> Online · Revision {revision}
            </span>
          </div>
          <div className="row">
            <span>Bridge</span>
            <span className="mono">kanban-hub-mcp · stdio</span>
          </div>
        </div>
        <div className="setting-card">
          <h2>Access</h2>
          <div className="row">
            <span>Access token</span>
            <span className="mono">••••••••4f2a</span>
          </div>
          <p className="hint">Rotating logs out every machine at once.</p>
          {rotateArmed ? (
            <div className="confirm-row">
              <span>Log out every machine?</span>
              <button className="danger inline" onClick={() => setRotateArmed(false)}>
                Rotate
              </button>
              <button className="ghost" onClick={() => setRotateArmed(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button className="danger" onClick={() => setRotateArmed(true)}>
              Rotate token
            </button>
          )}
        </div>
        <div className="setting-card">
          <h2>Appearance</h2>
          <div className="row">
            <span>Theme</span>
            <ThemeSwitch />
          </div>
          <div className="row">
            <span>Font</span>
            <span className="mono">Google Sans / Manrope</span>
          </div>
        </div>
        <div className="setting-card">
          <h2>Boards</h2>
          {boards.map((b) => (
            <div className="row" key={b.id}>
              <span>{b.name}</span>
              <span className="mono">{b.id}</span>
            </div>
          ))}
          <button className="primary icon-btn" onClick={props.onNewBoard}>
            <Plus size={14} />
            New board
          </button>
        </div>
      </div>
    </section>
  );
}
