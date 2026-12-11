import { verifyDmKeyBinding, asIdentityScope } from "@gryt/crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/**
 * The vectors below came from the desktop client: if one fails the two clients drifted,
 * and the fix is not to update it. WebCrypto's extra `ext`/`key_ops` never reach a pin.
 */

const seed = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 251);
const DM_SCOPE = "srv:abc123def456";

/** From the desktop client. See the note above. */
const DESKTOP = {
  identityJwk: {
    kty: "EC",
    crv: "P-256",
    x: "YriPRnWcjHdrsJyhpu_tDRPuHlJ5kgqZMOpN-IS639U",
    y: "fLKqB3nfR_qgxhaF29GlxalPqRxIkv5SP9QlxJYprNg",
  },
  dmPublicKey: "fOxItwlNsdJacEPFm3SpE00Z8GaV7A9uQqERrEYgK3U",
  binding:
    "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCIsImp3ayI6eyJrZXlfb3BzIjpbInZlcmlmeSJdLCJleHQiOnRydWUsImt0eSI6IkVDIiwieCI6IllyaVBSbldjakhkcnNKeWhwdV90RFJQdUhsSjVrZ3FaTU9wTi1JUzYzOVUiLCJ5IjoiZkxLcUIzbmZSX3FneGhhRjI5R2x4YWxQcVJ4SWt2NVNQOVFseEpZcHJOZyIsImNydiI6IlAtMjU2In19.eyJpc3MiOiJncnl0OmRtLWtleSIsInNjb3BlIjoic3J2OmFiYzEyM2RlZjQ1NiIsImRtIjoiZk94SXR3bE5zZEphY0VQRm0zU3BFMDBaOEdhVjdBOXVRcUVSckVZZ0szVSIsImlhdCI6MTczNTY4OTYwMH0.2ZSzf6jKDA7wzlyXUC-6iGBfy7OkWEV7rmakRp68tjT89x_9uksdvZqfINnyb0RimVGqruz3cs47Besgzgg2gQ",
};

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));

const current = vi.hoisted(() => ({ seed: null as Uint8Array | null }));
vi.mock("./seed", () => ({
  getOrCreateSeed: async () => current.seed ?? seed,
}));

const { deriveLocalKeyPair } = await import("./keys");
const { dmKeyBindingFor, dmKeyPairFor, expectAccountMemberIds, expectClaimedMemberId, forgetOwnMemberIds, ownDmPublicKey } = await import("./dmKeys");

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

describe("against the desktop client", () => {
  it("derives the same DM public key", async () => {
    expect(b64(await ownDmPublicKey(DM_SCOPE))).toBe(DESKTOP.dmPublicKey);
  });

  it("derives the same identity key from the lineage scope", async () => {
    // Not `identityScopeFor(host)`, which is the address here and the lineage there.
    // Signing with the join key would guarantee the flip this file rules out.
    const { publicJwk } = deriveLocalKeyPair(seed, DM_SCOPE);
    expect(publicJwk).toEqual(DESKTOP.identityJwk);
  });

  it("produces a binding with the same thumbprint and the same key", async () => {
    const scope = asIdentityScope(DM_SCOPE);

    const mine = await verifyDmKeyBinding(await dmKeyBindingFor(DM_SCOPE), scope);
    const theirs = await verifyDmKeyBinding(DESKTOP.binding, scope);

    // The pair a peer pins, and the whole of what has to agree.
    expect(mine.identityThumbprint).toBe(theirs.identityThumbprint);
    expect(b64(mine.dmPublicKey)).toBe(b64(theirs.dmPublicKey));
  });

  it("opens the desktop's binding, which is the check a peer runs", async () => {
    const verified = await verifyDmKeyBinding(
      DESKTOP.binding,
      asIdentityScope(DM_SCOPE),
    );
    expect(b64(verified.dmPublicKey)).toBe(DESKTOP.dmPublicKey);
  });
});

describe("the binding this app signs", () => {
  it("verifies against the scope it names", async () => {
    const binding = await dmKeyBindingFor(DM_SCOPE);
    const verified = await verifyDmKeyBinding(binding, asIdentityScope(DM_SCOPE));

    expect(b64(verified.dmPublicKey)).toBe(DESKTOP.dmPublicKey);
  });

  it("is refused under any other scope", async () => {
    // A binding replayed onto a second server would let that operator present it as a
    // member's key. The scope is inside what was signed, so it cannot be moved.
    const binding = await dmKeyBindingFor(DM_SCOPE);
    await expect(
      verifyDmKeyBinding(binding, asIdentityScope("srv:somewhere-else")),
    ).rejects.toThrow(/different server/i);
  });

  it("signs r‖s, not DER", async () => {
    // The other thing `p256.sign` could return is DER — about 70 bytes, starting 0x30
    // — and every verifier would refuse it. The signature is the last segment.
    const binding = await dmKeyBindingFor(DM_SCOPE);
    const signature = Buffer.from(binding.split(".")[2], "base64url");

    expect(signature.length).toBe(64);
  });

  it("gives the private half only through the keypair", async () => {
    const pair = await dmKeyPairFor(DM_SCOPE);
    expect(pair.privateKey.length).toBe(32);
    expect(b64(pair.publicKey)).toBe(DESKTOP.dmPublicKey);
  });
});

describe("the binding with proof of possession (GRYT-2692)", () => {
  it("proves the DM key for the member id it's given, and for no other", async () => {
    const binding = await dmKeyBindingFor(DM_SCOPE, "user_a");
    expect((await verifyDmKeyBinding(binding, asIdentityScope(DM_SCOPE), "user_a")).proven).toBe(true);
    await expect(verifyDmKeyBinding(binding, asIdentityScope(DM_SCOPE), "user_b")).rejects.toThrow(/different member/);
    await expect(dmKeyBindingFor(DM_SCOPE, "user_b")).rejects.toThrow(/different member than before/);
  });

  it("signs for a new id after a sign-out, and with a new seed", async () => {
    storage.clear();
    await dmKeyBindingFor(DM_SCOPE, "guest_a");
    await expect(dmKeyBindingFor(DM_SCOPE, "account_a")).rejects.toThrow(/different member than before/);
    await forgetOwnMemberIds();
    await expect(dmKeyBindingFor(DM_SCOPE, "account_b")).resolves.toBeTruthy();

    current.seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    try {
      await expect(dmKeyBindingFor(DM_SCOPE, "account_c")).resolves.toBeTruthy();
      await expect(dmKeyBindingFor(DM_SCOPE, "user_phantom")).rejects.toThrow(/different member than before/);
    } finally {
      current.seed = null;
    }
  });

  it("moves the id once after this phone's own claim, signed with prev, or its own sign-in", async () => {
    storage.clear();
    await dmKeyBindingFor(DM_SCOPE, "guest_a");
    await expectClaimedMemberId(DM_SCOPE);
    const moved = await verifyDmKeyBinding(await dmKeyBindingFor(DM_SCOPE, "account_a"), asIdentityScope(DM_SCOPE), "account_a");
    expect(moved.prev).toBe("guest_a");
    await expect(dmKeyBindingFor(DM_SCOPE, "phantom")).rejects.toThrow(/different member than before/);

    await expectAccountMemberIds();
    const declined = await verifyDmKeyBinding(await dmKeyBindingFor(DM_SCOPE, "account_b"), asIdentityScope(DM_SCOPE), "account_b");
    expect(declined.prev).toBeUndefined();
  });

  it("doesn't forget the id on a join the server says merged a guest", () => {
    // The server writes `identityClaim`, so trusting it would let a host reset the id once.
    const join = readFileSync(new URL("../connection/useConnection.ts", import.meta.url), "utf8");
    expect(join).not.toMatch(/forgetOwnMemberId|OWN_MEMBER_IDS_KEY|ownMemberIds/);
  });
});
