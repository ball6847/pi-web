import type { KanbanFailure } from "./kanban-types";

export interface KanbanCoreConfig {
  baseUrl: string;
  apiKey: string;
}

const DEFAULT_BASE_URL = "http://localhost:3000";

export const KANBAN_CORE_CONFIG_ERROR =
  "kanban-core is not configured: set KANBAN_CORE_BASE_URL and KANBAN_CORE_API_KEY";

export function readKanbanCoreConfig(env: Record<string, string | undefined> = process.env): KanbanCoreConfig | null {
  const apiKey = env.KANBAN_CORE_API_KEY?.trim();
  if (!apiKey) return null;
  const configuredBaseUrl = env.KANBAN_CORE_BASE_URL?.trim();
  const baseUrl = (configuredBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  return { baseUrl, apiKey };
}

export function missingKanbanCoreConfigFailure(): KanbanFailure {
  return { ok: false, code: "refused", error: KANBAN_CORE_CONFIG_ERROR };
}
