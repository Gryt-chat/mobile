import { afterEach, describe, expect, it } from "vitest";

import { base64Url, fromHex, utf8 } from "./encoding";
import { p256 } from "@noble/curves/nist.js";

import { deriveLocalKeyPair, jwkThumbprint, setJwtSignatureVerifier } from "./keys";
import { createClientNonce, evaluateServerProof, proofSigningInput } from "./serverProof";

/* The decision itself is tested in `@gryt/core`. These check what the phone adds. */

const SEED = fromHex("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20");
const NONCE = createClientNonce(new Uint8Array(32).map((_, i) => i + 1));

function serverKey(label: string) {
  const { privateKey, publicJwk } = deriveLocalKeyPair(SEED, `server-${label}`);
  return { privateKey, publicJwk, keyId: jwkThumbprint(publicJwk) };
}

function forgedProof() {
  const key = serverKey("a");
  const signingInput = proofSigningInput(
    { alg: "ES256", typ: "JWT", kid: key.keyId, jwk: key.publicJwk },
    { nonce: NONCE },
  );
  const wrong = base64Url(p256.sign(utf8(signingInput), serverKey("b").privateKey, { prehash: true }));
  const pinned = { keyId: key.keyId, jwk: key.publicJwk, host: "gryt.chat", pinnedAt: 0 };
  return { proof: `${signingInput}.${wrong}`, pinned };
}

afterEach(() => setJwtSignatureVerifier(null));

describe("createClientNonce", () => {
  it("insists on 32 bytes", () => {
    expect(() => createClientNonce(new Uint8Array(16))).toThrow(/32 bytes/);
  });
});

describe("evaluateServerProof", () => {
  it("hands the phone's OS verifier to core", () => {
    let asked = 0;
    setJwtSignatureVerifier(() => (asked++, true));
    const { proof, pinned } = forgedProof();

    expect(evaluateServerProof({ proof, sentNonce: NONCE, pinned })).toEqual({
      action: "trusted",
      keyId: pinned.keyId,
    });
    expect(asked).toBe(1);
  });

  it("refuses a forged signature when the OS verifier has no answer", () => {
    setJwtSignatureVerifier(() => null);
    const { proof, pinned } = forgedProof();

    const decision = evaluateServerProof({ proof, sentNonce: NONCE, pinned });
    expect(decision.action === "block" && decision.failure.reason).toBe("bad_signature");
  });
});
