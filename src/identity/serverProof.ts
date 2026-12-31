import { evaluateServerProof as evaluateWithCore, type ServerProofDecision } from "@gryt/core";

import { base64Url, utf8 } from "./encoding";
import { jwtSignatureVerifier, type PublicJwk } from "./keys";

/**
 * The prefix a server's scope carries, so it cannot be mistaken for an address.
 * Matches `SERVER_SCOPE_PREFIX` in the desktop's `identity-keys.ts`.
 */
export const SERVER_SCOPE_PREFIX = "srv:";

export interface ServerPin {
  keyId: string;
  jwk: PublicJwk;
  host: string;
  pinnedAt: number;
  /**
   * A name for this server that a key rotation would not change — **written now
   * because the DM key derives from it**. Optional on older pins (GRYT-732).
   */
  originKeyId?: string;
}

export type ProofDecision =
  | Exclude<ServerProofDecision, { action: "pin" }>
  | { action: "pin"; keyId: string; jwk: PublicJwk };

export function evaluateServerProof(args: {
  proof: string | undefined;
  sentNonce: string;
  pinned: ServerPin | null;
}): ProofDecision {
  return evaluateWithCore({ ...args, verify: jwtSignatureVerifier() }) as ProofDecision;
}

/** 32 bytes, which is what the server echoes back inside the proof. */
export function createClientNonce(random: Uint8Array): string {
  if (random.length !== 32) throw new Error("A client nonce is 32 bytes");
  return base64Url(random);
}

/** Only used by the tests, to build a proof without a server. */
export function proofSigningInput(header: object, payload: object): string {
  return `${base64Url(utf8(JSON.stringify(header)))}.${base64Url(utf8(JSON.stringify(payload)))}`;
}
