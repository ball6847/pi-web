"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { MarkdownBody } from "./MarkdownBody";
import {
  appendKanbanAttachmentMarkdown,
  isKanbanAttachmentContentType,
  KANBAN_ATTACHMENT_MAX_BYTES,
  resolveKanbanAttachmentProxyUrl,
} from "@/lib/kanban-attachments";
import type { KanbanAttachment } from "@/lib/kanban-types";

export interface KanbanMarkdownEditorLabels {
  write: string;
  preview: string;
  bold: string;
  italic: string;
  heading: string;
  quote: string;
  list: string;
  code: string;
  link: string;
  attachImage: string;
  uploading: string;
  uploadFailed: string;
  invalidImageType: string;
  imageTooLarge: string;
  emptyPreview: string;
  placeholder: string;
}

export const DEFAULT_KANBAN_MARKDOWN_EDITOR_LABELS: KanbanMarkdownEditorLabels = {
  write: "Write",
  preview: "Preview",
  bold: "Bold",
  italic: "Italic",
  heading: "Heading",
  quote: "Quote",
  list: "List",
  code: "Code",
  link: "Link",
  attachImage: "Attach image",
  uploading: "Uploading image…",
  uploadFailed: "Image upload failed",
  invalidImageType: "Only PNG, JPEG, WebP, or GIF images can be attached",
  imageTooLarge: "Image must be 10 MiB or smaller",
  emptyPreview: "Nothing to preview.",
  placeholder: "Write Markdown…",
};

export interface KanbanMarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  projectDir: string;
  placeholder?: string;
  rows?: number;
  ariaLabel?: string;
  labels?: Partial<KanbanMarkdownEditorLabels>;
  disabled?: boolean;
  onSubmit?: () => void;
  onOpenFile?: (filePath: string) => void;
}

type ToolbarActionId = "bold" | "italic" | "heading" | "quote" | "list" | "code" | "link";
type IconKind = ToolbarActionId | "image";

interface ToolbarAction {
  id: ToolbarActionId;
  before: string;
  after: string;
  fallback: string;
}

const TOOLBAR_ACTIONS: readonly ToolbarAction[] = [
  { id: "bold", before: "**", after: "**", fallback: "bold text" },
  { id: "italic", before: "*", after: "*", fallback: "italic text" },
  { id: "heading", before: "## ", after: "", fallback: "Heading" },
  { id: "quote", before: "> ", after: "", fallback: "Quote" },
  { id: "list", before: "- ", after: "", fallback: "List item" },
  { id: "code", before: "`", after: "`", fallback: "code" },
  { id: "link", before: "[", after: "](https://)", fallback: "link text" },
];

const FIELD_STYLE: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 12,
  background: "var(--bg)",
  color: "var(--text)",
  overflow: "hidden",
};

const HEAD_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  flexWrap: "wrap",
  padding: 6,
  borderBottom: "1px solid var(--border)",
  background: "var(--bg-panel)",
};

const TABS_STYLE: CSSProperties = {
  display: "inline-flex",
  gap: 2,
  padding: 3,
  background: "var(--bg-hover)",
  borderRadius: 9,
};

const TOOLBAR_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 2,
  flexWrap: "wrap",
  marginLeft: "auto",
};

const TOOL_BUTTON_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 28,
  height: 28,
  padding: 0,
  border: "none",
  borderRadius: 7,
  background: "transparent",
  color: "var(--text-muted)",
  cursor: "pointer",
};

const INPUT_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  boxSizing: "border-box",
  minHeight: 96,
  padding: "12px 14px",
  border: "none",
  outline: "none",
  resize: "vertical",
  background: "transparent",
  color: "var(--text)",
  fontFamily: "inherit",
  fontSize: 13.5,
  lineHeight: 1.6,
};

const PREVIEW_STYLE: CSSProperties = {
  minHeight: 140,
  padding: "14px 16px",
};

function tabStyle(active: boolean): CSSProperties {
  return {
    padding: "3px 10px",
    borderRadius: 7,
    border: "none",
    background: active ? "var(--bg)" : "transparent",
    color: active ? "var(--text)" : "var(--text-muted)",
    fontSize: 12,
    fontWeight: active ? 600 : 400,
    cursor: "pointer",
  };
}

function EditorIcon({ kind }: { kind: IconKind }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "bold":
      return (
        <svg {...common}>
          <path d="M7 5h6a4 4 0 0 1 0 8H7z" />
          <path d="M7 13h7a4 4 0 0 1 0 8H7z" />
        </svg>
      );
    case "italic":
      return (
        <svg {...common}>
          <path d="M10 4h7M7 20h7M14 4 10 20" />
        </svg>
      );
    case "heading":
      return (
        <svg {...common}>
          <path d="M5 5v14M13 5v14M5 12h8M17 10a2.5 2.5 0 1 1 4 2l-4 5h5" />
        </svg>
      );
    case "quote":
      return (
        <svg {...common}>
          <path d="M6 7h4v4H7a3 3 0 0 0 3 4M14 7h4v4h-3a3 3 0 0 0 3 4" />
        </svg>
      );
    case "list":
      return (
        <svg {...common}>
          <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
        </svg>
      );
    case "code":
      return (
        <svg {...common}>
          <path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 4l-4 16" />
        </svg>
      );
    case "link":
      return (
        <svg {...common}>
          <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1" />
        </svg>
      );
    case "image":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 16-5-5-4 4-2-2-5 5M18 4v4M16 6h4" />
        </svg>
      );
  }
}

export async function uploadKanbanImage(projectDir: string, file: File): Promise<KanbanAttachment> {
  const response = await fetch(`/api/kanban/attachments?cwd=${encodeURIComponent(projectDir)}`, {
    method: "POST",
    headers: { "Content-Type": file.type },
    body: file,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error
      : `HTTP ${response.status}`;
    throw new Error(message);
  }
  const raw = typeof body === "object" && body !== null
    ? (body as { attachment?: unknown }).attachment
    : undefined;
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Unexpected upload response");
  }
  const attachment = raw as Record<string, unknown>;
  if (
    typeof attachment.id !== "string" || !attachment.id
    || typeof attachment.boardId !== "string" || !attachment.boardId
    || typeof attachment.contentType !== "string" || !attachment.contentType
    || typeof attachment.size !== "number"
    || typeof attachment.url !== "string" || !attachment.url
  ) {
    throw new Error("Unexpected upload response");
  }
  return {
    id: attachment.id,
    boardId: attachment.boardId,
    contentType: attachment.contentType,
    size: attachment.size,
    url: attachment.url,
  };
}

export function KanbanMarkdownEditor({
  value,
  onChange,
  projectDir,
  placeholder,
  rows,
  ariaLabel,
  labels,
  disabled = false,
  onSubmit,
  onOpenFile,
}: KanbanMarkdownEditorProps) {
  const [preview, setPreview] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const text = { ...DEFAULT_KANBAN_MARKDOWN_EDITOR_LABELS, ...labels };

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  function commitValue(next: string) {
    valueRef.current = next;
    onChangeRef.current(next);
  }

  function wrapSelection(before: string, after = "", fallbackText = "text") {
    const textarea = textRef.current;
    const current = valueRef.current;
    if (!textarea) {
      commitValue(`${current}${before}${fallbackText}${after}`);
      return;
    }
    const start = textarea.selectionStart ?? current.length;
    const end = textarea.selectionEnd ?? current.length;
    const wrappedText = current.slice(start, end) || fallbackText;
    commitValue(current.slice(0, start) + before + wrappedText + after + current.slice(end));
    const restore = () => {
      textarea.focus();
      textarea.setSelectionRange(
        start + before.length,
        start + before.length + wrappedText.length,
      );
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(restore);
    else restore();
  }

  function attachImages(selected: FileList | null) {
    const files = selected ? Array.from(selected) : [];
    if (files.length === 0) return;
    for (const file of files) {
      if (!isKanbanAttachmentContentType(file.type)) {
        setUploadError(text.invalidImageType);
        return;
      }
      if (file.size > KANBAN_ATTACHMENT_MAX_BYTES) {
        setUploadError(text.imageTooLarge);
        return;
      }
    }
    setUploadError(null);
    setUploading(true);
    void (async () => {
      try {
        for (const file of files) {
          const attachment = await uploadKanbanImage(projectDir, file);
          commitValue(appendKanbanAttachmentMarkdown(valueRef.current, [attachment.url]));
        }
      } catch (error) {
        setUploadError(error instanceof Error && error.message ? error.message : text.uploadFailed);
      } finally {
        setUploading(false);
      }
    })();
  }

  const resolvedPlaceholder = placeholder ?? text.placeholder;

  return (
    <div style={FIELD_STYLE} className="kanban-markdown-editor">
      <div style={HEAD_STYLE}>
        <div role="tablist" style={TABS_STYLE}>
          <button
            type="button"
            role="tab"
            aria-selected={!preview}
            disabled={disabled}
            onClick={() => setPreview(false)}
            style={tabStyle(!preview)}
            className="kanban-markdown-editor-tab"
          >
            {text.write}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={preview}
            disabled={disabled}
            onClick={() => setPreview(true)}
            style={tabStyle(preview)}
            className="kanban-markdown-editor-tab"
          >
            {text.preview}
          </button>
        </div>
        {!preview && (
          <div role="toolbar" style={TOOLBAR_STYLE}>
            {TOOLBAR_ACTIONS.map((action) => (
              <button
                key={action.id}
                type="button"
                title={text[action.id]}
                aria-label={text[action.id]}
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => wrapSelection(action.before, action.after, action.fallback)}
                style={TOOL_BUTTON_STYLE}
                className="kanban-markdown-editor-tool"
              >
                <EditorIcon kind={action.id} />
              </button>
            ))}
            <button
              type="button"
              title={text.attachImage}
              aria-label={text.attachImage}
              disabled={disabled || uploading}
              aria-busy={uploading || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => fileRef.current?.click()}
              style={TOOL_BUTTON_STYLE}
              className="kanban-markdown-editor-tool"
            >
              <EditorIcon kind="image" />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              disabled={disabled || uploading}
              onChange={(event) => {
                attachImages(event.target.files);
                event.target.value = "";
              }}
            />
          </div>
        )}
        {uploading && (
          <span role="status" style={{ fontSize: 11, color: "var(--text-dim)" }}>
            {text.uploading}
          </span>
        )}
      </div>
      {uploadError && (
        <div
          role="alert"
          style={{
            padding: "6px 10px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg)",
            color: "var(--danger)",
            fontSize: 11.5,
          }}
        >
          {uploadError}
        </div>
      )}
      {preview ? (
        <div style={PREVIEW_STYLE}>
          <MarkdownBody
            cwd={projectDir}
            keepLineBreaks
            onOpenFile={onOpenFile}
            resolveImageSrc={resolveKanbanAttachmentProxyUrl}
          >
            {value || text.emptyPreview}
          </MarkdownBody>
        </div>
      ) : (
        <textarea
          ref={textRef}
          rows={rows ?? 10}
          value={value}
          placeholder={resolvedPlaceholder}
          aria-label={ariaLabel ?? resolvedPlaceholder}
          disabled={disabled}
          className="kanban-markdown-editor-input"
          onChange={(event) => commitValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || !onSubmit) return;
            event.preventDefault();
            onSubmit();
          }}
          style={INPUT_STYLE}
        />
      )}
    </div>
  );
}
