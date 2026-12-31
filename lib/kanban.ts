/**
 * Client store and hooks of the kanban board: a module-level cache of the
 * boards the server holds (`/api/kanban`, backed by kanban-core over HTTP).
 *
 * One entry per project directory — callers key by the project root
 * (`projectRoot ?? cwd`), which is also how the server matches sessions to a
 * board. An entry keeps the last board the server answered (`serverBoard`) and
 * the writes still on their way (`pending`); the board a component sees is the
 * server's board with the pending writes applied on top, the same way
 * `hooks/useSessionUiState.ts` does it. A mutation is first run through the
 * shared reducers (`lib/kanban-shared.ts`) — the same rules the route enforces,
 * so a refusal there never posts — then posted; the server's `{ board,
 * revision }` replaces the cache on success, and a failure drops the pending
 * write (the optimistic change rolls back) and flips the status to `error`.
 *
 * Boards are fetched when a component first watches one, then a visibility-aware
 * poll asks the route for the revision only (`revOnly=1`) and refetches the
 * board when it moved, so two tabs converge without a reload. Client-safe: no
 * node: imports, and no fetch at module load.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { applyKanbanAction, laneById } from "./kanban-shared";
import { KANBAN_COMMENT_PAGE_LIMIT } from "./kanban-tool-limits";
import {
  KANBAN_ACTIVITY_PAGE_LIMIT,
  makeKanbanId,
  type KanbanAction,
  type KanbanBindingResponse,
  type KanbanBoard,
  type KanbanBoardResponse,
  type KanbanBoardSource,
  type KanbanCard,
  type KanbanActivity,
  type KanbanComment,
  type KanbanLane,
} from "./kanban-types";

const KANBAN_URL = "/api/kanban";
const KANBAN_BINDING_URL = "/api/kanban/binding";
/** The cadence of the running-sessions poll in the sidebar; two open tabs converge within it. */
const KANBAN_POLL_MS = 2500;
/**
 * pi writes a session's file only after its first message, so a link to a
 * session that was just created may 404 for a moment: the write is re-posted a
 * few times before it counts as failed.
 */
const SESSION_MISSING_RETRIES = 3;
const SESSION_MISSING_RETRY_MS = 1500;

export type KanbanBoardStatus = "loading" | "ready" | "error";

export interface KanbanBoardStatusView {
  status: KanbanBoardStatus;
  error?: string;
  retry(): void;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

class KanbanRequestError extends Error {
  constructor(message: string, readonly code?: string, readonly boardSource?: KanbanBoardSource) {
    super(message);
  }
}

function parseBoardSource(value: unknown): KanbanBoardSource | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.mode !== "bound" && raw.mode !== "auto" && raw.mode !== "none") return undefined;
  return {
    mode: raw.mode,
    ...(typeof raw.boardId === "string" && raw.boardId ? { boardId: raw.boardId } : {}),
    ...(typeof raw.cardPrefix === "string" && raw.cardPrefix ? { cardPrefix: raw.cardPrefix } : {}),
    ...(typeof raw.remoteUrl === "string" ? { remoteUrl: raw.remoteUrl } : raw.remoteUrl === null ? { remoteUrl: null } : {}),
  };
}

async function requestJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { cache: "no-store", ...init });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON: reported below by status.
  }
  const body = data !== null && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (!response.ok) {
    throw new KanbanRequestError(
      typeof body.error === "string" ? body.error : `HTTP ${response.status}`,
      typeof body.code === "string" ? body.code : undefined,
      parseBoardSource(body.boardSource),
    );
  }
  return body;
}

async function requestBoard(url: string, init?: RequestInit): Promise<KanbanBoardResponse> {
  const body = await requestJson(url, init);
  const board = body.board as KanbanBoard | undefined;
  if (!board || !Array.isArray(board.lanes) || !Array.isArray(board.cards) || typeof body.revision !== "number") {
    throw new KanbanRequestError("Unexpected kanban response");
  }
  const createdCardId = typeof body.createdCardId === "string" && body.createdCardId ? body.createdCardId : undefined;
  const boardSource = parseBoardSource(body.boardSource);
  return { board, revision: body.revision, ...(boardSource ? { boardSource } : {}), ...(createdCardId ? { createdCardId } : {}) };
}

async function requestRevision(cwd: string): Promise<number> {
  const body = await requestJson(`${KANBAN_URL}?cwd=${encodeURIComponent(cwd)}&revOnly=1`);
  if (typeof body.revision !== "number") throw new KanbanRequestError("Unexpected kanban response");
  return body.revision;
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

function parseBindingResponse(body: Record<string, unknown>): KanbanBindingResponse {
  const raw = body.binding;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new KanbanRequestError("Unexpected kanban binding response");
  }
  const binding = raw as Record<string, unknown>;
  if (
    (binding.boardId !== null && typeof binding.boardId !== "string")
    || (binding.source !== "bound" && binding.source !== "auto")
  ) {
    throw new KanbanRequestError("Unexpected kanban binding response");
  }
  const boards = Array.isArray(body.boards)
    ? body.boards as KanbanBindingResponse["boards"]
    : undefined;
  return {
    ok: true,
    binding: binding as unknown as KanbanBindingResponse["binding"],
    ...(boards === undefined ? {} : { boards }),
    ...(typeof body.boardsError === "string" ? { boardsError: body.boardsError } : {}),
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface PendingWrite {
  action: KanbanAction;
  now: number;
  attempts: number;
}

interface Entry {
  key: string;
  /** The board as the server last answered it. */
  serverBoard: KanbanBoard | null;
  /** `serverBoard` with `pending` applied: what components render. */
  board: KanbanBoard | null;
  /** How the path resolved to its board (bound, automatic git remote, or none). */
  boardSource: KanbanBoardSource | null;
  revision: number | null;
  pending: PendingWrite[];
  /** Writes that failed on a session that did not exist yet: `retry()` posts them again. */
  retryable: KanbanAction[];
  error: string | null;
  errorSource: "load" | "write" | null;
  view: { status: KanbanBoardStatus; error?: string };
  fetching: Promise<void> | null;
  /** Bumped by every adopted write: a GET started before it must not overwrite it. */
  loadId: number;
  writeChain: Promise<void>;
  watchers: number;
  /** Watchers that may create the board file (the board view); 0 = read-only. */
  creatingWatchers: number;
  stopPolling: (() => void) | null;
}

const LOADING_VIEW: { status: KanbanBoardStatus; error?: string } = { status: "loading" };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let storeVersion = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  storeVersion += 1;
  for (const listener of listeners) listener();
}

function entryFor(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      key,
      serverBoard: null,
      board: null,
      boardSource: null,
      revision: null,
      pending: [],
      retryable: [],
      error: null,
      errorSource: null,
      view: LOADING_VIEW,
      fetching: null,
      loadId: 0,
      writeChain: Promise.resolve(),
      watchers: 0,
      creatingWatchers: 0,
      stopPolling: null,
    };
    entries.set(key, entry);
  }
  return entry;
}

/** Recomputes what the entry shows (server board + pending writes, status) and tells the subscribers. */
function publish(entry: Entry): void {
  let board = entry.serverBoard;
  if (board) {
    for (const write of entry.pending) {
      board = applyKanbanAction(board, write.action, write.now) ?? board;
    }
  }
  entry.board = board;
  const status: KanbanBoardStatus = entry.error !== null ? "error" : entry.serverBoard ? "ready" : "loading";
  if (entry.view.status !== status || entry.view.error !== (entry.error ?? undefined)) {
    entry.view = entry.error !== null ? { status, error: entry.error } : { status };
  }
  notify();
}

function setError(entry: Entry, message: string, source: "load" | "write"): void {
  entry.error = message;
  entry.errorSource = source;
}

function clearError(entry: Entry): void {
  entry.error = null;
  entry.errorSource = null;
}

/** Takes the server's answer; an identical board keeps its object so nothing re-renders. */
function adopt(entry: Entry, answer: KanbanBoardResponse): void {
  const same = entry.serverBoard !== null && JSON.stringify(entry.serverBoard) === JSON.stringify(answer.board);
  if (!same) entry.serverBoard = answer.board;
  entry.revision = answer.revision;
  if (answer.boardSource !== undefined) {
    const sameSource = entry.boardSource !== null && JSON.stringify(entry.boardSource) === JSON.stringify(answer.boardSource);
    if (!sameSource) entry.boardSource = answer.boardSource;
  }
}

/**
 * Fetches the whole board. One request per board at a time. `report`: a failure
 * is shown (the first load, a retry); a background refetch of a board already
 * shown stays quiet.
 */
function fetchBoard(entry: Entry, report: boolean): Promise<void> {
  if (entry.fetching) return entry.fetching;
  const loadId = entry.loadId;
  const run = async () => {
    try {
      // Only the board view creates the file; a strip/composer-only board reads empty.
      const answer = await requestBoard(`${KANBAN_URL}?cwd=${encodeURIComponent(entry.key)}${entry.creatingWatchers > 0 ? "" : "&create=0"}`);
      // A write adopted meanwhile — or one still pending, whose change this
      // answer may already contain — is newer than this answer.
      if ((loadId !== entry.loadId || entry.pending.length > 0) && entry.serverBoard) return;
      adopt(entry, answer);
      if (entry.errorSource === "load") clearError(entry);
      publish(entry);
    } catch (err) {
      const source = err instanceof KanbanRequestError ? err.boardSource : undefined;
      let sourceChanged = false;
      if (source && (entry.boardSource === null || JSON.stringify(entry.boardSource) !== JSON.stringify(source))) {
        entry.boardSource = source;
        sourceChanged = true;
      }
      if (report || !entry.serverBoard) {
        setError(entry, errorMessage(err), "load");
        publish(entry);
      } else if (sourceChanged) {
        publish(entry);
      }
    } finally {
      entry.fetching = null;
    }
  };
  entry.fetching = run();
  return entry.fetching;
}

/** The poll's step: one stat of the route, a full refetch only when the revision moved. */
async function pollRevision(entry: Entry): Promise<void> {
  if (!entry.serverBoard || entry.fetching || entry.pending.length > 0) return;
  try {
    const revision = await requestRevision(entry.key);
    if (revision === entry.revision || entry.fetching || entry.pending.length > 0) return;
    await fetchBoard(entry, false);
  } catch {
    // A missed tick is retried by the next one.
  }
}

function startPolling(entry: Entry): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    if (stopped || document.visibilityState !== "visible") return;
    timer = setTimeout(() => void tick(), KANBAN_POLL_MS);
  };
  const tick = async () => {
    if (stopped || document.visibilityState !== "visible") return;
    await pollRevision(entry);
    schedule();
  };
  // Hidden tabs skip the poll; coming back checks once straight away.
  const onVisible = () => {
    if (document.visibilityState !== "visible") {
      clear();
      return;
    }
    void pollRevision(entry);
    schedule();
  };
  document.addEventListener("visibilitychange", onVisible);
  schedule();
  entry.stopPolling = () => {
    stopped = true;
    clear();
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** A component starts watching a board: fetch it if needed and keep it fresh. Returns the release. */
function acquire(key: string, creating = false): () => void {
  const entry = entryFor(key);
  entry.watchers += 1;
  if (creating) entry.creatingWatchers += 1;
  if (entry.watchers === 1) startPolling(entry);
  if (!entry.serverBoard) {
    if (entry.error === null) void fetchBoard(entry, true);
  } else {
    // A cached board may be old: check it now rather than at the next tick.
    void pollRevision(entry);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.watchers -= 1;
    if (creating) entry.creatingWatchers -= 1;
    if (entry.watchers === 0) {
      entry.stopPolling?.();
      entry.stopPolling = null;
    }
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWrite(entry: Entry, write: PendingWrite): Promise<KanbanBoardResponse | null> {
  for (;;) {
    try {
      const answer = await requestBoard(KANBAN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: entry.key, ...write.action }),
      });
      entry.loadId += 1;
      adopt(entry, answer);
      entry.pending = entry.pending.filter((item) => item !== write);
      clearError(entry);
      publish(entry);
      return answer;
    } catch (err) {
      const code = err instanceof KanbanRequestError ? err.code : undefined;
      if (code === "session-missing" && write.attempts < SESSION_MISSING_RETRIES) {
        write.attempts += 1;
        await delay(SESSION_MISSING_RETRY_MS);
        continue;
      }
      // Roll back: the pending write goes, the board shows what the server holds.
      entry.pending = entry.pending.filter((item) => item !== write);
      if (code === "session-missing") entry.retryable.push(write.action);
      setError(entry, errorMessage(err), "write");
      publish(entry);
      // A request that never got an answer may still have landed: resync quietly.
      void fetchBoard(entry, false);
      return null;
    }
  }
}

/** Applies one action optimistically and posts it; writes of a board go out one at a time, in order. */
function enqueue(entry: Entry, action: KanbanAction): Promise<KanbanBoardResponse | null> {
  const write: PendingWrite = { action, now: Date.now(), attempts: 0 };
  entry.pending = [...entry.pending, write];
  publish(entry);
  const run = () => runWrite(entry, write);
  const result = entry.writeChain.then(run, run);
  entry.writeChain = result.then(() => undefined, () => undefined);
  return result;
}

function retryBoard(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  const again = entry.retryable;
  entry.retryable = [];
  clearError(entry);
  publish(entry);
  for (const action of again) enqueue(entry, action);
  void fetchBoard(entry, true);
}

/** Fetch the board again, e.g. after a path binding changed which board the project resolves to. */
export async function kanbanReloadBoard(projectDir: string | null): Promise<void> {
  if (!projectDir) return;
  const entry = entryFor(projectDir);
  if (entry.fetching) await entry.fetching;
  clearError(entry);
  publish(entry);
  await fetchBoard(entry, true);
}

export async function kanbanGetBinding(projectDir: string): Promise<KanbanBindingResponse> {
  const body = await requestJson(`${KANBAN_BINDING_URL}?cwd=${encodeURIComponent(projectDir)}`);
  return parseBindingResponse(body);
}

export async function kanbanSetBinding(projectDir: string, boardId: string | null): Promise<KanbanBindingResponse> {
  const body = await requestJson(KANBAN_BINDING_URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: projectDir, boardId }),
  });
  return parseBindingResponse(body);
}

/**
 * The shared reducers are the validation: a refusal (null) never posts and
 * nothing changes. A board that is not loaded yet cannot be validated, so
 * nothing is done.
 */
function startMutation(
  projectDir: string | null,
  action: KanbanAction,
): { optimistic: KanbanBoard; write: Promise<KanbanBoardResponse | null> } | null {
  const entry = projectDir ? entries.get(projectDir) : undefined;
  if (!entry?.board) return null;
  const next = applyKanbanAction(entry.board, action, Date.now());
  if (!next) return null;
  // The same board back: nothing changed, nothing to post.
  if (next === entry.board) return { optimistic: next, write: Promise.resolve(null) };
  return { optimistic: next, write: enqueue(entry, action) };
}

function mutate(projectDir: string | null, action: KanbanAction): KanbanBoard | null {
  return startMutation(projectDir, action)?.optimistic ?? null;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

function useWatchBoard(projectDir: string | null, creating = false): void {
  useEffect(() => {
    if (!projectDir) return;
    return acquire(projectDir, creating);
  }, [projectDir, creating]);
}

/**
 * The board of a project directory, reactive. `null` while it loads (and for
 * no project). Watching it fetches it and keeps it fresh.
 */
export function useKanbanBoard(projectDir: string | null): KanbanBoard | null {
  useWatchBoard(projectDir, false);
  const getSnapshot = useCallback(() => (projectDir ? entries.get(projectDir)?.board ?? null : null), [projectDir]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

/** How the path resolved to its board, reactive and updated with every board answer. */
export function useKanbanBoardSource(projectDir: string | null): KanbanBoardSource | null {
  useWatchBoard(projectDir, false);
  const getSnapshot = useCallback(() => (projectDir ? entries.get(projectDir)?.boardSource ?? null : null), [projectDir]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

/** Whether the board is loading, shown, or failed — and `retry()` for the failed case. */
export function useKanbanBoardStatus(projectDir: string | null): KanbanBoardStatusView {
  useWatchBoard(projectDir, true);
  const getSnapshot = useCallback(() => (projectDir ? entries.get(projectDir)?.view ?? LOADING_VIEW : LOADING_VIEW), [projectDir]);
  const view = useSyncExternalStore(subscribe, getSnapshot, () => LOADING_VIEW);
  const retry = useCallback(() => {
    if (projectDir) retryBoard(projectDir);
  }, [projectDir]);
  return useMemo(() => ({ status: view.status, error: view.error, retry }), [view, retry]);
}

/** One tracked session's card, for rows that only need the lane and its position. */
export interface KanbanSessionInfo {
  laneName: string;
  /** Zero-based lane index. */
  index: number;
  total: number;
}

/**
 * Every session that has a card, in any board this tab has loaded: the
 * sidebar's tracked marker reads from it. Unchanged entries keep their
 * identity, so a board change re-renders only the rows whose marker moved.
 */
const lastIndex = new Map<string, KanbanSessionInfo>();
export function useKanbanSessionIndex(): Map<string, KanbanSessionInfo> {
  const version = useSyncExternalStore(subscribe, () => storeVersion, () => 0);
  return useMemo(() => {
    void version;
    const boards = [...entries.values()].flatMap((entry) => (entry.board ? [entry.board] : []));
    // Mutated in place (never reassigned): unchanged entries keep their
    // identity, so a board change re-renders only the rows whose marker moved.
    for (const [key] of lastIndex) {
      if (!boards.some((board) => board.cards.some((card) => card.sessionId === key))) lastIndex.delete(key);
    }
    for (const board of boards) {
      for (const card of board.cards) {
        if (!card.sessionId) continue;
        const laneIdx = board.lanes.findIndex((lane) => lane.id === card.laneId);
        const lane = board.lanes[laneIdx];
        if (laneIdx < 0 || !lane) continue;
        const previous = lastIndex.get(card.sessionId);
        if (previous && previous.laneName === lane.name && previous.index === laneIdx && previous.total === board.lanes.length) continue;
        lastIndex.set(card.sessionId, { laneName: lane.name, index: laneIdx, total: board.lanes.length });
      }
    }
    return lastIndex;
  }, [version]);
}

// ---------------------------------------------------------------------------
// Actions (the components' only way in; every one is a no-op on missing or refused input)
// ---------------------------------------------------------------------------

export function kanbanAddLane(projectDir: string | null, name: string, description = ""): void {
  mutate(projectDir, { action: "add-lane", name, description, laneId: makeKanbanId() });
}
export function kanbanRenameLane(projectDir: string | null, laneId: string, name: string): void {
  mutate(projectDir, { action: "rename-lane", laneId, name });
}
/** A work lane's text: the UI description and/or the model-facing instructions (empty clears). */
export function kanbanEditLane(projectDir: string | null, laneId: string, patch: { description?: string; instructions?: string }): void {
  mutate(projectDir, { action: "edit-lane", laneId, ...patch });
}
export function kanbanMoveLane(projectDir: string | null, laneId: string, direction: -1 | 1): void {
  mutate(projectDir, { action: "move-lane", laneId, direction });
}
/**
 * The lane drag's reorder (the board's columns, the config dialog's rows): a
 * work lane moves to its final position. 0 is the fixed backlog, so a 0
 * asked for lands right after it; a too-far index clamps to the end. Null
 * when the rules refuse it.
 */
export function kanbanReorderLane(projectDir: string | null, laneId: string, toIndex: number): KanbanBoard | null {
  return mutate(projectDir, { action: "reorder-lane", laneId, toIndex });
}
export function kanbanDeleteLane(projectDir: string | null, laneId: string): void {
  mutate(projectDir, { action: "delete-lane", laneId });
}
/**
 * The board's card-key prefix (`PIW`, so cards read `PIW-42`). Renaming it
 * renames every card at once and keeps the old prefix as an alias, so a
 * reference written before the rename still resolves.
 */
export function kanbanSetCardPrefix(projectDir: string | null, prefix: string): void {
  mutate(projectDir, { action: "set-card-prefix", prefix });
}
/**
 * The board's agent notice: the template of the line a run gets about its card,
 * and the turn count its reminder repeats it on (0 = never). Both fields are
 * optional so one field is edited without sending the other.
 */
export function kanbanSetNotice(
  projectDir: string | null,
  patch: { template?: string; reminderTurns?: number | null },
): void {
  mutate(projectDir, { action: "set-notice", ...patch });
}
export async function kanbanAddCard(
  projectDir: string | null,
  laneId: string,
  input: { title: string; description?: string; sessionId?: string | null; sessionTitle?: string | null },
): Promise<KanbanCard | null> {
  const cardId = makeKanbanId();
  const started = startMutation(projectDir, { action: "add-card", laneId, ...input, cardId });
  if (!started) return null;
  const optimistic = started.optimistic.cards.find((card) => card.id === cardId) ?? null;
  const answer = await started.write;
  if (!answer) return null;
  const createdId = answer.createdCardId ?? cardId;
  const real = answer.board.cards.find((card) => card.id === createdId);
  if (real) return real;
  return optimistic ? { ...optimistic, id: createdId } : null;
}
export function kanbanUpdateCard(projectDir: string | null, cardId: string, patch: { title?: string; description?: string }): void {
  mutate(projectDir, { action: "edit-card", cardId, ...patch });
}
export function kanbanDeleteCard(projectDir: string | null, cardId: string): void {
  mutate(projectDir, { action: "delete-card", cardId });
}
export function kanbanLinkCard(projectDir: string | null, cardId: string, sessionId: string, sessionTitle: string): void {
  mutate(projectDir, { action: "link-session", cardId, sessionId, sessionTitle });
}
export function kanbanUnlinkCard(projectDir: string | null, cardId: string): void {
  mutate(projectDir, { action: "unlink-session", cardId });
}
/** The model's decision: the card's stage is done, it moves to the next lane. Null when refused. */
export function kanbanAdvanceCard(projectDir: string | null, cardId: string): KanbanLane | null {
  const next = mutate(projectDir, { action: "advance-card", cardId });
  const card = next?.cards.find((c) => c.id === cardId);
  return next && card ? laneById(next, card.laneId) : null;
}
/**
 * The user's call: a manual move. `beforeCardId` puts the card right before
 * that card of the target lane (the drag's drop gap, the menu's Move up / Move
 * down); null puts it last in the lane. A move inside the card's own lane is a
 * reorder. The shared reducer refuses what the board forbids (a sessionless
 * card entering a work lane, a linked card entering the backlog), so a refused
 * move never posts, and a drop where the card already was writes nothing.
 * Returns the lane the card ends up in; null when nothing moved.
 */
export function kanbanMoveCard(
  projectDir: string | null,
  cardId: string,
  laneId: string,
  beforeCardId: string | null = null,
): KanbanLane | null {
  const next = mutate(projectDir, { action: "move-card", cardId, laneId, beforeCardId });
  const card = next?.cards.find((c) => c.id === cardId);
  return next && card ? laneById(next, card.laneId) : null;
}
/**
 * A session that started "tracked on board": a new card for it in the lane the
 * composer picked. A board not loaded yet cannot be validated locally, so the
 * request goes straight to the server, which holds the rules.
 */
export function kanbanCreateCardForSession(projectDir: string | null, sessionId: string, sessionTitle: string, laneId: string | null): void {
  if (!projectDir) return;
  const action: KanbanAction = { action: "create-card-for-session", sessionId, sessionTitle, laneId, cardId: makeKanbanId() };
  const entry = entries.get(projectDir);
  if (entry?.board) {
    mutate(projectDir, action);
    return;
  }
  enqueue(entryFor(projectDir), action);
}

/**
 * The watch lifecycle the useWatchBoard hook drives: the first watcher on a
 * board starts its revision poll, the last one stops it, and a re-acquire on
 * a cached board checks now. Exported so node tests can drive it without a
 * renderer (a test-only reset, as `lib/session-ui-state.ts` keeps one).
 */
export function acquireBoardWatcherForTests(key: string, creating = false): () => void {
  return acquire(key, creating);
}

/**
 * The board a `useKanbanBoard` subscriber would see, without a renderer: the
 * shown board (server board + pending writes) or null. The shell reads it
 * outside a component's render — a fresh composer's pending attach, applied
 * when pi answers with the real session id — so the decision uses the board
 * as it stands at that moment, not a closure's possibly stale copy.
 */
export function kanbanBoardSnapshot(projectDir: string): KanbanBoard | null {
  return entries.get(projectDir)?.board ?? null;
}

/**
 * Take a board the server already wrote (a fresh composer's card, linked by the
 * prompt route *before* the first run) instead of posting the same link again:
 * the cache shows it at once, and the next poll sees the revision it already has.
 */
export function kanbanAdoptServerBoard(projectDir: string, board: KanbanBoard, revision: number, boardSource?: KanbanBoardSource): void {
  const entry = entries.get(projectDir);
  if (!entry) return;
  entry.loadId += 1;
  adopt(entry, { board, revision, ...(boardSource ? { boardSource } : {}) });
  clearError(entry);
  publish(entry);
}

/**
 * `adopt` keeps the old object when a refetch's JSON is identical, so a
 * snapshot's reference is stable across an unchanged poll — export the read
 * under the tests' name too, so node tests can pin that rule (the store's
 * test-only reset pattern).
 */
export function kanbanBoardSnapshotForTests(projectDir: string): KanbanBoard | null {
  return kanbanBoardSnapshot(projectDir);
}

/**
 * The banner's Retry, without a renderer: re-enqueues the entry's `retryable`
 * writes (the session-missing failures), clears the error and refetches.
 * Exported so node tests can pin that a Retry re-posts rather than drops
 * (the store's test-only reset pattern).
 */
export function retryBoardForTests(key: string): void {
  retryBoard(key);
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------
// A card's thread is NOT part of the board: it has its own read
// (`GET /api/kanban/comments`), so the board payload and its poll stay small
// however many notes a project keeps. A write goes through the board route
// (`add-comment` / `delete-comment`), which shares the board's lock, queue and
// revision — and that revision is what makes a thread refetch: the tab that
// wrote it refetches at once, every other open tab on the next poll tick.

export type KanbanCommentsStatus = "loading" | "ready" | "error";

export interface KanbanCommentsView {
  comments: KanbanComment[];
  /** Every entry of the card, including the ones this page left out. */
  total: number;
  status: KanbanCommentsStatus;
  error?: string;
  /** Older notes exist beyond the loaded pages (`Load older`). */
  hasMore: boolean;
  /** A `Load older` page is in flight. */
  loadingOlder: boolean;
  loadOlder(): void;
}

const EMPTY_COMMENTS: KanbanComment[] = [];
const LOADING_COMMENTS: KanbanCommentsView = {
  comments: EMPTY_COMMENTS,
  total: 0,
  status: "loading",
  hasMore: false,
  loadingOlder: false,
  loadOlder: () => {},
};

interface CommentEntry {
  comments: KanbanComment[];
  firstPage: KanbanComment[];
  olderComments: KanbanComment[];
  total: number;
  revision: number | null;
  status: KanbanCommentsStatus;
  error: string | null;
  loadingOlder: boolean;
  view: KanbanCommentsView;
  /** Bumped by every first-page fetch: an answer that arrives after a newer one is dropped. */
  loadId: number;
  loadOlder(): void;
}

const commentEntries = new Map<string, CommentEntry>();
const commentListeners = new Set<() => void>();

function subscribeComments(listener: () => void): () => void {
  commentListeners.add(listener);
  return () => {
    commentListeners.delete(listener);
  };
}

function commentKey(projectDir: string, cardId: string): string {
  return `${projectDir}\u0000${cardId}`;
}

function commentsHaveMore(entry: CommentEntry): boolean {
  return entry.comments.length < entry.total;
}

/** Rebuilds the view only when it changed: `useSyncExternalStore` needs a stable snapshot. */
function publishComments(entry: CommentEntry): void {
  const error = entry.error ?? undefined;
  const hasMore = commentsHaveMore(entry);
  if (
    entry.view.comments !== entry.comments ||
    entry.view.total !== entry.total ||
    entry.view.status !== entry.status ||
    entry.view.error !== error ||
    entry.view.hasMore !== hasMore ||
    entry.view.loadingOlder !== entry.loadingOlder
  ) {
    entry.view = {
      comments: entry.comments,
      total: entry.total,
      status: entry.status,
      ...(error === undefined ? {} : { error }),
      hasMore,
      loadingOlder: entry.loadingOlder,
      loadOlder: entry.loadOlder,
    };
  }
  for (const listener of commentListeners) listener();
}

/** Fetches the newest page (`before` = null, laid in front of older pages) or one older page. */
async function fetchComments(projectDir: string, cardId: string, before: string | null): Promise<void> {
  const entry = commentEntryFor(projectDir, cardId);
  if (before === null) entry.loadId += 1;
  const loadId = entry.loadId;
  if (before !== null) {
    entry.loadingOlder = true;
    publishComments(entry);
  }
  try {
    const cursor = before === null ? "" : `&before=${encodeURIComponent(before)}`;
    const body = await requestJson(
      `${KANBAN_URL}/comments?cwd=${encodeURIComponent(projectDir)}&cardId=${encodeURIComponent(cardId)}&limit=${KANBAN_COMMENT_PAGE_LIMIT}${cursor}`,
    );
    if (loadId !== entry.loadId) return;
    const page = Array.isArray(body.comments)
      ? (body.comments as KanbanComment[]).map((comment) => (
        Array.isArray(comment.attachments) ? comment : { ...comment, attachments: [] }
      ))
      : EMPTY_COMMENTS;
    if (before === null) {
      const boundary = page[0];
      let keptOlder = EMPTY_COMMENTS;
      if (boundary && entry.olderComments.length > 0) {
        if (entry.firstPage.some((comment) => comment.id === boundary.id)) {
          keptOlder = entry.olderComments;
        } else {
          const boundaryIndex = entry.olderComments.findIndex((comment) => comment.id === boundary.id);
          if (boundaryIndex !== -1) keptOlder = entry.olderComments.slice(0, boundaryIndex);
        }
      }
      entry.firstPage = page;
      entry.olderComments = keptOlder;
      entry.comments = keptOlder.length === 0 ? page : [...keptOlder, ...page];
    } else {
      const older = page.length === 0 ? entry.olderComments : [...page, ...entry.olderComments];
      entry.olderComments = older;
      entry.comments = older.length === 0 ? entry.firstPage : [...older, ...entry.firstPage];
    }
    entry.total = typeof body.total === "number" ? body.total : entry.comments.length;
    entry.revision = typeof body.revision === "number" ? body.revision : null;
    entry.status = "ready";
    entry.error = null;
  } catch (err) {
    if (loadId !== entry.loadId) return;
    if (before === null) {
      entry.status = "error";
      entry.error = errorMessage(err);
    }
  } finally {
    if (before !== null && loadId === entry.loadId) entry.loadingOlder = false;
    publishComments(entry);
  }
}

function commentEntryFor(projectDir: string, cardId: string): CommentEntry {
  const key = commentKey(projectDir, cardId);
  let entry = commentEntries.get(key);
  if (!entry) {
    const created: CommentEntry = {
      comments: EMPTY_COMMENTS,
      firstPage: EMPTY_COMMENTS,
      olderComments: EMPTY_COMMENTS,
      total: 0,
      revision: null,
      status: "loading",
      error: null,
      loadingOlder: false,
      view: LOADING_COMMENTS,
      loadId: 0,
      loadOlder: () => {
        const oldest = created.comments[0];
        if (!oldest || created.loadingOlder || !commentsHaveMore(created)) return;
        void fetchComments(projectDir, cardId, oldest.id);
      },
    };
    entry = created;
    commentEntries.set(key, entry);
  }
  return entry;
}

/**
 * The board's revision, reactive: a thread refetches when it moves, which is
 * how another tab's (or the agent's) note reaches this one without a poll of
 * its own.
 */
export function useKanbanBoardRevision(projectDir: string | null): number {
  const getSnapshot = useCallback(() => (projectDir ? entries.get(projectDir)?.revision ?? 0 : 0), [projectDir]);
  return useSyncExternalStore(subscribe, getSnapshot, () => 0);
}

/**
 * One card's comment thread. Loaded when the card is first shown and refetched
 * whenever the board revision moves; `null` card reads as empty.
 */
export function useKanbanCardComments(projectDir: string | null, cardId: string | null): KanbanCommentsView {
  const revision = useKanbanBoardRevision(projectDir);
  const key = projectDir && cardId ? commentKey(projectDir, cardId) : null;
  const getSnapshot = useCallback(() => (key ? commentEntries.get(key)?.view ?? LOADING_COMMENTS : LOADING_COMMENTS), [key]);
  const view = useSyncExternalStore(subscribeComments, getSnapshot, () => LOADING_COMMENTS);
  useEffect(() => {
    if (!projectDir || !cardId) return;
    const entry = commentEntries.get(commentKey(projectDir, cardId));
    // The write that moved the revision may have been this tab's own comment.
    if (entry?.status === "ready" && entry.revision === revision) return;
    void fetchComments(projectDir, cardId, null);
  }, [projectDir, cardId, revision]);
  return view;
}

/** Posts one comment write, adopts the answered board (whose revision moved), then refreshes the thread. */
async function postComment(projectDir: string, cardId: string, action: { action: "add-comment"; body: string; attachmentIds?: string[] } | { action: "delete-comment"; commentId: string }): Promise<boolean> {
  try {
    const answer = await requestBoard(KANBAN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: projectDir, cardId, ...action }),
    });
    const entry = entries.get(projectDir);
    if (entry) {
      adopt(entry, answer);
      publish(entry);
    }
  } catch (err) {
    const entry = commentEntryFor(projectDir, cardId);
    entry.status = "error";
    entry.error = errorMessage(err);
    publishComments(entry);
    return false;
  }
  await fetchComments(projectDir, cardId, null);
  return true;
}

/** A person's note on a card. The server stamps the author (`user`) and the time. */
export function kanbanAddCardComment(
  projectDir: string | null,
  cardId: string | null,
  body: string,
  attachmentIds?: string[],
): Promise<boolean> {
  if (!projectDir || !cardId || !body.trim()) return Promise.resolve(false);
  return postComment(projectDir, cardId, {
    action: "add-comment",
    body: body.trim(),
    ...(attachmentIds === undefined ? {} : { attachmentIds }),
  });
}

export function kanbanDeleteCardComment(projectDir: string | null, cardId: string | null, commentId: string): void {
  if (!projectDir || !cardId) return;
  void postComment(projectDir, cardId, { action: "delete-comment", commentId });
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------
// A card's history is a third read of its own (`GET /api/kanban/activity`),
// beside the comments and for the same reason: the board payload is fetched
// whole on every revision bump and the poll costs one row, so history stays out
// of it. The rows are never written by a browser — the server derives them from
// the board write that caused them — so this cache only reads. A revision bump
// refetches the newest page and keeps whatever older pages this tab already
// loaded: a reader who scrolled back does not lose their place because the
// agent moved the card.

export type KanbanActivityStatus = "loading" | "ready" | "error";

export interface KanbanActivityView {
  /** Oldest first, exactly as they are rendered and as the server answered them. */
  activity: KanbanActivity[];
  /** Every entry of the card, including the ones this view left out. */
  total: number;
  status: KanbanActivityStatus;
  error?: string;
  /** Older rows exist beyond the ones loaded (`Load older`). */
  hasMore: boolean;
  /** A `Load older` page is in flight. */
  loadingOlder: boolean;
  loadOlder(): void;
}

const EMPTY_ACTIVITY: KanbanActivity[] = [];

interface ActivityEntry {
  activity: KanbanActivity[];
  firstPage: KanbanActivity[];
  olderActivity: KanbanActivity[];
  total: number;
  revision: number | null;
  status: KanbanActivityStatus;
  error: string | null;
  loadingOlder: boolean;
  view: KanbanActivityView;
  /** Bumped by every first-page fetch: an answer that arrives after a newer one is dropped. */
  loadId: number;
  loadOlder(): void;
}

const activityEntries = new Map<string, ActivityEntry>();
const activityListeners = new Set<() => void>();

function subscribeActivity(listener: () => void): () => void {
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
}

function activityKey(projectDir: string, cardId: string): string {
  return `${projectDir}\u0000${cardId}`;
}

function activityHasMore(entry: ActivityEntry): boolean {
  return entry.activity.length < entry.total;
}

/** The stable view `useSyncExternalStore` needs: a new one only when something it shows changed. */
function publishActivity(entry: ActivityEntry): void {
  const error = entry.error ?? undefined;
  const hasMore = activityHasMore(entry);
  const view = entry.view;
  if (
    view.activity !== entry.activity ||
    view.total !== entry.total ||
    view.status !== entry.status ||
    view.error !== error ||
    view.hasMore !== hasMore ||
    view.loadingOlder !== entry.loadingOlder
  ) {
    entry.view = {
      activity: entry.activity,
      total: entry.total,
      status: entry.status,
      ...(error === undefined ? {} : { error }),
      hasMore,
      loadingOlder: entry.loadingOlder,
      loadOlder: entry.loadOlder,
    };
  }
  for (const listener of activityListeners) listener();
}

/**
 * Fetches the newest page (`before` = null, laid in front of the older pages
 * this tab already holds) or one older page (`before` = the oldest row shown).
 */
async function fetchActivity(key: string, projectDir: string, cardId: string, before: string | null): Promise<void> {
  const entry = activityEntries.get(key);
  if (!entry) return;
  if (before === null) entry.loadId += 1;
  const loadId = entry.loadId;
  if (before !== null) {
    entry.loadingOlder = true;
    publishActivity(entry);
  }
  try {
    const cursor = before === null ? "" : `&before=${encodeURIComponent(before)}`;
    const body = await requestJson(
      `${KANBAN_URL}/activity?cwd=${encodeURIComponent(projectDir)}&cardId=${encodeURIComponent(cardId)}&limit=${KANBAN_ACTIVITY_PAGE_LIMIT}${cursor}`,
    );
    if (loadId !== entry.loadId) return;
    const page = Array.isArray(body.activity) ? (body.activity as KanbanActivity[]) : EMPTY_ACTIVITY;
    if (before === null) {
      const boundary = page[0];
      let keptOlder = EMPTY_ACTIVITY;
      if (boundary && entry.olderActivity.length > 0) {
        if (entry.firstPage.some((event) => event.id === boundary.id)) {
          keptOlder = entry.olderActivity;
        } else {
          const boundaryIndex = entry.olderActivity.findIndex((event) => event.id === boundary.id);
          if (boundaryIndex !== -1) keptOlder = entry.olderActivity.slice(0, boundaryIndex);
        }
      }
      entry.firstPage = page;
      entry.olderActivity = keptOlder;
      entry.activity = keptOlder.length === 0 ? page : [...keptOlder, ...page];
    } else {
      const older = page.length === 0 ? entry.olderActivity : [...page, ...entry.olderActivity];
      entry.olderActivity = older;
      entry.activity = older.length === 0 ? entry.firstPage : [...older, ...entry.firstPage];
    }
    entry.total = typeof body.total === "number" ? body.total : entry.activity.length;
    entry.revision = typeof body.revision === "number" ? body.revision : null;
    entry.status = "ready";
    entry.error = null;
  } catch (err) {
    if (loadId !== entry.loadId) return;
    if (before === null) {
      entry.status = "error";
      entry.error = errorMessage(err);
    }
  } finally {
    if (before !== null && loadId === entry.loadId) entry.loadingOlder = false;
    publishActivity(entry);
  }
}

function activityEntryFor(projectDir: string, cardId: string): ActivityEntry {
  const key = activityKey(projectDir, cardId);
  let entry = activityEntries.get(key);
  if (!entry) {
    const created: ActivityEntry = {
      activity: EMPTY_ACTIVITY,
      firstPage: EMPTY_ACTIVITY,
      olderActivity: EMPTY_ACTIVITY,
      total: 0,
      revision: null,
      status: "loading",
      error: null,
      loadingOlder: false,
      view: {
        activity: EMPTY_ACTIVITY,
        total: 0,
        status: "loading",
        hasMore: false,
        loadingOlder: false,
        loadOlder: () => {},
      },
      loadId: 0,
      loadOlder: () => {
        const oldest = created.activity[0];
        if (!oldest || created.loadingOlder || !activityHasMore(created)) return;
        void fetchActivity(key, projectDir, cardId, oldest.id);
      },
    };
    entry = created;
    activityEntries.set(key, entry);
  }
  return entry;
}

/**
 * One card's activity, oldest first. Loaded when the card is first shown and
 * refetched whenever the board revision moves (which is how the agent's move or
 * another tab's edit reaches this one); `loadOlder` pages backwards on demand.
 * `null` card reads as empty.
 */
export function useKanbanCardActivity(projectDir: string | null, cardId: string | null): KanbanActivityView {
  const revision = useKanbanBoardRevision(projectDir);
  const key = projectDir && cardId ? activityKey(projectDir, cardId) : null;
  const getSnapshot = useCallback(
    () => (key ? activityEntries.get(key)?.view : undefined) ?? EMPTY_ACTIVITY_VIEW,
    [key],
  );
  const view = useSyncExternalStore(subscribeActivity, getSnapshot, () => EMPTY_ACTIVITY_VIEW);
  useEffect(() => {
    if (!projectDir || !cardId) return;
    const entry = activityEntryFor(projectDir, cardId);
    if (entry.status === "ready" && entry.revision === revision) return;
    void fetchActivity(activityKey(projectDir, cardId), projectDir, cardId, null);
  }, [projectDir, cardId, revision]);
  return view;
}

const EMPTY_ACTIVITY_VIEW: KanbanActivityView = {
  activity: EMPTY_ACTIVITY,
  total: 0,
  status: "ready",
  hasMore: false,
  loadingOlder: false,
  loadOlder: () => {},
};
