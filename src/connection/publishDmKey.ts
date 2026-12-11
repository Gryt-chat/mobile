import { OwnMemberIdChanged } from "@gryt/core";
import { Alert } from "react-native";

import { accountKeyProof } from "../account/certificate";
import { dmKeyBindingFor } from "../identity/dmKeys";
import { getOrCreateSeed } from "../identity/seed";
import { dmScopeFor } from "./pins";

const toldAbout = new Set<string>();

/** Says once per server and run why this phone won't sign its keys there. True when `e` was that refusal. */
export function sayIfIdRefused(host: string, e: unknown): boolean {
  if (!(e instanceof OwnMemberIdChanged)) return false;
  if (!toldAbout.has(host)) Alert.alert("Your keys weren't sent", e.message);
  toldAbout.add(host);
  return true;
}

/**
 * Send this device's DM key binding for a server it has just settled on. After the pin:
 * the scope is the server's lineage, and earlier it derives under the address (GRYT-727).
 */
export async function publishDmKey(
  socket: { emit: (event: string, payload: unknown, ack?: (reply: { ok?: boolean }) => void) => unknown },
  host: string,
  { replace = false, asAccount = false, serverUserId }: { replace?: boolean; asAccount?: boolean; serverUserId?: string } = {},
): Promise<boolean> {
  try {
    const binding = await dmKeyBindingFor(await dmScopeFor(host), serverUserId);
    const account = asAccount ? accountKeyProof(await getOrCreateSeed(), binding) : undefined;
    // A server from before GRYT-1868 never answers, and took the key anyway.
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), 10_000);
      socket.emit("dm:key:publish", { binding, ...(replace || account ? { replace: true } : {}), ...(account ? { account } : {}) }, (reply) => {
        clearTimeout(timer);
        resolve(reply?.ok !== false);
      });
    });
  } catch (e) {
    sayIfIdRefused(host, e);
    // No seed yet, or storage that will not answer. Nothing to retry against.
    return false;
  }
}
