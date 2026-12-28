import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { BUILTIN_EXTENSION_NAMES } from "./builtin-extensions";
import { errorMessage } from "./errors";
import { EXACT_SYSTEM_PROMPT_EXTENSION_NAME } from "./exact-system-prompt";
import { getGlobalSettingsPath, readGlobalSettings } from "./global-settings-file";
import { isRecord } from "./is-record";
import { KANBAN_EXTENSION_NAME } from "./kanban-extension";
import { MCP_HOST_EXTENSION_NAME } from "./mcp-host";
import { READ_ONLY_MCP_POLICY_EXTENSION_NAME, SUBAGENT_MCP_POLICY_EXTENSION_NAME } from "./mcp-read-only-policy";
import { llamaCppExtension } from "./pi-sdk-internals";
import { HOST_EXTENSION_NAME, POWERSHELL_HOST_EXTENSION_NAME } from "./project-command-env";
import { SIDE_TOOL_POLICY_EXTENSION_NAME } from "./side-tool-policy";
import { HOST_SUBAGENT_EXTENSION_NAME } from "./subagent-extension";
import { SUBAGENT_SKILLS_EXTENSION_NAME } from "./subagent-skills";
import {
  extensionCandidateNames,
  extensionNameOwners,
  pruneDroppedExtensions,
  withPackageSource,
  type SubagentPackageRoot,
} from "./subagents";

const PI_WEB_INLINE_EXTENSION_NAMES: readonly string[] = [
  KANBAN_EXTENSION_NAME,
  HOST_SUBAGENT_EXTENSION_NAME,
  HOST_EXTENSION_NAME,
  POWERSHELL_HOST_EXTENSION_NAME,
  MCP_HOST_EXTENSION_NAME,
  READ_ONLY_MCP_POLICY_EXTENSION_NAME,
  SUBAGENT_MCP_POLICY_EXTENSION_NAME,
  EXACT_SYSTEM_PROMPT_EXTENSION_NAME,
  SUBAGENT_SKILLS_EXTENSION_NAME,
  SIDE_TOOL_POLICY_EXTENSION_NAME,
  llamaCppExtension.name,
];

const PROTECTED_EXTENSION_NAMES: readonly string[] = [
  ...BUILTIN_EXTENSION_NAMES,
  ...PI_WEB_INLINE_EXTENSION_NAMES,
  ...PI_WEB_INLINE_EXTENSION_NAMES.map((name) => name.replace(/^pi-web-/, "")),
];

const FILTER_WARNINGS_MAX = 200;
const filterWarnings = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (filterWarnings.has(key)) return;
  if (filterWarnings.size >= FILTER_WARNINGS_MAX) {
    const oldest = filterWarnings.values().next().value;
    if (oldest !== undefined) filterWarnings.delete(oldest);
  }
  filterWarnings.add(key);
  console.warn(message);
}

export function disabledExtensionEntries(settings: Record<string, unknown>): readonly unknown[] {
  const piWeb = settings.piWeb;
  if (!isRecord(piWeb)) return [];
  return Array.isArray(piWeb.disabledExtensions) ? piWeb.disabledExtensions : [];
}

function protectedKind(name: string): "builtin" | "pi-web" | undefined {
  if (name.startsWith("<inline:")) return "pi-web";
  const builtin = name.startsWith("builtin:") ? name.slice("builtin:".length) : name;
  if ((BUILTIN_EXTENSION_NAMES as readonly string[]).includes(builtin)) return "builtin";
  if (PROTECTED_EXTENSION_NAMES.includes(name)) return "pi-web";
  return undefined;
}

export function parseDisabledExtensions(entries: readonly unknown[]): string[] {
  const extensions: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      console.warn(`pi-web: skipping non-string piWeb.disabledExtensions entry: ${JSON.stringify(entry) ?? String(entry)}`);
      continue;
    }
    const name = entry.trim().toLowerCase();
    if (!name) {
      console.warn("pi-web: skipping empty piWeb.disabledExtensions entry");
      continue;
    }
    const kind = protectedKind(name);
    if (kind === "builtin") {
      console.warn(`pi-web: piWeb.disabledExtensions entry ${JSON.stringify(name)} has no effect: it is a built-in extension and cannot be disabled this way; use a Pi settings extensions entry like ${JSON.stringify(`-builtin:${name.replace(/^builtin:/, "")}`)} instead`);
      continue;
    }
    if (kind === "pi-web") {
      console.warn(`pi-web: piWeb.disabledExtensions entry ${JSON.stringify(name)} has no effect: it is a pi-web extension and cannot be disabled this way`);
      continue;
    }
    if (!extensions.includes(name)) extensions.push(name);
  }
  return extensions;
}

export async function loadDisabledExtensions(
  settingsPath = getGlobalSettingsPath(),
): Promise<string[]> {
  try {
    return await readGlobalSettings(settingsPath, (settings) =>
      parseDisabledExtensions(disabledExtensionEntries(settings)),
    );
  } catch (error) {
    console.warn(`pi-web: ignoring piWeb.disabledExtensions, cannot read ${settingsPath}: ${errorMessage(error)}`);
    return [];
  }
}

export function filterDisabledExtensions(
  base: LoadExtensionsResult,
  disabled: readonly string[],
  packageRoots?: () => readonly SubagentPackageRoot[],
): LoadExtensionsResult {
  const denied = new Set(disabled.map((name) => name.trim().toLowerCase()).filter(Boolean));
  if (denied.size === 0) return base;
  const roots = packageRoots?.() ?? [];
  const described = base.extensions.map((extension) => withPackageSource(extension, roots));
  const owners = extensionNameOwners(described);
  const matchedPaths = new Set<string>();
  for (const entry of denied) {
    const paths = base.extensions
      .filter((_extension, index) => extensionCandidateNames(described[index]).includes(entry))
      .map((extension) => extension.path);
    if (paths.length === 0) {
      warnOnce(
        `unmatched:${entry}`,
        `pi-web: piWeb.disabledExtensions entry ${JSON.stringify(entry)} matched no loaded extension`,
      );
      continue;
    }
    for (const path of paths) matchedPaths.add(path);
    if ((owners.get(entry)?.size ?? 0) > 1) {
      warnOnce(
        `ambiguous:${entry}:${[...paths].sort().join("\n")}`,
        `pi-web: piWeb.disabledExtensions entry ${JSON.stringify(entry)} matches extensions from multiple sources; excluding all of them: ${paths.join(", ")}`,
      );
    }
  }
  const kept = new Set(
    base.extensions
      .filter((extension) =>
        extension.path.startsWith("<inline:")
        || extension.path.startsWith("builtin:")
        || !matchedPaths.has(extension.path))
      .map((extension) => extension.path),
  );
  const result = pruneDroppedExtensions(base, kept);
  const dropped = new Set(
    base.extensions.map((extension) => extension.path).filter((path) => !kept.has(path)),
  );
  if (dropped.size > 0) {
    for (const server of result.runtime.mcpServers.list()) {
      if (dropped.has(server.extensionPath)) result.runtime.mcpServers.unregister(server.name, server.extensionPath);
    }
  }
  return result;
}

export function createDisabledExtensionsOverride(
  disabled: readonly string[],
  packageRoots?: () => readonly SubagentPackageRoot[],
): (base: LoadExtensionsResult) => LoadExtensionsResult {
  return (base) => filterDisabledExtensions(base, disabled, packageRoots);
}
