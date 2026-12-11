import { asIdentityScope, verifyPersonKeyBinding } from "@gryt/crypto";
import { OwnMemberIdChanged } from "@gryt/core";
import { describe, expect, it, vi } from "vitest";

const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 251);
const DM_SCOPE = "srv:abc123def456";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
  },
}));

vi.mock("./seed", () => ({
  getOrCreateSeed: async () => seed,
}));

const { personKeyBindingFor } = await import("./personKey");

describe("the person key binding this app signs (GRYT-2689)", () => {
  it("proves the key for the member id it's given, and for no other", async () => {
    const binding = await personKeyBindingFor(DM_SCOPE, "user_a");
    expect((await verifyPersonKeyBinding(binding, asIdentityScope(DM_SCOPE), "user_a")).proven).toBe(true);
    await expect(verifyPersonKeyBinding(binding, asIdentityScope(DM_SCOPE), "user_b")).rejects.toThrow(/different member/);
  });

  it("refuses to sign for a different id than the first one this server's token named", async () => {
    await personKeyBindingFor(DM_SCOPE, "user_a");
    await expect(personKeyBindingFor(DM_SCOPE, "user_phantom")).rejects.toThrow(OwnMemberIdChanged);
  });

  it("is a legacy binding without an id", async () => {
    const binding = await personKeyBindingFor(DM_SCOPE);
    expect((await verifyPersonKeyBinding(binding, asIdentityScope(DM_SCOPE), "user_a")).proven).toBe(false);
  });
});
