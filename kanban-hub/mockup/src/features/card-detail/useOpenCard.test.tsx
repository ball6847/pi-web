import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "../../lib/store";
import { useOpenCard } from "./useOpenCard";
import type { Board } from "../../types";

const board: Board = {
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
      title: "Card A",
      lane: "backlog",
      desc: "",
      session: null,
      at: "1h",
      comments: [],
      activity: [],
    },
  ],
};

function Probe() {
  const { openCard, closeCard } = useOpenCard();
  const location = useLocation();
  return (
    <div>
      <span data-testid="url">{`${location.pathname}${location.search}`}</span>
      <button onClick={() => openCard(board, board.cards[0])}>open</button>
      <button onClick={closeCard}>close</button>
    </div>
  );
}

beforeEach(() => {
  useUiStore.setState({ selected: null });
});

describe("useOpenCard URL sync (F-010)", () => {
  it("opens a card by writing ?card= and the store selection, and closes by clearing both", () => {
    render(
      <MemoryRouter initialEntries={["/board/pi-web?view=list"]}>
        <Probe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "open" }));
    expect(screen.getByTestId("url")).toHaveTextContent("/board/pi-web?view=list&card=PIW-1");
    expect(useUiStore.getState().selected).toEqual({ boardId: "pi-web", cardId: "a" });

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(screen.getByTestId("url")).toHaveTextContent("/board/pi-web?view=list");
    expect(useUiStore.getState().selected).toBeNull();
  });
});
