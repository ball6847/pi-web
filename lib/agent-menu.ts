import type { SessionAgentSummary } from "./session-agent-shared";

export function orderAgentChoices(choices: readonly SessionAgentSummary[]): SessionAgentSummary[] {
  return [
    ...choices.filter((agent) => agent.kind === "builtin"),
    ...choices.filter((agent) => agent.kind === "custom"),
  ];
}

export function nextAgentMenuIndex(key: string, currentIndex: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key !== "ArrowDown" && key !== "ArrowUp") return null;
  const base = currentIndex < 0 || currentIndex >= count
    ? (key === "ArrowDown" ? -1 : 0)
    : currentIndex;
  return key === "ArrowDown" ? (base + 1) % count : (base - 1 + count) % count;
}
