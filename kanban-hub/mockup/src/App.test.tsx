import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { ApiError } from "./lib/api";
import { useUiStore } from "./lib/store";
import type { Board } from "./types";

const boardsState = vi.hoisted(() => ({
  current: {} as {
    data?: { boards: Board[]; revision: number };
    isLoading: boolean;
    isError: boolean;
    error: Error | null;
    refetch: () => void;
  },
}));

vi.mock("./lib/boards-data", () => ({
  useBoards: () => boardsState.current,
}));
vi.mock("./features/auth/LoginScreen", () => ({ LoginScreen: () => <div>Login screen</div> }));
vi.mock("./features/board/BoardPage", () => ({ BoardPage: () => <div>Board page</div> }));
vi.mock("./features/board-config/BoardConfigDialog", () => ({
  BoardConfigDialog: () => null,
}));
vi.mock("./features/boards/BoardsPage", () => ({ BoardsPage: () => <div>Boards page</div> }));
vi.mock("./features/boards/BoardsSidebar", () => ({ BoardsSidebar: () => null }));
vi.mock("./features/boards/NewBoardDialog", () => ({ NewBoardDialog: () => null }));
vi.mock("./features/card-detail/CardDetailSheet", () => ({ CardDetailSheet: () => null }));
vi.mock("./features/compose/ComposeCardSheet", () => ({ ComposeCardSheet: () => null }));
vi.mock("./features/search/SearchPage", () => ({ SearchPage: () => <div>Search page</div> }));
vi.mock("./features/settings/SettingsPage", () => ({ SettingsPage: () => <div>Settings page</div> }));
vi.mock("./features/theme/ThemeSwitch", () => ({ ThemeSwitch: () => null }));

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

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="url">{`${location.pathname}${location.search}`}</span>;
}

function renderApp(route: string) {
  const queryClient = new QueryClient();
  return render(
    <MemoryRouter initialEntries={[route]}>
      <QueryClientProvider client={queryClient}>
        <App />
        <LocationProbe />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useUiStore.setState({ authed: true, selected: null, mutationError: null });
  boardsState.current = {
    data: { boards: [board], revision: 1 },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
});

describe("App boards-query and URL edges (F-004/F-007)", () => {
  it("shows a retry/log-out error state instead of 'No boards yet' when the query fails", () => {
    const refetch = vi.fn();
    boardsState.current = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("Request failed (500)"),
      refetch,
    };
    renderApp("/board/pi-web");
    expect(screen.getByText("Couldn't load boards")).toBeInTheDocument();
    expect(screen.queryByText("No boards yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("returns to login on a 401 boards response", async () => {
    boardsState.current = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError("Request failed (401)", 401),
      refetch: vi.fn(),
    };
    renderApp("/board/pi-web");
    await waitFor(() => expect(screen.getByText("Login screen")).toBeInTheDocument());
    expect(useUiStore.getState().authed).toBe(false);
  });

  it("redirects an unknown slug to the first board", async () => {
    renderApp("/board/nope");
    await waitFor(() => expect(screen.getByTestId("url")).toHaveTextContent("/board/pi-web"));
  });

  it("does not throw on a malformed slug and redirects it", async () => {
    renderApp("/board/%E0%A4%A");
    await waitFor(() => expect(screen.getByTestId("url")).toHaveTextContent("/board/pi-web"));
  });

  it("removes an unmatched ?card= param", async () => {
    renderApp("/board/pi-web?card=NOPE-9");
    await waitFor(() => expect(screen.getByTestId("url")).toHaveTextContent("/board/pi-web"));
    expect(screen.getByTestId("url").textContent).not.toContain("card=");
  });
});
