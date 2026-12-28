import { getGlobalSettingsPath, readGlobalSettings } from "./global-settings-file";
import { isRecord } from "./is-record";
import { errorMessage } from "./errors";
import { SUBAGENT_CONTROL_TOOL_NAMES } from "./subagents";

export const PI_WEB_TOOL_NAMES: readonly string[] = [...SUBAGENT_CONTROL_TOOL_NAMES, "kanban"];

export function disabledToolEntries(settings: Record<string, unknown>): readonly unknown[] {
  const piWeb = settings.piWeb;
  if (!isRecord(piWeb)) return [];
  return Array.isArray(piWeb.disabledTools) ? piWeb.disabledTools : [];
}

function toolPatternMatches(pattern: string, name: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(name);
}

export function parseDisabledTools(entries: readonly unknown[]): string[] {
  const tools: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      console.warn(`pi-web: skipping non-string piWeb.disabledTools entry: ${JSON.stringify(entry) ?? String(entry)}`);
      continue;
    }
    const name = entry.trim();
    if (!name) {
      console.warn("pi-web: skipping empty piWeb.disabledTools entry");
      continue;
    }
    const matchedPiWebTools = PI_WEB_TOOL_NAMES.filter((tool) =>
      name.includes("*") ? toolPatternMatches(name, tool) : tool === name,
    );
    if (matchedPiWebTools.length > 0) {
      console.warn(`pi-web: piWeb.disabledTools entry ${JSON.stringify(name)} has no effect: ${matchedPiWebTools.join(", ")} ${matchedPiWebTools.length === 1 ? "is a pi-web tool" : "are pi-web tools"} and cannot be disabled this way`);
      continue;
    }
    if (!tools.includes(name)) tools.push(name);
  }
  return tools;
}

export async function loadDisabledTools(
  settingsPath = getGlobalSettingsPath(),
): Promise<string[]> {
  try {
    return await readGlobalSettings(settingsPath, (settings) =>
      parseDisabledTools(disabledToolEntries(settings)),
    );
  } catch (error) {
    console.warn(`pi-web: ignoring piWeb.disabledTools, cannot read ${settingsPath}: ${errorMessage(error)}`);
    return [];
  }
}

export function unionExcludeTools(
  existing: readonly string[] | undefined,
  disabled: readonly string[],
): string[] {
  return [...new Set([...(existing ?? []), ...disabled])];
}

export function excludeToolsOption(
  existing: readonly string[] | undefined,
  disabled: readonly string[],
): { excludeTools?: string[] } {
  return disabled.length > 0 ? { excludeTools: unionExcludeTools(existing, disabled) } : {};
}
