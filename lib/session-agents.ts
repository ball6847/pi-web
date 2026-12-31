import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getAgentDir, type SessionManager } from "@earendil-works/pi-coding-agent";
import { listSubagentProfiles, type SubagentProfile } from "./subagents";
import { parseFrontmatter } from "./frontmatter";
import { refusal } from "./errors";
import { PRESET_FULL } from "./tool-presets";
import type { SessionEntry } from "./types";
import {
  builtinSessionAgentSummaries,
  resolveBuiltinSessionAgent,
  sessionAgentLabel,
  type ResolvedSessionAgent,
  type SessionAgentSource,
  type SessionAgentState,
  type SessionAgentSummary,
} from "./session-agent-shared";

export type {
  ResolvedSessionAgent,
  SessionAgentKind,
  SessionAgentSource,
  SessionAgentState,
  SessionAgentSummary,
} from "./session-agent-shared";
export { builtinSessionAgentSummaries, sessionAgentLabel } from "./session-agent-shared";

export const SESSION_AGENT_TYPE = "pi-web:agent";

export interface SessionAgentEntryData {
  version: 1;
  id: string;
  name: string;
  source: SessionAgentSource;
  instructions?: string;
}

export interface ClearedSessionAgentEntryData {
  version: 1;
  cleared: true;
}

export interface SessionAgentLookupOptions {
  agentDir?: string;
}

interface SessionAgentDefinition extends ResolvedSessionAgent {
  description: string;
}

function resolvedAgent(agent: SessionAgentDefinition): ResolvedSessionAgent {
  return {
    id: agent.id,
    name: agent.name,
    label: agent.label,
    kind: agent.kind,
    source: agent.source,
    ...(agent.toolPreset !== undefined ? { toolPreset: agent.toolPreset } : {}),
    ...(agent.tools !== undefined ? { tools: agent.tools } : {}),
    ...(agent.instructions !== undefined ? { instructions: agent.instructions } : {}),
  };
}

function nonblankString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function stripJsonComments(source: string): string {
  let output = "";
  let index = 0;
  let inString = false;
  let escaped = false;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      index += 1;
      continue;
    }
    if (char === "\"") {
      inString = true;
      output += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n" && source[index] !== "\r") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index = Math.min(source.length, index + 2);
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

function stripTrailingCommas(source: string): string {
  let output = "";
  let index = 0;
  let inString = false;
  let escaped = false;
  while (index < source.length) {
    const char = source[index];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      index += 1;
      continue;
    }
    if (char === "\"") {
      inString = true;
      output += char;
      index += 1;
      continue;
    }
    if (char === ",") {
      let lookahead = index + 1;
      while (lookahead < source.length && /\s/.test(source[lookahead])) lookahead += 1;
      if (source[lookahead] === "}" || source[lookahead] === "]") {
        index += 1;
        continue;
      }
    }
    output += char;
    index += 1;
  }
  return output;
}

export function stripJsonc(source: string): string {
  return stripTrailingCommas(stripJsonComments(source.replace(/^\uFEFF/, "")));
}

export function parsePresetJsonc(source: string): unknown {
  try {
    return JSON.parse(stripJsonc(source));
  } catch {
    return undefined;
  }
}

const BUILTIN_TOOL_NAMES = new Set(PRESET_FULL);

function filterBuiltinTools(values: readonly unknown[]): string[] {
  const tools: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const name = value.trim();
    if (!BUILTIN_TOOL_NAMES.has(name) || seen.has(name)) continue;
    seen.add(name);
    tools.push(name);
  }
  return tools;
}

interface PresetEntry {
  name: string;
  definition?: SessionAgentDefinition;
  rejection?: string;
}

interface CustomAgentCatalog {
  agents: SessionAgentDefinition[];
  rejected: Map<string, string>;
}

const PRESET_KEYS = new Set(["description", "instructions", "tools"]);

function presetTools(preset: Record<string, unknown>): { tools?: string[]; rejection?: string } {
  if (!Object.hasOwn(preset, "tools")) return {};
  const raw = preset.tools;
  if (!Array.isArray(raw) || raw.some((value) => typeof value !== "string")) {
    return { rejection: "tools must be an array of strings" };
  }
  const tools = filterBuiltinTools(raw);
  if (tools.length === 0) {
    return { rejection: "custom agent cannot be chat-only or use only unsupported tools" };
  }
  return { tools };
}

function presetEntry(rawName: string, rawPreset: unknown): PresetEntry | undefined {
  const name = rawName.trim();
  if (!name) return undefined;
  if (typeof rawPreset !== "object" || rawPreset === null || Array.isArray(rawPreset)) {
    return { name, rejection: "preset must be an object" };
  }
  const preset = rawPreset as Record<string, unknown>;
  const unsupported = Object.keys(preset).find((key) => !PRESET_KEYS.has(key));
  if (unsupported) return { name, rejection: `unsupported preset field "${unsupported}"` };
  if (Object.hasOwn(preset, "instructions") && typeof preset.instructions !== "string") {
    return { name, rejection: "instructions must be a string" };
  }
  if (Object.hasOwn(preset, "description") && typeof preset.description !== "string") {
    return { name, rejection: "description must be a string" };
  }
  const parsedTools = presetTools(preset);
  if (parsedTools.rejection) return { name, rejection: parsedTools.rejection };
  const instructions = nonblankString(preset.instructions);
  const description = nonblankString(preset.description)?.trim() || "Custom agent preset";
  return {
    name,
    definition: {
      id: `preset:${name}`,
      name,
      label: sessionAgentLabel(name),
      description,
      kind: "custom",
      source: "preset",
      ...(parsedTools.tools !== undefined ? { tools: parsedTools.tools } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
    },
  };
}

function presetAgentsFromValue(value: unknown): PresetEntry[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const presets = (value as { presets?: unknown }).presets;
  if (typeof presets !== "object" || presets === null || Array.isArray(presets)) return [];
  return Object.entries(presets)
    .map(([rawName, rawPreset]) => presetEntry(rawName, rawPreset))
    .filter((entry): entry is PresetEntry => entry !== undefined);
}

function readPresetAgents(agentDir: string): PresetEntry[] {
  const filePath = join(agentDir, "preset.jsonc");
  try {
    if (!existsSync(filePath)) return [];
    return presetAgentsFromValue(parsePresetJsonc(readFileSync(filePath, "utf8")));
  } catch {
    return [];
  }
}

function rawProfileMetadata(profile: SubagentProfile): Record<string, unknown> | null {
  if (!profile.filePath) return null;
  try {
    const { data } = parseFrontmatter(readFileSync(profile.filePath, "utf8"));
    return data;
  } catch {
    return null;
  }
}

function allowedRawValue(value: unknown, allowList: boolean): boolean {
  if (typeof value === "boolean") return true;
  if (typeof value === "string") return true;
  if (!Array.isArray(value)) return false;
  if (!allowList) return false;
  return value.every((item) => typeof item === "string");
}

function rawProfileRejection(raw: Record<string, unknown> | null): string | undefined {
  if (!raw) return undefined;
  if (Object.hasOwn(raw, "prompt_mode") && raw.prompt_mode !== "append") {
    return "prompt_mode must be append";
  }
  for (const key of ["skills", "extensions"]) {
    if (Object.hasOwn(raw, key) && !allowedRawValue(raw[key], true)) {
      return `${key} must be a boolean, string, or string list`;
    }
  }
  for (const key of ["load_skills", "load_extensions"]) {
    if (Object.hasOwn(raw, key) && !allowedRawValue(raw[key], false)) {
      return `${key} must be a boolean or string`;
    }
  }
  for (const key of ["codemode", "mcp"]) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (value !== false && value !== "off" && value !== "none" && value !== null && value !== undefined) {
      return `${key} is not supported`;
    }
  }
  if (Object.hasOwn(raw, "model") && nonblankString(raw.model)) return "model is not supported";
  if (Object.hasOwn(raw, "thinking") && raw.thinking !== null && raw.thinking !== undefined && raw.thinking !== "") {
    return "thinking is not supported";
  }
  if (Object.hasOwn(raw, "tools")) {
    const tools = raw.tools;
    if (Array.isArray(tools)) {
      if (tools.some((item) => typeof item !== "string")) return "tools must be strings";
      if (tools.length === 0) return "custom agent cannot be chat-only or use only unsupported tools";
    } else if (typeof tools === "string") {
      if (!tools.trim()) return "tools must not be empty";
    } else {
      return "tools must be a string or an array of strings";
    }
  }
  return undefined;
}

function profileRejectionReason(profile: SubagentProfile, raw: Record<string, unknown> | null): string | undefined {
  if (profile.promptMode !== "append") return "prompt_mode replace is not supported";
  if (profile.loadSkills || profile.skills !== undefined) return "skills are not supported";
  if (profile.loadExtensions || profile.extensions !== undefined) return "extensions are not supported";
  if ((profile.extensionTools?.length ?? 0) > 0 || (profile.disallowedExtensionTools?.length ?? 0) > 0) {
    return "extension tool selectors are not supported";
  }
  if (profile.codemode && profile.codemode !== "off") return "codemode is not supported";
  if (profile.mcp && profile.mcp !== "off") return "mcp is not supported";
  if (profile.model) return "model is not supported";
  if (profile.thinking) return "thinking is not supported";
  if (profile.maxTurns !== undefined) return "max_turns is not supported";
  if (profile.inheritContext) return "inherit_context is not supported";
  if (profile.runInBackground) return "run_in_background is not supported";
  if (profile.isolation !== undefined) return "isolation is not supported";
  if (profile.persistSession !== undefined) return "persist_session is not supported";
  const rawReason = rawProfileRejection(raw);
  if (rawReason) return rawReason;
  if (filterBuiltinTools(profile.tools).length === 0) {
    return "custom agent cannot be chat-only or use only unsupported tools";
  }
  return undefined;
}

function profileAgent(profile: SubagentProfile): SessionAgentDefinition {
  const name = profile.name.trim();
  const instructions = nonblankString(profile.systemPrompt);
  const tools = filterBuiltinTools(profile.tools);
  const label = nonblankString(profile.displayName)?.trim() || sessionAgentLabel(name);
  const description = nonblankString(profile.description)?.trim() || label;
  return {
    id: `profile:${name}`,
    name,
    label,
    description,
    kind: "custom",
    source: "profile",
    tools,
    ...(instructions !== undefined ? { instructions } : {}),
  };
}

function customAgentCatalog(cwd: string, options: SessionAgentLookupOptions = {}): CustomAgentCatalog {
  const agentDir = options.agentDir ?? getAgentDir();
  const presets = readPresetAgents(agentDir);
  const presetNames = new Set(presets.map((entry) => entry.name.toLowerCase()));
  const agents: SessionAgentDefinition[] = [];
  const rejected = new Map<string, string>();
  for (const preset of presets) {
    if (preset.definition) agents.push(preset.definition);
    else if (preset.rejection) rejected.set(`preset:${preset.name}`, preset.rejection);
  }
  for (const profile of listSubagentProfiles(cwd)) {
    if (profile.scope === "builtin" || !profile.enabled) continue;
    const name = profile.name.trim();
    if (!name || presetNames.has(name.toLowerCase())) continue;
    const reason = profileRejectionReason(profile, rawProfileMetadata(profile));
    if (reason) {
      rejected.set(`profile:${name}`, reason);
      continue;
    }
    agents.push(profileAgent(profile));
  }
  return { agents, rejected };
}

function summarizeAgent(agent: SessionAgentDefinition): SessionAgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    label: agent.label,
    description: agent.description,
    kind: agent.kind,
    source: agent.source,
    ...(agent.tools !== undefined ? { tools: [...agent.tools] } : {}),
    ...(agent.toolPreset !== undefined ? { toolPreset: agent.toolPreset } : {}),
    hasInstructions: nonblankString(agent.instructions) !== undefined,
  };
}

export function listSessionAgents(cwd: string, options: SessionAgentLookupOptions = {}): SessionAgentSummary[] {
  return [
    ...builtinSessionAgentSummaries(),
    ...customAgentCatalog(cwd, options).agents.map(summarizeAgent),
  ];
}

export function resolveSessionAgent(
  cwd: string,
  id: string,
  options: SessionAgentLookupOptions = {},
): ResolvedSessionAgent | undefined {
  if (typeof id !== "string" || !id || id !== id.trim()) return undefined;
  const requested = id;
  if (requested.startsWith("builtin:")) return resolveBuiltinSessionAgent(requested);
  const match = /^(preset|profile):(.+)$/.exec(requested);
  if (!match) return undefined;
  const [, source, name] = match;
  if (!name.trim() || name !== name.trim()) return undefined;
  const catalog = customAgentCatalog(cwd, options);
  const agent = catalog.agents.find((candidate) => candidate.source === source && candidate.name === name);
  if (agent) {
    return { ...resolvedAgent(agent), ...(agent.tools !== undefined ? { tools: [...agent.tools] } : {}) };
  }
  const reason = catalog.rejected.get(`${source}:${name}`);
  if (reason) throw refusal(`Agent "${requested}" is not supported: ${reason}`, 400);
  return undefined;
}

const CLEARED_AGENT_ENTRY = Symbol("cleared-agent-entry");

function parseAgentEntryData(data: unknown): SessionAgentEntryData | typeof CLEARED_AGENT_ENTRY | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const candidate = data as Record<string, unknown>;
  if (candidate.version !== 1) return undefined;
  if (candidate.cleared === true) return CLEARED_AGENT_ENTRY;
  const id = nonblankString(candidate.id);
  const name = nonblankString(candidate.name);
  const source = candidate.source;
  if (!id || !name) return undefined;
  if (source !== "builtin" && source !== "preset" && source !== "profile") return undefined;
  if (candidate.instructions !== undefined && typeof candidate.instructions !== "string") return undefined;
  return {
    version: 1,
    id,
    name,
    source,
    ...(typeof candidate.instructions === "string" && candidate.instructions.trim()
      ? { instructions: candidate.instructions }
      : {}),
  };
}

export function readSessionAgentEntry(entries: readonly SessionEntry[]): SessionAgentEntryData | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type !== "custom" || entry.customType !== SESSION_AGENT_TYPE) continue;
    const parsed = parseAgentEntryData(entry.data);
    if (parsed === undefined) continue;
    return parsed === CLEARED_AGENT_ENTRY ? undefined : parsed;
  }
  return undefined;
}

export function sessionAgentStateFromEntry(entry: SessionAgentEntryData): SessionAgentState {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.source === "builtin" ? "builtin" : "custom",
    source: entry.source,
  };
}

export function appendSessionAgent(
  sessionManager: Pick<SessionManager, "appendCustomEntry">,
  agent: Pick<ResolvedSessionAgent, "id" | "name" | "source" | "instructions">,
): void {
  const instructions = nonblankString(agent.instructions);
  sessionManager.appendCustomEntry(SESSION_AGENT_TYPE, {
    version: 1,
    id: agent.id,
    name: agent.name,
    source: agent.source,
    ...(instructions !== undefined ? { instructions } : {}),
  } satisfies SessionAgentEntryData);
}

export function appendClearedSessionAgent(
  sessionManager: Pick<SessionManager, "appendCustomEntry">,
): void {
  sessionManager.appendCustomEntry(SESSION_AGENT_TYPE, {
    version: 1,
    cleared: true,
  } satisfies ClearedSessionAgentEntryData);
}
