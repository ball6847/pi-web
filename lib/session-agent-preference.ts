import { getBrowserStorage } from "./browser-storage";
import { readWorkspaceMap } from "./workspace-memory";

const STORAGE_KEY = "pi-web:session-agent-by-project";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isCustomAgentId(value: unknown): value is string {
  return typeof value === "string"
    && (value.startsWith("preset:") || value.startsWith("profile:"))
    && value.slice(value.indexOf(":") + 1).trim().length > 0;
}

export function getPreferredCustomAgent(
  projectKey: string,
  storage: StorageLike | null = getBrowserStorage(),
): string | null {
  if (!storage) return null;
  try {
    const map = readWorkspaceMap(storage, STORAGE_KEY);
    const value = Object.hasOwn(map, projectKey) ? map[projectKey] : undefined;
    return isCustomAgentId(value) ? value : null;
  } catch {
    return null;
  }
}

export function setPreferredCustomAgent(
  projectKey: string,
  agentId: string | null,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    const map = readWorkspaceMap(storage, STORAGE_KEY);
    if (agentId === null) {
      if (!Object.hasOwn(map, projectKey)) return;
      delete map[projectKey];
    } else if (isCustomAgentId(agentId)) {
      map[projectKey] = agentId;
    } else {
      return;
    }
    storage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Browser storage is best-effort.
  }
}
