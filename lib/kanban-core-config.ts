export interface KanbanCoreConfig {
  baseUrl: string;
  apiKey: string;
}

const DEFAULT_BASE_URL = "http://localhost:3000";

export function readKanbanCoreConfig(env: Record<string, string | undefined> = process.env): KanbanCoreConfig | null {
  const apiKey = env.KANBAN_CORE_API_KEY?.trim();
  if (!apiKey) return null;
  const configuredBaseUrl = env.KANBAN_CORE_BASE_URL?.trim();
  const baseUrl = (configuredBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  return { baseUrl, apiKey };
}

export function isKanbanCoreEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return readKanbanCoreConfig(env) !== null;
}
