"use client";

// The project's kanban board as a main-area view.
// One board per project: the fixed backlog lane (cards with a title and a
// description only, never a session) and the lanes the work flows through.
// The user moves a card between lanes by dragging it (desktop) or from its
// menu (everywhere, incl. the phone's one-lane view, where a held press
// opens the menu); the model advances a card to the next lane when it
// decides the stage is done. The board's other controls add, edit, link,
// unlink and remove cards, and configure lanes.
// The board lives on the server (lib/kanban.ts caches it and applies the
// board's own controls optimistically); this view shows it, with a placeholder
// while it loads and a retry banner when a load or a write failed.

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { SpinnerIcon } from "./SidebarIcons";
import { useKanbanCardDrag } from "@/hooks/useKanbanCardDrag";
import { useKanbanLaneDrag } from "@/hooks/useKanbanLaneDrag";
import { isRealResize, readViewport, useFloatingPlacement, type ViewportSize } from "@/hooks/useFloatingPlacement";
import { placeSidebarMenu } from "./SidebarMenu";
import type { SessionInfo } from "@/lib/types";
import { listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import {
  type KanbanBindingResponse,
  type KanbanBoard as KanbanBoardData,
  type KanbanBoardSource,
  type KanbanCard,
  type KanbanLane,
  KANBAN_PREFIX_MAX,
  kanbanCardKey,
  normalizeKanbanPrefix,
} from "@/lib/kanban-types";
import { copyText } from "@/lib/clipboard";
import {
  cardsOfLane,
  canRestInLane,
  KANBAN_NOTICE_TEMPLATE_DEFAULT,
  kanbanBoardNotice,
  kanbanNoticeValues,
  renderKanbanNoticeTemplate,
} from "@/lib/kanban-shared";
import { kanbanDescriptionExcerpt, normalizeKanbanQuery, searchKanbanBoard } from "@/lib/kanban-search";
import { KanbanSearchField, KanbanSearchStyles, KanbanSearchText } from "./KanbanSearch";
import { shortenText } from "@/lib/text-cut";
import { KanbanCardKeyChip } from "./KanbanCardKeyChip";
import { kanbanSessionOptions, type KanbanSessionOption as SessionOption } from "@/lib/kanban-sessions";
import { KANBAN_LANE_INSTRUCTIONS_MAX, KANBAN_NOTICE_TEMPLATE_MAX, KANBAN_REMINDER_TURNS_MAX } from "@/lib/kanban-tool-limits";
import {
  kanbanAddCard,
  kanbanAddLane,
  kanbanDeleteCard,
  kanbanDeleteLane,
  kanbanEditLane,
  kanbanGetBinding,
  kanbanLinkCard,
  kanbanMoveCard,
  kanbanMoveLane,
  kanbanReloadBoard,
  kanbanReorderLane,
  kanbanRenameLane,
  kanbanSetBinding,
  kanbanSetCardPrefix,
  kanbanSetNotice,
  kanbanUnlinkCard,
  kanbanUpdateCard,
  useKanbanBoardSource,
  useKanbanBoardStatus,
} from "@/lib/kanban";

export interface KanbanBoardProps {
  /** The project's board; null while it loads (or when its load failed). */
  board: KanbanBoardData | null;
  projectDir: string;
  /** Display name of the project the board belongs to. */
  projectName: string;
  /** Resolved board identity for the header chip; the board wrapper reads it from the store. */
  boardSource?: KanbanBoardSource | null;
  /** Page-memory query owned above the board/chat unmount, never in the board cache. */
  query: string;
  onQueryChange(query: string): void;
  /** All the project's sessions for existence/open lookup; manual links stay top-level. */
  sessions: SessionInfo[];
  runningSessionIds: Set<string>;
  /**
   * The running sessions parked on an extension's dialog (a subset of
   * runningSessionIds) and the rows' new-activity markers: the card's activity
   * indicator shows the sidebar row's states, precedence (awaiting before
   * running before new activity) and labels.
   */
  awaitingInputSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  /** The card to scroll to and ring, set when the user jumped here from the chat strip. */
  highlightCardId?: string | null;
  onOpenSession(sessionId: string, title: string): void;
  /** Start a new session from a sessionless card: opens the composer prefilled and pre-linked. */
  onStartSession(card: KanbanCard): void;
  /**
   * Open a card in the right panel's detail tab (the card's only editor).
   * Absent (node tests, a bare board): the card click and the menu's Edit keep
   * the inline form.
   */
  onOpenCard?(cardId: string, title: string): void;
  /** Create a card in a lane, in the detail tab's draft mode; absent = the inline form. */
  onNewCard?(laneId: string): void;
}

// -- shared chrome -----------------------------------------------------------

function KanbanIcon({ size = 14, className, style }: { size?: number; className?: string; style?: React.CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
      <path d="M15 3v12" />
    </svg>
  );
}

function ChatIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

/** The sub-agent glyph the agent switcher uses, so a card and its row read the same. */
function SubagentIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
    </svg>
  );
}

function LinkIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

function GitBranchIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 7v10" />
      <path d="M6 14c0-3.5 12-1.5 12-4" />
    </svg>
  );
}

function MoreIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
    </svg>
  );
}

function ChevronIcon({ direction, size = 12 }: { direction: "up" | "down"; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {direction === "up" ? <polyline points="18 15 12 9 6 15" /> : <polyline points="6 9 12 15 18 9" />}
    </svg>
  );
}

/**
 * The line a drag paints in the gap it would drop the card into (above the card
 * it goes before, or below the lane's last one). Its `data-kanban-drop-line` is
 * the test hook.
 */
function DropLine() {
  return (
    <div
      data-kanban-drop-line
      aria-hidden="true"
      style={{
        flexShrink: 0,
        height: 2,
        margin: "-3px 2px",
        borderRadius: 1,
        background: "var(--accent)",
        boxShadow: "0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent)",
      }}
    />
  );
}

function GhostButton({
  children,
  onClick,
  disabled,
  title,
  ariaLabel,
  width = 24,
  size = 13,
  icon,
}: {
  children?: React.ReactNode;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  title: string;
  ariaLabel: string;
  width?: number;
  size?: number;
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="file-viewer-icon-button"
      style={{ width, height: width, fontSize: 12 }}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
    >
      {icon ?? children ?? (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      )}
    </button>
  );
}

// -- menu --------------------------------------------------------------------

/**
 * Where focus goes when a card menu closes: the control that opened it while
 * it is still on the page and laid out (a ⋯ button that shows only while its
 * card is hovered is display: none by then), else the card the menu belongs
 * to, so a phone's held-press menu hands focus back where it came from.
 */
export function focusReturnTarget(opener: HTMLElement | null, card: HTMLElement | null): HTMLElement | null {
  const rendered = (element: HTMLElement | null) =>
    element !== null && element.isConnected && element.getClientRects().length > 0 ? element : null;
  return rendered(opener) ?? rendered(card) ?? opener ?? card;
}

/** Read once: a popup's first paint already knows whether this is a touch screen. */
const coarsePointer = typeof window !== "undefined" && window.matchMedia
  ? window.matchMedia("(pointer: coarse)").matches
  : false;

export interface MenuEntry {
  id: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  dim?: boolean;
  disabled?: boolean;
  disabledTitle?: string;
  onSelect: () => void;
}

export function CardMenu({
  anchor,
  entries,
  onClose,
  ignoreOutsideUntil = 0,
}: {
  /** The rect of the control the menu hangs off: the card's ⋯, the strip's, or the card itself after a held press. */
  anchor: DOMRect;
  entries: MenuEntry[];
  onClose: () => void;
  /** performance.now() until which an outside pointerdown must not close the menu: a long-press that opened it fires its synthetic mousedown a moment after the release. */
  ignoreOutsideUntil?: number;
}) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // The control pressed (the ⋯) and where focus goes after the menu: a held
  // press on a phone has no button of its own, the card keeps the focus.
  const openerRef = useRef<HTMLElement | null>(null);
  const focusReturnRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const ignoreOutsideUntilRef = useRef(ignoreOutsideUntil);
  useLayoutEffect(() => {
    ignoreOutsideUntilRef.current = ignoreOutsideUntil;
  }, [ignoreOutsideUntil]);

  // The keyboard's own resizes must not close the menu (lib/soft-keyboard.ts,
  // hooks/useFloatingPlacement.ts): any field a menu body grows later raises
  // one, and a menu that closed for it would vanish a frame after opening.
  const floating = useFloatingPlacement(true);
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);

  // Keyboard entry: land on the first item, so arrow keys and Enter work from
  // the moment the menu opens. It waits for `placed`: the menu is invisible
  // until it is positioned, and an invisible element takes no focus.
  useEffect(() => {
    if (!placed) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    surface.querySelector<HTMLElement>("button[role='menuitem']:not(:disabled)")?.focus({ preventScroll: true });
  }, [placed]);

  // Where focus goes back to: the control that opened the menu (its ⋯, or the
  // card after a phone's held press), taken while it is still on the page.
  useEffect(() => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = active;
    focusReturnRef.current = active?.closest<HTMLElement>("[data-kanban-card]") ?? null;
  }, []);

  // Placed before the first paint, and re-placed on every keyboard resize, so
  // the menu stays above a keyboard that opens while it is up.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const place = () => {
      const box = floating.viewport();
      const rect = surface.getBoundingClientRect();
      const next = placeSidebarMenu(
        { kind: "rect", rect: anchor, align: "start" },
        { width: rect.width, height: rect.height },
        { left: 0, top: 0, width: box.width, height: box.height },
      );
      setPlaced((current) => (current && current.left === next.left && current.top === next.top ? current : next));
    };
    place();
    return floating.subscribePlacement(place);
  }, [anchor, floating]);

  /** Focus back into the card the menu came from, when the menu closed with it inside (or nowhere). */
  const restoreFocus = () => {
    setTimeout(() => {
      const target = focusReturnTarget(openerRef.current, focusReturnRef.current);
      if (!target) return;
      const active = document.activeElement;
      const stranded = active === document.body
        || (active instanceof Element && surfaceRef.current !== null && surfaceRef.current.contains(active));
      if (stranded) target.focus({ preventScroll: true });
    }, 0);
  };

  useEffect(() => {
    const close = () => onCloseRef.current();
    const onKeyDown = (event: KeyboardEvent) => {
      const surface = surfaceRef.current;
      if (!surface || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        restoreFocus();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const inside = target !== null && surface.contains(target);
      if (!inside) return;
      if (event.key === "Tab") {
        // No focus trap: Tabbing away from the menu closes it and focus goes
        // back to the opener, on from there.
        close();
        restoreFocus();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        const list = [...surface.querySelectorAll<HTMLButtonElement>("button[role='menuitem']:not(:disabled)")];
        if (list.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const index = target ? list.indexOf(target as HTMLButtonElement) : -1;
        let next: number;
        if (event.key === "Home") next = 0;
        else if (event.key === "End") next = list.length - 1;
        else if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % list.length;
        else next = index < 0 ? list.length - 1 : (index - 1 + list.length) % list.length;
        list[next].focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (performance.now() < ignoreOutsideUntilRef.current) return;
      const target = event.target as Element | null;
      if (target && target.closest?.("[data-kanban-card-menu]") === null) close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onPointerDown, true);
    };
  }, []);

  const box = floating.viewport();

  return createPortal(
    <div
      ref={surfaceRef}
      data-kanban-card-menu
      role="menu"
      style={{
        position: "fixed",
        // Hidden until placed, so the menu never paints at the page's corner first.
        left: placed?.left ?? 0,
        top: placed?.top ?? 0,
        visibility: placed ? "visible" : "hidden",
        zIndex: 650,
        width: 224,
        maxHeight: Math.max(120, Math.min(460, box.height * 0.7)),
        overflowY: "auto",
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 10px 28px rgba(0,0,0,0.14)",
        padding: 4,
        fontSize: 12,
      }}
    >
      {entries.map((entry) => {
        const dim = entry.dim || (entry.disabled && !entry.danger);
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            title={entry.disabled ? entry.disabledTitle ?? entry.label : entry.label}
            onClick={() => {
              if (entry.disabled) return;
              entry.onSelect();
              onClose();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              width: "100%",
              padding: "6px 8px",
              border: "none",
              borderRadius: 5,
              background: "none",
              color: entry.danger ? "var(--danger)" : dim ? "var(--text-dim)" : "var(--text)",
              opacity: entry.disabled && !entry.danger ? 0.55 : 1,
              cursor: entry.disabled ? "default" : "pointer",
              fontSize: 12,
              textAlign: "left",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            onMouseEnter={(e) => { if (!entry.disabled) e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
          >
            <span style={{ flexShrink: 0, display: "inline-flex" }}>{entry.icon}</span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{entry.label}</span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

// -- session picker (portal) ---------------------------------------------------

function SessionPicker({
  anchor,
  options,
  placeholder,
  onPick,
  onClose,
}: {
  anchor: DOMRect;
  options: SessionOption[];
  placeholder: string;
  onPick(session: SessionOption): void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState("");
  const { t } = useI18n();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const close = () => onCloseRef.current();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target && target.closest?.("[data-kanban-picker]") === null) close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onPointerDown, true);
    };
  }, []);

  // The picker's filter raises the same keyboard the card menu survives: it
  // re-places itself instead of closing for the keyboard's resizes.
  const floating = useFloatingPlacement(true);
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const place = () => {
      const box = floating.viewport();
      const rect = surface.getBoundingClientRect();
      const next = placeSidebarMenu(
        { kind: "rect", rect: anchor, align: "start" },
        { width: rect.width, height: rect.height },
        { left: 0, top: 0, width: box.width, height: box.height },
      );
      setPlaced((current) => (current && current.left === next.left && current.top === next.top ? current : next));
    };
    place();
    return floating.subscribePlacement(place);
  }, [anchor, floating]);

  const visible = options.filter((option) => !filter || option.title.toLowerCase().includes(filter.toLowerCase()));
  const box = floating.viewport();

  return createPortal(
    <div
      ref={surfaceRef}
      data-kanban-picker
      role="listbox"
      aria-label={placeholder}
      style={{
        position: "fixed",
        left: placed?.left ?? 0,
        top: placed?.top ?? 0,
        visibility: placed ? "visible" : "hidden",
        zIndex: 660,
        width: 280,
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 10px 28px rgba(0,0,0,0.14)",
        padding: 6,
      }}
    >
      <input
        // Tap to filter on a phone: focusing it raises the keyboard over the picker.
        autoFocus={!coarsePointer}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        style={{
          display: "block",
          width: "100%",
          boxSizing: "border-box",
          marginBottom: 6,
          padding: "5px 8px",
          // 16px on touch: a smaller field makes iOS auto-zoom the page when it takes focus.
          fontSize: coarsePointer ? 16 : 12,
          color: "var(--text)",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          outline: "none",
        }}
      />
      {/* The rows scroll inside what the keyboard leaves of the viewport. */}
      <div style={{ maxHeight: Math.max(96, Math.min(220, box.height * 0.5)), overflowY: "auto" }}>
        {visible.map((option) => (
          <button
            key={option.id}
            type="button"
            role="option"
            aria-selected="false"
            onClick={() => {
              onPick(option);
              onClose();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              width: "100%",
              padding: "6px 8px",
              border: "none",
              borderRadius: 5,
              background: "none",
              color: "var(--text)",
              cursor: "pointer",
              fontSize: 12,
              textAlign: "left",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
          >
            {option.running && (
              <span style={{ flexShrink: 0, width: 6, height: 6, borderRadius: 3, background: "var(--accent)" }} title={t("kanban.stripRunning")} />
            )}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{option.title}</span>
          </button>
        ))}
        {visible.length === 0 && (
          <div style={{ padding: "6px 8px", color: "var(--text-dim)", fontSize: 11 }}>{filter ? "—" : placeholder}</div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// -- card ----------------------------------------------------------------------

/** Exported for tests: the card and its linked-session activity indicator. */
export function CardView({
  lane,
  card,
  cardKey,
  isLastLane,
  running,
  awaiting,
  unread,
  sessionGone,
  highlighted,
  dragSource,
  query = "",
  subagent,
  onOpenSession,
  onOpenMenu,
  onEdit,
  onOpenCard,
  onOpenLinkPicker,
  onCardPointerDown,
  onCardTouchMove,
}: {
  lane: KanbanLane;
  card: KanbanCard;
  /** The card's human handle (`PIW-42`), rendered from the board's prefix. Absent: no chip. */
  cardKey?: string;
  isLastLane: boolean;
  running: boolean;
  /** The linked session is parked on an extension's dialog: beats `running`. */
  awaiting: boolean;
  /** New activity in the linked session this browser has not opened: last of the three. */
  unread: boolean;
  /**
   * Set when the linked session is a sub-agent: its profile (null when the
   * relation carries none). `undefined` marks an ordinary session or no link,
   * so the chip can say who does the work and that only a read-only view opens.
   */
  subagent?: string | null;
  sessionGone: boolean;
  highlighted: boolean;
  /** True while this card is being dragged: it dims in place and the ghost carries it. */
  dragSource: boolean;
  query?: string;
  onOpenSession(sessionId: string, title: string): void;
  onOpenMenu(anchor: DOMRect, card: KanbanCard): void;
  onEdit(card: KanbanCard): void;
  /** The board opens the card's detail tab instead of the inline form or the session. */
  onOpenCard?(card: KanbanCard): void;
  onOpenLinkPicker(anchor: DOMRect, card: KanbanCard): void;
  onCardPointerDown(event: ReactPointerEvent<HTMLElement>): void;
  /** The board's non-passive touchmove: it holds the lane's list still once the card is picked up. */
  onCardTouchMove(event: TouchEvent): void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlighted]);

  // React's touchmove is passive; only a native non-passive listener may
  // preventDefault, and the lane's card list needs exactly that while a
  // picked-up card is held.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener("touchmove", onCardTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onCardTouchMove);
  }, [onCardTouchMove]);

  const excerpt = normalizeKanbanQuery(query) ? kanbanDescriptionExcerpt(card.description, query) : null;
  const done = isLastLane;
  const linked = card.sessionId !== null;
  // A sub-agent's card opens a read-only transcript, never the run: the chip
  // says so, and its idle glyph is the sub-agent's, so a linked card shows
  // whether a person or a sub-agent does the work without opening anything.
  const isSubagent = subagent !== undefined;
  const sessionName = card.sessionTitle ?? card.title;
  // The chip's leading slot is the activity slot. The sidebar row's precedence
  // (awaiting before running before new activity) and labels pick what holds it
  // while the linked session is active; idle keeps the session glyph. The slot's
  // width never changes, so a state flip shifts nothing and can never push past
  // the card.
  const activityLabel = awaiting
    ? t("sidebar.agentAwaitingInput")
    : running
      ? t("sidebar.agentRunning")
      : unread
        ? t("sidebar.newActivity")
        : undefined;

  return (
    <article
      ref={ref as React.RefObject<HTMLElement>}
      data-kanban-card={card.id}
      onPointerDown={onCardPointerDown}
      onClick={() => {
        // The detail tab is the card's one destination when the shell offers
        // it: it carries the session, the editor and the journal. Without it
        // (tests, a bare board) the old split stays: open the session, or edit.
        if (onOpenCard) onOpenCard(card);
        else if (linked && !sessionGone && card.sessionId) onOpenSession(card.sessionId, card.sessionTitle ?? card.title);
        else if (!linked) onEdit(card);
      }}
      style={{
        position: "relative",
        flexShrink: 0,
        background: "var(--bg-panel)",
        border: `1px solid ${highlighted ? "var(--accent)" : "var(--border)"}`,
        borderRadius: 8,
        padding: "8px 10px",
        cursor: linked || !lane.fixed || onOpenCard ? "pointer" : "default",
        opacity: dragSource ? 0.45 : done && !running ? 0.72 : 1,
        boxShadow: highlighted ? "0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent)" : undefined,
        transition: "border-color 0.15s, box-shadow 0.15s, opacity 0.15s",
      }}
    >
      <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {cardKey && (
            <div style={{ display: "flex", alignItems: "center", gap: 5, marginBottom: 2 }}>
              {/* The key above the title doubles as the copy button: the
                  reference a commit message or a prompt carries, one click
                  away, and never a card open (the chip stops both the click
                  and the drag's pointerdown). */}
              <KanbanCardKeyChip cardKey={cardKey} query={query} />
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            {done && (
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text)", overflowWrap: "anywhere" }}><KanbanSearchText text={card.title} query={query} /></span>
          </div>
          {card.description && (
            <div
              style={{
                marginTop: 3,
                fontSize: 11,
                lineHeight: 1.45,
                color: "var(--text-muted)",
                display: "-webkit-box",
                WebkitLineClamp: excerpt ? undefined : 3,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
                overflowWrap: "anywhere",
              }}
            >
              {excerpt?.leading && "…"}
              <KanbanSearchText text={excerpt?.text ?? card.description} query={query} />
              {excerpt?.trailing && "…"}
            </div>
          )}
        </div>
        <button
          type="button"
          className="file-viewer-icon-button"
          style={{ width: 20, height: 20, flexShrink: 0, borderRadius: 4 }}
          aria-label={t("kanban.menuLabel")}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMenu(event.currentTarget.getBoundingClientRect(), card);
          }}
        >
          <MoreIcon size={12} />
        </button>
      </div>
      <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
        {linked && card.sessionId ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              if (sessionGone) return;
              onOpenSession(card.sessionId!, card.sessionTitle ?? card.title);
            }}
            title={sessionGone ? t("kanban.menuSessionGone") : isSubagent ? `${sessionName} — ${t("kanban.cardSubagent")}` : sessionName}
            aria-label={isSubagent ? `${sessionName} — ${t("kanban.cardSubagent")}` : undefined}
            data-kanban-subagent={isSubagent ? "true" : undefined}
            disabled={sessionGone}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              maxWidth: "100%",
              padding: "2px 8px",
              border: "1px solid color-mix(in srgb, var(--accent) 35%, transparent)",
              borderRadius: 999,
              background: "color-mix(in srgb, var(--accent) 10%, transparent)",
              color: sessionGone ? "var(--text-dim)" : "var(--text-muted)",
              fontSize: 10.5,
              cursor: sessionGone ? "default" : "pointer",
              opacity: sessionGone ? 0.6 : 1,
            }}
          >
            <span
              title={activityLabel}
              style={{ flexShrink: 0, width: 11, height: 11, display: "inline-flex", alignItems: "center", justifyContent: "center" }}
            >
              {awaiting ? (
                <span
                  role="img"
                  aria-label={t("sidebar.agentAwaitingInput")}
                  className="session-tree-awaiting"
                />
              ) : running ? (
                <SpinnerIcon size={11} label={t("sidebar.agentRunning")} />
              ) : unread ? (
                <span
                  role="img"
                  aria-label={t("sidebar.newSessionActivity")}
                  className="session-tree-unread"
                />
              ) : isSubagent ? (
                <span style={{ display: "inline-flex", color: "var(--accent)" }}>
                  <SubagentIcon size={11} />
                </span>
              ) : (
                <ChatIcon size={10} />
              )}
            </span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{card.sessionTitle ?? "…"}</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={lane.fixed}
            onClick={(event) => {
              event.stopPropagation();
              if (lane.fixed) return;
              onOpenLinkPicker(event.currentTarget.getBoundingClientRect(), card);
            }}
            title={lane.fixed ? t("kanban.backlogNoSessions") : t("kanban.menuLink")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 8px",
              border: "1px dashed var(--border)",
              borderRadius: 999,
              background: "none",
              color: "var(--text-dim)",
              fontSize: 10.5,
              cursor: lane.fixed ? "default" : "pointer",
            }}
          >
            <LinkIcon size={10} />
            <span>{t("kanban.cardUnlinked")}</span>
          </button>
        )}
      </div>
    </article>
  );
}

// -- card form (add / edit) ------------------------------------------------------

function CardForm({
  projectDir,
  lane,
  initial,
  sessions,
  runningIds,
  onDone,
}: {
  projectDir: string;
  lane: KanbanLane;
  initial: KanbanCard | null;
  sessions: SessionInfo[];
  runningIds: Set<string>;
  onDone(): void;
}) {
  const { t } = useI18n();
  const sessionOptions = useMemo(
    () => kanbanSessionOptions(sessions, runningIds, initial),
    [sessions, runningIds, initial],
  );
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [session, setSession] = useState<SessionOption | null>(
    () => sessionOptions.find((option) => option.id === initial?.sessionId) ?? null,
  );
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const sessionBtnRef = useRef<HTMLButtonElement | null>(null);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  // Escape cancels the edit: a keydown on `document` in the bubble phase, so
  // what is above this form (its session picker, the lane config dialog)
  // takes its Escape first — both stop it in the capture phase on `document`
  // — and the key never reaches the window-level Esc that stops a run. An
  // Escape owned by a text entry elsewhere on the page is left alone, as is
  // one that cancels an IME composition.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof Element ? event.target : null;
      const inside = target !== null && formRef.current?.contains(target);
      const inTextEntry =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (!inside && inTextEntry) return;
      event.preventDefault();
      event.stopPropagation();
      onDoneRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const needsSession = !lane.fixed;
  const canSave = title.trim().length > 0 && (!needsSession || session !== null);
  const submit = () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    if (initial) {
      kanbanUpdateCard(projectDir, initial.id, { title: trimmedTitle, description });
      if (needsSession && session && session.id !== initial.sessionId) {
        kanbanLinkCard(projectDir, initial.id, session.id, session.title);
      }
    } else {
      void kanbanAddCard(projectDir, lane.id, {
        title: trimmedTitle,
        description,
        sessionId: session?.id ?? null,
        sessionTitle: session?.title ?? null,
      });
    }
    onDone();
  };
  return (
    <div
      ref={formRef}
      style={{
        flexShrink: 0,
        background: "var(--bg-panel)",
        border: "1px solid var(--accent)",
        borderRadius: 8,
        padding: 8,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <input
        ref={titleRef}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        // Enter saves from the title field; the description keeps its newlines.
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            if (canSave) submit();
          }
        }}
        placeholder={t("kanban.cardFormTitle")}
        style={{
          width: "100%",
          boxSizing: "border-box",
          padding: "5px 8px",
          fontSize: 12,
          color: "var(--text)",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          outline: "none",
        }}
      />
      <textarea
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        placeholder={t("kanban.cardFormDescription")}
        rows={2}
        style={{
          width: "100%",
          boxSizing: "border-box",
          resize: "vertical",
          padding: "5px 8px",
          fontSize: 11,
          lineHeight: 1.4,
          color: "var(--text)",
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          outline: "none",
        }}
      />
      {needsSession && (
        <div>
          <button
            ref={sessionBtnRef}
            type="button"
            onClick={() => setPickerAnchor(sessionBtnRef.current?.getBoundingClientRect() ?? null)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 5,
              width: "100%",
              padding: "5px 8px",
              fontSize: 11,
              color: session ? "var(--text)" : "var(--text-dim)",
              background: "var(--bg)",
              border: `1px solid ${session ? "var(--border)" : "color-mix(in srgb, var(--accent) 40%, transparent)"}`,
              borderRadius: 6,
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <ChatIcon size={10} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {session ? session.title : t("kanban.cardFormSessionPlaceholder")}
            </span>
          </button>
          {pickerAnchor && (
            <SessionPicker
              anchor={pickerAnchor}
              options={sessionOptions}
              placeholder={t("kanban.cardFormSessionPlaceholder")}
              onPick={(option) => setSession(option)}
              onClose={() => setPickerAnchor(null)}
            />
          )}
          {sessionOptions.length === 0 && <div style={{ marginTop: 4, fontSize: 10.5, color: "var(--text-dim)" }}>{t("kanban.cardFormSessionRequired")}</div>}
        </div>
      )}
      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
        <button
          type="button"
          onClick={onDone}
          style={{
            padding: "5px 12px",
            fontSize: 12,
            color: "var(--text-muted)",
            background: "none",
            border: "1px solid var(--border)",
            borderRadius: 6,
            cursor: "pointer",
          }}
        >
          {t("kanban.cardFormCancel")}
        </button>
        <button
          type="button"
          disabled={!canSave}
          onClick={submit}
          style={{
            padding: "5px 12px",
            fontSize: 12,
            fontWeight: 600,
            color: canSave ? "var(--accent-contrast)" : "var(--text-dim)",
            background: canSave ? "var(--accent)" : "var(--bg-hover)",
            border: "none",
            borderRadius: 6,
            cursor: canSave ? "pointer" : "default",
          }}
        >
          {initial ? t("kanban.cardFormSave") : t("kanban.cardFormAdd")}
        </button>
      </div>
    </div>
  );
}

// -- lane ----------------------------------------------------------------------

export function LaneColumn({
  search,
  query,
  matchingLane,
  onShowMatchingLane,
  projectDir,
  lane,
  isLast,
  sessions,
  cardPrefix,
  runningIds,
  awaitingIds,
  unreadIds,
  sessionIds,
  subagents,
  highlightCardId,
  form,
  onOpenForm,
  onOpenMenu,
  onOpenLinkPicker,
  onOpenSession,
  onOpenCard,
  mobile,
  dropTarget,
  dropBefore,
  invalid,
  invalidReason,
  dragSourceCardId,
  onCardPointerDown,
  onCardTouchMove,
  laneDragging,
  onLaneHeaderPointerDown,
}: {
  search: ReturnType<typeof searchKanbanBoard>["lanes"][number];
  query: string;
  matchingLane?: KanbanLane;
  onShowMatchingLane?(): void;
  projectDir: string;
  lane: KanbanLane;
  isLast: boolean;
  sessions: SessionInfo[];
  /** The board's card-key prefix, so a card can render its `PIW-42` handle. */
  cardPrefix: string;
  runningIds: Set<string>;
  awaitingIds: Set<string>;
  unreadIds: Set<string>;
  sessionIds: Set<string>;
  /** Session id → its sub-agent profile (null when the relation has none); absent for ordinary sessions. */
  subagents: Map<string, string | null>;
  highlightCardId: string | null;
  /** The single card form, when it is in this lane. */
  form: { laneId: string; cardId: string | null } | null;
  onOpenForm(laneId: string, card: KanbanCard | null): void;
  onOpenMenu(anchor: DOMRect, card: KanbanCard): void;
  onOpenLinkPicker(anchor: DOMRect, card: KanbanCard): void;
  onOpenSession(sessionId: string, title: string): void;
  onOpenCard?(card: KanbanCard): void;
  mobile: boolean;
  /** The drag's target lane is this one: the column tints to take the drop. */
  dropTarget: boolean;
  /** The gap the drop would land in: the card it goes before, or null for the lane's end. */
  dropBefore: string | null;
  /** The move-card rules refuse the card in flight for this lane: shown undroppable from pick-up. */
  invalid: boolean;
  /** The one-line reason shown in the lane's header while `invalid`. */
  invalidReason: string | null;
  /** The card in flight, while its drag is under way (dimmed in its source lane). */
  dragSourceCardId: string | null;
  onCardPointerDown(event: ReactPointerEvent<HTMLElement>, cardId: string): void;
  onCardTouchMove(event: TouchEvent): void;
  /** The column is the lane drag's source: it dims while the ghost follows the pointer. */
  laneDragging: boolean;
  onLaneHeaderPointerDown(event: ReactPointerEvent<HTMLElement>, lane: KanbanLane): void;
}) {
  const { t } = useI18n();
  const cards = search.renderedCards;
  const filtering = normalizeKanbanQuery(query).length > 0;
  const formHere = form?.laneId === lane.id ? form : null;
  // The drop line sits in the gap the release lands in: above the card it goes
  // before, or after the lane's last one.
  const dropAtEnd = dropTarget && !cards.some((card) => card.id === dropBefore);
  // One lane fills the phone screen in the single-lane mobile mode.
  const width = mobile ? "100%" : 250;

  return (
    <section
      aria-label={lane.name}
      data-kanban-lane={lane.id}
      style={{
        flex: "0 0 auto",
        width,
        maxWidth: mobile ? "100%" : "80vw",
        maxHeight: "100%",
        display: "flex",
        flexDirection: "column",
        background: dropTarget ? "color-mix(in srgb, var(--accent) 9%, var(--bg))" : invalid ? "color-mix(in srgb, #e5484d 8%, var(--bg))" : "color-mix(in srgb, var(--bg-panel) 55%, var(--bg))",
        border: dropTarget ? "1px solid var(--accent)" : invalid ? "1px dashed color-mix(in srgb, #e5484d 60%, transparent)" : "1px solid var(--border)",
        cursor: invalid ? "no-drop" : undefined,
        borderRadius: 10,
        overflow: "hidden",
        opacity: laneDragging ? 0.4 : 1,
        transition: "border-color 0.12s, background 0.12s, opacity 0.12s",
      }}
    >
      <header style={{
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        borderBottom: "1px solid var(--border)",
      }}>
        <div
          onPointerDown={(event) => {
            // The header's buttons (add card) are not the lane drag's handle.
            if (event.target instanceof Element && event.target.closest("button")) return;
            onLaneHeaderPointerDown(event, lane);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 10px",
            height: 34,
            cursor: lane.fixed ? undefined : "grab",
          }}>
        {lane.fixed && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        )}
        <span style={{ fontSize: 11.5, fontWeight: 700, color: lane.fixed ? "var(--text-muted)" : "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "55%" }} title={lane.name}>
          {lane.name}
        </span>
        <span data-kanban-lane-count={lane.id} aria-label={filtering ? t("kanban.searchLaneCount", { matched: search.cards.length, total: search.total }) : undefined} style={{
          minWidth: 16,
          height: 15,
          padding: "0 4px",
          display: "grid",
          placeItems: "center",
          borderRadius: 7,
          background: "var(--bg-selected)",
          color: "var(--text-muted)",
          fontSize: 10,
          fontVariantNumeric: "tabular-nums",
          flexShrink: 0,
        }}>
          {filtering ? `${search.cards.length}/${search.total}` : search.total}
        </span>
        <span style={{ flex: 1 }} />
        <GhostButton
          title={t("kanban.laneAdd")}
          ariaLabel={`${t("kanban.laneAdd")} — ${lane.name}`}
          width={20}
          size={12}
          onClick={(event) => {
            event.stopPropagation();
            onOpenForm(lane.id, null);
          }}
        />
        </div>
        {invalid && (
          <div style={{
            padding: "0 10px 4px",
            fontSize: 9.5,
            lineHeight: 1.3,
            color: "#e5484d",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}>
            ✕ {invalidReason}
          </div>
        )}
      </header>
      <div data-kanban-lane-cards style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, padding: 8 }}>
        {cards.map((card) => {
          // The edit form replaces the card in place, so the card keeps its
          // own spot in the lane while it is being edited.
          if (formHere?.cardId === card.id) {
            return (
              <CardForm
                key={`form:${card.id}`}
                projectDir={projectDir}
                lane={lane}
                initial={card}
                sessions={sessions}
                runningIds={runningIds}
                onDone={() => onOpenForm(lane.id, card)}
              />
            );
          }
          const sessionGone = card.sessionId !== null && !sessionIds.has(card.sessionId);
          return (
            <Fragment key={card.id}>
              {dropTarget && dropBefore === card.id && <DropLine />}
              <CardView
                lane={lane}
                card={card}
                cardKey={cardPrefix ? kanbanCardKey({ cardPrefix }, card) : undefined}
                isLastLane={isLast}
                running={card.sessionId !== null && runningIds.has(card.sessionId)}
                awaiting={card.sessionId !== null && awaitingIds.has(card.sessionId)}
                unread={card.sessionId !== null && unreadIds.has(card.sessionId)}
                subagent={card.sessionId !== null && subagents.has(card.sessionId) ? subagents.get(card.sessionId) : undefined}
                sessionGone={sessionGone}
                highlighted={highlightCardId === card.id}
                dragSource={dragSourceCardId === card.id}
                query={query}
                onOpenSession={onOpenSession}
                onOpenMenu={onOpenMenu}
                onEdit={(target) => onOpenForm(lane.id, target)}
                onOpenCard={onOpenCard}
                onOpenLinkPicker={onOpenLinkPicker}
                onCardPointerDown={(event) => onCardPointerDown(event, card.id)}
                onCardTouchMove={onCardTouchMove}
              />
            </Fragment>
          );
        })}
        {dropTarget && dropAtEnd && <DropLine />}
        {/* A new card lands at the end of the lane, so its form does too. */}
        {formHere?.cardId === null && (
          <CardForm
            key="form:new"
            projectDir={projectDir}
            lane={lane}
            initial={null}
            sessions={sessions}
            runningIds={runningIds}
            onDone={() => onOpenForm(lane.id, null)}
          />
        )}
        {cards.length === 0 && !formHere && (
          <div style={{ padding: "10px 8px", textAlign: "center", fontSize: 11, color: "var(--text-dim)" }}>
            {t(filtering && search.total > 0 ? "kanban.searchLaneNoMatches" : "kanban.laneEmpty")}
            {filtering && mobile && matchingLane && (
              <div><button type="button" className="kanban-search-link" onClick={onShowMatchingLane}>{t("kanban.searchMatchingLane", { lane: matchingLane.name })}</button></div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

// -- lane drag visuals ---------------------------------------------------------

/** The six-dot grip: a lane row's drag handle in the config dialog. */
function GripIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="6" r="1.7" /><circle cx="15" cy="6" r="1.7" />
      <circle cx="9" cy="12" r="1.7" /><circle cx="15" cy="12" r="1.7" />
      <circle cx="9" cy="18" r="1.7" /><circle cx="15" cy="18" r="1.7" />
    </svg>
  );
}

/** The accent line where a lane drag will land: horizontal, between the dialog's rows. */
function LaneDropLine() {
  return (
    <div
      style={{
        flexShrink: 0,
        height: 3,
        margin: "1px 2px",
        borderRadius: 2,
        background: "var(--accent)",
        boxShadow: "0 0 0 2px color-mix(in srgb, var(--accent) 25%, transparent)",
      }}
    />
  );
}

/** The accent line where a lane drag will land: vertical, between the board's columns. */
function ColumnDropLine() {
  return (
    <div
      style={{
        flex: "0 0 auto",
        width: 3,
        alignSelf: "stretch",
        margin: "6px 0",
        borderRadius: 2,
        background: "var(--accent)",
        boxShadow: "0 0 0 2px color-mix(in srgb, var(--accent) 25%, transparent)",
      }}
    />
  );
}

/** The floating lane label a drag lifts: it follows the pointer through its style, not state. */
function LaneDragGhost({ label, count, ghostRef }: { label: string; count: number; ghostRef: React.RefObject<HTMLDivElement | null> }) {
  return createPortal(
    <div
      ref={ghostRef as React.RefObject<HTMLDivElement>}
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        zIndex: 700,
        pointerEvents: "none",
        transform: "translate(-500px, -500px)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          maxWidth: 220,
          padding: "5px 10px",
          background: "var(--bg-panel)",
          border: "1px solid var(--accent)",
          borderRadius: 8,
          boxShadow: "0 12px 28px rgba(0,0,0,0.2)",
        }}
      >
        <span style={{ color: "var(--text-dim)", display: "inline-flex" }} aria-hidden="true"><GripIcon /></span>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
        {count > 0 && (
          <span style={{ fontSize: 10, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{count}</span>
        )}
      </div>
    </div>,
    document.body,
  );
}

// -- path board binding ----------------------------------------------------------

function bindingBoardLabel(boardId: string, cardPrefix?: string): string {
  const short = shortenText(boardId, 10);
  return cardPrefix ? `${cardPrefix} · ${short}` : short;
}

function boardChipLabel(source: Pick<KanbanBoardSource, "boardId" | "cardPrefix">): string {
  const boardId = source.boardId ?? "";
  const short = boardId.length > 8 ? boardId.slice(0, 8) : boardId;
  return source.cardPrefix ? `${source.cardPrefix} · ${short}` : short;
}

export function boardBindingChipTitle(source: KanbanBoardSource, t: ReturnType<typeof useI18n>["t"]): string {
  if (source.mode === "none") return t("kanban.boardChipUnboundLabel");
  const label = boardChipLabel(source);
  const boardId = source.boardId ?? "";
  if (source.mode === "bound") return t("kanban.boardChipBound", { board: label, boardId });
  const remoteUrl = source.remoteUrl ?? null;
  return remoteUrl
    ? t("kanban.boardChipAutoRemote", { remote: remoteUrl, board: label, boardId })
    : t("kanban.boardChipAuto", { board: label, boardId });
}

export function BoardBindingChip({ source, onOpen }: { source: KanbanBoardSource; onOpen(): void }) {
  const { t } = useI18n();
  const title = boardBindingChipTitle(source, t);
  if (source.mode === "none") {
    return (
      <button
        type="button"
        className="kanban-board-binding-chip"
        data-kanban-binding-chip
        data-kanban-binding-mode="none"
        title={title}
        aria-label={title}
        onClick={onOpen}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          flexShrink: 0,
          height: 22,
          padding: "0 8px",
          borderRadius: 999,
          border: "1px dashed var(--border)",
          background: "none",
          color: "var(--text-dim)",
          fontSize: 10.5,
          cursor: "pointer",
        }}
      >
        <LinkIcon size={10} />
        <span>{t("kanban.boardChipUnbound")}</span>
      </button>
    );
  }
  const label = boardChipLabel(source);
  const bound = source.mode === "bound";
  return (
    <button
      type="button"
      className="kanban-board-binding-chip"
      data-kanban-binding-chip
      data-kanban-binding-mode={source.mode}
      title={title}
      aria-label={title}
      onClick={onOpen}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        flexShrink: 0,
        minWidth: 0,
        height: 22,
        padding: "0 8px",
        borderRadius: 999,
        border: bound ? "1px solid color-mix(in srgb, var(--accent) 55%, transparent)" : "1px solid var(--border)",
        background: bound ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "var(--bg-hover)",
        color: bound ? "var(--text)" : "var(--text-muted)",
        fontSize: 10.5,
        fontWeight: bound ? 600 : 500,
        cursor: "pointer",
      }}
    >
      <span style={{ display: "inline-flex", flexShrink: 0, color: bound ? "var(--accent)" : "var(--text-dim)" }}>
        {bound ? <LinkIcon size={10} /> : <GitBranchIcon size={10} />}
      </span>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>{label}</span>
    </button>
  );
}

function bindingErrorText(error: { kind: "load" | "save"; message: string }, t: ReturnType<typeof useI18n>["t"]): string {
  if (error.message) return error.message;
  return t(error.kind === "load" ? "kanban.bindingLoadFailed" : "kanban.bindingSaveFailed");
}

export function BoardBindingSection({ projectDir, focusOnMount = false }: { projectDir: string; focusOnMount?: boolean }) {
  const { t } = useI18n();
  const [state, setState] = useState<KanbanBindingResponse | null>(null);
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ kind: "load" | "save"; message: string } | null>(null);
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const focusedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    focusedRef.current = false;
    setState(null);
    setSelected("");
    setError(null);
    void kanbanGetBinding(projectDir).then(
      (result) => {
        if (cancelled) return;
        setState(result);
        setSelected(result.binding.boardId ?? "");
      },
      (cause: unknown) => {
        if (cancelled) return;
        setError({ kind: "load", message: cause instanceof Error && cause.message ? cause.message : "" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectDir]);

  useEffect(() => {
    if (!focusOnMount) return;
    sectionRef.current?.scrollIntoView?.({ block: "nearest" });
    if (!state) {
      sectionRef.current?.focus?.({ preventScroll: true });
      return;
    }
    if (focusedRef.current) return;
    selectRef.current?.focus?.({ preventScroll: true });
    focusedRef.current = true;
  }, [focusOnMount, state]);

  const save = async () => {
    if (!state || saving) return;
    setSaving(true);
    setError(null);
    try {
      const next = await kanbanSetBinding(projectDir, selected === "" ? null : selected);
      setState(next);
      setSelected(next.binding.boardId ?? "");
      await kanbanReloadBoard(projectDir);
    } catch (cause) {
      setError({ kind: "save", message: cause instanceof Error && cause.message ? cause.message : "" });
    } finally {
      setSaving(false);
    }
  };

  const boundId = state?.binding.boardId ?? null;
  const boards = state?.boards ?? [];
  const boardOptions = boards.map((board) => ({ boardId: board.boardId, cardPrefix: board.cardPrefix }));
  if (boundId && !boardOptions.some((board) => board.boardId === boundId)) {
    boardOptions.unshift({ boardId: boundId, cardPrefix: "" });
  }
  let sourceLabel = t("kanban.bindingSourceAuto");
  if (state?.binding.source === "bound" && boundId) {
    const boundBoard = boards.find((board) => board.boardId === boundId);
    sourceLabel = t("kanban.bindingSourceBound", { board: bindingBoardLabel(boundId, boundBoard?.cardPrefix) });
  } else if (state?.binding.resolvedSource === "none") {
    sourceLabel = t("kanban.bindingSourceNone");
  }

  return (
    <div ref={sectionRef} tabIndex={-1} data-kanban-binding style={{ display: "flex", flexDirection: "column", gap: 6, paddingBottom: 10, borderBottom: "1px solid var(--border)", outline: "none" }}>
      <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--text-dim)" }}>
        {t("kanban.bindingTitle")}
      </span>
      {state && <span data-kanban-binding-source style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{sourceLabel}</span>}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <select
          ref={selectRef}
          aria-label={t("kanban.bindingSelectLabel")}
          data-kanban-binding-select
          value={selected}
          disabled={!state || saving}
          onChange={(event) => {
            setSelected(event.target.value);
            setError(null);
          }}
          style={{
            flex: 1,
            minWidth: 160,
            padding: "5px 8px",
            fontSize: 12,
            color: "var(--text)",
            background: "var(--bg)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            outline: "none",
          }}
        >
          <option value="">{t("kanban.bindingAutomatic")}</option>
          {boardOptions.map((board) => (
            <option key={board.boardId} value={board.boardId} title={board.boardId}>
              {bindingBoardLabel(board.boardId, board.cardPrefix)}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-kanban-binding-save
          disabled={!state || saving}
          onClick={() => { void save(); }}
          style={{
            padding: "5px 12px",
            fontSize: 12,
            fontWeight: 600,
            color: state && !saving ? "var(--accent-contrast)" : "var(--text-dim)",
            background: state && !saving ? "var(--accent)" : "var(--bg-hover)",
            border: "none",
            borderRadius: 6,
            cursor: state && !saving ? "pointer" : "default",
          }}
        >
          {saving ? t("kanban.bindingSaving") : t("kanban.bindingSave")}
        </button>
      </div>
      {state?.boardsError && (
        <span data-kanban-binding-boards-error style={{ fontSize: 11, lineHeight: 1.5, color: "var(--text-dim)" }}>
          {t("kanban.bindingBoardsError", { error: state.boardsError })}
        </span>
      )}
      {error && (
        <span role="alert" data-kanban-binding-error style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--danger)" }}>
          {bindingErrorText(error, t)}
        </span>
      )}
    </div>
  );
}

export function BoardBindingDialog({ projectDir, projectName, onClose }: { projectDir: string; projectName: string; onClose(): void }) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const stop = listenForStackedDialogEscape(document, onClose);
    closeRef.current?.focus();
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(
    <div
      style={{ position: "fixed", inset: 0, zIndex: 600, background: "rgba(0,0,0,0.4)", display: "grid", placeItems: "center", padding: 16 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("kanban.bindingDialogTitle", { name: projectName })}
        style={{
          width: "min(440px, 100%)",
          maxHeight: "80dvh",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: 12,
          boxShadow: "0 18px 44px rgba(0,0,0,0.22)",
          overflow: "hidden",
        }}
      >
        <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8, padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
          <KanbanIcon size={14} />
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{t("kanban.bindingDialogTitle", { name: projectName })}</span>
          <span style={{ flex: 1 }} />
          <button
            ref={closeRef}
            type="button"
            className="file-viewer-icon-button"
            style={{ border: "none" }}
            aria-label={t("kanban.configureClose")}
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 12 }}>
          <BoardBindingSection projectDir={projectDir} />
        </div>
      </div>
    </div>,
    document.body,
  );
}

// -- lane configuration ----------------------------------------------------------

function LaneConfig({
  board,
  projectDir,
  projectName,
  error,
  initialFocus,
  onClose,
}: {
  board: KanbanBoardData;
  projectDir: string;
  projectName: string;
  error?: string;
  initialFocus?: "binding";
  onClose(): void;
}) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [newName, setNewName] = useState("");
  // The agent notice: the card line a run gets, and how often it is repeated.
  const boardNotice = kanbanBoardNotice(board);
  const [template, setTemplate] = useState(boardNotice.template);
  const [turns, setTurns] = useState(String(boardNotice.reminderTurns));
  useEffect(() => {
    setTemplate(boardNotice.template);
    setTurns(String(boardNotice.reminderTurns));
  }, [boardNotice.template, boardNotice.reminderTurns]);
  const saveTemplate = () => {
    const next = template.slice(0, KANBAN_NOTICE_TEMPLATE_MAX);
    setTemplate(next);
    if (next === boardNotice.template) return;
    kanbanSetNotice(projectDir, { template: next });
  };
  const saveTurns = () => {
    const parsed = Number.parseInt(turns, 10);
    const next = Number.isFinite(parsed) ? Math.min(KANBAN_REMINDER_TURNS_MAX, Math.max(0, parsed)) : boardNotice.reminderTurns;
    setTurns(String(next));
    if (next === boardNotice.reminderTurns) return;
    kanbanSetNotice(projectDir, { reminderTurns: next });
  };
  // A card to preview the line on: the newest one with a session, else the newest
  // card of any lane. No card on the board means there is nothing to show.
  const previewCard = board.cards.find((card) => card.sessionId !== null) ?? board.cards[board.cards.length - 1] ?? null;
  const preview = previewCard
    ? renderKanbanNoticeTemplate(template, kanbanNoticeValues(board.lanes, previewCard, kanbanCardKey(board, previewCard)))
    : "";
  // The card-key prefix: typed here, saved on Enter or blur like a lane's name.
  const [prefix, setPrefix] = useState(board.cardPrefix);
  useEffect(() => {
    setPrefix(board.cardPrefix);
  }, [board.cardPrefix]);
  const normalizedPrefix = normalizeKanbanPrefix(prefix);
  const savePrefix = () => {
    const next = normalizeKanbanPrefix(prefix);
    if (!next || next === board.cardPrefix) {
      // An invalid field springs back to what the board actually uses.
      if (!next) setPrefix(board.cardPrefix);
      return;
    }
    kanbanSetCardPrefix(projectDir, next);
  };

  // Drag reordering: a row's grip lifts it, the accent line shows where the
  // lane will land (never past the fixed backlog), and the up/down buttons
  // keep the same job for the keyboard. Touch holds the grip 350 ms first,
  // so a swipe still scrolls the dialog.
  const rowListRef = useRef<HTMLDivElement | null>(null);
  const laneDrag = useKanbanLaneDrag({
    laneIds: board.lanes.map((l) => l.id),
    elementOf: (id) => rowListRef.current?.querySelector<HTMLElement>(`[data-kanban-config-row="${CSS.escape(id)}"]`) ?? null,
    axis: "y",
    allowTouch: true,
    scrollElement: () => rowListRef.current,
    onReorder: (laneId, toIndex) => {
      kanbanReorderLane(projectDir, laneId, toIndex);
    },
  });
  const dragIndex = laneDrag.view.draggingLaneId ? board.lanes.findIndex((l) => l.id === laneDrag.view.draggingLaneId) : -1;
  const lineBefore = laneDrag.view.dropIndex !== null && dragIndex >= 0
    ? (laneDrag.view.dropIndex <= dragIndex ? laneDrag.view.dropIndex : laneDrag.view.dropIndex + 1)
    : null;
  const dragLane = laneDrag.view.draggingLaneId ? board.lanes.find((l) => l.id === laneDrag.view.draggingLaneId) ?? null : null;

  useEffect(() => {
    const stop = listenForStackedDialogEscape(document, onClose);
    closeRef.current?.focus();
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cardCount = (laneId: string) => cardsOfLane(board, laneId).length;

  return createPortal(
    <div
      style={{ position: "fixed", inset: 0, zIndex: 600, background: "rgba(0,0,0,0.4)", display: "grid", placeItems: "center", padding: 16 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("kanban.configureTitle", { name: projectName })}
        style={{
          width: "min(520px, 100%)",
          maxHeight: "80dvh",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: 12,
          boxShadow: "0 18px 44px rgba(0,0,0,0.22)",
          overflow: "hidden",
        }}
      >
        <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8, padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
          <KanbanIcon size={14} />
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{t("kanban.configureTitle", { name: projectName })}</span>
          <span style={{ flex: 1 }} />
          <button
            ref={closeRef}
            type="button"
            className="file-viewer-icon-button"
            style={{ border: "none" }}
            aria-label={t("kanban.configureClose")}
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        {error && (
          <p role="alert" data-kanban-configure-error style={{ flexShrink: 0, margin: 0, padding: "8px 14px", fontSize: 11.5, lineHeight: 1.5, color: "var(--danger)", borderBottom: "1px solid var(--border)" }}>
            {error}
          </p>
        )}
        <div
          ref={rowListRef}
          style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 6 }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingBottom: 10, borderBottom: "1px solid var(--border)" }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--text-dim)" }}>
              {t("kanban.configureCards")}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label htmlFor="kanban-card-prefix" style={{ fontSize: 11.5, color: "var(--text-muted)", flexShrink: 0 }}>
                {t("kanban.configurePrefix")}
              </label>
              <input
                id="kanban-card-prefix"
                value={prefix}
                maxLength={KANBAN_PREFIX_MAX}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPrefix(event.target.value.toUpperCase())}
                onBlur={savePrefix}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    savePrefix();
                    event.currentTarget.blur();
                  }
                }}
                style={{
                  width: 110,
                  padding: "5px 8px",
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                  letterSpacing: 0.4,
                  color: "var(--text)",
                  background: "var(--bg)",
                  border: `1px solid ${normalizedPrefix ? "var(--border)" : "#e5484d"}`,
                  borderRadius: 6,
                  outline: "none",
                }}
              />
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)" }}>
                {normalizedPrefix ? `${normalizedPrefix}-${board.nextCardNumber}` : t("kanban.configurePrefixInvalid")}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 11, lineHeight: 1.6, color: "var(--text-dim)" }}>
              {t("kanban.configurePrefixHint")}
              {board.cardPrefixAliases?.length ? ` ${t("kanban.configurePrefixAliases", { list: board.cardPrefixAliases.join(", ") })}` : ""}
            </p>
          </div>
          <BoardBindingSection projectDir={projectDir} focusOnMount={initialFocus === "binding"} />
          <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingBottom: 10, borderBottom: "1px solid var(--border)" }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: "uppercase", color: "var(--text-dim)" }}>
              {t("kanban.configureNotice")}
            </span>
            <textarea
              value={template}
              onChange={(event) => setTemplate(event.target.value)}
              onBlur={saveTemplate}
              onKeyDown={(event) => {
                // Enter keeps the newline; Ctrl/Cmd+Enter saves, as the lane rows do.
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              maxLength={KANBAN_NOTICE_TEMPLATE_MAX}
              rows={3}
              spellCheck={false}
              placeholder={t("kanban.configureNoticeTemplatePlaceholder", { default: KANBAN_NOTICE_TEMPLATE_DEFAULT })}
              aria-label={t("kanban.configureNoticeTemplate")}
              data-kanban-notice-template
              style={{
                width: "100%",
                minHeight: 54,
                resize: "vertical",
                padding: "6px 8px",
                fontSize: 11.5,
                lineHeight: 1.6,
                fontFamily: "var(--font-mono)",
                color: "var(--text-muted)",
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                outline: "none",
                boxSizing: "border-box",
              }}
            />
            <p style={{ margin: 0, fontSize: 11, lineHeight: 1.6, color: "var(--text-dim)" }}>
              {t("kanban.configureNoticeTemplateHint")}
            </p>
            {preview && (
              <p data-kanban-notice-preview style={{ margin: 0, padding: "6px 8px", fontSize: 11, lineHeight: 1.6, color: "var(--text-muted)", background: "var(--bg-hover)", borderRadius: 6, whiteSpace: "pre-wrap" }}>
                {preview}
              </p>
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label htmlFor="kanban-notice-turns" style={{ fontSize: 11.5, color: "var(--text-muted)", flexShrink: 0 }}>
                {t("kanban.configureNoticeReminder")}
              </label>
              <input
                id="kanban-notice-turns"
                value={turns}
                inputMode="numeric"
                autoComplete="off"
                onChange={(event) => setTurns(event.target.value.replace(/[^0-9]/g, ""))}
                onBlur={saveTurns}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveTurns();
                    event.currentTarget.blur();
                  }
                }}
                data-kanban-notice-turns
                style={{
                  width: 56,
                  padding: "5px 8px",
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                  textAlign: "center",
                  color: "var(--text)",
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  outline: "none",
                }}
              />
              <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{t("kanban.configureNoticeReminderUnit")}</span>
            </div>
            <p style={{ margin: 0, fontSize: 11, lineHeight: 1.6, color: "var(--text-dim)" }}>
              {t("kanban.configureNoticeReminderHint", { max: String(KANBAN_REMINDER_TURNS_MAX) })}
            </p>
          </div>
          {board.lanes.map((lane, index) => (
            <Fragment key={lane.id}>
              {lineBefore === index && <LaneDropLine />}
              <ConfigLaneRow
                lane={lane}
                index={index}
                isLast={index === board.lanes.length - 1}
                count={cardCount(lane.id)}
                dragged={laneDrag.view.draggingLaneId === lane.id}
                onGripPointerDown={(event) => laneDrag.beginDrag(event, lane.id)}
                onMoveUp={() => kanbanMoveLane(projectDir, lane.id, -1)}
                onMoveDown={() => kanbanMoveLane(projectDir, lane.id, 1)}
                onRename={(name) => kanbanRenameLane(projectDir, lane.id, name)}
                onEditDescription={(description) => kanbanEditLane(projectDir, lane.id, { description })}
                onEditInstructions={(instructions) => kanbanEditLane(projectDir, lane.id, { instructions })}
                onDelete={() => kanbanDeleteLane(projectDir, lane.id)}
              />
            </Fragment>
          ))}
          {lineBefore === board.lanes.length && <LaneDropLine />}
          <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && newName.trim()) {
                  kanbanAddLane(projectDir, newName);
                  setNewName("");
                }
              }}
              placeholder={t("kanban.configureNamePlaceholder")}
              style={{
                flex: 1,
                minWidth: 0,
                padding: "5px 8px",
                fontSize: 12,
                color: "var(--text)",
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                outline: "none",
              }}
            />
            <button
              type="button"
              disabled={!newName.trim()}
              onClick={() => {
                kanbanAddLane(projectDir, newName);
                setNewName("");
              }}
              style={{
                padding: "5px 12px",
                fontSize: 12,
                fontWeight: 600,
                color: newName.trim() ? "var(--accent-contrast)" : "var(--text-dim)",
                background: newName.trim() ? "var(--accent)" : "var(--bg-hover)",
                border: "none",
                borderRadius: 6,
                cursor: newName.trim() ? "pointer" : "default",
              }}
            >
              {t("kanban.configureAdd")}
            </button>
          </div>
          <p style={{ margin: "10px 0 0", fontSize: 11, lineHeight: 1.6, color: "var(--text-dim)" }}>{t("kanban.configureNote")}</p>
        </div>
      </div>
      {dragLane && (
        <LaneDragGhost
          label={dragLane.name}
          count={cardCount(dragLane.id)}
          ghostRef={laneDrag.view.ghostRef}
        />
      )}
    </div>,
    document.body,
  );
}

export function ConfigLaneRow({
  lane,
  index,
  isLast = false,
  count,
  dragged,
  onGripPointerDown,
  onMoveUp,
  onMoveDown,
  onRename,
  onEditDescription,
  onEditInstructions,
  onDelete,
}: {
  lane: KanbanLane;
  index: number;
  isLast?: boolean;
  count: number;
  /** The row is the drag's source: it dims while the ghost follows the pointer. */
  dragged: boolean;
  onGripPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onMoveUp(): void;
  onMoveDown(): void;
  onRename(name: string): void;
  onEditDescription(description: string): void;
  /** Saves the lane's model-facing instructions (empty clears). */
  onEditInstructions(instructions: string): void;
  onDelete(): void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(lane.name);
  const [description, setDescription] = useState(lane.description);
  const [instructions, setInstructions] = useState(lane.instructions ?? "");
  const removable = !lane.fixed && count === 0;
  const upDisabled = index <= 1 || lane.fixed;
  const downDisabled = lane.fixed || isLast;
  const saveDescription = () => {
    const current = lane.description ?? "";
    if (description.trim() !== current.trim()) onEditDescription(description.trim());
    else if (description !== current) setDescription(current);
  };
  const saveInstructions = () => {
    const current = lane.instructions ?? "";
    if (instructions.trim() !== current.trim()) onEditInstructions(instructions.trim());
    else if (instructions !== current) setInstructions(current);
  };

  return (
    <div
      data-kanban-config-row={lane.id}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "4px 8px",
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--bg)",
        opacity: dragged ? 0.35 : 1,
        transition: "opacity 0.12s",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      {lane.fixed ? (
        <span style={{ flexShrink: 0, width: 14, display: "grid", placeItems: "center", color: "var(--text-dim)" }} aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        </span>
      ) : (
        <div
          role="button"
          aria-label={`${t("kanban.configureDrag")} — ${lane.name}`}
          title={t("kanban.configureDrag")}
          onPointerDown={(event) => {
            event.preventDefault();
            onGripPointerDown(event);
          }}
          style={{
            flexShrink: 0,
            width: 14,
            height: 18,
            display: "grid",
            placeItems: "center",
            cursor: "grab",
            touchAction: "none",
            color: "var(--text-dim)",
            borderRadius: 3,
          }}
        >
          <GripIcon />
        </div>
      )}
      <GhostButton width={20} size={11} disabled={upDisabled} title={t("kanban.configureMoveUp")} ariaLabel={`${t("kanban.configureMoveUp")} — ${lane.name}`} onClick={(e) => { e.stopPropagation(); onMoveUp(); }} icon={
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15" /></svg>
      } />
      <GhostButton width={20} size={11} disabled={downDisabled} title={t("kanban.configureMoveDown")} ariaLabel={`${t("kanban.configureMoveDown")} — ${lane.name}`} onClick={(e) => { e.stopPropagation(); onMoveDown(); }} icon={
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
      } />
      {lane.fixed ? (
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)", flex: 1 }}>{lane.name}</span>
      ) : (
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft.trim() && draft !== lane.name) onRename(draft);
            else setDraft(lane.name);
          }}
          onKeyDown={(event) => { if (event.key === "Enter") (event.target as HTMLInputElement).blur(); }}
          aria-label={t("kanban.configureNamePlaceholder")}
          style={{
            flex: 1,
            minWidth: 0,
            padding: "4px 8px",
            fontSize: 12,
            fontWeight: 600,
            color: "var(--text)",
            background: "var(--bg-panel)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            outline: "none",
          }}
        />
      )}
      <span style={{ fontSize: 10.5, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
        {t("kanban.configureLaneCount", { count })}
      </span>
      <span style={{ flex: 1 }} />
      <GhostButton
        width={20}
        size={12}
        disabled={!removable}
        title={removable ? t("kanban.configureRemove") : t("kanban.configureRemoveBlocked", { count })}
        ariaLabel={`${t("kanban.configureRemove")} — ${lane.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        icon={
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
          </svg>
        }
      />
      </div>
      {!lane.fixed && (
        <>
          <input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            onBlur={saveDescription}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                (event.target as HTMLInputElement).blur();
              }
            }}
            placeholder={t("kanban.detailDescription")}
            aria-label={`${t("kanban.detailDescription")} — ${lane.name}`}
            data-kanban-lane-description={lane.id}
            style={{
              margin: "0 2px 2px 34px",
              width: "calc(100% - 36px)",
              padding: "5px 8px",
              fontSize: 11.5,
              lineHeight: 1.5,
              fontFamily: "inherit",
              color: "var(--text-muted)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              outline: "none",
            }}
          />
          <textarea
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            onBlur={saveInstructions}
            onKeyDown={(event) => {
              // Enter keeps the newline; Ctrl/Cmd+Enter saves, as the name field's Enter does.
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                (event.target as HTMLTextAreaElement).blur();
              }
            }}
            maxLength={KANBAN_LANE_INSTRUCTIONS_MAX}
            rows={2}
            placeholder={t("kanban.configureInstructionsPlaceholder")}
            aria-label={`${t("kanban.configureInstructionsPlaceholder")} — ${lane.name}`}
            data-kanban-lane-instructions={lane.id}
            style={{
              margin: "0 2px 2px 34px",
              width: "calc(100% - 36px)",
              minHeight: 38,
              resize: "vertical",
              padding: "5px 8px",
              fontSize: 11.5,
              lineHeight: 1.5,
              fontFamily: "inherit",
              color: "var(--text-muted)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              outline: "none",
            }}
          />
        </>
      )}
    </div>
  );
}

export function BoardNotice({ error, onRetry, onChooseBoard }: { error?: string; onRetry(): void; onChooseBoard?(): void }) {
  const { t } = useI18n();
  const message = error?.trim() || t("kanban.loadFailed");
  const buttonStyle: React.CSSProperties = {
    flexShrink: 0,
    height: 22,
    padding: "0 10px",
    fontSize: 11,
    color: "var(--text)",
    background: "var(--bg-panel)",
    border: "1px solid var(--border)",
    borderRadius: 6,
    cursor: "pointer",
  };
  return (
    <div
      role="alert"
      title={message}
      style={{
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 8,
        minHeight: 30,
        padding: "6px 12px",
        fontSize: 11.5,
        color: "var(--danger)",
        background: "color-mix(in srgb, var(--danger) 8%, var(--bg))",
        borderBottom: "1px solid color-mix(in srgb, var(--danger) 30%, var(--border))",
      }}
    >
      <span style={{ flex: 1, minWidth: 0, lineHeight: 1.5, overflowWrap: "anywhere" }}>{message}</span>
      {onChooseBoard && (
        <button type="button" data-kanban-choose-board onClick={onChooseBoard} style={buttonStyle}>
          {t("kanban.bindingChooseBoard")}
        </button>
      )}
      <button type="button" onClick={onRetry} style={buttonStyle}>
        {t("kanban.retry")}
      </button>
    </div>
  );
}

/** The frame of the board (header, content area) while there is no board to draw: the lanes arrive into the same box. */
function BoardShell({ projectName, query, onQueryChange, onConfigure, boardSource, children }: Pick<KanbanBoardProps, "projectName" | "query" | "onQueryChange" | "boardSource"> & { onConfigure?: () => void; children: React.ReactNode }) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  return (
    <div className="kanban-board" style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)", minWidth: 0 }}>
      <KanbanSearchStyles />
      <header className="kanban-board-header">
        <div className="kanban-board-heading">
          <KanbanIcon size={15} style={{ color: "var(--accent)" }} />
          <span className="kanban-board-name" title={projectName}>{projectName}</span>
          {boardSource && onConfigure && <BoardBindingChip source={boardSource} onOpen={onConfigure} />}
        </div>
        <KanbanSearchField query={query} onQueryChange={onQueryChange} disabled />
        <button type="button" className="kanban-board-configure" disabled={!onConfigure} onClick={onConfigure} aria-label={t("kanban.boardConfigure")}
          style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 28, padding: "0 10px", fontSize: 11.5, color: onConfigure ? "var(--text-muted)" : "var(--text-dim)", background: "none", border: "1px solid var(--border)", borderRadius: 7, cursor: onConfigure ? "pointer" : "default" }}>
          <span aria-hidden="true" style={{ display: "inline-block", width: 12 }}>…</span>{!mobile && t("kanban.boardConfigure")}
        </button>
      </header>
      {children}
    </div>
  );
}

export function KanbanBoard(props: KanbanBoardProps) {
  const { board, projectDir, projectName } = props;
  const { t } = useI18n();
  const { status, error, retry } = useKanbanBoardStatus(projectDir);
  const resolvedSource = useKanbanBoardSource(projectDir);
  const boardSource = resolvedSource ?? (status === "error" ? { mode: "none" as const, remoteUrl: null } : null);
  const [bindingOpen, setBindingOpen] = useState(false);
  const openBinding = () => setBindingOpen(true);
  const notice = status === "error"
    ? <BoardNotice error={error ?? ""} onRetry={retry} onChooseBoard={openBinding} />
    : null;
  const bindingDialog = bindingOpen
    ? <BoardBindingDialog projectDir={projectDir} projectName={projectName} onClose={() => setBindingOpen(false)} />
    : null;
  if (board) {
    return (
      <>
        <KanbanBoardView {...props} board={board} boardSource={boardSource} notice={notice} boardError={error} />
        {bindingDialog}
      </>
    );
  }
  return (
    <BoardShell projectName={projectName} query={props.query} onQueryChange={props.onQueryChange} boardSource={boardSource} onConfigure={status === "error" ? openBinding : undefined}>
      {notice}
      {status === "error" ? null : (
        <div role="status" style={{ padding: "14px 16px", fontSize: 12, color: "var(--text-dim)" }}>
          {t("kanban.loadingBoard")}
        </div>
      )}
      {bindingDialog}
    </BoardShell>
  );
}

export function KanbanBoardView(props: KanbanBoardProps & { board: KanbanBoardData; notice: React.ReactNode; boardError?: string }) {
  const { board, projectDir, projectName, boardSource, sessions, runningSessionIds, awaitingInputSessionIds, unreadSessionIds, highlightCardId, query, onQueryChange, onOpenSession, onStartSession, onOpenCard, onNewCard, notice, boardError } = props;
  const { t } = useI18n();
  const mobile = useIsMobile();
  // One lane at a time on phones: the column row is 240px-wide columns, and a
  // half-visible neighbour reads as a broken board. A tab strip switches lanes.
  const [mobileLaneId, setMobileLaneId] = useState<string | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [configFocusBinding, setConfigFocusBinding] = useState(false);
  const openConfig = (focusBinding = false) => {
    setConfigFocusBinding(focusBinding);
    setConfigOpen(true);
  };
  const [formFor, setFormFor] = useState<{ laneId: string; cardId: string | null } | null>(null);
  const search = useMemo(() => searchKanbanBoard(board, query, formFor?.cardId), [board, query, formFor?.cardId]);
  const filtering = search.active;
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const clearSearch = () => {
    onQueryChange("");
    searchInputRef.current?.focus({ preventScroll: true });
  };
  const [menuFor, setMenuFor] = useState<{ cardId: string; anchor: DOMRect; ignoreOutsideUntil?: number } | null>(null);
  const [linkFor, setLinkFor] = useState<{ cardId: string; anchor: DOMRect } | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  // The lane drag reorders the columns: a column header is the handle, the
  // accent line shows where the lane will land (never past the fixed
  // backlog), and the release posts reorder-lane.
  const laneDrag = useKanbanLaneDrag({
    laneIds: board.lanes.map((l) => l.id),
    // The columns carry data-kanban-lane (the card drag hit-tests it too).
    elementOf: (id) => rowRef.current?.querySelector<HTMLElement>(`[data-kanban-lane="${CSS.escape(id)}"]`) ?? null,
    axis: "x",
    scrollElement: () => rowRef.current,
    onReorder: (laneId, toIndex) => {
      kanbanReorderLane(projectDir, laneId, toIndex);
    },
  });
  const laneDragIndex = laneDrag.view.draggingLaneId ? board.lanes.findIndex((l) => l.id === laneDrag.view.draggingLaneId) : -1;
  // The line for final index `to` sits before the original column `to` when
  // the drag starts to its right, and before column `to + 1` when to its left
  // (`to + 1 === lanes.length` = after the last column).
  const laneLineBefore = laneDrag.view.dropIndex !== null && laneDragIndex >= 0
    ? (laneDrag.view.dropIndex <= laneDragIndex ? laneDrag.view.dropIndex : laneDrag.view.dropIndex + 1)
    : null;
  const laneDragLane = laneDrag.view.draggingLaneId ? board.lanes.find((l) => l.id === laneDrag.view.draggingLaneId) ?? null : null;
  // A brief accent ring on the card right after it moves.
  const [flashId, setFlashId] = useState<string | null>(null);
  const setHighlightFlash = useCallback((cardId: string) => {
    setFlashId(cardId);
    window.setTimeout(() => setFlashId((current) => (current === cardId ? null : current)), 1600);
  }, []);

  // The card's drag (all lanes visible) or its held-press menu (the phone's
  // one-lane view, where no target lane is on screen). "Move to" in the card
  // menu is the keyboard and accessibility path for the same move-card write.
  const drag = useKanbanCardDrag({
    mode: mobile ? "menu" : "drag",
    enabled: mobile || !filtering,
    cards: board.cards,
    laneIds: board.lanes.map((lane) => lane.id),
    rowRef,
    boardRef,
    ghostRef,
    onMove: (cardId, laneId, beforeCardId) => {
      if (filtering) return;
      // A move the rules already refuse bounces back with no write; the
      // lane's red marking said why during the drag. A drop inside the source
      // lane is a reorder (and a no-op when it lands where it already was).
      const card = board.cards.find((c) => c.id === cardId);
      const lane = board.lanes.find((l) => l.id === laneId);
      if (!card || !lane || (card.laneId !== laneId && !canRestInLane(card, lane))) return;
      if (kanbanMoveCard(projectDir, cardId, laneId, beforeCardId)) setHighlightFlash(cardId);
    },
    onLongPress: (cardId, anchor) => {
      const card = board.cards.find((c) => c.id === cardId);
      if (card) setMenuFor({ cardId: card.id, anchor, ignoreOutsideUntil: performance.now() + 600 });
    },
  });

  const sessionIds = useMemo(() => new Set(sessions.map((s) => s.id)), [sessions]);
  // Which cards a sub-agent does: the chip says so, and never claims its card
  // through it (the board opens that session's read-only transcript).
  const subagents = useMemo(
    () => new Map(
      sessions
        .filter((session) => session.relation?.kind === "subagent")
        .map((session) => [session.id, session.relation?.kind === "subagent" ? session.relation.profile ?? null : null] as const),
    ),
    [sessions],
  );
  // The lane the phone shows must stay put: the arrival highlight is cleared
  // 2.4 s after landing (AppShell's board highlight timer), and that clear must
  // not drag the view back to the first lane that happens to hold cards.
  const shownLaneRef = useRef<string | null>(null);
  const activeMobileLane = useMemo(() => {
    if (!mobile) return null;
    if (mobileLaneId && board.lanes.some((l) => l.id === mobileLaneId)) return mobileLaneId;
    // Arrival with a card (the strip's View board, the sidebar ring): open its lane.
    const jump = board.cards.find((c) => c.id === highlightCardId);
    if (jump && board.lanes.some((l) => l.id === jump.laneId)) return jump.laneId;
    // Then keep whatever lane is already open: the highlight above is transient.
    if (shownLaneRef.current && board.lanes.some((l) => l.id === shownLaneRef.current)) return shownLaneRef.current;
    return board.lanes.find((l) => cardsOfLane(board, l.id).length > 0)?.id ?? board.lanes[0]?.id ?? null;
  }, [mobile, mobileLaneId, board, highlightCardId]);
  useEffect(() => {
    if (activeMobileLane) shownLaneRef.current = activeMobileLane;
  }, [activeMobileLane]);
  const sessionOptions = useMemo(
    () => kanbanSessionOptions(sessions, runningSessionIds),
    [sessions, runningSessionIds],
  );

  const menuCard = menuFor ? board.cards.find((c) => c.id === menuFor.cardId) ?? null : null;
  const linkCard = linkFor ? board.cards.find((c) => c.id === linkFor.cardId) ?? null : null;

  /**
   * A real resize (a phone turning, a window dragged) leaves the open menu's
   * and picker's anchor rectangles pointing at nothing, so both close. The
   * soft keyboard's own resizes must not count — the picker's filter field
   * raises one, and closing on its animation is the popup opening and
   * vanishing at once
   * (lib/soft-keyboard.ts). The popups re-place themselves for those.
   */
  const viewportSizeRef = useRef<ViewportSize | null>(null);
  useEffect(() => {
    if (!menuFor && !linkFor) {
      viewportSizeRef.current = null;
      return;
    }
    viewportSizeRef.current ??= readViewport();
    const onResize = () => {
      const next = readViewport();
      const previous = viewportSizeRef.current;
      viewportSizeRef.current = next;
      if (previous && !isRealResize(previous, next)) return;
      setMenuFor(null);
      setLinkFor(null);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [menuFor, linkFor]);

  const openMenu = useCallback((anchor: DOMRect, card: KanbanCard) => {
    setLinkFor(null);
    setMenuFor({ cardId: card.id, anchor });
  }, []);
  const openLink = useCallback((anchor: DOMRect, card: KanbanCard) => {
    setMenuFor(null);
    setLinkFor({ cardId: card.id, anchor });
  }, []);
  const openForm = useCallback((laneId: string, card: KanbanCard | null) => {
    // The shell opens the detail tab instead (the card's one editor): a card
    // opens as itself, a lane's "+" opens a draft in that lane.
    if (card && onOpenCard) {
      onOpenCard(card.id, card.title);
      return;
    }
    if (!card && onNewCard) {
      onNewCard(laneId);
      return;
    }
    setFormFor((current) => {
      // Clicking the same "+" (or card) again closes the open form.
      if (current?.laneId === laneId && (current.cardId ?? null) === (card?.id ?? null)) return null;
      return { laneId, cardId: card?.id ?? null };
    });
  }, [onNewCard, onOpenCard]);

  const menuEntries: MenuEntry[] = useMemo(() => {
    if (!menuCard) return [];
    const sessionGone = menuCard.sessionId !== null && !sessionIds.has(menuCard.sessionId);
    const entries: MenuEntry[] = [];
    if (menuCard.sessionId) {
      entries.push({
        id: "open",
        label: t("kanban.menuOpenSession"),
        icon: <ChatIcon />,
        disabled: sessionGone,
        disabledTitle: t("kanban.menuSessionGone"),
        onSelect: () => onOpenSession(menuCard.sessionId!, menuCard.sessionTitle ?? menuCard.title),
      });
      entries.push({
        id: "unlink",
        label: t("kanban.menuUnlink"),
        icon: <LinkIcon />,
        onSelect: () => kanbanUnlinkCard(projectDir, menuCard.id),
      });
    } else {
      const backlogLane = board.lanes.find((l) => l.id === menuCard.laneId)?.fixed;
      entries.push({
        id: "start",
        label: t("kanban.menuStartSession"),
        icon: <ChatIcon />,
        onSelect: () => onStartSession(menuCard),
      });
      // The backlog never takes a session, so linking is a dead end there —
      // "Start session" is its cards' only path into one.
      if (!backlogLane) {
        entries.push({
          id: "link",
          label: t("kanban.menuLink"),
          icon: <LinkIcon />,
          disabled: sessionOptions.length === 0,
          disabledTitle: t("kanban.cardFormSessionRequired"),
          onSelect: () => {
            if (menuFor) setLinkFor({ cardId: menuCard.id, anchor: menuFor.anchor });
          },
        });
      }
    }
    entries.push({
      id: "edit",
      label: t("kanban.menuEdit"),
      onSelect: () => openForm(menuCard.laneId, menuCard),
    });
    // The card's key is what a commit message, a branch name or a prompt
    // carries: one click, no retyping.
    entries.push({
      id: "copy-key",
      label: t("kanban.menuCopyKey", { key: kanbanCardKey(board, menuCard) }),
      onSelect: () => {
        void copyText(kanbanCardKey(board, menuCard));
      },
    });
    // Ordering inside the lane: the keyboard and phone peer of dropping a card
    // between two others (a drag cannot cross lanes on a phone's one-lane view).
    const laneCards = cardsOfLane(board, menuCard.laneId);
    const position = laneCards.findIndex((c) => c.id === menuCard.id);
    const previous = position > 0 ? laneCards[position - 1] : null;
    // One step down = before the card two places later; no such card = the end.
    const twoDown = position >= 0 ? laneCards[position + 2] : undefined;
    entries.push({
      id: "move-up",
      label: t("kanban.menuMoveUp"),
      icon: <ChevronIcon direction="up" />,
      disabled: filtering || !previous,
      disabledTitle: filtering ? t("kanban.searchReorderDisabled") : undefined,
      onSelect: () => {
        if (!filtering && previous && kanbanMoveCard(projectDir, menuCard.id, menuCard.laneId, previous.id)) setHighlightFlash(menuCard.id);
      },
    });
    entries.push({
      id: "move-down",
      label: t("kanban.menuMoveDown"),
      icon: <ChevronIcon direction="down" />,
      disabled: filtering || position < 0 || position >= laneCards.length - 1,
      disabledTitle: filtering ? t("kanban.searchReorderDisabled") : undefined,
      onSelect: () => {
        if (!filtering && position >= 0 && position < laneCards.length - 1) {
          kanbanMoveCard(projectDir, menuCard.id, menuCard.laneId, twoDown?.id ?? null);
          setHighlightFlash(menuCard.id);
        }
      },
    });
    // "Move to {lane}" moves the card to another lane: the board's rules gate
    // the entries — a sessionless card only rests in the backlog, a card with a
    // session never does.
    const unlinked = menuCard.sessionId === null;
    for (const lane of board.lanes) {
      if (lane.id === menuCard.laneId) continue;
      const refused = unlinked ? !lane.fixed : lane.fixed;
      entries.push({
        id: `move-${lane.id}`,
        label: t("kanban.menuMoveTo", { lane: lane.name }),
        disabled: refused,
        disabledTitle: refused ? (unlinked ? t("kanban.menuMoveToSessionless") : t("kanban.backlogNoSessions")) : undefined,
        icon: (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" />
          </svg>
        ),
        onSelect: () => {
          if (kanbanMoveCard(projectDir, menuCard.id, lane.id)) setHighlightFlash(menuCard.id);
        },
      });
    }
    entries.push({
      id: "delete",
      label: t("kanban.menuDelete"),
      danger: true,
      onSelect: () => {
        kanbanDeleteCard(projectDir, menuCard.id);
        setFormFor((current) => (current?.cardId === menuCard.id ? null : current));
      },
    });
    return entries;
  }, [menuCard, board, filtering, sessionIds, sessionOptions, menuFor, projectDir, t, onOpenSession, onStartSession, openForm, setHighlightFlash]);

  const dragView = drag.view;

  return (
    <div
      ref={boardRef}
      className="kanban-board"
      onClickCapture={drag.onClickCapture}
      onPointerDownCapture={drag.onPointerDownCapture}
      style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)", minWidth: 0, position: "relative" }}
    >
      <style>{`
        @keyframes kanban-card-in {
          from { opacity: 0; transform: translateY(3px); }
          to { opacity: 1; transform: translateY(0); }
        }
        /* No fill-mode: with "both" the animation's final opacity:1 kept beating
           the inline one, so the dragged card never dimmed and the Done lane
           never dimmed either. */
        [data-kanban-card] { animation: kanban-card-in 140ms ease-out; }
        @media (prefers-reduced-motion: reduce) {
          [data-kanban-card] { animation: none; }
        }
      `}</style>
      <KanbanSearchStyles />
      <header className="kanban-board-header">
        <div className="kanban-board-heading">
          <KanbanIcon size={15} style={{ color: "var(--accent)" }} />
          <span className="kanban-board-name" title={projectName}>{projectName}</span>
          <span className="kanban-board-count" data-kanban-board-summary role="status" aria-atomic="true">
            {filtering ? t("kanban.searchCount", { matched: search.matched, total: search.total }) : t("kanban.boardTasks", { count: search.total })}
          </span>
          {boardSource && <BoardBindingChip source={boardSource} onOpen={() => openConfig(true)} />}
        </div>
        <KanbanSearchField query={query} onQueryChange={onQueryChange} inputRef={searchInputRef} />
        <button
          type="button"
          className="kanban-board-configure"
          aria-label={t("kanban.boardConfigure")}
          title={t("kanban.boardConfigure")}
          onClick={() => openConfig(false)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            height: 28,
            padding: "0 10px",
            fontSize: 11.5,
            color: "var(--text-muted)",
            background: "none",
            border: "1px solid var(--border)",
            borderRadius: 7,
            cursor: "pointer",
            flexShrink: 0,
            transition: "color 0.12s, background 0.12s",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-muted)"; }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.09a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          {!mobile && t("kanban.boardConfigure")}
        </button>
      </header>
      {notice}
      {filtering && search.matched === 0 && (
        <div data-kanban-no-results className="kanban-search-empty">
          {t("kanban.searchNoResults")} <button type="button" className="kanban-search-link" onClick={clearSearch}>{t("kanban.searchClear")}</button>
        </div>
      )}
      {mobile && activeMobileLane && (
        <div style={{ flexShrink: 0, display: "flex", gap: 6, padding: "8px 12px 0", overflowX: "auto", scrollbarWidth: "none" }}>
          {search.lanes.map(({ lane, cards, total }) => {
            const count = cards.length;
            const active = lane.id === activeMobileLane;
            return (
              <button
                key={lane.id}
                type="button"
                aria-pressed={active}
                onClick={() => setMobileLaneId(lane.id)}
                style={{
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 26,
                  padding: "0 10px",
                  fontSize: 11,
                  fontWeight: 600,
                  borderRadius: 999,
                  border: `1px solid ${active ? "color-mix(in srgb, var(--accent) 45%, transparent)" : "var(--border)"}`,
                  background: active ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "none",
                  color: active ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer",
                }}
              >
                {lane.name}
                {(filtering || count > 0) && <span style={{ fontSize: 10, color: active ? "var(--accent)" : "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>{filtering ? `${count}/${total}` : count}</span>}
              </button>
            );
          })}
        </div>
      )}
      <div
        ref={rowRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowX: "auto",
          overflowY: "hidden",
          display: "flex",
          alignItems: "stretch",
          gap: 10,
          padding: "12px 12px 12px",
        }}
      >
        {search.lanes.filter(({ lane }) => !mobile || lane.id === activeMobileLane).map((laneSearch) => {
          const { lane } = laneSearch;
          const matchingLane = search.lanes.find((entry) => entry.cards.length > 0 && entry.lane.id !== lane.id)?.lane;
          const laneIndex = board.lanes.findIndex((l) => l.id === lane.id);
          // From pick-up, every lane the move-card rules refuse for the card
          // in flight shows itself undroppable (the source lane excepted —
          // dropping back is a no-op, not a refusal).
          const dragCard = dragView ? board.cards.find((c) => c.id === dragView.cardId) : undefined;
          const dragInvalid = dragView !== null && dragCard !== undefined && lane.id !== dragCard.laneId && !canRestInLane(dragCard, lane);
          return (
          <Fragment key={lane.id}>
            {laneLineBefore === laneIndex && <ColumnDropLine />}
          <LaneColumn
            search={laneSearch}
            query={query}
            matchingLane={matchingLane}
            onShowMatchingLane={() => { if (matchingLane) setMobileLaneId(matchingLane.id); }}
            projectDir={projectDir}
            lane={lane}
            isLast={laneIndex === board.lanes.length - 1}
            sessions={sessions}
            cardPrefix={board.cardPrefix}
            runningIds={runningSessionIds}
            awaitingIds={awaitingInputSessionIds}
            unreadIds={unreadSessionIds}
            sessionIds={sessionIds}
            subagents={subagents}
            highlightCardId={flashId ?? highlightCardId ?? null}
            form={formFor}
            onOpenForm={openForm}
            onOpenMenu={openMenu}
            onOpenLinkPicker={openLink}
            onOpenSession={onOpenSession}
            onOpenCard={onOpenCard ? (target) => onOpenCard(target.id, target.title) : undefined}
            mobile={mobile}
            dropTarget={dragView !== null && dragView.phase === "dragging" && dragView.laneId === lane.id && !dragInvalid}
            dropBefore={dragView?.laneId === lane.id ? dragView.beforeCardId : null}
            invalid={dragInvalid}
            invalidReason={dragInvalid && dragCard ? (dragCard.sessionId === null ? t("kanban.menuMoveToSessionless") : t("kanban.backlogNoSessions")) : null}
            dragSourceCardId={dragView?.phase === "dragging" ? dragView.cardId : null}
            onCardPointerDown={drag.handlers.onPointerDown}
            onCardTouchMove={drag.handlers.onTouchMove}
            laneDragging={laneDrag.view.draggingLaneId === lane.id}
            onLaneHeaderPointerDown={(event, l) => laneDrag.beginDrag(event, l.id)}
          />
          </Fragment>
          );
        })}
        {laneLineBefore === board.lanes.length && <ColumnDropLine />}
      </div>
      {/* The dragged card's clone lives here: the drag hook fills and moves it. */}
      <div
        ref={ghostRef}
        style={{
          position: "absolute",
          zIndex: 660,
          pointerEvents: "none",
          display: dragView?.phase === "dragging" ? "block" : "none",
        }}
      />
      {laneDragLane && (
        <LaneDragGhost
          label={laneDragLane.name}
          count={cardsOfLane(board, laneDragLane.id).length}
          ghostRef={laneDrag.view.ghostRef}
        />
      )}
      {menuFor && menuCard && (
        <CardMenu anchor={menuFor.anchor} entries={menuEntries} ignoreOutsideUntil={menuFor.ignoreOutsideUntil ?? 0} onClose={() => setMenuFor(null)} />
      )}
      {linkFor && linkCard && (
        <SessionPicker
          anchor={linkFor.anchor}
          options={sessionOptions}
          placeholder={t("kanban.cardFormSessionPlaceholder")}
          onPick={(option) => kanbanLinkCard(projectDir, linkCard.id, option.id, option.title)}
          onClose={() => setLinkFor(null)}
        />
      )}
      {configOpen && <LaneConfig board={board} projectDir={projectDir} projectName={projectName} error={boardError} initialFocus={configFocusBinding ? "binding" : undefined} onClose={() => setConfigOpen(false)} />}
    </div>
  );
}
