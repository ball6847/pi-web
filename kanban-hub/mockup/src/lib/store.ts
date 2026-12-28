import { create } from "zustand";

export type ThemePref = "light" | "dark" | "system";
export type BoardMode = "board" | "list";

interface UiState {
  theme: ThemePref;
  authed: boolean;
  mode: BoardMode;
  selected: { boardId: string; cardId: string } | null;
  mutationError: string | null;
  /** Bumps on every non-null set, so a repeat failure restarts the notice timer (F-018). */
  mutationErrorSeq: number;
  setMutationError: (mutationError: string | null) => void;
  setTheme: (theme: ThemePref) => void;
  setAuthed: (authed: boolean) => void;
  setMode: (mode: BoardMode) => void;
  setSelected: (selected: UiState["selected"]) => void;
}

const storedTheme = localStorage.getItem("kh-theme");

export const useUiStore = create<UiState>((set) => ({
  // Validate the stored value: a corrupt/foreign entry falls back to system (F-007).
  theme:
    storedTheme === "light" || storedTheme === "dark" || storedTheme === "system" ? storedTheme : "system",
  authed: localStorage.getItem("kh-authed") === "1",
  mode: "board",
  selected: null,
  mutationError: null,
  mutationErrorSeq: 0,
  setMutationError: (mutationError) =>
    set((state) => ({
      mutationError,
      mutationErrorSeq: mutationError ? state.mutationErrorSeq + 1 : state.mutationErrorSeq,
    })),
  setTheme: (theme) => {
    localStorage.setItem("kh-theme", theme);
    set({ theme });
  },
  setAuthed: (authed) => {
    if (authed) localStorage.setItem("kh-authed", "1");
    else localStorage.removeItem("kh-authed");
    set({ authed });
  },
  setMode: (mode) => set({ mode }),
  setSelected: (selected) => set({ selected }),
}));
