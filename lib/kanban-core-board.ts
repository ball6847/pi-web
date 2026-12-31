import { missingKanbanCoreConfigFailure, readKanbanCoreConfig, type KanbanCoreConfig } from "./kanban-core-config";
import {
  createKanbanCoreClient,
  type KanbanCoreActivityLine,
  type KanbanCoreAttachment,
  type KanbanCoreBoardOverview,
  type KanbanCoreCard,
  type KanbanCoreCardSummary,
  type KanbanCoreComment,
  type KanbanCoreFailure,
  type KanbanCoreLaneOverview,
} from "./kanban-core-client";
import { resolveKanbanCoreDeviceId } from "./kanban-core-device";
import {
  createKanbanCoreProjectResolver,
  type KanbanCoreBoardResolution,
  type KanbanCoreProjectResolver,
} from "./kanban-core-project";
import type { KanbanActivity, KanbanAttachment, KanbanBoard, KanbanBoardNotice, KanbanBoardResult, KanbanBoardSource, KanbanCard, KanbanComment, KanbanFailure, KanbanFailureCode, KanbanLane } from "./kanban-types";
import { defaultCardPrefix, defaultLanes } from "./kanban-types";
import { resolveProject } from "./worktree";

type GitRunner = (cwd: string, args: string[]) => Promise<string>;
type KanbanCoreClient = ReturnType<typeof createKanbanCoreClient>;
type BoardFailureCode = KanbanFailureCode | "invalid-request";

const SEARCH_LIMIT = 50;
const MAX_BOARD_CARD_PAGES = 400;
const MAX_BOARD_CARDS = 20_000;
const MAX_BOARD_SNAPSHOT_ATTEMPTS = 3;

export interface KanbanCoreBoardDeps {
  config?: KanbanCoreConfig;
  client?: KanbanCoreClient;
  resolver?: KanbanCoreProjectResolver;
  runGit?: GitRunner;
}

interface BoardRuntime {
  apiKey: string;
  client: KanbanCoreClient;
  resolver: KanbanCoreProjectResolver;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redact(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join("[redacted]") : text;
}

function mapFailureCode(code: string): BoardFailureCode {
  switch (code) {
    case "invalid-request":
    case "session-missing":
    case "refused":
    case "locked":
    case "internal":
      return code;
    default:
      return "refused";
  }
}

function failureFromCore(failure: KanbanCoreFailure, apiKey: string): KanbanFailure {
  return {
    ok: false,
    code: mapFailureCode(failure.code) as KanbanFailureCode,
    error: redact(failure.error, apiKey),
  };
}

function internalFailure(error: unknown, apiKey: string): KanbanFailure {
  return { ok: false, code: "internal", error: redact(errorMessage(error), apiKey) };
}

function createRuntime(deps: KanbanCoreBoardDeps): { ok: true; runtime: BoardRuntime } | KanbanFailure {
  const config = deps.config ?? readKanbanCoreConfig();
  if (!config) return missingKanbanCoreConfigFailure();
  const client = deps.client ?? createKanbanCoreClient(config);
  const resolver = deps.resolver ?? createKanbanCoreProjectResolver(client, deps.runGit ? { runGit: deps.runGit } : {});
  return { ok: true, runtime: { apiKey: config.apiKey, client, resolver } };
}

function emptyBoard(projectDir: string): KanbanBoard {
  return {
    projectDir,
    lanes: defaultLanes(),
    cards: [],
    cardPrefix: defaultCardPrefix(projectDir),
    nextCardNumber: 1,
  };
}

function laneFromOverview(lane: KanbanCoreLaneOverview): KanbanLane {
  const instructions = typeof lane.instructions === "string" ? lane.instructions.trim() : "";
  return {
    id: lane.id,
    name: lane.name,
    description: lane.description,
    ...(instructions ? { instructions: lane.instructions } : {}),
    ...(lane.fixed === undefined ? {} : { fixed: lane.fixed }),
  };
}

function noticeFromOverview(overview: Pick<KanbanCoreBoardOverview, "noticeTemplate" | "noticeReminderTurns">): KanbanBoardNotice | undefined {
  const template = typeof overview.noticeTemplate === "string" ? overview.noticeTemplate : "";
  const reminderTurns = typeof overview.noticeReminderTurns === "number" ? overview.noticeReminderTurns : 0;
  if (!template.trim() && reminderTurns === 0) return undefined;
  return { template, reminderTurns };
}

function cardNumberFromKey(key: string): number {
  const dash = key.lastIndexOf("-");
  if (dash === -1) return 0;
  const suffix = key.slice(dash + 1);
  if (!/^\d+$/.test(suffix)) return 0;
  const number = Number(suffix);
  return Number.isSafeInteger(number) ? number : 0;
}

function cardFromSummary(card: KanbanCoreCardSummary): KanbanCard {
  return {
    id: card.id,
    number: cardNumberFromKey(card.key),
    title: card.title,
    description: card.description,
    laneId: card.laneId,
    position: card.position,
    sessionId: card.sessionId,
    sessionTitle: card.sessionTitle,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

function cardFromCore(card: KanbanCoreCard): KanbanCard {
  return {
    id: card.id,
    number: card.number,
    title: card.title,
    description: card.description,
    laneId: card.laneId,
    position: card.position,
    sessionId: card.sessionId,
    sessionTitle: card.sessionTitle,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

function attachmentFromCore(attachment: KanbanCoreAttachment): KanbanAttachment {
  return {
    id: attachment.id,
    boardId: attachment.boardId,
    contentType: attachment.contentType,
    size: attachment.size,
    url: attachment.url,
  };
}

function commentFromCore(comment: KanbanCoreComment): KanbanComment {
  return {
    id: comment.id,
    cardId: comment.cardId,
    author: comment.author,
    sessionId: comment.sessionId,
    sessionTitle: comment.sessionTitle,
    body: comment.body,
    createdAt: comment.createdAt,
    attachments: Array.isArray(comment.attachments)
      ? comment.attachments.map(attachmentFromCore)
      : [],
  };
}

function activityFromCore(line: KanbanCoreActivityLine, cardId: string): KanbanActivity {
  return {
    id: line.id,
    cardId,
    kind: line.kind,
    from: line.from ?? null,
    to: line.to ?? null,
    actorSessionId: null,
    actorSessionTitle: line.actor ?? null,
    createdAt: line.at,
  };
}

function orderCardsByLanePosition(cards: KanbanCard[], lanes: KanbanCoreLaneOverview[]): KanbanCard[] {
  const laneOrder = new Map(lanes.map((lane, index) => [lane.id, index]));
  return cards
    .map((card, index) => ({ card, index }))
    .sort((left, right) => {
      const leftLane = laneOrder.get(left.card.laneId) ?? lanes.length;
      const rightLane = laneOrder.get(right.card.laneId) ?? lanes.length;
      if (leftLane !== rightLane) return leftLane - rightLane;
      const positionDiff = (left.card.position ?? 0) - (right.card.position ?? 0);
      if (positionDiff !== 0) return positionDiff;
      return left.index - right.index;
    })
    .map((entry) => entry.card);
}

function nextCardNumber(cards: KanbanCard[]): number {
  if (cards.length === 0) return 1;
  return Math.max(...cards.map((card) => card.number)) + 1;
}

function boardSourceFromResolution(resolved: KanbanCoreBoardResolution, cardPrefix: string): KanbanBoardSource {
  if (resolved.source === "bound") {
    return { mode: "bound", boardId: resolved.boardId, cardPrefix, remoteUrl: null };
  }
  return { mode: "auto", boardId: resolved.boardId, cardPrefix, remoteUrl: resolved.remoteUrl };
}

function emptyBoardSource(): KanbanBoardSource {
  return { mode: "none", remoteUrl: null };
}

function assembleBoard(
  projectDir: string,
  overview: KanbanCoreBoardOverview,
  cards: KanbanCard[],
  boardSource: KanbanBoardSource,
): KanbanBoardResult {
  const notice = noticeFromOverview(overview);
  return {
    ok: true,
    board: {
      projectDir,
      lanes: overview.lanes.map(laneFromOverview),
      cards,
      cardPrefix: overview.cardPrefix,
      nextCardNumber: nextCardNumber(cards),
      cardPrefixAliases: [],
      ...(notice ? { notice } : {}),
    },
    revision: overview.revision,
    boardSource,
  };
}

type BoardPagesResult =
  | { ok: true; cards: KanbanCard[] }
  | { ok: false; kind: "revision-changed"; revision: number }
  | { ok: false; kind: "failure"; failure: KanbanFailure };

function cardPagingLimitFailure(): KanbanFailure {
  return {
    ok: false,
    code: "refused",
    error: `Board card paging exceeded the safety cap (${MAX_BOARD_CARD_PAGES} pages / ${MAX_BOARD_CARDS} cards); refusing to read an unbounded board.`,
  };
}

function changingBoardFailure(expectedRevision: number, actualRevision: number): KanbanFailure {
  return {
    ok: false,
    code: "refused",
    error: `Board changed while its cards were being read (revision ${expectedRevision} became ${actualRevision} after ${MAX_BOARD_SNAPSHOT_ATTEMPTS} attempts); retry when the current write finishes.`,
  };
}

async function readCardPages(
  runtime: BoardRuntime,
  boardId: string,
  expectedRevision: number,
): Promise<BoardPagesResult> {
  const cards: KanbanCard[] = [];
  const seenCursors = new Set<string>();
  let afterCardId: string | undefined;
  let pages = 0;
  for (;;) {
    if (pages >= MAX_BOARD_CARD_PAGES) {
      return { ok: false, kind: "failure", failure: cardPagingLimitFailure() };
    }
    pages += 1;
    const search = await runtime.client.searchCards(
      boardId,
      afterCardId === undefined ? { limit: SEARCH_LIMIT } : { limit: SEARCH_LIMIT, afterCardId },
    );
    if (!search.ok) return { ok: false, kind: "failure", failure: failureFromCore(search, runtime.apiKey) };
    if (search.data.revision !== expectedRevision) {
      return { ok: false, kind: "revision-changed", revision: search.data.revision };
    }
    cards.push(...search.data.cards.map(cardFromSummary));
    if (cards.length > MAX_BOARD_CARDS) {
      return { ok: false, kind: "failure", failure: cardPagingLimitFailure() };
    }
    const nextCursor = search.data.nextCursor;
    if (typeof nextCursor !== "string" || nextCursor.trim() === "") break;
    if (seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    afterCardId = nextCursor;
  }
  return { ok: true, cards };
}

async function readBoardSnapshot(
  runtime: BoardRuntime,
  boardId: string,
): Promise<{ ok: true; overview: KanbanCoreBoardOverview; cards: KanbanCard[] } | KanbanFailure> {
  let expectedRevision = 0;
  let changedRevision = 0;
  for (let attempt = 1; attempt <= MAX_BOARD_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const overview = await runtime.client.getBoard(boardId);
    if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
    expectedRevision = overview.data.revision;
    const pages = await readCardPages(runtime, boardId, expectedRevision);
    if (pages.ok) {
      const cards = orderCardsByLanePosition(pages.cards, overview.data.lanes);
      return { ok: true, overview: overview.data, cards };
    }
    if (pages.kind === "failure") return pages.failure;
    changedRevision = pages.revision;
  }
  return changingBoardFailure(expectedRevision, changedRevision);
}

export async function readKanbanCoreBoard(
  cwd: string,
  options: { creating: boolean },
  deps: KanbanCoreBoardDeps = {},
): Promise<KanbanBoardResult> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: options.creating });
    if (!resolved.ok) {
      if (resolved.code === "board-not-found" && !options.creating) {
        const projectDir = (await resolveProject(cwd)).projectRoot;
        return { ok: true, board: emptyBoard(projectDir), revision: 0, boardSource: emptyBoardSource() };
      }
      const failure = failureFromCore(resolved, runtime.apiKey);
      return resolved.source === "none" ? { ...failure, boardSource: emptyBoardSource() } : failure;
    }
    const snapshot = await readBoardSnapshot(runtime, resolved.data.boardId);
    if (!snapshot.ok) return snapshot;
    const projectDir = (await resolveProject(cwd)).projectRoot;
    return assembleBoard(
      projectDir,
      snapshot.overview,
      snapshot.cards,
      boardSourceFromResolution(resolved.data, snapshot.overview.cardPrefix),
    );
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export async function readKanbanCoreRevision(
  cwd: string,
  deps: KanbanCoreBoardDeps = {},
): Promise<{ ok: true; revision: number } | KanbanFailure> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: false });
    if (!resolved.ok) {
      if (resolved.code === "board-not-found") return { ok: true, revision: 0 };
      return failureFromCore(resolved, runtime.apiKey);
    }
    const overview = await runtime.client.getBoard(resolved.data.boardId);
    if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
    return { ok: true, revision: overview.data.revision };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export interface KanbanCoreNoticeActor {
  sessionId: string;
  deviceId?: string;
  /** The session that delegated this child's work, resolved by the caller. */
  delegatedFrom?: string | null;
}

export async function readKanbanCoreNoticeBoard(
  cwd: string,
  actor: KanbanCoreNoticeActor,
  deps: KanbanCoreBoardDeps = {},
): Promise<KanbanBoardResult> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: false });
    if (!resolved.ok) {
      if (resolved.code === "board-not-found") {
        const projectDir = (await resolveProject(cwd)).projectRoot;
        return { ok: true, board: emptyBoard(projectDir), revision: 0 };
      }
      return failureFromCore(resolved, runtime.apiKey);
    }
    const device = await resolveKanbanCoreDeviceId(actor.deviceId);
    if (!device.ok) return internalFailure(new Error(device.error), runtime.apiKey);
    const overview = await runtime.client.getBoard(resolved.data.boardId, {
      deviceId: device.deviceId,
      sessionId: actor.sessionId,
    });
    if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
    const projectDir = (await resolveProject(cwd)).projectRoot;
    const current = overview.data.currentCard === null ? null : cardFromCore(overview.data.currentCard);
    const cards: KanbanCard[] = current === null ? [] : [current];
    const delegatedFrom = actor.delegatedFrom?.trim() ?? "";
    if (delegatedFrom !== "") {
      const delegated = await runtime.client.searchCards(resolved.data.boardId, { sessionId: delegatedFrom, limit: 1 });
      if (!delegated.ok) return failureFromCore(delegated, runtime.apiKey);
      const card = delegated.data.cards[0];
      if (card && !cards.some((entry) => entry.id === card.id)) cards.push(cardFromSummary(card));
    }
    const notice = noticeFromOverview(overview.data);
    return {
      ok: true,
      board: {
        projectDir,
        lanes: overview.data.lanes.map(laneFromOverview),
        cards,
        cardPrefix: overview.data.cardPrefix,
        nextCardNumber: nextCardNumber(cards),
        cardPrefixAliases: [],
        ...(notice ? { notice } : {}),
      },
      revision: overview.data.revision,
    };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export interface KanbanCoreCardPageParams {
  limit?: number;
  before?: string;
}

export async function readKanbanCoreCardComments(
  cwd: string,
  cardId: string,
  params: KanbanCoreCardPageParams = {},
  deps: KanbanCoreBoardDeps = {},
): Promise<{ ok: true; comments: KanbanComment[]; total: number; revision: number } | KanbanFailure> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: false });
    if (!resolved.ok) {
      if (resolved.code === "board-not-found") return { ok: true, comments: [], total: 0, revision: 0 };
      return failureFromCore(resolved, runtime.apiKey);
    }
    const page = await runtime.client.listCardComments(resolved.data.boardId, cardId, params);
    if (!page.ok) return failureFromCore(page, runtime.apiKey);
    return {
      ok: true,
      comments: page.data.comments.map(commentFromCore),
      total: page.data.total,
      revision: page.data.revision,
    };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export async function readKanbanCoreCardActivity(
  cwd: string,
  cardId: string,
  params: KanbanCoreCardPageParams = {},
  deps: KanbanCoreBoardDeps = {},
): Promise<{ ok: true; activity: KanbanActivity[]; total: number; revision: number } | KanbanFailure> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: false });
    if (!resolved.ok) {
      if (resolved.code === "board-not-found") return { ok: true, activity: [], total: 0, revision: 0 };
      return failureFromCore(resolved, runtime.apiKey);
    }
    const page = await runtime.client.listCardActivity(resolved.data.boardId, cardId, params);
    if (!page.ok) return failureFromCore(page, runtime.apiKey);
    return {
      ok: true,
      activity: page.data.activity.map((line) => activityFromCore(line, page.data.cardId)),
      total: page.data.total,
      revision: page.data.revision,
    };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}
