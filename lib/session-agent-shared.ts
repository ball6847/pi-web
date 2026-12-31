import {
  CONFIGURED_TOOL_PRESET,
  getToolNamesForPreset,
  isToolPreset,
  type ToolPreset,
} from "./tool-presets";

export type SessionAgentKind = "builtin" | "custom";
export type SessionAgentSource = "builtin" | "preset" | "profile";

export interface SessionAgentState {
  id: string;
  name: string;
  kind: SessionAgentKind;
  source: SessionAgentSource;
}

export interface SessionAgentSummary extends SessionAgentState {
  label: string;
  description: string;
  tools?: string[];
  toolPreset?: ToolPreset;
  hasInstructions: boolean;
}

export interface ResolvedSessionAgent {
  id: string;
  name: string;
  label: string;
  kind: SessionAgentKind;
  source: SessionAgentSource;
  toolPreset?: ToolPreset;
  tools?: string[];
  instructions?: string;
}

interface BuiltinAgentDefinition {
  preset: ToolPreset;
  name: string;
  label: string;
  description: string;
}

const BUILTIN_AGENT_DEFINITIONS: readonly BuiltinAgentDefinition[] = [
  {
    preset: CONFIGURED_TOOL_PRESET,
    name: "configured",
    label: "From settings",
    description: "Follow the tools enabled in settings",
  },
  {
    preset: "none",
    name: "none",
    label: "Chat only",
    description: "Chat with the model, no tools",
  },
  {
    preset: "read-only",
    name: "read-only",
    label: "Read only",
    description: "Read and search files without changing anything",
  },
  {
    preset: "default",
    name: "default",
    label: "Default",
    description: "Read, edit, write, and run commands",
  },
  {
    preset: "full",
    name: "full",
    label: "Full",
    description: "All built-in coding and search tools",
  },
];

export function sessionAgentLabel(name: string): string {
  const words = name.trim().replace(/[_-]+/g, " ").replace(/\s+/g, " ").split(" ").filter(Boolean);
  if (words.length === 0) return name.trim();
  return words.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

export function sessionAgentLabelForId(id: string): string | undefined {
  if (id.startsWith("preset:")) return sessionAgentLabel(id.slice("preset:".length));
  if (id.startsWith("profile:")) return sessionAgentLabel(id.slice("profile:".length));
  return undefined;
}

export function builtinSessionAgentSummaries(): SessionAgentSummary[] {
  return BUILTIN_AGENT_DEFINITIONS.map((definition) => {
    const tools = getToolNamesForPreset(definition.preset);
    return {
      id: `builtin:${definition.preset}`,
      name: definition.name,
      label: definition.label,
      description: definition.description,
      kind: "builtin",
      source: "builtin",
      toolPreset: definition.preset,
      ...(tools !== undefined ? { tools } : {}),
      hasInstructions: false,
    };
  });
}

export function resolveBuiltinSessionAgent(id: string): ResolvedSessionAgent | undefined {
  if (!id.startsWith("builtin:")) return undefined;
  const preset = id.slice("builtin:".length);
  if (!isToolPreset(preset)) return undefined;
  const definition = BUILTIN_AGENT_DEFINITIONS.find((item) => item.preset === preset);
  if (!definition) return undefined;
  const tools = getToolNamesForPreset(preset);
  return {
    id: `builtin:${preset}`,
    name: definition.name,
    label: definition.label,
    kind: "builtin",
    source: "builtin",
    toolPreset: preset,
    ...(tools !== undefined ? { tools } : {}),
  };
}
