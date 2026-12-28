# Kanban Hub — Dashboard UI

The production dashboard UI for Kanban Hub. Data is mocked; the UI code is the
real codebase that will connect to the Kanban Hub server API later.

## Run

```bash
npm install
npm run dev        # http://localhost:5177  (demo login token: demo)
npm run build      # typecheck + production build
npm test           # Vitest
npm run lint       # ESLint
```

## Stack

- **React 19 + Vite + TypeScript (strict)** — all source is `.ts/.tsx`.
- **Tailwind CSS v4** is available for utilities; the design system itself
  lives in CSS variables in `src/styles.css` (light/dark tokens), which
  Tailwind reads through `@theme inline`.
- **React Router** — `/boards`, `/board/:slug`, `/search`, `/settings`.
  The board slug is in the URL; refreshing keeps your place.
- **TanStack Query** — all server state. Components never call `fetch`
  directly; they use the hooks in `src/lib/boards-data.ts`, which go
  through `src/lib/api.ts`.
- **Zustand** (`src/lib/store.ts`) — UI state only: theme, auth flag,
  board/list mode, selected card. Never board data.
- **React Hook Form + Zod** — every form (login, new card, new board)
  validates against a Zod schema.
- **Radix UI** — Dialog, DropdownMenu, Tabs, Tooltip. Modal dialogs use
  Radix Dialog (it owns focus, Escape, and aria); the card detail and
  compose sheets are custom sliding panels that trap focus with the shared
  `useSheetFocusTrap` hook in `src/lib/ui/useSheetFocusTrap.ts`. Do not
  hand-roll other menus or dialogs.
- **dnd-kit** — card dragging (sortable + lane droppables + DragOverlay).
  HTML5 drag-and-drop is not used.
- **Motion** (`motion/react`) — page transitions and the card detail panel.
  CSS transitions handle the rest; `prefers-reduced-motion` disables both.
- **Lucide** — the only icon set. No emoji or text glyphs as icons.
- **MSW** (`src/mocks/`) — the mock API. Handlers keep an in-memory board
  store, mirrored to sessionStorage (`kh-mock-db:v1`, validated and
  versioned) so accepted writes survive a same-tab reload; the seed is
  only the fallback (new tab, cleared key, corrupt payload). Handlers
  implement the REST contract the real server will expose:
  `GET /api/boards`, board/card PATCH + DELETE, comments, board create,
  and `POST /api/auth/login`. Swapping to the real server means pointing
  `src/lib/api.ts` at it (or setting `VITE_API_BASE`) and not starting
  the worker. Card PATCH accepts `status: null` to clear a card's status
  (mark-as-read) and a full `comments` array (comment delete) — those two
  writes persist through the same PATCH as every other card change.
- **Vitest + Testing Library**, **ESLint + Prettier** — `src/lib/board.ts`
  holds the pure board logic (card keys, lane moves) and its tests.

## Layout of the code

`src/App.tsx` is a thin shell (~250 lines): topbar, sidebar mount, routes,
the `?card=` / `?view=` URL-sync effect, overlay mounts, and the
auth/loading gates. Everything else lives in feature folders under
`src/features/`; features import only `src/lib/`, `src/lib/ui/` and
`src/types.ts`, never another feature (one exception: `settings` imports
the theme switch from `features/theme`). Cross-feature interaction goes
through URL search params, Zustand store selectors, and the
`src/lib/boards-data.ts` hooks. The shell composes the features; features
never import the shell.

| Path | What |
|---|---|
| `src/App.tsx` | Thin shell: topbar, routes, URL sync, overlay mounts, gates |
| `src/features/auth/` | `LoginScreen` (+ its Zod schema) |
| `src/features/theme/` | `ThemeSwitch` (theme DOM effect + switch; state stays in the store) |
| `src/features/boards/` | `BoardsPage`, `BoardsSidebar`, `NewBoardDialog` |
| `src/features/board/` | `BoardPage` (header/filter, board + list modes), `LaneColumn`, `SortableCard`, `ListView`, `useBoardDrag` |
| `src/features/board-config/` | `BoardConfigDialog` |
| `src/features/card-detail/` | `CardDetailSheet`, `useOpenCard` (card URL helpers) |
| `src/features/compose/` | `ComposeCardSheet` (+ its Zod schema) |
| `src/features/search/` | `SearchPage` (own filter state + search matcher) |
| `src/features/settings/` | `SettingsPage` |
| `src/types.ts` | `Board`, `Card`, `Lane`, comment and activity types |
| `src/lib/api.ts` | Typed API client (the future server contract) |
| `src/lib/board.ts` | Pure board helpers + unit tests |
| `src/lib/boards-data.ts` | TanStack Query data layer: `BOARDS_QUERY_KEY`, `useBoards`, board/card/comment mutations, pure cache-list helpers + unit tests |
| `src/lib/store.ts` | Zustand UI store |
| `src/lib/ui/` | Shared UI primitives: `CopyKeyChip`, `MarkdownField`, `FormDialog`, `useSheetFocusTrap`, `initials` (`text.ts`), image-file reading |
| `src/data/seed.ts` | Seed data used by the MSW handlers |
| `src/mocks/` | MSW handlers + browser worker |
| `src/styles.css` | Design tokens and component styles |

## Conventions

- Board data flows: MSW (later: server) → TanStack Query cache → UI.
  Mutations go through `src/lib/api.ts` and update the cache from the
  response; drag uses an optimistic local move, then confirms via PATCH.
- Every tool-like action that changes a card goes through the same
  mutation paths the MCP bridge will use. Keep the API contract in
  `src/lib/api.ts` in sync with `../docs/prd.md`.
