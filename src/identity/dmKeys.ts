import {
  asIdentityScope,
  deriveDmKeyPair,
  type DmKeyPair,
  signDmKeyBinding,
} from "@gryt/crypto";
import { p256 } from "@noble/curves/nist.js";

import { fromSeed, publicFromSeed } from "./derived";
import { base64Url, base64UrlDecode } from "./encoding";
import { deriveLocalKeyPair } from "./keys";
import { getOrCreateSeed } from "./seed";

/**
 * This device's DM key for one server, and the statement that it is ours. The key derives
 * under the lineage, the join identity under the address, and the binding signs lineage.
 */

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
export async function dmKeyBindingFor(dmScope: string, serverUserId?: string): Promise<string> {
  const seed = await getOrCreateSeed();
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
