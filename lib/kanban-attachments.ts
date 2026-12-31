export const KANBAN_ATTACHMENT_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export type KanbanAttachmentContentType = (typeof KANBAN_ATTACHMENT_CONTENT_TYPES)[number];

export const KANBAN_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export function isKanbanAttachmentContentType(value: string): value is KanbanAttachmentContentType {
  return (KANBAN_ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(value);
}

export interface KanbanAttachmentUrlParts {
  boardId: string;
  attachmentId: string;
}

const CANONICAL_ATTACHMENT_PATH = /^\/boards\/([^/]+)\/attachments\/([^/]+)$/;

export function parseKanbanAttachmentUrl(value: string): KanbanAttachmentUrlParts | undefined {
  const trimmed = value.trim();
  if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//")) return undefined;
  let pathname: string;
  try {
    pathname = new URL(trimmed, "http://pi-web.local").pathname;
  } catch {
    return undefined;
  }
  const match = CANONICAL_ATTACHMENT_PATH.exec(pathname);
  if (!match) return undefined;
  try {
    const boardId = decodeURIComponent(match[1]);
    const attachmentId = decodeURIComponent(match[2]);
    if (!boardId.trim() || !attachmentId.trim()) return undefined;
    return { boardId, attachmentId };
  } catch {
    return undefined;
  }
}

export function kanbanAttachmentProxyPath(boardId: string, attachmentId: string): string {
  return `/api/kanban/attachments/${encodeURIComponent(boardId)}/${encodeURIComponent(attachmentId)}`;
}

export function kanbanAttachmentCanonicalPath(boardId: string, attachmentId: string): string {
  return `/boards/${encodeURIComponent(boardId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export interface KanbanDescriptionAttachment {
  id: string;
  url: string;
  alt: string;
}

const MARKDOWN_IMAGE = /!\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>]*)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;

export function extractKanbanDescriptionAttachments(description: string): KanbanDescriptionAttachment[] {
  if (!description) return [];
  const seen = new Set<string>();
  const attachments: KanbanDescriptionAttachment[] = [];
  for (const match of description.matchAll(MARKDOWN_IMAGE)) {
    const parts = parseKanbanAttachmentUrl(match[2] ?? match[3] ?? "");
    if (!parts || seen.has(parts.attachmentId)) continue;
    seen.add(parts.attachmentId);
    attachments.push({
      id: parts.attachmentId,
      url: kanbanAttachmentCanonicalPath(parts.boardId, parts.attachmentId),
      alt: match[1].trim(),
    });
  }
  return attachments;
}

export function resolveKanbanAttachmentProxyUrl(value: string): string | undefined {
  const parts = parseKanbanAttachmentUrl(value);
  return parts ? kanbanAttachmentProxyPath(parts.boardId, parts.attachmentId) : undefined;
}

export function appendKanbanAttachmentMarkdown(value: string, urls: readonly string[], alt = "image"): string {
  if (urls.length === 0) return value;
  const markdown = urls.map((url) => `![${alt}](${url})`).join("\n");
  if (!value) return `${markdown}\n`;
  return value.endsWith("\n") ? `${value}${markdown}\n` : `${value}\n${markdown}\n`;
}
