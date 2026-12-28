# Kanban Hub - Product Requirements Document (PRD)

## Requirements Description

### Background

- **Business Problem**: The existing kanban board is stored locally by one pi-web
  instance, keyed to a machine-local project path. The same project on another
  machine gets a different board, and harnesses other than pi cannot use the
  board at all.
- **Target Users**: One board owner working across several of their own machines,
  using pi-web/pi and other agent harnesses interchangeably. This is a personal,
  single-server deployment, not a multi-tenant SaaS.
- **Value Proposition**: One board per project, hosted on an always-online server.
  Every machine and every harness works on the same cards; the human-facing UI
  lives in exactly one place, the Kanban Hub dashboard.

### Feature Overview

- **Core Features** (feature parity with the existing board's feature set, moved to the server):
  - Boards containing lanes and cards, with card numbers and human keys
    (board card prefix + number, e.g. `PIW-42`, including prefix rename aliases).
  - Card comments and the derived card activity trail.
  - Lane descriptions and model-facing lane instructions; the board notice
    template as board data.
  - A generalized session link (see Detailed Requirements), replacing the
    pi-only link.
  - Board management in MVP: create and list boards only.
  - A web dashboard served by the Kanban Hub server itself. There is no board
    UI in pi-web; all human interaction with boards happens in this dashboard.
  - A local stdio MCP bridge (`kanban-hub-mcp`) as the only agent interface.
    Each harness runs it on the same machine as the project; pi is a generic
    MCP client here and receives no special board UI, notice injection, or
    other pi-web-specific kanban integration in the MVP. There is no remote
    MCP endpoint and no CLI in the MVP (YAGNI: one agent surface only).
- **Feature Boundaries**: Anything not listed under Core Features is out of MVP,
  including rename/archive of boards, per-user accounts and roles, offline
  queueing, and realtime push (the dashboard may poll board revision as the
  existing client does).
- **User Scenarios**:
  1. Working from a second machine: the user opens the same repo, the agent reads
     the board slug from the repo, and continues the same card that was started
     on the first machine.
  2. Switching harnesses: a card created from pi is picked up by another MCP
     harness on another machine; comments and lane moves are visible to both.
  3. Reviewing work: the user opens the Kanban Hub dashboard to see all boards,
     move cards, read comments and activity, without opening pi-web.

### Detailed Requirements

- **Boards and identity**:
  - A board is identified by a slug `boardId` (lowercase kebab, e.g. `pi-web`).
    The server is the only authority on slugs: creating a board with a taken
    slug is refused, and the creator picks a suffixed slug (e.g. `pi-web-2`).
  - Boards are created through exactly one server-side operation. External
    callers invoke it as a board-management tool on the local bridge; the
    dashboard calls the same internal operation. No client creates a board
    implicitly, and reading a nonexistent board returns `board-not-found`
    instead of creating one.
  - Every server API operation names its board explicitly (`boardId` in the
    bridge's request). Agent-facing MCP tools do not take a `boardId`: the
    bridge supplies it from the project's `kanban.json`. The server never
    infers a board from a path or cwd.
  - Every agent-facing MCP tool instead requires one local parameter,
    `projectRoot` (absolute path). The agent takes it from its own session's
    working directory. The bridge walks up from that path to the nearest
    `kanban.json`; for a connect, the write target is the git top-level when
    inside a repo, otherwise the supplied path itself. There is no
    config-path alternative: a single global MCP config serves every
    project, so a fixed path in it could only ever name one project. The
    bridge keeps no per-connection project state, which makes it immune to
    how the host manages MCP processes (per session, per window, or shared).
    MCP Roots support is out of MVP: host support varies, and the explicit
    parameter is the one rule that works everywhere (add Roots later only
    if passing the parameter proves painful in real use).
  - The project → board mapping lives in `kanban.json` at the project root
    (the repository root when there is one): `{ "boardId": "<slug>" }` and
    nothing else — no server URL, no token. No per-machine mapping store exists.
- **Connecting a project (user-initiated)**:
  - The flow starts when the user asks the agent to connect kanban to the
    project. The local bridge resolves the project from the call's
    `projectRoot` and reads that project's `kanban.json` itself to see
    whether a board is already connected; ordinary board tools refuse
    with a not-connected error while no board is connected.
  - The agent must call `kanban_list_boards` before any connect: it returns
    every board (slug, name, card count, last updated). The agent shows this
    list to the user, clearly marking which board is currently connected
    when `kanban.json` already names one.
  - Only after the user picks a board — or creates a new one through the
    board-management tool — does the agent call `kanban_connect { boardId }`.
    The bridge asks the server to validate that the board exists, receives
    its canonical board info (slug, name, card prefix), and only then writes
    `{ "boardId": "<slug>" }` into the project's `kanban.json` itself.
    Connecting to an unknown slug is refused (`board-not-found`) and no file
    is written; re-connecting the same board is a harmless no-op.
  - Because the bridge runs on the client's machine, reading and writing
    `kanban.json` is enforced by code, not by tool-description wording. The
    agent's part is only showing the list and relaying the user's choice.
- **Session link (generalized)**:
  - A card links to at most one session. A session links to at most one card.
  - A link is `{ harness, deviceId, sessionId, title }`. Uniqueness is the
    composite `(harness, deviceId, sessionId)` within a board.
  - Any harness may link its own session by passing `sessionId` explicitly in
    the tool call. The server does not know a harness's session id unless the
    client sends it.
- **Device identity**:
  - Every bridge is configured with its machine's device name
    (`KANBAN_HUB_DEVICE`, e.g. `ball-macbook`) and sends it, with its harness
    name, on each server API request.
  - The server auto-registers a device on first sight and records first/last
    seen. Devices live in a server-level registry, not per board.
  - Device identity is a trusted label, not authentication: with one shared
    token, any client can claim any device name. This is accepted for the MVP's
    trusted, single-owner setting.
  - A bridge started without a device name refuses writes locally, and the
    server refuses API writes without device identity (`missing-device`).
    Every created/moved/linked/commented record therefore carries a known
    device origin.
- **Inputs/Outputs**:
  - Agent harnesses talk MCP over stdio to the local `kanban-hub-mcp` bridge.
    The bridge talks to the server over an HTTP JSON API, stateless per
    request, carrying `Authorization: Bearer <shared token>` and the device
    identity on every request.
  - MCP tools cover the Kanban core operations: project connection (`kanban_list_boards`,
    `kanban_connect`), board management (create/list), card
    read/search/create/update/move, comments, and link/unlink operations,
    reusing the existing board's action semantics and tool projections
    (token-bounded reads: overview, search excerpts, single-card reads).
    Ordinary tools take no `boardId` parameter, but every tool requires
    `projectRoot` (see Boards and identity).
  - Tool and error results follow the existing conventions: success payloads
    with `{ ok: true, ... , revision }`; failures with `{ ok: false, code,
    error }` and `isError`. Known codes include `unauthorized`,
    `missing-device`, `board-not-found`, `duplicate-board`,
    `duplicate-session-link`, `refused`, and `invalid-request`.
  - The dashboard is served by the same server process and reads/writes through
    the same internal core operations, not through MCP.
- **Dashboard** (human UI, the only board UI):
  - Login gate with exactly one field, "Access token": the owner pastes the
    shared token once, the server validates it and issues a server-side
    session cookie (`HttpOnly`, 30-day expiry, logout supported). The token
    never appears in a URL, in `localStorage`, or in page content; the browser
    holds only the session cookie. Login attempts are rate-limited.
    Rotating the token invalidates every dashboard session along with every
    MCP client, consistent with the rotate-everywhere rule.
  - Main views: Boards (list with card counts and last update, create board),
    Board (lanes and cards, filter, add card, lane/card/board menus, card
    detail with description editing, Comments, and Activity), cross-board
    Search (by text or card key), and Settings.
  - Top bar: board switcher, search, server connection/revision status.
  - Settings: Connection (server status), Access (masked token, rotate token
    with an all-machines-must-update warning), Boards management (create/list).
- **Edge Cases**:
  - Duplicate board slug at creation: refused; nothing is created.
  - Linking a session that is already linked, or a card that already has a
    link: refused with `duplicate-session-link`; the existing link is unchanged.
  - A card key with a foreign board's prefix resolves to nothing on this board.
  - Rotating the token invalidates every client's existing token immediately;
    boards and card numbers are unaffected.
  - A client on an older MCP/tool schema receives `invalid-request`, never a
    partially applied write: validation happens before any mutation.

## Design Decisions

### Technical Approach

- **Architecture Choice**: A standalone Kanban Hub server is the single source
  of truth. It serves (1) the dashboard and (2) an HTTP JSON API used by the
  local bridges, both over the same internal core operations. A separate
  small local component, the stdio MCP bridge, is the only agent-facing
  surface. Where this PRD and `docs/decisions.md` differ, this PRD wins:
  clarifications after the decisions log superseded the pi-web UI, the remote
  MCP endpoint, and pi-specific agent integration sketched there.
- **Key Components**:
  - Kanban core: lanes, cards, comments, activity derivation, card keys,
    notice and lane-instruction data — reusing the existing board's pure rules
    and projections where they fit the generalized link model.
  - Server store: boards, devices registry, and auth check on one host.
  - Local stdio MCP bridge: tool schemas and projections for agents, plus
    `kanban.json` resolution, the connect flow, and device/token config.
  - Dashboard: static web UI served by the server.
- **Data Storage**: Board data lives server-side only. Each board keeps its
  lanes, cards, comments, activity, card prefix and aliases, next card
  number, and notice configuration. The device registry keeps device id,
  display name, harnesses seen, and first/last seen. Client machines store
  only the project's `kanban.json` mapping and the bridge's own config
  (server URL, token, device name) in the harness's MCP configuration.
- **Interface Design**: MCP over stdio between harness and bridge (tool
  schemas with required `projectRoot` and no `boardId` parameter); HTTP JSON between
  bridge and server (`boardId`, bearer token, and device identity on every
  request); direct internal calls for the dashboard. No remote MCP endpoint,
  no CLI. Each harness is configured once with the bridge command and its
  `KANBAN_HUB_URL` / `KANBAN_HUB_TOKEN` / `KANBAN_HUB_DEVICE` env values.

### Constraints

- **Performance Requirements**: Board overview/search tool results stay within
  the existing token budgets; a full board payload is only ever served to the
  dashboard, never as an MCP tool result.
- **Compatibility**: Existing card references must keep working across clients:
  storage id, current-prefix key, alias-prefix key, and bare number within one
  board all resolve the same way for every client.
- **Security**: One shared bearer token for all machines and harnesses. The
  token is held only in each client's MCP config (and, for any server-side
  proxying, on that server); it never appears in a repo, in `kanban.json`, in
  dashboard page content, or in logs. Device identity is informational only.
- **Scalability**: Single owner, a handful of machines and boards. Slug
  collisions are handled by refusal, not by a global namespace.

### Risk Assessment

- **Technical Risks**:
  - A generic MCP client cannot inject pi-specific context (board notice, lane
    instructions) the way the built-in pi integration did. Mitigation: tool
    results keep returning lane instructions for the affected lane, so an agent
    can read them on demand; proactive injection is explicitly out of MVP.
  - A harness may not know its own session id to pass for linking. Mitigation:
    linking is optional; sessionless cards remain fully usable, and the link
    tool contract states the requirement plainly.
  - A harness that cannot run a local stdio MCP server cannot use the MVP.
    Mitigation: accepted scope — the deployment is one owner's known set of
    harnesses, all MCP-capable; a remote MCP endpoint or CLI is added only
    if a real harness turns out to need one.
- **Dependency Risks**: MCP stdio transport is the stable, widely supported
  subset; testing against the harnesses actually used (pi plus one other)
  bounds this risk.
- **Schedule Risks**: Feature parity with the existing board is the largest
  scope item. The generalized link and device registry are new surface area
  with no existing equivalent; they are deliberately small (one link per card,
  label-only devices) to keep the schedule bounded.

## Acceptance Criteria

### Functional Acceptance

- [ ] **Same board from two machines**: two machines with different local paths
  map (via the repo's `kanban.json`) to the same board slug. A card created on machine A is
  visible on machine B with the same id, key, and number within 5 seconds.
  Proof: dashboard screenshots on both machines plus MCP read output showing
  matching board revision.
- [ ] **Other harnesses use the same board**: a non-pi MCP client performs
  read/search/create/update/comment successfully, and the results are visible
  in the dashboard and to a pi MCP client.
  Proof: MCP transcript with `ok: true` results plus a dashboard screenshot.
- [ ] **Only the shared token gets in**: server API requests with no token
  return 401, with a wrong token return 403, and with the correct token
  succeed. The token appears in no log line and no board payload.
  Proof: redacted request/response output for the three cases plus a log grep.
- [ ] **Token rotation works end to end**: after rotating the token at
  Settings › Access, the old token fails on every bridge and the new token
  works on each machine once its bridge env is updated, with no board
  re-import.
  Proof: redacted old/new token checks from two machines.
- [ ] **Clients agree**: the sequence create → move → comment → read returns
  equivalent results and error codes from at least two different harnesses
  through their stdio bridges, and a card key (`PIW-42`-style) resolves
  identically in both.
  Proof: conformance run output across the harnesses.
- [ ] **Dashboard login works as specified**: pasting the shared token at the
  login gate opens the dashboard, a wrong token is refused, and after login
  the browser holds only a session cookie (no token in URL, storage, or page
  source). Rotating the token logs every machine out.
  Proof: screenshots of the login gate and the logged-in Boards view, plus a
  redacted cookie inspection showing `HttpOnly` and no token value.
- [ ] **Device identity is enforced**: a bridge with no device name
  configured refuses writes, and server API writes without device identity
  are refused with `missing-device`; a proper write records the device on the
  resulting link/activity.
  Proof: bridge/server output for both cases plus the board read showing the device.
- [ ] **Project connection flow works as specified**: the user asks the agent
  to connect kanban; the bridge has read `kanban.json` itself, the agent
  calls `kanban_list_boards`, shows the list with the currently connected
  board clearly marked (or none), and only after the user picks does it call
  `kanban_connect`, after which `kanban.json` contains only the chosen
  `boardId`. Later board operations use that slug without the agent naming
  it; the agent passes only its session's `projectRoot` on each call.
  Proof: connection transcript plus the resulting `kanban.json` contents,
  including a second run that shows the board as already connected.
- [ ] **Board creation is single-channel and explicit**: creating a board via
  the bridge's management tool succeeds once; the same slug again is refused;
  reading an unknown slug returns `board-not-found` and creates nothing.
  Proof: tool output for create, duplicate create, and unknown read.

### Quality Standards

- [ ] **Project gates pass**: `npm test`, `node_modules/.bin/tsc --noEmit`,
  and `npm run lint` all pass. Proof: output of all three commands.
- [ ] **No whole-board MCP payloads**: tool projections on a large board stay
  within the existing token budgets. Proof: projection size check on a
  seeded large board (equivalent to the existing 300-card budget test).
- [ ] **Secrets hygiene**: no proof, log excerpt, or committed file contains
  the shared token. Proof: repo-wide path-only grep listing where the token
  config lives, with values never printed.

### User Acceptance

- [ ] **Dashboard is the only board UI**: a user can create a board, add and
  move cards, comment, and read activity entirely from the Kanban Hub
  dashboard, without opening pi-web.
  Proof: screenshots of Boards, Board, card detail, and Settings › Access.

## Execution Phases

### Phase 1: Preparation

**Goal**: Freeze the contracts before building.
- [ ] Finalize MCP tool schemas (board management, card, comment, link tools),
  the bridge→server HTTP API, and the device config contract.
- [ ] Decide the server store layout for boards and the device registry.
- **Deliverables**: Tool schema list and data model note under `docs/`.
- **Time**: Half a day.

### Phase 2: Core Development

**Goal**: Server, core, HTTP API, and the local bridge.
- [ ] Implement the kanban core with the generalized link and slug identity.
- [ ] Implement the server store and the device registry with auto-register.
- [ ] Implement the server HTTP API with bearer auth and `missing-device`
  write enforcement.
- [ ] Implement the stdio MCP bridge: tool projections, `kanban.json`
  resolution, and the connect flow that writes the file.
- **Deliverables**: A running server plus bridge passing manual MCP
  create/read checks from one harness.
- **Time**: 3–5 days.

### Phase 3: Dashboard and Integration

**Goal**: The human UI and cross-client proof.
- [ ] Build the dashboard views (Boards, Board, Search, Settings) with the
  token login gate and rotation screen.
- [ ] Connect two machines and one non-pi harness; run the acceptance proofs.
- **Deliverables**: Dashboard in daily use; acceptance evidence collected.
- **Time**: 1–2 days.

### Phase 4: Deployment

**Goal**: Always-online hosting.
- [ ] Deploy to the always-online host; onboard each machine by configuring
  its harnesses with the bridge command and URL/token/device env.
- [ ] Run the connect flow on the first real project so its `kanban.json`
  exists with the chosen board slug.
- **Deliverables**: Live server; at least two machines working one real board.
- **Time**: Half a day.

---

**Document Version**: 1.0
**Created**: 2026-12-27
**Clarification Rounds**: 8
**Quality Score**: 96/100
