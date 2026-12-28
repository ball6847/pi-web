import { describe, expect, it } from "vitest";
import {
  appendBoardToList,
  patchBoardInList,
  replaceBoardInList,
  restoreCardFromSnapshot,
  rollbackCardPatch,
} from "./boards-data";
import type { Board } from "../types";

const board = (id: string, name: string): Board => ({
  id,
  name,
  prefix: "PIW",
  updated: "now",
  noticeTemplate: "",
  reminderTurns: 0,
  lanes: [{ id: "backlog", name: "Backlog", color: "#888", instructions: "", description: "" }],
  cards: [],
});

describe("boards-data pure cache core", () => {
  it("patches only the matching board and leaves the others untouched", () => {
    const boards = [board("a", "A"), board("b", "B")];
    const patched = patchBoardInList(boards, "b", (entry) => ({ ...entry, name: "B2" }));
    expect(patched.map((entry) => entry.name)).toEqual(["A", "B2"]);
    expect(patched[0]).toBe(boards[0]);
    expect(patched).not.toBe(boards);
    expect(boards[1].name).toBe("B");
  });

  it("returns a new list even when no board matches", () => {
    const boards = [board("a", "A")];
    const patched = patchBoardInList(boards, "missing", (entry) => ({ ...entry, name: "X" }));
    expect(patched).toEqual(boards);
    expect(patched[0]).toBe(boards[0]);
  });

  it("replaces a board by id from a server response", () => {
    const boards = [board("a", "A"), board("b", "B")];
    const next = board("b", "B from server");
    const replaced = replaceBoardInList(boards, next);
    expect(replaced[1]).toBe(next);
    expect(replaced[0]).toBe(boards[0]);
  });

  it("restores only the dragged card from a snapshot, keeping later writes", () => {
    const previous: Board = {
      ...board("a", "A"),
      cards: [
        {
          id: "x",
          number: 1,
          title: "X before",
          lane: "backlog",
          desc: "",
          session: null,
          at: "1h",
          comments: [],
          activity: [],
        },
        {
          id: "y",
          number: 2,
          title: "Y before",
          lane: "backlog",
          desc: "",
          session: null,
          at: "1h",
          comments: [],
          activity: [],
        },
      ],
    };
    const current: Board = {
      ...previous,
      cards: [
        { ...previous.cards[1], title: "Y confirmed later" },
        { ...previous.cards[0], title: "X dragged", lane: "todo" },
      ],
    };
    const restored = restoreCardFromSnapshot(current, previous, "x");
    expect(restored.cards.map((c) => c.id)).toEqual(["x", "y"]);
    expect(restored.cards[0].title).toBe("X before");
    expect(restored.cards[1].title).toBe("Y confirmed later");
  });

  it("rolls back only the patched card's fields, keeping an interleaved write", () => {
    const previous: Board = {
      ...board("a", "A"),
      cards: [
        {
          id: "x",
          number: 1,
          title: "X before",
          lane: "backlog",
          desc: "",
          session: null,
          at: "1h",
          comments: [],
          activity: [],
        },
        {
          id: "y",
          number: 2,
          title: "Y before",
          lane: "backlog",
          desc: "",
          session: null,
          at: "1h",
          comments: [],
          activity: [],
        },
      ],
    };
    const current: Board = {
      ...previous,
      cards: [
        { ...previous.cards[0], title: "X unsaved" },
        { ...previous.cards[1], title: "Y confirmed later" },
      ],
    };
    const restored = rollbackCardPatch(current, previous, "x", { title: "X unsaved" });
    expect(restored.cards.map((c) => c.title)).toEqual(["X before", "Y confirmed later"]);
  });

  it("appends a created board without mutating the cached list", () => {
    const boards = [board("a", "A")];
    const created = board("b", "B");
    const appended = appendBoardToList(boards, created);
    expect(appended.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(boards).toHaveLength(1);
  });
});
