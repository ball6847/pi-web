import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { kanbanProjectKey, resolveKanbanBinding, setKanbanBinding } from "@/lib/kanban-bindings";
import { createKanbanCoreClient } from "@/lib/kanban-core-client";
import { KANBAN_CORE_CONFIG_ERROR, readKanbanCoreConfig } from "@/lib/kanban-core-config";
import { readGitRemoteUrl } from "@/lib/kanban-core-project";
import { validateKanbanCwd } from "@/lib/kanban-cwd";
import type { KanbanBindingResponse, KanbanBindingState, KanbanFailure, KanbanFailureCode } from "@/lib/kanban-types";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

const STATUS: Record<KanbanFailureCode | "invalid-request", number> = {
  "invalid-request": 400,
  "cwd-invalid": 400,
  "cwd-not-directory": 400,
  "cwd-denied": 403,
  "session-missing": 404,
  refused: 400,
  locked: 423,
  "unsupported-schema": 500,
  internal: 500,
};

function refusal(status: number, code: string, error: string) {
  return NextResponse.json({ error, code }, { status });
}

function failureResponse(failure: KanbanFailure) {
  return refusal(STATUS[failure.code] ?? 500, failure.code, failure.error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function bindingResponse(cwd: string): Promise<KanbanBindingResponse> {
  const match = await resolveKanbanBinding(cwd);
  const authoritative = match && match.kind !== "ancestor" ? match : null;
  const binding: KanbanBindingState = authoritative
    ? { boardId: authoritative.boardId, source: "bound", resolvedBoardId: authoritative.boardId, resolvedSource: "bound" }
    : { boardId: null, source: "auto" };

  const config = readKanbanCoreConfig();
  const client = config ? createKanbanCoreClient(config) : null;

  if (!authoritative) {
    const remoteUrl = await readGitRemoteUrl(cwd);
    if (!remoteUrl) {
      if (match) {
        binding.boardId = match.boardId;
        binding.source = "bound";
        binding.resolvedBoardId = match.boardId;
        binding.resolvedSource = "bound";
      } else {
        binding.resolvedSource = "none";
      }
    } else {
      binding.resolvedRemoteUrl = remoteUrl;
      binding.resolvedSource = "git";
      if (client) {
        const resolved = await client.resolveProject(remoteUrl);
        if (resolved.ok) binding.resolvedBoardId = resolved.data.boardId;
      }
    }
  }

  if (!client) return { ok: true, binding, boardsError: KANBAN_CORE_CONFIG_ERROR };

  const list = await client.listBoards();
  if (!list.ok) return { ok: true, binding, boardsError: list.error };
  const boards = Array.isArray(list.data.boards)
    ? list.data.boards.map((board) => ({
      boardId: board.boardId,
      cardPrefix: board.cardPrefix,
      revision: board.revision,
    }))
    : [];
  return { ok: true, binding, boards };
}

export async function GET(req: Request) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  const params = new URL(req.url).searchParams;
  const valid = await validateKanbanCwd(params.get("cwd"));
  if (!valid.ok) return failureResponse(valid);
  try {
    return NextResponse.json(await bindingResponse(valid.cwd));
  } catch (error) {
    return refusal(400, "refused", errorMessage(error));
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  if (!hasJsonContentType(req)) return refusal(415, "content-type", "Content-Type must be application/json");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return refusal(400, "invalid-request", "Invalid JSON body");
  }
  if (!isRecord(body)) return refusal(400, "invalid-request", "Expected a JSON object");

  const valid = await validateKanbanCwd(body.cwd);
  if (!valid.ok) return failureResponse(valid);

  let boardId: string | null;
  if (body.boardId === null) {
    boardId = null;
  } else if (typeof body.boardId === "string" && body.boardId.trim()) {
    boardId = body.boardId;
  } else {
    return refusal(400, "invalid-request", "boardId must be a non-empty string or null");
  }

  try {
    const key = await kanbanProjectKey(valid.cwd);
    await setKanbanBinding(key, boardId);
    return NextResponse.json(await bindingResponse(valid.cwd));
  } catch (error) {
    return refusal(400, "refused", errorMessage(error));
  }
}
