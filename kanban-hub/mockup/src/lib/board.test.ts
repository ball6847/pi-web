import { describe, expect, it } from "vitest";
import {
  cardMatches,
  keyOf,
  laneOf,
  markdownExcerpt,
  moveCardInBoard,
  moveLaneInBoard,
  nextCardNumber,
  nextLane,
  removeLaneFromBoard,
  sessionLinkForCard,
  withCardParam,
  withViewParam,
} from "./board";
import type { Board } from "../types";

const board: Board = {
  id: "pi-web",
  name: "pi-web",
  prefix: "PIW",
  updated: "now",
  noticeTemplate: "",
  reminderTurns: 0,
  lanes: [
    { id: "backlog", name: "Backlog", color: "#888", instructions: "", description: "" },
    { id: "todo", name: "Todo", color: "#00f", instructions: "", description: "" },
    { id: "done", name: "Done", color: "#0a0", instructions: "", description: "" },
  ],
  cards: [
    {
      id: "a",
      number: 1,
      title: "A",
      lane: "backlog",
      desc: "",
      session: null,
      at: "1h",
      comments: [],
      activity: [],
    },
    {
      id: "b",
      number: 2,
      title: "B",
      lane: "todo",
      desc: "",
      session: null,
      at: "1h",
      comments: [],
      activity: [],
    },
  ],
};

describe("board helpers", () => {
  it("composes the human card key", () => {
    expect(keyOf(board, board.cards[0])).toBe("PIW-1");
  });

  it("moves a card before a target and records activity", () => {
    const moved = moveCardInBoard(board, "a", "todo", "b");
    expect(moved.cards.map((c) => c.id)).toEqual(["a", "b"]);
    expect(moved.cards[0].lane).toBe("todo");
    expect(moved.cards[0].activity.at(-1)?.text).toContain("Backlog → Todo");
    expect(moved.cards[0].activity.at(-1)?.at).toBe("now");
    expect(board.cards[0].lane).toBe("backlog");
  });

  it("strips markdown for card excerpts", () => {
    expect(markdownExcerpt("## Why\n\nDecouple the **board** from `one` instance. ![shot](x.png)")).toBe(
      "Why Decouple the board from one instance. [shot]",
    );
  });

  it("gives the next number after the highest card number", () => {
    expect(nextCardNumber(board)).toBe(3);
    expect(nextCardNumber({ ...board, cards: [] })).toBe(1);
  });

  it("moves a lane one step and keeps the board at either end", () => {
    expect(moveLaneInBoard(board, "todo", -1).lanes.map((lane) => lane.id)).toEqual([
      "todo",
      "backlog",
      "done",
    ]);
    expect(moveLaneInBoard(board, "todo", 1).lanes.map((lane) => lane.id)).toEqual([
      "backlog",
      "done",
      "todo",
    ]);
    expect(moveLaneInBoard(board, "backlog", -1)).toBe(board);
    expect(moveLaneInBoard(board, "done", 1)).toBe(board);
  });

  it("deletes a lane, sends its cards to Backlog, and keeps Backlog", () => {
    const withoutTodo = removeLaneFromBoard(board, "todo");
    expect(withoutTodo.lanes.map((lane) => lane.id)).toEqual(["backlog", "done"]);
    expect(withoutTodo.cards.find((card) => card.id === "b")?.lane).toBe("backlog");
    expect(board.cards[1].lane).toBe("todo");
    expect(removeLaneFromBoard(board, "backlog")).toBe(board);
  });

  it("knows the next lane and the end of the board", () => {
    expect(nextLane(board, board.cards[0])?.id).toBe("todo");
    expect(nextLane(board, { ...board.cards[1], lane: "done" })).toBeNull();
  });

  it("sets and clears the card param while keeping the rest", () => {
    expect(withCardParam(new URLSearchParams("view=list"), "PIW-42").toString()).toBe(
      "view=list&card=PIW-42",
    );
    expect(withCardParam(new URLSearchParams("card=PIW-42&view=list"), null).toString()).toBe("view=list");
  });

  it("sets the list view param and clears it for the board view", () => {
    expect(withViewParam(new URLSearchParams("card=PIW-42"), "list").toString()).toBe(
      "card=PIW-42&view=list",
    );
    expect(withViewParam(new URLSearchParams("card=PIW-42&view=list"), "board").toString()).toBe(
      "card=PIW-42",
    );
  });

  it("matches cards by title, description, and key for board and search", () => {
    expect(cardMatches(board, board.cards[0], "a")).toBe(true);
    expect(cardMatches(board, board.cards[1], "PIW-2")).toBe(true);
    expect(cardMatches(board, { ...board.cards[0], desc: "needle" }, "NEEDLE")).toBe(true);
    expect(cardMatches(board, board.cards[0], "missing")).toBe(false);
    expect(cardMatches(board, board.cards[0], "  ")).toBe(true);
  });

  it("builds the canonical session link from the one device constant", () => {
    expect(sessionLinkForCard(board.cards[0], "New session")).toEqual({
      harness: "pi",
      deviceId: "ball-macbook",
      sessionId: "sess-a",
      title: "New session",
    });
  });

  it("gives an explicit placeholder lane for a zero-lane board", () => {
    expect(laneOf({ ...board, lanes: [] }, "backlog")).toEqual({
      id: "backlog",
      name: "backlog",
      color: "#86868b",
      instructions: "",
      description: "",
    });
  });

  it("leaves the input params untouched", () => {
    const prev = new URLSearchParams("card=PIW-1");
    withCardParam(prev, "PIW-2");
    withViewParam(prev, "list");
    expect(prev.toString()).toBe("card=PIW-1");
  });
});
