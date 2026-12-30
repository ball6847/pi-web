import { readKanbanCoreConfig, type KanbanCoreConfig } from "./kanban-core-config";
import {
  createKanbanCoreClient,
  type KanbanCoreActivityLine,
  type KanbanCoreBoardOverview,
  type KanbanCoreCard,
  type KanbanCoreCardSummary,
  type KanbanCoreComment,
  type KanbanCoreFailure,
  type KanbanCoreLaneOverview,
  type KanbanCoreSearchResult,
} from "./kanban-core-client";
import { resolveKanbanCoreDeviceId } from "./kanban-core-device";
import { createKanbanCoreProjectResolver, type KanbanCoreProjectResolver } from "./kanban-core-project";
import type { KanbanActivity, KanbanBoard, KanbanCard, KanbanComment, KanbanLane } from "./kanban-types";
import { defaultCardPrefix, defaultLanes } from "./kanban-types";
import type { KanbanBoardResult, KanbanFailure, KanbanFailureCode } from "./kanban-store";
import { resolveProject } from "./worktree";

type GitRunner = (cwd: string, args: string[]) => Promise<string>;
type KanbanCoreClient = ReturnType<typeof createKanbanCoreClient>;
type BoardFailureCode = KanbanFailureCode | "invalid-request";

const SEARCH_LIMIT = 50;
const NOT_CONFIGURED_ERROR = "kanban-core is not configured: KANBAN_CORE_API_KEY is missing";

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
  let client: KanbanCoreClient;
  if (deps.client) {
    client = deps.client;
  } else if (config) {
    client = createKanbanCoreClient(config);
  } else {
    return { ok: false, code: "internal", error: NOT_CONFIGURED_ERROR };
  }
  const resolver = deps.resolver ?? createKanbanCoreProjectResolver(client, deps.runGit ? { runGit: deps.runGit } : {});
  return { ok: true, runtime: { apiKey: config?.apiKey ?? "", client, resolver } };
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
  return {
    id: lane.id,
    name: lane.name,
    description: lane.description,
    ...(lane.fixed === undefined ? {} : { fixed: lane.fixed }),
  };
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
    description: card.excerpt,
    laneId: card.laneId,
    sessionId: null,
    sessionTitle: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function cardFromCore(card: KanbanCoreCard): KanbanCard {
  return {
    id: card.id,
    number: card.number,
    title: card.title,
    description: card.description,
    laneId: card.laneId,
    sessionId: card.sessionId,
    sessionTitle: card.sessionTitle,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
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
  };
}

function activityFromCore(line: KanbanCoreActivityLine, index: number, cardId: string): KanbanActivity {
  return {
    id: String(index),
    cardId,
    kind: line.kind,
    from: line.from ?? null,
    to: line.to ?? null,
    actorSessionId: null,
    actorSessionTitle: line.actor ?? null,
    createdAt: line.at,
  };
}

function nextCardNumber(cards: KanbanCard[]): number {
  if (cards.length === 0) return 1;
  return Math.max(...cards.map((card) => card.number)) + 1;
}

function assembleBoard(
  projectDir: string,
  overview: KanbanCoreBoardOverview,
  search: KanbanCoreSearchResult,
): KanbanBoardResult {
  const cards = search.cards.map(cardFromSummary);
  return {
    ok: true,
    board: {
      projectDir,
      lanes: overview.lanes.map(laneFromOverview),
      cards,
      cardPrefix: overview.cardPrefix,
      nextCardNumber: nextCardNumber(cards),
      cardPrefixAliases: [],
    },
    revision: overview.revision,
  };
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
        return { ok: true, board: emptyBoard(projectDir), revision: 0 };
      }
      return failureFromCore(resolved, runtime.apiKey);
    }
    const boardId = resolved.data.boardId;
    const overview = await runtime.client.getBoard(boardId);
    if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
    const search = await runtime.client.searchCards(boardId, { limit: SEARCH_LIMIT });
    if (!search.ok) return failureFromCore(search, runtime.apiKey);
    const projectDir = (await resolveProject(cwd)).projectRoot;
    return assembleBoard(projectDir, overview.data, search.data);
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
    return {
      ok: true,
      board: {
        projectDir,
        lanes: overview.data.lanes.map(laneFromOverview),
        cards: current === null ? [] : [current],
        cardPrefix: overview.data.cardPrefix,
        nextCardNumber: current === null ? 1 : current.number + 1,
        cardPrefixAliases: [],
      },
      revision: overview.data.revision,
    };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export async function readKanbanCoreCardComments(
  cwd: string,
  cardId: string,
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
    const read = await runtime.client.getCard(resolved.data.boardId, cardId);
    if (!read.ok) return failureFromCore(read, runtime.apiKey);
    return {
      ok: true,
      comments: read.data.comments.map(commentFromCore),
      total: read.data.commentCount,
      revision: read.data.revision,
    };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export async function readKanbanCoreCardActivity(
  cwd: string,
  cardId: string,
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
    const read = await runtime.client.getCard(resolved.data.boardId, cardId);
    if (!read.ok) return failureFromCore(read, runtime.apiKey);
    return {
      ok: true,
      activity: read.data.activity.map((line, index) => activityFromCore(line, index, read.data.card.id)),
      total: read.data.activityTotal,
      revision: read.data.revision,
    };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}
