import { beforeEach, describe, expect, it } from "vitest";
import { DB_STORAGE_KEY, parseStoredDb, writeStoredDb } from "./handlers";
import type { Board } from "../types";

const storedBoard: Board = {
  id: "pi-web",
  name: "pi-web",
  prefix: "PIW",
  updated: "now",
  noticeTemplate: "",
  reminderTurns: 0,
  lanes: [{ id: "backlog", name: "Backlog", color: "#888", instructions: "", description: "" }],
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
  ],
};

beforeEach(() => {
  sessionStorage.clear();
});

describe("mock sessionStorage mirror (F-015)", () => {
  it("trusts a well-shaped versioned payload", () => {
    expect(parseStoredDb(JSON.stringify([storedBoard]))).toEqual([storedBoard]);
    expect(writeStoredDb(sessionStorage, [storedBoard])).toBe(true);
    expect(parseStoredDb(sessionStorage.getItem(DB_STORAGE_KEY))).toEqual([storedBoard]);
  });

  it("falls back to the seed for corrupt or wrong-shape payloads", () => {
    expect(parseStoredDb("{not json")).toBeNull();
    expect(parseStoredDb(JSON.stringify([{ id: 1 }]))).toBeNull();
    expect(parseStoredDb(JSON.stringify({ boards: [] }))).toBeNull();
    expect(parseStoredDb(null)).toBeNull();
  });

  it("makes storage write failures non-fatal", () => {
    const quotaStorage = {
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
    };
    expect(writeStoredDb(quotaStorage, [storedBoard])).toBe(false);
  });
});
