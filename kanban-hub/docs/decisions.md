# Kanban Hub — Decisions

Status: design only. No code yet, nothing is permanently locked, every item can change.
Last updated: from the first design conversation.

## Goal

Decouple the kanban board from any single pi-web instance: the board lives on an
always-online server. Every machine running pi-web sees the same board, and other
harnesses can access the same board too.

## Decided

1. **Core architecture** — one kanban server is the single source of truth.
   The dashboard and the local bridges are its clients; no client keeps its
   own board. YAGNI/KISS govern scope from here: one surface per job, and
   nothing is built before a real case hurts.
2. **MVP auth is one shared token** — rotating the token on the server kills the old
   token immediately, and every machine must update its config to follow.
   This is an accepted MVP tradeoff.
3. **Boards are created through exactly one channel** — the server's
   board-management operation is the only place a board can be created. The
   dashboard and the bridge's management tool call it; no client creates a
   board on its own.
4. **No implicit creation** — reading a board that does not exist always returns
   `404 board-not-found`; an empty board is never auto-created on read.
5. **Every server operation names its board** — every card operation the
   bridge sends carries an explicit `boardId`, which the bridge resolves
   from the project's `kanban.json`. Agent-facing tools take no `boardId`;
   they require an absolute `projectRoot` on every call instead (item 14).
   The server never infers a board from a path or cwd.
6. **MVP board management has two functions only** — `create-board` and `list-boards`.
   Rename and archive are out of MVP.
7. **The token stays server-side only** — this is a design rule, not a separate AC:
   the token never reaches the browser and never appears in any file inside a repo
   (a mapping file may contain a `boardId` only).
8. **Project → board mapping lives in `kanban.json` at the project root** —
   `{ "boardId": "<slug>" }` and nothing else (no URL, no token). Every machine
   that clones the repo gets the same file. This supersedes the earlier
   `AGENTS.md`-line idea: the connect flow needs a structured file the agent
   can read and rewrite reliably, not a Markdown line to parse.
9. **A `boardId` is a slug** (e.g. `pi-web`), not a UUID. This is a personal,
   single-server deployment, not a multi-tenant SaaS, so collisions are rare.
   The server is the only authority: `create-board` with a slug that already
   exists is refused, and the creator picks a suffixed slug (e.g. `pi-web-2`).
   The card prefix is a separate value; it defaults from the slug at creation
   (uppercased, shortened, as existing boards derive it) and can be renamed later.
10. **First connection is manual and low-ceremony** (see Onboarding below).
11. **Dashboard login uses the same shared token** — one "Access token" field;
    the server exchanges it for a server-side `HttpOnly` session cookie
    (30 days). No second dashboard password. Rotating the token invalidates
    all dashboard sessions together with all MCP clients.
12. **Connecting a project is a three-step flow, driven by the user**:
    (1) the local bridge reads the project's `kanban.json` itself to see
    whether a board is already connected, and ordinary tools refuse while
    none is; (2) the agent calls `kanban_list_boards` before any connect,
    and the list shown to the user clearly marks the currently connected
    board when there is one; (3) only after the user picks a board (or
    creates a new one) does the agent call `kanban_connect` with that
    `boardId`. The bridge validates the board against the server and then
    writes the slug into `kanban.json` itself.
13. **The only agent surface is a local stdio MCP bridge** (`kanban-hub-mcp`),
    locked after the YAGNI/KISS review. Remote MCP cannot read or write
    project files on the client machine, and that limitation is the owner's
    actual pain; a CLI would be a second surface nobody needs while the
    dashboard exists. No remote MCP endpoint, no CLI, no fallback layers in
    the MVP. The bridge talks to the server over an HTTP JSON API with the
    shared token and its configured device name. A harness that cannot run
    a local stdio MCP server is simply out of MVP scope.
14. **How the bridge finds the project: explicit `projectRoot`, always** —
    MCP processes are spawned per client instance (per session or window),
    their cwd is the host's rather than the session's, and a process may be
    shared, so neither cwd nor per-connection state can be trusted. Every
    tool schema therefore requires an absolute `projectRoot`, taken from
    the agent's own session working directory; the bridge walks up from it
    to the nearest `kanban.json` and keeps no project state. A config path
    was rejected (one global MCP config cannot name every project), and
    MCP Roots is out of MVP because host support varies.

## MVP acceptance criteria (core set)

Only these three from the first set. Everything else is cut; there is no
nice-to-have tier in the MVP.

1. **Same board visible from two machines** — machine A and machine B have different
   local paths but map to the same board. A card created on A appears on B (same id,
   key, and number) within 5 seconds.
   Proof: screenshots of the board on both machines, plus a server API read
   showing matching revisions.
2. **Other harnesses can use the same board** — a non-pi harness, through its
   stdio bridge, can perform `read/search/create/update/comment` in full, and
   the dashboard reflects the result.
   Proof: an MCP transcript showing `ok: true`, plus a board screenshot after the
   other harness creates a card.
3. **Only authorized machines get in** — no token returns 401, a wrong token returns
   403, the correct token returns 200; the token never appears in logs or board data.
   Proof: `curl` output for all three cases (redacted), plus a log grep showing no token.

Required for every criterion: `npm test`, `node_modules/.bin/tsc --noEmit`, and
`npm run lint` pass. Proof: output of all three commands.

## MVP acceptance criteria (accepted additions)

1. **Token rotation works end to end** — after a rotation, the new token works once
   each machine updates its config, with no board re-import needed.
   Proof: `curl` output with the old and new tokens (redacted) from two machines.
2. **Every client speaks the same language** — the same action sequence
   (`create → move → comment → read`) run from two different harnesses through
   their stdio bridges produces identical results, including error codes and
   key resolution such as `PIW-42`.
   Proof: conformance test output running the same scenario across both
   harnesses, passing every assertion.

## Cut from MVP

- Full concurrent-write safety (former core AC 3) — not an MVP must.
- Lossless migration of existing boards to the server (former core AC 4) — not an MVP must.
- Actor attribution (knowing who acted despite the shared token) — out of MVP.
- SSE push instead of the 2.5 s revision poll.
- Per-user roles and permissions.
- Offline queueing while the server is down.
- A remote MCP endpoint on the server, and a CLI — one agent surface only;
  either is added only when a real harness turns out to need it.

## Dashboard menus (draft, not locked)

- Main navigation: Boards, Board, Search, Settings.
  The top bar holds the board switcher, search, and server connection status
  (online/offline plus the latest revision).
- On the Board screen: Board ⋮, Lane ⋮, Card ⋮, "+ card", and Filter.
  Clicking a card opens its detail view: edit title/description, Comments,
  Activity, and the linked session.
- In Settings: Connection (server URL and status), Access (masked token and
  Rotate token), and Boards management (create and list boards).

## Onboarding: server URL and first token

No new config system — no pairing flow, no enrollment server, no dedicated
kanban config file in the MVP. Each harness is set up once with the bridge
command and three env values in the MCP config it already has:

```json
{ "mcpServers": { "kanban": { "command": "kanban-hub-mcp", "env": { "KANBAN_HUB_URL": "https://<server>", "KANBAN_HUB_TOKEN": "<token>", "KANBAN_HUB_DEVICE": "<device-name>" } } } }
```

1. The shared token is copied into that config once per machine, manually and
   out of band (password manager). It is never written into `kanban.json` —
   that file carries the `boardId` slug only, which is not a secret.
2. The token lives only in the bridge's env on each machine; the browser
   never receives it (the dashboard is served by the server itself).
3. The server's Settings › Access screen is the one place the current token can
   be viewed/copied for onboarding a new machine. Rotation stays as decided
   above: rotate there, then update the env value on every machine.

## Still undecided

- Nothing left in mapping, `boardId` format, or onboarding. Remaining design
  topics (data model, API surface) belong to the PRD.

## Next steps

1. decisions.md (this file) ✔
2. PRD at `docs/prd.md` — problem, users, MVP scope, and the AC above.
3. Diagrams in `diagrams/` — architecture, the create-board flow, and the
   connect-project flow (`connect-project.html`). ✔
4. Static React mockup in `mockup/` ✔ — Apple-style clean UI (Boards, Board,
   Search, Settings), mock data only, no backend.
