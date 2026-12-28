import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "../../lib/store";
import { CardDetailSheet } from "./CardDetailSheet";
import type { Board } from "../../types";

const commentMutate = vi.hoisted(() => vi.fn());
const readImagesMock = vi.hoisted(() => vi.fn());
const boardsRef = vi.hoisted(() => ({ current: [] as Board[] }));

vi.mock("../../lib/ui/read-image-files", () => ({
  readImageFilesAsDataUrls: readImagesMock,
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
      title: "Card A",
      lane: "backlog",
      desc: "First",
      session: null,
      at: "1h",
      comments: [],
      activity: [],
    },
    {
      id: "b",
      number: 2,
      title: "Card B",
      lane: "todo",
      desc: "Second",
      session: null,
      at: "2h",
      comments: [],
      activity: [],
    },
  ],
};

const otherBoard: Board = {
  ...board,
  id: "other",
  name: "other",
  prefix: "OTH",
  cards: [{ ...board.cards[0], title: "Other board A" }],
};

vi.mock("../../lib/boards-data", () => ({
  useBoards: () => ({ data: { boards: boardsRef.current, revision: 1 } }),
  usePatchCard: () => ({ mutate: vi.fn() }),
  useCardActions: () => ({
    moveCard: vi.fn(),
    startSession: vi.fn(),
    linkToggle: vi.fn(),
    deleteCard: vi.fn(),
    markAsRead: vi.fn(),
    deleteComment: vi.fn(),
  }),
  useAddComment: () => ({ mutate: commentMutate }),
}));

function renderSheet() {
  const queryClient = new QueryClient();
  return render(
    <MemoryRouter initialEntries={["/board/pi-web?card=PIW-1"]}>
      <QueryClientProvider client={queryClient}>
        <CardDetailSheet copiedKey="" onCopy={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  commentMutate.mockClear();
  readImagesMock.mockReset();
  readImagesMock.mockResolvedValue([]);
  boardsRef.current = [board];
  useUiStore.setState({ selected: { boardId: "pi-web", cardId: "a" } });
});

describe("CardDetailSheet per-card reset (F-003)", () => {
  it("clears a comment draft and expanded mode when another card opens, so nothing can post to it", () => {
    renderSheet();
    const composer = screen.getByLabelText("Add a comment");
    fireEvent.change(composer, { target: { value: "draft written for card A" } });
    expect(composer).toHaveValue("draft written for card A");

    fireEvent.click(screen.getByRole("button", { name: "Expand full" }));
    expect(document.querySelector("aside.detail")).toHaveClass("full");

    act(() => {
      useUiStore.setState({ selected: { boardId: "pi-web", cardId: "b" } });
    });

    expect(screen.getByLabelText("Card title")).toHaveValue("Card B");
    expect(screen.getByLabelText("Add a comment")).toHaveValue("");
    expect(document.querySelector("aside.detail")).not.toHaveClass("full");

    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(commentMutate).not.toHaveBeenCalled();
  });

  it("drops a pending image attach when the card changes before the read resolves (F-016)", async () => {
    let resolveRead: (urls: string[]) => void = () => undefined;
    readImagesMock.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const { container } = renderSheet();
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    fireEvent.change(fileInput!, {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });

    act(() => {
      useUiStore.setState({ selected: { boardId: "pi-web", cardId: "b" } });
    });
    await act(async () => {
      resolveRead(["data:image/png;base64,AAA"]);
    });

    expect(screen.queryByAltText("Attachment")).toBeNull();
    fireEvent.change(screen.getByLabelText("Add a comment"), { target: { value: "for B" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(commentMutate).toHaveBeenCalledWith(
      expect.objectContaining({ cardId: "b", images: [] }),
      expect.anything(),
    );
  });

  it("resets drafts for the same card id on a different board (F-016)", () => {
    boardsRef.current = [board, otherBoard];
    renderSheet();
    fireEvent.change(screen.getByLabelText("Add a comment"), {
      target: { value: "draft written for pi-web A" },
    });

    act(() => {
      useUiStore.setState({ selected: { boardId: "other", cardId: "a" } });
    });

    expect(screen.getByLabelText("Card title")).toHaveValue("Other board A");
    expect(screen.getByLabelText("Add a comment")).toHaveValue("");
  });

  it("clears the comment draft when the sheet closes", () => {
    renderSheet();
    fireEvent.change(screen.getByLabelText("Add a comment"), {
      target: { value: "draft written for card A" },
    });

    act(() => {
      useUiStore.setState({ selected: null });
    });
    act(() => {
      useUiStore.setState({ selected: { boardId: "pi-web", cardId: "a" } });
    });

    expect(screen.getByLabelText("Add a comment")).toHaveValue("");
  });
});
