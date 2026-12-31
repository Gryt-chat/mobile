import { afterEach, describe, expect, it, vi } from "vitest";

const disk = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async (key: string) => disk.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void disk.set(key, value),
  deleteItemAsync: async (key: string) => void disk.delete(key),
}));

import { keepRefreshed, readTokens, refreshRefused, refreshRequest, writeTokens } from "./tokens";

const HOST = "chat.example.com:5000";

afterEach(() => disk.clear());

describe("refresh token rotation", () => {
  it("asks the server to rotate", () => {
    expect(refreshRequest("rt")).toEqual({ refreshToken: "rt", rotate: true });
  });

  it("keeps a rotated refresh token for the next refresh", async () => {
    await writeTokens(HOST, { accessToken: "at", refreshToken: "rt" });
    expect(await keepRefreshed(HOST, { accessToken: "at2", refreshToken: "rt2" })).toEqual({ accessToken: "at2", refreshToken: "rt2" });
    expect(await readTokens(HOST)).toEqual({ accessToken: "at2", refreshToken: "rt2" });
  });

  it("keeps the join's refresh token when the server sends none", async () => {
    await writeTokens(HOST, { accessToken: "at", refreshToken: "rt" });
    expect(await keepRefreshed(HOST, { accessToken: "at2" })).toEqual({ accessToken: "at2", refreshToken: "rt" });
    expect(await keepRefreshed(HOST, { accessToken: "at3", refreshToken: "" })).toEqual({ accessToken: "at3", refreshToken: "rt" });
    expect(await readTokens(HOST)).toEqual({ accessToken: "at3", refreshToken: "rt" });
  });

  it("doesn't put a replaced token back when two replies land together", async () => {
    await writeTokens(HOST, { accessToken: "at", refreshToken: "rt" });
    const [first, second] = await Promise.all([
      keepRefreshed(HOST, { accessToken: "at2", refreshToken: "rt2" }),
      keepRefreshed(HOST, { accessToken: "at3" }),
    ]);
    expect(first.refreshToken).toBe("rt2");
    expect(second.refreshToken).toBe("rt2");
    expect(await readTokens(HOST)).toEqual({ accessToken: "at3", refreshToken: "rt2" });
  });
});

describe("a refused refresh", () => {
  it("joins again when the server refuses the refresh token or the membership", () => {
    expect(refreshRefused({ error: "refresh_token_expired", message: "Refresh token expired. Please rejoin." })).toBe(true);
    expect(refreshRefused({ error: "refresh_token_invalid", message: "Refresh token is invalid or revoked. Please rejoin." })).toBe(true);
    expect(refreshRefused({ error: "membership_required" })).toBe(true);
    expect(refreshRefused({ error: "banned" })).toBe(true);
  });

  it("leaves the token alone on an error a later refresh can get past", () => {
    expect(refreshRefused("Failed to refresh token")).toBe(false);
    expect(refreshRefused("Invalid access token")).toBe(false);
    expect(refreshRefused({ error: "token_expired" })).toBe(false);
    expect(refreshRefused(null)).toBe(false);
  });
});
