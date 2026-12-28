import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import {
  BOARDS_QUERY_KEY,
  useCardActions,
  usePatchBoard,
  usePatchCard,
  type BoardsData,
} from "./boards-data";
import { useUiStore } from "./store";
import type { Board } from "../types";

vi.mock("./api", () => ({
  api: {
    boards: vi.fn(),
    createBoard: vi.fn(),
    createCard: vi.fn(),
    patchCard: vi.fn(),
    deleteCard: vi.fn(),
    addComment: vi.fn(),
    patchBoard: vi.fn(),
    login: vi.fn(),
  },
}));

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
  ],
  cards: [
    {
      id: "a",
      number: 1,
      title: "Original title",
      lane: "backlog",
      desc: "",
      session: null,
      at: "1h",
      comments: [],
      activity: [],
    },
  ],
};

function makeHarness() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData<BoardsData>(BOARDS_QUERY_KEY, { boards: [structuredClone(board)], revision: 1 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

const cachedBoard = (queryClient: QueryClient) =>
  queryClient.getQueryData<BoardsData>(BOARDS_QUERY_KEY)?.boards[0];

beforeEach(() => {
  vi.clearAllMocks();
  useUiStore.setState({ mutationError: null });
});

describe("boards-data mutation rollback (F-001)", () => {
  it("rolls an optimistic card patch back and surfaces the failure when the save rejects", async () => {
    let rejectSave: (error: Error) => void = () => undefined;
    vi.mocked(api.patchCard).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const { queryClient, wrapper } = makeHarness();
    const { result } = renderHook(() => usePatchCard(), { wrapper });

    act(() => {
      result.current.mutate({ boardId: "pi-web", cardId: "a", patch: { title: "Unsaved title" } });
    });
    // The optimistic patch is visible while the save is in flight.
    await waitFor(() => expect(cachedBoard(queryClient)?.cards[0].title).toBe("Unsaved title"));

    act(() => rejectSave(new Error("Request failed (500)")));
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(cachedBoard(queryClient)?.cards[0].title).toBe("Original title");
    expect(useUiStore.getState().mutationError).toBe("Couldn't save the card — change rolled back");
  });

  it("keeps a confirmed interleaved write when an earlier overlapping save fails (F-014)", async () => {
    let serverBoard = structuredClone(board);
    serverBoard.cards = [
      ...serverBoard.cards,
      { ...structuredClone(board.cards[0]), id: "b", number: 2, title: "Original B" },
    ];
    let rejectSave: (error: Error) => void = () => undefined;
    vi.mocked(api.patchCard).mockImplementation((_boardId, cardId, patch) => {
      if (cardId === "a")
        return new Promise((_resolve, reject) => {
          rejectSave = reject;
        });
      const { status: patchStatus, ...patchFields } = patch;
      serverBoard = {
        ...serverBoard,
        cards: serverBoard.cards.map((c) =>
          c.id === cardId
            ? {
                ...c,
                ...patchFields,
                ...(patchStatus !== undefined ? { status: patchStatus ?? undefined } : {}),
              }
            : c,
        ),
      };
      return Promise.resolve({ board: structuredClone(serverBoard) });
    });
    const { queryClient, wrapper } = makeHarness();
    queryClient.setQueryData<BoardsData>(BOARDS_QUERY_KEY, {
      boards: [structuredClone(serverBoard)],
      revision: 1,
    });
    const { result } = renderHook(() => usePatchCard(), { wrapper });

    act(() => {
      result.current.mutate({ boardId: "pi-web", cardId: "a", patch: { title: "Unsaved A" } });
    });
    await waitFor(() => expect(cachedBoard(queryClient)?.cards[0].title).toBe("Unsaved A"));

    act(() => {
      result.current.mutate({ boardId: "pi-web", cardId: "b", patch: { title: "Confirmed B" } });
    });
    await waitFor(() => expect(cachedBoard(queryClient)?.cards[1].title).toBe("Confirmed B"));

    act(() => rejectSave(new Error("Request failed (500)")));
    await waitFor(() => expect(cachedBoard(queryClient)?.cards[0].title).toBe("Original title"));
    // The whole-cache snapshot restore this replaces would have rewound B too.
    expect(cachedBoard(queryClient)?.cards[1].title).toBe("Confirmed B");
  });

  it("persists mark-as-read and comment-delete through the card PATCH (F-017)", async () => {
    vi.mocked(api.patchCard).mockResolvedValue({ board: structuredClone(board) });
    const { wrapper } = makeHarness();
    const { result } = renderHook(() => useCardActions(), { wrapper });
    const cardWithComments = {
      ...structuredClone(board.cards[0]),
      status: "unread" as const,
      comments: [
        { who: "ball", body: "keep", at: "1h" },
        { who: "ball", body: "drop", at: "2h" },
      ],
    };

    act(() => result.current.markAsRead("pi-web", "a"));
    await waitFor(() => expect(api.patchCard).toHaveBeenCalledWith("pi-web", "a", { status: null }));

    act(() => result.current.deleteComment(structuredClone(board), cardWithComments, 1));
    await waitFor(() =>
      expect(api.patchCard).toHaveBeenCalledWith("pi-web", "a", {
        comments: [{ who: "ball", body: "keep", at: "1h" }],
      }),
    );
  });

  it("rolls an optimistic lane patch back when the board save rejects", async () => {
    vi.mocked(api.patchBoard).mockRejectedValue(new Error("Request failed (500)"));
    const { queryClient, wrapper } = makeHarness();
    const { result } = renderHook(() => usePatchBoard(), { wrapper });

    act(() => {
      result.current.mutate({
        boardId: "pi-web",
        patch: {
          lanes: board.lanes.map((lane) => (lane.id === "todo" ? { ...lane, name: "Renamed" } : lane)),
        },
      });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cachedBoard(queryClient)?.lanes.map((lane) => lane.name)).toEqual(["Backlog", "Todo"]);
    expect(useUiStore.getState().mutationError).toBe("Couldn't save the board — change rolled back");
  });
});
