import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getAgentDir, type SessionManager } from "@earendil-works/pi-coding-agent";
import { listSubagentProfiles } from "./subagents";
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

const BUILTIN_TOOL_NAMES = new Set(PRESET_FULL);

export interface SessionAgentEntryData {
  version: 1;
  id: string;
  name: string;
  source: SessionAgentSource;
  instructions?: string;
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

function presetAgentsFromValue(value: unknown): SessionAgentDefinition[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const presets = (value as { presets?: unknown }).presets;
  if (typeof presets !== "object" || presets === null || Array.isArray(presets)) return [];
  const agents: SessionAgentDefinition[] = [];
  for (const [rawName, rawPreset] of Object.entries(presets)) {
    const name = rawName.trim();
    if (!name) continue;
    if (typeof rawPreset !== "object" || rawPreset === null || Array.isArray(rawPreset)) continue;
    const preset = rawPreset as Record<string, unknown>;
    const instructions = nonblankString(preset.instructions);
    const tools = Object.hasOwn(preset, "tools") && Array.isArray(preset.tools)
      ? filterBuiltinTools(preset.tools)
      : undefined;
    const description = nonblankString(preset.description)?.trim() || "Custom agent preset";
    agents.push({
      id: `preset:${name}`,
      name,
      label: sessionAgentLabel(name),
      description,
      kind: "custom",
      source: "preset",
      ...(tools !== undefined ? { tools } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
    });
  }
  return agents;
}

function readPresetAgents(agentDir: string): SessionAgentDefinition[] {
  const filePath = join(agentDir, "preset.jsonc");
  try {
    if (!existsSync(filePath)) return [];
    return presetAgentsFromValue(parsePresetJsonc(readFileSync(filePath, "utf8")));
  } catch {
    return [];
  }
}

function profileAgents(cwd: string, presetNames: ReadonlySet<string>): SessionAgentDefinition[] {
  const agents: SessionAgentDefinition[] = [];
  for (const profile of listSubagentProfiles(cwd)) {
    if (profile.scope === "builtin" || !profile.enabled) continue;
    const name = profile.name.trim();
    if (!name || presetNames.has(name.toLowerCase())) continue;
    const instructions = nonblankString(profile.systemPrompt);
    const tools = filterBuiltinTools(profile.tools);
    const label = nonblankString(profile.displayName)?.trim() || sessionAgentLabel(name);
    const description = nonblankString(profile.description)?.trim() || label;
    agents.push({
      id: `profile:${name}`,
      name,
      label,
      description,
      kind: "custom",
      source: "profile",
      tools,
      ...(instructions !== undefined ? { instructions } : {}),
    });
  }
  return agents;
}

function customAgents(cwd: string, options: SessionAgentLookupOptions = {}): SessionAgentDefinition[] {
  const agentDir = options.agentDir ?? getAgentDir();
  const presets = readPresetAgents(agentDir);
  const presetNames = new Set(presets.map((agent) => agent.name.toLowerCase()));
  return [...presets, ...profileAgents(cwd, presetNames)];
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
    ...customAgents(cwd, options).map(summarizeAgent),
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
  const agent = customAgents(cwd, options).find((candidate) => candidate.source === source && candidate.name === name);
  return agent
    ? { ...resolvedAgent(agent), ...(agent.tools !== undefined ? { tools: [...agent.tools] } : {}) }
    : undefined;
}

function parseAgentEntryData(data: unknown): SessionAgentEntryData | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const candidate = data as Record<string, unknown>;
  if (candidate.version !== 1) return undefined;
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
    if (parsed) return parsed;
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
