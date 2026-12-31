import type { KanbanCoreConfig } from "./kanban-core-config";

export interface KanbanCoreOk<T> {
  ok: true;
  data: T;
  revision?: number;
}

export interface KanbanCoreFailure {
  ok: false;
  code: string;
  error: string;
  status?: number;
}

export type KanbanCoreResult<T> = KanbanCoreOk<T> | KanbanCoreFailure;

export interface KanbanCoreCard {
  id: string;
  number: number;
  key: string;
  title: string;
  description: string;
  laneId: string;
  position: number;
  deviceId: string | null;
  sessionId: string | null;
  sessionTitle: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface KanbanCoreAttachment {
  id: string;
  boardId: string;
  contentType: string;
  size: number;
  url: string;
}

export interface KanbanCoreLane {
  id: string;
  name: string;
  description: string;
  instructions?: string;
  fixed?: boolean;
}

export interface KanbanCoreLaneOverview {
  id: string;
  name: string;
  description: string;
  instructions: string;
  cardCount: number;
  fixed?: boolean;
}

export interface KanbanCoreLaneCount {
  id: string;
  name: string;
  cardCount: number;
}

export interface KanbanCoreCardSummary {
  id: string;
  key: string;
  title: string;
  laneId: string;
  position: number;
  description: string;
  sessionId: string | null;
  sessionTitle: string | null;
  createdAt: number;
  updatedAt: number;
  linked?: true;
  excerpt: string;
}

export interface KanbanCoreComment {
  id: string;
  cardId: string;
  author: "user" | "agent";
  sessionId: string | null;
  sessionTitle: string | null;
  body: string;
  createdAt: number;
  attachments?: KanbanCoreAttachment[];
}

export type KanbanCoreActivityKind = "created" | "moved" | "title" | "description" | "linked" | "unlinked" | "lane-deleted";

export interface KanbanCoreActivityLine {
  id: string;
  kind: KanbanCoreActivityKind;
  at: number;
  from?: string;
  to?: string;
  actor?: string;
}

export interface KanbanCoreBoardOverview {
  ok: true;
  action: "read";
  boardId: string;
  cardPrefix: string;
  noticeTemplate: string | null;
  noticeReminderTurns: number | null;
  lanes: KanbanCoreLaneOverview[];
  totalCards: number;
  currentCard: KanbanCoreCard | null;
  revision: number;
}

export interface KanbanCoreCardRead {
  ok: true;
  action: "read";
  boardId: string;
  card: KanbanCoreCard;
  lane: KanbanCoreLane;
  nextLaneId: string | null;
  currentCardId: string | null;
  revision: number;
  comments: KanbanCoreComment[];
  commentCount: number;
  activity: KanbanCoreActivityLine[];
  activityTotal: number;
}

export interface KanbanCoreSearchResult {
  ok: true;
  action: "search";
  boardId: string;
  lanes: KanbanCoreLaneCount[];
  cards: KanbanCoreCardSummary[];
  matched: number;
  total: number;
  hasMore: boolean;
  nextCursor?: string | null;
  hint?: string;
  currentCardId: string | null;
  revision: number;
}

export interface KanbanCoreCardMutation {
  ok: true;
  action: "create" | "update" | "link" | "unlink";
  boardId: string;
  card: KanbanCoreCard;
  lane: KanbanCoreLane;
  nextLaneId: string | null;
  currentCardId: string | null;
  revision: number;
}

export interface KanbanCoreCommentResult {
  ok: true;
  action: "comment";
  boardId: string;
  comment: KanbanCoreComment;
  card: KanbanCoreCard;
  lane: KanbanCoreLane;
  nextLaneId: string | null;
  currentCardId: string | null;
  revision: number;
}

export interface KanbanCoreCardDeleted {
  ok: true;
  action: "delete";
  boardId: string;
  cardId: string;
  revision: number;
}

export interface KanbanCoreCommentDeleted {
  ok: true;
  action: "delete";
  boardId: string;
  commentId: string;
  card: KanbanCoreCard;
  lane: KanbanCoreLane;
  nextLaneId: string | null;
  currentCardId: string | null;
  revision: number;
}

export interface KanbanCoreCommentsPage {
  ok: true;
  boardId: string;
  cardId: string;
  comments: KanbanCoreComment[];
  total: number;
  revision: number;
}

export interface KanbanCoreActivityPage {
  ok: true;
  boardId: string;
  cardId: string;
  activity: KanbanCoreActivityLine[];
  total: number;
  revision: number;
}

export interface KanbanCoreBoardCreated {
  ok: true;
  boardId: string;
  cardPrefix: string;
  revision: number;
  lanes: KanbanCoreLaneOverview[];
  totalCards: number;
}

export interface KanbanCoreLaneMutation {
  ok: true;
  boardId: string;
  lane?: KanbanCoreLane;
  lanes: KanbanCoreLaneOverview[];
  revision: number;
}

export interface KanbanCoreBoardSettingsResult {
  ok: true;
  boardId: string;
  cardPrefix: string;
  noticeTemplate: string | null;
  noticeReminderTurns: number | null;
  revision: number;
}

export interface KanbanCoreBoardListItem {
  boardId: string;
  cardPrefix: string;
  revision: number;
}

export interface KanbanCoreBoardList {
  ok: true;
  boards: KanbanCoreBoardListItem[];
}

export interface KanbanCoreResolveProjectResult {
  ok: true;
  boardId: string;
}

export interface KanbanCoreAttachmentUpload {
  ok: true;
  attachment: KanbanCoreAttachment;
}

export interface KanbanCoreAttachmentDownload {
  bytes: ArrayBuffer;
  contentType: string;
  contentLength: string | null;
  cacheControl: string | null;
}

export interface KanbanCoreReadIdentity {
  deviceId?: string;
  sessionId?: string;
}

export interface KanbanCoreRequestOptions {
  ifMatch?: string;
}

export interface KanbanCoreSearchParams {
  query?: string;
  laneId?: string;
  sessionId?: string;
  limit?: number;
  afterCardId?: string;
}

export interface KanbanCorePageParams {
  limit?: number;
  before?: string;
}

export interface KanbanCoreCreateBoardRequest {
  remoteUrl: string;
  cardPrefix?: string;
}

export interface KanbanCoreCreateLaneRequest {
  name: string;
  description?: string;
  instructions?: string;
  position?: number;
}

export interface KanbanCoreUpdateLaneRequest {
  name?: string;
  description?: string;
  instructions?: string;
  position?: number;
}

export interface KanbanCoreBoardSettingsRequest {
  cardPrefix?: string;
  noticeTemplate?: string;
  noticeReminderTurns?: number | null;
}

export interface KanbanCoreCreateCardRequest {
  title: string;
  description?: string;
  laneId?: string;
  deviceId?: string;
  sessionId?: string;
  sessionTitle?: string;
}

export interface KanbanCoreUpdateCardRequest {
  title?: string;
  description?: string;
  laneId?: string;
  position?: number;
  beforeCardId?: string;
  deviceId?: string;
  sessionId?: string;
  sessionTitle?: string;
  delegatedFromSessionId?: string;
}

export interface KanbanCoreCommentRequest {
  body: string;
  deviceId?: string;
  sessionId?: string;
  sessionTitle?: string;
  attachmentIds?: string[];
}

export interface KanbanCoreLinkCardRequest {
  deviceId: string;
  sessionId: string;
  sessionTitle?: string;
}

export interface KanbanCoreUnlinkCardRequest {
  deviceId?: string;
  sessionId?: string;
  sessionTitle?: string;
}

export interface KanbanCoreDeleteRequest {
  deviceId?: string;
  sessionId?: string;
  sessionTitle?: string;
  delegatedFromSessionId?: string;
}

type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

interface RequestSpec {
  method: HttpMethod;
  path: string;
  body?: unknown;
  identity?: KanbanCoreReadIdentity;
  ifMatch?: string;
}

function encoded(value: string): string {
  return encodeURIComponent(value);
}

function nonblank(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function ifMatchHeader(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  return `"${trimmed}"`;
}

function identityHeaders(identity: KanbanCoreReadIdentity | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  const deviceId = nonblank(identity?.deviceId);
  if (deviceId) headers["X-Device-Id"] = deviceId;
  const sessionId = nonblank(identity?.sessionId);
  if (sessionId) headers["X-Session-Id"] = sessionId;
  return headers;
}

function queryString(params: KanbanCoreSearchParams): string {
  const parts: string[] = [];
  if (params.query !== undefined) parts.push(`query=${encoded(params.query)}`);
  if (params.laneId !== undefined) parts.push(`laneId=${encoded(params.laneId)}`);
  if (params.sessionId !== undefined) parts.push(`sessionId=${encoded(params.sessionId)}`);
  if (params.limit !== undefined) parts.push(`limit=${encoded(String(params.limit))}`);
  if (params.afterCardId !== undefined) parts.push(`afterCardId=${encoded(params.afterCardId)}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

function pageQueryString(params: KanbanCorePageParams): string {
  const parts: string[] = [];
  if (params.limit !== undefined) parts.push(`limit=${encoded(String(params.limit))}`);
  if (params.before !== undefined) parts.push(`before=${encoded(params.before)}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

function revisionOf(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const revision = (value as { revision?: unknown }).revision;
  return typeof revision === "number" ? revision : undefined;
}

function parseFailureEnvelope(text: string): { code: string; error: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.ok !== false) return null;
  if (typeof record.code !== "string" || typeof record.error !== "string") return null;
  return { code: record.code, error: record.error };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createKanbanCoreClient(config: KanbanCoreConfig, fetchImpl: typeof fetch = fetch) {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const apiKey = config.apiKey;

  function redact(text: string): string {
    return apiKey ? text.split(apiKey).join("[redacted]") : text;
  }

  function fail(code: string, error: string, status?: number): KanbanCoreFailure {
    const failure: KanbanCoreFailure = { ok: false, code, error: redact(error) };
    if (status !== undefined) failure.status = status;
    return failure;
  }

  async function readSuccess<T>(response: Response): Promise<KanbanCoreResult<T>> {
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (error) {
      return fail("internal", `kanban-core returned invalid JSON (HTTP ${response.status}): ${errorMessage(error)}`);
    }
    const revision = revisionOf(parsed);
    if (revision === undefined) return { ok: true, data: parsed as T };
    return { ok: true, data: parsed as T, revision };
  }

  async function readFailure(response: Response): Promise<KanbanCoreFailure> {
    const status = response.status;
    let text: string;
    try {
      text = typeof response.text === "function" ? await response.text() : JSON.stringify(await response.json());
    } catch {
      return fail("internal", `kanban-core request failed (HTTP ${status})`, status);
    }
    const envelope = parseFailureEnvelope(text);
    if (envelope) return fail(envelope.code, envelope.error, status);
    return fail("internal", `kanban-core request failed (HTTP ${status})`, status);
  }

  async function request<T>(spec: RequestSpec): Promise<KanbanCoreResult<T>> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      accept: "application/json",
      ...identityHeaders(spec.identity),
    };
    const ifMatch = ifMatchHeader(spec.ifMatch);
    if (ifMatch) headers["If-Match"] = ifMatch;

    let body: string | undefined;
    if (spec.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(spec.body);
    }

    const init: RequestInit = { method: spec.method, headers };
    if (body !== undefined) init.body = body;

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${spec.path}`, init);
    } catch (error) {
      return fail("internal", `kanban-core request failed: ${errorMessage(error)}`);
    }
    if (response.ok) return readSuccess<T>(response);
    return readFailure(response);
  }

  return {
    resolveProject(remoteUrl: string): Promise<KanbanCoreResult<KanbanCoreResolveProjectResult>> {
      return request({ method: "POST", path: "/projects/resolve", body: { remoteUrl } });
    },

    listBoards(): Promise<KanbanCoreResult<KanbanCoreBoardList>> {
      return request({ method: "GET", path: "/boards" });
    },

    async uploadAttachment(
      boardId: string,
      bytes: Uint8Array<ArrayBuffer>,
      contentType: string,
    ): Promise<KanbanCoreResult<KanbanCoreAttachmentUpload>> {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/boards/${encoded(boardId)}/attachments`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            accept: "application/json",
            "content-type": contentType,
          },
          body: bytes,
        });
      } catch (error) {
        return fail("internal", `kanban-core request failed: ${errorMessage(error)}`);
      }
      if (response.ok) return readSuccess<KanbanCoreAttachmentUpload>(response);
      return readFailure(response);
    },

    async getAttachment(
      boardId: string,
      attachmentId: string,
    ): Promise<KanbanCoreResult<KanbanCoreAttachmentDownload>> {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/boards/${encoded(boardId)}/attachments/${encoded(attachmentId)}`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            accept: "image/*",
          },
        });
      } catch (error) {
        return fail("internal", `kanban-core request failed: ${errorMessage(error)}`);
      }
      if (!response.ok) return readFailure(response);
      try {
        const bytes = await response.arrayBuffer();
        return {
          ok: true,
          data: {
            bytes,
            contentType: response.headers.get("content-type") ?? "application/octet-stream",
            contentLength: response.headers.get("content-length"),
            cacheControl: response.headers.get("cache-control"),
          },
        };
      } catch (error) {
        return fail("internal", `kanban-core attachment read failed: ${errorMessage(error)}`);
      }
    },

    createBoard(body: KanbanCoreCreateBoardRequest): Promise<KanbanCoreResult<KanbanCoreBoardCreated>> {
      return request({ method: "POST", path: "/boards", body });
    },

    getBoard(boardId: string, identity?: KanbanCoreReadIdentity): Promise<KanbanCoreResult<KanbanCoreBoardOverview>> {
      return request({ method: "GET", path: `/boards/${encoded(boardId)}`, identity });
    },

    updateBoardSettings(
      boardId: string,
      body: KanbanCoreBoardSettingsRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreBoardSettingsResult>> {
      return request({
        method: "PATCH",
        path: `/boards/${encoded(boardId)}`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    createLane(
      boardId: string,
      body: KanbanCoreCreateLaneRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreLaneMutation>> {
      return request({
        method: "POST",
        path: `/boards/${encoded(boardId)}/lanes`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    updateLane(
      boardId: string,
      laneId: string,
      body: KanbanCoreUpdateLaneRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreLaneMutation>> {
      return request({
        method: "PATCH",
        path: `/boards/${encoded(boardId)}/lanes/${encoded(laneId)}`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    deleteLane(
      boardId: string,
      laneId: string,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreLaneMutation>> {
      return request({
        method: "DELETE",
        path: `/boards/${encoded(boardId)}/lanes/${encoded(laneId)}`,
        ifMatch: options?.ifMatch,
      });
    },

    reorderLane(
      boardId: string,
      laneId: string,
      toIndex: number,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreLaneMutation>> {
      return request({
        method: "PATCH",
        path: `/boards/${encoded(boardId)}/lanes/${encoded(laneId)}/position`,
        body: { toIndex },
        ifMatch: options?.ifMatch,
      });
    },

    searchCards(
      boardId: string,
      params: KanbanCoreSearchParams,
      identity?: KanbanCoreReadIdentity,
    ): Promise<KanbanCoreResult<KanbanCoreSearchResult>> {
      return request({
        method: "GET",
        path: `/boards/${encoded(boardId)}/cards${queryString(params)}`,
        identity,
      });
    },

    getCard(
      boardId: string,
      cardRef: string,
      identity?: KanbanCoreReadIdentity,
    ): Promise<KanbanCoreResult<KanbanCoreCardRead>> {
      return request({
        method: "GET",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}`,
        identity,
      });
    },

    createCard(
      boardId: string,
      body: KanbanCoreCreateCardRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCardMutation>> {
      return request({
        method: "POST",
        path: `/boards/${encoded(boardId)}/cards`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    updateCard(
      boardId: string,
      cardRef: string,
      body: KanbanCoreUpdateCardRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCardMutation>> {
      return request({
        method: "PATCH",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    updateCurrentCard(
      boardId: string,
      body: KanbanCoreUpdateCardRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCardMutation>> {
      return request({
        method: "PATCH",
        path: `/boards/${encoded(boardId)}/current-card`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    deleteCard(
      boardId: string,
      cardRef: string,
      body?: KanbanCoreDeleteRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCardDeleted>> {
      const spec: RequestSpec = {
        method: "DELETE",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}`,
        ifMatch: options?.ifMatch,
      };
      if (body !== undefined) spec.body = body;
      return request(spec);
    },

    deleteComment(
      boardId: string,
      cardRef: string,
      commentId: string,
      body?: KanbanCoreDeleteRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCommentDeleted>> {
      const spec: RequestSpec = {
        method: "DELETE",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}/comments/${encoded(commentId)}`,
        ifMatch: options?.ifMatch,
      };
      if (body !== undefined) spec.body = body;
      return request(spec);
    },

    listCardComments(
      boardId: string,
      cardRef: string,
      params: KanbanCorePageParams = {},
    ): Promise<KanbanCoreResult<KanbanCoreCommentsPage>> {
      return request({
        method: "GET",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}/comments${pageQueryString(params)}`,
      });
    },

    listCardActivity(
      boardId: string,
      cardRef: string,
      params: KanbanCorePageParams = {},
    ): Promise<KanbanCoreResult<KanbanCoreActivityPage>> {
      return request({
        method: "GET",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}/activity${pageQueryString(params)}`,
      });
    },

    commentOnCard(
      boardId: string,
      cardRef: string,
      body: KanbanCoreCommentRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCommentResult>> {
      return request({
        method: "POST",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}/comments`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    commentOnCurrentCard(
      boardId: string,
      body: KanbanCoreCommentRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCommentResult>> {
      return request({
        method: "POST",
        path: `/boards/${encoded(boardId)}/current-card/comments`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    linkCard(
      boardId: string,
      cardRef: string,
      body: KanbanCoreLinkCardRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCardMutation>> {
      return request({
        method: "POST",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}/link`,
        body,
        ifMatch: options?.ifMatch,
      });
    },

    unlinkCard(
      boardId: string,
      cardRef: string,
      body?: KanbanCoreUnlinkCardRequest,
      options?: KanbanCoreRequestOptions,
    ): Promise<KanbanCoreResult<KanbanCoreCardMutation>> {
      const spec: RequestSpec = {
        method: "POST",
        path: `/boards/${encoded(boardId)}/cards/${encoded(cardRef)}/unlink`,
        ifMatch: options?.ifMatch,
      };
      if (body !== undefined) spec.body = body;
      return request(spec);
    },

    importBoard(body: unknown): Promise<KanbanCoreResult<KanbanCoreBoardCreated>> {
      return request({ method: "POST", path: "/boards/import", body });
    },
  };
}
