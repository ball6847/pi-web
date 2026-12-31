"use client";

// One card, opened as a right-panel tab: lane, session, the title and the
// Markdown description (the card's only editor), and its journal — the notes a
// person and a session leave for each other across handoffs.
//
// It is also where a card is CREATED: the board's "+" opens this tab in draft
// mode (no card id yet), so a new card is written in the same editor it is read
// in, instead of a cramped inline form.
//
// The board cache owns every write (`lib/kanban.ts`); the page keeps the draft
// text. Nothing here talks to a route.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { MarkdownBody } from "./MarkdownBody";
import { SpinnerIcon } from "./SidebarIcons";
import { CardMenu, type MenuEntry } from "./KanbanBoard";
import { KanbanCardKeyChip } from "./KanbanCardKeyChip";
import {
  kanbanAddCard,
  kanbanAddCardComment,
  kanbanDeleteCardComment,
  kanbanLinkCard,
  kanbanMoveCard,
  kanbanUnlinkCard,
  kanbanUpdateCard,
  useKanbanBoard,
  useKanbanCardActivity,
  useKanbanCardComments,
} from "@/lib/kanban";
import { canRestInLane } from "@/lib/kanban-shared";
import { kanbanSessionOptions } from "@/lib/kanban-sessions";
import { isPlainActivation, sessionDeepLink } from "@/lib/session-links";
import { kanbanCardKey, type KanbanActivity, type KanbanActivityKind, type KanbanCard } from "@/lib/kanban-types";
import type { SessionInfo } from "@/lib/types";
import type { KanbanComment } from "@/lib/kanban-types";

export interface KanbanCardDetailProps {
  /** The board's project (its resolved project root). */
  projectDir: string;
  projectName: string;
  /** The card to edit; `null` while the tab is a new-card draft. */
  cardId: string | null;
  /** The lane a draft starts in (the lane whose "+" opened the tab). */
  draftLaneId: string | null;
  /** The project's sessions and the board's activity sets, for the chips. */
  sessions: SessionInfo[];
  runningSessionIds: Set<string>;
  awaitingInputSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  onOpenSession(sessionId: string, title: string): void;
  onStartSession(card: KanbanCard): void;
  /** A draft was saved: the shell retargets the tab to the real card. */
  onCardCreated(cardId: string, title: string): void;
  onCardDeleted(): void;
  /** The card's title changed: the tab's label follows it. */
  onTitleChange(title: string): void;
  onOpenFile?(filePath: string): void;
}

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["minute", 60],
  ["hour", 60 * 60],
  ["day", 60 * 60 * 24],
  ["week", 60 * 60 * 24 * 7],
  ["month", 60 * 60 * 24 * 30],
  ["year", 60 * 60 * 24 * 365],
];

/** "3 minutes ago" in the reader's locale; no per-second ticking. */
function relativeTime(timestamp: number, now = Date.now()): string {
  const seconds = Math.round((timestamp - now) / 1000);
  if (Math.abs(seconds) < 60) return RELATIVE.format(seconds, "second");
  for (const [unit, span] of UNITS) {
    if (Math.abs(seconds) < span * 60 || unit === "year") return RELATIVE.format(Math.round(seconds / span), unit);
  }
  return RELATIVE.format(Math.round(seconds / 31_536_000), "year");
}

/** A zero timestamp means the backend has not supplied one yet; never render it as a date. */
function hasTimestamp(timestamp: number): boolean {
  return Number.isFinite(timestamp) && timestamp > 0;
}

/**
 * The backlog's session line. A card there cannot hold a session, so the row is
 * one action and its consequence: "Start session → Todo" (the arrow says what
 * the attach will do, the tooltip says why). With no work lane to move the card
 * into there is nothing to start, and the row falls back to the plain rule.
 */
function backlogSessionLine(
  t: ReturnType<typeof useI18n>["t"],
  nextLaneName: string | null,
): { hintLabel: string | null; hintTitle: string; moveLabel: string | null; moveTitle: string } {
  return {
    hintLabel: nextLaneName ? null : t("kanban.detailBacklogHint"),
    hintTitle: t("kanban.backlogNoSessions"),
    moveLabel: nextLaneName ? t("kanban.detailStartMovesTo", { lane: nextLaneName }) : null,
    moveTitle: nextLaneName ? t("kanban.detailBacklogStartHint", { lane: nextLaneName }) : "",
  };
}

const SECTION_LABEL: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--text-dim)",
};

const FIELD: React.CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  background: "var(--bg)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  color: "var(--text)",
  outline: "none",
};

const EMPTY_NOTE: React.CSSProperties = { margin: "8px 0 0", fontSize: 11.5, lineHeight: 1.5, color: "var(--text-dim)" };
const ERROR_NOTE: React.CSSProperties = { margin: "8px 0 0", fontSize: 11.5, lineHeight: 1.5, color: "var(--danger)" };
const FEED_LIST: React.CSSProperties = { margin: "8px 0 0", padding: 0, position: "relative", display: "flex", flexDirection: "column", gap: 6 };
const FEED_RAIL: React.CSSProperties = { position: "absolute", left: 7, top: 6, bottom: 6, width: 1, background: "var(--border)" };

const SEGMENT_BASE: React.CSSProperties = {
  padding: "2px 8px",
  fontSize: 10.5,
  borderRadius: 5,
  border: "none",
  cursor: "pointer",
  background: "transparent",
  color: "var(--text-dim)",
};

const CHIP: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  maxWidth: "100%",
  padding: "3px 8px",
  fontSize: 11,
  color: "var(--text-muted)",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  cursor: "pointer",
};

function KanbanGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="9" y1="4" x2="9" y2="20" />
      <line x1="15" y1="4" x2="15" y2="20" />
    </svg>
  );
}

function CaretIcon() {
  return (
    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.6 }}>
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </svg>
  );
}

function CommentEntry({
  comment,
  sessions,
  onOpenSession,
  onDelete,
}: {
  comment: KanbanComment;
  sessions: SessionInfo[];
  onOpenSession(sessionId: string, title: string): void;
  onDelete(commentId: string): void;
}) {
  const { t } = useI18n();
  const agent = comment.author === "agent";
  const who = agent ? comment.sessionTitle || t("kanban.detailCommentAgent") : t("kanban.detailCommentYou");
  const source = agent && comment.sessionId && sessions.find((session) => session.id === comment.sessionId);
  const openSessionLabel = t("kanban.detailOpenSession");
  return (
    <li
      data-kanban-comment={comment.id}
      style={{
        listStyle: "none",
        position: "relative",
        marginLeft: 24,
        padding: "9px 10px",
        background: agent ? "var(--bg-panel)" : "var(--bg)",
        border: "1px solid var(--border)",
        borderRadius: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
        <span
          aria-hidden="true"
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            flexShrink: 0,
            background: agent ? "var(--accent)" : "var(--text-dim)",
          }}
        />
        {source ? (
          <a
            data-kanban-comment-session={source.id}
            href={sessionDeepLink(source.id)}
            title={openSessionLabel}
            aria-label={`${openSessionLabel} ${who}`}
            onClick={(event) => {
              if (!isPlainActivation(event)) return;
              event.preventDefault();
              onOpenSession(source.id, who);
            }}
            style={{ fontSize: 11, fontWeight: 600, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {who}
          </a>
        ) : (
          <span
            data-kanban-comment-session={comment.sessionId ?? undefined}
            style={{ fontSize: 11, fontWeight: agent ? 600 : undefined, color: agent ? "var(--text-muted)" : "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {agent && comment.sessionId
              ? `${comment.sessionTitle ? `${comment.sessionTitle} · ` : ""}${comment.sessionId} · ${t("kanban.detailCommentAgent")}`
              : who}
          </span>
        )}
        {hasTimestamp(comment.createdAt) && (
          <span style={{ fontSize: 10.5, color: "var(--text-dim)", flexShrink: 0 }}>
            {relativeTime(comment.createdAt)}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {!agent && (
          <button
            type="button"
            onClick={() => onDelete(comment.id)}
            title={t("kanban.detailCommentDelete")}
            aria-label={t("kanban.detailCommentDelete")}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 20,
              height: 20,
              padding: 0,
              background: "none",
              border: "none",
              borderRadius: 4,
              color: "var(--text-dim)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <TrashIcon />
          </button>
        )}
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.5, color: "var(--text)" }}>
        {/* A note is typed, not typeset: every line ending stays a line, as
            the writer (person or agent) laid it out. */}
        <MarkdownBody keepLineBreaks>
          {comment.body}
        </MarkdownBody>
      </div>
    </li>
  );
}

const STRONG_VALUE: React.CSSProperties = { color: "var(--text)", fontWeight: 500 };
const DIM_VALUE: React.CSSProperties = { color: "var(--text-dim)" };

/**
 * A translated sentence with one value emphasized, without handing the locale a
 * format string: the template is split on its `{token}` and the value goes in
 * as an element. Word order stays the translator's business.
 */
function renderTemplate(template: string, token: string, value: string, style: React.CSSProperties): React.ReactNode {
  const parts = template.split(token);
  if (parts.length === 1) return template;
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <span style={style}>{value}</span>}
          {part}
        </Fragment>
      ))}
    </>
  );
}

const ACTIVITY_GLYPH: Record<KanbanActivityKind, React.ReactNode> = {
  created: <path d="M12 5v14M5 12h14" />,
  moved: <path d="M5 12h13M12 6l6 6-6 6" />,
  title: <path d="M6 5h12M12 5v14" />,
  description: <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />,
  linked: <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1" />,
  unlinked: <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1M4 4l16 16" />,
  "lane-deleted": <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
};

/**
 * One automatic entry of the card's history: a 22 px line on the timeline's
 * rail. No background, border or box — that is what keeps the authored notes
 * (`CommentEntry` cards) reading as content and the motions as the frame.
 */
function ActivityRow({ event, showTime }: { event: KanbanActivity; showTime: boolean }) {
  const { t } = useI18n();
  const accent = event.kind === "moved" || event.kind === "lane-deleted";
  const lane = (value: string | null) => value ?? "—";
  return (
    <li
      data-kanban-activity-row={event.kind}
      style={{ listStyle: "none", position: "relative", paddingLeft: 24, minHeight: 20, display: "flex", alignItems: "baseline", gap: 8 }}
    >
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          left: 0,
          top: 1,
          width: 15,
          height: 15,
          borderRadius: 999,
          background: "var(--bg)",
          color: accent ? "var(--accent)" : "var(--text-dim)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {ACTIVITY_GLYPH[event.kind]}
        </svg>
      </span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 1.45, color: "var(--text-muted)", overflowWrap: "anywhere" }}>
        {event.kind === "created" ? renderTemplate(t("kanban.activityCreated"), "{lane}", lane(event.to), STRONG_VALUE) : null}
        {event.kind === "moved" ? (
          <>
            {renderTemplate(t("kanban.activityMoved"), "{lane}", lane(event.to), STRONG_VALUE)}{" "}
            {renderTemplate(t("kanban.activityFrom"), "{lane}", lane(event.from), DIM_VALUE)}
          </>
        ) : null}
        {event.kind === "title" ? (
          <>
            {t("kanban.activityTitleChanged")}{" "}
            {renderTemplate(t("kanban.activityOldTitle"), "{title}", event.from ?? "", DIM_VALUE)}
          </>
        ) : null}
        {event.kind === "description" ? t("kanban.activityDescriptionUpdated") : null}
        {event.kind === "linked" ? (
          <>
            {t("kanban.activityLinked")}
            {event.to ? <SessionChip label={event.to} /> : null}
          </>
        ) : null}
        {event.kind === "unlinked" ? (
          <>
            {t("kanban.activityUnlinked")}
            {event.from ? <SessionChip label={event.from} /> : null}
          </>
        ) : null}
        {event.kind === "lane-deleted" ? (
          <>
            {renderTemplate(t("kanban.activityLaneDeleted"), "{lane}", lane(event.from), STRONG_VALUE)}{" "}
            {renderTemplate(t("kanban.activityLaneDeletedTo"), "{lane}", lane(event.to), STRONG_VALUE)}
          </>
        ) : null}
        {event.actorSessionId ? (
          <span style={{ color: "var(--text-dim)" }}>
            {" · "}
            {t("kanban.activityVia", { session: event.actorSessionTitle || event.actorSessionId })}
          </span>
        ) : null}
      </span>
      <span style={{ fontSize: 10, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", flexShrink: 0 }}>
        {showTime && hasTimestamp(event.createdAt) ? relativeTime(event.createdAt) : ""}
      </span>
    </li>
  );
}

/** The session a `linked` / `unlinked` row names, in the board's chip shape. */
function SessionChip({ label }: { label: string }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        maxWidth: 200,
        marginLeft: 6,
        padding: "0 7px",
        border: "1px solid color-mix(in srgb, var(--accent) 35%, transparent)",
        borderRadius: 999,
        background: "color-mix(in srgb, var(--accent) 10%, transparent)",
        fontSize: 10.5,
        color: "var(--text-muted)",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        verticalAlign: "baseline",
      }}
    >
      {label}
    </span>
  );
}

/** Consecutive events from one actor inside this window share one time label. */
const ACTIVITY_GROUP_MS = 10 * 60 * 1000;

type DetailTab = "comments" | "activity";

const DETAIL_TABS: DetailTab[] = ["comments", "activity"];

const activityActor = (event: KanbanActivity): string => event.actorSessionId ?? "user";

/**
 * A burst of same-actor events inside `ACTIVITY_GROUP_MS` shares one time label:
 * the last row of the run carries it, so a drag-then-edit does not read as three
 * separate "now"s. Render-only — storage keeps one row per event.
 */
function shouldShowActivityTime(events: KanbanActivity[], index: number): boolean {
  const event = events[index];
  const next = events[index + 1];
  if (!next) return true;
  return !(activityActor(next) === activityActor(event) && next.createdAt - event.createdAt < ACTIVITY_GROUP_MS);
}

export function KanbanCardDetail(props: KanbanCardDetailProps) {
  const {
    projectDir,
    cardId,
    draftLaneId,
    sessions,
    runningSessionIds,
    awaitingInputSessionIds,
    unreadSessionIds,
    onOpenSession,
    onStartSession,
    onCardCreated,
    onCardDeleted,
    onTitleChange,
    onOpenFile,
  } = props;
  const { t } = useI18n();
  const board = useKanbanBoard(projectDir);
  const draft = cardId === null;
  const card = cardId ? board?.cards.find((entry) => entry.id === cardId) ?? null : null;
  const lane = card ? board?.lanes.find((entry) => entry.id === card.laneId) ?? null : null;
  const laneOptions = board?.lanes ?? [];

  const [title, setTitle] = useState(card?.title ?? "");
  const [description, setDescription] = useState(card?.description ?? "");
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [draftLane, setDraftLane] = useState<string | null>(draftLaneId);
  const [draftSession, setDraftSession] = useState<string | null>(null);
  const [commentText, setCommentText] = useState("");
  const [activeTab, setActiveTab] = useState<DetailTab>("comments");
  const tabRefs = useRef<Record<DetailTab, HTMLButtonElement | null>>({ comments: null, activity: null });
  // The lane and session pickers are themed popups (CardMenu), not native
  // <select>s: a native option list is painted by the browser outside the
  // control's box, so it keeps the platform's light surface under a dark
  // theme's light ink. These anchors are the chip each popup hangs off.
  const [laneMenuAnchor, setLaneMenuAnchor] = useState<DOMRect | null>(null);
  const [sessionMenuAnchor, setSessionMenuAnchor] = useState<DOMRect | null>(null);
  const lastSynced = useRef("");
  const titleRef = useRef<HTMLInputElement | null>(null);
  const titleAutoFocused = useRef(false);

  // A new card starts in this tab: the title field takes the caret as soon as
  // the editor is on screen, so writing one needs no click first. Waits for the
  // board (the tab shows "loading" until then) and happens once per tab.
  useEffect(() => {
    if (!draft || !board || titleAutoFocused.current) return;
    titleAutoFocused.current = true;
    titleRef.current?.focus();
  }, [board, draft]);

  // A card changed elsewhere (another tab, the agent's own `update`): adopt it,
  // unless this editor holds unsaved text for the same card.
  useEffect(() => {
    if (!card) return;
    const key = `${card.id}:${card.updatedAt}`;
    if (lastSynced.current === key) return;
    const sameCard = lastSynced.current.startsWith(`${card.id}:`);
    lastSynced.current = key;
    if (sameCard && dirty) return;
    setTitle(card.title);
    setDescription(card.description);
    setDirty(false);
    // A card opens as it reads; an empty one opens in the editor that fills it.
    setMode(card.description ? "preview" : "write");
  }, [card, dirty]);

  // The tab's label follows the card's real title.
  const cardTitle = card?.title;
  useEffect(() => {
    if (cardTitle) onTitleChange(cardTitle);
  }, [cardTitle, onTitleChange]);

  // The card's thread and its derived history are separate reads, shown in
  // separate tabs; each keeps its own paging and empty/error state.
  const comments = useKanbanCardComments(projectDir, cardId);
  const activity = useKanbanCardActivity(projectDir, cardId);
  const commentRows = useMemo(
    () => [...comments.comments].sort((left, right) => left.createdAt - right.createdAt),
    [comments.comments],
  );
  const activityRows = useMemo(
    () => [...activity.activity].sort((left, right) => left.createdAt - right.createdAt),
    [activity.activity],
  );

  const sessionOptions = useMemo(
    () => kanbanSessionOptions(sessions, runningSessionIds, card),
    [sessions, runningSessionIds, card],
  );
  const draftLaneEntry = laneOptions.find((entry) => entry.id === draftLane) ?? laneOptions.find((entry) => !entry.fixed) ?? laneOptions[0] ?? null;
  // The backlog never takes a session: there the session control is a hint, not a picker.
  const backlogOnly = draft ? Boolean(draftLaneEntry?.fixed) : Boolean(lane?.fixed);
  const showWriteMode = useCallback(() => {
    setMode("write");
    titleRef.current?.focus();
  }, []);

  if (!board) {
    return (
      <div role="status" style={{ height: "100%", display: "grid", placeItems: "center", fontSize: 12, color: "var(--text-dim)", background: "var(--bg)" }}>
        {t("kanban.loadingBoard")}
      </div>
    );
  }

  if (!draft && !card) {
    return (
      <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 24, background: "var(--bg)", textAlign: "center" }}>
        <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{t("kanban.detailGone")}</span>
        <button type="button" onClick={onCardDeleted} style={{ ...CHIP, cursor: "pointer" }}>
          {t("kanban.detailClose")}
        </button>
      </div>
    );
  }

  const awaiting = card?.sessionId ? awaitingInputSessionIds.has(card.sessionId) : false;
  const running = card?.sessionId ? runningSessionIds.has(card.sessionId) : false;
  const unread = card?.sessionId ? unreadSessionIds.has(card.sessionId) : false;
  const nextLaneName = lane ? laneOptions[laneOptions.findIndex((entry) => entry.id === lane.id) + 1]?.name ?? null : null;
  const backlog = backlogSessionLine(t, nextLaneName);
  const canStartSession = Boolean(card && !card.sessionId && (!backlogOnly || nextLaneName));

  const activityLabel = awaiting
    ? t("sidebar.agentAwaitingInput")
    : running
      ? t("sidebar.agentRunning")
      : unread
        ? t("sidebar.newActivity")
        : undefined;

  const save = () => {
    if (!card) return;
    const nextTitle = title.trim() || card.title;
    kanbanUpdateCard(projectDir, card.id, { title: nextTitle, description });
    setDirty(false);
  };

  const addNote = () => {
    if (!card || !commentText.trim()) return;
    kanbanAddCardComment(projectDir, card.id, commentText);
    setCommentText("");
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: DetailTab) => {
    let next: DetailTab | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = current === "comments" ? "activity" : "comments";
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = current === "activity" ? "comments" : "activity";
    else if (event.key === "Home") next = "comments";
    else if (event.key === "End") next = "activity";
    if (!next) return;
    event.preventDefault();
    setActiveTab(next);
    tabRefs.current[next]?.focus();
  };

  // The lane picker: every lane, the ones the rules refuse disabled with the
  // reason as the hover text — the same gate the board's card menu uses.
  const laneMenuEntries: MenuEntry[] = laneOptions.map((entry) => {
    const current = card ? entry.id === card.laneId : entry.id === draftLaneEntry?.id;
    const refused = card && !current && !canRestInLane(card, entry);
    return {
      id: entry.id,
      label: entry.name,
      disabled: Boolean(refused),
      disabledTitle: refused ? t(entry.fixed ? "kanban.backlogNoSessions" : "kanban.menuMoveToSessionless") : undefined,
      onSelect: () => {
        if (draft) setDraftLane(entry.id);
        else if (card) kanbanMoveCard(projectDir, card.id, entry.id);
      },
    };
  });
  // The session picker: the project's sessions, plus the way back to none.
  const sessionMenuEntries: MenuEntry[] = [];
  if (draft ? draftSession !== null : Boolean(card?.sessionId)) {
    sessionMenuEntries.push({
      id: "none",
      label: t("kanban.detailNoSession"),
      onSelect: () => {
        if (draft) setDraftSession(null);
        else if (card) kanbanUnlinkCard(projectDir, card.id);
      },
    });
  }
  for (const option of sessionOptions) {
    sessionMenuEntries.push({
      id: option.id,
      label: `${option.running ? "● " : ""}${option.title}`,
      onSelect: () => {
        if (draft) setDraftSession(option.id);
        else if (card) kanbanLinkCard(projectDir, card.id, option.id, option.title);
      },
    });
  }
  if (sessionOptions.length === 0) {
    sessionMenuEntries.push({
      id: "empty",
      label: t("kanban.cardFormSessionRequired"),
      disabled: true,
      onSelect: () => {},
    });
  }
  // The picked session's name, or "No session yet". An unlinked card keeps the
  // old sessionTitle as a snapshot (the board's rule), so only a live link may
  // name one — otherwise the picker would claim a session the card no longer has.
  const sessionLabel = (draft
    ? sessionOptions.find((option) => option.id === draftSession)?.title
    : card?.sessionId ? card.sessionTitle : null) ?? t("kanban.detailNoSession");

  const createCard = async () => {
    const trimmed = title.trim();
    if (!trimmed || !draftLaneEntry) return;
    const session = backlogOnly ? null : draftSession ? sessionOptions.find((option) => option.id === draftSession) ?? null : null;
    const created = await kanbanAddCard(projectDir, draftLaneEntry.id, {
      title: trimmed,
      description,
      sessionId: session?.id ?? null,
      sessionTitle: session?.title ?? null,
    });
    if (created) onCardCreated(created.id, created.title);
  };

  const canCreate = title.trim().length > 0;
  const tabIdPrefix = `kanban-detail-${cardId ?? "draft"}`;

  return (
    <div
      data-kanban-card-detail={card?.id ?? "draft"}
      style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)", minHeight: 0 }}
    >
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 16px 18px" }}>
        {/* Header: the lane it rests in, and the way out. */}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            data-kanban-detail-lane
            aria-label={t("kanban.detailLane")}
            aria-haspopup="menu"
            aria-expanded={laneMenuAnchor !== null}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setLaneMenuAnchor((current) => (current ? null : rect));
            }}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, ...CHIP, paddingRight: 7 }}
          >
            <KanbanGlyph size={12} />
            <span style={{ color: "var(--text)", fontSize: 11, fontWeight: 500, maxWidth: 170, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {card ? lane?.name ?? "" : draftLaneEntry?.name ?? ""}
            </span>
            <CaretIcon />
          </button>
          {!draft && card && board && (
            <KanbanCardKeyChip cardKey={kanbanCardKey(board, card)} variant="detail" />
          )}
          <span style={{ flex: 1 }} />
        </div>

        {/* The title: borderless, the way a document reads. */}
        <input
          ref={titleRef}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            setDirty(true);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (draft) {
              if (canCreate) void createCard();
            } else {
              save();
            }
          }}
          placeholder={t("kanban.detailTitlePlaceholder")}
          aria-label={t("kanban.cardFormTitle")}
          style={{
            width: "100%",
            boxSizing: "border-box",
            margin: "8px 0 0",
            padding: "2px 0",
            fontSize: 17,
            fontWeight: 600,
            lineHeight: 1.35,
            color: "var(--text)",
            background: "transparent",
            border: "none",
            outline: "none",
          }}
        />

        {/* Session and the card's timestamps. */}
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
          {card?.sessionId ? (
            <button
              type="button"
              onClick={() => card.sessionId && onOpenSession(card.sessionId, card.sessionTitle ?? card.title)}
              title={t("kanban.detailOpenSession")}
              style={{ ...CHIP, maxWidth: "min(100%, 330px)" }}
            >
              {awaiting ? (
                <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: "#e5a233", flexShrink: 0 }} />
              ) : running ? (
                <SpinnerIcon size={11} />
              ) : unread ? (
                <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: "var(--accent)", flexShrink: 0 }} />
              ) : (
                <KanbanGlyph size={11} />
              )}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                {card.sessionTitle ?? card.title}
              </span>
              {activityLabel && <span style={{ fontSize: 10, color: "var(--text-dim)", flexShrink: 0 }}>· {activityLabel}</span>}
            </button>
          ) : backlogOnly ? (
            backlog.hintLabel && (
              <span style={{ ...CHIP, cursor: "default" }} title={backlog.hintTitle}>
                {backlog.hintLabel}
              </span>
            )
          ) : (
            <button
              type="button"
              data-kanban-detail-session
              aria-label={t("kanban.detailSession")}
              aria-haspopup="menu"
              aria-expanded={sessionMenuAnchor !== null}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setSessionMenuAnchor((current) => (current ? null : rect));
              }}
              style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: 220, background: "none", border: "none", padding: 0, color: "var(--text-muted)", fontSize: 11, cursor: "pointer", textAlign: "left" }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {sessionLabel}
              </span>
              <CaretIcon />
            </button>
          )}
          {card?.sessionId && (
            <button
              type="button"
              onClick={() => kanbanUnlinkCard(projectDir, card.id)}
              style={{ ...SEGMENT_BASE, color: "var(--text-dim)" }}
              title={t("kanban.menuUnlink")}
            >
              {t("kanban.detailUnlink")}
            </button>
          )}
          {card && canStartSession && (
            <button
              type="button"
              onClick={() => onStartSession(card)}
              style={{
                ...SEGMENT_BASE,
                padding: "3px 10px",
                borderRadius: 999,
                color: "var(--accent)",
                background: "color-mix(in srgb, var(--accent) 10%, transparent)",
                border: "1px solid color-mix(in srgb, var(--accent) 38%, transparent)",
                fontWeight: 600,
              }}
            >
              {t("kanban.detailStartSession")}
            </button>
          )}
          {/* A backlog card has no session slot to fill: the start button is the
              whole control, and the arrow says where the attach will put it. */}
          {card && canStartSession && backlogOnly && backlog.moveLabel && (
            <span
              title={backlog.moveTitle}
              style={{ fontSize: 10.5, color: "var(--text-muted)", whiteSpace: "nowrap", cursor: "default" }}
            >
              {backlog.moveLabel}
            </span>
          )}
          {card && hasTimestamp(card.updatedAt) && (
            <span style={{ fontSize: 10.5, color: "var(--text-dim)", marginLeft: "auto" }}>
              {t("kanban.detailUpdated", { time: relativeTime(card.updatedAt) })}
            </span>
          )}
        </div>

        {/* Description: the card's editor, ChatInput-shaped (Markdown, Ctrl+Enter). */}
        <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={SECTION_LABEL}>{t("kanban.detailDescription")}</span>
            <span style={{ flex: 1 }} />
            <div data-kanban-detail-modes style={{ display: "flex", gap: 2, padding: 2, background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 7 }}>
              <button
                type="button"
                onClick={showWriteMode}
                data-kanban-detail-mode="write"
                aria-pressed={mode === "write"}
                style={{
                  ...SEGMENT_BASE,
                  background: mode === "write" ? "var(--bg-selected)" : "transparent",
                  color: mode === "write" ? "var(--text)" : "var(--text-dim)",
                }}
              >
                {t("kanban.detailWrite")}
              </button>
              <button
                type="button"
                onClick={() => setMode("preview")}
                data-kanban-detail-mode="preview"
                aria-pressed={mode === "preview"}
                style={{
                  ...SEGMENT_BASE,
                  background: mode === "preview" ? "var(--bg-selected)" : "transparent",
                  color: mode === "preview" ? "var(--text)" : "var(--text-dim)",
                }}
              >
                {t("kanban.detailPreview")}
              </button>
            </div>
          </div>

          {mode === "write" ? (
            <div style={{ marginTop: 8, ...FIELD, padding: 0, overflow: "hidden" }}>
              <textarea
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setDirty(true);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
                  event.preventDefault();
                  if (draft) {
                    if (canCreate) void createCard();
                  } else {
                    save();
                  }
                }}
                placeholder={t("kanban.detailDescriptionPlaceholder")}
                aria-label={t("kanban.detailDescription")}
                rows={draft ? 8 : 10}
                style={{
                  display: "block",
                  width: "100%",
                  boxSizing: "border-box",
                  resize: "vertical",
                  padding: "9px 10px",
                  minHeight: 96,
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  color: "var(--text)",
                  fontSize: 12.5,
                  lineHeight: 1.55,
                  fontFamily: "inherit",
                }}
              />
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px 6px 10px", borderTop: "1px solid var(--border)", background: "var(--bg-panel)" }}>
                <span style={{ fontSize: 10.5, color: "var(--text-dim)" }}>{t("kanban.detailEditorHint")}</span>
                <span style={{ flex: 1 }} />
                {dirty && !draft && <span style={{ fontSize: 10.5, color: "var(--accent)" }}>{t("kanban.detailUnsaved")}</span>}
                {draft ? (
                  <>
                    <button type="button" onClick={() => { setTitle(""); setDescription(""); onCardDeleted(); }} style={{ ...SEGMENT_BASE, padding: "4px 10px", border: "1px solid var(--border)" }}>
                      {t("kanban.detailDraftCancel")}
                    </button>
                    <button
                      type="button"
                      disabled={!canCreate}
                      onClick={() => void createCard()}
                      style={{
                        padding: "4px 12px",
                        fontSize: 11.5,
                        fontWeight: 600,
                        borderRadius: 6,
                        border: "none",
                        cursor: canCreate ? "pointer" : "default",
                        background: canCreate ? "var(--accent)" : "var(--bg-hover)",
                        color: canCreate ? "var(--accent-contrast)" : "var(--text-dim)",
                      }}
                    >
                      {t("kanban.detailDraftAdd")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!dirty}
                    onClick={save}
                    style={{
                      padding: "4px 12px",
                      fontSize: 11.5,
                      fontWeight: 600,
                      borderRadius: 6,
                      border: "none",
                      cursor: dirty ? "pointer" : "default",
                      background: dirty ? "var(--accent)" : "var(--bg-hover)",
                      color: dirty ? "var(--accent-contrast)" : "var(--text-dim)",
                    }}
                  >
                    {t("kanban.detailSave")}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div
              style={{
                marginTop: 8,
                padding: "2px 0",
                fontSize: 12.5,
                lineHeight: 1.6,
                color: description ? "var(--text)" : "var(--text-dim)",
              }}
            >
              {description ? (
                <MarkdownBody keepLineBreaks cwd={projectDir} onOpenFile={onOpenFile}>
                  {description}
                </MarkdownBody>
              ) : (
                <button type="button" onClick={showWriteMode} style={{ ...SEGMENT_BASE, color: "var(--text-dim)", padding: 0 }}>
                  {t("kanban.detailNoDescription")}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Comments and activity: two feeds, one composer below both. */}
        <div style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 12 }}>
          <div
            role="tablist"
            aria-label={t("kanban.detailTabsLabel")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 2,
              padding: 3,
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 10,
            }}
          >
            {DETAIL_TABS.map((tab) => {
              const active = activeTab === tab;
              const label = tab === "comments" ? t("kanban.detailComments") : t("kanban.detailActivity");
              const count = tab === "comments" ? comments.total : activity.total;
              return (
                <button
                  key={tab}
                  ref={(node) => {
                    tabRefs.current[tab] = node;
                  }}
                  type="button"
                  role="tab"
                  id={`${tabIdPrefix}-tab-${tab}`}
                  aria-selected={active}
                  aria-controls={`${tabIdPrefix}-panel-${tab}`}
                  tabIndex={active ? 0 : -1}
                  data-kanban-detail-tab={tab}
                  className="kanban-detail-tab"
                  onClick={() => setActiveTab(tab)}
                  onKeyDown={(event) => handleTabKeyDown(event, tab)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "5px 12px",
                    border: "none",
                    borderRadius: 8,
                    background: active ? "var(--bg-selected)" : "transparent",
                    color: active ? "var(--accent)" : "var(--text-muted)",
                    boxShadow: active ? "0 1px 3px rgba(0, 0, 0, 0.12)" : "none",
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    lineHeight: 1.3,
                    cursor: "pointer",
                  }}
                >
                  {label}
                  <span
                    data-kanban-tab-count={tab}
                    style={{
                      padding: "1px 6px",
                      borderRadius: 999,
                      background: active ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "var(--bg)",
                      color: active ? "var(--accent)" : "var(--text-dim)",
                      fontSize: 10.5,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {activeTab === "comments" ? (
            <div
              role="tabpanel"
              id={`${tabIdPrefix}-panel-comments`}
              aria-labelledby={`${tabIdPrefix}-tab-comments`}
              data-kanban-detail-panel="comments"
              style={{ marginTop: 10 }}
            >
              {draft ? (
                <p style={EMPTY_NOTE}>{t("kanban.detailCommentsDraft")}</p>
              ) : (
                <>
                  {comments.status === "error" && (
                    <p style={ERROR_NOTE}>{comments.error ?? t("kanban.detailCommentsUnavailable")}</p>
                  )}
                  {commentRows.length === 0 ? (
                    comments.status === "loading" || comments.status === "error" ? null : (
                      <p style={EMPTY_NOTE}>{t("kanban.detailCommentsEmpty")}</p>
                    )
                  ) : (
                    <ul data-kanban-comments={cardId ?? undefined} style={FEED_LIST}>
                      <span aria-hidden="true" style={FEED_RAIL} />
                      {comments.hasMore && (
                        <li style={{ listStyle: "none", paddingLeft: 24 }}>
                          <button
                            type="button"
                            data-kanban-load-older
                            onClick={() => comments.loadOlder()}
                            disabled={comments.loadingOlder}
                            style={{ ...SEGMENT_BASE, padding: "1px 0", fontSize: 10.5, color: "var(--text-dim)" }}
                          >
                            {comments.loadingOlder ? t("kanban.activityLoadingOlder") : t("kanban.activityLoadOlder")}
                          </button>
                        </li>
                      )}
                      {commentRows.map((comment) => (
                        <CommentEntry
                          key={comment.id}
                          comment={comment}
                          sessions={sessions}
                          onOpenSession={onOpenSession}
                          onDelete={(commentId) => card && kanbanDeleteCardComment(projectDir, card.id, commentId)}
                        />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          ) : (
            <div
              role="tabpanel"
              id={`${tabIdPrefix}-panel-activity`}
              aria-labelledby={`${tabIdPrefix}-tab-activity`}
              data-kanban-detail-panel="activity"
              style={{ marginTop: 10 }}
            >
              {activity.status === "error" && (
                <p style={ERROR_NOTE}>{activity.error ?? t("kanban.activityUnavailable")}</p>
              )}
              {activityRows.length === 0 ? (
                activity.status === "loading" || activity.status === "error" ? null : (
                  <p style={EMPTY_NOTE}>{t("kanban.activityEmpty")}</p>
                )
              ) : (
                <ul data-kanban-activity={cardId ?? undefined} style={FEED_LIST}>
                  <span aria-hidden="true" style={FEED_RAIL} />
                  {activity.hasMore && (
                    <li style={{ listStyle: "none", paddingLeft: 24 }}>
                      <button
                        type="button"
                        data-kanban-load-older
                        onClick={() => activity.loadOlder()}
                        disabled={activity.loadingOlder}
                        style={{ ...SEGMENT_BASE, padding: "1px 0", fontSize: 10.5, color: "var(--text-dim)" }}
                      >
                        {activity.loadingOlder ? t("kanban.activityLoadingOlder") : t("kanban.activityLoadOlder")}
                      </button>
                    </li>
                  )}
                  {activityRows.map((event, index) => (
                    <ActivityRow
                      key={event.id}
                      event={event}
                      showTime={shouldShowActivityTime(activityRows, index)}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
      {!draft && card && (
        <div style={{ flexShrink: 0, borderTop: "1px solid var(--border)", background: "var(--bg-panel)", padding: "10px 16px 12px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            <textarea
              value={commentText}
              onChange={(event) => setCommentText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
                event.preventDefault();
                addNote();
              }}
              placeholder={t("kanban.detailCommentPlaceholder")}
              aria-label={t("kanban.detailCommentPlaceholder")}
              rows={2}
              className="kanban-detail-comment-input"
              style={{
                display: "block",
                width: "100%",
                boxSizing: "border-box",
                resize: "vertical",
                minHeight: 44,
                padding: "9px 12px",
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 12,
                outline: "none",
                color: "var(--text)",
                fontSize: 12.5,
                lineHeight: 1.5,
                fontFamily: "inherit",
              }}
            />
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 10.5, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {t("kanban.detailCommentHint")}
              </span>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                data-kanban-comment-submit
                className="kanban-detail-comment-post"
                disabled={!commentText.trim()}
                onClick={addNote}
                style={{
                  padding: "5px 14px",
                  fontSize: 11.5,
                  fontWeight: 600,
                  borderRadius: 8,
                  border: "none",
                  cursor: commentText.trim() ? "pointer" : "default",
                  background: commentText.trim() ? "var(--accent)" : "var(--bg-hover)",
                  color: commentText.trim() ? "var(--accent-contrast)" : "var(--text-dim)",
                }}
              >
                {t("kanban.detailCommentAdd")}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Themed pickers over the plain <select>s these replace: a native option
          list is painted outside the control's box and keeps the platform's
          light surface under a dark theme's ink. */}
      {laneMenuAnchor && (
        <CardMenu anchor={laneMenuAnchor} entries={laneMenuEntries} onClose={() => setLaneMenuAnchor(null)} />
      )}
      {sessionMenuAnchor && (
        <CardMenu anchor={sessionMenuAnchor} entries={sessionMenuEntries} onClose={() => setSessionMenuAnchor(null)} />
      )}
    </div>
  );
}
