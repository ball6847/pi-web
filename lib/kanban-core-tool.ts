import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { KanbanCoreConfig } from "./kanban-core-config";
import {
  createKanbanCoreClient,
  type KanbanCoreActivityLine,
  type KanbanCoreCard,
  type KanbanCoreCardMutation,
  type KanbanCoreCardSummary,
  type KanbanCoreComment,
  type KanbanCoreCommentRequest,
  type KanbanCoreCommentResult,
  type KanbanCoreCreateCardRequest,
  type KanbanCoreFailure,
  type KanbanCoreLane,
  type KanbanCoreLaneCount,
  type KanbanCoreLaneOverview,
  type KanbanCoreUpdateCardRequest,
} from "./kanban-core-client";
import { createKanbanCoreProjectResolver, type KanbanCoreProjectResolver } from "./kanban-core-project";
import {
  parseKanbanToolRequest,
  type KanbanActivityLineData,
  type KanbanCardSummaryData,
  type KanbanLaneOverviewData,
  type KanbanToolActor,
  type KanbanToolFailure,
  type KanbanToolResult,
} from "./kanban-tool-domain";
import type { KanbanCard, KanbanComment, KanbanLane } from "./kanban-types";
import { resolveProject } from "./worktree";

type GitRunner = (cwd: string, args: string[]) => Promise<string>;
type CardData = { [K in keyof KanbanCard]: KanbanCard[K] } & { key: string };
type FailureCode = KanbanToolFailure["code"];

const CANCELLED_ERROR = "Kanban call cancelled before writing. Read the board before retrying a creation.";

export interface KanbanCoreToolDeps {
  config: KanbanCoreConfig;
  client?: ReturnType<typeof createKanbanCoreClient>;
  resolver?: KanbanCoreProjectResolver;
  deviceId?: string;
  runGit?: GitRunner;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redact(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join("[redacted]") : text;
}

function toolFailure(code: FailureCode, error: string, apiKey: string): KanbanToolFailure {
  return { ok: false, code, error: redact(error, apiKey) };
}

function mapFailureCode(code: string): FailureCode {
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

function mapCoreFailure(failure: KanbanCoreFailure, apiKey: string): KanbanToolFailure {
  return toolFailure(mapFailureCode(failure.code), failure.error, apiKey);
}

async function resolveDeviceId(deps: KanbanCoreToolDeps): Promise<{ ok: true; deviceId: string } | KanbanToolFailure> {
  if (deps.deviceId !== undefined) {
    const deviceId = deps.deviceId.trim();
    if (!deviceId) return toolFailure("internal", "kanban-core deviceId is blank.", deps.config.apiKey);
    return { ok: true, deviceId };
  }
  try {
    const agentDir = getAgentDir();
    const settingsManager = SettingsManager.create(agentDir, agentDir);
    const deviceId = settingsManager.getOrCreateDeviceId().trim();
    await settingsManager.flush();
    if (!deviceId) return toolFailure("internal", "The pi install device id is blank.", deps.config.apiKey);
    return { ok: true, deviceId };
  } catch (error) {
    return toolFailure("internal", `Could not read the pi install device id: ${errorMessage(error)}`, deps.config.apiKey);
  }
}

function cardData(card: KanbanCoreCard): CardData {
  return {
    id: card.id,
    number: card.number,
    key: card.key,
    title: card.title,
    description: card.description,
    laneId: card.laneId,
    sessionId: card.sessionId,
    sessionTitle: card.sessionTitle,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

function laneData(lane: KanbanCoreLane): KanbanLane {
  return {
    id: lane.id,
    name: lane.name,
    description: lane.description,
    ...(lane.instructions === undefined ? {} : { instructions: lane.instructions }),
    ...(lane.fixed === undefined ? {} : { fixed: lane.fixed }),
  };
}

function laneOverviewData(lane: KanbanCoreLaneOverview): KanbanLaneOverviewData {
  return {
    id: lane.id,
    name: lane.name,
    description: lane.description,
    ...(lane.fixed === undefined ? {} : { fixed: lane.fixed }),
    cardCount: lane.cardCount,
  };
}

function laneCountData(lane: KanbanCoreLaneCount): { id: string; name: string; cardCount: number } {
  return { id: lane.id, name: lane.name, cardCount: lane.cardCount };
}

function commentData(comment: KanbanCoreComment): KanbanComment {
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

function activityLineData(line: KanbanCoreActivityLine): KanbanActivityLineData {
  return {
    kind: line.kind,
    at: line.at,
    ...(line.from === undefined ? {} : { from: line.from }),
    ...(line.to === undefined ? {} : { to: line.to }),
    ...(line.actor === undefined ? {} : { actor: line.actor }),
  };
}

function summaryData(card: KanbanCoreCardSummary): KanbanCardSummaryData {
  return {
    id: card.id,
    key: card.key,
    title: card.title,
    laneId: card.laneId,
    ...(card.linked === true ? { linked: true as const } : {}),
    excerpt: card.excerpt,
  };
}

function writeIdentity(deviceId: string, actor: KanbanToolActor) {
  const sessionTitle = actor.sessionTitle ?? undefined;
  return {
    deviceId,
    sessionId: actor.sessionId,
    ...(sessionTitle !== undefined && sessionTitle.trim() ? { sessionTitle } : {}),
  };
}

function delegatedFrom(actor: KanbanToolActor): string | undefined {
  const value = actor.delegatedFrom;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function mutationResult(
  action: "create" | "update",
  projectDir: string,
  data: KanbanCoreCardMutation,
): KanbanToolResult {
  return {
    ok: true,
    action,
    projectDir,
    card: cardData(data.card),
    lane: laneData(data.lane),
    nextLaneId: data.nextLaneId,
    currentCardId: data.currentCardId,
    revision: data.revision,
  };
}

function commentResult(
  projectDir: string,
  data: KanbanCoreCommentResult,
): KanbanToolResult {
  return {
    ok: true,
    action: "comment",
    projectDir,
    comment: commentData(data.comment),
    card: cardData(data.card),
    lane: laneData(data.lane),
    nextLaneId: data.nextLaneId,
    currentCardId: data.currentCardId,
    revision: data.revision,
  };
}

export async function executeKanbanCoreToolRequest(
  cwd: string,
  actor: KanbanToolActor,
  input: unknown,
  deps: KanbanCoreToolDeps,
  signal?: AbortSignal,
): Promise<KanbanToolResult> {
  const parsed = parseKanbanToolRequest(input);
  if (!parsed.ok) return parsed;
  const { request } = parsed;
  const { config } = deps;
  if (signal?.aborted) return toolFailure("refused", CANCELLED_ERROR, config.apiKey);
  try {
    const client = deps.client ?? createKanbanCoreClient(config);
    const resolver = deps.resolver ?? createKanbanCoreProjectResolver(client, deps.runGit ? { runGit: deps.runGit } : {});
    const device = await resolveDeviceId(deps);
    if (!device.ok) return device;
    const targetCwd = request.cwd ?? cwd;
    const create = request.action === "create" || request.action === "update" || request.action === "comment";
    const board = await resolver.boardForCwd(targetCwd, { create });
    if (!board.ok) return mapCoreFailure(board, config.apiKey);
    const boardId = board.data.boardId;
    const projectDir = (await resolveProject(targetCwd)).projectRoot;
    const readIdentity = { deviceId: device.deviceId, sessionId: actor.sessionId };

    if (request.action === "read") {
      if (request.cardId === undefined) {
        const result = await client.getBoard(boardId, readIdentity);
        if (!result.ok) return mapCoreFailure(result, config.apiKey);
        const overview = result.data;
        return {
          ok: true,
          action: "read",
          projectDir,
          cardPrefix: overview.cardPrefix,
          lanes: overview.lanes.map(laneOverviewData),
          totalCards: overview.totalCards,
          currentCard: overview.currentCard === null ? null : cardData(overview.currentCard),
          revision: overview.revision,
        };
      }
      const result = await client.getCard(boardId, request.cardId, readIdentity);
      if (!result.ok) return mapCoreFailure(result, config.apiKey);
      const read = result.data;
      return {
        ok: true,
        action: "read",
        projectDir,
        card: cardData(read.card),
        lane: laneData(read.lane),
        nextLaneId: read.nextLaneId,
        currentCardId: read.currentCardId,
        revision: read.revision,
        comments: read.comments.map(commentData),
        commentCount: read.commentCount,
        activity: read.activity.map(activityLineData),
        activityTotal: read.activityTotal,
      };
    }

    if (request.action === "search") {
      const result = await client.searchCards(boardId, {
        ...(request.query === undefined ? {} : { query: request.query }),
        ...(request.laneId === undefined ? {} : { laneId: request.laneId }),
        ...(request.limit === undefined ? {} : { limit: request.limit }),
      }, readIdentity);
      if (!result.ok) return mapCoreFailure(result, config.apiKey);
      const search = result.data;
      return {
        ok: true,
        action: "search",
        projectDir,
        lanes: search.lanes.map(laneCountData),
        cards: search.cards.map(summaryData),
        matched: search.matched,
        total: search.total,
        hasMore: search.hasMore,
        ...(search.hint === undefined ? {} : { hint: search.hint }),
        currentCardId: search.currentCardId,
        revision: search.revision,
      };
    }

    if (request.action === "create") {
      const body: KanbanCoreCreateCardRequest = {
        title: request.title,
        ...(request.description === undefined ? {} : { description: request.description }),
        ...(request.laneId === undefined ? {} : { laneId: request.laneId }),
        ...writeIdentity(device.deviceId, actor),
      };
      const result = await client.createCard(boardId, body);
      if (!result.ok) return mapCoreFailure(result, config.apiKey);
      return mutationResult("create", projectDir, result.data);
    }

    if (request.action === "update") {
      const delegated = delegatedFrom(actor);
      const body: KanbanCoreUpdateCardRequest = {
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.description === undefined ? {} : { description: request.description }),
        ...(request.laneId === undefined ? {} : { laneId: request.laneId }),
        ...writeIdentity(device.deviceId, actor),
        ...(delegated === undefined ? {} : { delegatedFromSessionId: delegated }),
      };
      const result = request.cardId === undefined
        ? await client.updateCurrentCard(boardId, body)
        : await client.updateCard(boardId, request.cardId, body);
      if (!result.ok) return mapCoreFailure(result, config.apiKey);
      return mutationResult("update", projectDir, result.data);
    }

    const body: KanbanCoreCommentRequest = {
      body: request.body,
      ...writeIdentity(device.deviceId, actor),
    };
    const result = request.cardId === undefined
      ? await client.commentOnCurrentCard(boardId, body)
      : await client.commentOnCard(boardId, request.cardId, body);
    if (!result.ok) return mapCoreFailure(result, config.apiKey);
    return commentResult(projectDir, result.data);
  } catch (error) {
    return toolFailure("internal", errorMessage(error), config.apiKey);
  }
}
