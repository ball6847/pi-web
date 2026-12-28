import { useEffect, useMemo, useRef, useState } from "react";
import {
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import * as Tooltip from "@radix-ui/react-tooltip";
import { motion } from "motion/react";
import { Columns3, LayoutGrid, Search, Settings as SettingsIcon, type LucideIcon } from "lucide-react";
import { keyOf, withCardParam } from "./lib/board";
import { useBoards } from "./lib/boards-data";
import { useUiStore } from "./lib/store";
import { MutationErrorNotice } from "./lib/ui/MutationErrorNotice";
import { LoginScreen } from "./features/auth/LoginScreen";
import { BoardPage } from "./features/board/BoardPage";
import { BoardConfigDialog } from "./features/board-config/BoardConfigDialog";
import { BoardsPage } from "./features/boards/BoardsPage";
import { BoardsSidebar } from "./features/boards/BoardsSidebar";
import { NewBoardDialog } from "./features/boards/NewBoardDialog";
import { CardDetailSheet } from "./features/card-detail/CardDetailSheet";
import { useOpenCard } from "./features/card-detail/useOpenCard";
import { ComposeCardSheet } from "./features/compose/ComposeCardSheet";
import { SearchPage } from "./features/search/SearchPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { ThemeSwitch } from "./features/theme/ThemeSwitch";
import type { Board, Card } from "./types";

const NAV: { to: string; label: string; Icon: LucideIcon }[] = [
  { to: "/boards", label: "Boards", Icon: LayoutGrid },
  { to: "/board", label: "Board", Icon: Columns3 },
  { to: "/search", label: "Search", Icon: Search },
  { to: "/settings", label: "Settings", Icon: SettingsIcon },
];

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const authed = useUiStore((s) => s.authed);
  const setAuthed = useUiStore((s) => s.setAuthed);
  const mode = useUiStore((s) => s.mode);
  const setMode = useUiStore((s) => s.setMode);
  const selected = useUiStore((s) => s.selected);
  const setSelected = useUiStore((s) => s.setSelected);
  const [searchParams, setSearchParams] = useSearchParams();
  const { openCard, closeCard } = useOpenCard();
  const routeSlug = location.pathname.match(/^\/board\/(.+)$/)?.[1];
  const [configOpen, setConfigOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const [showNewCard, setShowNewCard] = useState(false);
  const [composeLane, setComposeLane] = useState("backlog");
  const [showNewBoard, setShowNewBoard] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showNewCard) setShowNewCard(false);
      else if (selected) closeCard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showNewCard, selected, closeCard]);

  const boardsQuery = useBoards();
  const boards = useMemo(() => boardsQuery.data?.boards ?? [], [boardsQuery.data]);
  // A malformed escape in a pasted slug must not throw during render (F-007).
  let decodedSlug = routeSlug ?? "";
  if (routeSlug) {
    try {
      decodedSlug = decodeURIComponent(routeSlug);
    } catch {
      decodedSlug = routeSlug;
    }
  }
  const boardId = routeSlug ? decodedSlug : (boards[0]?.id ?? "");
  const board = boards.find((b) => b.id === boardId) ?? boards[0];
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  // An expired session (401) returns to login instead of a misleading
  // empty-board screen (F-004).
  const boardsErrorStatus = (boardsQuery.error as { status?: number } | null)?.status;
  useEffect(() => {
    if (boardsErrorStatus === 401) setAuthed(false);
  }, [boardsErrorStatus, setAuthed]);

  // An unknown slug redirects to the first real board instead of silently
  // rendering it under the wrong URL (F-007). A resolvable ?card= is left
  // for the card-sync effect below, which navigates to that card's board.
  useEffect(() => {
    if (!routeSlug || boards.length === 0) return;
    if (boards.some((b) => b.id === boardId)) return;
    if (searchParams.get("card")) return;
    navigate(`/board/${boards[0].id}`, { replace: true });
  }, [routeSlug, boards, boardId, navigate, searchParams]);

  // The URL holds the open card and list mode. A refresh or a pasted link
  // restores both from the card and view params. openCard, closeCard, and
  // applyMode write the URL. This effect reads the params and restores the
  // open card and mode.
  useEffect(() => {
    if (!location.pathname.startsWith("/board/")) return;
    const nextMode = searchParams.get("view") === "list" ? "list" : "board";
    if (nextMode !== mode) setMode(nextMode);
    const cardKey = searchParams.get("card");
    if (!cardKey) {
      if (selected) setSelected(null);
      return;
    }
    if (boards.length === 0) return;
    let cardMatch: { board: Board; card: Card } | null = null;
    for (const boardCandidate of boards) {
      const card = boardCandidate.cards.find(
        (candidateCard) => keyOf(boardCandidate, candidateCard) === cardKey,
      );
      if (card) {
        cardMatch = { board: boardCandidate, card };
        break;
      }
    }
    if (!cardMatch) {
      // An unmatched ?card= must not linger in the URL (F-007).
      if (selected) setSelected(null);
      setSearchParams((prev) => withCardParam(prev, null), { replace: true });
      return;
    }
    if (selected?.cardId === cardMatch.card.id && selected?.boardId === cardMatch.board.id) return;
    if (cardMatch.board.id !== boardId)
      navigate(`/board/${cardMatch.board.id}?${searchParams.toString()}`, { replace: true });
    setSelected({ boardId: cardMatch.board.id, cardId: cardMatch.card.id });
  }, [
    boards,
    boardId,
    location.pathname,
    mode,
    navigate,
    searchParams,
    selected,
    setMode,
    setSelected,
    setSearchParams,
  ]);

  function copyKey(b: Board, card: Card, e: { stopPropagation: () => void }) {
    e.stopPropagation();
    const cardKey = keyOf(b, card);
    if (!navigator.clipboard) return;
    // "Copied" shows only once the write actually lands (F-008), and a
    // re-copy restarts its dismissal timer (F-011).
    void navigator.clipboard
      .writeText(cardKey)
      .then(() => {
        setCopiedKey(cardKey);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopiedKey(""), 1400);
      })
      .catch(() => undefined);
  }
  function logout() {
    setAuthed(false);
    closeCard();
  }

  if (!authed) {
    return (
      <div className="login-wrap">
        <div className="login-theme">
          <ThemeSwitch />
        </div>
        <LoginScreen />
      </div>
    );
  }

  // A failed boards query is not an empty board list: say so, and offer
  // the two recoveries (retry, log out) instead of "No boards yet" (F-004).
  if (boardsQuery.isError && !board) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h1>Couldn't load boards</h1>
          <p className="subtitle">{boardsQuery.error.message}</p>
          <div className="dialog-actions start">
            <button className="primary" onClick={() => void boardsQuery.refetch()}>
              Retry
            </button>
            <button className="ghost" onClick={logout}>
              Log out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!board && !boardsQuery.isLoading) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h1>No boards yet</h1>
          <div className="dialog-actions start">
            <button className="primary" onClick={() => setShowNewBoard(true)}>
              New board
            </button>
            <button className="ghost" onClick={logout}>
              Log out
            </button>
          </div>
        </div>
        <NewBoardDialog open={showNewBoard} onClose={() => setShowNewBoard(false)} />
      </div>
    );
  }

  if (boardsQuery.isLoading || !board) {
    return (
      <div className="app">
        <header className="topbar">
          <div className="brand">
            <span className="brand-mark" />
            Kanban Hub
          </div>
          <ThemeSwitch />
        </header>
        <div className="shell">
          <main className="main">
            <div className="skeleton">Loading boards…</div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <Tooltip.Provider delayDuration={350}>
      <div className="app">
        <header className="topbar">
          <div className="brand">
            <span className="brand-mark" />
            Kanban Hub
          </div>
          <nav className="nav">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to === "/board" ? `/board/${board.id}` : item.to}
                className={({ isActive }) =>
                  isActive || (item.to === "/board" && location.pathname.startsWith("/board/"))
                    ? "nav-item active"
                    : "nav-item"
                }
              >
                <item.Icon size={14} strokeWidth={2} />
                {item.label}
              </NavLink>
            ))}
          </nav>
          <ThemeSwitch />
          <div className="status">
            <span className="dot" /> Online · Revision {boardsQuery.data?.revision ?? 0}
          </div>
        </header>

        <div className="shell">
          <BoardsSidebar
            boards={boards}
            board={board}
            onNewBoard={() => setShowNewBoard(true)}
            onLogout={logout}
          />

          <motion.main
            className="main"
            key={location.pathname}
            initial={{ opacity: 0, y: 7 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: "easeOut" }}
          >
            <Routes>
              <Route path="/" element={<Navigate to={`/board/${board.id}`} replace />} />
              <Route path="/boards" element={<BoardsPage boards={boards} />} />
              <Route
                path="/board/:slug"
                element={
                  <BoardPage
                    board={board}
                    copiedKey={copiedKey}
                    onCopy={copyKey}
                    onOpen={openCard}
                    onNewCard={(laneId) => {
                      setComposeLane(laneId);
                      setShowNewCard(true);
                    }}
                    onConfigure={() => setConfigOpen(true)}
                  />
                }
              />
              <Route path="/search" element={<SearchPage boards={boards} onOpen={openCard} />} />
              <Route
                path="/settings"
                element={
                  <SettingsPage
                    boards={boards}
                    revision={boardsQuery.data?.revision ?? 0}
                    onNewBoard={() => setShowNewBoard(true)}
                  />
                }
              />
              <Route path="*" element={<Navigate to={`/board/${board.id}`} replace />} />
            </Routes>
          </motion.main>
        </div>

        <CardDetailSheet copiedKey={copiedKey} onCopy={copyKey} />

        <ComposeCardSheet
          open={showNewCard}
          board={board}
          initialLane={composeLane}
          onClose={() => setShowNewCard(false)}
        />

        <NewBoardDialog open={showNewBoard} onClose={() => setShowNewBoard(false)} />

        <BoardConfigDialog open={configOpen} board={board} onClose={() => setConfigOpen(false)} />

        <MutationErrorNotice />
      </div>
    </Tooltip.Provider>
  );
}
