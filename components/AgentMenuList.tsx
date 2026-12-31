import React from "react";
import type { SessionAgentSummary } from "@/lib/session-agent-shared";

interface AgentMenuListProps {
  choices: SessionAgentSummary[];
  selectedAgentId?: string;
  onOptionClick: (agentId: string, isActive: boolean) => void;
  onKeyDown: React.KeyboardEventHandler<HTMLDivElement>;
  menuRef: React.RefObject<HTMLDivElement | null>;
  isMobile: boolean;
}

export function AgentMenuList({
  choices,
  selectedAgentId,
  onOptionClick,
  onKeyDown,
  menuRef,
  isMobile,
}: AgentMenuListProps) {
  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Agent"
      className="motion-open-up"
      onKeyDown={onKeyDown}
      style={{
        position: "absolute",
        bottom: "calc(100% + 6px)",
        right: 0,
        width: isMobile ? "calc(100vw - 16px)" : "min(360px, calc(100vw - 24px))",
        maxWidth: "calc(100vw - 16px)",
        maxHeight: "min(320px, calc(100dvh - 160px))",
        overflowY: "auto",
        zIndex: 100,
        background: "var(--bg)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
        minWidth: 200,
      }}
    >
      {choices.map((agent) => {
        const isActive = agent.id === selectedAgentId;
        return (
          <button
            key={agent.id}
            role="menuitemradio"
            aria-checked={isActive}
            onClick={() => onOptionClick(agent.id, isActive)}
            title={agent.description}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              width: "100%",
              padding: "7px 12px",
              background: isActive ? "var(--bg-selected)" : "none",
              border: "none",
              color: isActive ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              textAlign: "left",
              fontWeight: isActive ? 600 : 400,
              whiteSpace: "normal",
            }}
            onMouseEnter={(event) => { if (!isActive) event.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(event) => { if (!isActive) event.currentTarget.style.background = "none"; }}
          >
            {isActive
              ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: 2 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
              : <span style={{ width: 10, flexShrink: 0 }} />}
            <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
              <span>{agent.label}</span>
              <span style={{ fontSize: 11, color: "var(--text-dim)", fontWeight: 400, overflowWrap: "anywhere" }}>{agent.description}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
