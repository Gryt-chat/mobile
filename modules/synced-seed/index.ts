import { requireOptionalNativeModule } from "expo-modules-core";

/* iCloud Keychain on iOS, Block Store on Android. Null in tests and on builds from before GRYT-1879. */
const native = requireOptionalNativeModule<{ read(): Promise<string | null>; write(value: string): Promise<boolean> }>(
  "SyncedSeed",
);

/** The seed as iCloud Keychain or Block Store holds it, hex. Null when there's none; throws when it couldn't be read. */
export async function readSyncedSeed(): Promise<string | null> {
  return (await native?.read()) ?? null;
}

/** False on a build with no synced store. Throws when the write fails, so a restore never leaves the old seed there. */
export async function writeSyncedSeed(hex: string): Promise<boolean> {
  if (!native) return false;
  if (!(await native.write(hex))) throw new Error("Gryt couldn't save your identity to your backup.");
  return true;
}
