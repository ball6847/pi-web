import { getGlobalSettingsPath, readGlobalSettings } from "./global-settings-file";
import { isRecord } from "./is-record";
import { errorMessage } from "./errors";

export function ignoreCwdPatternEntries(settings: Record<string, unknown>): readonly unknown[] {
  const piWeb = settings.piWeb;
  if (!isRecord(piWeb)) return [];
  return Array.isArray(piWeb.ignoreCwdPatterns) ? piWeb.ignoreCwdPatterns : [];
}

export function compileIgnoreCwdPatterns(entries: readonly unknown[]): RegExp[] {
  const patterns: RegExp[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      console.warn(`pi-web: skipping non-string piWeb.ignoreCwdPatterns entry: ${JSON.stringify(entry) ?? String(entry)}`);
      continue;
    }
    try {
      patterns.push(new RegExp(entry));
    } catch (error) {
      console.warn(`pi-web: skipping invalid piWeb.ignoreCwdPatterns entry ${JSON.stringify(entry)}: ${errorMessage(error)}`);
    }
  }
  return patterns;
}

export async function loadIgnoreCwdPatterns(
  settingsPath = getGlobalSettingsPath(),
): Promise<RegExp[]> {
  try {
    return await readGlobalSettings(settingsPath, (settings) =>
      compileIgnoreCwdPatterns(ignoreCwdPatternEntries(settings)),
    );
  } catch (error) {
    console.warn(`pi-web: ignoring piWeb.ignoreCwdPatterns, cannot read ${settingsPath}: ${errorMessage(error)}`);
    return [];
  }
}

export function isCwdIgnored(cwd: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(cwd));
}

export function filterIgnoredSessions<T extends { cwd: string }>(
  sessions: readonly T[],
  patterns: readonly RegExp[],
): T[] {
  if (patterns.length === 0) return [...sessions];
  return sessions.filter((session) => !isCwdIgnored(session.cwd, patterns));
}
