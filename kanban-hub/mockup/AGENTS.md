# Kanban Hub Dashboard UI — Agent Notes

This is the production dashboard UI for Kanban Hub (see `../docs/prd.md` and
`../GLOSSARY.md`). Data is mocked with MSW; the UI code is real and will be
repointed at the Kanban Hub server API. Full stack and layout: `README.md`.

## Commands

```bash
npm run dev        # http://localhost:5177 (also the preview port; demo login token: demo)
npm run format     # prettier — run before the other gates
npm run typecheck  # tsc --noEmit (strict)
npm run lint       # ESLint
npm test           # Vitest
npm run build      # typecheck + production build
```

Gate order for any change: `format`, `typecheck`, `lint`, `test`, `build` —
all green before hand-off. One tolerated lint warning: the react-hooks
`cardForm.watch` warning in `features/compose/ComposeCardSheet.tsx`. Do not
add new lint errors or suppressions.

## Architecture (lighter feature-folder variant — keep it)

- `src/App.tsx` is a thin shell (~250 lines): topbar, sidebar mount, routes,
  the `?card=` / `?view=` URL-sync effect, overlay mounts, auth/loading
  gates. Do not grow feature logic back into it.
- `src/features/<slice>/` owns one surface each: `auth`, `theme`, `boards`,
  `board`, `card-detail`, `compose`, `board-config`, `search`, `settings`.
- **Import boundaries:** features import only `src/lib/`, `src/lib/ui/`, and
  `src/types.ts` — never another feature. Sole exception: `settings` imports
  `ThemeSwitch` from `features/theme`. The shell composes features; features
  never import the shell.
- **Cross-feature interaction** goes through exactly three channels: URL
  search params (`?card=<KEY>`, `?view=list`), Zustand store selectors, and
  `src/lib/boards-data.ts` hooks. Opening a card = navigating, never
  importing the detail sheet.
- `src/lib/boards-data.ts` is the single data layer: `["boards"]` query key,
  `{ boards, revision }` reads, `{ board }` mutation responses, optimistic
  cache patching. Keep these shapes byte-identical; every mutation patches
  the same cache entry.
- `src/lib/board.ts` holds pure, tested helpers (card keys, lane moves, URL
  param writers). New pure logic goes here or in `boards-data.ts` with
  tests — not inline in components.
- `src/lib/ui/` holds shared primitives (`MarkdownField`, `CopyKeyChip`,
  `FormDialog`, `useSheetFocusTrap`). Reuse them; do not hand-roll menus,
  dialogs, or editors. Modal dialogs use Radix Dialog; the two sheets use
  `useSheetFocusTrap`.

## State rules

- **React Query = server state** (via `boards-data.ts` hooks only; components
  never `fetch` directly — everything goes through `src/lib/api.ts`).
- **Zustand = UI state only** (`theme`, `authed`, `mode`, `selected` in
  `src/lib/store.ts`). Never board data. Each feature reads only its own
  selectors: `useUiStore(s => s.theme)` style.
- Forms use React Hook Form + Zod schemas; keep validation in the schema.

## Hard constraints

- **Do not move or restructure:** `src/data/seed.ts`, `src/mocks/`,
  `src/lib/board.ts`, `src/styles.css`, `src/main.tsx`, `src/types.ts`.
  Seed is mock-server fixture data; handlers are the mock contract
  (swapping to the real server = repoint `api.ts`, don't start the MSW
  worker, nothing else changes).
- **dnd-kit:** `DndContext` lives whole inside `features/board/BoardPage.tsx`.
  Never split droppables across files/slices; no HTML5 drag-and-drop.
- **Session link shape is canonical** (`../GLOSSARY.md`):
  `Card.session: { harness, deviceId, sessionId, title } | null`. Do not
  flatten it back to a title string.
- **Terminology:** docs and code use the glossary's canonical terms
  (Shared token, Session link, Kanban core, Revision). One display
  exception: the login field and Settings row say **Access token** — that
  is UI copy for the same single shared token, not a second credential
  (recorded in `../GLOSSARY.md`). Do not "fix" the UI back to Shared token.
- **UI copy:** Lucide icons only (no emoji/text glyphs); avoid secondary
  labels that explain what the layout already shows. The Markdown editor is
  the shared `MarkdownField` — edit it once, both detail and compose follow.
- `src/styles.css` is one global file (light/dark CSS-variable tokens).
  Per-slice CSS is a separate project; do not start it. Honor
  `prefers-reduced-motion` and the existing focus-visible rings.

## Gotchas

- Fonts: Google Sans loads from cdnfonts (`styles.css` `@import`) with
  self-hosted Manrope Variable (`@fontsource-variable/manrope`) as fallback;
  Google Sans has no official embeddable Google Fonts release — keep the
  fallback chain intact.
- `vite.config.ts` pins dev/preview to port 5177 with `allowedHosts` for
  `porawits-macbook-pro` — check `lsof -nP -iTCP:5177 -sTCP:LISTEN` and reuse
  a healthy server instead of spawning a second one.
- MSW login accepts only the token `demo`; any other token returns an error.
  Mock persistence: handlers mirror accepted writes to sessionStorage
  (`kh-mock-db:v1`), so a same-tab page reload keeps them; `src/data/seed.ts`
  is only the fallback for a new tab, a cleared key, or a corrupt/wrong-shape
  stored payload (validated before use). Reset the mock by clearing that
  sessionStorage key or opening a new tab. Two tabs each hold their own
  copy and the last saver wins — that divergence is accepted mock behaviour.
- Card-detail ephemeral state (drafts, expanded mode) resets when the sheet
  closes or another card opens — that is intended, do not "fix" it by
  hoisting state back into the shell.
