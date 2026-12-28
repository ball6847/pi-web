import type { ActivityEvent, Card, Lane } from "../types";

export const laneTemplate: Lane[] = [
  { id: "backlog", name: "Backlog", color: "#86868b", instructions: "", description: "" },
  { id: "todo", name: "Todo", color: "#0071e3", instructions: "", description: "" },
  { id: "plan", name: "Plan", color: "#7d4fc9", instructions: "", description: "" },
  { id: "implement", name: "Implement", color: "#e86a17", instructions: "", description: "" },
  { id: "review", name: "Review", color: "#0a84ff", instructions: "", description: "" },
  { id: "done", name: "Done", color: "#248a3d", instructions: "", description: "" },
];

type CardSeed = Omit<Card, "id" | "number" | "title" | "lane" | "desc" | "activity">;
type CardSeedExtra = Partial<CardSeed> & { activity?: (string | ActivityEvent)[] };
const makeCard = (
  id: string,
  number: number,
  title: string,
  lane: string,
  desc: string,
  extra: CardSeedExtra = {},
): Card => {
  const { activity: rawActivity, ...seedFields } = extra;
  return {
    id,
    number,
    title,
    lane,
    desc,
    session: null,
    at: "2h",
    comments: [],
    ...seedFields,
    activity: (rawActivity ?? ["Created in Backlog"]).map((event) =>
      typeof event === "string" ? { text: event, at: seedFields.at ?? "2h" } : event,
    ),
  };
};
const linked = (deviceId: string, harness: string, title: string): Partial<CardSeed> => ({
  session: {
    harness,
    deviceId,
    sessionId: title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, ""),
    title,
  },
});

export const boards = [
  {
    id: "pi-web",
    name: "pi-web",
    prefix: "PIW",
    updated: "2 min ago",
    cards: [
      makeCard(
        "c1",
        132,
        "Move kanban board to Kanban Hub server",
        "implement",
        [
          "## Why",
          "",
          "Decouple the board from a **single pi-web instance** so every machine sees the *same board*, and other harnesses can join through MCP.",
          "",
          "> One board per project. Every machine is a client.",
          "",
          "## Checklist",
          "",
          "- [x] PRD and diagrams signed off",
          "- [x] MCP bridge is the only agent surface",
          "- [ ] Server deployed on the always-online machine",
          "- [ ] Second machine connected",
          "",
          "## Contract",
          "",
          "| Piece | Speaks | Carries |",
          "| --- | --- | --- |",
          "| Bridge | MCP (stdio) | `projectRoot` on every call |",
          "| Server | HTTP JSON | token + device |",
          "",
          "```ts",
          "kanban_connect({ projectRoot, boardId }) // writes kanban.json",
          "```",
          "",
          "---",
          "",
          "![Board on the second machine](https://picsum.photos/seed/kanban-hub/880/360)",
          "",
          "See the [PRD](../docs/prd.md) for the full spec.",
        ].join("\n"),
        {
          ...linked("ball-macbook", "pi", "Design session"),
          at: "12m",
          status: "running",
          comments: [
            {
              who: "ball",
              body: "Locked: the stdio MCP bridge is the only agent surface.",
              at: "09:41",
            },
            {
              who: "pi agent",
              body: "PRD, glossary and all three diagrams updated to match. Mockup is next.",
              at: "10:03",
            },
            {
              who: "ball",
              body: "Same board, seen from the second machine:",
              at: "10:20",
              images: ["https://picsum.photos/seed/kanban-board/880/420"],
            },
          ],
          activity: [
            { text: "Moved Todo → Plan", at: "2d" },
            { text: "Moved Plan → Implement", at: "1h" },
            { text: "Comment added", at: "09:41" },
            { text: "Linked pi session", at: "09:30" },
          ],
        },
      ),
      makeCard(
        "c12",
        133,
        "Build the MCP bridge skeleton",
        "implement",
        "Stdio server that resolves kanban.json from projectRoot and forwards tool calls to the HTTP API.",
        {
          ...linked("ball-macbook", "claude-code", "Bridge session"),
          at: "44m",
          status: "awaiting",
          comments: [
            { who: "claude-code", body: "Tool schemas drafted for list/connect/read.", at: "09:58" },
          ],
          activity: ["Created in Todo", "Moved Todo → Implement"],
        },
      ),
      makeCard(
        "c2",
        131,
        "Write PRD for shared board",
        "review",
        "Scope the MVP to AC 1, 2 and 5 with one access token and device identity on writes.",
        {
          ...linked("ball-macbook", "pi", "PRD session"),
          at: "1h",
          status: "unread",
          comments: [
            { who: "ball", body: "Clarity 96/100 after 8 rounds. Ready for diagrams.", at: "Yesterday" },
          ],
          activity: ["Created in Backlog", "Moved Backlog → Todo", "Moved Todo → Review"],
        },
      ),
      makeCard(
        "c13",
        130,
        "Design dashboard login with access token",
        "review",
        "One Access token field, exchanged for an HttpOnly session cookie. Rotation logs out every machine.",
        { at: "3h", activity: ["Created in Plan", "Moved Plan → Review"] },
      ),
      makeCard(
        "c4",
        125,
        "Add board switcher to top bar",
        "plan",
        "Switch boards without leaving the board screen; keep the current card open when possible.",
        { at: "1d", activity: ["Created in Backlog", "Moved Backlog → Plan"] },
      ),
      makeCard(
        "c14",
        129,
        "Decide device identity format",
        "plan",
        "Self-declared device name from bridge env, stored on links and activity. Label only, not proof.",
        { at: "1d", activity: ["Created in Todo", "Moved Todo → Plan"] },
      ),
      makeCard(
        "c3",
        128,
        "Fix session link pruning edge case",
        "todo",
        "A stale cached session path can unlink a live card. Re-verify with existsSync before pruning.",
        {
          ...linked("studio-mini", "codex", "Pruning session"),
          at: "2d",
          status: "unread",
        },
      ),
      makeCard(
        "c15",
        126,
        "Audit card key collisions across boards",
        "todo",
        "Two boards must never both answer to PIW-42 on the same server.",
        { at: "2d" },
      ),
      makeCard(
        "c6",
        127,
        "Investigate MCP idle release losing deferred tools",
        "backlog",
        "Deferred tools disappear after idle release in one reported case on pi-web.",
        { at: "3d" },
      ),
      makeCard(
        "c16",
        124,
        "Spike: read board from a second machine",
        "backlog",
        "Prove the same slug resolves to the same board from a different local path.",
        { at: "3d" },
      ),
      makeCard(
        "c5",
        119,
        "Ship session sidebar search",
        "done",
        "Search sessions by title across projects, with the same fuzzy matcher as files.",
        {
          ...linked("studio-mini", "pi", "Sidebar session"),
          at: "Mon",
          comments: [{ who: "pi agent", body: "All gates pass: npm test, tsc, lint.", at: "Mon" }],
          activity: ["Moved Review → Done", "Comment added"],
        },
      ),
      makeCard(
        "c17",
        118,
        "Land worktree grouping in sidebar",
        "done",
        "Sessions from every worktree group under the resolved project root.",
        {
          ...linked("ball-macbook", "codex", "Worktree session"),
          at: "Sun",
          activity: ["Moved Implement → Review", "Moved Review → Done"],
        },
      ),
    ],
  },
  {
    id: "homelab",
    name: "homelab",
    prefix: "LAB",
    updated: "1 hr ago",
    cards: [
      makeCard(
        "c8",
        17,
        "Back up kanban server nightly",
        "implement",
        "Snapshot the server store to the NAS every night and test a restore monthly.",
        {
          ...linked("nas-01", "claude-code", "Ops session"),
          at: "26m",
          comments: [{ who: "claude-code", body: "Cron drafted, testing restore now.", at: "08:12" }],
          activity: ["Moved Todo → Implement"],
        },
      ),
      makeCard(
        "c7",
        18,
        "Rotate Tailscale keys",
        "todo",
        "Quarterly rotation for the always-online server.",
        {
          at: "5h",
        },
      ),
      makeCard("c18", 16, "Label spare drives", "backlog", "Two unlabeled 2 TB drives in the drawer.", {
        at: "2d",
      }),
      makeCard(
        "c9",
        15,
        "Upgrade router firmware",
        "done",
        "Done during the Sunday window, no downtime noticed.",
        {
          ...linked("nas-01", "codex", "Network session"),
          at: "Sun",
          activity: ["Moved Review → Done"],
        },
      ),
    ],
  },
  {
    id: "personal-site",
    name: "personal-site",
    prefix: "SITE",
    updated: "3 days ago",
    cards: [
      makeCard("c10", 9, "Refresh projects page", "plan", "Add Kanban Hub once the mockup settles.", {
        at: "3d",
        activity: ["Created in Backlog", "Moved Backlog → Plan"],
      }),
      makeCard(
        "c19",
        10,
        "Draft notes on local-first tools",
        "backlog",
        "Short post: what breaks when a board lives on one machine.",
        { at: "4d" },
      ),
      makeCard("c11", 8, "Compress hero images", "done", "Save 1.2 MB on first load.", {
        ...linked("ball-macbook", "pi", "Site session"),
        at: "Last week",
        activity: ["Moved Review → Done"],
      }),
    ],
  },
];
