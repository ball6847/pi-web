import { NextResponse } from "next/server";
import { missingKanbanCoreConfigFailure, readKanbanCoreConfig } from "@/lib/kanban-core-config";
import { createKanbanCoreClient } from "@/lib/kanban-core-client";
import { isApiRequestAllowed } from "@/lib/request-security";

const MAX_ID = 200;
const CACHE_CONTROL = "private, max-age=31536000, immutable";

function refusal(status: number, code: string, error: string) {
  return NextResponse.json({ error, code }, { status });
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ boardId: string; attachmentId: string }> },
) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  const { boardId, attachmentId } = await params;
  if (
    !boardId.trim()
    || boardId.length > MAX_ID
    || !attachmentId.trim()
    || attachmentId.length > MAX_ID
  ) {
    return refusal(400, "invalid-request", "boardId and attachmentId must be non-empty strings");
  }
  const config = readKanbanCoreConfig();
  if (!config) {
    const failure = missingKanbanCoreConfigFailure();
    return refusal(400, failure.code, failure.error);
  }
  const result = await createKanbanCoreClient(config).getAttachment(boardId, attachmentId);
  if (!result.ok) {
    const status = typeof result.status === "number" && result.status >= 400 && result.status <= 599
      ? result.status
      : result.code === "internal"
        ? 500
        : 400;
    return refusal(status, result.code, result.error);
  }
  return new Response(result.data.bytes, {
    status: 200,
    headers: {
      "Content-Type": result.data.contentType,
      "Content-Length": String(result.data.bytes.byteLength),
      "Cache-Control": CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
