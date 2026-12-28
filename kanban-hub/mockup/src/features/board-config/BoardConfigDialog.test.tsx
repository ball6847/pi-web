import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { useBoards } from "../../lib/boards-data";
import { useUiStore } from "../../lib/store";
import { BoardConfigDialog } from "./BoardConfigDialog";
import type { Board } from "../../types";

vi.mock("../../lib/api", () => ({
  api: {
    boards: vi.fn(),
    patchBoard: vi.fn(),
    createBoard: vi.fn(),
    createCard: vi.fn(),
    patchCard: vi.fn(),
    deleteCard: vi.fn(),
    addComment: vi.fn(),
    login: vi.fn(),
  },
}));

const seedBoard: Board = {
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
      id: "b",
      number: 2,
      title: "Card in Todo",
      lane: "todo",
      desc: "",
      session: null,
      at: "1h",
      comments: [],
      activity: [],
    },
  ],
};

// The fake server: PATCH applies to this copy, GET (a reload/refetch) reads it.
let serverBoard: Board;

function Harness() {
  const boardsQuery = useBoards();
  const board = boardsQuery.data?.boards[0];
  if (!board) return null;
  return <BoardConfigDialog open board={board} onClose={vi.fn()} />;
}

async function renderDialog(tab: "general" | "lanes" = "lanes") {
  // Mirror the app's client (main.tsx): a background refetch must not be
  // able to overwrite an as-you-type local patch before its blur commit.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  if (tab === "lanes") {
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Lanes" }));
    fireEvent.click(screen.getByRole("tab", { name: "Lanes" }));
  } else {
    await screen.findByRole("tab", { name: "General" });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  serverBoard = structuredClone(seedBoard);
  useUiStore.setState({ authed: true, mutationError: null });
  vi.mocked(api.boards).mockImplementation(() =>
    Promise.resolve({ boards: [structuredClone(serverBoard)], revision: 1 }),
  );
  vi.mocked(api.patchBoard).mockImplementation((_boardId, patch) => {
    serverBoard = { ...serverBoard, ...patch };
    return Promise.resolve({ board: structuredClone(serverBoard) });
  });
});

describe("BoardConfigDialog text rollback (F-013)", () => {
  it("restores the last persisted prefix when the blur save fails", async () => {
    vi.mocked(api.patchBoard).mockRejectedValueOnce(new Error("Request failed (500)"));
    await renderDialog("general");

    const prefix = screen.getByDisplayValue("PIW");
    fireEvent.change(prefix, { target: { value: "XYZ" } });
    expect(prefix).toHaveValue("XYZ");
    fireEvent.focusOut(prefix);

    // The notice says the change rolled back — the field must show it too.
    await waitFor(() => expect(prefix).toHaveValue("PIW"));
    expect(serverBoard.prefix).toBe("PIW");
    expect(useUiStore.getState().mutationError).toBe("Couldn't save the board — change rolled back");
  });
});

describe("BoardConfigDialog lane persistence (F-002)", () => {
  it("persists a lane rename on blur, a move immediately, and a delete with its cards rehomed", async () => {
    await renderDialog();

    const laneName = screen.getAllByLabelText("Lane name")[1];
    fireEvent.focus(laneName);
    fireEvent.change(laneName, { target: { value: "To do!" } });
    // The local as-you-type patch must render before blur commits, exactly
    // as it does between a real user's keystroke and their Tab away.
    await waitFor(() => expect(laneName).toHaveValue("To do!"));
    fireEvent.focusOut(laneName);
    await waitFor(() =>
      expect(serverBoard.lanes.map((lane) => lane.name)).toEqual(["Backlog", "To do!", "Done"]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Move To do! lane up" }));
    await waitFor(() =>
      expect(serverBoard.lanes.map((lane) => lane.id)).toEqual(["todo", "backlog", "done"]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete To do! lane" }));
    await waitFor(() => expect(serverBoard.lanes.map((lane) => lane.id)).toEqual(["backlog", "done"]));
    // The card that lived in Todo must reach the server in Backlog too, or a
    // reload would resurrect it in a lane that no longer exists.
    expect(serverBoard.cards).toEqual([expect.objectContaining({ id: "b", lane: "backlog" })]);
  });

  it("persists lane instructions on blur and a new lane immediately", async () => {
    await renderDialog();

    const instructions = screen.getByLabelText("Lane instructions for Todo");
    fireEvent.focus(instructions);
    fireEvent.change(instructions, { target: { value: "Ship it" } });
    await waitFor(() => expect(instructions).toHaveValue("Ship it"));
    fireEvent.focusOut(instructions);
    await waitFor(() =>
      expect(serverBoard.lanes.find((lane) => lane.id === "todo")?.instructions).toBe("Ship it"),
    );

    fireEvent.change(screen.getByLabelText("New lane name"), { target: { value: "QA" } });
    fireEvent.click(screen.getByRole("button", { name: "Add lane" }));
    await waitFor(() =>
      expect(serverBoard.lanes.map((lane) => lane.name)).toEqual(["Backlog", "Todo", "Done", "QA"]),
    );
  });
});
