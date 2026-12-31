import { missingKanbanCoreConfigFailure, readKanbanCoreConfig, type KanbanCoreConfig } from "./kanban-core-config";
import { resolveKanbanCoreDeviceId } from "./kanban-core-device";
import {
  createKanbanCoreClient,
  type KanbanCoreAttachment,
  type KanbanCoreBoardSettingsRequest,
  type KanbanCoreCreateCardRequest,
  type KanbanCoreCreateLaneRequest,
  type KanbanCoreFailure,
  type KanbanCoreLinkCardRequest,
  type KanbanCoreUpdateCardRequest,
  type KanbanCoreUpdateLaneRequest,
} from "./kanban-core-client";
import { createKanbanCoreProjectResolver, type KanbanCoreProjectResolver } from "./kanban-core-project";
import { readKanbanCoreBoard } from "./kanban-core-board";
import type { KanbanSessionCardPick } from "./kanban-shared";
import type { KanbanBoardResult, KanbanFailure, KanbanFailureCode, KanbanRequest } from "./kanban-types";

type GitRunner = (cwd: string, args: string[]) => Promise<string>;
type KanbanCoreClient = ReturnType<typeof createKanbanCoreClient>;
type BoardFailureCode = KanbanFailureCode | "invalid-request";

const ADVANCE_REFUSED_ERROR = "The board's rules refuse \"advance-card\" here";
const MOVE_LANE_REFUSED_ERROR = "The board's rules refuse \"move-lane\" here";
const CREATE_FOR_SESSION_REFUSED_ERROR = "The board's rules refuse \"create-card-for-session\" here";
const ATTACH_REFUSED_ERROR = "That card cannot be attached to this session. Pick a card this session may own, in a work lane.";

const UNSUPPORTED_ACTIONS: ReadonlySet<KanbanRequest["action"]> = new Set<KanbanRequest["action"]>();

export interface KanbanCoreMutationDeps {
  config?: KanbanCoreConfig;
  client?: KanbanCoreClient;
  resolver?: KanbanCoreProjectResolver;
  deviceId?: string;
  runGit?: GitRunner;
}

interface MutationRuntime {
  apiKey: string;
  config: KanbanCoreConfig;
  client: KanbanCoreClient;
  resolver: KanbanCoreProjectResolver;
}

type CoreWriteResult = { ok: true; createdCardId?: string } | KanbanFailure;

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

function mutationFailure(code: KanbanFailureCode, error: string, apiKey: string): KanbanFailure {
  return { ok: false, code, error: redact(error, apiKey) };
}

function internalFailure(error: unknown, apiKey: string): KanbanFailure {
  return { ok: false, code: "internal", error: redact(errorMessage(error), apiKey) };
}

function createRuntime(deps: KanbanCoreMutationDeps): { ok: true; runtime: MutationRuntime } | KanbanFailure {
  const config = deps.config ?? readKanbanCoreConfig();
  if (!config) return missingKanbanCoreConfigFailure();
  const client = deps.client ?? createKanbanCoreClient(config);
  const resolver = deps.resolver ?? createKanbanCoreProjectResolver(client, deps.runGit ? { runGit: deps.runGit } : {});
  return { ok: true, runtime: { apiKey: config.apiKey, config, client, resolver } };
}

async function resolveDeviceId(
  deps: KanbanCoreMutationDeps,
  apiKey: string,
): Promise<{ ok: true; deviceId: string } | KanbanFailure> {
  const resolved = await resolveKanbanCoreDeviceId(deps.deviceId);
  if (!resolved.ok) return mutationFailure("internal", resolved.error, apiKey);
  return resolved;
}

function unsupportedFailure(action: string): KanbanFailure {
  return { ok: false, code: "refused", error: `${action} is not available with kanban-core yet` };
}

function isUnsupportedAction(action: KanbanRequest): boolean {
  return UNSUPPORTED_ACTIONS.has(action.action);
}

async function attachSessionCard(
  runtime: MutationRuntime,
  boardId: string,
  actor: { sessionId: string; sessionTitle: string },
  pick: KanbanSessionCardPick,
  deviceId: string,
  refusalError: string,
): Promise<CoreWriteResult> {
  const title = actor.sessionTitle.trim() || actor.sessionId;
  if ("cardId" in pick) {
    const read = await runtime.client.getCard(boardId, pick.cardId);
    if (!read.ok) return failureFromCore(read, runtime.apiKey);
    const card = read.data.card;
    if (card.sessionId !== null && card.sessionId !== actor.sessionId) {
      return { ok: false, code: "refused", error: "Card is already linked to a session. Unlink it before linking it again." };
    }
    if (card.sessionId === actor.sessionId && !read.data.lane.fixed) {
      return { ok: true };
    }
    if (read.data.lane.fixed) {
      const overview = await runtime.client.getBoard(boardId);
      if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
      const index = overview.data.lanes.findIndex((lane) => lane.id === card.laneId);
      const next = index >= 0 ? overview.data.lanes[index + 1] : undefined;
      if (!next) return { ok: false, code: "refused", error: refusalError };
      const moved = await runtime.client.updateCard(boardId, card.id, {
        laneId: next.id,
        deviceId,
        sessionId: actor.sessionId,
        sessionTitle: title,
      });
      return moved.ok ? { ok: true } : failureFromCore(moved, runtime.apiKey);
    }
    const linked = await runtime.client.linkCard(boardId, card.id, {
      deviceId,
      sessionId: actor.sessionId,
      sessionTitle: title,
    });
    return linked.ok ? { ok: true } : failureFromCore(linked, runtime.apiKey);
  }
  const overview = await runtime.client.getBoard(boardId, { deviceId, sessionId: actor.sessionId });
  if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
  if (overview.data.currentCard?.sessionId === actor.sessionId) return { ok: true };
  const requested = pick.laneId.trim();
  const lane = overview.data.lanes.find((entry) => entry.id === requested && !entry.fixed)
    ?? overview.data.lanes.find((entry) => !entry.fixed);
  if (!lane) return { ok: false, code: "refused", error: refusalError };
  const created = await runtime.client.createCard(boardId, {
    title,
    laneId: lane.id,
    deviceId,
    sessionId: actor.sessionId,
    sessionTitle: title,
  });
  return created.ok ? { ok: true, createdCardId: created.data.card.id } : failureFromCore(created, runtime.apiKey);
}

async function applyCoreMutation(
  runtime: MutationRuntime,
  boardId: string,
  action: KanbanRequest,
  deps: KanbanCoreMutationDeps,
): Promise<CoreWriteResult> {
  switch (action.action) {
    case "add-card": {
      const body: KanbanCoreCreateCardRequest = {
        title: action.title,
        ...(action.description === undefined ? {} : { description: action.description }),
        laneId: action.laneId,
      };
      if (action.sessionId) {
        const device = await resolveDeviceId(deps, runtime.apiKey);
        if (!device.ok) return device;
        body.sessionId = action.sessionId;
        if (action.sessionTitle !== null && action.sessionTitle !== undefined) {
          body.sessionTitle = action.sessionTitle.trim() || action.sessionId;
        }
        body.deviceId = device.deviceId;
      }
      const result = await runtime.client.createCard(boardId, body);
      return result.ok ? { ok: true, createdCardId: result.data.card.id } : failureFromCore(result, runtime.apiKey);
    }
    case "edit-card": {
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      const body: KanbanCoreUpdateCardRequest = {
        ...(action.title === undefined ? {} : { title: action.title }),
        ...(action.description === undefined ? {} : { description: action.description }),
        deviceId: device.deviceId,
      };
      const result = await runtime.client.updateCard(boardId, action.cardId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "move-card": {
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      const body: KanbanCoreUpdateCardRequest = {
        laneId: action.laneId,
        deviceId: device.deviceId,
      };
      if (action.beforeCardId !== undefined && action.beforeCardId !== null) body.beforeCardId = action.beforeCardId;
      if (action.position !== undefined) body.position = action.position;
      const result = await runtime.client.updateCard(boardId, action.cardId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "delete-card": {
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      const result = await runtime.client.deleteCard(boardId, action.cardId, { deviceId: device.deviceId });
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "advance-card": {
      const overview = await runtime.client.getBoard(boardId);
      if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
      const read = await runtime.client.getCard(boardId, action.cardId);
      if (!read.ok) return failureFromCore(read, runtime.apiKey);
      const lanes = overview.data.lanes;
      const index = lanes.findIndex((lane) => lane.id === read.data.card.laneId);
      const next = index >= 0 ? lanes[index + 1] : undefined;
      if (!next) return { ok: false, code: "refused", error: ADVANCE_REFUSED_ERROR };
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      const result = await runtime.client.updateCard(boardId, action.cardId, {
        laneId: next.id,
        deviceId: device.deviceId,
      });
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "link-session": {
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      const body: KanbanCoreLinkCardRequest = {
        deviceId: device.deviceId,
        sessionId: action.sessionId,
        sessionTitle: action.sessionTitle.trim() || action.sessionId,
      };
      const result = await runtime.client.linkCard(boardId, action.cardId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "unlink-session": {
      const result = await runtime.client.unlinkCard(boardId, action.cardId);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "create-card-for-session": {
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      return attachSessionCard(
        runtime,
        boardId,
        { sessionId: action.sessionId, sessionTitle: action.sessionTitle },
        { laneId: action.laneId ?? "" },
        device.deviceId,
        CREATE_FOR_SESSION_REFUSED_ERROR,
      );
    }
    case "add-comment": {
      const device = await resolveDeviceId(deps, runtime.apiKey);
      if (!device.ok) return device;
      const result = await runtime.client.commentOnCard(boardId, action.cardId, {
        body: action.body,
        deviceId: device.deviceId,
        ...(action.attachmentIds === undefined ? {} : { attachmentIds: action.attachmentIds }),
      });
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "delete-comment": {
      const result = await runtime.client.deleteComment(boardId, action.cardId, action.commentId);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "add-lane": {
      const body: KanbanCoreCreateLaneRequest = { name: action.name };
      if (action.description !== undefined) body.description = action.description;
      const result = await runtime.client.createLane(boardId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "rename-lane": {
      const body: KanbanCoreUpdateLaneRequest = { name: action.name };
      const result = await runtime.client.updateLane(boardId, action.laneId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "edit-lane": {
      const body: KanbanCoreUpdateLaneRequest = {
        ...(action.description === undefined ? {} : { description: action.description }),
        ...(action.instructions === undefined ? {} : { instructions: action.instructions }),
      };
      const result = await runtime.client.updateLane(boardId, action.laneId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "move-lane": {
      const overview = await runtime.client.getBoard(boardId);
      if (!overview.ok) return failureFromCore(overview, runtime.apiKey);
      const lanes = overview.data.lanes;
      const index = lanes.findIndex((lane) => lane.id === action.laneId);
      const lane = index >= 0 ? lanes[index] : undefined;
      const target = index + action.direction;
      const other = target >= 0 ? lanes[target] : undefined;
      if (index < 0 || !lane || lane.fixed || !other || other.fixed) {
        return { ok: false, code: "refused", error: MOVE_LANE_REFUSED_ERROR };
      }
      const result = await runtime.client.reorderLane(boardId, action.laneId, target);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "reorder-lane": {
      const result = await runtime.client.reorderLane(boardId, action.laneId, action.toIndex);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "delete-lane": {
      const result = await runtime.client.deleteLane(boardId, action.laneId);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "set-card-prefix": {
      const result = await runtime.client.updateBoardSettings(boardId, { cardPrefix: action.prefix });
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    case "set-notice": {
      const body: KanbanCoreBoardSettingsRequest = {
        ...(action.template === undefined ? {} : { noticeTemplate: action.template }),
        ...(action.reminderTurns === undefined ? {} : { noticeReminderTurns: action.reminderTurns }),
      };
      const result = await runtime.client.updateBoardSettings(boardId, body);
      return result.ok ? { ok: true } : failureFromCore(result, runtime.apiKey);
    }
    default:
      return unsupportedFailure((action as unknown as { action?: string }).action ?? "unknown");
  }
}

export type KanbanCoreAttachmentUploadResult =
  | { ok: true; attachment: KanbanCoreAttachment }
  | KanbanFailure;

export async function uploadKanbanCoreAttachment(
  cwd: string,
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
  deps: KanbanCoreMutationDeps = {},
): Promise<KanbanCoreAttachmentUploadResult> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: true });
    if (!resolved.ok) return failureFromCore(resolved, runtime.apiKey);
    const result = await runtime.client.uploadAttachment(resolved.data.boardId, bytes, contentType);
    if (!result.ok) return failureFromCore(result, runtime.apiKey);
    return { ok: true, attachment: result.data.attachment };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export async function applyKanbanCoreMutation(
  cwd: string,
  action: KanbanRequest,
  deps: KanbanCoreMutationDeps = {},
): Promise<KanbanBoardResult> {
  if (isUnsupportedAction(action)) return unsupportedFailure(action.action);
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = await runtime.resolver.boardForCwd(cwd, { create: true });
    if (!resolved.ok) return failureFromCore(resolved, runtime.apiKey);
    const written = await applyCoreMutation(runtime, resolved.data.boardId, action, deps);
    if (!written.ok) return written;
    const board = await readKanbanCoreBoard(cwd, { creating: false }, {
      config: runtime.config,
      client: runtime.client,
      resolver: runtime.resolver,
      ...(deps.runGit ? { runGit: deps.runGit } : {}),
    });
    if (!board.ok || !written.createdCardId) return board;
    return { ...board, createdCardId: written.createdCardId };
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}

export async function attachKanbanCoreSessionCard(
  cwd: string,
  actor: { sessionId: string; sessionTitle: string },
  pick: KanbanSessionCardPick,
  deps: KanbanCoreMutationDeps = {},
): Promise<KanbanBoardResult> {
  const runtimeResult = createRuntime(deps);
  if (!runtimeResult.ok) return runtimeResult;
  const { runtime } = runtimeResult;
  try {
    const resolved = "cardId" in pick
      ? await runtime.resolver.boardForCwd(cwd, { create: false })
      : await runtime.resolver.boardForCwd(cwd, { create: true });
    if (!resolved.ok) {
      if ("cardId" in pick && resolved.code === "board-not-found") {
        return { ok: false, code: "refused", error: ATTACH_REFUSED_ERROR };
      }
      return failureFromCore(resolved, runtime.apiKey);
    }
    const device = await resolveDeviceId(deps, runtime.apiKey);
    if (!device.ok) return device;
    const attached = await attachSessionCard(
      runtime,
      resolved.data.boardId,
      actor,
      pick,
      device.deviceId,
      ATTACH_REFUSED_ERROR,
    );
    if (!attached.ok) return attached;
    return await readKanbanCoreBoard(cwd, { creating: false }, {
      config: runtime.config,
      client: runtime.client,
      resolver: runtime.resolver,
      ...(deps.runGit ? { runGit: deps.runGit } : {}),
    });
  } catch (error) {
    return internalFailure(error, runtime.apiKey);
  }
}
