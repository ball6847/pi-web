import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "./tool-names";

const STORAGE_KEY = "pi-tool-call-auto-expand";

export type ToolCallAutoExpandCategory = "imageRead" | "write" | "edit" | "applyPatch";

export const TOOL_CALL_AUTO_EXPAND_CATEGORIES: readonly ToolCallAutoExpandCategory[] = [
  "imageRead",
  "write",
  "edit",
  "applyPatch",
];

export const TOOL_CALL_AUTO_EXPAND_EVENT = "pi-tool-call-auto-expand-changed";

type StoredPreferences = Partial<Record<ToolCallAutoExpandCategory, boolean>>;

function readStoredPreferences(): StoredPreferences {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (stored === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  return parsed as StoredPreferences;
}

export function isToolCallAutoExpandEnabled(category: ToolCallAutoExpandCategory): boolean {
  if (typeof window === "undefined") return false;
  try {
    return readStoredPreferences()[category] === true;
  } catch {
    return false;
  }
}

export function setToolCallAutoExpandEnabled(category: ToolCallAutoExpandCategory, enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    const merged: StoredPreferences = { ...readStoredPreferences(), [category]: enabled };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(TOOL_CALL_AUTO_EXPAND_EVENT));
}

export function toolCallAutoExpandCategory(toolName: string, hasImageResult: boolean): ToolCallAutoExpandCategory | null {
  if (toolName.toLowerCase() === "read") return hasImageResult ? "imageRead" : null;
  if (isApplyPatchToolName(toolName)) return "applyPatch";
  if (isEditToolName(toolName)) return "edit";
  if (isWriteToolName(toolName)) return "write";
  return null;
}
