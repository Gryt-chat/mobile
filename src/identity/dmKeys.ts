import {
  asIdentityScope,
  deriveDmKeyPair,
  type DmKeyPair,
  jwkThumbprint,
  signDmKeyBinding,
} from "@gryt/crypto";
import { forgetOwnMemberId, OWN_MEMBER_IDS_KEY, ownMemberIdFor, type OwnMemberIdStore } from "@gryt/core";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { p256 } from "@noble/curves/nist.js";

import { fromSeed, publicFromSeed } from "./derived";
import { base64Url, base64UrlDecode } from "./encoding";
import { deriveLocalKeyPair } from "./keys";
import { getOrCreateSeed } from "./seed";

/**
 * This device's DM key for one server, and the statement that it is ours. The key derives
 * under the lineage, the join identity under the address, and the binding signs lineage.
 */

const ownMemberIds: OwnMemberIdStore = {
  read: async () => JSON.parse((await AsyncStorage.getItem(OWN_MEMBER_IDS_KEY)) ?? "{}"),
  write: (ids) => AsyncStorage.setItem(OWN_MEMBER_IDS_KEY, JSON.stringify(ids)),
};

/** The id a binding's `sub` names. Throws `OwnMemberIdChanged` when the token names somebody new for this key. */
export async function memberIdToSign(dmScope: string, seed: Uint8Array, fromToken: string | undefined): Promise<string | undefined> {
  if (!fromToken) return undefined;
  const identity = fromSeed("localKeyPair", seed, dmScope, () => deriveLocalKeyPair(seed, dmScope));
  return ownMemberIdFor(ownMemberIds, dmScope, jwkThumbprint(identity.publicJwk), fromToken);
}

/** After a guest merges into an account here, the id this device signs for moves with it. */
export function forgetOwnMemberIdOn(dmScope: string): Promise<void> {
  return forgetOwnMemberId(ownMemberIds, dmScope);
}

/** On sign-out: the next account starts afresh everywhere. */
export function forgetOwnMemberIds(): Promise<void> {
  return AsyncStorage.removeItem(OWN_MEMBER_IDS_KEY);
}

/** The DM keypair for a server, private half included. */
export async function dmKeyPairFor(dmScope: string): Promise<DmKeyPair> {
  const seed = await getOrCreateSeed();
  return fromSeed("dmKeyPair", seed, dmScope, () => deriveDmKeyPair(seed, asIdentityScope(dmScope)));
}

/** The public half on its own, for checking your own row in a member list. */
export async function ownDmPublicKey(dmScope: string): Promise<Uint8Array> {
  const seed = await getOrCreateSeed();
  return base64UrlDecode(await publicFromSeed("dmPublicKey", seed, dmScope, async () => base64Url((await dmKeyPairFor(dmScope)).publicKey)));
}

/**
 * The signed statement that this DM key is ours. **`prehash: true`**, because ES256 signs the SHA-256
 * of the input. With `serverUserId` the DM key proves it's this member's (GRYT-2692), cached per id.
 */
export async function dmKeyBindingFor(dmScope: string, fromToken?: string): Promise<string> {
  const seed = await getOrCreateSeed();
  const serverUserId = await memberIdToSign(dmScope, seed, fromToken);
  return publicFromSeed(serverUserId ? `dmKeyBinding ${serverUserId}` : "dmKeyBinding", seed, dmScope, async () => {
    const scope = asIdentityScope(dmScope);
    const { publicKey, privateKey } = await dmKeyPairFor(dmScope);
    const identity = fromSeed("localKeyPair", seed, dmScope, () => deriveLocalKeyPair(seed, dmScope));
    return signDmKeyBinding({
      dmPublicKey: publicKey,
      scope,
      identityPrivateKey: async (bytes) =>
        p256.sign(bytes, identity.privateKey, { prehash: true }),
      identityPublicJwk: identity.publicJwk,
      ...(serverUserId ? { serverUserId, dmPrivateKey: privateKey } : {}),
    });
  });
}
