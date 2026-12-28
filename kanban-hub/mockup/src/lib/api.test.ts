import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api client hardening (F-008)", () => {
  it("encodes board and card ids in the path", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ board: {} }), { status: 200 })),
    );
    vi.stubGlobal("fetch", fetchMock);
    await api.patchCard("a/b", "c?d", { title: "X" });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/boards/a%2Fb/cards/c%3Fd"),
      expect.anything(),
    );
  });

  it("surfaces the HTTP status when an error body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("bad gateway", { status: 502 }))),
    );
    const error = await api.boards().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, message: "Request failed (502)" });
  });

  it("rejects a boards payload with the wrong shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ boards: [{ id: 1 }], revision: 1 }), { status: 200 })),
      ),
    );
    await expect(api.boards()).rejects.toThrow("Boards response had an unexpected shape");
  });
});
