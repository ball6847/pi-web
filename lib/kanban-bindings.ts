import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { errorMessage } from "./errors";
import { isRecord } from "./is-record";
import { inferRemovedWorktree, resolveProject } from "./worktree";

export const KANBAN_BINDINGS_VERSION = 1;

export interface KanbanPathBinding {
  boardId: string;
}

export interface KanbanBindingsFile {
  version: 1;
  projects: Record<string, KanbanPathBinding>;
}

export interface KanbanBindingMatch {
  key: string;
  boardId: string;
}

export type KanbanBindingMatchKind = "exact" | "project-root" | "ancestor";

export interface KanbanBindingResolution extends KanbanBindingMatch {
  kind: KanbanBindingMatchKind;
}

const LOCK_OPTIONS = {
  realpath: false,
  retries: { retries: 10, factor: 2, minTimeout: 20, maxTimeout: 500 },
};

const pathQueues = new Map<string, Promise<void>>();

async function withPathQueue<T>(path: string, work: () => Promise<T>): Promise<T> {
  const previous = pathQueues.get(path) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  pathQueues.set(path, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (pathQueues.get(path) === tail) pathQueues.delete(path);
  }
}

export function getKanbanBindingsPath(agentDir = getAgentDir()): string {
  return join(agentDir, "kanban-bindings.json");
}

function emptyBindings(): KanbanBindingsFile {
  return { version: KANBAN_BINDINGS_VERSION, projects: {} };
}

export function canonicalKanbanPath(value: string): string {
  const absolute = resolve(value);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

function normalizeBoardId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("boardId must be a non-empty string");
  }
  return value.trim();
}

function parseBindings(path: string): KanbanBindingsFile {
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  if (!text.trim()) throw new Error(`${path}: invalid kanban bindings file: expected JSON`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SyntaxError(`${path}: ${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) throw new Error(`${path}: invalid kanban bindings file: expected an object`);
  if (parsed.version !== KANBAN_BINDINGS_VERSION) {
    throw new Error(`${path}: invalid kanban bindings file: version must be ${KANBAN_BINDINGS_VERSION}`);
  }
  if (!isRecord(parsed.projects)) {
    throw new Error(`${path}: invalid kanban bindings file: projects must be an object`);
  }
  const projects: Record<string, KanbanPathBinding> = {};
  for (const [key, value] of Object.entries(parsed.projects)) {
    if (!isAbsolute(key)) {
      throw new Error(`${path}: invalid kanban bindings file: project path must be absolute: ${JSON.stringify(key)}`);
    }
    if (!isRecord(value)) {
      throw new Error(`${path}: invalid kanban bindings file: binding for ${key} must be an object`);
    }
    let boardId: string;
    try {
      boardId = normalizeBoardId(value.boardId);
    } catch (error) {
      throw new Error(`${path}: invalid kanban bindings file: ${key}: ${errorMessage(error)}`);
    }
    projects[key] = { boardId };
  }
  return { version: KANBAN_BINDINGS_VERSION, projects };
}

/** Read the bindings file under its lock; a missing file reads as empty without being created. */
export async function readKanbanBindings(agentDir = getAgentDir()): Promise<KanbanBindingsFile> {
  const path = getKanbanBindingsPath(agentDir);
  if (!existsSync(path)) return emptyBindings();
  return withPathQueue(path, async () => {
    if (!existsSync(path)) return emptyBindings();
    const release = await lockfile.lock(path, LOCK_OPTIONS);
    try {
      return parseBindings(path);
    } finally {
      await release();
    }
  });
}

/** Locked read-modify-write with mode 0600; a corrupt file is left untouched. */
export async function updateKanbanBindings<T>(
  update: (bindings: KanbanBindingsFile) => T,
  agentDir = getAgentDir(),
): Promise<T> {
  const path = getKanbanBindingsPath(agentDir);
  return withPathQueue(path, async () => {
    mkdirSync(dirname(path), { recursive: true });
    try {
      writeFileSync(path, JSON.stringify(emptyBindings(), null, 2), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const release = await lockfile.lock(path, LOCK_OPTIONS);
    try {
      const bindings = parseBindings(path);
      const result = update(bindings);
      writeFileSync(path, JSON.stringify(bindings, null, 2), "utf8");
      chmodSync(path, 0o600);
      return result;
    } finally {
      await release();
    }
  });
}

/** Set (nonblank boardId) or clear (null) one project key's binding. */
export async function setKanbanBinding(
  projectKey: string,
  boardId: string | null,
  agentDir = getAgentDir(),
): Promise<KanbanPathBinding | null> {
  const key = canonicalKanbanPath(projectKey);
  const normalized = boardId === null ? null : normalizeBoardId(boardId);
  return updateKanbanBindings((bindings) => {
    if (normalized === null) {
      delete bindings.projects[key];
      return null;
    }
    const binding = { boardId: normalized };
    bindings.projects[key] = binding;
    return binding;
  }, agentDir);
}

/** The canonical binding key for a cwd: resolveProject's project root, canonicalized. */
export async function kanbanProjectKey(cwd: string): Promise<string> {
  const project = await resolveProject(cwd);
  return canonicalKanbanPath(project.projectRoot);
}

function bindingAt(projects: Record<string, KanbanPathBinding>, key: string): KanbanBindingMatch | null {
  const entry = projects[key];
  return entry ? { key, boardId: entry.boardId } : null;
}

function findAncestorBinding(projects: Record<string, KanbanPathBinding>, path: string): KanbanBindingMatch | null {
  let current = dirname(path);
  for (;;) {
    const entry = projects[current];
    if (entry) return { key: current, boardId: entry.boardId };
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function longestAncestorBinding(
  projects: Record<string, KanbanPathBinding>,
  anchors: readonly string[],
): KanbanBindingMatch | null {
  let longest: KanbanBindingMatch | null = null;
  for (const anchor of anchors) {
    const match = findAncestorBinding(projects, anchor);
    if (match && (!longest || match.key.length > longest.key.length)) longest = match;
  }
  return longest;
}

/**
 * Exact canonical cwd binding, else the project-root binding (worktrees share
 * the main repo root), else the longest ancestor directory binding. Callers
 * must treat the ancestor kind as a fallback behind git remote detection.
 */
export async function resolveKanbanBindingIn(
  bindings: KanbanBindingsFile,
  cwd: string,
): Promise<KanbanBindingResolution | null> {
  const projects = bindings.projects;
  const canonical = canonicalKanbanPath(cwd);
  const exact = bindingAt(projects, canonical);
  if (exact) return { ...exact, kind: "exact" };

  const anchors = [canonical];
  const inferred = inferRemovedWorktree(canonical);
  if (inferred) {
    const inferredKey = canonicalKanbanPath(inferred.projectRoot);
    if (inferredKey !== canonical) {
      anchors.push(inferredKey);
      const onInferredRoot = bindingAt(projects, inferredKey);
      if (onInferredRoot) return { ...onInferredRoot, kind: "project-root" };
    }
  }

  const project = await resolveProject(cwd);
  const projectKey = canonicalKanbanPath(project.projectRoot);
  if (projectKey !== canonical) {
    if (!anchors.includes(projectKey)) anchors.push(projectKey);
    const onProjectRoot = bindingAt(projects, projectKey);
    if (onProjectRoot) return { ...onProjectRoot, kind: "project-root" };
  }

  const ancestor = longestAncestorBinding(projects, anchors);
  return ancestor ? { ...ancestor, kind: "ancestor" } : null;
}

function withoutKind(resolution: KanbanBindingResolution | null): KanbanBindingMatch | null {
  return resolution ? { key: resolution.key, boardId: resolution.boardId } : null;
}

/**
 * Exact canonical cwd binding, else the project-root binding (worktrees share
 * the main repo root), else the longest ancestor directory binding.
 */
export async function lookupKanbanBindingIn(
  bindings: KanbanBindingsFile,
  cwd: string,
): Promise<KanbanBindingMatch | null> {
  return withoutKind(await resolveKanbanBindingIn(bindings, cwd));
}

export async function resolveKanbanBinding(
  cwd: string,
  agentDir = getAgentDir(),
): Promise<KanbanBindingResolution | null> {
  const bindings = await readKanbanBindings(agentDir);
  return resolveKanbanBindingIn(bindings, cwd);
}

export async function lookupKanbanBinding(
  cwd: string,
  agentDir = getAgentDir(),
): Promise<KanbanBindingMatch | null> {
  return withoutKind(await resolveKanbanBinding(cwd, agentDir));
}
