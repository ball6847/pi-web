import { useEffect, useRef, useState } from "react";
import {
  Bold,
  Code2,
  Heading2,
  ImagePlus,
  Italic,
  Link2 as LinkIcon,
  List as ListIcon,
  Quote,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { readImageFilesAsDataUrls } from "./read-image-files";

export function MarkdownField(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  const [preview, setPreview] = useState(false);
  // Latest value, so an async image attach appends to what the user has
  // typed since the read started instead of overwriting it (F-008).
  const valueRef = useRef(props.value);
  useEffect(() => {
    valueRef.current = props.value;
  }, [props.value]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function wrapSelection(markdownBefore: string, markdownAfter = "", fallbackText = "text") {
    const textarea = textRef.current;
    if (!textarea) {
      props.onChange(`${props.value}${markdownBefore}${fallbackText}${markdownAfter}`);
      return;
    }
    const start = textarea.selectionStart ?? props.value.length;
    const end = textarea.selectionEnd ?? props.value.length;
    const wrappedText = props.value.slice(start, end) || fallbackText;
    props.onChange(
      props.value.slice(0, start) + markdownBefore + wrappedText + markdownAfter + props.value.slice(end),
    );
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(
        start + markdownBefore.length,
        start + markdownBefore.length + wrappedText.length,
      );
    });
  }

  function attachImages(files: FileList | null) {
    if (!files?.length) return;
    readImageFilesAsDataUrls(files)
      .then((imageDataUrls) =>
        props.onChange(`${valueRef.current}\n${imageDataUrls.map((url) => `![image](${url})`).join("\n")}\n`),
      )
      .catch(() => undefined);
  }

  return (
    <div className="md-field">
      <div className="md-field-head">
        <div className="editor-tabs">
          <button type="button" className={!preview ? "on" : ""} onClick={() => setPreview(false)}>
            Write
          </button>
          <button type="button" className={preview ? "on" : ""} onClick={() => setPreview(true)}>
            Preview
          </button>
        </div>
        {!preview && (
          <div className="md-toolbar">
            <button
              type="button"
              title="Bold"
              aria-label="Bold"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("**", "**", "bold text")}
            >
              <Bold size={14} />
            </button>
            <button
              type="button"
              title="Italic"
              aria-label="Italic"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("*", "*", "italic text")}
            >
              <Italic size={14} />
            </button>
            <button
              type="button"
              title="Heading"
              aria-label="Heading"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("## ", "", "Heading")}
            >
              <Heading2 size={14} />
            </button>
            <button
              type="button"
              title="Quote"
              aria-label="Quote"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("> ", "", "Quote")}
            >
              <Quote size={14} />
            </button>
            <button
              type="button"
              title="List"
              aria-label="List"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("- ", "", "List item")}
            >
              <ListIcon size={14} />
            </button>
            <button
              type="button"
              title="Code"
              aria-label="Code"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("`", "`", "code")}
            >
              <Code2 size={14} />
            </button>
            <button
              type="button"
              title="Link"
              aria-label="Link"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => wrapSelection("[", "](https://)", "link text")}
            >
              <LinkIcon size={14} />
            </button>
            <button
              type="button"
              title="Attach image"
              aria-label="Attach image"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus size={14} />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                attachImages(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
        )}
      </div>
      {preview ? (
        <div className="md-preview markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{props.value || "*Nothing to preview.*"}</ReactMarkdown>
        </div>
      ) : (
        <textarea
          ref={textRef}
          className="md-input"
          aria-label={props.placeholder ?? "Write Markdown…"}
          rows={props.rows ?? 10}
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder ?? "Write Markdown…"}
        />
      )}
    </div>
  );
}
