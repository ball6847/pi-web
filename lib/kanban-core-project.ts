import { execFile } from "child_process";
import { promisify } from "util";
import type { createKanbanCoreClient, KanbanCoreFailure, KanbanCoreResult } from "./kanban-core-client";
import { errorMessage } from "./errors";
import { resolveKanbanBinding } from "./kanban-bindings";

const execFileAsync = promisify(execFile);

const DEFAULT_CACHE_TTL_MS = 300_000;
const NO_REMOTE_ERROR = "No git remote found for this project. kanban-core identifies boards by git remote URL; add a remote and retry.";

type GitRunner = (cwd: string, args: string[]) => Promise<string>;

interface CacheEntry {
  boardId: string;
  expiresAt: number;
}

export interface KanbanCoreBoardResolution {
  boardId: string;
  remoteUrl: string | null;
  source: "bound" | "git";
}

export type KanbanCoreBoardResolutionResult =
  | { ok: true; data: KanbanCoreBoardResolution }
  | (KanbanCoreFailure & { source?: "none" });

export interface KanbanCoreProjectResolver {
  resolveBoardId(remoteUrl: string): Promise<KanbanCoreResult<{ boardId: string }>>;
  ensureBoard(remoteUrl: string, options?: { cardPrefix?: string }): Promise<KanbanCoreResult<{ boardId: string }>>;
  boardForCwd(cwd: string, options: { create: boolean }): Promise<KanbanCoreBoardResolutionResult>;
}

async function defaultRunGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], { timeout: 10_000 });
  return stdout;
}

async function tryGit(runGit: GitRunner, cwd: string, args: string[]): Promise<string | null> {
  try {
    return await runGit(cwd, args);
  } catch {
    return null;
  }
}

function firstNonblankLine(text: string | null): string | null {
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function trimmedOrNull(text: string | null): string | null {
  const trimmed = text?.trim();
  return trimmed ? trimmed : null;
}

export async function readGitRemoteUrl(
  cwd: string,
  runGit: GitRunner = defaultRunGit,
): Promise<string | null> {
  const origin = trimmedOrNull(await tryGit(runGit, cwd, ["remote", "get-url", "origin"]));
  if (origin) return origin;
  const remoteName = firstNonblankLine(await tryGit(runGit, cwd, ["remote"]));
  if (!remoteName) return null;
  return trimmedOrNull(await tryGit(runGit, cwd, ["remote", "get-url", remoteName]));
}

export function createKanbanCoreProjectResolver(
  client: ReturnType<typeof createKanbanCoreClient>,
  deps: { runGit?: GitRunner; now?: () => number; cacheTtlMs?: number; agentDir?: string } = {},
): KanbanCoreProjectResolver {
  const runGit = deps.runGit ?? defaultRunGit;
  const now = deps.now ?? Date.now;
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const cache = new Map<string, CacheEntry>();

  function cachedBoardId(key: string): string | null {
    const entry = cache.get(key);
    if (!entry) return null;
    if (now() >= entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    return entry.boardId;
  }

  function rememberBoard(key: string, boardId: string): void {
    cache.set(key, { boardId, expiresAt: now() + cacheTtlMs });
  }

  async function resolveBoardId(remoteUrl: string): Promise<KanbanCoreResult<{ boardId: string }>> {
    const key = remoteUrl.trim();
    const cached = cachedBoardId(key);
    if (cached) return { ok: true, data: { boardId: cached } };
    const result = await client.resolveProject(key);
    if (!result.ok) return result;
    const boardId = result.data.boardId;
    rememberBoard(key, boardId);
    return { ok: true, data: { boardId } };
  }

  async function ensureBoard(
    remoteUrl: string,
    options?: { cardPrefix?: string },
  ): Promise<KanbanCoreResult<{ boardId: string }>> {
    const key = remoteUrl.trim();
    const resolved = await resolveBoardId(key);
    if (resolved.ok) return resolved;
    if (resolved.code !== "board-not-found") return resolved;
    const cardPrefix = options?.cardPrefix;
    const created = await client.createBoard({ remoteUrl: key, ...(cardPrefix ? { cardPrefix } : {}) });
    if (!created.ok) return created;
    const boardId = created.data.boardId;
    rememberBoard(key, boardId);
    return { ok: true, data: { boardId } };
  }

  async function verifyBoundBoard(
    boardId: string,
  ): Promise<KanbanCoreBoardResolutionResult> {
    const result = await client.getBoard(boardId);
    if (!result.ok) {
      return {
        ok: false,
        code: result.code === "internal" ? "internal" : "refused",
        error: `Bound kanban board "${boardId}" is unavailable: ${result.error}`,
        ...(result.status === undefined ? {} : { status: result.status }),
      };
    }
    return { ok: true, data: { boardId, remoteUrl: null, source: "bound" } };
  }

  async function boardForCwd(
    cwd: string,
    options: { create: boolean },
  ): Promise<KanbanCoreBoardResolutionResult> {
    let binding;
    try {
      binding = await resolveKanbanBinding(cwd, deps.agentDir);
    } catch (error) {
      return { ok: false, code: "refused", error: errorMessage(error) };
    }
    if (binding && binding.kind !== "ancestor") return verifyBoundBoard(binding.boardId);

    const remoteUrl = await readGitRemoteUrl(cwd, runGit);
    if (!remoteUrl) {
      if (binding) return verifyBoundBoard(binding.boardId);
      return { ok: false, code: "refused", error: NO_REMOTE_ERROR, source: "none" };
    }
    const resolved = await resolveBoardId(remoteUrl);
    if (resolved.ok) {
      return { ok: true, data: { boardId: resolved.data.boardId, remoteUrl, source: "git" } };
    }
    if (resolved.code !== "board-not-found" || !options.create) return resolved;
    const ensured = await ensureBoard(remoteUrl);
    if (!ensured.ok) return ensured;
    return { ok: true, data: { boardId: ensured.data.boardId, remoteUrl, source: "git" } };
  }

  return { resolveBoardId, ensureBoard, boardForCwd };
}
