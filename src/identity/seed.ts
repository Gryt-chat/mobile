import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

import type { IdentityBackupEntry } from "@gryt/crypto";

import { readSyncedSeed, writeSyncedSeed } from "../../modules/synced-seed";
import { fromHex, toHex } from "./encoding";
import { clearImportedKeys, writeImportedKeys } from "./importedKeys";
import { SEED_BYTES, assertUsableSeed } from "./keys";

/**
 * **The one secret this app holds.** This device's copy, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. A second
 * copy rides iCloud Keychain or Block Store (`modules/synced-seed`), so a new phone has the same key.
 */
const SEED_KEY = "gryt.identity.seed";

const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/**
 * Read the seed, making one the first time. Stored as hex rather than base64url: it is
 * never transmitted, so size does not matter and unambiguity does.
 */
let pending: Promise<Uint8Array> | null = null;

export function getOrCreateSeed(): Promise<Uint8Array> {
  // Callers on first launch race; without one shared read each could make and save its own seed.
  pending ??= readOrCreateSeed().finally(() => {
    pending = null;
  });
  return pending;
}

/** The backed-up seed exists but couldn't be read. No seed is made and nothing is written then. */
export class BackupUnreachableError extends Error {
  constructor() {
    super("We couldn't check for your backup right now.");
  }
}

const READ_ATTEMPTS = 3;
const READ_TIMEOUT_MS = 10_000;

async function readSyncedOnce(): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timed out")), READ_TIMEOUT_MS)));
  try {
    return await Promise.race([readSyncedSeed(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function readSynced(attempts: number): Promise<{ ok: true; hex: string | null } | { ok: false }> {
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1000 * i));
    try {
      return { ok: true, hex: await readSyncedOnce() };
    } catch {
      // Tried again below; a failed read is never taken as "nothing backed up".
    }
  }
  return { ok: false };
}

async function readOrCreateSeed(): Promise<Uint8Array> {
  const existing = await SecureStore.getItemAsync(SEED_KEY, OPTIONS);

  if (existing) {
    const seed = fromHex(existing);
    // Checked on the way out as well as the way in: a stored seed that fails this was
    // written by a broken generator, and deriving from it is being somebody else.
    assertUsableSeed(seed);
    // A phone from before GRYT-1879 puts its seed in iCloud once. One that differs is left there:
    // the server's one-key check (GRYT-1868) decides which is the account's.
    const synced = await readSynced(1);
    if (synced.ok && synced.hex === null) await writeSyncedSeed(existing).catch(() => false);
    return seed;
  }

  const synced = await readSynced(READ_ATTEMPTS);
  if (!synced.ok) throw new BackupUnreachableError();
  if (synced.hex !== null) {
    const seed = usableSeed(synced.hex);
    if (!seed) throw new BackupUnreachableError();
    await SecureStore.setItemAsync(SEED_KEY, synced.hex, OPTIONS);
    return seed;
  }

  const seed = Crypto.getRandomBytes(SEED_BYTES);
  assertUsableSeed(seed);

  await SecureStore.setItemAsync(SEED_KEY, toHex(seed), OPTIONS);
  await writeSyncedSeed(toHex(seed)).catch(() => false);
  return seed;
}

function usableSeed(hex: string): Uint8Array | null {
  try {
    const seed = fromHex(hex);
    assertUsableSeed(seed);
    return seed;
  } catch {
    return null;
  }
}

/**
 * A new seed for when the backup can't be checked. Refuses if this phone or the backup has a seed;
 * the new one goes to the backup only when the backup is empty or damaged.
 */
export async function startAsSomeoneNew(): Promise<void> {
  if (await SecureStore.getItemAsync(SEED_KEY, OPTIONS)) throw new Error("This phone already has an identity.");
  const synced = await readSynced(1);
  if (synced.ok && synced.hex !== null && usableSeed(synced.hex)) throw new Error("Your backup can be read now. Try again instead.");
  const seed = Crypto.getRandomBytes(SEED_BYTES);
  assertUsableSeed(seed);
  await clearImportedKeys();
  await SecureStore.setItemAsync(SEED_KEY, toHex(seed), OPTIONS);
  if (synced.ok) await writeSyncedSeed(toHex(seed)).catch(() => false);
}

/** Whether an identity exists yet, without creating one. */
export async function hasSeed(): Promise<boolean> {
  return (await SecureStore.getItemAsync(SEED_KEY, OPTIONS)) !== null || (await readSyncedSeed()) !== null;
}

/**
 * Replace the seed with one restored from elsewhere. Every membership under the old
 * seed stops being derivable, so this is not something to call speculatively.
 */
export async function restoreSeed(seed: Uint8Array): Promise<void> {
  assertUsableSeed(seed);
  // Restored or linked on purpose: this is the account's key now, so the backup goes first and must take it.
  await writeSyncedSeed(toHex(seed));
  await clearImportedKeys();
  await SecureStore.setItemAsync(SEED_KEY, toHex(seed), OPTIONS);
}

/** Become the identity a linking device handed over: its seed, and the keys the seed can't derive. */
export async function installPairedIdentity(seed: Uint8Array, keys: readonly IdentityBackupEntry[]): Promise<void> {
  await restoreSeed(seed);
  await writeImportedKeys(seed, keys);
}
