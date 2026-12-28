import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import lockfile from "proper-lockfile";
import { serializeByKey } from "./key-serializer";
import { deriveKanbanActivity, type KanbanActivityActor } from "./kanban-activity";
import {
  bumpRevision,
  closeKanbanDatabase,
  deleteCardComment,
  freshBoard,
  insertCardActivity,
  insertCardComment,
  initializeBoard,
  inspectKanbanFile,
  inTransaction,
  kanbanBoardDir,
  kanbanBoardPath,
  migrateKanbanDatabase,
  openKanbanDatabase,
  readBoardMeta,
  readBoardRevision,
  readBoardRows,
  readCardActivity,
  readCardComments,
  writeBoardRows,
  type KanbanSnapshot,
} from "./kanban-data";
import {
  applyKanbanAction,
  attachSessionCard,
  pruneDeadLinks,
  resolveKanbanActionRefs,
  resolveKanbanCardRef,
  setCardPrefix,
  type KanbanSessionCardPick,
} from "./kanban-shared";
import {
  applyKanbanToolMutation, kanbanToolCommentResult, kanbanToolMutationResult, kanbanToolOverview, kanbanToolRead, kanbanToolSearch,
  parseKanbanToolRequest, resolveKanbanToolCommentCard,
  type KanbanToolActor, type KanbanToolComment, type KanbanToolResult,
} from "./kanban-tool-domain";
import { KANBAN_COMMENT_PAGE_LIMIT } from "./kanban-tool-limits";
import {
  KANBAN_ACTIVITY_PAGE_LIMIT,
  KANBAN_JSON_SCHEMA_VERSION,
  KANBAN_PREFIX_MAX,
  KANBAN_PREFIX_MIN,
  KANBAN_SCHEMA_VERSION,
  defaultCardPrefix,
  makeKanbanId,
  normalizeKanbanPrefix,
  type KanbanAction,
  type KanbanActivity,
  type KanbanBoard,
  type KanbanCard,
  type KanbanComment,
  type KanbanRequest,
} from "./kanban-types";
import { isMcpEntryRefusal, validateMcpProject } from "./mcp-entry-request";
import { readRegularFileText } from "./regular-file";
import { invalidateSessionPathCache, readSessionDelegatedFrom, readSessionHeader, resolveSessionPath } from "./session-reader";
import { realPathOrResolved, samePath } from "./paths";
import { listWorktrees, repoTopLevel, resolveProject } from "./worktree";

// SERVER-ONLY. The kanban board's policy: which file holds a project's board,
// which folder a request may name, the lock around a read-modify-write, the
// revision the client polls, dead-link pruning, and every typed refusal. The
// rows, the schema and the file's shape live one level down in
// `lib/kanban-data.ts`; the board's rules in `lib/kanban-shared.ts`. Callers
// (the route) see typed results only: nothing here throws.
//
// Storage is one SQLite file per project under pi's shared agent storage:
// `<agentDir>/kanban/<encoded-project-root>/kanban.sqlite`, keyed by the
// *resolved* project root, so every worktree of a repository shares it. Boards
// written by the previous JSON storage (`kanban.json` beside it, and before
// that `<projectDir>/.pi/kanban.json`) are imported on first access and then
// moved aside — never deleted before their content is safe in the database.

/** One queue chain per board file, so this process's writes never interleave. */
const QUEUE_KEY: symbol = Symbol.for("pi-web:kanban-write-queue");

const MAX_LEGACY_BYTES = 4 * 1024 * 1024;

/** How long SQLite waits on a busy file; the proper-lockfile lock keeps this rare. */
const DB_TIMEOUT_MS = 5_000;

/** About three seconds of retries, as for `session-ui-state.json` and `mcp.json`. */
const LOCK_OPTIONS = {
  realpath: false,
  stale: 10_000,
  retries: { retries: 10, factor: 2, minTimeout: 25, maxTimeout: 500 },
  onCompromised: (error: Error) => {
    console.warn(`[pi-web] the kanban board lock was compromised: ${error.message}`);
  },
};

export type KanbanFailureCode =
  | "cwd-invalid"
  | "cwd-denied"
  | "cwd-not-directory"
  | "session-missing"
  | "refused"
  | "locked"
  | "unsupported-schema"
  | "internal";

export interface KanbanFailure {
  ok: false;
  code: KanbanFailureCode;
  error: string;
}

export type KanbanBoardResult = { ok: true; board: KanbanBoard; revision: number } | KanbanFailure;

/** Another process held the board's lock for longer than the retries wait. */
export class KanbanLockedError extends Error {
  constructor(message = "Another process holds the kanban board lock") {
    super(message);
    this.name = "KanbanLockedError";
  }
}

/** The file was written by a newer pi-web: it is left alone, not set aside. */
class KanbanSchemaError extends Error {}

class KanbanCancelledError extends Error {}

function checkKanbanSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw new KanbanCancelledError("Kanban call cancelled before writing. Read the board before retrying a creation.");
}

function failure(code: KanbanFailureCode, error: string): KanbanFailure {
  return { ok: false, code, error };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** SQLITE_BUSY / SQLITE_LOCKED: another connection is writing the file right now. */
function isBusy(error: unknown): boolean {
  const errcode = (error as { errcode?: number } | undefined)?.errcode;
  return errcode === 5 || errcode === 6;
}

function toFailure(error: unknown): KanbanFailure {
  if (error instanceof KanbanCancelledError) return failure("refused", error.message);
  if (error instanceof KanbanLockedError) return failure("locked", error.message);
  if (error instanceof KanbanSchemaError) return failure("unsupported-schema", error.message);
  if (isBusy(error)) return failure("locked", "Another process is writing the kanban board");
  return failure("internal", errorMessage(error));
}

function unsupportedSchemaMessage(version: number): string {
  return `the kanban board was written by a newer pi-web (schema ${version}, this build reads ${KANBAN_SCHEMA_VERSION}); it was left untouched`;
}

/**
 * The board's key for a request's cwd: the resolved project root (a worktree
 * collapses to its main repo, the same rule the sidebar groups sessions by);
 * anything that is not a worktree's top level keeps its own identity.
 */
async function boardProjectRoot(cwd: string): Promise<string> {
  return (await resolveProject(cwd)).projectRoot;
}

/**
 * The project folder a request names, checked exactly as `/api/mcp` checks its
 * project (`validateMcpProject()`): absolute, inside the allowed roots as given,
 * and a directory. Nothing is read or written for a refused folder. The board
 * file itself lives under the agent directory, where sessions already live, so
 * the checked folder is the only filesystem boundary that matters.
 */
export async function validateKanbanCwd(value: unknown): Promise<{ ok: true; cwd: string } | KanbanFailure> {
  try {
    const result = await validateMcpProject(value);
    if (isMcpEntryRefusal(result)) return failure(result.body.reason as KanbanFailureCode, result.body.error);
    return { ok: true, cwd: result.cwd };
  } catch (error) {
    return failure("internal", errorMessage(error));
  }
}

// ---------------------------------------------------------------------------
// Session ownership
// ---------------------------------------------------------------------------

/**
 * The session's header folder, without asking whose project it belongs to.
 * `null` when the session's file (or its header) is gone.
 */
async function sessionCwdOf(sessionId: string): Promise<string | null> {
  if (typeof sessionId !== "string" || !sessionId) return null;
  try {
    let path = await resolveSessionPath(sessionId);
    // A path cached before the file was deleted points at nothing: look again from the disk.
    if (path && !existsSync(path)) {
      invalidateSessionPathCache(sessionId);
      path = await resolveSessionPath(sessionId);
    }
    if (!path || !existsSync(path)) return null;
    return readSessionHeader(path)?.cwd ?? null;
  } catch {
    return null;
  }
}

async function kanbanToolActorCross(projectRoot: string, sessionId: string): Promise<boolean | null> {
  const sessionCwd = await sessionCwdOf(sessionId);
  if (!sessionCwd) return null;
  try {
    const same = resolve(sessionCwd) === resolve(projectRoot)
      || resolve((await resolveProject(sessionCwd)).projectRoot) === resolve(projectRoot);
    return !same;
  } catch {
    return null;
  }
}

/**
 * Whether the session's file exists and belongs to this board's project: its
 * header's folder is the project root, or a worktree of it (a session may run
 * in any checkout of the repository).
 */
export async function validateSession(cwd: string, sessionId: string): Promise<boolean> {
  return (await kanbanToolActorCross(cwd, sessionId)) === false;
}

async function explicitRepoSubdirRefusal(cwd: string): Promise<KanbanFailure | null> {
  const realCwd = realPathOrResolved(cwd);
  const top = await repoTopLevel(cwd);
  if (top) return samePath(top, realCwd) ? null : failure("cwd-invalid", `cwd is inside a repository but is not its top level. Use ${top} as cwd.`);
  for (let dir = dirname(realCwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return failure("cwd-invalid", `cwd is inside a repository but is not its top level. Use ${dir} as cwd.`);
    if (dirname(dir) === dir) return null;
  }
}

function linkedSessionIds(board: KanbanBoard): string[] {
  return [...new Set(board.cards.map((card) => card.sessionId).filter((id): id is string => id !== null))];
}

/** The board's linked sessions that still exist for this project. */
/**
 * Sessions the prompt route attached before their session file existed. pi
 * writes that file with the first message, so a pruning read landing in the gap
 * would read the fresh link as dead and unlink it — the "my card didn't attach"
 * report, with a window instead of a cause. A few seconds of grace covers it.
 */
const freshAttachments = new Map<string, number>();
const FRESH_ATTACHMENT_MS = 15_000;

function recentlyAttached(sessionId: string, now = Date.now()): boolean {
  for (const [id, at] of freshAttachments) {
    if (now - at > FRESH_ATTACHMENT_MS) freshAttachments.delete(id);
  }
  return freshAttachments.has(sessionId);
}

async function aliveSessions(board: KanbanBoard): Promise<Set<string>> {
  const ids = linkedSessionIds(board);
  // Pruning unlinks a session whose FILE is gone, and nothing else: a link is
  // never destroyed because the project resolution of its cwd failed (a
  // leftover or removed worktree, a transient git failure) or because the
  // session was moved to another project. Losing a review link costs the user
  // the transcript; a stale link costs one click on Unlink.
  const checks = await Promise.all(ids.map(async (id) => (((await sessionCwdOf(id)) !== null) || recentlyAttached(id)) ? id : null));
  return new Set(checks.filter((id): id is string => id !== null));
}

/** Dead-link pruning (the same board back when nothing was dead). */
async function pruneBoard(board: KanbanBoard, now: number): Promise<KanbanBoard> {
  if (linkedSessionIds(board).length === 0) return board;
  return pruneDeadLinks(board, await aliveSessions(board), now);
}

// ---------------------------------------------------------------------------
// Opening a board file
// ---------------------------------------------------------------------------

/**
 * An opened board file. `ready` and `empty` carry the connection (the caller
 * closes it); `empty` is a valid database without the board schema — a 0-byte
 * file from an interrupted first open, or a stray database — which a writing
 * path initializes and a read-only path ignores. `newer` and `corrupt` carry no
 * connection.
 */
type Opened =
  | { kind: "ready"; db: DatabaseSync; snapshot: KanbanSnapshot }
  | { kind: "empty"; db: DatabaseSync }
  | { kind: "missing" }
  | { kind: "newer"; version: number }
  | { kind: "corrupt"; error: string };

/**
 * Opens the board file and reads it when it is a board. Looking at a board
 * never creates one. The one write an older (v1) file meets on ANY open —
 * reading included — is its additive schema migration: the columns must exist
 * before the rows can be read at all, the migration is lossless, and it never
 * bumps the revision (the data is unchanged, only its storage).
 */
function openBoard(path: string, projectDir: string): Opened {
  const { state, db } = inspectKanbanFile(path, { timeout: DB_TIMEOUT_MS });
  switch (state.kind) {
    case "missing":
      return { kind: "missing" };
    case "newer":
      if (db) closeKanbanDatabase(db);
      return { kind: "newer", version: state.version };
    case "corrupt":
      return { kind: "corrupt", error: state.error };
    case "empty":
      return db ? { kind: "empty", db } : { kind: "corrupt", error: "the kanban database could not be opened" };
    case "migrate":
    case "ready": {
      if (!db) return { kind: "corrupt", error: "the kanban database could not be opened" };
      try {
        if (state.kind === "migrate") migrateKanbanDatabase(db);
        return { kind: "ready", db, snapshot: readBoardRows(db, projectDir) };
      } catch (error) {
        closeKanbanDatabase(db);
        return { kind: "corrupt", error: errorMessage(error) };
      }
    }
  }
}

/** Closes the connection an `Opened` carries, if any. */
function closeOpened(opened: Opened): void {
  if (opened.kind === "ready" || opened.kind === "empty") closeKanbanDatabase(opened.db);
}

/**
 * The board's revision, as a pure read: one `meta` row, no board parsing, no
 * migration, no write, no pruning (the client's poll). A board never written
 * reads 0 and is not created by asking; an older-schema board answers its
 * revision as it stands (the migration a full open makes does not bump it).
 */
export async function getBoardRevision(cwd: string): Promise<{ ok: true; revision: number } | KanbanFailure> {
  const valid = await validateKanbanCwd(cwd);
  if (!valid.ok) return valid;
  const path = kanbanBoardPath(await boardProjectRoot(valid.cwd));
  if (!existsSync(path)) return { ok: true, revision: 0 };
  try {
    const { state, db } = inspectKanbanFile(path, { timeout: DB_TIMEOUT_MS });
    if (!db) {
      if (state.kind === "newer") throw new KanbanSchemaError(unsupportedSchemaMessage(state.version));
      return { ok: true, revision: 0 }; // missing/corrupt/empty: the read replaces it
    }
    try {
      if (state.kind === "newer") throw new KanbanSchemaError(unsupportedSchemaMessage(state.version));
      if (state.kind === "empty" || state.kind === "corrupt") return { ok: true, revision: 0 };
      return { ok: true, revision: readBoardRevision(db) };
    } finally {
      closeKanbanDatabase(db);
    }
  } catch (error) {
    return toFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Migration: JSON -> SQLite (and the older `<project>/.pi/kanban.json`)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A previous JSON board (`{ schemaVersion: 1, board }`), read here only to move
 * an existing board into SQLite. Deliberately lenient, exactly as that storage
 * read it: a file that is not a board is `null`, a card in a vanished lane goes
 * to the backlog unlinked, and a session carried twice stays on its first card.
 * The JSON generation is frozen at `KANBAN_JSON_SCHEMA_VERSION`; one claiming a
 * higher version is left in place, exactly as a newer database is refused.
 */
function parseJsonBoard(text: string, projectDir: string): KanbanBoard | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || typeof raw.schemaVersion !== "number") return null;
  if (raw.schemaVersion > KANBAN_JSON_SCHEMA_VERSION) throw new KanbanSchemaError(unsupportedSchemaMessage(raw.schemaVersion));
  if (raw.schemaVersion !== KANBAN_JSON_SCHEMA_VERSION || !isRecord(raw.board)) return null;
  if (!Array.isArray(raw.board.lanes) || !Array.isArray(raw.board.cards)) return null;

  const lanes: KanbanLaneRow[] = [];
  for (const [index, value] of raw.board.lanes.entries()) {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id || typeof value.name !== "string") return null;
    if (lanes.some((lane) => lane.id === value.id)) return null;
    const fixed = value.fixed === true;
    if (index === 0 && !fixed) return null;
    const lane: KanbanLaneRow = { id: value.id, name: value.name, description: typeof value.description === "string" ? value.description : "" };
    if (typeof value.instructions === "string" && value.instructions.trim()) lane.instructions = value.instructions.trim();
    if (fixed || index === 0) lane.fixed = true;
    lanes.push(lane);
  }
  const backlog = lanes[0];
  if (!backlog) return null;

  const time = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  const cards: KanbanCard[] = [];
  const sessions = new Set<string>();
  for (const value of raw.board.cards) {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id || typeof value.title !== "string" || typeof value.laneId !== "string") continue;
    if (cards.some((card) => card.id === value.id)) continue;
    // The old storage had no numbers: a card's creation order is its number.
    const card: KanbanCard = {
      id: value.id,
      number: cards.length + 1,
      title: value.title,
      description: typeof value.description === "string" ? value.description : "",
      laneId: value.laneId,
      sessionId: typeof value.sessionId === "string" && value.sessionId ? value.sessionId : null,
      sessionTitle: typeof value.sessionTitle === "string" ? value.sessionTitle : null,
      createdAt: time(value.createdAt),
      updatedAt: time(value.updatedAt),
    };
    if (!lanes.some((lane) => lane.id === card.laneId)) {
      card.laneId = backlog.id;
      card.sessionId = null;
    }
    if (card.sessionId !== null) {
      if (sessions.has(card.sessionId)) card.sessionId = null;
      else sessions.add(card.sessionId);
    }
    cards.push(card);
  }
  return { projectDir, lanes, cards, cardPrefix: defaultCardPrefix(projectDir), nextCardNumber: cards.length + 1 };
}

type KanbanLaneRow = KanbanBoard["lanes"][number];

/** The board an old JSON file holds, or null when there is nothing importable. */
function readJsonBoard(path: string, projectDir: string): KanbanBoard | null {
  const text = readRegularFileText(path, MAX_LEGACY_BYTES);
  return text === undefined ? null : parseJsonBoard(text, projectDir);
}

/** The pre-agent-dir location: `<projectRoot>/.pi/kanban.json`. */
export function projectJsonBoardPath(projectRoot: string): string {
  return join(projectRoot, ".pi", "kanban.json");
}

/** The JSON storage SQLite replaced: `<agentDir>/kanban/<key>/kanban.json`, beside the database. */
export function previousJsonBoardPath(projectRoot: string): string {
  return join(kanbanBoardDir(projectRoot), "kanban.json");
}

/** The linked worktrees of a repository (the main checkout excluded), or none when it is not a repository. */
async function worktreePaths(projectRoot: string): Promise<string[]> {
  try {
    const worktrees = await listWorktrees(projectRoot);
    return worktrees.filter((worktree) => !worktree.isMain).map((worktree) => worktree.path);
  } catch {
    return [];
  }
}

type Seed = { board: KanbanBoard; sources: ImportedSource[] };

/**
 * A JSON board file the import touched: one whose content went in, one that
 * could not be read, or one an already-imported board made redundant.
 */
type ImportedSource = { path: string; kind: "imported" | "corrupt" | "superseded" };

/**
 * What a missing board file starts from, newest storage first:
 *   1. the JSON board of the same project (`kanban.json` beside the database —
 *      the storage this schema replaced), then
 *   2. the project's own `<projectRoot>/.pi/kanban.json` (the location before
 *      that), then
 *   3. the newest such file one of the repository's worktrees kept (only the
 *      newest, so a stale copy never shadows a fresher board), then
 *   4. the empty default board.
 *
 * A file that cannot be read is kept aside as a corrupt backup and the next
 * candidate is tried. A file from a *newer* schema is left exactly where it
 * is: importing it would make every later read refuse the board, so the fresh
 * board starts beside it instead.
 */
async function seedBoard(projectRoot: string): Promise<Seed> {
  const sources: ImportedSource[] = [];
  const candidates = [previousJsonBoardPath(projectRoot), projectJsonBoardPath(projectRoot)];
  for (const [index, candidate] of candidates.entries()) {
    if (!existsSync(candidate)) continue;
    const seed = readSeedFile(candidate, projectRoot);
    if (seed.kind === "newer") {
      // Left in place, and the search stops here: importing it is impossible,
      // and an older copy elsewhere is staler than a file this build cannot read.
      return { board: freshBoard(projectRoot), sources };
    }
    if (seed.kind === "board") {
      sources.push({ path: candidate, kind: "imported" });
      // Every other JSON board for this project is older than the one just
      // imported (the candidates are in newest-first order, and a worktree copy
      // is older than either), so none of them may be imported again if the
      // database ever goes missing: they are moved aside as superseded.
      for (const stale of candidates.slice(index + 1)) {
        if (existsSync(stale)) sources.push({ path: stale, kind: "superseded" });
      }
      for (const stale of await worktreeBoardPaths(projectRoot)) {
        if (existsSync(stale)) sources.push({ path: stale, kind: "superseded" });
      }
      return { board: seed.board, sources };
    }
    sources.push({ path: candidate, kind: "corrupt" });
  }
  const newest = (await worktreeBoardPaths(projectRoot))[0];
  if (newest) {
    const seed = readSeedFile(newest, projectRoot);
    if (seed.kind === "board") {
      sources.push({ path: newest, kind: "imported" });
      return { board: seed.board, sources };
    }
    if (seed.kind === "corrupt") sources.push({ path: newest, kind: "corrupt" });
  }
  return { board: freshBoard(projectRoot), sources };
}

/** The `.pi/kanban.json` copies the repository's linked worktrees kept, newest first. */
async function worktreeBoardPaths(projectRoot: string): Promise<string[]> {
  const paths: string[] = [];
  for (const worktree of await worktreePaths(projectRoot)) {
    const candidate = projectJsonBoardPath(worktree);
    try {
      if (statSync(candidate).isFile()) paths.push(candidate);
    } catch {
      // No file there.
    }
  }
  // Newest first: a board forked in a worktree is only imported when the
  // project itself has none, and then only the freshest copy.
  return paths.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

/** One JSON board file as seed material: the board it holds, or why it holds none. */
function readSeedFile(path: string, projectRoot: string): { kind: "board"; board: KanbanBoard } | { kind: "corrupt" } | { kind: "newer" } {
  try {
    const board = readJsonBoard(path, projectRoot);
    return board ? { kind: "board", board } : { kind: "corrupt" };
  } catch (error) {
    if (error instanceof KanbanSchemaError) {
      // Not ours to move, and importing it would make every later read refuse
      // this project's board.
      console.warn(`[pi-web] the JSON kanban board at ${path} was written by a newer pi-web; it stays in place and is not imported`);
      return { kind: "newer" };
    }
    console.warn(`[pi-web] the JSON kanban board at ${path} could not be read (${errorMessage(error)}); starting from an empty board`);
    return { kind: "corrupt" };
  }
}

/**
 * Moves a JSON board file aside once the database is authoritative. Nothing is
 * deleted: an import that ever went wrong leaves the user's cards on disk. The
 * suffix says what happened (`.imported-`, `.corrupt-`, `.superseded-`).
 */
function retireImportedFile(source: ImportedSource): void {
  const moved = `${source.path}.${source.kind}-${Date.now()}`;
  const what = {
    imported: "was imported into SQLite",
    corrupt: "was unreadable, so an empty board started",
    superseded: "was older than the board already imported",
  }[source.kind];
  try {
    renameSync(source.path, moved);
    console.warn(`[pi-web] the JSON kanban board at ${source.path} ${what}; the file was kept as ${moved}`);
  } catch (error) {
    console.warn(`[pi-web] the JSON kanban board at ${source.path} ${what} but could not be moved aside (${errorMessage(error)}); delete it manually`);
  }
}

/** Sets a file that is not a usable board aside, with its WAL sidecars; best effort. */
function backUpUnusableBoard(path: string): void {
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(`${path}${suffix}`)) renameSync(`${path}${suffix}`, `${backup}${suffix}`);
    }
    console.warn(`[pi-web] ${path} could not be read as a kanban board; moved it to ${backup} and started from an empty board`);
  } catch (error) {
    console.warn(`[pi-web] ${path} could not be read as a kanban board and could not be moved aside (${errorMessage(error)}); starting from an empty board`);
  }
}

// ---------------------------------------------------------------------------
// Card-key prefixes (`PIW-42`)
// ---------------------------------------------------------------------------

/**
 * The prefixes the other boards on this machine have stored. Card keys are one
 * namespace the user reads (and types into commit messages), so two projects
 * sharing `PIW` would make every reference ambiguous. Only stored prefixes
 * count: a board that never wrote one has no cards yet, and picks a free one
 * before its first write.
 */
function takenCardPrefixes(selfPath: string): Set<string> {
  const taken = new Set<string>();
  const dir = dirname(selfPath);
  const root = dirname(dir);
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return taken;
  }
  for (const entry of entries) {
    const path = join(root, entry, "kanban.sqlite");
    if (entry === "" || path === selfPath || !existsSync(path)) continue;
    let db: DatabaseSync | undefined;
    try {
      db = openKanbanDatabase(path, { timeout: 2_000 });
      const prefix = readBoardMeta(db).cardPrefix;
      if (prefix) taken.add(prefix.toUpperCase());
    } catch {
      // Another build's schema, or a board being written right now: not a name
      // this call can reserve. The other side's own save check still runs.
    } finally {
      if (db) closeKanbanDatabase(db);
    }
  }
  return taken;
}

/** `prefix`, or its first free variant (`PIWEB2`, `PIWEB3`…): a derived default must never collide. */
function uniqueCardPrefix(path: string, wanted: string): string {
  const taken = takenCardPrefixes(path);
  if (!taken.has(wanted.toUpperCase())) return wanted;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const tail = String(suffix);
    const candidate = `${wanted.slice(0, Math.max(1, KANBAN_PREFIX_MAX - tail.length))}${tail}`;
    if (!taken.has(candidate.toUpperCase())) return candidate;
  }
  return wanted;
}

/** `board` with its prefix set; the SAME board when it already is. */
function withCardPrefix(board: KanbanBoard, prefix: string): KanbanBoard {
  return prefix === board.cardPrefix ? board : { ...board, cardPrefix: prefix };
}

// ---------------------------------------------------------------------------
// Locked read-modify-write
// ---------------------------------------------------------------------------

/** A comment write made in the same lock and transaction as the board write. */
type CommentWrite = { kind: "add"; comment: KanbanComment } | { kind: "delete"; commentId: string };

type EditResult = { board: KanbanBoard; comments?: CommentWrite[] } | KanbanFailure;

/**
 * Under the in-process queue and the file's lock: opens the board (a missing
 * file is seeded by the import or started with the default lanes; an unusable
 * one is set aside and replaced; a newer one is refused), applies `edit`, and
 * writes the rows when the edit returned a different board. By default a
 * refused edit still materializes a missing file; agent calls opt out.
 * The connection is closed and the lock released on every path.
 *
 * The activity trail is derived here, from the before and after boards, in the
 * same transaction: no caller can post an event, and a write that changed
 * nothing (the same board object) records nothing. `activityActor` is the
 * session whose tool call made the change, for the rows' attribution.
 */
async function editBoard(
  projectRoot: string,
  edit: (board: KanbanBoard, now: number) => Promise<EditResult>,
  options: { signal?: AbortSignal; materializeRefused?: boolean; activityActor?: KanbanActivityActor } = {},
): Promise<KanbanBoardResult> {
  const path = kanbanBoardPath(projectRoot);
  return serializeByKey(QUEUE_KEY, path, async () => {
    checkKanbanSignal(options.signal);
    mkdirSync(dirname(path), { recursive: true });
    let release: () => Promise<void>;
    try {
      release = await lockfile.lock(path, LOCK_OPTIONS);
    } catch (error) {
      if (errorCode(error) === "ELOCKED") throw new KanbanLockedError();
      throw error;
    }
    try {
      // Cancellation may have arrived while either queue/lock was held by another writer.
      checkKanbanSignal(options.signal);
      const opened = openBoard(path, projectRoot);
      let createdDb: DatabaseSync | undefined;
      try {
        if (opened.kind === "newer") throw new KanbanSchemaError(unsupportedSchemaMessage(opened.version));
        const seed = opened.kind === "ready" ? null : await seedBoard(projectRoot);
        const board = opened.kind === "ready" ? opened.snapshot.board : seed!.board;
        // A board that never stored a prefix (a v3 file migrated in place, a
        // fresh board, an imported JSON board) picks a free one here — the one
        // write that can tell, because it holds the file lock.
        const needsPrefix = opened.kind !== "ready" || !opened.snapshot.storedCardPrefix;
        checkKanbanSignal(options.signal);
        const at = Date.now();
        const result = await edit(board, at);
        checkKanbanSignal(options.signal);
        // Agent refusals must not initialize, migrate or repair a board. The
        // browser's existing materializing-refusal behavior remains the default.
        if ("ok" in result && options.materializeRefused === false) return result;
        let next = "board" in result ? result.board : board;
        const commentWrites = "board" in result ? result.comments ?? [] : [];
        if (needsPrefix) next = withCardPrefix(next, uniqueCardPrefix(path, next.cardPrefix));
        // Persisting the prefix alone still writes: the derived default must be
        // reserved before another project derives it too.
        const prefixWrite = needsPrefix && next === board;
        const activity = next === board ? [] : deriveKanbanActivity(board, next, at, options.activityActor);
        let db: DatabaseSync;
        if (opened.kind === "ready") {
          db = opened.db;
          if (next !== board || commentWrites.length > 0 || prefixWrite) {
            inTransaction(db, () => {
              // One revision bump covers all of it: a comment is as much a change
              // the other clients must see as a card move is, and an activity row
              // only ever rides on a board write (the card-key prefix is a write
              // of its own: a new board must reserve its prefix even when the
              // board itself did not change).
              if (next !== board || prefixWrite) writeBoardRows(db, next);
              for (const write of commentWrites) {
                if (write.kind === "add") insertCardComment(db, write.comment);
                else deleteCardComment(db, write.commentId);
              }
              insertCardActivity(db, activity);
              if (next === board && !prefixWrite) bumpRevision(db);
            });
          }
        } else {
          if (opened.kind === "corrupt") backUpUnusableBoard(path);
          db = opened.kind === "empty" ? opened.db : (createdDb = openKanbanDatabase(path, { timeout: DB_TIMEOUT_MS }));
          // The first successful mutation and seed land in one transaction too.
          initializeBoard(db, next, activity);
        }
        for (const source of seed?.sources ?? []) retireImportedFile(source);
        return "ok" in result ? result : { ok: true, board: next, revision: readBoardRevision(db) };
      } finally {
        if (createdDb) closeKanbanDatabase(createdDb);
        closeOpened(opened);
      }
    } finally {
      try {
        await release();
      } catch {
        // A compromised lock was already reported through onCompromised.
      }
    }
  });
}

/**
 * The project's board. A missing file is seeded by the import (a JSON board
 * beside the database, then the old `.pi/kanban.json`) and written with the
 * default lanes when there is nothing to import; an unusable one is set aside
 * and replaced. Cards whose session no longer exists are unlinked (lane and
 * snapshot title kept) and, when that changes the board, written back through
 * the locked path. With `{ create: false }` a missing or unusable file yields
 * the empty board and revision 0 without any write or import: for the watchers
 * that must not create files.
 */
export async function readBoard(cwd: string, options: { create?: boolean } = {}): Promise<KanbanBoardResult> {
  const valid = await validateKanbanCwd(cwd);
  if (!valid.ok) return valid;
  const projectRoot = await boardProjectRoot(valid.cwd);
  const path = kanbanBoardPath(projectRoot);
  try {
    const opened = openBoard(path, projectRoot);
    if (opened.kind === "newer") {
      closeOpened(opened);
      throw new KanbanSchemaError(unsupportedSchemaMessage(opened.version));
    }
    if (opened.kind === "ready") {
      const { board, revision } = opened.snapshot;
      closeOpened(opened);
      if (options.create === false) return { ok: true, board, revision };
      const alive = await aliveSessions(board);
      // Nothing dead: answer the read without taking the lock or writing.
      if (linkedSessionIds(board).every((id) => alive.has(id))) return { ok: true, board, revision };
      return await editBoard(projectRoot, async (fresh, now) => ({ board: await pruneBoard(fresh, now) }));
    }
    closeOpened(opened);
    if (options.create === false) return { ok: true, board: freshBoard(projectRoot), revision: 0 };
    return await editBoard(projectRoot, async (board, now) => ({ board: await pruneBoard(board, now) }));
  } catch (error) {
    return toFailure(error);
  }
}

/** The session a mutation links a card to, if any. */
function actionSessionId(action: KanbanAction): string | null {
  switch (action.action) {
    case "link-session":
    case "create-card-for-session":
      return action.sessionId;
    case "add-card":
      return action.sessionId ?? null;
    default:
      return null;
  }
}

/**
 * The agent-only API. Identity comes from the executing session, never tool
 * arguments. Both implicit target resolution and ownership guards run on the
 * current board under the browser's existing queue/file lock. Unlike browser
 * edits this does not prune unrelated links (nor steal a dead owner's card).
 */
export async function executeKanbanToolRequest(
  cwd: string,
  actor: KanbanToolActor,
  input: unknown,
  signal?: AbortSignal,
): Promise<KanbanToolResult> {
  const parsed = parseKanbanToolRequest(input);
  if (!parsed.ok) return parsed;
  const { request } = parsed;
  try {
    checkKanbanSignal(signal);
    const explicitCwd = request.cwd;
    const valid = await validateKanbanCwd(explicitCwd ?? cwd);
    if (!valid.ok) {
      if (explicitCwd !== undefined && valid.code === "cwd-denied") {
        return failure("cwd-denied", `Access denied: ${explicitCwd} is not a project pi-web knows yet. Cross-project kanban can only name a project that is open in pi-web: it has a session there or was added as a project. Open that project once in pi-web, then retry.`);
      }
      return valid;
    }
    if (explicitCwd !== undefined) {
      const subdir = await explicitRepoSubdirRefusal(valid.cwd);
      if (subdir) return subdir;
    }
    const projectRoot = await boardProjectRoot(valid.cwd);
    const actorCross = await kanbanToolActorCross(projectRoot, actor.sessionId);
    if (actorCross === null || (explicitCwd === undefined && actorCross)) {
      return failure("session-missing", "The executing session does not exist in this project yet. Wait for its session file to be saved, then retry.");
    }
    const cross = explicitCwd !== undefined && actorCross;
    checkKanbanSignal(signal);
    // Who delegated this session, resolved here and never by the caller: a model
    // cannot claim a delegation it was not given. One bounded head read.
    const scoped: KanbanToolActor = {
      ...actor,
      delegatedFrom: cross ? null : await readSessionDelegatedFrom(actor.sessionId),
    };
    if (request.action === "read" || request.action === "search") {
      const snapshot = await readBoard(valid.cwd, { create: false });
      if (!snapshot.ok) return snapshot;
      // Reads are projections: the overview and search rows never carry card bodies.
      if (request.action === "search") return kanbanToolSearch(snapshot.board, snapshot.revision, actor.sessionId, request, cross);
      if (request.cardId === undefined) return kanbanToolOverview(snapshot.board, snapshot.revision, actor.sessionId);
      // One card's thread is read through its own (bounded) query: a card read
      // never pulls the whole board's comments, and the overview pulls none.
      const cardId = resolveKanbanCardRef(snapshot.board, request.cardId)?.id ?? request.cardId;
      const thread = await readCardCommentsFor(valid.cwd, cardId);
      const comments = thread.ok ? { comments: thread.comments, total: thread.total } : { comments: [], total: 0 };
      // A card's history, bounded the same way: the newest few rows ride on the
      // one-card read so a fresh session can see what its predecessor did.
      const trail = await readCardActivityFor(valid.cwd, cardId);
      const activity = trail.ok ? { activity: trail.activity, total: trail.total } : { activity: [], total: 0 };
      return kanbanToolRead(snapshot.board, snapshot.revision, actor.sessionId, cardId, comments, activity);
    }
    let cardId = "";
    let written: KanbanComment | null = null;
    const edited = await editBoard(projectRoot, async (board, now) => {
      // Session files can disappear while waiting for the lock, too.
      const crossNow = await kanbanToolActorCross(projectRoot, actor.sessionId);
      if (crossNow === null || (explicitCwd === undefined && crossNow)) return failure("session-missing", "The executing session no longer exists in this project.");
      const crossUnderLock = explicitCwd !== undefined && crossNow;
      const actorUnderLock: KanbanToolActor = crossUnderLock ? { ...scoped, delegatedFrom: null } : scoped;
      if (request.action === "comment") {
        const target = resolveKanbanToolCommentCard(board, request.cardId, actorUnderLock, crossUnderLock);
        if (!target.ok) return target;
        cardId = target.card.id;
        written = {
          id: makeKanbanId(),
          cardId: target.card.id,
          author: "agent",
          sessionId: actor.sessionId,
          sessionTitle: actor.sessionTitle ?? null,
          body: request.body.trim(),
          createdAt: now,
        };
        return { board, comments: [{ kind: "add", comment: written }] };
      }
      const next = applyKanbanToolMutation(board, request as Exclude<typeof request, KanbanToolComment>, actorUnderLock, now, makeKanbanId(), crossUnderLock);
      if (!next.ok) return next;
      cardId = next.cardId;
      return { board: next.board };
    }, { signal, materializeRefused: false, activityActor: { sessionId: actor.sessionId, sessionTitle: actor.sessionTitle ?? null } });
    if (!edited.ok) return edited;
    if (request.action === "comment") {
      return written
        ? kanbanToolCommentResult(edited.board, edited.revision, actor.sessionId, cardId, written)
        : failure("internal", "The comment was not written");
    }
    return kanbanToolMutationResult(edited.board, edited.revision, actor.sessionId, cardId, request.action);
  } catch (error) {
    return toFailure(error);
  }
}

/**
 * The card a brand-new session starts on: the prompt route calls this **before**
 * it sends the prompt, so the run's first board notice already names the card.
 * The session's file does not exist yet (pi writes it with the first message),
 * so this is the one write that trusts its caller's session id instead of the
 * session catalogue — and the one write that must not prune: `pruneDeadLinks`
 * would unlink the very session this call is attaching.
 */
export async function attachNewSessionCard(
  cwd: string,
  session: { sessionId: string; sessionTitle: string },
  pick: KanbanSessionCardPick,
): Promise<KanbanBoardResult> {
  const valid = await validateKanbanCwd(cwd);
  if (!valid.ok) return valid;
  const projectRoot = await boardProjectRoot(valid.cwd);
  try {
    return await editBoard(projectRoot, async (board, now) => {
      const next = attachSessionCard(board, session.sessionId, session.sessionTitle, pick, now);
      if (!next) {
        return failure("refused", "That card cannot be attached to this session. Pick a card this session may own, in a work lane.");
      }
      freshAttachments.set(session.sessionId, Date.now());
      return { board: next };
    }, { materializeRefused: false, activityActor: { sessionId: session.sessionId, sessionTitle: session.sessionTitle } });
  } catch (error) {
    return toFailure(error);
  }
}

/**
 * One card's comments, oldest first: the detail tab's own read. Never creating,
 * never pruning — a board that has none answers empty (revision 0) — and kept
 * out of `GET /api/kanban` so the board payload and its poll stay small.
 */
export async function readCardCommentsFor(
  cwd: string,
  cardId: string,
  limit = KANBAN_COMMENT_PAGE_LIMIT,
): Promise<{ ok: true; comments: KanbanComment[]; total: number; revision: number } | KanbanFailure> {
  const valid = await validateKanbanCwd(cwd);
  if (!valid.ok) return valid;
  const projectRoot = await boardProjectRoot(valid.cwd);
  const path = kanbanBoardPath(projectRoot);
  try {
    const opened = openBoard(path, projectRoot);
    if (opened.kind === "newer") {
      closeOpened(opened);
      throw new KanbanSchemaError(unsupportedSchemaMessage(opened.version));
    }
    if (opened.kind !== "ready") {
      closeOpened(opened);
      return { ok: true, comments: [], total: 0, revision: 0 };
    }
    try {
      const { comments, total } = readCardComments(opened.db, cardId, limit);
      return { ok: true, comments, total, revision: opened.snapshot.revision };
    } finally {
      closeOpened(opened);
    }
  } catch (error) {
    return toFailure(error);
  }
}

/**
 * One card's activity, oldest first: the detail tab's own read, and the
 * one-card read's bounded projection. Never creating, never pruning — a board
 * that has none answers empty (revision 0) — and kept out of `GET /api/kanban`
 * so the board payload and its poll stay small however long a card's history
 * grows. `before` is the oldest row this reader already shows: the next page
 * goes back from there.
 */
export async function readCardActivityFor(
  cwd: string,
  cardId: string,
  limit = KANBAN_ACTIVITY_PAGE_LIMIT,
  before: string | null = null,
): Promise<{ ok: true; activity: KanbanActivity[]; total: number; revision: number } | KanbanFailure> {
  const valid = await validateKanbanCwd(cwd);
  if (!valid.ok) return valid;
  const projectRoot = await boardProjectRoot(valid.cwd);
  const path = kanbanBoardPath(projectRoot);
  try {
    const opened = openBoard(path, projectRoot);
    if (opened.kind === "newer") {
      closeOpened(opened);
      throw new KanbanSchemaError(unsupportedSchemaMessage(opened.version));
    }
    if (opened.kind !== "ready") {
      closeOpened(opened);
      return { ok: true, activity: [], total: 0, revision: 0 };
    }
    try {
      const { activity, total } = readCardActivity(opened.db, cardId, limit, before);
      return { ok: true, activity, total, revision: opened.snapshot.revision };
    } finally {
      closeOpened(opened);
    }
  } catch (error) {
    return toFailure(error);
  }
}

/** A person's note on a card: the browser's half of the thread. */
async function addCommentMutation(projectRoot: string, action: { cardId: string; body: string }): Promise<KanbanBoardResult> {
  return editBoard(projectRoot, async (board, now) => {
    const card = resolveKanbanCardRef(board, action.cardId);
    if (!card) {
      return failure("refused", "That card is no longer on the board");
    }
    const comment: KanbanComment = {
      id: makeKanbanId(),
      cardId: card.id,
      author: "user",
      sessionId: null,
      sessionTitle: null,
      body: action.body.trim(),
      createdAt: now,
    };
    return { board, comments: [{ kind: "add", comment }] };
  });
}

/** Removing a note. An id that is already gone is not a failure: two tabs race. */
async function deleteCommentMutation(projectRoot: string, action: { commentId: string }): Promise<KanbanBoardResult> {
  return editBoard(projectRoot, async (board) => ({ board, comments: [{ kind: "delete", commentId: action.commentId }] }));
}

/**
 * The board's card-key prefix: one per project, unique among the boards of
 * this machine, and the prefix a rename replaces is kept as an alias so
 * references written before it still resolve.
 */
async function setCardPrefixMutation(projectRoot: string, prefix: string): Promise<KanbanBoardResult> {
  const wanted = normalizeKanbanPrefix(prefix);
  if (!wanted) {
    return failure("refused", `A card prefix is ${KANBAN_PREFIX_MIN}–${KANBAN_PREFIX_MAX} characters: a letter first, then letters or digits.`);
  }
  const path = kanbanBoardPath(projectRoot);
  return editBoard(projectRoot, async (board) => {
    if (takenCardPrefixes(path).has(wanted)) {
      return failure("refused", `The prefix "${wanted}" already belongs to another project's board on this machine. Pick a different one.`);
    }
    const next = setCardPrefix(board, wanted);
    return next ? { board: next } : failure("refused", `"${wanted}" is not a usable card prefix.`);
  });
}

/**
 * One browser mutation: the folder is checked, a session the action links must
 * exist (`session-missing`), then under the lock the reducer runs on the fresh
 * board. Dead links are pruned and the result written in one transaction. A
 * comment write shares that lock and transaction (and its one revision bump),
 * but changes no row of the board. A refusal writes nothing but a newly
 * materialized file.
 */
export async function applyMutation(cwd: string, action: KanbanRequest): Promise<KanbanBoardResult> {
  const valid = await validateKanbanCwd(cwd);
  if (!valid.ok) return valid;
  const projectRoot = await boardProjectRoot(valid.cwd);
  try {
    if (action.action === "add-comment") return await addCommentMutation(projectRoot, action);
    if (action.action === "delete-comment") return await deleteCommentMutation(projectRoot, action);
    if (action.action === "set-card-prefix") return await setCardPrefixMutation(projectRoot, action.prefix);
    const sessionId = actionSessionId(action);
    if (sessionId !== null && !(await validateSession(projectRoot, sessionId))) {
      return failure("session-missing", "That session does not exist in this project");
    }
    return await editBoard(projectRoot, async (board, now) => {
      // A card may be named by its key (`PIW-42`) wherever an id is taken.
      const next = applyKanbanAction(board, resolveKanbanActionRefs(board, action), now);
      return next ? { board: await pruneBoard(next, now) } : failure("refused", `The board's rules refuse "${action.action}" here`);
    });
  } catch (error) {
    return toFailure(error);
  }
}
