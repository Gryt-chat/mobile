import { beforeEach, describe, expect, it, vi } from "vitest";

const keychain = new Map<string, string>();
let icloud: string | null = null;
let icloudFails = false;
let writeFails = false;
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string) => keychain.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void keychain.set(k, v),
  deleteItemAsync: async (k: string) => void keychain.delete(k),
}));
let draws = 0;
vi.mock("expo-crypto", () => ({ getRandomBytes: (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3 + draws++) % 251) }));
vi.mock("../../modules/synced-seed", () => ({
  readSyncedSeed: async () => {
    if (icloudFails) throw new Error("Block Store is down");
    return icloud;
  },
  writeSyncedSeed: async (hex: string) => {
    if (writeFails) throw new Error("Block Store is down");
    icloud = hex;
    return true;
  },
}));

const { BackupUnreachableError, getOrCreateSeed, restoreSeed, startAsSomeoneNew } = await import("./seed");
const { toHex } = await import("./encoding");

const SEED_KEY = "gryt.identity.seed";
const OTHER = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 251);

describe("the seed in iCloud Keychain (GRYT-1879)", () => {
  beforeEach(() => {
    keychain.clear();
    icloud = null;
    icloudFails = false;
    writeFails = false;
  });

  it("puts a new phone's seed in iCloud too", async () => {
    const seed = await getOrCreateSeed();
    expect(icloud).toBe(toHex(seed));
  });

  it("gives a new or restored phone the seed iCloud has, so the key is the same", async () => {
    icloud = toHex(OTHER);
    expect(await getOrCreateSeed()).toEqual(OTHER);
    expect(keychain.get(SEED_KEY)).toBe(toHex(OTHER));
  });

  it("copies a phone's existing seed up once, and keeps its own when iCloud holds another", async () => {
    keychain.set(SEED_KEY, toHex(OTHER));
    await getOrCreateSeed();
    expect(icloud).toBe(toHex(OTHER));

    const mine = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 9) % 251);
    keychain.set(SEED_KEY, toHex(mine));
    expect(await getOrCreateSeed()).toEqual(mine);
    expect(icloud, "a different seed in iCloud is left alone").toBe(toHex(OTHER));
  });

  it("makes one seed when several callers ask at once on first launch (GRYT-2543)", async () => {
    const [a, b, c] = await Promise.all([getOrCreateSeed(), getOrCreateSeed(), getOrCreateSeed()]);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(keychain.get(SEED_KEY)).toBe(toHex(a));
    expect(await getOrCreateSeed()).toEqual(a);
  });

  it("follows a restore or a link into iCloud, since that's the account's key now", async () => {
    icloud = toHex(OTHER);
    const restored = Uint8Array.from({ length: 32 }, (_, i) => (i * 17 + 1) % 251);
    await restoreSeed(restored);
    expect(icloud).toBe(toHex(restored));
  });

  it("never makes a seed or writes one when the backup can't be read (GRYT-2560)", async () => {
    icloud = toHex(OTHER);
    icloudFails = true;
    await expect(getOrCreateSeed()).rejects.toBeInstanceOf(BackupUnreachableError);
    expect(keychain.has(SEED_KEY)).toBe(false);
    expect(icloud).toBe(toHex(OTHER));
    icloudFails = false;
    expect(await getOrCreateSeed()).toEqual(OTHER);
  }, 10_000);

  it("keeps using this phone's seed when the backup can't be read, and writes nothing there", async () => {
    keychain.set(SEED_KEY, toHex(OTHER));
    icloudFails = true;
    expect(await getOrCreateSeed()).toEqual(OTHER);
    icloudFails = false;
    expect(icloud).toBe(null);
  });

  it("treats a damaged backup as unreadable rather than making a new seed", async () => {
    icloud = "not hex";
    await expect(getOrCreateSeed()).rejects.toBeInstanceOf(BackupUnreachableError);
    expect(keychain.has(SEED_KEY)).toBe(false);
    expect(icloud).toBe("not hex");
  });

  it("starts someone new over a damaged backup and backs the new seed up", async () => {
    icloud = "not hex";
    await startAsSomeoneNew();
    expect(icloud).toBe(keychain.get(SEED_KEY));
  });

  it("refuses to start someone new when this phone or the backup has a seed", async () => {
    keychain.set(SEED_KEY, toHex(OTHER));
    await expect(startAsSomeoneNew()).rejects.toThrow();
    keychain.clear();
    icloud = toHex(OTHER);
    await expect(startAsSomeoneNew()).rejects.toThrow();
    expect(keychain.has(SEED_KEY)).toBe(false);
  });

  it("leaves a failed backup read alone when starting someone new", async () => {
    icloud = toHex(OTHER);
    icloudFails = true;
    await startAsSomeoneNew();
    expect(keychain.has(SEED_KEY)).toBe(true);
    expect(icloud).toBe(toHex(OTHER));
  });

  it("fails a restore whose backup write fails, and changes nothing", async () => {
    keychain.set(SEED_KEY, toHex(OTHER));
    writeFails = true;
    await expect(restoreSeed(Uint8Array.from({ length: 32 }, (_, i) => i + 1))).rejects.toThrow();
    expect(keychain.get(SEED_KEY)).toBe(toHex(OTHER));
  });
});
