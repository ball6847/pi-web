import { describe, expect, it, vi } from "vitest";

describe("ui store hardening (F-007/F-018)", () => {
  it("validates the stored theme instead of casting it", async () => {
    vi.resetModules();
    localStorage.setItem("kh-theme", "neon");
    const { useUiStore } = await import("./store");
    expect(useUiStore.getState().theme).toBe("system");
    localStorage.removeItem("kh-theme");
  });

  it("bumps the error sequence on a repeat failure with the same message", async () => {
    vi.resetModules();
    const { useUiStore } = await import("./store");
    useUiStore.getState().setMutationError("Couldn't save the board — change rolled back");
    const first = useUiStore.getState().mutationErrorSeq;
    useUiStore.getState().setMutationError("Couldn't save the board — change rolled back");
    expect(useUiStore.getState().mutationErrorSeq).toBe(first + 1);
    useUiStore.getState().setMutationError(null);
    expect(useUiStore.getState().mutationErrorSeq).toBe(first + 1);
  });
});
