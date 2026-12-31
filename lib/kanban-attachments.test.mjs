import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const {
  KANBAN_ATTACHMENT_CONTENT_TYPES,
  KANBAN_ATTACHMENT_MAX_BYTES,
  appendKanbanAttachmentMarkdown,
  extractKanbanDescriptionAttachments,
  isKanbanAttachmentContentType,
  kanbanAttachmentCanonicalPath,
  kanbanAttachmentProxyPath,
  parseKanbanAttachmentUrl,
  resolveKanbanAttachmentProxyUrl,
} = await jiti.import("./kanban-attachments.ts");

test("attachment constants list the four accepted image types and a 10 MiB cap", () => {
  assert.deepEqual([...KANBAN_ATTACHMENT_CONTENT_TYPES], [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
  ]);
  assert.equal(KANBAN_ATTACHMENT_MAX_BYTES, 10 * 1024 * 1024);
  for (const type of KANBAN_ATTACHMENT_CONTENT_TYPES) assert.equal(isKanbanAttachmentContentType(type), true);
  for (const type of ["image/svg+xml", "application/pdf", "image/png; charset=binary", ""]) {
    assert.equal(isKanbanAttachmentContentType(type), false, type);
  }
});

test("parses canonical attachment URLs trimmed of whitespace, query and fragment", () => {
  assert.deepEqual(parseKanbanAttachmentUrl("/boards/board-1/attachments/att-1"), {
    boardId: "board-1",
    attachmentId: "att-1",
  });
  assert.deepEqual(parseKanbanAttachmentUrl("  /boards/board-1/attachments/att-1?download=1#frag  "), {
    boardId: "board-1",
    attachmentId: "att-1",
  });
  assert.deepEqual(parseKanbanAttachmentUrl("/boards/board%201/attachments/att%2F1"), {
    boardId: "board 1",
    attachmentId: "att/1",
  });
  assert.equal(parseKanbanAttachmentUrl("/boards/board-1/attachments/att-1/extra"), undefined);
  assert.equal(parseKanbanAttachmentUrl("https://example.test/boards/board-1/attachments/att-1"), undefined);
  assert.equal(parseKanbanAttachmentUrl("//example.test/boards/board-1/attachments/att-1"), undefined);
  assert.equal(parseKanbanAttachmentUrl("/api/kanban/attachments/board-1/att-1"), undefined);
  assert.equal(parseKanbanAttachmentUrl("boards/board-1/attachments/att-1"), undefined);
  assert.equal(parseKanbanAttachmentUrl("/boards//attachments/att-1"), undefined);
  assert.equal(parseKanbanAttachmentUrl("   "), undefined);
});

test("builds the same-origin proxy path from canonical URLs", () => {
  assert.equal(kanbanAttachmentProxyPath("board 1", "att/1"), "/api/kanban/attachments/board%201/att%2F1");
  assert.equal(
    resolveKanbanAttachmentProxyUrl(" /boards/board-1/attachments/att-1?x=1#top "),
    "/api/kanban/attachments/board-1/att-1",
  );
  assert.equal(resolveKanbanAttachmentProxyUrl("https://example.test/image.png"), undefined);
  assert.equal(resolveKanbanAttachmentProxyUrl("/api/files/x?type=read"), undefined);
});

test("extracts unique canonical description image attachments in order with trimmed alt text", () => {
  const description = [
    "Intro ![  shot one  ](/boards/board-1/attachments/att-1)",
    "![chart]( /boards/board-1/attachments/att-2?download=1#frag \"Chart title\" )",
    "![](</boards/board%201/attachments/att%2F3> 'title')",
    "duplicate ![again](/boards/board-1/attachments/att-1)",
    "[not an image](/boards/board-1/attachments/att-4)",
    "![remote](https://example.test/boards/board-1/attachments/att-5)",
    "![proxy](/api/kanban/attachments/board-1/att-6)",
    "![blank]()",
    "![broken](/boards/board-1/attachments/att-7",
  ].join("\n");
  assert.deepEqual(extractKanbanDescriptionAttachments(description), [
    { id: "att-1", url: "/boards/board-1/attachments/att-1", alt: "shot one" },
    { id: "att-2", url: "/boards/board-1/attachments/att-2", alt: "chart" },
    { id: "att/3", url: "/boards/board%201/attachments/att%2F3", alt: "" },
  ]);
  assert.deepEqual(extractKanbanDescriptionAttachments(""), []);
  assert.deepEqual(extractKanbanDescriptionAttachments("plain text only"), []);
  assert.equal(kanbanAttachmentCanonicalPath("board 1", "att/1"), "/boards/board%201/attachments/att%2F1");
});

test("appends image markdown to existing text with sensible newlines", () => {
  assert.equal(
    appendKanbanAttachmentMarkdown("", ["/boards/b/attachments/a1"]),
    "![image](/boards/b/attachments/a1)\n",
  );
  assert.equal(
    appendKanbanAttachmentMarkdown("Note", ["/boards/b/attachments/a1"]),
    "Note\n![image](/boards/b/attachments/a1)\n",
  );
  assert.equal(
    appendKanbanAttachmentMarkdown("Note\n", ["/boards/b/attachments/a1", "/boards/b/attachments/a2"]),
    "Note\n![image](/boards/b/attachments/a1)\n![image](/boards/b/attachments/a2)\n",
  );
  assert.equal(appendKanbanAttachmentMarkdown("Note", []), "Note");
  assert.equal(appendKanbanAttachmentMarkdown("", ["/boards/b/attachments/a1"], "shot"), "![shot](/boards/b/attachments/a1)\n");
});
