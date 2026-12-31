import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { KANBAN_COMMENT_MAX, KANBAN_SEARCH_DEFAULT_LIMIT, KANBAN_SEARCH_MAX_LIMIT } from "./kanban-tool-limits";

/** Flat parameters keep provider schemas and the web's argument rows simple. */
export const KanbanToolParameters = Type.Object({
  action: StringEnum(["read", "search", "create", "update", "comment", "read-attachment"] as const),
  cwd: Type.Optional(Type.String({ minLength: 1, description: "Another project's folder (its repository top level) for cross-project access. The target must be a project already open in pi-web: it has a session there or was added as a project. Omit for this session's project. Read with the target cwd before writing to it." })),
  cardId: Type.Optional(Type.String({ minLength: 1, description: "read: one card in full. comment: any card on this board. update: your card or an unlinked card; omit for your linked card." })),
  attachmentId: Type.Optional(Type.String({ minLength: 1, description: "read-attachment only: the attachment id from a card read's attachments list; loads the image so you can see it." })),
  query: Type.Optional(Type.String({ description: "search: literal text, matched against title or description. Empty lists the first cards." })),
  laneId: Type.Optional(Type.String({ minLength: 1, description: "search: only this lane. create/update: the target lane (a work lane claims the card for this session)." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: KANBAN_SEARCH_MAX_LIMIT, description: `search: most rows returned (default ${KANBAN_SEARCH_DEFAULT_LIMIT}).` })),
  title: Type.Optional(Type.String({ minLength: 1, description: "Required for create; optional update. Must not be blank." })),
  description: Type.Optional(Type.String({ description: "create/update only. Omit to preserve on update; empty string clears it." })),
  body: Type.Optional(Type.String({
    minLength: 1,
    maxLength: KANBAN_COMMENT_MAX,
    description: "comment only: the note itself (Markdown). Any session may comment on any card; each note names its source session.",
  })),
}, { additionalProperties: false });

const NullableString = Type.Union([Type.String(), Type.Null()]);
/* A full lane (one card's own lane) may carry the model-facing instructions; the all-lanes projections never do. */
const Lane = Type.Object({
  id: Type.String(), name: Type.String(), description: Type.String(),
  instructions: Type.Optional(Type.String()), fixed: Type.Optional(Type.Boolean()),
});
const Card = Type.Object({
  id: Type.String(), title: Type.String(), description: Type.String(), laneId: Type.String(),
  sessionId: NullableString, sessionTitle: NullableString, createdAt: Type.Number(), updatedAt: Type.Number(),
});
/* Read and search answer with projections, never whole card bodies. */
const LaneOverview = Type.Object({
  id: Type.String(), name: Type.String(), description: Type.String(),
  fixed: Type.Optional(Type.Boolean()), cardCount: Type.Number(),
});
const LaneCount = Type.Object({ id: Type.String(), name: Type.String(), cardCount: Type.Number() });
const Attachment = Type.Object({
  id: Type.String(), boardId: Type.String(), contentType: Type.String(),
  size: Type.Number(), url: Type.String(),
});
const AttachmentRef = Type.Object({
  id: Type.String(), url: Type.String(), source: StringEnum(["description", "comment"] as const),
  alt: Type.Optional(Type.String()), contentType: Type.Optional(Type.String()),
  size: Type.Optional(Type.Number()), commentId: Type.Optional(Type.String()),
});
const Comment = Type.Object({
  id: Type.String(), cardId: Type.String(), author: StringEnum(["user", "agent"] as const),
  sessionId: NullableString, sessionTitle: NullableString, body: Type.String(), createdAt: Type.Number(),
  attachments: Type.Array(Attachment, { default: [] }),
});
/* One history line: what happened, when, and the values it moved between. */
const ActivityLine = Type.Object({
  kind: StringEnum(["created", "moved", "title", "description", "linked", "unlinked", "lane-deleted"] as const),
  at: Type.Number(), from: Type.Optional(Type.String()), to: Type.Optional(Type.String()),
  actor: Type.Optional(Type.String()),
});
const CardSummary = Type.Object({
  id: Type.String(), title: Type.String(), laneId: Type.String(),
  linked: Type.Optional(Type.Literal(true)), excerpt: Type.String(),
});
const Position = { currentCardId: NullableString, revision: Type.Number() };

export const KanbanToolOutputSchema = Type.Union([
  Type.Object({
    ok: Type.Literal(true), action: Type.Literal("read"), projectDir: Type.String(),
    lanes: Type.Array(LaneOverview), totalCards: Type.Number(),
    currentCard: Type.Union([Card, Type.Null()]), revision: Type.Number(),
  }),
  Type.Object({
    ok: Type.Literal(true), action: Type.Literal("read"), projectDir: Type.String(),
    card: Card, lane: Lane, nextLaneId: NullableString, ...Position,
    comments: Type.Array(Comment), commentCount: Type.Number(),
    attachments: Type.Array(AttachmentRef),
    activity: Type.Array(ActivityLine), activityTotal: Type.Number(),
  }),
  Type.Object({
    ok: Type.Literal(true), action: Type.Literal("comment"), projectDir: Type.String(),
    comment: Comment, card: Card, lane: Lane, nextLaneId: NullableString, ...Position,
  }),
  Type.Object({
    ok: Type.Literal(true), action: Type.Literal("search"), projectDir: Type.String(),
    lanes: Type.Array(LaneCount), cards: Type.Array(CardSummary),
    matched: Type.Number(), total: Type.Number(), hasMore: Type.Boolean(),
    hint: Type.Optional(Type.String()), ...Position,
  }),
  Type.Object({
    ok: Type.Literal(true), action: StringEnum(["create", "update"] as const), projectDir: Type.String(), card: Card, lane: Lane,
    nextLaneId: NullableString, ...Position,
  }),
  Type.Object({
    ok: Type.Literal(true), action: Type.Literal("read-attachment"), projectDir: Type.String(),
    attachmentId: Type.String(), contentType: Type.String(), size: Type.Number(), url: Type.String(),
  }),
  Type.Object({
    ok: Type.Literal(false), code: StringEnum([
      "invalid-request", "read-only", "cwd-invalid", "cwd-denied", "cwd-not-directory",
      "session-missing", "refused", "locked", "unsupported-schema", "internal",
    ] as const), error: Type.String(),
  }),
]);
