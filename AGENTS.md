# Pi Web - Development Notes

## Quick Start

```bash
npm run dev   # port 30141
```

Typecheck: `node_modules/.bin/tsc --noEmit` · Lint: `npm run lint` · Tests: `npm test`

- **Dev server**: one `next dev` per checkout. Port 30141 may already serve Pi Web from another checkout: `lsof -nP -iTCP:30141 -sTCP:LISTEN` gives its pid, `lsof -a -p <pid> -d cwd` its folder. Reuse it only if the folder is yours; otherwise run `node_modules/.bin/next dev -H 127.0.0.1 -p <port>`.
- **Builds**: `npm run build` replaces the production build in `.next/` (not `.next/dev`). Never run it in a checkout whose `npm start` server is running.
- **`Module ... factory is not available`** in one tab is a stale HMR graph: reload the tab. If a fresh page and a direct request fail too, stop that dev process, move `.next/dev` away and start it again.
- **Next.js 16** differs from what you may remember: read an API's guide in `node_modules/next/dist/docs/` before using it.
- Never fall back to `next dev --webpack`: the dev graph can fail on `undici` imports such as `node:console`. Development uses Turbopack.
- `node_modules` is not committed: a fresh worktree has none. Never symlink it to a sibling worktree, which breaks Turbopack's resolution (`Could not find the Next.js package`); run `npm install --save-exact` then `npm run postinstall`.

### Before creating a PR

Never touch `agegr/pi-web` at all — no fetch, no API call, no PR lookup, no push. All work stays in the fork (`origin`, `ball6847/pi-web`). The lane rule wants a PR **inside my fork** (`--repo ball6847/pi-web --base kanban`).

Never force-push a shared integration branch to make a PR possible. Put the change on a topic branch and let the PR own the branch diff.

---

## Principles

- **`demo/` is frozen** since November 2026: it has its own copies of the UI files, no longer synced with the app. Leave it alone unless a task is about the demo itself.
- **`site/` is the home page**: static files, plus a scene in `site/scene/` with its own build. `.github/workflows/site-pages.yml` publishes it, with the demo under `demo/`.
- **Product scope**: a light web wrapper around pi, not an IDE or a platform of its own. Before adding a feature, check the out-of-scope list in [CONTRIBUTING.md](CONTRIBUTING.md).
- **Extension compatibility**: extensions written for the pi CLI must behave the same here. Fix display problems in the web client; never add pi-web-only options or fields to the extension API (`ctx.ui.*` options, `extension_ui_request`). Web cards are the one exception ([CONTRIBUTING.md](CONTRIBUTING.md), [ADR 0008](docs/adr/0008-web-plugins.md)). pi's TUI (`node_modules/@earendil-works/pi-tui`) is the reference for what an extension asking for something means.
- **Bug fixes**: fix a bug at its cause, reasoning from first principles and established best practice. Do not patch over the symptom.
- **Performance**: cost follows what changed, not how much there is. Sessions reach thousands of steps, with dozens of projects and runs at once. Before adding work to an event, a poll or a render, ask:
  - Does one more message or row recompute or re-render the old ones?
  - Does one change send the whole list or text again?
  - Does it run while the page is hidden, the panel is closed or nobody listens, without needing to?
  - Is the same file or response read twice?
  - What stops it at 100 times the size: a cap, a page, an expiry?

  Measure before and after, on a production build with long sessions. Where data is small or the action rare, just recompute: a cache or a delta can disagree with its source.
- **UI copy**: avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

Held by checks rather than prose: old Safari (`app/build-targets.test.mjs`, the lookbehind rule in `eslint.config.mjs`), pinned pi packages (`lib/pi-packages.test.mjs`), status colors (`app/status-color-contrast.test.mjs`), the site's download links (`site/site.test.mjs`), and the source paths these notes name (`lib/agent-docs.test.mjs`).

---

## Topic Notes

Design decisions and traps live in `docs/agents/`, one note per area; the reasons behind the larger ones in `docs/adr/`. Before changing a file, search the notes for its name without folder or extension (for a route, its area, such as `api/files`) and read the sections that name it:

```bash
grep -n "session-reader" docs/agents/*.md | cut -c1-200
```

No section does not mean no rule. When only a note's `Files:` line names the file, read that note's headings; with no hit at all (some lists use globs, and some files are in none), pick the note by topic below and read its headings. Read a whole note when you rework its area. Add new notes to the area's file, not here.

- [sessions.md](docs/agents/sessions.md): AgentSession lifecycle, `!` commands, fork and branching, session file reads and rewrites, SSE reconnect and running state, history caches, the browser's one connection for event streams, the Debug panel.
- [chat-transcript.md](docs/agents/chat-transcript.md): the chat transcript's rendering (messages, tool cards and their SSE events, Markdown, code, math, diagrams, notices, streaming, turn grouping, row performance) and the composer's focus and auto-grow.
- [session-sidebar.md](docs/agents/session-sidebar.md): the session sidebar (project groups, pins, archive, rows, toolbar and layouts), session search, the new-session bar, `#` session mentions, a session or folder that is gone.
- [tools.md](docs/agents/tools.md): tool presets and Chat only, exact system prompts, tool exposure, the codemode / tool-search / mcp built-ins, the read-only MCP policy, the Code mode and PowerShell switches.
- [mcp-runtime.md](docs/agents/mcp-runtime.md): the per-session MCP host and `/mcp` in the composer.
- [mcp-settings.md](docs/agents/mcp-settings.md): Settings › MCP: reads that run nothing, masking, row states and notices, the Code mode choice, trust, every `mcp.json` write and undo.
- [mcp-test-sign-in.md](docs/agents/mcp-test-sign-in.md): Settings › MCP Test and OAuth sign-in / sign-out.
- [mcp-add.md](docs/agents/mcp-add.md): Settings › MCP add pane and the paste importer.
- [models.md](docs/agents/models.md): default model and reasoning level, the first-run providers and the default after a sign-in, provider catalogs and credentials, `enabledModels`, the models.json editor.
- [files-and-access.md](docs/agents/files-and-access.md): the `/api/files` allow-list (the security boundary), worktrees and project grouping, the file tree, new folder / rename / move / delete, in-place text editing (ADR 0009), uploads and chat drops, file previews, web password throttling.
- [settings-ui.md](docs/agents/settings-ui.md): General settings, the Plugins and Skills routes, sidebar group switches, the shared `SettingsUi` blocks. Also before adding a settings section or add pane.
- [side-sessions.md](docs/agents/side-sessions.md): side chats (ADR 0007): the fork copy, the tool allow-list, the hidden boundary message, the shared tab, usage.
- [subagents.md](docs/agents/subagents.md): the built-in subagent setting, profiles, run status, completion notifications, the subagent tab, the Agents strip.
- [web-plugins.md](docs/agents/web-plugins.md): web cards for extension tools and commands (ADR 0008): registration and claims on the session's event bus, the card's root and module, the sandboxed frame, the fallback, a command card's placement and its right-panel tab.
- [client-platform.md](docs/agents/client-platform.md): global shortcuts, the top bar's panels, motion, the mobile keyboard, viewport and swipe, the sidebar's open state, the terminal, sound and notifications, parts loaded when first opened, the launcher.
- [kanban.md](docs/agents/kanban.md): the project's board served by kanban-core over HTTP (`KANBAN_CORE_BASE_URL`, `KANBAN_CORE_API_KEY`; missing config is a `refused` failure), the action route with its typed refusals and request gate, the HTTP adapters, the client cache, the agent tool's token-bounded projections, per-lane instructions, the board view / lane strip / sidebar marker / composer lane choice, card drag moves and lane reordering, card keys (`PIWEB-42`), the card detail tab (Markdown editor, draft creation), card comments, the card activity trail, and the attachment proxy.

---

## Session lessons

- **Any pi-web work**: never touch `agegr/pi-web`, even read-only, and never mention an upstream issue in any output (no number, link, title, or paraphrase) in chat, commit messages, PR titles, descriptions or comments, Kanban card text or comments, docs, or code comments. Name a failing test or a prior change by file path only. Refer to this fork's own cards as `PIWEB-NN`. Before posting any PR, commit, or comment, search the text for `#` followed by a number and remove every upstream reference the search finds; this fork's card keys have no `#`, so no search hit is safe to keep unless it names a test by path without a number. Why: the user forbids it outright, twice over, and a mention in a PR description slipped through once already.
- **A kanban card can vanish mid-run**: another session may delete it, so re-read the card before each lane move. Why: the update then refuses with "Card not found".
- **A lane says "merge back to main"**: in this repo that means the fork's `kanban` branch through a PR; `main` is the release line. Why: merging the kanban line into `main` drags 120 commits onto a release branch.
- **Proof**: a screenshot or video of the real flow in the UI is proof; source, logs, and end-state shots are not. Why: only the invocation shows the claim.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
