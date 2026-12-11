import { asIdentityScope, verifyPersonKeyBinding } from "@gryt/crypto";
import { describe, expect, it, vi } from "vitest";

const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 251);
const DM_SCOPE = "srv:abc123def456";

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

  it("signs again after a rejoin under a new id, rather than serving the cached one", async () => {
    const before = await personKeyBindingFor(DM_SCOPE, "user_a");
    const after = await personKeyBindingFor(DM_SCOPE, "user_b");
    expect(after).not.toBe(before);
    expect((await verifyPersonKeyBinding(after, asIdentityScope(DM_SCOPE), "user_b")).proven).toBe(true);
  });

  it("is a legacy binding without an id", async () => {
    const binding = await personKeyBindingFor(DM_SCOPE);
    expect((await verifyPersonKeyBinding(binding, asIdentityScope(DM_SCOPE), "user_a")).proven).toBe(false);
  });
});
