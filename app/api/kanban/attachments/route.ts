import { NextResponse } from "next/server";
import { readBodyWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import {
  isKanbanAttachmentContentType,
  KANBAN_ATTACHMENT_CONTENT_TYPES,
  KANBAN_ATTACHMENT_MAX_BYTES,
} from "@/lib/kanban-attachments";
import { uploadKanbanCoreAttachment } from "@/lib/kanban-core-mutations";
import { validateKanbanCwd } from "@/lib/kanban-cwd";
import type { KanbanFailure, KanbanFailureCode } from "@/lib/kanban-types";
import { isApiRequestAllowed } from "@/lib/request-security";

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

export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  const contentType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!isKanbanAttachmentContentType(contentType)) {
    return refusal(415, "content-type", `Content-Type must be one of ${KANBAN_ATTACHMENT_CONTENT_TYPES.join(", ")}`);
  }
  const valid = await validateKanbanCwd(new URL(req.url).searchParams.get("cwd"));
  if (!valid.ok) return failureResponse(valid);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await readBodyWithinLimit(req, KANBAN_ATTACHMENT_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return refusal(413, "payload-too-large", "Image must be 10 MiB or smaller");
    }
    return refusal(400, "invalid-request", "Could not read the image body");
  }
  const result = await uploadKanbanCoreAttachment(valid.cwd, bytes, contentType);
  if (!result.ok) return failureResponse(result);
  return NextResponse.json({ ok: true, attachment: result.attachment }, { status: 201 });
}
